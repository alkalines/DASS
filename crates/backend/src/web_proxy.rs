//! Internal relay from the Rust HTTP listener to the dass-web presentation
//! process, so the web interface is served on the normal server port
//! instead of a second published port.
//!
//! Rust routes keep precedence: `/admin/api/*`, `/web/api/session`,
//! `/v1/*` (including the signaling upgrade) and the health endpoints are
//! handled by Rust directly and never reach this fallback. Only unmatched
//! GET/HEAD requests — pages, assets and dass-web's own `/api/*` routes —
//! are relayed here. The upstream address comes from server configuration
//! (`DASS_WEB_UPSTREAM_ADDR`, container loopback in the shipped compose
//! deployment), never from the client.
//!
//! Credentials never cross this hop: `authorization` and `cookie` headers
//! are stripped before forwarding, and response `set-cookie` is dropped
//! because dass-web sets no cookies. Every read is bounded, and the whole
//! exchange finishes well inside the 5-second request timeout middleware
//! because dass-web is a same-container loopback peer. No media or
//! signaling traffic ever passes through this relay.

use axum::{
    body::{Body, to_bytes},
    extract::Request,
    http::{HeaderName, HeaderValue, Method, StatusCode, header},
    response::{IntoResponse, Response},
};
use std::{net::SocketAddr, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::TcpStream,
    time::timeout,
};

const MAX_HEADER_BYTES: usize = 64 * 1024;
const MAX_REQUEST_BYTES: usize = 64 * 1024;
/// The largest shipped client asset is ~0.5 MiB; pages are far smaller.
const MAX_RESPONSE_BYTES: usize = 4 * 1024 * 1024;
const UPSTREAM_TIMEOUT: Duration = Duration::from_secs(4);

const REQUEST_STRIP: [&str; 11] = [
    "host",
    "connection",
    "content-length",
    "authorization",
    "cookie",
    "proxy-authorization",
    "proxy-authenticate",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
];

const RESPONSE_STRIP: [&str; 5] = [
    "connection",
    "content-length",
    "keep-alive",
    "set-cookie",
    "transfer-encoding",
];

/// Relay one unmatched request to dass-web, or refuse it. Only GET and
/// HEAD reach the upstream; everything else 404s exactly as the previous
/// discovery-only fallback did.
pub async fn handle_web_ui(upstream: SocketAddr, request: Request) -> Response {
    let method = request.method().clone();
    if method != Method::GET && method != Method::HEAD {
        return StatusCode::NOT_FOUND.into_response();
    }
    let (parts, body) = request.into_parts();
    let body = match to_bytes(body, MAX_REQUEST_BYTES).await {
        Ok(bytes) => bytes,
        Err(_) => {
            return text_response(
                StatusCode::PAYLOAD_TOO_LARGE,
                "web UI request body too large",
            );
        }
    };
    let target = parts
        .uri
        .path_and_query()
        .map_or("/", |path_and_query| path_and_query.as_str())
        .to_owned();
    let mut head = String::with_capacity(1024);
    head.push_str(method.as_str());
    head.push(' ');
    head.push_str(&target);
    head.push_str(" HTTP/1.1\r\nhost: ");
    head.push_str(&upstream.to_string());
    head.push_str("\r\n");
    for (name, value) in parts.headers.iter() {
        if REQUEST_STRIP.contains(&name.as_str()) {
            continue;
        }
        let Ok(value) = value.to_str() else {
            continue;
        };
        head.push_str(name.as_str());
        head.push_str(": ");
        head.push_str(value);
        head.push_str("\r\n");
    }
    head.push_str(&format!("content-length: {}\r\n", body.len()));
    head.push_str("connection: close\r\n\r\n");

    match timeout(UPSTREAM_TIMEOUT, exchange(upstream, &method, head, &body)).await {
        Ok(Ok(response)) => response,
        _ => {
            tracing::warn!(code = "web_ui_upstream_unavailable", "web UI relay failed");
            text_response(StatusCode::BAD_GATEWAY, "the web interface is unavailable")
        }
    }
}

fn text_response(status: StatusCode, text: &'static str) -> Response {
    let mut response = text.into_response();
    *response.status_mut() = status;
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

async fn exchange(
    upstream: SocketAddr,
    method: &Method,
    head: String,
    body: &[u8],
) -> Result<Response, ()> {
    let mut stream = TcpStream::connect(upstream).await.map_err(|_| ())?;
    stream.write_all(head.as_bytes()).await.map_err(|_| ())?;
    stream.write_all(body).await.map_err(|_| ())?;
    let mut reader = BufReader::new(stream);
    let status_line = read_line_bounded(&mut reader, MAX_HEADER_BYTES).await?;
    let status = parse_status_line(&status_line)?;
    let mut headers: Vec<(HeaderName, HeaderValue)> = Vec::new();
    let mut header_bytes = 0usize;
    let mut content_length: Option<usize> = None;
    let mut chunked = false;
    loop {
        let line = read_line_bounded(&mut reader, MAX_HEADER_BYTES).await?;
        header_bytes += line.len();
        if header_bytes > MAX_HEADER_BYTES {
            return Err(());
        }
        let line = line.trim_end_matches(['\r', '\n']);
        if line.is_empty() {
            break;
        }
        let Some((name, value)) = line.split_once(':') else {
            return Err(());
        };
        let name = name.trim().to_ascii_lowercase();
        let value = value.trim();
        if name == "content-length" {
            content_length = Some(value.parse().map_err(|_| ())?);
        }
        if name == "transfer-encoding" && value.to_ascii_lowercase().contains("chunked") {
            chunked = true;
        }
        if let (Ok(name), Ok(value)) = (
            HeaderName::from_bytes(name.as_bytes()),
            HeaderValue::from_str(value),
        ) {
            headers.push((name, value));
        }
    }
    let body = if *method == Method::HEAD {
        Vec::new()
    } else if chunked {
        read_chunked(&mut reader).await?
    } else if let Some(length) = content_length {
        if length > MAX_RESPONSE_BYTES {
            return Err(());
        }
        let mut body = vec![0_u8; length];
        reader.read_exact(&mut body).await.map_err(|_| ())?;
        body
    } else {
        let mut body = Vec::new();
        let mut limited = reader.take((MAX_RESPONSE_BYTES + 1) as u64);
        limited.read_to_end(&mut body).await.map_err(|_| ())?;
        if body.len() > MAX_RESPONSE_BYTES {
            return Err(());
        }
        body
    };
    let mut response = Response::new(Body::from(body));
    *response.status_mut() = status;
    for (name, value) in headers {
        if RESPONSE_STRIP.contains(&name.as_str()) {
            continue;
        }
        response.headers_mut().append(name, value);
    }
    Ok(response)
}

fn parse_status_line(line: &str) -> Result<StatusCode, ()> {
    let mut fields = line.split_whitespace();
    let version = fields.next().ok_or(())?;
    if !version.starts_with("HTTP/") {
        return Err(());
    }
    let code: u16 = fields.next().ok_or(())?.parse().map_err(|_| ())?;
    StatusCode::from_u16(code).map_err(|_| ())
}

/// Read one CRLF-terminated line, byte-bounded. The buffered reader makes
/// the per-byte loop cheap; the bound keeps a broken upstream from growing
/// memory without limit.
async fn read_line_bounded<R>(reader: &mut R, limit: usize) -> Result<String, ()>
where
    R: AsyncBufReadExt + Unpin,
{
    let mut line = Vec::new();
    let mut byte = [0_u8; 1];
    loop {
        reader.read_exact(&mut byte).await.map_err(|_| ())?;
        line.push(byte[0]);
        if line.len() > limit {
            return Err(());
        }
        if byte[0] == b'\n' {
            break;
        }
    }
    String::from_utf8(line).map_err(|_| ())
}

async fn read_chunked<R>(reader: &mut R) -> Result<Vec<u8>, ()>
where
    R: AsyncBufReadExt + Unpin,
{
    let mut body = Vec::new();
    loop {
        let size_line = read_line_bounded(reader, 8192).await?;
        let size_text = size_line.trim().split(';').next().ok_or(())?;
        let size = usize::from_str_radix(size_text, 16).map_err(|_| ())?;
        if size == 0 {
            // Optional trailers end with an empty line.
            loop {
                let trailer = read_line_bounded(reader, 8192).await?;
                if trailer.trim().is_empty() {
                    break;
                }
            }
            return Ok(body);
        }
        if body.len() + size > MAX_RESPONSE_BYTES {
            return Err(());
        }
        let start = body.len();
        body.resize(start + size, 0);
        reader
            .read_exact(&mut body[start..])
            .await
            .map_err(|_| ())?;
        let mut ending = [0_u8; 2];
        reader.read_exact(&mut ending).await.map_err(|_| ())?;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::Request;
    use tokio::{net::TcpListener, task::JoinHandle};

    /// Serve one canned HTTP response on loopback and return the address
    /// plus the exact request head+body the relay sent.
    async fn fake_upstream(response: &'static str) -> (SocketAddr, JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let task = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let mut reader = BufReader::new(stream);
            let mut captured = String::new();
            let mut content_length = 0usize;
            loop {
                let mut line = String::new();
                let read = reader.read_line(&mut line).await.unwrap();
                if read == 0 || line == "\r\n" {
                    break;
                }
                if let Some((name, value)) = line.split_once(':')
                    && name.trim().eq_ignore_ascii_case("content-length")
                {
                    content_length = value.trim().parse().unwrap_or(0);
                }
                captured.push_str(&line);
            }
            let mut body = vec![0_u8; content_length];
            if content_length > 0 {
                reader.read_exact(&mut body).await.unwrap();
                captured.push_str(std::str::from_utf8(&body).unwrap());
            }
            reader
                .get_mut()
                .write_all(response.as_bytes())
                .await
                .unwrap();
            captured
        });
        (address, task)
    }

    fn free_address() -> SocketAddr {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        drop(listener);
        address
    }

    async fn response_body(response: Response) -> Vec<u8> {
        to_bytes(response.into_body(), MAX_RESPONSE_BYTES)
            .await
            .unwrap()
            .to_vec()
    }

    #[tokio::test]
    async fn relays_get_without_credentials_and_preserves_the_response() {
        let (upstream, task) = fake_upstream(
            "HTTP/1.1 200 OK\r\ncontent-type: text/html; charset=utf-8\r\ncontent-length: 5\r\ncache-control: no-store\r\n\r\nhello",
        )
        .await;
        let request = Request::builder()
            .method("GET")
            .uri("/admin/users?tab=1")
            .header("authorization", "Basic secret-token")
            .header("cookie", "__Secure-dass-session=secret-cookie")
            .header("x-test", "yes")
            .header("accept", "text/html")
            .body(Body::empty())
            .unwrap();
        let response = handle_web_ui(upstream, request).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response.headers()[header::CONTENT_TYPE],
            "text/html; charset=utf-8"
        );
        assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        assert_eq!(response_body(response).await, b"hello");
        let captured = task.await.unwrap();
        assert!(captured.contains("GET /admin/users?tab=1 HTTP/1.1"));
        assert!(captured.contains("x-test: yes"));
        assert!(!captured.contains("secret-token"));
        assert!(!captured.contains("secret-cookie"));
        assert!(!captured.contains("authorization"));
    }

    #[tokio::test]
    async fn chunked_and_head_responses_are_handled() {
        let (upstream, task) = fake_upstream(
            "HTTP/1.1 200 OK\r\ncontent-type: text/plain\r\ntransfer-encoding: chunked\r\n\r\n5\r\nhello\r\n6\r\n world\r\n0\r\n\r\n",
        )
        .await;
        let request = Request::builder().uri("/").body(Body::empty()).unwrap();
        let response = handle_web_ui(upstream, request).await;
        assert_eq!(response_body(response).await, b"hello world");
        let _ = task.await.unwrap();

        let (upstream, task) = fake_upstream(
            "HTTP/1.1 200 OK\r\ncontent-type: text/plain\r\ncontent-length: 5\r\n\r\nhello",
        )
        .await;
        let request = Request::builder()
            .method("HEAD")
            .uri("/")
            .body(Body::empty())
            .unwrap();
        let response = handle_web_ui(upstream, request).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert!(response_body(response).await.is_empty());
        let captured = task.await.unwrap();
        assert!(captured.starts_with("HEAD / HTTP/1.1"));
    }

    #[tokio::test]
    async fn non_get_methods_and_unavailable_upstream_fail_closed() {
        let request = Request::builder()
            .method("POST")
            .uri("/web/api/session")
            .body(Body::empty())
            .unwrap();
        let response = handle_web_ui(free_address(), request).await;
        assert_eq!(response.status(), StatusCode::NOT_FOUND);

        let request = Request::builder().uri("/").body(Body::empty()).unwrap();
        let response = handle_web_ui(free_address(), request).await;
        assert_eq!(response.status(), StatusCode::BAD_GATEWAY);
    }

    #[tokio::test]
    async fn oversized_upstream_bodies_are_refused() {
        let (upstream, task) = fake_upstream(
            "HTTP/1.1 200 OK\r\ncontent-type: application/javascript\r\ncontent-length: 5000000\r\n\r\n",
        )
        .await;
        let request = Request::builder()
            .uri("/assets/big.js")
            .body(Body::empty())
            .unwrap();
        let response = handle_web_ui(upstream, request).await;
        assert_eq!(response.status(), StatusCode::BAD_GATEWAY);
        let _ = task.await.unwrap();
    }
}
