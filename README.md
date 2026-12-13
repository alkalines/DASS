# DASS — Discord Alternative ScreenShare

Share your screen from Discord through a server **you** control, while voice stays in Discord. No Discord screenshare transport, no DASS helper daemon: the media path is the plugin inside your existing client plus one Rust backend in Docker.

> **Disclaimer:** DASS is an independent project and is **not affiliated with, endorsed by, or sponsored by Discord Inc. in any way**. "Discord" is a trademark of Discord Inc. Use DASS at your own risk: it is experimental, not production-ready and not independently audited (see [known limitations](docs/security-release.md)), and everyone who publishes or watches needs a DASS-compatible client — stock Discord cannot receive DASS streams.

## Quick start

| You want to… | Go to |
| --- | --- |
| **Watch / share from Discord** | [Install the client](#install-the-client) |
| **Run a server for others** | [Host a backend](#host-a-backend) |
| **Build or hack on DASS** | [Development](#development) |

## Install the client

You need Discord Desktop (Windows) or [Equibop](https://github.com/Equicord/Equibop) (Linux) first. Fully quit it — including the tray icon — then paste one command. No prior checkout needed:

**Linux** (terminal):

```sh
curl -fsSL https://raw.githubusercontent.com/alkalines/DASS/main/scripts/install.sh | sh
```

**Windows** (PowerShell):

```powershell
irm https://raw.githubusercontent.com/alkalines/DASS/main/scripts/install.ps1 | iex
```

That checks prerequisites first, clones DASS into `~/Documents/alkalines-DASS` (Windows: `%USERPROFILE%\Documents\alkalines-DASS`), builds the pinned Equicord bundle, and configures your client (Equibop on Linux, Discord Desktop on Windows). Then:

1. Restart your client fully.
2. Enable **DASS** in Equicord → Plugins.
3. Set your backend URL in the DASS plugin settings.
4. Use Discord's normal **Share** button — DASS takes over from there.

**Afterwards**

- **Discord update wiped Equicord?** Quit Discord and rerun the same command. It fetches, rebuilds and reinjects even if DASS looked current.
- **Options:** `--branch <name>` (PowerShell: `-Branch <name>`) installs a branch other than `main`; `--no-update` builds the existing checkout as-is. Linux piped options go after `--` (`| sh -s -- --dry-run`); the Windows `irm | iex` form takes no arguments — download the script to pass options there.
- **Prerequisites:** Git, Node.js ≥ 22, Bun ≥ 1.3.0. Windows asks before using WinGet for missing tools (default **No** stops, installing nothing); Linux links the [official downloads](docs/plugin.md#linux-build-tools).
- **Cautious path:** download `scripts/install.sh` / `scripts/install.ps1`, read it, run the local file. The [manual installation guide](docs/plugin.md#build-dass-for-equicord-and-equibop) and [GitHub Downloads](https://github.com/alkalines/DASS/releases) remain the fallback.

A successful install does **not** by itself verify GUI loading, capture or media compatibility — see [what is verified](docs/plugin.md#verified-builds-and-remaining-limitations).

## Host a backend

One Docker container, one published port set. Rust is the sole auth/signaling/media authority; the `dass-web` UI runs inside the same container behind the same port (no separate web port).

```sh
cp .env.example .env
chmod 600 .env            # then edit: set DASS_BIND_IP and DASS_ADVERTISED_IP
docker compose config --quiet
docker compose up -d --build backend
```

Before starting, put your TLS `cert.pem` / `key.pem` in `.secrets/runtime/` (readable by UID/GID 10001, never world-readable) and open TCP `8080` plus UDP `50000–50001` on your firewall. `.env` needs only the two IPs in `.env.example`; everything else is pinned in `compose.yaml` or compiled in. Details: [LAN accounts](docs/lan-accounts.md) · [backend guide](docs/backend.md) · [Pterodactyl image](docs/pterodactyl.md) · [public transport](docs/public-transport.md).

Then open `https://<DASS_ADVERTISED_IP>:8080`:

- **First start** bootstraps `admin` / `admin` — change that password immediately, then create the DASS accounts people will sign in with.
- `/admin/*` is the administrator panel (sessions, streams, logs).
- The root page is the browser client: sign in with a DASS account, watch approved streams, and share where the browser supports it. Phones without screen capture are watch-only, and say so instead of faking it.

> Browser↔plugin watch/share and browser media are **intended but not yet runtime-verified** (capability-gated, fail-closed). Don't promise them to your users yet.

## Features

- **Feels like native Discord screensharing** — Share button, Go Live picker for source/quality/audio, call tiles with LIVE badge, Watch button, and a picture-in-picture popup.
- **Your server, your rules** — publisher-approved watch requests (with optional auto-approval for known viewers), per-stream audio controls, change-source without dropping viewers, optional share audio (never the microphone by accident).
- **Multi-stream** — multiple publishers/viewers on one backend; watch up to 16 streams at once, publish while watching, auto-reconnect after temporary drops. Sessions share just two UDP ports and are bounded.
- **Encrypted on the wire** — client-side encrypted media forwarded by the backend, which never receives media keys. This is experimental, not an independently reviewed E2EE guarantee.
- **In-client updates** — signed Stable/prerelease updates or Dev builds from managed installs, applied on restart with rollback.
- **No extra client processes** — capture and encoding reuse Equibop / Discord's own WebRTC stack. No helper daemon, FFmpeg or proxy to install.

## How it works

```mermaid
flowchart LR
    subgraph clients ["Clients"]
        plugin["Equicord plugin<br/>Discord Desktop / Equibop"]
        browser["Browser client<br/>dass-web UI"]
    end
    backend["dass-backend (Rust, Docker)<br/>accounts · signaling · admission · media relay"]
    viewers["Approved viewers"]
    plugin -->|"WSS signaling + encrypted media"| backend
    browser -->|"WSS signaling + encrypted media"| backend
    backend -->|"forwards encrypted media"| viewers
```

Voice calls stay in Discord. `dass-web` never holds accounts or touches media.

## Documentation

| Topic | Read |
| --- | --- |
| Install / build the client | [Plugin guide](docs/plugin.md) |
| Run & configure the backend | [Backend](docs/backend.md) · [LAN accounts](docs/lan-accounts.md) |
| Browser web interface | [Backend: dass-web](docs/backend.md#web-interface-dass-web) · [acceptance notes](docs/browser-acceptance.md) |
| Admin panel & logs | [Control panel](docs/control-panel.md) · [Diagnostics](docs/diagnostics.md) |
| Release & update process | [Releasing](docs/releasing.md) |
| What's new | [Changelog](docs/change-logs.md) |
| Security & limitations | [Security policy](SECURITY.md) · [release gates](docs/security-release.md) |

## Development

DASS is a TypeScript Equicord plugin (`plugins/dass`), a Rust backend (`crates/backend`, protocol in `crates/protocol`) and a Bun-compiled TypeScript web UI (`apps/web` — presentation/proxy only). Rust builds and tests run **only in Docker**; TypeScript tooling uses Bun on the host.

```sh
docker compose build backend     # fmt + Clippy + locked tests + release image
bun run <script>                 # client tooling — see docs/plugin.md
```

Clone with submodules (`git clone --recurse-submodules …`): `vendor/Equicord` and `vendor/Equibop` are pinned upstream checkouts, not DASS-owned source. New contributors: read [AGENTS.md](AGENTS.md) first — it is the binding project guide (architecture boundaries, Docker/Bun rules, security rules).

## Reporting bugs

Please use [GitHub Issues](https://github.com/alkalines/DASS/issues) — without passwords, keys, tokens, full SDP or captured frames. For vulnerabilities, follow [SECURITY.md](SECURITY.md) (private reporting first, no exploit details in public issues).
