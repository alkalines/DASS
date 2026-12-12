# Browser acceptance matrix (OpenSpec `add-bun-tanstack-web-interface`, task 7.2)

Date: 2026-12-07. This records what was actually exercised for the web
interface and what remains unverified. Build success alone is not
interoperability evidence.

## 2026-12-12 session (no-STUN / peer-reflexive completion)

Environment: Linux x64, Bun 1.4.5, `dass-web` rebuilt via
`bun scripts/compile.mjs` and run **alone in an empty directory**
(compiled binary only, no `node_modules` beside it), Chrome for Testing
158.0.8127.18 headless for page-render checks, and the pre-existing
`target/debug/dass-backend` binary for one discovery check. Docker
socket access was again denied in this environment (`docker info`:
permission denied on `/var/run/docker.sock`; the user is not in the
`docker` group), so no current Rust backend was built or run, per
`AGENTS.md` no host-Cargo workaround and no socket/group changes were
made. The prebuilt `dass-backend` used for the discovery row is a
scaffold-era binary (its `/v1/capabilities` reports `"stage":"scaffold"`
with signaling/media unavailable, and it serves no `/admin/api/*`
routes); it is **not** the current backend revision.

Verified in this session:

| Combination / behavior | Result |
| --- | --- |
| Compiled `dass-web` alone serves `/`, `/admin`, `/admin/users`, `/admin/rooms`, `/admin/streams`, `/admin/logs`, `/admin/settings`, `/admin/administrators` (all HTTP 200) with embedded assets, no `node_modules` install beside the binary | Verified (curl) |
| Public runtime config over HTTP contains `signalingUrl` + `backendConfigured` only — no STUN field, even with `DASS_WEB_STUN_URL` set in the environment (the setting no longer exists) | Verified (curl + `bun:test`) |
| Fail-closed without a backend: `/api/capabilities` → 502 `{"available":false}`, `/admin/api/*` proxy → 503 with the configuration error, pages still render the sign-in form | Verified (curl + headless Chromium) |
| Server-side discovery (task 2.3): `GET /api/capabilities` on `dass-web` returned the real Rust backend's `/v1/capabilities` document through the Nitro server route, with no CORS change on the Rust side | Verified against the scaffold-era prebuilt backend binary only |
| Browser peer preparation constructs `RTCPeerConnection` with `iceServers: []`; mDNS-only and candidate-free offers are stripped to candidate-less offers; >16 usable candidates still refused | Verified in `bun:test` (fake peer); **not** a real-media exchange |
| Web suites (63 tests incl. STUN-free publish/watch, runtime-config, capability gating, source invariants), plugin suites (365 tests), web lint + typecheck | Verified (Bun 1.4.5) |
| Headless Chromium loads `/` and `/admin` and hydrates to the shared DASS sign-in form | Verified (render only) |

Still **not verified** (unchanged from the 2026-12-07 section below, and
now additionally blocked on building the current backend):

| Combination | State |
| --- | --- |
| Browser ↔ plugin watch/share in either direction against a **current** Rust backend in LAN auto-admission with mDNS gathering, incl. peer-reflexive endpoint learning end-to-end | **Unverified** — needs `docker compose build backend` plus a real desktop Chromium in a secure context (task 8.10); the Rust dispatcher/policy changes are covered by new unit tests that have not yet run (Docker unavailable) |
| Approval deny/expiry and E2EE fail-closed behavior in a real Chromium media session | **Unverified** in-browser; fake-socket/fake-peer tests pass |
| Public mode with a candidate-less browser offer | **Unverified** — no public fixture available |
| Admin parity (task 3.1) and sign-in/sidebar behavior (task 3.4) against a current deployed backend | **Unverified** this session — only the scaffold-era prebuilt binary was runnable, and it predates the admin API; the earlier mock-upstream session (below) remains the only proxy evidence |
| Single-container deployment (tasks 1.3/6.1) via `docker compose build backend` | **Pending** — Docker socket permission denied; run the commands in [backend.md](backend.md) |

Until those rows pass, the UI affordances stay capability-gated only
and no browser media support is claimed.

## Verified in this session

Environment: Linux x64, Bun 1.4.5 for builds/tests, headless Chromium
158.0.8127.18 (Playwright build) for the browser rows, compiled
`dass-web` binary from the working tree, and a throwaway mock of the
Rust `/admin/api/*` + `/v1/capabilities` HTTP shapes (Docker socket
access was denied in the agent environment, so no real Rust backend or
plugin client was run).

| Combination / behavior | Result |
| --- | --- |
| Compiled `dass-web` alone serves `/`, all `/admin/*` pages, hashed assets (correct content types), runtime config | Verified (curl + Chromium) |
| Chromium loads and hydrates `/` and `/admin/users`; secure-context loopback exposes `getDisplayMedia`, `RTCPeerConnection`, `RTCRtpScriptTransform`, `crypto.subtle` | Verified (Chromium 158 headless) |
| Sign-in submit against an HTTP-only mock (no WS server) fails closed with a clear signaling error and writes nothing to `localStorage`/`sessionStorage` | Verified failure path |
| Admin proxy vs mock upstream: 401 Basic challenge + `no-store` pass-through, `Authorization`/`x-dass-admin` forwarding, verbatim backend errors, CRUD cycle | Verified (curl + `bun:test`) |
| Signaling login→join→directory, approval deny/block/expire, publisher pinning/changed-key refusal, publish approve/deny epoch relay, capability gating, E2EE worker source in isolated scope | Verified against fake socket/peers in `bun:test` (not real media) |

## Not verified (explicitly)

| Combination | State |
| --- | --- |
| Desktop Chromium browser↔plugin watch (both directions) against a real Rust backend | **Unverified** — no real backend or plugin client was run |
| Desktop Chromium screen sharing (`getDisplayMedia` picker → publish) | **Unverified** — headless Chromium API presence only; no capture was exercised |
| Approval deny/expire behavior in a real media session | **Unverified** in-browser; fake-socket logic tests pass |
| E2EE fail-closed case in a real Chromium media path | **Unverified** — worker source is isolated-scope tested under Bun; no Chromium encoded-frame media ran |
| No-capture mobile browser watch-only mode | **Unverified** — gating logic is unit-tested; no mobile browser was run |
| Single-container web deployment via `docker compose up -d --build backend` | **Pending** — Docker socket permission denied in the agent environment; run the commands in [backend.md](backend.md) |

Until the unverified rows pass with a real backend (recording browser/OS,
backend revision, and plugin revision), the UI affordances are
capability-gated only — enabled where the browser exposes the required
APIs — and no browser media support is claimed. Unsupported browsers get
the spec's watch-only / unsupported messages.
