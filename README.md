# DASS — Discord Alternative ScreenShare

Our mission is to let you share your screen in Discord through a server you
control, while keeping voice calls in Discord. Everyone sharing or watching
needs the DASS client.

**DASS is still in beta.** See the [changelog](docs/change-logs.md) and
[known limitations](docs/security-release.md).

## Install the client

Install Discord Desktop (Windows) or Equibop (Linux), then fully quit it,
including the tray icon. No DASS checkout needed. Paste one command:

Linux (terminal):

```sh
curl -fsSL https://raw.githubusercontent.com/alkalines/DASS/main/scripts/install.sh | sh
```

Windows (PowerShell):

```powershell
irm https://raw.githubusercontent.com/alkalines/DASS/main/scripts/install.ps1 | iex
```

The command checks prerequisites first, clones DASS into
`~/Documents/alkalines-DASS` (Windows: `%USERPROFILE%\Documents\alkalines-DASS`),
updates that checkout to the latest `main`, builds the pinned Equicord
bundle, and configures the matching client: Equibop on Linux, Discord
Desktop on Windows. Re-running the same command updates the installed
checkout itself and rebuilds; pass `--no-update` to build the existing
checkout as-is instead. Use `--branch <name>` (for example `--branch dev`;
in the downloaded PowerShell script, `-Branch dev`) to install a
different branch instead of `main` — builds of branches known to origin
embed that branch for in-client Dev updates. On Linux, options for the piped form go after
`--` (for example `| sh -s -- --dry-run`); the Windows `irm | iex` form
cannot take arguments, so download the script to pass options there.

The build needs Git, Node.js ≥ 22 and Bun ≥ 1.3.0. Windows lists missing
or outdated tools and asks before using WinGet. **No** (the default) stops
without installing anything. Linux points to the [official downloads](docs/plugin.md#linux-build-tools).

**Discord update removed Equicord?** Quit Discord and rerun the same
command. It fetches the latest source, rebuilds and runs the injector
again, even if DASS was already current. Select your Discord installation
when prompted. This repair path complements DASS Updates.

Cautious alternative: download `scripts/install.sh` or
`scripts/install.ps1`, inspect it, and run the local file, or run it from a
local checkout. The [manual installation guide](docs/plugin.md#build-dass-for-equicord-and-equibop)
and the [Downloads](https://github.com/alkalines/DASS/releases) remain the
fallback.

After installation, fully quit and restart your client, enable **DASS** in
Equicord → Plugins, and set the backend URL in the plugin settings. A
successful install does not by itself verify GUI loading, capture, or media
compatibility; see the [plugin guide](docs/plugin.md) for what is verified.

## Host a backend

DASS runs on Docker. Follow the [backend setup guide](docs/lan-accounts.md) to
configure your server and create DASS accounts, then share the server URL with
the people you want to stream with.

The backend container also runs the web interface (`dass-web`, built from
`apps/web`) behind the same server port — Rust relays UI requests to it
internally, so there is no separate web port. Start both with
`docker compose up -d backend`, then open the server origin
(`https://<DASS_ADVERTISED_IP>:8080`). It provides the
administrator panel (`/admin/*`, sign-in stays in the Rust backend) and a
browser user interface: sign in with a DASS account, watch approved streams,
and share your screen where the browser supports capture. Browsers without
screen capture (most phones) are intended to be watch-only with an explicit
message. Browser↔plugin watch/share interoperability and browser E2EE media
are **not yet runtime-verified**; support is capability-gated and fails
closed. See [Backend](docs/backend.md#web-interface-dass-web) and
[Control panel](docs/control-panel.md).

## Features

- **Feels like Discord screensharing.** Start from the familiar Share button,
  pick a screen or window, and watch from the call grid with a LIVE badge and
  stream controls.
- **End-to-end encrypted streams.** The backend forwards encrypted video and
  share audio. Publishers control who can watch.
- **Optional share audio and live source switching.** Change screens or
  windows without disconnecting viewers when the audio setting stays the same.
- **Watch multiple streams at once.** Each has its own audio controls, and
  DASS retries temporary connection drops.
- **Browser client (intended, verification pending).** Watch and share from a
  normal browser with a DASS account where WebRTC/screen capture are
  available; unsupported browsers degrade honestly instead of faking capture.

## Development

DASS is a TypeScript Equicord plugin, a Rust backend, and a Bun-compiled web
UI (`apps/web` — presentation and admin proxy only; Rust remains the sole
auth/signaling/media authority). Use Bun for TypeScript work and Docker for
Rust backend builds and tests.

[Client development](docs/plugin.md#build-dass-for-equicord-and-equibop) ·
[Backend development](docs/backend.md) · [Contributor guide](AGENTS.md) ·
[Report a bug](https://github.com/alkalines/DASS/issues)
