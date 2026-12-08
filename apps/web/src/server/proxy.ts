// Transparent proxy for /admin/api/* to the Rust backend. Administrator
// authentication stays entirely in Rust (HTTP Basic + Argon2id): this
// module forwards method, path/query, body and headers verbatim, streams
// the backend response back unchanged, adds no headers the browser did
// not send, sets no cookies, and logs no headers or bodies.

import { BACKEND_NOT_CONFIGURED_MESSAGE, type RuntimeWebConfig } from "./runtimeConfig";
import { withBackendTls, type BackendTls } from "./backendTls";

export const MAX_PROXY_BODY_BYTES = 65_536;

const HOP_BY_HOP_REQUEST_HEADERS = new Set(["host", "connection", "content-length", "cookie"]);
const HOP_BY_HOP_RESPONSE_HEADERS = new Set(["connection", "transfer-encoding", "content-length", "set-cookie"]);

export interface ProxyDependencies {
  config: RuntimeWebConfig;
  fetchImpl?: typeof fetch;
  tls?: BackendTls;
}

async function readBoundedBody(request: Request, limit: number): Promise<Uint8Array<ArrayBuffer> | null> {
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

function configErrorResponse(): Response {
  return new Response(BACKEND_NOT_CONFIGURED_MESSAGE, {
    status: 503,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

/**
 * Forward one /admin/api/* request to `$DASS_BACKEND_URL/admin/api/*`.
 * The upstream path is derived from the request URL only; the backend
 * address always comes from server configuration, never the client.
 */
export async function forwardAdminApi(request: Request, dependencies: ProxyDependencies): Promise<Response> {
  return forwardToBackend(request, dependencies, false);
}

export async function forwardWebSession(request: Request, dependencies: ProxyDependencies): Promise<Response> {
  return forwardToBackend(request, dependencies, true);
}

async function forwardToBackend(request: Request, dependencies: ProxyDependencies, webSession: boolean): Promise<Response> {
  const { backendUrl } = dependencies.config;
  if (!backendUrl) return configErrorResponse();

  const incomingUrl = new URL(request.url);
  if (webSession ? incomingUrl.pathname !== "/web/api/session" : !incomingUrl.pathname.startsWith("/admin/api/")) {
    return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
  }
  const upstreamUrl = `${backendUrl}${incomingUrl.pathname}${incomingUrl.search}`;

  const headers = new Headers();
  request.headers.forEach((value, name) => {
    if (!HOP_BY_HOP_REQUEST_HEADERS.has(name.toLowerCase())) headers.set(name, value);
  });
  if (webSession) {
    const cookies = request.headers.get("cookie")?.split(";")
      .map((cookie) => cookie.trim())
      .filter((cookie) => cookie.startsWith("__Secure-dass-session="));
    if (cookies?.length) headers.set("cookie", cookies.join("; "));
  }

  const method = request.method.toUpperCase();
  const init: RequestInit = {
    method,
    headers,
    redirect: "manual",
    signal: AbortSignal.any([request.signal, AbortSignal.timeout(5_000)]),
  };
  if (method !== "GET" && method !== "HEAD") {
    const body = await readBoundedBody(request, MAX_PROXY_BODY_BYTES);
    if (body === null) {
      return new Response("Request body too large", {
        status: 413,
        headers: { "cache-control": "no-store", "content-type": "text/plain; charset=utf-8" },
      });
    }
    init.body = body;
  }

  const fetchImpl = dependencies.fetchImpl ?? fetch;
  let upstream: Response;
  try {
    upstream = await fetchImpl(upstreamUrl, withBackendTls(init, dependencies.tls));
  } catch {
    return new Response(
      "The web server could not reach the DASS backend. Check the upstream address and, for HTTPS, the CA file and certificate name.",
      {
        status: 502,
        headers: { "cache-control": "no-store", "content-type": "text/plain; charset=utf-8" },
      },
    );
  }

  const responseHeaders = new Headers();
  upstream.headers.forEach((value, name) => {
    if (!HOP_BY_HOP_RESPONSE_HEADERS.has(name.toLowerCase()) || (webSession && name === "set-cookie")) {
      responseHeaders.set(name, value);
    }
  });
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  });
}
