//! Administrator authorization and durable account policy.
//! No Discord credentials, media bypass, or external control-plane service.

use crate::{
    auth::{
        InviteStore, MAX_ADMINISTRATORS, MAX_USERS, User, UsersFile, create_user, valid_identifier,
        validate_user_fields, validated_hash,
    },
    database::{ADMINISTRATOR_COMMIT_ERROR, Database, Settings},
    signaling::SignalingState,
    web_session::{COOKIE, COOKIE_AGE_SECONDS},
};
use argon2::{Argon2, PasswordVerifier};
use axum::{
    Json, Router,
    extract::{Extension, Path, Request, State},
    http::{HeaderMap, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Redirect, Response},
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::sync::{OwnedRwLockWriteGuard, RwLock, Semaphore, watch};

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AdminDocument {
    version: u16,
    pub(crate) users: Vec<User>,
}

impl AdminDocument {
    pub fn empty() -> Self {
        Self::from_users(Vec::new())
    }

    pub fn from_users(users: Vec<User>) -> Self {
        Self { version: 2, users }
    }

    /// Initialize/open SQLite; the seed is consulted only for a new database.
    pub fn load_or_seed(path: &std::path::Path, seed: &str) -> Result<Self, &'static str> {
        Database::open(path.to_path_buf(), |key| {
            (key == "DASS_USERS").then(|| seed.to_owned())
        })?
        .document()
    }

    pub fn store(&self) -> Result<InviteStore, &'static str> {
        // Version 2 removes room grants and the removed login controls; older
        // documents fail closed rather than silently changing access.
        if self.version != 2 {
            return Err("invalid panel data version");
        }
        let bytes = serde_json::to_vec(&UsersFile {
            version: 2,
            users: self.users.clone(),
        })
        .map_err(|_| "invalid account policy")?;
        InviteStore::from_users_bytes(&bytes)
    }
}

/// Exactly USER:ARGON2ID_PHC_HASH pairs separated by semicolons. Never Debug.
pub fn parse_credentials(value: &str) -> Result<HashMap<String, String>, &'static str> {
    if value.is_empty() || value.len() > 16_384 {
        return Err("invalid DASS_ADMIN_USERS");
    }
    let mut users = HashMap::new();
    for entry in value.split(';') {
        let (username, hash) = entry.split_once(':').ok_or("invalid DASS_ADMIN_USERS")?;
        if !valid_identifier(username) || users.len() >= MAX_ADMINISTRATORS {
            return Err("invalid DASS_ADMIN_USERS");
        }
        validated_hash(hash).map_err(|_| "invalid DASS_ADMIN_USERS hash")?;
        if users.insert(username.to_owned(), hash.to_owned()).is_some() {
            return Err("duplicate administrator");
        }
    }
    Ok(users)
}

#[derive(Clone)]
pub struct AdminState {
    path: PathBuf,
    sender: watch::Sender<Arc<InviteStore>>,
    signaling: SignalingState,
    workers: Arc<Semaphore>,
    rate: Arc<Mutex<(Instant, usize)>>,
    access: Arc<RwLock<()>>,
    running_settings: Option<Settings>,
}

impl AdminState {
    pub fn new(
        path: PathBuf,
        sender: watch::Sender<Arc<InviteStore>>,
        signaling: SignalingState,
    ) -> Self {
        let running_settings = Database::existing(path.clone())
            .and_then(|db| db.settings())
            .ok();
        let password_workers = running_settings
            .as_ref()
            .and_then(|settings| settings.0.get("DASS_MAX_PASSWORD_VERIFICATIONS"))
            .and_then(|value| value.parse().ok())
            .unwrap_or(2);
        Self {
            path,
            sender,
            signaling,
            workers: Arc::new(Semaphore::new(password_workers)),
            rate: Arc::new(Mutex::new((Instant::now(), 0))),
            access: Arc::new(RwLock::new(())),
            running_settings,
        }
    }

    fn update(
        &self,
        change: impl FnOnce(&Database, &mut AdminDocument) -> Result<(), &'static str>,
    ) -> Result<(), &'static str> {
        let database = Database::existing(self.path.clone())?;
        let mut document = database.document()?;
        change(&database, &mut document)?;
        if let Err(error) = database.save_document(&document) {
            // A commit error may be ambiguous: never authorize stale policy.
            self.sender.send_replace(Arc::new(InviteStore::default()));
            return Err(error);
        }
        self.reload_signaling_accounts(&database)
    }

    fn reload_signaling_accounts(&self, database: &Database) -> Result<(), &'static str> {
        let store = database.store().inspect_err(|_| {
            // Never keep serving stale credentials after a committed change.
            self.sender.send_replace(Arc::new(InviteStore::default()));
        })?;
        self.sender.send_replace(Arc::new(store));
        Ok(())
    }
}

pub fn router(state: AdminState) -> Router {
    // The administrator HTML/JS/CSS presentation layer lives in the
    // separate dass-web binary (apps/web); this router serves only the
    // JSON API. Requests for the old embedded pages/assets fall through
    // to the application fallback (404).
    Router::new()
        .route("/admin/api/users", get(users))
        .route(
            "/admin/api/users/{username}",
            axum::routing::put(save_user).delete(remove_user),
        )
        .route("/admin/api/status", get(status))
        .route("/admin/api/logs", get(logs))
        .route("/admin/api/version", get(version))
        .route("/admin/api/settings", get(settings).put(save_settings))
        .route("/admin/api/administrators", get(administrators))
        .route(
            "/admin/api/administrators/{username}",
            axum::routing::put(save_administrator).delete(remove_administrator),
        )
        .route("/admin/api/disconnect", post(disconnect))
        .route(
            "/admin/api/sessions/{session_id}/disconnect",
            post(disconnect_session),
        )
        .route("/admin/api/streams/{publisher_id}/stop", post(stop_stream))
        .route_layer(middleware::from_fn_with_state(state.clone(), authenticate))
        .route(
            "/web/api/session",
            post(remember_login).put(resume_login).delete(forget_login),
        )
        .with_state(state)
}

fn web_request_allowed(headers: &HeaderMap) -> bool {
    headers.get("x-dass-web").is_some_and(|value| value == "1")
        && headers
            .get("sec-fetch-site")
            .is_none_or(|site| site == "same-origin")
}

fn session_cookie(headers: &HeaderMap) -> Option<&str> {
    let mut cookies = headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(';'))
        .filter_map(|entry| entry.trim().split_once('='))
        .filter(|(name, _)| *name == COOKIE)
        .map(|(_, token)| token);
    let token = cookies.next()?;
    (token.len() == 64 && cookies.next().is_none()).then_some(token)
}

fn web_response(response: impl IntoResponse, cookie: Option<(&str, u64)>) -> Response {
    let mut response = response.into_response();
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        axum::http::HeaderValue::from_static("no-store"),
    );
    if let Some((value, lifetime)) = cookie
        && let Ok(header_value) = format!(
            "{COOKIE}={value}; Path=/web/api/session; Max-Age={lifetime}; HttpOnly; Secure; SameSite=Strict"
        )
        .parse()
    {
        response.headers_mut().insert(header::SET_COOKIE, header_value);
    }
    response
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WebLogin {
    username: String,
    password: String,
}

async fn remember_login(
    State(state): State<AdminState>,
    headers: HeaderMap,
    Json(login): Json<WebLogin>,
) -> Response {
    if !web_request_allowed(&headers) {
        return web_response(StatusCode::FORBIDDEN, None);
    }
    if !valid_identifier(&login.username) || login.password.is_empty() || login.password.len() > 512
    {
        // Fixed reason only: never log the username or any credential.
        tracing::warn!(code = "web_session_login_failed", reason = "invalid_shape");
        return web_response(StatusCode::UNAUTHORIZED, None);
    }
    if let Err(status) = admit_admin_verification(&state) {
        return web_response(status, None);
    }
    let Ok(permit) = state.workers.clone().try_acquire_owned() else {
        return web_response(StatusCode::SERVICE_UNAVAILABLE, None);
    };
    // Hold the same scope as admin reads while verifying and issuing the session.
    let access = state.access.clone().read_owned().await;
    let previous = session_cookie(&headers).map(str::to_owned);
    let result = tokio::task::spawn_blocking(move || -> Result<Response, &'static str> {
        let _permit = permit;
        let _access = access;
        let database = Database::existing(state.path)?;
        let Some((hash, is_admin, setup)) = database.web_account(&login.username)? else {
            tracing::warn!(code = "web_session_login_failed", reason = "no_account");
            return Ok(web_response(StatusCode::UNAUTHORIZED, None));
        };
        if !password_matches(&login.password, &hash)? {
            tracing::warn!(
                code = "web_session_login_failed",
                reason = "password_mismatch"
            );
            return Ok(web_response(StatusCode::UNAUTHORIZED, None));
        }
        if setup {
            return Ok(web_response(StatusCode::CONFLICT, None));
        }
        if let Some(previous) = previous {
            state.signaling.web_sessions.revoke(&previous);
        }
        let (cookie, token) = state
            .signaling
            .web_sessions
            .create(login.username.clone(), hash)?;
        let account = serde_json::json!({
            "username": login.username,
            "is_admin": is_admin,
            "token": token,
        });
        Ok(web_response(
            Json(account),
            Some((&cookie, COOKIE_AGE_SECONDS)),
        ))
    })
    .await;
    match result {
        Ok(Ok(response)) => response,
        _ => web_response(StatusCode::SERVICE_UNAVAILABLE, None),
    }
}

async fn resume_login(State(state): State<AdminState>, headers: HeaderMap) -> Response {
    if !web_request_allowed(&headers) {
        return web_response(StatusCode::FORBIDDEN, None);
    }
    // No cookie at all is the ordinary signed-out page load, not a failed
    // authentication; answer 204 so browsers do not log a spurious 401.
    // A present-but-invalid cookie still 401s (and is cleared) below.
    if headers.get(header::COOKIE).is_none() {
        return web_response(StatusCode::NO_CONTENT, None);
    }
    let Some(cookie) = session_cookie(&headers) else {
        return web_response(StatusCode::UNAUTHORIZED, Some(("", 0)));
    };
    let Some((grant, token)) = state.signaling.web_sessions.resume(cookie) else {
        return web_response(StatusCode::UNAUTHORIZED, Some(("", 0)));
    };
    let Ok(permit) = state.workers.clone().try_acquire_owned() else {
        return web_response(StatusCode::SERVICE_UNAVAILABLE, None);
    };
    let access = state.access.clone().read_owned().await;
    let username = grant.username.clone();
    let path = state.path.clone();
    let result = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let _access = access;
        Database::existing(path)?.web_account(&username)
    })
    .await;
    match result {
        Ok(Ok(Some((hash, is_admin, false)))) if hash == grant.password_hash => {
            let account = serde_json::json!({
                "username": grant.username,
                "is_admin": is_admin,
                "token": token,
            });
            web_response(Json(account), None)
        }
        Ok(Ok(_)) => {
            state.signaling.web_sessions.revoke(cookie);
            web_response(StatusCode::UNAUTHORIZED, Some(("", 0)))
        }
        _ => web_response(StatusCode::SERVICE_UNAVAILABLE, None),
    }
}

async fn forget_login(State(state): State<AdminState>, headers: HeaderMap) -> Response {
    if !web_request_allowed(&headers) {
        return web_response(StatusCode::FORBIDDEN, None);
    }
    if let Some(cookie) = session_cookie(&headers) {
        state.signaling.web_sessions.revoke(cookie);
    }
    web_response(StatusCode::NO_CONTENT, Some(("", 0)))
}

async fn logs() -> Json<serde_json::Value> {
    Json(crate::diagnostics::snapshot())
}

async fn version() -> Json<serde_json::Value> {
    Json(serde_json::json!({
        "version": option_env!("DASS_RELEASE_VERSION").unwrap_or("0.1.0-dev")
    }))
}

// Strict, bounded RFC 4648 decoding of the Basic header; not cryptography.
fn basic_credentials(value: &str) -> Option<(String, String)> {
    let (scheme, encoded) = value.split_once(' ')?;
    if !scheme.eq_ignore_ascii_case("Basic")
        || encoded.len() > 1024
        || encoded.is_empty()
        || !encoded.len().is_multiple_of(4)
    {
        return None;
    }
    let mut bytes = Vec::new();
    for (index, chunk) in encoded.as_bytes().chunks_exact(4).enumerate() {
        let digit = |byte| match byte {
            b'A'..=b'Z' => Some(byte - b'A'),
            b'a'..=b'z' => Some(byte - b'a' + 26),
            b'0'..=b'9' => Some(byte - b'0' + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        };
        let a = digit(chunk[0])?;
        let b = digit(chunk[1])?;
        bytes.push(a << 2 | b >> 4);
        if chunk[2] == b'=' {
            if chunk[3] != b'=' || b & 15 != 0 || index + 1 != encoded.len() / 4 {
                return None;
            }
        } else {
            let c = digit(chunk[2])?;
            bytes.push(b << 4 | c >> 2);
            if chunk[3] == b'=' {
                if c & 3 != 0 || index + 1 != encoded.len() / 4 {
                    return None;
                }
            } else {
                bytes.push(c << 6 | digit(chunk[3])?);
            }
        }
    }
    let decoded = String::from_utf8(bytes).ok()?;
    let (username, password) = decoded.split_once(':')?;
    if !valid_identifier(username)
        || password.is_empty()
        || password.len() > 512
        || password.chars().any(char::is_control)
    {
        return None;
    }
    Some((username.to_owned(), password.to_owned()))
}

async fn authenticate(State(state): State<AdminState>, request: Request, next: Next) -> Response {
    let mut response = authenticate_inner(state, request, next).await;
    for (name, value) in [
        ("cache-control", "no-store"),
        ("x-content-type-options", "nosniff"),
        ("referrer-policy", "no-referrer"),
        ("x-frame-options", "DENY"),
        (
            "content-security-policy",
            "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self' https://api.github.com; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        ),
    ] {
        response.headers_mut().insert(
            axum::http::HeaderName::from_static(name),
            axum::http::HeaderValue::from_static(value),
        );
    }
    response
}

// No Debug/Serialize: the hash is retained only to reject stale administrative
// writes if the actor is reset or removed while a request is in flight.
#[derive(Clone)]
struct AdminIdentity {
    username: String,
    password_hash: String,
    must_change_password: bool,
    write_access: Option<Arc<OwnedRwLockWriteGuard<()>>>,
}

fn admit_admin_verification(state: &AdminState) -> Result<(), StatusCode> {
    let mut rate = state
        .rate
        .lock()
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    if rate.0.elapsed() >= Duration::from_secs(1) {
        *rate = (Instant::now(), 0);
    }
    if rate.1 >= 8 {
        return Err(StatusCode::TOO_MANY_REQUESTS);
    }
    rate.1 += 1;
    Ok(())
}

fn password_matches(password: &str, password_hash: &str) -> Result<bool, &'static str> {
    let hash = validated_hash(password_hash)?;
    Ok(Argon2::default()
        .verify_password(password.as_bytes(), &hash)
        .is_ok())
}

async fn authenticate_inner(state: AdminState, mut request: Request, next: Next) -> Response {
    // Custom non-simple header + JSON writes require a same-origin JS request.
    // No admin CORS/preflight grants; Basic browser credentials alone cannot CSRF.
    let cross_site = request
        .headers()
        .get("sec-fetch-site")
        .is_some_and(|site| site == "cross-site");
    let write_request =
        request.method() != axum::http::Method::GET && request.method() != axum::http::Method::HEAD;
    let valid_write_headers = request
        .headers()
        .get("x-dass-admin")
        .is_some_and(|value| value == "1")
        && request
            .headers()
            .get(header::CONTENT_TYPE)
            .is_some_and(|value| value == "application/json");
    if cross_site || (write_request && !valid_write_headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    if request
        .headers()
        .get_all(header::AUTHORIZATION)
        .iter()
        .count()
        != 1
    {
        return challenge();
    }
    let authorization = request
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok());
    let Some(authorization) = authorization else {
        return challenge();
    };
    let basic = basic_credentials(authorization);
    let bearer = authorization.strip_prefix("Bearer ").map(str::to_owned);
    if basic.is_none() && bearer.is_none() {
        return challenge();
    }
    if let Err(status) = admit_admin_verification(&state) {
        return status.into_response();
    }
    // Keep the authorization check and handler in the same read/write scope.
    // A role change cannot race another request into acting on an old grant.
    let (write_access, _read_access) = if write_request {
        (
            Some(Arc::new(state.access.clone().write_owned().await)),
            None,
        )
    } else {
        (None, Some(state.access.read().await))
    };
    let Ok(permit) = state.workers.clone().try_acquire_owned() else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    let path = state.path.clone();
    let sessions = state.signaling.web_sessions.clone();
    let verification_write_access = write_access.clone();
    let verified =
        tokio::task::spawn_blocking(move || -> Result<Option<AdminIdentity>, &'static str> {
            let _permit = permit;
            let database = Database::existing(path)?;
            let (username, password, web_hash) = if let Some((username, password)) = basic {
                (username, Some(password), None)
            } else if let Some(grant) = bearer.and_then(|token| sessions.authorize(&token)) {
                (grant.username, None, Some(grant.password_hash))
            } else {
                return Ok(None);
            };
            let Some((password_hash, must_change_password)) = database.administrator(&username)?
            else {
                return Ok(None);
            };
            let authenticated = match password {
                Some(password) => password_matches(&password, &password_hash)?,
                None => !must_change_password && web_hash.as_ref() == Some(&password_hash),
            };
            if !authenticated {
                return Ok(None);
            }
            // A credential removed/reset during verification cannot authorize this request.
            if database.administrator(&username)?
                != Some((password_hash.clone(), must_change_password))
            {
                return Ok(None);
            }
            Ok(Some(AdminIdentity {
                username,
                password_hash,
                must_change_password,
                write_access: verification_write_access,
            }))
        })
        .await;
    let identity = match verified {
        Ok(Ok(Some(identity))) => identity,
        Ok(Ok(None)) => return challenge(),
        _ => return StatusCode::SERVICE_UNAVAILABLE.into_response(),
    };
    if identity.must_change_password {
        let path = request.uri().path();
        let setup_asset =
            request.method() == axum::http::Method::GET && path == "/admin/api/administrators";
        let own_password_change = request.method() == axum::http::Method::PUT
            && path == format!("/admin/api/administrators/{}", identity.username);
        if !setup_asset && !own_password_change {
            if path.starts_with("/admin/api/") {
                return (
                    StatusCode::FORBIDDEN,
                    "change the initial administrator password first",
                )
                    .into_response();
            }
            return Redirect::temporary("/admin/administrators").into_response();
        }
    }
    request.extensions_mut().insert(identity);
    let response = next.run(request).await;
    drop(write_access);
    response
}

async fn administrators(
    State(state): State<AdminState>,
    Extension(identity): Extension<AdminIdentity>,
) -> Response {
    match tokio::task::spawn_blocking(move || Database::existing(state.path)?.administrators()).await {
        Ok(Ok(administrators)) => Json(serde_json::json!({
            "current_username": identity.username,
            "must_change_password": identity.must_change_password,
            "administrators": administrators.into_iter().map(|(username, must_change_password)| serde_json::json!({ "username": username, "must_change_password": must_change_password })).collect::<Vec<_>>(),
        })).into_response(),
        _ => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AdministratorEdit {
    password: String,
}

async fn save_administrator(
    State(state): State<AdminState>,
    Extension(identity): Extension<AdminIdentity>,
    Path(username): Path<String>,
    Json(edit): Json<AdministratorEdit>,
) -> Response {
    edit_administrator(state, identity, username, Some(edit.password)).await
}

async fn remove_administrator(
    State(state): State<AdminState>,
    Extension(identity): Extension<AdminIdentity>,
    Path(username): Path<String>,
) -> Response {
    edit_administrator(state, identity, username, None).await
}

async fn edit_administrator(
    state: AdminState,
    identity: AdminIdentity,
    username: String,
    password: Option<String>,
) -> Response {
    let Ok(permit) = state.workers.clone().try_acquire_owned() else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    match tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let _write_access = identity.write_access;
        let database = Database::existing(state.path.clone())?;
        database
            .edit_administrator(
                &identity.username,
                &identity.password_hash,
                &username,
                password.as_deref(),
            )
            .inspect_err(|&error| {
                if error == ADMINISTRATOR_COMMIT_ERROR {
                    state.sender.send_replace(Arc::new(InviteStore::default()));
                }
            })?;
        state.reload_signaling_accounts(&database)
    })
    .await
    {
        Ok(Ok(())) => StatusCode::NO_CONTENT.into_response(),
        Ok(Err(ADMINISTRATOR_COMMIT_ERROR)) => StatusCode::SERVICE_UNAVAILABLE.into_response(),
        Ok(Err(error)) => (StatusCode::BAD_REQUEST, error).into_response(),
        Err(_) => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}

fn challenge() -> Response {
    (
        StatusCode::UNAUTHORIZED,
        [(
            header::WWW_AUTHENTICATE,
            "Basic realm=\"DASS administration\", charset=\"UTF-8\"",
        )],
    )
        .into_response()
}

async fn users(State(state): State<AdminState>) -> Response {
    let Ok(Ok(document)) =
        tokio::task::spawn_blocking(move || Database::existing(state.path)?.document()).await
    else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    let users: Vec<_> = document
        .users
        .iter()
        .map(|user| {
            serde_json::json!({
                "username": user.username, "display_name": user.display_name,
            })
        })
        .collect();
    Json(users).into_response()
}

async fn status(State(state): State<AdminState>) -> Response {
    let Ok(snapshot) = state.signaling.admin_snapshot() else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    Json(snapshot).into_response()
}

async fn settings(State(state): State<AdminState>) -> Response {
    match tokio::task::spawn_blocking(move || {
        let saved = Database::existing(state.path)?.settings()?;
        let active = state
            .running_settings
            .ok_or("running settings unavailable")?;
        Ok::<_, &'static str>(serde_json::json!({
            "restart_required": saved != active,
            "saved": saved, "active": active,
            "read_only": Settings::read_only_keys(),
        }))
    })
    .await
    {
        Ok(Ok(value)) => Json(value).into_response(),
        _ => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}

async fn save_settings(
    State(state): State<AdminState>,
    Extension(identity): Extension<AdminIdentity>,
    Json(settings): Json<Settings>,
) -> Response {
    let Ok(permit) = state.workers.clone().try_acquire_owned() else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    match tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let _write_access = identity.write_access;
        Database::existing(state.path)?.save_settings(&settings)
    })
    .await
    {
        Ok(Ok(())) => StatusCode::NO_CONTENT.into_response(),
        Ok(Err(error)) => (StatusCode::BAD_REQUEST, error).into_response(),
        Err(_) => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UserEdit {
    password: Option<String>,
    display_name: Option<String>,
}

async fn save_user(
    State(state): State<AdminState>,
    Extension(identity): Extension<AdminIdentity>,
    Path(username): Path<String>,
    Json(edit): Json<UserEdit>,
) -> Response {
    if let Err(error) = validate_user_fields(&username, edit.display_name.as_deref()) {
        return (StatusCode::BAD_REQUEST, error).into_response();
    }
    mutate(state, identity, move |database, document| {
        if database.administrator(&username)?.is_some() {
            return Err("manage administrator accounts through Administrators");
        }
        let position = document
            .users
            .iter()
            .position(|user| user.username == username);
        if position.is_none() && document.users.len() >= MAX_USERS {
            return Err("account limit reached");
        }
        let mut user = if let Some(password) = edit.password.filter(|password| !password.is_empty())
        {
            create_user(username, &password, edit.display_name.clone())?
        } else {
            position
                .map(|index| document.users[index].clone())
                .ok_or("new users require a password")?
        };
        user.display_name = edit.display_name;
        if let Some(index) = position {
            document.users[index] = user;
        } else {
            document.users.push(user);
        }
        Ok(())
    })
    .await
}

async fn remove_user(
    State(state): State<AdminState>,
    Extension(identity): Extension<AdminIdentity>,
    Path(username): Path<String>,
) -> Response {
    mutate(state, identity, move |_, document| {
        let index = document
            .users
            .iter()
            .position(|user| user.username == username)
            .ok_or("user not found")?;
        document.users.remove(index);
        Ok(())
    })
    .await
}

async fn disconnect(
    State(state): State<AdminState>,
    Extension(identity): Extension<AdminIdentity>,
) -> Response {
    mutate(state, identity, |_, _| Ok(())).await
}

/// Close one live session. The panel may end a session; it never gains the
/// ability to receive the stream it stopped.
async fn disconnect_session(
    State(state): State<AdminState>,
    Path(session_id): Path<String>,
) -> Response {
    if session_id.is_empty() || session_id.len() > 128 {
        return (StatusCode::BAD_REQUEST, "invalid session").into_response();
    }
    match state.signaling.disconnect_session(&session_id) {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err("session not found") => (StatusCode::NOT_FOUND, "session not found").into_response(),
        Err(error) => (StatusCode::SERVICE_UNAVAILABLE, error).into_response(),
    }
}

/// Stop one publisher's stream. The publisher's teardown ends its approved
/// viewer routes with it.
async fn stop_stream(
    State(state): State<AdminState>,
    Path(publisher_id): Path<String>,
) -> Response {
    if publisher_id.is_empty() || publisher_id.len() > 128 {
        return (StatusCode::BAD_REQUEST, "invalid stream").into_response();
    }
    match state.signaling.stop_stream(&publisher_id) {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err("stream not found") => (StatusCode::NOT_FOUND, "stream not found").into_response(),
        Err(error) => (StatusCode::SERVICE_UNAVAILABLE, error).into_response(),
    }
}

async fn mutate(
    state: AdminState,
    identity: AdminIdentity,
    change: impl FnOnce(&Database, &mut AdminDocument) -> Result<(), &'static str> + Send + 'static,
) -> Response {
    let Ok(permit) = state.workers.clone().try_acquire_owned() else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    match tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let _write_access = identity.write_access;
        state.update(change)
    })
    .await
    {
        Ok(Ok(())) => StatusCode::NO_CONTENT.into_response(),
        Ok(Err(error)) => (StatusCode::BAD_REQUEST, error).into_response(),
        Err(_) => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::{Body, to_bytes};
    use tower::ServiceExt;

    struct TestDirectory(PathBuf);

    impl TestDirectory {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "dass-panel-test-{}",
                crate::auth::random_identifier().unwrap()
            ));
            std::fs::create_dir(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TestDirectory {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(self.0.join("policy.json"));
            let _ = std::fs::remove_dir(&self.0);
        }
    }

    fn fixture() -> (TestDirectory, AdminState, watch::Receiver<Arc<InviteStore>>) {
        fixture_with_bootstrap(false)
    }

    fn fixture_with_bootstrap(
        bootstrap: bool,
    ) -> (TestDirectory, AdminState, watch::Receiver<Arc<InviteStore>>) {
        let directory = TestDirectory::new();
        let path = directory.0.join("policy.json");
        AdminDocument::load_or_seed(&path, r#"{"version":2,"users":[]}"#).unwrap();
        let database = Database::existing(path.clone()).unwrap();
        if !bootstrap {
            let user = create_user("admin".into(), "a long admin password", None).unwrap();
            database.provision(user, true).unwrap();
        }
        let (sender, receiver) = watch::channel(Arc::new(database.store().unwrap()));
        let state = AdminState::new(path, sender, SignalingState::new(receiver.clone()));
        (directory, state, receiver)
    }

    fn request(path: &str, method: &str, auth: bool, body: &str) -> Request {
        let mut request = axum::http::Request::builder().uri(path).method(method);
        if auth {
            request = request.header(
                header::AUTHORIZATION,
                "Basic YWRtaW46YSBsb25nIGFkbWluIHBhc3N3b3Jk",
            );
        }
        if method != "GET" {
            request = request
                .header("x-dass-admin", "1")
                .header(header::CONTENT_TYPE, "application/json");
        }
        request.body(Body::from(body.to_owned())).unwrap()
    }

    #[tokio::test]
    async fn api_routes_require_basic_auth_and_embedded_assets_are_gone() {
        let (_directory, state, _) = fixture();
        let app = router(state);
        for path in [
            "/admin/api/users",
            "/admin/api/status",
            "/admin/api/logs",
            "/admin/api/version",
            "/admin/api/settings",
            "/admin/api/administrators",
        ] {
            let response = app
                .clone()
                .oneshot(request(path, "GET", false, ""))
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
            assert!(response.headers().contains_key(header::WWW_AUTHENTICATE));
            assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        }
        // The embedded panel moved to dass-web: legacy page/asset paths are
        // not served by this origin anymore, with or without credentials.
        for path in [
            "/admin",
            "/admin/users",
            "/admin/rooms",
            "/admin/streams",
            "/admin/settings",
            "/admin/administrators",
            "/admin/app.js",
            "/admin/updates.js",
            "/admin/style.css",
        ] {
            let response = app
                .clone()
                .oneshot(request(path, "GET", true, ""))
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::NOT_FOUND);
        }
        let response = app
            .oneshot(request("/admin/api/version", "GET", true, ""))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert!(response.headers().contains_key("content-security-policy"));
    }

    #[tokio::test]
    async fn authenticated_version_reports_the_compiled_release() {
        let (_directory, state, _) = fixture();
        let response = router(state)
            .oneshot(request("/admin/api/version", "GET", true, ""))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let bytes = to_bytes(response.into_body(), 4096).await.unwrap();
        let document: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(
            document["version"],
            option_env!("DASS_RELEASE_VERSION").unwrap_or("0.1.0-dev")
        );
    }

    #[tokio::test]
    async fn browser_credentials_alone_cannot_write_cross_origin() {
        let (_directory, state, _) = fixture();
        let app = router(state);
        let mut missing_header = request("/admin/api/disconnect", "POST", true, "{}");
        missing_header.headers_mut().remove("x-dass-admin");
        assert_eq!(
            app.clone().oneshot(missing_header).await.unwrap().status(),
            StatusCode::FORBIDDEN
        );
        let mut cross_site = request("/admin/api/disconnect", "POST", true, "{}");
        cross_site
            .headers_mut()
            .insert("sec-fetch-site", "cross-site".parse().unwrap());
        assert_eq!(
            app.clone().oneshot(cross_site).await.unwrap().status(),
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            app.oneshot(request("/admin/api/disconnect", "POST", false, "{}"))
                .await
                .unwrap()
                .status(),
            StatusCode::UNAUTHORIZED
        );
    }

    #[tokio::test]
    async fn short_password_returns_an_actionable_error_without_changing_policy() {
        let (directory, state, receiver) = fixture();
        let app = router(state);
        let edit = serde_json::json!({
            "password": "short-value", "display_name": "Test"
        });
        let response = app
            .clone()
            .oneshot(request(
                "/admin/api/users/test",
                "PUT",
                true,
                &edit.to_string(),
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        let body = to_bytes(response.into_body(), 1024).await.unwrap();
        assert_eq!(
            std::str::from_utf8(&body).unwrap(),
            "Password must contain 12–512 UTF-8 bytes."
        );
        assert!(!receiver.has_changed().unwrap());
        let restored = AdminDocument::load_or_seed(
            &directory.0.join("policy.json"),
            r#"{"version":2,"users":[]}"#,
        )
        .unwrap();
        assert!(restored.users.is_empty());
    }

    #[tokio::test]
    async fn account_crud_persists_without_exposing_passwords_and_notifies_sessions() {
        let (directory, state, mut receiver) = fixture();
        let app = router(state);
        let edit = serde_json::json!({"password":"a long user password", "display_name":"Alice"});
        let response = app
            .clone()
            .oneshot(request(
                "/admin/api/users/alice",
                "PUT",
                true,
                &edit.to_string(),
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::NO_CONTENT);
        assert!(receiver.has_changed().unwrap());
        let store = receiver.borrow_and_update().clone();
        assert!(
            store
                .verify_account("alice", "a long user password")
                .is_ok()
        );
        let response = app
            .clone()
            .oneshot(request("/admin/api/users", "GET", true, ""))
            .await
            .unwrap();
        let bytes = to_bytes(response.into_body(), 4096).await.unwrap();
        let text = String::from_utf8(bytes.to_vec()).unwrap();
        assert!(!text.contains("password"));
        assert!(!text.contains("argon2"));
        let restored = AdminDocument::load_or_seed(
            &directory.0.join("policy.json"),
            r#"{"version":2,"users":[]}"#,
        )
        .unwrap();
        assert!(
            restored
                .store()
                .unwrap()
                .verify_account("alice", "a long user password")
                .is_ok()
        );
        // Password reset replaces the credential and closes live sessions.
        let mut edit = edit;
        edit["password"] = serde_json::json!("a better user password");
        assert_eq!(
            app.clone()
                .oneshot(request(
                    "/admin/api/users/alice",
                    "PUT",
                    true,
                    &edit.to_string()
                ))
                .await
                .unwrap()
                .status(),
            StatusCode::NO_CONTENT
        );
        let store = receiver.borrow_and_update().clone();
        assert!(
            store
                .verify_account("alice", "a long user password")
                .is_err()
        );
        assert!(
            store
                .verify_account("alice", "a better user password")
                .is_ok()
        );
        assert_eq!(
            app.oneshot(request("/admin/api/users/alice", "DELETE", true, ""))
                .await
                .unwrap()
                .status(),
            StatusCode::NO_CONTENT
        );
        assert!(
            AdminDocument::load_or_seed(
                &directory.0.join("policy.json"),
                r#"{"version":2,"users":[]}"#
            )
            .unwrap()
            .users
            .is_empty()
        );
    }

    #[tokio::test]
    async fn disconnect_notifications_are_explicit_and_room_controls_are_gone() {
        let (_directory, state, receiver) = fixture();
        let app = router(state);
        // Room block/unblock controls were removed with room authority; rooms
        // are a read-only grouping view.
        assert_eq!(
            app.clone()
                .oneshot(request(
                    "/admin/api/rooms/room_1",
                    "PUT",
                    true,
                    r#"{"blocked":true}"#,
                ))
                .await
                .unwrap()
                .status(),
            StatusCode::NOT_FOUND
        );
        assert!(!receiver.has_changed().unwrap());
        assert_eq!(
            // Keep the router's watch sender alive through the notification assertion.
            app.clone()
                .oneshot(request("/admin/api/disconnect", "POST", true, "{}"))
                .await
                .unwrap()
                .status(),
            StatusCode::NO_CONTENT
        );
        assert!(receiver.has_changed().unwrap());
    }

    #[tokio::test]
    async fn stream_and_session_actions_require_authentication_and_a_known_id() {
        let (_directory, state, _) = fixture();
        let app = router(state);
        for path in [
            "/admin/api/sessions/missing/disconnect",
            "/admin/api/streams/missing/stop",
        ] {
            // Unauthenticated writes never reach the session owner.
            assert_eq!(
                app.clone()
                    .oneshot(request(path, "POST", false, "{}"))
                    .await
                    .unwrap()
                    .status(),
                StatusCode::UNAUTHORIZED
            );
            // An authenticated action for an unknown session or stream is refused.
            assert_eq!(
                app.clone()
                    .oneshot(request(path, "POST", true, "{}"))
                    .await
                    .unwrap()
                    .status(),
                StatusCode::NOT_FOUND
            );
        }
    }

    #[test]
    fn corrupt_persistent_policy_is_not_replaced_with_environment_seed() {
        let directory = TestDirectory::new();
        let path = directory.0.join("policy.json");
        std::fs::write(&path, "not-json").unwrap();
        assert!(AdminDocument::load_or_seed(&path, r#"{"version":2,"users":[]}"#).is_err());
        assert_eq!(std::fs::read_to_string(path).unwrap(), "not-json");
    }

    #[test]
    fn legacy_policy_documents_fail_closed_instead_of_silent_migration() {
        let directory = TestDirectory::new();
        let path = directory.0.join("policy.json");
        // Version-1 documents carried room grants, expiration, revocation and
        // login IP allowlists. They must not be reinterpreted or widened.
        for body in [
            r#"{"version":1,"users":[],"blocked_rooms":[]}"#,
            r#"{"version":2,"users":[],"blocked_rooms":[]}"#,
        ] {
            std::fs::write(&path, body).unwrap();
            assert!(AdminDocument::load_or_seed(&path, r#"{"version":2,"users":[]}"#).is_err());
        }
    }

    #[test]
    fn basic_decoder_is_strict_bounded_and_preserves_password_colons() {
        assert_eq!(
            basic_credentials("Basic YWxpY2U6cGFzczp3b3Jk").unwrap(),
            ("alice".into(), "pass:word".into())
        );
        assert_eq!(
            basic_credentials("basic YTpi").unwrap(),
            ("a".into(), "b".into())
        );
        for header in [
            "Bearer YTpi",
            "Basic YTpi====",
            "Basic YT=p",
            "Basic YTph=AAA",
            "Basic YTo=",
            "Basic /w==",
            "Basic YTpi\n",
            "Basic YTphAA==",
        ] {
            assert!(basic_credentials(header).is_none(), "{header}");
        }
    }

    #[test]
    fn admin_hashes_require_fixed_cost_and_unique_identities() {
        let user = create_user("admin".into(), "a long admin password", None).unwrap();
        let pair = format!("admin:{}", user.password_hash);
        assert_eq!(parse_credentials(&pair).unwrap().len(), 1);
        for input in [
            "".to_owned(),
            "admin:plaintext".into(),
            format!("{pair};{pair}"),
            format!("{pair};"),
            pair.replace("m=19456", "m=999999"),
        ] {
            assert!(parse_credentials(&input).is_err());
        }
    }

    #[tokio::test]
    async fn settings_persist_atomically_report_restart_and_cannot_enable_anonymous_access() {
        let (directory, state, receiver) = fixture();
        let database = Database::existing(directory.0.join("policy.json")).unwrap();
        let original = database.settings().unwrap();
        let app = router(state);
        let response = app
            .clone()
            .oneshot(request("/admin/api/settings", "GET", true, ""))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = to_bytes(response.into_body(), 16_384).await.unwrap();
        let snapshot: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(snapshot["restart_required"], false);
        assert_eq!(snapshot["saved"]["DASS_MAX_UNAUTHENTICATED_SESSIONS"], "0");
        let mut changed = original.clone();
        changed.0.insert("DASS_MAX_SESSIONS".into(), "64".into());
        let response = app
            .clone()
            .oneshot(request(
                "/admin/api/settings",
                "PUT",
                true,
                &serde_json::to_string(&changed).unwrap(),
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::NO_CONTENT);
        assert_eq!(database.settings().unwrap().0["DASS_MAX_SESSIONS"], "64");
        assert!(!receiver.has_changed().unwrap()); // no hot reload/disconnection
        let response = app
            .clone()
            .oneshot(request("/admin/api/settings", "GET", true, ""))
            .await
            .unwrap();
        let body = to_bytes(response.into_body(), 16_384).await.unwrap();
        let snapshot: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(snapshot["restart_required"], true);
        assert_eq!(snapshot["active"]["DASS_MAX_SESSIONS"], "128");
        for (key, value) in [
            ("DASS_MAX_UNAUTHENTICATED_SESSIONS", "1"),
            ("DASS_ADMIN_DATA_FILE", "/elsewhere"),
            ("DASS_MAX_SESSIONS", "0"),
        ] {
            let mut invalid = changed.clone();
            invalid.0.insert(key.into(), value.into());
            let response = app
                .clone()
                .oneshot(request(
                    "/admin/api/settings",
                    "PUT",
                    true,
                    &serde_json::to_string(&invalid).unwrap(),
                ))
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::BAD_REQUEST);
            assert!(database.settings().unwrap() == changed);
        }
    }

    fn with_authorization(mut request: Request, value: &'static str) -> Request {
        request
            .headers_mut()
            .insert(header::AUTHORIZATION, value.parse().unwrap());
        request
    }

    #[tokio::test]
    async fn default_login_only_allows_setup_until_a_strong_password_is_saved() {
        let (_directory, state, _) = fixture_with_bootstrap(true);
        let app = router(state);
        let default_request = |path: &str, method: &str, body: &str| {
            with_authorization(request(path, method, true, body), "Basic YWRtaW46YWRtaW4=")
        };
        // The setup page itself is served by dass-web now; on the Rust
        // origin the old page path is simply gone (404), while every
        // other API route stays forbidden below until setup completes.
        let response = app
            .clone()
            .oneshot(default_request("/admin/users", "GET", ""))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
        assert_eq!(
            app.clone()
                .oneshot(default_request("/admin/api/status", "GET", ""))
                .await
                .unwrap()
                .status(),
            StatusCode::FORBIDDEN
        );
        let response = app
            .clone()
            .oneshot(default_request("/admin/api/administrators", "GET", ""))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let bytes = to_bytes(response.into_body(), 4096).await.unwrap();
        let text = std::str::from_utf8(&bytes).unwrap();
        assert!(!text.contains("argon2"));
        assert!(!text.contains("password_hash"));
        let snapshot: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(snapshot["must_change_password"], true);
        assert_eq!(
            app.clone()
                .oneshot(default_request(
                    "/admin/api/administrators/other",
                    "PUT",
                    r#"{"password":"a long other password"}"#
                ))
                .await
                .unwrap()
                .status(),
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            app.clone()
                .oneshot(default_request(
                    "/admin/api/administrators/admin",
                    "PUT",
                    r#"{"password":"admin"}"#
                ))
                .await
                .unwrap()
                .status(),
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            app.clone()
                .oneshot(default_request(
                    "/admin/api/administrators/admin",
                    "PUT",
                    r#"{"password":"a long admin password"}"#
                ))
                .await
                .unwrap()
                .status(),
            StatusCode::NO_CONTENT
        );
        assert_eq!(
            app.clone()
                .oneshot(default_request("/admin/api/administrators", "GET", ""))
                .await
                .unwrap()
                .status(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            app.oneshot(request("/admin/api/status", "GET", true, ""))
                .await
                .unwrap()
                .status(),
            StatusCode::OK
        );
    }

    #[tokio::test]
    async fn administrator_crud_guards_last_admin_and_revokes_old_passwords_without_restart() {
        let (directory, state, receiver) = fixture();
        let app = router(state);
        assert_eq!(
            app.clone()
                .oneshot(request(
                    "/admin/api/administrators/admin",
                    "DELETE",
                    true,
                    "{}"
                ))
                .await
                .unwrap()
                .status(),
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            app.clone()
                .oneshot(request(
                    "/admin/api/administrators/other",
                    "PUT",
                    true,
                    r#"{"password":"a long other password"}"#
                ))
                .await
                .unwrap()
                .status(),
            StatusCode::NO_CONTENT
        );
        assert_eq!(
            app.clone()
                .oneshot(request(
                    "/admin/api/administrators/other",
                    "DELETE",
                    true,
                    "{}"
                ))
                .await
                .unwrap()
                .status(),
            StatusCode::NO_CONTENT
        );
        assert!(
            Database::existing(directory.0.join("policy.json"))
                .unwrap()
                .administrator("other")
                .unwrap()
                .is_none()
        );
        assert_eq!(
            app.clone()
                .oneshot(request(
                    "/admin/api/administrators/admin",
                    "PUT",
                    true,
                    r#"{"password":"a new admin password"}"#
                ))
                .await
                .unwrap()
                .status(),
            StatusCode::NO_CONTENT
        );
        assert_eq!(
            app.clone()
                .oneshot(request("/admin/api/status", "GET", true, ""))
                .await
                .unwrap()
                .status(),
            StatusCode::UNAUTHORIZED
        );
        let fresh = with_authorization(
            request("/admin/api/status", "GET", true, ""),
            "Basic YWRtaW46YSBuZXcgYWRtaW4gcGFzc3dvcmQ=",
        );
        assert_eq!(
            app.clone().oneshot(fresh).await.unwrap().status(),
            StatusCode::OK
        );
        let store = receiver.borrow();
        assert!(
            store
                .verify_account("admin", "a new admin password")
                .is_ok()
        );
        assert!(
            store
                .verify_account("admin", "a long admin password")
                .is_err()
        );
        assert!(
            store
                .verify_account("other", "a long other password")
                .is_ok()
        );
    }

    #[tokio::test]
    async fn valid_user_password_cannot_read_or_write_admin_data_after_demotion() {
        let (directory, state, _) = fixture();
        let database = Database::existing(directory.0.join("policy.json")).unwrap();
        database
            .provision(
                create_user("alice".into(), "a long alice password", None).unwrap(),
                true,
            )
            .unwrap();
        let app = router(state);
        let alice_request = |path, method, body| {
            with_authorization(
                request(path, method, true, body),
                "Basic YWxpY2U6YSBsb25nIGFsaWNlIHBhc3N3b3Jk",
            )
        };
        assert_eq!(
            app.clone()
                .oneshot(alice_request("/admin/api/settings", "GET", ""))
                .await
                .unwrap()
                .status(),
            StatusCode::OK
        );
        assert_eq!(
            app.clone()
                .oneshot(request(
                    "/admin/api/administrators/alice",
                    "DELETE",
                    true,
                    "{}"
                ))
                .await
                .unwrap()
                .status(),
            StatusCode::NO_CONTENT
        );
        assert!(
            database
                .store()
                .unwrap()
                .verify_account("alice", "a long alice password")
                .is_ok()
        );
        for (path, method, body) in [
            ("/admin/api/settings", "GET", ""),
            ("/admin/api/logs", "GET", ""),
            ("/admin/api/settings", "PUT", "{}"),
            (
                "/admin/api/users/bob",
                "PUT",
                r#"{"password":"a long bob password"}"#,
            ),
            (
                "/admin/api/administrators/alice",
                "PUT",
                r#"{"password":"a different password"}"#,
            ),
            ("/admin/api/disconnect", "POST", "{}"),
        ] {
            assert_eq!(
                app.clone()
                    .oneshot(alice_request(path, method, body))
                    .await
                    .unwrap()
                    .status(),
                StatusCode::UNAUTHORIZED,
                "{method} {path}"
            );
        }
    }

    #[tokio::test]
    async fn remembered_login_issues_a_scoped_cookie_and_logout_revokes_its_access() {
        let (_directory, state, _receiver) = fixture();
        let app = router(state);
        let login = axum::http::Request::builder()
            .uri("/web/api/session")
            .method("POST")
            .header("x-dass-web", "1")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                r#"{"username":"admin","password":"a long admin password"}"#,
            ))
            .unwrap();
        let response = app.clone().oneshot(login).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let cookie = response.headers()[header::SET_COOKIE].to_str().unwrap();
        assert!(cookie.contains("Path=/web/api/session"));
        assert!(cookie.contains("HttpOnly; Secure; SameSite=Strict"));
        let cookie = cookie.split(';').next().unwrap().to_owned();
        let body = to_bytes(response.into_body(), 2048).await.unwrap();
        let account: serde_json::Value = serde_json::from_slice(&body).unwrap();
        let bearer = format!("Bearer {}", account["token"].as_str().unwrap());
        let request_admin = || {
            axum::http::Request::builder()
                .uri("/admin/api/version")
                .header(header::AUTHORIZATION, bearer.as_str())
                .body(Body::empty())
                .unwrap()
        };
        assert_eq!(
            app.clone().oneshot(request_admin()).await.unwrap().status(),
            StatusCode::OK
        );
        let logout = axum::http::Request::builder()
            .uri("/web/api/session")
            .method("DELETE")
            .header("x-dass-web", "1")
            .header(header::COOKIE, cookie)
            .body(Body::empty())
            .unwrap();
        assert_eq!(
            app.clone().oneshot(logout).await.unwrap().status(),
            StatusCode::NO_CONTENT
        );
        assert_eq!(
            app.oneshot(request_admin()).await.unwrap().status(),
            StatusCode::UNAUTHORIZED
        );
    }

    #[tokio::test]
    async fn resume_without_cookie_is_signed_out_not_unauthorized() {
        let (_directory, state, _receiver) = fixture();
        let app = router(state);
        let signed_out = axum::http::Request::builder()
            .uri("/web/api/session")
            .method("PUT")
            .header("x-dass-web", "1")
            .body(Body::empty())
            .unwrap();
        assert_eq!(
            app.clone().oneshot(signed_out).await.unwrap().status(),
            StatusCode::NO_CONTENT
        );
        let bogus_cookie = axum::http::Request::builder()
            .uri("/web/api/session")
            .method("PUT")
            .header("x-dass-web", "1")
            .header(
                header::COOKIE,
                "__Secure-dass-session=0000000000000000000000000000000000000000000000000000000000000000",
            )
            .body(Body::empty())
            .unwrap();
        assert_eq!(
            app.oneshot(bogus_cookie).await.unwrap().status(),
            StatusCode::UNAUTHORIZED
        );
    }
}
