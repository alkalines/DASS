# DASS — Discord Alternative ScreenShare

Our mission is to let you share your screen in Discord through a server you
control, while keeping voice calls in Discord. Everyone sharing or watching
needs the DASS client.

**DASS is still in beta.** See the [changelog](docs/change-logs.md) and
[known limitations](docs/security-release.md).

## Install the client

**One-command installation is coming.** On Linux, you'll paste the install
command into your terminal. On Windows, you'll paste it into PowerShell.

Until the installer is ready, see [Downloads](https://github.com/alkalines/DASS/releases)
and the [manual installation guide](docs/plugin.md#build-dass-for-equicord-and-equibop).

## Host a backend

DASS runs on Docker. Follow the [backend setup guide](docs/lan-accounts.md) to
configure your server and create DASS accounts, then share the server URL with
the people you want to stream with.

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

## Development

DASS is a TypeScript Equicord plugin and a Rust backend. Use Bun for the client
and Docker for backend builds and tests.

[Client development](docs/plugin.md#build-dass-for-equicord-and-equibop) ·
[Backend development](docs/backend.md) · [Contributor guide](AGENTS.md) ·
[Report a bug](https://github.com/alkalines/DASS/issues)
