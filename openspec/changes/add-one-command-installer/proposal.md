# Proposal

## Why

Installing DASS today is a multi-step manual procedure documented in
`docs/plugin.md` and `docs/releasing.md`: verify Bun, Node and Git, clone the
repository, initialize the pinned submodules, run `bun scripts/build-plugin.mjs`,
then either inject the custom Equicord build into Discord Desktop or point
Equibop's custom Equicord location at `<repo>/build/Equicord/dist` and restart.
The README already promises a one-command installer ("One-command installation
is coming") and points users at manual steps until it exists. A single command
removes the most common failure points — wrong directory selected in Equibop,
injecting into the wrong client, missing prerequisites discovered halfway
through — while keeping the existing, reviewed build adapter as the only way
the bundle is produced.

## What Changes

- Add a one-command installer with one entrypoint per supported platform:
  - Linux (terminal): `curl -fsSL https://raw.githubusercontent.com/alkalines/DASS/main/scripts/install.sh | sh`
  - Windows (PowerShell): `irm https://raw.githubusercontent.com/alkalines/DASS/main/scripts/install.ps1 | iex`
- The entrypoints fail fast on prerequisites before cloning or building:
  - If Bun is not installed (or is too old), print a warning with the
    install instructions for the user's operating system and stop. The
    installer never installs Bun automatically.
  - Git, and Node >= 22 (required by the existing build adapter), are checked
    the same way: warn with per-OS instructions, never auto-install host
    packages.
- The command is standalone: the user does **not** clone the repository
  first. The fetched entrypoint checks prerequisites, then ensures the
  repository itself — cloning `https://github.com/alkalines/DASS.git` when
  absent, or safely updating it to the latest `main` when present — and only
  then hands off to the installer code inside that checkout. The installer
  therefore updates itself (bootstrap and shared logic) on every run.
- The cloned/updated branch defaults to `main` and can be selected with
  `--branch <name>` (for example `--branch dev`); a build of a non-default
  branch embeds that branch as the DASS updater's Dev tracking branch.
- Default installation directory is `~/Documents/alkalines-DASS`
  (Windows: `%USERPROFILE%\Documents\alkalines-DASS`), used as the repository
  checkout location. It can be overridden (flag / environment variable). An
  existing checkout there is updated in place when it can be done safely and
  is never deleted or overwritten; a checkout that cannot be safely updated
  stops the run untouched (see the re-run rule below).
- After cloning/updating, the installer initializes the pinned submodules and
  builds the client by reusing the existing `bun scripts/build-plugin.mjs`
  adapter (pinned Equicord `d4c6a3be8a2b40db5ff4342148aaa5912efce903` 1.15.20.0
  and Equibop `033422bb7431ea75791f003016613e9fb32cb464` 3.3.6). No new build
  path, loose-plugin copying, or downloaded bundle is introduced.
- After a successful build the installer configures the client appropriate to
  the platform:
  - **Windows / Discord Desktop:** inject the built
    `<repo>/build/Equicord/dist/desktop` bundle using the existing
    `bun run inject` flow (Equilotl) from the build checkout, after warning
    that Discord must be fully quit (including the tray process). Injection
    is never run against Equibop.
  - **Linux / Equibop:** write Equibop's `state.json` key `equicordDir` to the
    absolute `<repo>/build/Equicord/dist` path (the host appends `equibop`
    itself), preserving all other state keys, so the user only has to fully
    restart Equibop and enable DASS instead of picking the directory by hand.
    If no Equibop data directory is found, do not invent one silently: print
    the exact path to select in Developer Options.
- Re-running the same command is the update path: it fetch/fast-forward-updates
  the existing checkout (and submodules) to the latest `main`, reports the
  previous → new revision, then rebuilds/reconfigures idempotently — never a
  destructive reinstall. If the checkout cannot be safely fast-forwarded
  (local changes, diverged history, not on `main`, unrelated directory) or the
  update cannot be fetched, the run stops with the tree untouched and explains
  how to resolve it or proceed with the existing checkout via `--no-update`.
- Final output always states what was done and the remaining manual step
  (fully quit and restart the client, enable **DASS** in Equicord → Plugins,
  configure the backend URL in plugin settings). GUI loading, capture and
  media compatibility are **not** claimed by the installer.
- Update `README.md` (replace "One-command installation is coming") and
  `docs/plugin.md` / `docs/releasing.md` so the manual procedures remain the
  documented fallback and the installer is described as an automation of the
  same steps, not a separate installation path.

Not in scope for this change:

- Installing or updating Bun, Git, Node, Discord Desktop, or Equibop itself.
- macOS support (no documented Equibop/Discord acceptance path yet).
- Enabling the DASS plugin toggle, setting the backend URL, or any
  login/account setup — these stay in-client steps.
- Installing the Rust backend or Docker; backend hosting stays as documented.
- Signed/pinned installer downloads and checksum verification of the
  entrypoint scripts (tracked as a follow-up hardening item; see design).

## Capabilities

### New Capabilities

- `client-installation`: Standalone one-command installation of the DASS
  client — prerequisite checks with actionable warnings, cloning the
  repository to `~/Documents/alkalines-DASS` by default (no prior clone
  required) and self-updating that checkout on re-runs, reuse of the pinned
  build adapter, platform-appropriate client configuration (Windows Discord
  Desktop injection, Linux Equibop `equicordDir`), and honest completion
  reporting that never overstates runtime verification.

### Modified Capabilities

- None. `openspec/specs/` currently has no capabilities, and no existing
  requirement changes; the manual install procedures in `docs/` keep their
  current behavior and are referenced, not replaced.

## Impact

- **New files:** `scripts/install.sh` / `scripts/install.ps1` (standalone
  bootstraps fetched by the one command: prerequisite checks, clone/self-update
  of the repository checkout, then hand-off), `scripts/install.mjs` (shared
  build/configure logic runnable by Bun from the updated checkout), plus
  installer tests under `tests/` (following the existing `bun:test` layout).
- **Reused unchanged:** `scripts/build-plugin.mjs` and its pinned Equicord pin,
  `tooling/equicord/bun.lock`, submodule pins in `.gitmodules` /
  `vendor/Equicord` and `vendor/Equibop`, and the `bun run inject` flow from
  the build checkout.
- **Modified docs:** `README.md`, `docs/plugin.md` (manual fallback + installer
  section), `docs/releasing.md` only if the managed-bundle wording needs a
  cross-reference; `docs/change-logs.md` gets a Pending entry per release rules.
- **Platform assumptions recorded for review:** Linux → Equibop, Windows →
  Discord Desktop injection, matching the paths already documented as
  user-reported/tested in `docs/plugin.md`. A `--target` override is proposed
  in the design for users whose setup differs.
- **No runtime/client impact:** the installer is build-time terminal tooling
  run explicitly by the user. It adds no client helper process, daemon, proxy,
  or background service, consistent with the project constraint that the
  installed client must not spawn helpers. It never extracts Discord tokens,
  never sets DASS credentials, and never touches Discord media.
- **Known limitation carried over, not introduced:** Windows injection via
  Equilotl downloads the upstream installer at run time (existing documented
  behavior of `bun run inject`); the design flags pinning/review of that step
  for maintainers. Build success alone still does not prove GUI loading or
  capture on any platform.
