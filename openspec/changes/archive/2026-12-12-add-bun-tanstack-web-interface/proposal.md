# Proposal

## Why

DASS is usable only from the Equicord/Equibop plugin today: the Rust backend
serves a small hand-written admin panel (`crates/backend/src/admin/index.html`,
`app.js`, `style.css`, `updates.js`, embedded via `include_str!` in
`crates/backend/src/admin.rs`), and there is no user web interface at all —
the admin panel itself states "Browser watching is not available in this
version" and no browser can publish either. Anyone without the plugin
installed (a phone, a borrowed machine, a browser-only viewer) cannot watch
or share, and every admin-UI improvement means editing untyped strings
inside the Rust binary.

This change replaces the embedded web interface with a proper one built on
TanStack Start (Vite + Nitro + shadcn/ui), keeps the Rust backend as the only
auth/signaling/media authority, and ships the web app as a single
Bun-compiled binary so deployment stays "one artifact" per component:
`dass-web` serves both the administrator interface and a normal-browser user
interface (watch anywhere, share where the browser supports screen capture).

## What Changes

- **New web app** (`apps/web` or equivalent): a TanStack Start application
  built with Vite, server-pre-rendered by Nitro using the `bun` preset
  (`nitro({ preset: "bun" })`; current TanStack hosting docs require
  React >= 19 for the Bun preset), styled with shadcn/ui components. It is
  a presentation layer only — no account database, no signaling, no media.
- **Bun all-in-one binary**: the Nitro production output is compiled with
  `bun build --compile` (Bun is the all-in-one runtime/bundler) into one
  standalone `dass-web` executable with the client assets embedded, instead
  of shipping a `node_modules` tree. Whether the multi-file Nitro output
  (`.output/server/index.mjs` + public assets) compiles cleanly into a
  single binary is a **spike gate** in this change (see design); if the
  single file cannot serve SSR, assets, and the admin proxy, the fallback
  is running the same `.output` under `bun run` in a non-root container —
  the deployment shape and configuration do not change.
- **Admin interface replaces the embedded panel**: the pages at `/admin`,
  `/admin/users`, `/admin/rooms`, `/admin/streams`, `/admin/logs`,
  `/admin/settings`, and `/admin/administrators` (users CRUD, live
  rooms/streams/sessions status, diagnostics logs, restart-required
  settings, administrator management, forced initial-password change, session
  disconnect / stream stop, release version + update notice) are re-implemented
  in the TanStack Start app with functional parity. **BREAKING:** once parity
  is reached, the Rust-embedded `crates/backend/src/admin/{index.html,app.js,style.css,updates.js}`
  pages/assets are removed and the Rust backend no longer serves admin HTML;
  `/admin/api/*` remains served by Rust and is proxied by Nitro (below).
- **Rust continues to authorize admin requests**: administrator authentication stays the
  Rust backend's HTTP Basic auth with fixed-cost Argon2id verification,
  per-request rate/worker limits, the `must_change_password` setup gate, and
  the `x-dass-admin: 1` + JSON write headers. The Nitro server forwards
  `/admin/api/*` to the Rust backend on an internal address, passing the
  `Authorization` header through verbatim, never logging or storing it, and
  preserving Rust's `no-store`/CSP response headers. The browser uses one
  DASS sign-in form and shows the vertical shadcn/ui sidebar only after
  authentication. Administration links require the Rust-verified administrator
  role. The web server creates no sessions and stores no credentials.
- **One responsive stream room**: the directory, approved watches and local
  preview share a single stage. Users can watch several publishers while
  sharing, control each player independently and keep the call running
  across DASS pages. The sidebar, room and admin pages use one flat dark
  layout. Each watch requires a compatible browser. Users can **share**
  their screen with optional picker-selected audio from browsers that expose
  `navigator.mediaDevices.getDisplayMedia` in a secure context. It speaks
  the existing authenticated signaling protocol over `wss://…/v1/ws`
  (`AccountLogin`, `Join`, `Directory`, `RequestView`/`Subscribe`,
  `Publish`, `Offer`/`Ice`, `KeyRelay`) to the unchanged Rust backend —
  publisher approval, E2EE identity pinning, and single-use approval IDs
  apply exactly as for the plugin, with fail-closed behavior and **no
  transport-only downgrade**. Passwords are held in memory only for the
  tab session and are never written to web storage. Browsers without screen
  capture (most phones) get watch-only plus a clear "sharing is not
  supported in this browser" message — mobile screen sharing is not promised.
- **No STUN/TURN; peer-reflexive browser media (merged scope):** the web
  implementation's `DASS_WEB_STUN_URL` passthrough (environment →
  runtime config → browser `iceServers`, with docs instructing the
  operator to configure an external STUN server) is **removed**
  (**BREAKING** for that setting, which never worked in LAN mode: the
  backend drops candidates that are not the signaling-observed peer, and
  it is redundant in public mode, where the backend already learns
  endpoints peer-reflexively). The browser peer is always created with
  an empty ICE server list, and a gathered offer may be candidate-less:
  unusable (including mDNS-hidden) candidate lines are stripped instead
  of failing preparation. The Rust backend accepts such offers in LAN
  auto-admission and public modes and learns the endpoint from
  credential-valid ICE checks bound to the observed signaling peer;
  static allowlist mode keeps its exact-endpoint rule. No STUN/TURN
  service is added, and the per-session ICE-lite handling on the shared
  UDP media ports stays — it is connectivity checking, not discovery.
- **Deployment**: the non-root, read-only `backend` container runs the compiled
  `dass-web` executable alongside `dass-backend`. Only the Rust server port
  is published: `dass-web` binds container loopback (unpublished) and Rust
  relays unmatched GET/HEAD page/asset requests to it internally, so the
  web interface, admin API and signaling share the one server origin/port.
  For deployments that reach `dass-web` directly it still uses container
  loopback for the admin proxy and discovery by default. Browser signaling
  still connects directly to Rust on the configured WSS endpoint, and
  `dass-web` request logs (method/pathname/status/duration only) go to the
  container log.
- **Constraint supersession (explicit)**: this proposal **narrows** two
  current `AGENTS.md` rules — "Do not introduce … a TypeScript backend, or a
  separate control-plane service" and "The backend is one Rust executable".
  After this change the accurate statement is: Rust remains the sole
  backend/control plane/media authority; the Bun-compiled TanStack Start
  binary is a UI presentation server (SSR + static assets + admin API
  proxy) and never terminates signaling, holds accounts, or touches media
  packets. `AGENTS.md` and `openspec/config.yaml` context are updated as
  part of implementation so the narrowed rule is recorded, not silently
  violated. The Equicord plugin gains no helper process and spawns nothing;
  the browser client itself is in-page JavaScript/WebRTC.
- **Modified:** `crates/backend/src/transport.rs` and `rtc.rs`
  (peer-reflexive endpoint learning for LAN auto-admission only; static
  exact-endpoint and public behaviour preserved), the removal of the
  `DASS_WEB_STUN_URL` passthrough from the web runtime configuration,
  `compose.yaml`, `docker/backend/entrypoint.sh`, and `.env.example`, and
  candidate-less offer handling in the web peer copy
  (`apps/web/src/client/spike/peer.ts`).

Not in scope for this change:

- Replacing or re-implementing the Rust backend, signaling, SFU/media,
  TURN, or the `/v1` protocol in TypeScript (explicitly rejected above).
- Discord integration of any kind for the browser client: no Discord
  tokens, no Discord identity claims, no fallback to Discord sharing or
  thumbnails. DASS accounts only, as today.
- Microphone capture in the browser UI (share audio stays the browser's
  optional system/tab audio where offered), native-app wrappers, PWA
  install/offline support, or mobile screen capture where the platform
  offers no capture API.
- Production-readiness or E2EE-availability claims: the browser E2EE path
  must reach the same fail-closed gate as the plugin; unverified browser
  media compatibility is reported as unverified (see design acceptance).

## Capabilities

### New Capabilities

- `web-interface`: The Bun-compiled TanStack Start/Nitro/shadcn UI as the
  single web presentation layer — how it is built and packaged as one
  `dass-web` binary, how it is configured, how the administrator interface
  reaches feature parity with the removed embedded panel, and how it
  proxies `/admin/api/*` to the Rust backend without owning administrator
  authentication or credentials.
- `browser-client`: The normal-browser DASS user opened from that UI —
  DASS-account sign-in over the existing WSS signaling protocol, room and
  live-stream discovery, publisher-approved watching with E2EE identity
  pinning and single-use approvals, capability-gated screen sharing where
  `getDisplayMedia` exists, and the fail-closed/unsupported behavior
  (no downgrade, no stored passwords, no implicit microphone) everywhere
  the platform or protocol cannot meet the same guarantees as the plugin.

### Modified Capabilities

- None as a separate capability. The `browser-client` requirements above
  are extended in place with the no-STUN / peer-reflexive-media
  requirements (empty ICE server list, candidate-less offers in LAN
  auto-admission and public modes, observed-peer-bound endpoint learning,
  static allowlist unchanged), merged here from the former
  `remove-web-stun-peer-reflexive-browser-media` change.
  `openspec/specs/` currently has no capabilities, so no archived spec is
  modified. The Rust admin API (`/admin/api/*`), the
  `/v1/capabilities` discovery document, and the `/v1/ws` signaling
  protocol keep their current requirements; only their
  presentation/hosting changes, which the two new capabilities above own.

## Impact

- **New files:** the web application (TanStack Start + Vite + Nitro +
  shadcn/ui source, its own `package.json`/`bun.lock`, routes for the admin
  section and the user section, Nitro server routes for the `/admin/api/*`
  proxy), a `dass-web` compile/packaging step (Bun `--compile` spike +
  script), Docker/compose wiring for the loopback web listener in `backend`,
  and `bun:test` suites for proxy/header behavior and client state machines.
- **Modified:** `crates/backend/src/admin.rs` (admin HTML/asset routes and
  the embedded `src/admin/*` files removed at parity; `/admin/api/*`
  handlers, Basic auth, and `must_change_password` gate unchanged),
  `compose.yaml`/`Dockerfile` (web build stage and both executables in the
  `backend` image), `AGENTS.md` + `openspec/config.yaml` (narrowed
  Bun/TypeScript-backend rule as described above).
- **Reused unchanged:** the Rust signaling protocol
  (`crates/protocol/src/signaling.rs`), the media SFU, DASS account store
  and Argon2id hashes, static-mode LAN admission, and the Equicord plugin
  and its build adapter — the browser client is a third client of the
  same backend, not a replacement for the plugin.
- **Security surface added:** a new internet-facing (loopback/internal in
  the shipped compose) TypeScript SSR/proxy process. It must not log
  credentials, SDP, keys, or frames; must forward admin auth only to the
  configured internal Rust address; must keep a strict CSP for app pages
  while preserving the Rust API's response headers; and must fail closed
  (no proxy, no watch, no share) when the backend is unreachable or E2EE
  cannot be established. Media packets and signaling stay off the Nitro
  server except for the thin admin-HTTP proxy hop.
- **Known limitations carried over, not introduced:** production readiness
  and validated E2EE remain unavailable project-wide; browser
  `getDisplayMedia`/WebRTC behavior varies by browser/OS and is only
  claimed for combinations that pass the runtime acceptance in the design;
  build success of `dass-web` alone proves nothing about watch/share.
