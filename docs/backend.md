# DASS backend: Docker-only development

Discord Alternative ScreenShare (DASS) uses one Rust backend executable. This
backend contains an Axum HTTP scaffold and a separate Rust protocol crate, not a
functioning SFU. Rust remains the sole backend/control plane/media authority; a
separate `dass-web` binary (`apps/web`, TanStack Start/Nitro compiled with Bun)
serves only the web presentation layer and proxies `/admin/api/*` to Rust — it
holds no accounts and never terminates signaling or media. See
[Web interface](#web-interface-dass-web) below and
[web-interface-spike.md](web-interface-spike.md). All Rust tooling runs inside Docker. Signaling types and
structural parsers are documented in [protocol.md](protocol.md). An optional
invite-backed HTTPS/WSS control plane now passes user-run Docker validation; see
[control-plane.md](control-plane.md). The media transport exists as an
experimental resource-bounded multi-publisher/viewer path with an explicit Internet mode; see
[public transport](public-transport.md). It is not a validated SFU and no
real-client media exchange has been proven.

## Prerequisites

For the administrator's bounded, copyable server/client JSON timeline, see
[administrator logs](diagnostics.md).

- Docker Engine with Compose >= 2.30 and permission to use the daemon.
- Network access to pull `rust:1.90.0-bookworm`, `debian:bookworm-slim` and crates.
- No host Rust, Cargo, Bun, encoder or media helper is required for backend work.

Image tags select the initial toolchain/OS but are not immutable digests. Pin
reviewed image digests before a production release. This scaffold is **local
development only** and must not be exposed publicly.

## Bootstrap and validate

Run from the repository root. A single command checks formatting, runs Clippy
with warnings denied, runs workspace tests and builds the locked release binary
and minimal runtime image:

```sh
docker compose build backend
```

To build, validate and start the backend in one command instead:

```sh
docker compose up -d --build backend
```

Checks fail the image build on error; they never reformat source automatically.
Docker may reuse successful check layers when their inputs are unchanged. Build
tools and test artifacts remain in intermediate stages, not the runtime image.
No separate tooling container needs to be started. This workflow still needs
Docker validation after its introduction; it is not runtime compatibility evidence.

There is no tooling Compose service or development Compose file. For occasional
source formatting or intentional dependency maintenance, use the existing
Dockerfile build stage directly. Match the container user to your host user:

```sh
docker build --target tooling -t dass-rust-tools .
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD:/workspace" dass-rust-tools cargo fmt --all
```

Use the Docker-generated `Cargo.lock` included in the checkout. The runtime build
deliberately requires it and uses `--locked`; dependency changes must be intentional.
If bootstrapping a checkout without a lockfile, generate it once inside Docker:

```sh
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD:/workspace" dass-rust-tools cargo generate-lockfile
```

Review dependencies/licenses and commit the result, rather than regenerating it
before every build.

### Recorded validation

The user's supplied Docker output confirms:

- Rust 1.90.0 tooling image built and formatting ran.
- Clippy with warnings denied passed.
- All 12 unit tests passed (11 backend, 1 protocol); doc tests passed with no cases.
- The locked release build and non-root runtime image built successfully.
- Docker Compose reported the backend container started.

The missing Buildx plugin warning was non-blocking: the classic builder completed
both images. These Dockerfiles do not require BuildKit-only features. Container
startup does not prove ongoing health or successful HTTP smoke checks; those are
still pending. No host Rust tooling was used.

The former tooling service and its cache-volume declarations have been removed.
Existing Docker volumes are not deleted automatically. Normal checks run inside
the image build without bind-mounting or rewriting source. The runtime image
still runs as UID 10001. No Docker socket permissions or host groups are changed.

The subsequent receive-only RTC spike introduces new manifest pins; its Docker
lockfile update, formatting, Clippy and all 37 Rust tests passed in the user's
Docker run. Locked builds, formatting check and provider-feature review then passed,
including non-root runtime image `c768ed04d118`. A subsequently added combined
WSS-to-DTLS/revocation test also passed with Docker formatting, Clippy and all
38 Rust tests. See [rtc-spike.md](rtc-spike.md).

The later one-publisher/one-viewer feasibility forwarding code and its new tests
passed user-run Docker formatting, Clippy and all 41 Rust tests. The user then
confirmed its locked workspace/backend image builds completed, without supplying
a new image ID or separate formatting-check output. Prior
receive-only image evidence does not validate this increment's runtime image;
see [forwarding-spike.md](forwarding-spike.md).

Tests cover development opt-in, configuration bounds, capability truthfulness,
liveness versus readiness, absent session APIs, HTTP method rejection, oversized
bodies, handler saturation and request timeout. They do not validate capture,
authentication, WebRTC, SFU forwarding or E2EE.

The later protocol-foundation validation supplied by the user passed formatting,
Clippy with warnings denied, 17 Rust tests (13 backend, four protocol), locked
debug/release builds, and the runtime image build. TypeScript generation freshness,
61 client tests and `git diff --check` also passed. This evidence predates the
new authentication/TLS/WSS increment. The user subsequently validated that
increment too: Clippy, all 33 Rust tests, locked debug/release builds and runtime
image build passed after enabling Axum's `original-uri` feature. See
[control-plane.md](control-plane.md) for network-test evidence and untested behavior.

## Run locally

```sh
docker compose up -d backend
docker compose logs backend
```

With no `.env` or `.secrets/backend.env`, TCP 8080 and UDP 50000/50001 are
published only on `127.0.0.1`; the UDP media listener is disabled. Inside the container the service
binds to `0.0.0.0:8080`; other containers on the Compose network may reach it, so
keep that network isolated. The runtime is non-root, read-only, has no Linux
capabilities, and is capped at 1 CPU, 256 MiB memory and 64 processes/threads.

Inspect endpoints in a temporary container on the backend's network namespace
(no host curl installation needed):

```sh
docker run --rm --network "container:$(docker compose ps -q backend)" curlimages/curl:8.12.1 -i http://127.0.0.1:8080/health/live
docker run --rm --network "container:$(docker compose ps -q backend)" curlimages/curl:8.12.1 -i http://127.0.0.1:8080/health/ready
docker run --rm --network "container:$(docker compose ps -q backend)" curlimages/curl:8.12.1 -i http://127.0.0.1:8080/v1/capabilities
```

Expected behavior, **not yet verified at runtime**:

| Endpoint | Expected response |
| --- | --- |
| `GET /health/live` | 204: process responds |
| `GET /health/ready` | 503: signaling and media are not implemented |
| `GET /v1/capabilities` | 200: protocol v1, stage `scaffold`, all media/security capabilities unavailable in default local Compose |
| Room, publish, subscribe and WebSocket paths | 404 in default local Compose; optional invite configuration adds `/v1/ws` only |

Readiness intentionally stays false; do not configure it as a liveness probe.
The capability document advertises no SDP/ICE or media endpoint. Logs contain
fixed lifecycle messages, not request URLs, headers, bodies or sensitive IDs.

### Equibop discovery and CORS

The local-development scaffold permits credential-free browser reads of
`GET /v1/capabilities` (and its implicit HEAD response) only from the exact
origin `https://discord.com`. It returns `Access-Control-Allow-Origin` for that
origin and `Vary: Origin`, without a wildcard or credential permission. Other
origins, routes and write/preflight methods receive no CORS permission. The
plugin's discovery fetch is a simple GET without custom headers; no preflight
support is needed for that request. CORS is not authentication or authorization
and does not make this scaffold safe to expose publicly. Without TLS/invite
configuration, startup still fails closed unless isolated local development is
explicitly enabled. TLS/control network tests pass in Docker, but a built image
and those tests are not a production deployment/security audit.

After this change, rebuild/recreate the local backend from the **DASS repository
root**:

```sh
docker compose build backend
docker compose up -d backend
curl -i -H 'Origin: https://discord.com' http://localhost:8080/v1/capabilities
```

Expect HTTP 200, scaffold JSON and
`Access-Control-Allow-Origin: https://discord.com`. Then click **Check backend
capabilities** in DASS settings. This corrects the missing CORS header, not
unrelated CSP, mixed-content or local-network policy failures. No plugin rebuild
is needed for this backend-only fix. Media remains unavailable.

The pre-fix endpoint was reachable with HTTP 200 but lacked CORS headers. Tests
for the exact-origin policy and route/method isolation were added. Docker access
was denied in the agent session, so the CORS change has not been compiled,
formatted, tested or rebuilt by the agent; validate it with the Docker-only
commands above and the workspace checks before relying on it.

Stop the local container gracefully (SIGTERM):

```sh
docker compose down
```

This preserves named caches. Do not add `--volumes` unless you intentionally want
to discard build caches. Runtime SIGINT/SIGTERM asks Axum to drain; Compose waits
10 seconds before forcing termination. Requests have a five-second processing
timeout. The new bounded listener adds socket admission, initial-I/O deadlines and
a maximum connection lifetime; its automated tests pass, but it is not complete
per-IP denial-of-service protection.

## Web interface (`dass-web`)

Compose runs one non-root, read-only, capability-free `backend` container
with two executables:

- `dass-backend` serves `/health/*`, `/v1/capabilities`, `/v1/ws`
  (signaling), `/admin/api/*` and `/web/api/session` on `8080`, plus the
  UDP media pair.
- `dass-web` serves the browser and administrator pages on container
  loopback `127.0.0.1:3000`, which Compose does **not** publish. Only the
  Rust server port is published: Rust relays unmatched GET/HEAD page and
  asset requests internally to `dass-web` (`DASS_WEB_UPSTREAM_ADDR`), so
  the UI, admin API and signaling share the one server origin and port.
  The relay strips `Authorization`/cookie headers, bounds every read
  (64 KiB headers/request, 4 MiB response), and fails closed with `502`
  if the web process is down while Rust signaling/media keep serving.
  When `dass-web` is reached directly (standalone dev/binary runs) it
  still forwards `/admin/api/*` and fetches discovery over its configured
  backend address. Rust authenticates all admin requests; the web tier
  stores no credentials and logs none.

```sh
docker compose up -d --build --remove-orphans backend
docker compose logs backend
```

`--remove-orphans` removes the old `web` container when upgrading from the
two-service layout. The SQLite volume is retained.

With `DASS_INSECURE_LOCAL_DEV=true`, open the normal server port —
`http://127.0.0.1:8080` or `http://localhost:8080` on the Docker host
(the same port as the Rust API; there is no separate web port anymore).
`docker compose logs backend` shows both processes: Rust tracing lines
and `[dass-web]` per-request lines (method, pathname, status, duration
only — never query strings, headers or bodies). The web binary defaults to
`http://127.0.0.1:8080` upstream. In TLS mode it defaults to
`https://127.0.0.1:8080`. When the certificate covers a LAN IP or DNS name
instead of `127.0.0.1`, set that name in `.env` or `.secrets/backend.env`
(values in `.secrets/backend.env` take precedence):

```dotenv
DASS_BACKEND_TLS_SERVER_NAME=192.168.1.10
DASS_BACKEND_TLS_CA_FILE=/run/dass/backend-ca.pem
DASS_SIGNALING_URL=wss://192.168.1.10:8080/v1/ws
```

Use your own certificate's SAN and the signaling address reachable by the
browser. For a private CA, place its public PEM (or the self-signed server
certificate) under `.secrets/runtime/`, which is already mounted at
`/run/dass`. Omit the CA file setting if the issuer is already trusted. A
certificate verification failure returns `502`; a configured CA file that
cannot be read returns `503`.

Browser signaling connects **directly to Rust** (`DASS_SIGNALING_URL`), never
through `dass-web`. The Rust WS upgrade accepts the exact
`https://discord.com` origin (plugin) plus the exact origins configured in
`DASS_WEB_ORIGINS` in `.secrets/backend.env` (when unset, Rust defaults to
both loopback origins on the server port). Set it to the exact page origin
as shown in the browser address bar — scheme, host/IP and port, no path
or trailing slash (for example `https://192.168.1.10:8080`) — and verify
with `docker compose exec backend printenv DASS_WEB_ORIGINS`. A rejected
upgrade logs `signaling upgrade rejected` with `code="origin"` (and the
rejected origin value) in `docker compose logs backend`. For LAN access
outside insecure local development, serve the server port itself through
your HTTPS reverse proxy (it terminates at Rust, which relays the UI
internally) and set `DASS_WEB_ORIGINS` to the exact HTTPS origin. The
browser still connects directly to Rust over WSS.

Build the binary without Docker (client tooling may run on the host), from
the repository root:

```sh
cd apps/web
bun install --frozen-lockfile
bun scripts/compile.mjs         # produces apps/web/dist/dass-web
DASS_BACKEND_URL=http://127.0.0.1:8080 DASS_SIGNALING_URL=ws://127.0.0.1:8080/v1/ws ./dist/dass-web
```

Or run the uncompiled Nitro output with `bun run start` in `apps/web` (same
environment contract; the compiled binary is the shipped artifact — see
[web-interface-spike.md](web-interface-spike.md)).

Browser watch/share support is intended where the browser supports WebRTC
E2EE media and (for sharing) `getDisplayMedia` in a secure context; phones
without screen capture are watch-only. Runtime browser↔plugin
interoperability is **not yet verified** — see the acceptance notes in
[README.md](../README.md#host-a-backend) and the OpenSpec change. No
production-readiness or validated-E2EE claim is made.

No STUN or TURN server is used or configured — not for the browser client,
not for the plugin, and not by the backend. Both clients create their peer
with an empty ICE server list, and the backend's per-session ICE-lite
handling on the two shared UDP media ports is connectivity checking bound
to the session's ICE credentials, not address discovery. See
[public transport](public-transport.md) for the no-third-party-STUN rule,
which now also holds for the web client.

Browsers commonly hide their local addresses behind mDNS (`.local`)
candidate names that JavaScript must not resolve. DASS strips such
unusable candidate lines from the offer instead of failing:

- **LAN auto-admission** (`DASS_RTC_AUTO_LAN_PEERS=true`, local mode): a
  candidate-less offer is accepted. The backend learns the client's
  media endpoint peer-reflexively from a connectivity check that
  carries the session's ICE credentials and originates from the IP
  observed on the authenticated signaling connection (private or
  loopback, non-privileged port). No enterprise local-IP policy and no
  STUN server are needed.
- **Public mode**: unchanged — candidate-less offers were already
  accepted and endpoints are learned the same way from the observed
  globally routable peer.
- **Static allowlist mode** (auto-admission off): unchanged and strict.
  Only exactly configured or trusted endpoints are admitted, and the
  client must signal at least one usable literal candidate. An
  mDNS-only browser fails closed there with the existing preparation
  error rather than being admitted implicitly.

The browser ICE agent still owns its real host sockets internally (mDNS
masking hides addresses only from JavaScript and signaling), so it can
answer connectivity checks from the server candidate in the backend's
answer. If UDP itself is blocked, publish/watch still fails with the
existing connection diagnostic; no external server is contacted as a
fallback.

**Keep me signed in** stores an opaque, Secure, HttpOnly cookie for up to
seven days in browsers that accept secure cookies for the web origin
(use HTTPS outside loopback testing). The password stays out of browser
storage. Rust holds the remembered sessions in memory, exchanges the
cookie for a short-lived access token, and checks the current account
and administrator role. Signing out revokes the session; password
changes and backend restarts invalidate remembered sign-ins.

## Configuration

**SQLite migration:** accounts, administrators and the resource/LAN settings
below now live in SQLite. Environment values seed them only once; subsequent
edits belong in `/admin/settings` and require restart. See
[SQLite migration and provisioning](sqlite.md) before upgrading. TLS/network
bootstrap inputs remain environment-based. Legacy account-generation instructions
describe import seeds, not live storage.

`compose.yaml` is the only Compose file. `.env.example` documents the opt-in LAN
settings: copy it to `.env` and edit the two IPs for your host. Never select a
non-loopback `DASS_BIND_IP` while `DASS_INSECURE_LOCAL_DEV=true`. TLS/authentication
variables belong in `.secrets/backend.env`, loaded without interpolation (raw
format). Only `.secrets/runtime` is mounted read-only into the backend as
`/run/dass`; keep password source files out of it. See
[LAN account setup](lan-accounts.md) for user generation, permissions and startup.
Without those private files, the default is local setup/discovery without media;
new account-mode databases also provide the mandatory administrator setup page.

| Variable | Default | Behavior |
| --- | --- | --- |
| `DASS_INSECURE_LOCAL_DEV` | unset | Exactly `true` permits isolated loopback/container plaintext; otherwise TLS files are required; no accounts means no client access |
| `DASS_TLS_CERT_FILE`, `DASS_TLS_KEY_FILE` | unset | Configure both for TLS 1.3; never combine with insecure mode |
| `DASS_DATABASE_FILE` | `/var/lib/dass/dass.sqlite3` | Persistent SQLite database and journal directory must be writable |
| `DASS_INVITE_FILE` | unset | One-time legacy invitation import; never combine with account policy |
| `DASS_USERS` | unset | One-time bounded account seed; existing legacy policy takes precedence |
| `DASS_LISTEN_ADDR` | `127.0.0.1:8080` | Literal IP/port; Compose sets `0.0.0.0:8080` for container networking |
| `DASS_MAX_CONCURRENT_REQUESTS` | 128 | 1–1024; immediately reject excess active HTTP handlers with 503 |
| `DASS_MAX_CONTROL_MESSAGE_BYTES` | 16384 | 1024–16384; caps HTTP bodies/WS messages |
| `DASS_TRANSPORT_MODE` | `local` | `local` is the LAN test environment; `public` is the Internet target and refuses plaintext and LAN allowlists |
| `DASS_MAX_SESSIONS` | 128 | 1–4096 authenticated signaling sessions |
| `DASS_MAX_UNAUTHENTICATED_SESSIONS` | 0 | Read-only; anonymous access prohibited |
| `DASS_MAX_LOGIN_HANDSHAKES` | 16 | 1–256 bounded short-lived login handshakes |
| `DASS_MAX_TCP_CONNECTIONS` | 128 | 1–4096 accepted TCP connections, including handshakes |
| `DASS_MAX_PASSWORD_VERIFICATIONS` | 2 | 1–16 concurrent password hashes |
| `DASS_RTC_SPIKE` | unset | Enables the media transport; requires TLS signaling |
| `DASS_RTC_BIND_IP`, `DASS_RTC_ADVERTISED_IP` | unset | Bind and advertised media addresses; same family, and the advertised address must be globally routable in the public mode |
| `DASS_RTC_FIRST_PORT` | unset | First UDP media port; the transport binds two consecutive ports |
| `DASS_RTC_AUTO_LAN_PEERS`, `DASS_RTC_ALLOWED_PEERS`, `DASS_RTC_TRUSTED_CLIENT_IPS` | unset | Local-mode test tools only; the public mode refuses them |
| `DASS_MAX_MEDIA_SESSIONS` | 4 | 1–64 concurrent publisher uploads plus viewer subscriptions; independent of the fixed two-port UDP pair |
| `DASS_MAX_PACKETS_PER_SECOND` | 2000 | 1–20000 UDP datagrams per media session |
| `DASS_MAX_INGRESS_BYTES_PER_SECOND` | 2000000 | Media bytes per session per second |
| `DASS_MAX_EGRESS_BYTES_PER_SECOND` | 4000000 | Forwarded bytes per session per second |
| `DASS_WEB_ORIGINS` | unset (= loopback `8080` origins in Rust) | Set in `.secrets/backend.env` (not compose `environment:`, whose default would shadow `env_file`): comma-separated exact browser origins allowed on the `/v1/ws` upgrade besides `https://discord.com`; invalid values fail startup |
| `DASS_BACKEND_URL` | unset | `dass-web` only: internal Rust backend base URL for the admin proxy/discovery; missing = admin fails closed |
| `DASS_SIGNALING_URL` | unset | `dass-web` only: public signaling URL handed to browsers (e.g. `wss://host/v1/ws`); read at request time, never baked into the bundle |
| `DASS_WEB_UPSTREAM_ADDR` | unset (`127.0.0.1:3000` in compose) | Rust only: container-internal `dass-web` address for the UI relay fallback; unset keeps the discovery-only 404 fallback. The web listener is never published on the host |

The handler limit is **not** a bound on open TCP sockets, a rate limiter or a
future RTC peer limit. The listener has its own connection admission bound,
TLS/initial-I/O deadlines and maximum connection lifetime. The public
Internet transport mode, its admission model, the deployment requirements and
the resource budget are documented in
[public transport](public-transport.md). See
[control-plane.md](control-plane.md) for independent WebSocket, verification and
room limits and their recorded test status. Local opt-in is not a TLS substitute.

## Next backend increment

1. Select and review scoped DASS authentication and revocation; never use Discord
   tokens or trust client channel membership claims.
2. Implement TLS/WSS, origin checks, single-use connection tickets, connection
   admission, bounded signaling messages, and authenticated room authorization.
3. Pin `str0m` and its crypto provider, and implement a single-owner sans-I/O
   transport spike with bounded UDP I/O and restricted ICE destinations.
4. Verify two real compatible clients before adding SFU packet routing,
   retransmission/feedback and publisher/subscriber admission.
5. Implement/review E2EE separately; required-E2EE sessions must fail closed until
   the client frame encryption and authenticated key distribution are verified.

No claim of Phase 0 completion, media interoperability, security review or
performance is made. See [the plan](research/PLAN.md) and
[backend ADR](adr/0001-rust-docker-backend.md).
