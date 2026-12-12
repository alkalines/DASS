# Spec Delta

## Purpose

Defines the web presentation layer for DASS: one Bun-compiled TanStack
Start/Nitro binary that serves the administrator interface and the user
interface, reaches parity with the removed Rust-embedded panel, and proxies
administrator API calls to the Rust backend without owning authentication,
accounts, signaling, or media.

## ADDED Requirements

### Requirement: One Bun-compiled binary serves the whole web interface

The web interface SHALL be built with Vite/Nitro using the Bun preset and
packaged as a single standalone `dass-web` executable (compiled with
`bun build --compile`, client assets embedded) that serves the
server-rendered pages, static assets, and the admin API proxy from that one
file. It SHALL be configured with the Rust backend's internal address and
the public signaling origin, and SHALL fail closed — serve no admin data —
when the backend address is missing or unreachable.

#### Scenario: Operator starts the compiled binary

- **WHEN** an operator runs the single `dass-web` executable with the backend address configured
- **THEN** the user interface, the administrator interface, their assets, and proxied admin API responses are all served by that one process with no `node_modules` install beside it

#### Scenario: Backend address is missing

- **WHEN** `dass-web` starts without a configured Rust backend address
- **THEN** it exits or refuses admin routes with a clear configuration error instead of serving pages that cannot reach the backend

### Requirement: Administrator interface reaches parity with the embedded panel

The administrator interface SHALL retain the embedded panel's capabilities
without granting media access. `/admin/users` SHALL manage both User and
Administrator roles in one view. `/admin/administrators` SHALL be reserved
for initial password setup and redirect to Users after setup.

#### Scenario: Administrator manages users and settings

- **WHEN** an authenticated administrator opens Users or Settings, or completes initial password setup
- **THEN** they can create/edit/remove users and administrators, see saved versus running settings with restart-required state, and perform the forced initial-password change exactly as the embedded panel allowed

#### Scenario: Administrator stops a stream without watching it

- **WHEN** an administrator stops a live stream or disconnects a session
- **THEN** the stream/session ends through the backend and the interface shows status only — no media, frames, or thumbnails are exposed to the administrator

### Requirement: Administrator authentication stays in the Rust backend

Rust SHALL verify HTTP Basic credentials or short-lived web access tokens and
check the current administrator role for every admin request. The web server
SHALL forward `Authorization` on `/admin/api/*` without logging or storing it,
preserving backend challenges and `no-store`. The browser SHALL keep admin
credentials in tab memory and send them only to the same-origin admin API.
Only the dedicated web session endpoint SHALL relay Rust's remembered-session cookie.

#### Scenario: Unauthenticated admin request is challenged by Rust

- **WHEN** a client requests `/admin/api/*` without administrator credentials
- **THEN** the backend's `401` Basic challenge reaches the browser through the proxy and no admin data is served

#### Scenario: Default administrator is forced through password setup

- **WHEN** the default administrator signs in with `must_change_password` set
- **THEN** only the administrators/setup flow is reachable and every other admin API call is refused until the initial password is changed, as today

#### Scenario: Admin write without the required headers is refused

- **WHEN** an admin API write arrives without the `x-dass-admin: 1` header or without a JSON content type
- **THEN** the backend refuses it and the proxy does not add the missing headers on the browser's behalf

### Requirement: The signed-in interface has one vertical sidebar

The web app SHALL show a responsive shadcn/ui sidebar after DASS sign-in.
The sidebar SHALL group the browser workspace separately from administration,
and SHALL show administrative navigation only after Rust verifies the
administrator role. An account that still requires password setup SHALL
only see the setup page until the password is changed.

#### Scenario: Signed-in regular user opens an admin URL

- **WHEN** a regular DASS user opens an administrator page
- **THEN** the Administration group stays hidden and the page shows that administrator access is required

#### Scenario: Administrator signs in from any web page

- **WHEN** Rust accepts the administrator credential and no password setup is required
- **THEN** the sidebar includes the Administration group and any admin data is still fetched through Rust's permission-checked API

### Requirement: The Rust backend no longer serves the embedded admin pages

After parity, the Rust backend SHALL NOT serve administrator HTML or assets
(the embedded `admin/index.html`, `app.js`, `style.css`, `updates.js`
routes are removed); requests for those assets from the Rust origin return
not-found. The `/admin/api/*` HTTP API, its authentication, and all its
response shapes SHALL remain unchanged — only the presentation layer moves.

#### Scenario: Old embedded asset is gone from the Rust origin

- **WHEN** a client requests `/admin/app.js` or `/admin/style.css` from the Rust backend after this change
- **THEN** the Rust backend responds not-found, while `/admin/api/status` continues to respond as before for authenticated administrators

### Requirement: The web server owns no accounts, signaling, or media

The compiled web binary SHALL be a presentation server only: it SHALL NOT
store accounts or password hashes, terminate or relay the `/v1/ws`
signaling protocol, accept publish/subscribe requests, or carry media
packets. The sole backend traffic it originates is the administrator HTTP
proxy hop (and read-only discovery) for deployments that reach it
directly. Rust remains the only authority for authentication, signaling,
admission, and media. In the shipped container deployment Rust relays
unmatched page/asset requests to `dass-web` over container loopback;
`/admin/api/*` and `/web/api/session` are Rust routes and never take
that hop, and no credentials cross it.

#### Scenario: Signaling is connected directly to the Rust backend

- **WHEN** the browser user interface opens its signaling connection
- **THEN** it connects to the Rust backend's WSS endpoint directly, and stopping or removing `dass-web` does not change backend signaling or media behavior for plugin clients

#### Scenario: UI requests relay internally; credentials do not

- **WHEN** a browser requests a page or asset from the Rust listener in the shipped container deployment
- **THEN** Rust relays that GET/HEAD request to the loopback `dass-web` process, stripping `Authorization` and cookie headers, with bounded request/response sizes, and returns the presentation unchanged

### Requirement: Web deployment is bounded and fails closed

In the shipped compose deployment `dass-web` and `dass-backend` SHALL run as
separate processes in one non-root, read-only container without added Linux
capabilities. Only the Rust server port SHALL be published (under the
existing backend bind rules); the `dass-web` listener SHALL bind container
loopback only and SHALL NOT be published, and Rust SHALL relay unmatched
UI requests to it as the internal upstream. Browser access outside local
development SHALL require HTTPS/WSS. Admin pages SHALL have strict CSP and
framing headers; admin API responses SHALL retain `no-store`. The web
process SHALL write per-request access logs (method, pathname, status,
duration only) to the container log.

#### Scenario: The backend container serves the web interface on the server port

- **WHEN** the shipped compose stack is started on a fresh host
- **THEN** hosts reach the UI, the Rust API and signaling on the one published server port, with no separate web port published, and the Rust backend's own publication rules are unchanged

#### Scenario: Web process exits

- **WHEN** `dass-web` exits while `dass-backend` is still running
- **THEN** Rust continues serving signaling and media in the existing container, and UI page requests fail closed with a relay-unavailable response instead of exposing the internal listener
