# Changelog

Notable changes to Discord Alternative ScreenShare (DASS), newest first. For each release, add one `## [VERSION] - YYYY-MM-DD` entry and group user-visible changes under Added, Changed, and Fixed as appropriate. Link implementation commits by short ID and leave uncommitted changes unlinked. Record runtime validation separately. Keep planned work out of release entries; [GitHub Releases](https://github.com/alkalines/DASS/releases) records what was published. See the [release guide](releasing.md#changelog-and-release-notes).

## Pending

### Changed

- Updated Equibop to 3.3.7 and Equicord to 1.15.22.5 (`18f8f0ad9`) to include the patches moved from Equibop. Both DASS bundles built.

### Fixed

- The [Linux host packaging script](plugin.md#build-and-run-the-equibop-host-on-linux) builds Equimic from source and checks that Electron can load the audio addon from the packaged app.

## [1.0.0] - 2026-12-12

**DASS 1.0.0 is out!** DASS remains experimental.

### Added

- **Browser web interface (`dass-web`):** a TanStack Start/Nitro app in `apps/web`, compiled to one Bun binary, now serves the administrator panel (replacing the Rust-embedded pages; `/admin/api/*` and its Basic auth are unchanged and proxied) and a normal-browser user interface for DASS-account sign-in, publisher-approved watching, and capability-gated screen sharing. The UI is served on the normal server port (Rust relays page and asset requests internally to loopback `dass-web`; no separate web port is published), and `docker compose logs backend` includes per-request `[dass-web]` access lines. No STUN/TURN server is configured anywhere: browser peers use an empty ICE server list, mDNS-hidden candidates are stripped to candidate-less offers, and the backend learns endpoints peer-reflexively in LAN auto-admission and public modes (static allowlist mode keeps its literal-candidate rule). Browser sign-in can now be remembered for the tab session and the user menu is unified across the browser and admin pages, and watch/share over the web interface was fixed up, including a dedicated call-room surface replacing the old single-page layout. Browser media compatibility and validated E2EE are **not** claimed: mock-upstream parity checks pass, but the browser acceptance matrix (browser↔plugin watch/share in both directions, E2EE fail-closed behavior, mobile watch-only) remains pending. See the [web-interface spike](web-interface-spike.md) and [backend guide](backend.md#web-interface-dass-web). ([`06b8c5d`](https://github.com/alkalines/DASS/commit/06b8c5d), [`92d66f3`](https://github.com/alkalines/DASS/commit/92d66f3), [`845d582`](https://github.com/alkalines/DASS/commit/845d582), [`2325a9d`](https://github.com/alkalines/DASS/commit/2325a9d))
- **One-command client installer:** the Linux (`curl -fsSL https://raw.githubusercontent.com/alkalines/DASS/main/scripts/install.sh | sh`) and Windows (`irm https://raw.githubusercontent.com/alkalines/DASS/main/scripts/install.ps1 | iex`) commands clone or self-update DASS into `~/Documents/alkalines-DASS`, check prerequisites first and offer missing build tools through WinGet with consent on Windows or link to Linux downloads, then configure Equibop or inject Discord Desktop. Rerun after a Discord update to fetch, rebuild and reinject even when the cached revision looks current. The branch defaults to `main` and `--branch <name>` selects another; builds of branches known to origin embed that branch for in-client Dev updates. The piped commands become usable once the installer scripts land on `main`. See the [plugin guide](plugin.md#one-command-installation). ([`3d4bb95`](https://github.com/alkalines/DASS/commit/3d4bb95), [`4de2cd7`](https://github.com/alkalines/DASS/commit/4de2cd7), [`4571972`](https://github.com/alkalines/DASS/commit/4571972))
- **Discord picture-in-picture popup:** DASS streams now have a popup surface in Discord's PiP window — bare full-bleed video with native popup chrome (channel/participant header, stop/settings), with the participant chosen by precedence: your own live share first, otherwise the remote stream you last watched/focused that is actually being received. A merely listed or still-loading remote share never auto-opens the popup, and the popup never shows grid-tile overlays or LIVE/quality indicators. ([`8770217`](https://github.com/alkalines/DASS/commit/8770217), [`b15e82a`](https://github.com/alkalines/DASS/commit/b15e82a), [`9bcb187`](https://github.com/alkalines/DASS/commit/9bcb187))
- **Pterodactyl web interface:** the Wings image now ships the compiled `dass-web` binary beside the Rust backend, and its entrypoint runs both in the default server mode (`/usr/local/bin/dass-backend` with no arguments), deriving the loopback relay, backend/web URLs, TLS trust anchor and browser origins from the Wings allocation as the standard image entrypoint does, and printing a startup summary (both children's logs stay inherited, like `docker compose logs` on the standard image). The UI, administrator pages and browser client are therefore served on the primary TCP allocation with no extra port; custom startup commands (including one-off provisioning) still run alone via `exec` without the web UI. Entrypoint tests with stub binaries cover the wiring, overrides, exit-status propagation and stop-signal forwarding; the Docker image build and a real Wings deployment remain unvalidated, so this is not claimed as verified Pterodactyl support. See the [Pterodactyl guide](pterodactyl.md). ([`d6992bc`](https://github.com/alkalines/DASS/commit/d6992bc))

- **In-client updates:** check for signed Stable updates or build from Dev on a managed install. Apply on restart, with rollback to the previous build. ([`c46dfaa`](https://github.com/alkalines/DASS/commit/c46dfaa))
- **Multi-client sharing and watching:** multiple publishers and viewers can share the same backend, and you can publish while watching up to 16 streams. Each watched stream has separate audio controls and automatically reconnects after temporary connection failures. Media sessions share two backend UDP ports and remain resource-bounded. ([`4839b5b`](https://github.com/alkalines/DASS/commit/4839b5b), [`0b3bb68`](https://github.com/alkalines/DASS/commit/0b3bb68))
- **Shared diagnostics:** view recent server and client logs in the admin panel or copy recent local logs from plugin settings. ([`06a463d`](https://github.com/alkalines/DASS/commit/06a463d))
- **Stream discovery recovery:** reconnect dropped directory connections with backoff and use `/dass_refresh` to refresh available streams without stopping an active share or watch session. Active media still needs restarting after a backend restart. ([`b502340`](https://github.com/alkalines/DASS/commit/b502340))
- **Manual Docker image builds:** build either backend image or both without creating a release, with optional image publication and a fast-build option that skips checks. Skipped checks are not validation. ([`a4e213b`](https://github.com/alkalines/DASS/commit/a4e213b), [`d48c4bc`](https://github.com/alkalines/DASS/commit/d48c4bc))

### Changed

- **One backend `.env`:** deployment configuration collapsed to a single repo-root `.env` (mode 0600, loaded raw) holding only `DASS_BIND_IP` and `DASS_ADVERTISED_IP` plus documented optional overrides. TLS paths, the listen/UDP ports and the web relay address are pinned in `compose.yaml`, and all resource limits are compiled-in constants — there is no settings table and no `/admin/settings` page anymore. Existing installations keep their accounts/database; copy `.env.example` on first setup only. ([`c5d837b`](https://github.com/alkalines/DASS/commit/c5d837b))
- **Web interface on the server port:** the separate Compose port 3000 for the web UI is gone. Rust now relays unmatched UI GET/HEAD requests to loopback `dass-web` internally (`DASS_WEB_UPSTREAM_ADDR`), while `/admin/api/*` and `/web/api/session` stay direct Rust routes, so the whole UI is served on the normal server port with nothing extra published. ([`6d6de34`](https://github.com/alkalines/DASS/commit/6d6de34))
- **Better in-client updating:** the update checker now distinguishes the signed stable and prerelease release channels (Dev builds no longer masquerade as version `0.0.0` stable), and a staged update is re-verified against the chosen channel/version before it is applied. ([`06ca32d`](https://github.com/alkalines/DASS/commit/06ca32d))
- **Specification-driven changes (OpenSpec):** adopted OpenSpec for change proposals, specs and tasks in-repo, and archived the completed web interface change into the main `browser-client` and `web-interface` specs. ([`1ee38cc`](https://github.com/alkalines/DASS/commit/1ee38cc), [`2d0808f`](https://github.com/alkalines/DASS/commit/2d0808f))
- **Documentation:** installer, picker, audio, source-change and tile notes were documented in the plugin guide, and the changelog/README structure was overhauled. ([`3865c8a`](https://github.com/alkalines/DASS/commit/3865c8a), [`6ee0930`](https://github.com/alkalines/DASS/commit/6ee0930), [`9fc86d2`](https://github.com/alkalines/DASS/commit/9fc86d2), [`8300938`](https://github.com/alkalines/DASS/commit/8300938))
- **Discord Desktop picker:** use Discord's Go Live picker for DASS source, quality and audio settings. ([`1a30d2a`](https://github.com/alkalines/DASS/commit/1a30d2a))
- **Discord-style call tiles:** DASS tiles use Discord's own hover overlay, LIVE badge with quality, Watch Stream button, loading spinner and menu wording. ([`dbfe286`](https://github.com/alkalines/DASS/commit/dbfe286), [`c0e23a0`](https://github.com/alkalines/DASS/commit/c0e23a0), [`d8ce891`](https://github.com/alkalines/DASS/commit/d8ce891))
- **Change Stream:** switch sources without disconnecting viewers. Turning stream audio on or off restarts the share. ([`22a9606`](https://github.com/alkalines/DASS/commit/22a9606))
- Updated the Equicord and Equibop pins several times since 1.0, most recently to Equicord 1.15.22.1 and Equibop 3.3.6. ([`ba91041`](https://github.com/alkalines/DASS/commit/ba91041), [`b5daa1d`](https://github.com/alkalines/DASS/commit/b5daa1d), [`c4aab37`](https://github.com/alkalines/DASS/commit/c4aab37), [`4bf7fba`](https://github.com/alkalines/DASS/commit/4bf7fba), [`f47ab97`](https://github.com/alkalines/DASS/commit/f47ab97), [`72e8460`](https://github.com/alkalines/DASS/commit/72e8460), [`535188c`](https://github.com/alkalines/DASS/commit/535188c))
- **Viewer approval:** automatic approval is now on by default for first-contact and unchanged pinned identities; existing saved preferences are retained. Disable it to require permission for each watch request. Changed keys still require an explicit decision, and same-device rejoining rotates media keys without silently replacing an admitted device. ([`82de96f`](https://github.com/alkalines/DASS/commit/82de96f))

### Fixed

- **Endless loading spinner on watched streams:** oversized/detailed keyframes could exceed the old 256 KiB E2EE frame bound, and throwing inside the insertable-stream transform cancelled that track's pipe — including later keyframes — leaving viewers on an infinite spinner. The per-frame bound is now 2 MiB, malformed/oversized frames are dropped (counted) instead of throwing, and a tile that still has no video after 15 s replaces the spinner with a "No video yet — ask the streamer to restart" message; playback still resumes when video arrives. ([`e67912e`](https://github.com/alkalines/DASS/commit/e67912e))
- **Web sign-in after an ordinary page load:** the browser session restore leaked its in-flight controller when the signed-out load resolved with no remembered account (HTTP 204), so the manual sign-in guard silently returned — the Sign in button cleared the password and made no request. This affected the Pterodactyl image in particular. Restore now releases the slot when no session was entered, concurrent attempts fail with a visible error instead of silently, and regression source assertions cover the wiring. Real-browser sign-in re-acceptance remains pending. ([`3d7f877`](https://github.com/alkalines/DASS/commit/3d7f877))
- **Unrelated account changes no longer kill live streams:** a policy reload (e.g. an administrator adding a user) used to revoke every live signaling session and its media. Sessions are now revoked only when their own account was removed or its password changed, which also makes transmission survive unrelated admin edits. ([`8770217`](https://github.com/alkalines/DASS/commit/8770217))
- **Web interface watch/stream:** fixed watch and publish sessions in the browser client, including ICE candidate handling for candidate-less offers and peer-reflexive endpoint learning on the backend. ([`845d582`](https://github.com/alkalines/DASS/commit/845d582))
- **One-command installer prerequisites:** missing or outdated build tools are now reported in one pass before anything is cloned or changed, with the install offer (Windows WinGet / Linux download links) applied only to what is actually missing. ([`4571972`](https://github.com/alkalines/DASS/commit/4571972))

- Fixed opening a focused DASS tile on Discord build 679109. ([`291d001`](https://github.com/alkalines/DASS/commit/291d001), [`96b159e`](https://github.com/alkalines/DASS/commit/96b159e))
- Restored the Share button, Go Live picker and stream tile controls affected by Discord builds 661871, 668923 and 670026. ([`5d72a59`](https://github.com/alkalines/DASS/commit/5d72a59), [`03e8daa`](https://github.com/alkalines/DASS/commit/03e8daa), [`25e2fc5`](https://github.com/alkalines/DASS/commit/25e2fc5))
- Fixed connections to custom HTTPS backends that failed with `socket`. ([`0ede716`](https://github.com/alkalines/DASS/commit/0ede716))
- Windows screen audio excludes Discord call audio; window sharing captures only the selected app. Restart Discord after enabling DASS for screen audio. ([`7983676`](https://github.com/alkalines/DASS/commit/7983676))
- Improved recovery from packet bursts and temporary connection drops. Fixed shares blanking or stopping when viewers join, leave or reconnect. ([`da74f08`](https://github.com/alkalines/DASS/commit/da74f08), [`b1e4938`](https://github.com/alkalines/DASS/commit/b1e4938))
- Reselecting the current voice channel no longer stops an active share or watch.
- Stream tiles give clearer failure messages and let viewers explicitly trust a changed publisher identity.

- **Windows-to-Linux video:** corrected encrypted VP8 frame headers and preserved source RTP packet ordering and loss gaps during backend forwarding to address corrupted playback. Added separate header-mismatch diagnostics to help investigate remaining failures. This is a partial improvement, not a claim that all Windows-to-Linux streaming issues are resolved. ([`57f57b2`](https://github.com/alkalines/DASS/commit/57f57b2), [`3972cdd`](https://github.com/alkalines/DASS/commit/3972cdd))
- **Simultaneous sharing:** ending a watched stream no longer revokes independent account access or stops the viewer's own share. Improved capacity-error reporting and paced signaling requests for multiple viewers. ([`f5e6c82`](https://github.com/alkalines/DASS/commit/f5e6c82))
- **Backend builds:** corrected Rust build errors introduced during multi-client transport work. ([`2f0a760`](https://github.com/alkalines/DASS/commit/2f0a760), [`68dca40`](https://github.com/alkalines/DASS/commit/68dca40))

### Validation and upgrade notes

- Update the backend and both clients for the transport and diagnostics changes. See the [client guide](plugin.md) for compatibility and testing status.
- On 2026-10-23, the user reported partial improvement when streaming from a Windows client to a Linux client. Exact client builds and tested revisions were not supplied; full cross-platform runtime acceptance remains pending.
- The VP8 framing change requires **both publisher and viewer** to rebuild and restart; older video envelopes are rejected without a legacy or plaintext fallback. The RTP forwarding correction also requires an updated backend.
- Backend regression tests for packet reordering, loss gaps and rollover were added, but the implementation notes record validation blocked by Docker socket access. No new build or media validation is claimed by this changelog update.
- The browser web interface, the Pterodactyl web image and the one-command installer are part of 1.0 as source, with automated/entrypoint tests where noted above. Docker validation of the Rust and web images, a from-clean one-command clone, Windows installer/injection acceptance, a real Wings deployment, Equibop GUI-load verification after installer-written configuration, and the browser acceptance matrix remain pending; GUI loading, capture and media compatibility are not claimed. See the verified-vs-intended notes in the [plugin guide](plugin.md#one-command-installation).

## [1.0.0] - Pre-release - 2026-10-22

### Added

- **Discord Desktop capture:** added a native screen picker for standard Discord Desktop, including Windows client support. Thanks to [@Gabriel-Hiss](https://github.com/Gabriel-Hiss). ([`63308cd`](https://github.com/alkalines/DASS/commit/63308cd))
- **Publisher approvals:** show incoming viewer requests with explicit approve/deny actions and optional automatic approval. ([`f5d810f`](https://github.com/alkalines/DASS/commit/f5d810f))
- **Pterodactyl image:** added a separate Wings-compatible backend image target. This is an image, not an importable Pterodactyl or Pelican egg. ([`6499f2c`](https://github.com/alkalines/DASS/commit/6499f2c))

### Fixed

- **Viewer feedback:** explain when publisher approval is pending or has timed out instead of leaving viewers without a clear status. ([`2e3c58c`](https://github.com/alkalines/DASS/commit/2e3c58c))
- **Plugin builds:** tolerate staged protocol-header line endings during validation. ([`1574b97`](https://github.com/alkalines/DASS/commit/1574b97))


## [0.1.0] - 2026-10-21

Initial experimental release: [tag and source](https://github.com/alkalines/DASS/releases/tag/v0.1.0) at [`1d5805e`](https://github.com/alkalines/DASS/commit/1d5805e68c66c0828637bb2b6ac8fcb159a84670).

### Added

- **Client integration:** custom Equicord builds provide DASS sharing/watch UI; the plugin-owned Equibop capture adapter avoids a modified host application. Discord Desktop publishing was not supported by this release. ([`f47b877`](https://github.com/alkalines/DASS/commit/f47b877))
- **Experimental E2EE:** client-side encrypted media with publisher-controlled viewer admission, serialized worker epochs and fresh keys on viewer admission. These changes do not establish independently reviewed confidentiality. ([`5a1db65`](https://github.com/alkalines/DASS/commit/5a1db65), [`a61b5cd`](https://github.com/alkalines/DASS/commit/a61b5cd), [`34ae84b`](https://github.com/alkalines/DASS/commit/34ae84b))
- **Public transport mode:** authenticated, observed-peer-bound admission and bounded resources for experimental Internet transport. ([`d165192`](https://github.com/alkalines/DASS/commit/d165192))
- **Administration and persistence:** web-panel session monitoring/stream controls and SQLite-backed accounts/configuration. ([`b05daee`](https://github.com/alkalines/DASS/commit/b05daee), [`c40e68d`](https://github.com/alkalines/DASS/commit/c40e68d))
- **Release distribution:** GitHub Actions packages custom Equicord bundles and backend images, with manual-update notifications. ([`b19000c`](https://github.com/alkalines/DASS/commit/b19000c))

### Fixed

- **Build dependencies:** removed the unused `zip-local` dependency from the dedicated Equicord build adapter. ([`1d5805e`](https://github.com/alkalines/DASS/commit/1d5805e))
