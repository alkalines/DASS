# Browser acceptance matrix (OpenSpec `add-bun-tanstack-web-interface`, task 7.2)

Date: 2026-12-07. This records what was actually exercised for the web
interface and what remains unverified. Build success alone is not
interoperability evidence.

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
