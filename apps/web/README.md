# dass-web

The DASS web interface: one Bun-compiled binary (`dass-web`) serving the
user interface (`/`, watch/share in a normal browser) and the administrator
interface (`/admin/*`) for Discord Alternative ScreenShare (DASS).

Rust remains the only authority for authentication, signaling, and media.
This app is a presentation layer: it server-renders pages, proxies
`/admin/api/*` verbatim to the configured Rust backend (administrator
Basic auth stays in Rust; the proxy stores/logs no credentials and sets no
cookies), fetches discovery (`/v1/capabilities`) server-side, and injects
runtime configuration (public signaling URL) at request time. Browser
signaling and media always go directly to the Rust backend.

Choose a room name (or a Discord channel ID) and share the `?room=…` link.
**Join room** opens the screen stage without microphone capture. **Watch**
requests approval from each host; add more streams without closing the first.
Each tile has its own mute and close controls. Playback tries sound first,
then starts muted if the browser blocks it. **Share screen** can run alongside
watching on supported browsers. Select audio in the browser’s share picker;
if no audio track is offered or selected, the share is video only. Moving
between DASS pages keeps the call running. Use the call bar to return,
stop sharing or leave. Leaving, signing out or closing the page ends the call.

## Run

From the repository root:

```sh
cd apps/web
bun install --frozen-lockfile
bun scripts/compile.mjs        # builds and compiles dist/dass-web
DASS_BACKEND_URL=http://127.0.0.1:8080 \
DASS_SIGNALING_URL=wss://127.0.0.1:8080/v1/ws \
  ./dist/dass-web
```

Or with Docker (see `docs/backend.md`): `docker compose up -d` starts the
`web` service beside `backend`. Without `DASS_BACKEND_URL` the admin
section fails closed with a configuration error. See
`../../docs/web-interface-spike.md` for the packaging spike outcome and
`../../docs/backend.md` for the two-origin deployment topology.

## E2EE identity persistence (browser decision)

Mirroring `plugins/dass/e2eeIdentity.ts`: the device identity is an ECDH
P-256 keypair whose **private key is non-extractable** (`extractable:
false`) and is stored as a CryptoKey object in IndexedDB (structured
clone) — never exported, never JSON-serialized, never in `localStorage`.
Peer pins (`{key, fingerprint, verified}`) are stored alongside, scoped
`publisher/<account>` for publishers and `<viewerAccount>` for viewers.
If IndexedDB is unavailable, identity falls back to memory only
(ephemeral per-tab keys): peers then see a first-contact key next visit
and changed-key handling applies. Passwords are never stored here; the
sign-in password is held in memory only for the tab session.

## Develop

```sh
bun run dev          # Vite dev server on :5173
bun test ./tests     # bun:test suites (proxy, signaling, E2EE, sessions…)
bun run typecheck
bun run lint
bun run build        # Vite/Nitro production build into .output/
```
