# Design

## Context

See `proposal.md` for motivation and the two new capabilities
(`specs/web-interface/`, `specs/browser-client/`) for the behavioral
contract. Facts from the current tree this design builds on:

- The only web interface today is the Rust-embedded panel:
  `crates/backend/src/admin.rs` serves `admin/index.html`/`app.js`/
  `style.css`/`updates.js` via `include_str!` at `/admin`,
  `/admin/users|rooms|streams|logs|settings|administrators`, behind HTTP
  Basic auth (Argon2id, bounded rate/workers, `must_change_password` gate,
  `x-dass-admin: 1` + JSON write requirement, strict CSP with only
  `https://api.github.com` as external `connect-src` for the update check).
  Its JSON API at `/admin/api/*` (users, status, logs, version, settings,
  administrators, disconnect, per-session disconnect, per-stream stop) is
  the behavior to preserve.
- There is no user web UI: `admin/app.js` states browser watching is
  unavailable, and the only clients are the Equicord/Equibop plugin
  (`plugins/dass/publishing.ts`, `watching.ts`, `e2eeIdentity.ts`).
- The backend contract a browser client must reuse already exists:
  `GET /v1/capabilities` (discovery; CORS today allows only the exact
  `https://discord.com` origin, no credentials) and authenticated
  `wss://…/v1/ws` signaling (`crates/protocol/src/signaling.rs`:
  `AccountLogin`, `Join`, `Directory`, `Publish`, `RequestView`,
  `ViewDecision`, `Subscribe`, `KeyRelay`, `Offer`/`Ice`; publisher
  approval with server-generated single-use IDs; E2EE identity keys are
  ECDH P-256 public keys as bounded base64url text; streams without a
  publisher identity are refused).
- Verified framework facts (Context7, current docs): TanStack Start on Vite
  uses `tanstackStart()`, `nitro({ preset: "bun" })`, and the React Vite
  plugin; the Bun preset path requires React >= 19. Nitro's `bun` preset
  emits a deployable `.output/` whose server entry runs as
  `bun run .output/server/index.mjs`. Bun (the all-in-one runtime) can
  compile an entrypoint to a standalone executable with
  `bun build --compile` (per-target, e.g. `--target=bun-linux-x64`) and can
  embed files via the compile `assets` option. Whether Nitro's multi-file
  output (server entry + chunks + `.output/public` assets) survives
  `--compile` intact is **not** documented as guaranteed — hence the spike
  gate below.
- Project constraints being narrowed (see proposal): today `AGENTS.md`
  forbids a TypeScript backend/separate control plane and states the
  backend is one Rust executable; Bun is client tooling only. This change
  keeps Rust as the sole control plane and adds a UI-only Bun binary.
  Rust/Cargo validation stays Docker-only; Bun web tooling may run locally
  like the existing plugin tooling.

## Goals / Non-Goals

**Goals:**

- One typed web codebase (TanStack Start + Vite + Nitro + shadcn/ui) owning
  both the administrator interface (feature parity) and the browser-user
  interface, shipped as one Bun-compiled `dass-web` binary when the spike
  gate passes.
- Administrator security behavior byte-for-byte preserved by keeping every
  decision in Rust and making Nitro a transparent proxy for `/admin/api/*`.
- Browser watch/share implemented as a third client of the unchanged
  signaling protocol, with the plugin's approval/E2EE/fail-closed semantics,
  not as a parallel simplified protocol.
- A single non-root, read-only `backend` container with both executables.
  Publish only the Rust server port; the UI is relayed internally to
  loopback `dass-web` (Decision 9).

**Non-Goals:**

- Any TypeScript signaling, accounts, media/SFU, TURN, or admin-policy
  logic; any change to `/v1` wire shapes except where a task explicitly
  proves the web proxy needs one.
- Reusing the Equicord plugin's host React/Discord adapters in the browser
  app (it bundles its own React >= 19), or sharing the plugin's
  OS-backed credential storage with the browser (impossible and unwanted).
- PWA/offline, microphone capture, mobile screen capture, or claiming
  browser/runtime compatibility before the acceptance matrix runs.

## Decisions

### 1. New top-level web app: `apps/web`, its own package and lockfile

Create `apps/web/` as a standalone Bun package (`package.json`,
committed `bun.lock`, `vite.config.ts` with `tanstackStart()`,
`nitro({ preset: "bun" })`, React plugin; React/react-dom >= 19 for the Bun
preset). The signed-in shell owns the stream room at `/?room=…` and
  keeps it mounted alongside the `/admin/*` outlet. Internal links retain
  the room; the URL identifies a directory, never a media authorization.
  The sidebar has one Stream room destination and role-gated admin links.
  Components come from shadcn/ui (Radix-based, copied
source, committed under the app) using the project's camelCase/PascalCase
TypeScript naming rules in `AGENTS.md`. The app is built and typechecked
with Bun locally (client tooling may run on the host); it is not built by
the Rust Docker toolchain and does not enter `scripts/build-plugin.mjs`.

Alternatives considered:

- *Keeping the admin pages in Rust and only adding the user UI in
  TypeScript.* Rejected by the request ("replace all of the normal
  webinterface (including the admin)") and keeps the untyped-string panel
  as permanent maintenance surface.
- *A plain Vite SPA with static hosting (no Nitro SSR).* Rejected: the
  request specifies TanStack Start/Nitro, and SSR+Nitro gives one server
  that can also own the bounded admin proxy (Decision 3) and runtime
  config injection (Decision 4) without a second service.

### 2. Packaging: spike-gated `bun build --compile`, `.output` fallback

First implementation step is a throwaway-producing spike with a hard gate:

1. `vite build` produces `.output/` (server entry `.output/server/index.mjs`,
   client assets under `.output/public`).
2. Compile the server entry with `bun build --compile
   --target=bun-linux-x64`, embedding the public assets per Bun's compile
   `assets` option, and run the resulting single file **alone in an empty
   directory**.
3. Gate criteria: SSR pages and `/admin/*` routes render; static assets are
   served from the embedded binary with correct content types/cache
   headers; the admin proxy (Decision 3) passes a `401` challenge and a
   proxied authenticated request; `HOST`/`PORT` env and SIGTERM behave;
   no reads from the surrounding filesystem outside the binary occur.

If the gate passes, `dass-web` is that compiled executable (a stage in the
`Dockerfile` builds it and the backend runtime image includes it alongside
Rust, without a separate Bun runtime or web container). The container entry
point runs both binaries and forwards shutdown signals; a web process exit
does not stop the backend. If any criterion fails, the fallback is shipping the
same `.output` tree and starting it with `bun run
.output/server/index.mjs` in the same non-root runtime image — Bun remains
the runtime ("AIO" tooling: package manager, bundler, runtime), the
compose shape/env contract is unchanged, and the failure is recorded in
docs rather than worked around with a second server framework. Compiling
with Bun's `Bun.serve` directly is not used: Nitro owns the server.

Alternatives considered:

- *Ship `node_modules` + `node` runtime.* Rejected: contradicts the Bun-AIO
  optimization goal and reintroduces a Node runtime the project does not
  otherwise need for the web tier.
- *Embed the built web app into the Rust binary (`include_dir`).*
  Rejected: couples release cadences, bloats the Rust binary/lockfile
  rebuilds, and still needs a JS SSR runtime for TanStack Start server
  functions — the proxy/SSR server must exist somewhere regardless.

### 3. Admin proxy: transparent, header-faithful, credential-blind

Nitro server routes under `/admin/api/*` proxy to
`$DASS_BACKEND_URL/admin/api/*` (container loopback by default) forwarding
method, path/query, body (bounded by the same order of magnitude as the
backend's control-message bounds; the backend remains the enforcer), and
headers — including `Authorization`, `x-dass-admin`, and `Content-Type` —
verbatim, and return the backend's status, headers, and body-stream
unchanged (preserving `401` Basic challenges, `must_change_password`
`307`/`403` behavior, `no-store`, and the backend CSP on API responses).
The proxy adds no headers the browser did not send (in particular it never
invents `x-dass-admin`), logs no headers/bodies, stores nothing, and sets
no cookies. The shared sign-in form checks administrator access with
`/admin/api/administrators` using an explicit Basic header kept in tab
memory. The browser sends that header only to same-origin admin API paths
and omits ambient browser credentials. The signed-in sidebar shows the
Administration group only after that check succeeds. Accounts with
`must_change_password` go directly to `/admin/administrators` without
the sidebar; Rust continues to enforce the setup gate on every request.

The update-version check (`updates.js` today) is reimplemented as a
client-side fetch; its CSP allowance (`connect-src` to
`https://api.github.com`, or a same-origin Nitro proxy route if preferred
during implementation) is decided in tasks, with the backend API's own CSP
unchanged either way.

Alternatives considered:

- *New cookie-session login in Nitro or Rust.* Rejected by decision:
  replaces a reviewed Basic-auth + Argon2id + setup-gate implementation
  with new session/CSRF surface for no functional gain.
- *Browser calls the Rust `/admin/api/*` cross-origin directly.*
  Rejected: the backend deliberately grants no admin CORS; widening it
  (even exact-origin) expands CSRF/credential surface the current design
  avoids, and Basic credentials for the Rust origin would diverge from
  the web origin's.

### 4. Signaling and discovery: browser talks to Rust directly

The browser's signaling WebSocket connects **directly to the Rust backend**
(`wss://…/v1/ws`, URL supplied as runtime config), never through Nitro:
media-adjacent control traffic must not hop through the UI server, and the
existing LAN admission (candidate IPs bound to the authenticated WSS TCP
peer) keeps working unchanged for signalled candidates; its
peer-reflexive extension for candidate-less browser offers is Decision 8. Discovery (`/v1/capabilities`) is fetched
server-side by Nitro (SSR/proxy, no credentials, no CORS change) and/or
directly only if a later task proves a same-origin need; the Rust CORS
allowlist (exact `https://discord.com` only) is not widened for the web
app. Runtime config (signaling URL, flags) is injected by the Nitro server
at request time from environment — never baked into the compiled client
bundle — so one binary serves local-dev and TLS deployments. Outside
explicit local development the pages are served over HTTPS and signaling
over WSS; insecure contexts disable media features with the messages the
`browser-client` spec requires.

### 5. Browser client: protocol state machine mirrors the plugin

`apps/web` implements a small typed signaling client mirroring
`crates/protocol/src/signaling.rs` wire shapes (explicit field mapping,
server-generated IDs treated as opaque) and the plugin's semantics
(`plugins/dass/watching.ts`/`publishing.ts`): join → directory → (watch:
`RequestView` with viewer key → decision with single-use `approval_id` and
publisher key/account to pin → `Subscribe` → `Offer`/`Ice` →
`KeyRelay` handling) and independently (share: `Publish` with publisher key after
`getDisplayMedia`, viewer approval display, viewer-presence). The E2EE
media transform in the browser must be a self-contained worker exactly as
the project already requires for `clients/spike/e2ee.ts` (worker scope
cannot read module bindings; verify generated source in an isolated scope)
and must refuse (`E2eeUnavailable`-equivalent) rather than downgrade when
the required path is unavailable. Identity keys: plugin-compatible ECDH
P-256 keys; persistence choice (non-extractable CryptoKey in IndexedDB vs
ephemeral per-session) is a tasks-stage decision validated against
`plugins/dass/e2eeIdentity.ts` semantics — passwords, by contrast, are
spec-required to be memory-only. Capture lifecycle follows the plugin's
rules: visible capture state, stop tracks on stop/source-end/sign-out/
pagehide, safe repeated teardown, never `getUserMedia` microphone.

The room combines available publishers, watch tiles and a muted local
preview. Each publisher ID owns one watch with its own approval, peer,
failure and playback controls. Concurrent starts share one device identity
initialization. A player tries audible playback, retries muted if blocked
and exposes Play if necessary. Its mute control follows the media element.
The capture picker alone selects display audio. A returned audio track is
published with the video; no audio track means a video-only share.

On admin routes, the same players shrink into a compact call bar. Users
can return, stop sharing or leave without administrative APIs supplying
media. Closing one tile or ending capture releases only that session.
Leaving tears down all watches, pending requests and the local share.

### 6. Cutover: parity checklist, then delete the embedded panel

Migration is sequenced inside the change: (a) web app reaches parity with
the embedded panel route-by-route (users, rooms read-only, streams,
sessions, logs, settings, administrators incl. setup gate, version/update
notice) using the proxied API; (b) the web interface on the normal server
port (relayed internally per Decision 9) becomes the documented way to
reach `/admin`; (c) only then are
`crates/backend/src/admin/{index.html,app.js,style.css,updates.js}` and
their routes in `admin.rs` removed, with Rust tests updated (route-gone
assertions, API/auth tests unchanged in intent) and the stale admin-panel
copy/tests that assert "Browser watching is not available" retired or
rewritten. Rollback before (c) is "use the Rust-served panel"; after (c)
rollback is reverting the removal commit — the `/admin/api/*` contract
itself never changes, so no data migration exists (the SQLite account
store and settings keys are untouched).

### 7. Validation split: Bun locally, Rust in Docker, browsers by acceptance

Web-app lint/typecheck/`bun:test` units (proxy forwarding with a mock
upstream, signaling state machines with a fake socket, capability
detection, config injection) run with local Bun like existing client
tooling. Rust changes (removed asset routes only) are validated with the
existing Docker workflow (`docker compose build backend`, `--locked`).
Browser media behavior is **not** claimed from component tests: a manual
acceptance matrix (desktop Chromium publish+watch against the plugin in
both directions; a no-capture mobile browser watch-only) records browser
name/version, OS, backend revision, and outcome in docs, per the project's
verified-vs-intended rule. No supported Equicord/Equibop/Discord revision
statement is needed for the web app itself; the matrix names the plugin
builds it interoperated with, if any claim is made.

### 8. No STUN/TURN: candidate-less browser offers, peer-reflexive admission

Merged from the former `remove-web-stun-peer-reflexive-browser-media`
change. Current-tree facts: the implemented web peer grew a
`DASS_WEB_STUN_URL` passthrough (`.env` → compose → entrypoint →
`runtimeConfig.ts`/`normalizeStunUrl` → `/api/runtime-config` →
`DassBrowserSession.stunUrl` → `publishSession`/`watchSession` →
`iceServers: [{ urls: stunUrl }]`) and diverged from the spike/plugin
peer copy by throwing `candidate_hidden`/`candidate_missing` when no
usable literal candidate was gathered — so Chrome's mDNS-only offers
never reached the backend. The backend already solves the public case:
`validate_offer` (rtc.rs) accepts zero kept candidates outside local
mode, `admit_offer(&HashSet::new())` is unit-tested, and
`source_verdict` (transport.rs) admits any port from the observed peer
IP. In local auto-admission, `source_verdict` instead requires the exact
signalled endpoint in `session_peers`. The shared-UDP dispatcher
(rtc/udp.rs) forwards a binding request to an RTC owner only when
`route.offered`, the media port index matches, `source_verdict` passes,
and the ICE HMAC verifies; only then are bounded `observed_endpoints`
and tuple ownership recorded. One verdict function also gates
`MediaPeer::receive` and the fatal egress check in `drain`.

Decision:

- Delete the STUN passthrough at every layer (env names, runtime-config
  field, session plumbing) and always create the browser peer with
  `iceServers: []`, matching the plugin peer. Keeping it optional or
  self-hosting STUN (coturn, or a discovery responder on the media
  ports) was considered and rejected: a server-reflexive candidate is
  dropped by LAN `candidate_verdict` (public IP ≠ observed LAN peer), so
  it cannot fix LAN; in public mode it is redundant; and an
  unauthenticated responder would be an open reflector. The per-session
  ICE-lite handling on the shared UDP ports stays — it is credential-bound
  connectivity checking, not a discovery service.
- Web preparation strips unusable candidate lines (including mDNS
  `.local`) and accepts a zero-usable result, keeping the 12 KiB offer,
  ≤16-usable-candidate, codec, capture, and E2EE fail-closed checks. The
  browser ICE agent still owns its real host sockets internally (mDNS
  masking hides addresses only from JavaScript/signaling), so it can
  check against the server candidate in the answer. No `.local` name is
  ever resolved, and no enterprise local-IP policy is required.
- Backend: `validate_offer`'s zero-kept-candidates rejection gains the
  same exemption public mode has when the session is local +
  auto-admission + observed private/loopback peer; `source_verdict`'s
  local auto-admission branch admits the observed peer IP (any
  non-privileged port) in addition to exact `session_peers` endpoints.
  That single verdict covers dispatcher ingress, `receive`, and `drain`
  egress (including peer-reflexive destinations), mirroring public mode.
  Dynamically inserting learned endpoints into `session_peers` was
  considered and rejected — it would need a dispatcher→owner feedback
  channel the verdict function already replaces. Static allowlist mode
  is deliberately unchanged (exact endpoints/trusted IPs, ≥1 kept
  candidate); the plugin client is untouched (its literal-candidate
  offers behave exactly as before).

### 9. Single published port: Rust relays UI requests to loopback dass-web

Added after initial implementation. Publishing a second host port for the
UI (loopback 3000) forced operators and LAN users to learn two origins
for one server, and browser origins for signaling differed from the page
origin. The shipped container now publishes only the Rust server port.
Defined Rust routes keep precedence and are never relayed (`/v1/*`
including the signaling upgrade, `/health/*`, `/v1/capabilities`,
`/admin/api/*`, `/web/api/session`); axum's fallback relays remaining
GET/HEAD requests (pages, assets, dass-web's `/api/*`) to `dass-web` on
container loopback (`DASS_WEB_UPSTREAM_ADDR`) with bounded header/body/
response sizes (64 KiB headers, 64 KiB request, 4 MiB response — shipped
assets are ≤0.5 MiB), hop-by-hop headers and `set-cookie` stripped, and
`authorization`/`cookie` never forwarded across the hop. A missing
upstream configuration keeps the previous discovery-only 404 fallback; a
down upstream fails closed with 502 while Rust signaling/media continue.
This supersedes the port-3000 publication in Decisions 1–2 and the
migration step below for the compose deployment only: running `dass-web`
standalone (dev server, direct binary) is unchanged. No new Rust
dependency was added; the relay is a bounded HTTP/1.1 exchange over one
loopback TCP connection per UI request. `dass-web` additionally logs
each request (method, pathname, status, duration — never query, headers
or bodies) to stdout, which the container entrypoint inherits into
`docker logs` alongside Rust tracing.

## Risks / Trade-offs

- [`bun build --compile` cannot faithfully embed Nitro's output (public
  assets served from a real directory, dynamic chunk loading, worker
  files)] → Spike gate (Decision 2) before any packaging commitment; the
  `bun run .output/server/index.mjs` container fallback keeps the whole
  design intact with only the artifact shape changing, and the outcome is
  documented either way.
- [Nitro proxy leaks or upgrades administrator credentials] → Forward-only
  design: no logging/storage/cookies, no invented headers, internal-only
  upstream address from env (never client-supplied), LLM-unreadable
  credential handling in code review + unit tests asserting header/body
  non-logging paths and challenge pass-through.
- [Two origins (web vs Rust) confuse authentication, CORS, or LAN
  admission] → Admin requests use an explicit same-origin Basic header
  from the sign-in form; signaling/media connect directly to Rust so
  admission binding is untouched; discovery stays Rust-CORS-free via the
  Nitro server fetch. Document the two-origin topology in `docs/backend.md`.
- [Browser E2EE/worker subtleties silently weaken media guarantees] →
  Fail-closed spec requirements, self-contained-worker rule carried over
  from `clients/spike/e2ee.ts`, and no watch/share UI affordance enabled
  until the E2EE path exists in that browser; transport-only fallback is
  a spec violation, not a degradation mode.
- [Mobile browsers appear "supported" beyond reality] → Capability-gated
  UI (spec) and an acceptance matrix that records watch-only results as
  such; docs never promise phone screen sharing.
- [TanStack Start/Nitro/Bun versions drift quickly (React>=19 Bun-preset
  constraint, alpha-era APIs)] → Pin exact versions in `apps/web`'s
  lockfile at implementation time, re-verify the hosting docs then, and
  keep framework-critical code (proxy, config, signaling client) small
  and isolated from route/UI code.
- [LAN peer-reflexive admission spoofed by another host on the same LAN]
  → The dispatcher requires the session's media port, a valid ICE HMAC
  (password only in the answer SDP to the authenticated client),
  observed-IP equality, bounded endpoints, and no tuple stealing; media
  still needs an established tuple. Residual risk matches LAN
  auto-admission already trusting the observed peer IP, and public
  mode's existing model. A browser whose ICE agent will not check
  usefully from a candidate-less offer is *unverified* until the
  Decision 7 acceptance matrix runs real Chromium sessions (Decision 8
  tasks record it; no runtime compatibility is claimed beforehand).
- [Removing the embedded panel strands operators mid-upgrade] → Parity
  checklist gates deletion (Decision 6); `/admin/api/*` continuity means
  scripts/clients using the API are unaffected, and rollback is a revert
  of the removal only.

## Migration Plan

1. Land `apps/web` + Nitro proxy + spike outcome (compiled binary or
   `.output`-under-Bun fallback) in the `backend` container. As shipped
   (Decision 9), only the Rust server port is published and Rust relays UI
   requests to loopback `dass-web`, with the embedded Rust panel still
   serving during the trial — operators could trial the new UI while
   `/admin` on the Rust origin kept working.
2. Reach admin parity + browser watch/share acceptance on the trial
   deployment; record browser/OS/revision results in docs.
3. Cut over docs so `/admin` on the server origin is the documented panel;
   remove the embedded Rust assets/routes and update Rust + panel tests.
4. Update `AGENTS.md` and `openspec/config.yaml` context to the narrowed
   rule (Rust = sole backend/control plane; Bun binary = UI presentation
   + admin proxy), and `docs/backend.md`/`docs/change-logs.md` accordingly.
5. With the same image, remove any `DASS_WEB_STUN_URL` setting when found
   (Decision 8): the new binaries ignore it, so it may be deleted from
   `.env`/`backend.env` at leisure after rollout; no signaling, database,
   or protocol migration exists for this step.

Rollback for the UI cutover restores the embedded panel by reverting the
asset-removal change. Rolling back the container layout uses the previous
image and Compose configuration. Neither packaging change alters the Rust
signaling endpoint or the SQLite schema.

## Open Questions

- Does the acceptance matrix pass for the browser E2EE media path in
  desktop Chromium in both directions (browser↔plugin), or does browser
  publish/watch initially ship watch-only with sharing gated off until it
  does? The specs already fail closed either way; the matrix decides
  which affordances are enabled at release.
- Should the GitHub release/update check stay a direct client fetch (as
  today's `updates.js` CSP allows) or move behind a same-origin Nitro
  route? Either satisfies parity; decide in tasks by which keeps the app
  CSP tightest.
