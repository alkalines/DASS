# Design

## Context

See `proposal.md` for motivation. The facts this design builds on, all from the
current tree:

- Manual installation today is `git submodule update --init --recursive` then
  `bun scripts/build-plugin.mjs` from the repository root (`docs/plugin.md`,
  "Build DASS for Equicord and Equibop"). The adapter pins Equicord
  `96c4bc842e6a35942754d246ed9f691896ceb21e`, refuses unrelated edits in its
  `build/Equicord` checkout, builds `--disable-updater --standalone`, and
  verifies the desktop (`patcher.js`) and Equibop (`main.js`) bundles contain
  DASS before printing "select this directory in Developer Options".
  It requires Node >= 22 and a Bun-resolved lockfile (`tooling/equicord/bun.lock`).
- Equibop 3.3.6 (pinned `033422bb7431ea75791f003016613e9fb32cb464`) resolves its
  data directory as `EQUICORD_USER_DATA_DIR || app.getPath("userData")`
  (`vendor/Equibop/src/main/constants.ts`) and stores `State` — including the
  optional `equicordDir` string (`vendor/Equibop/src/shared/settings.d.ts`) —
  in `state.json` in that directory (`vendor/Equibop/src/main/settings.ts`),
  writing via temp-file + rename on every change. The Equicord location picker
  validates `equibop/main.js` under the chosen directory and then sets
  `State.store.equicordDir` (`src/main/ipc.ts`, `src/main/utils/vencordLoader.ts`);
  at startup the host uses `join(equicordDir, "equibop")` (`src/main/vencordDir.ts`).
  So the installer must update `state.json`, not `settings.json`.
- Windows injection for a source build goes through `bun run inject` in the
  build checkout (`docs/plugin.md`): upstream `scripts/runInstaller.mjs`
  downloads the Equilotl CLI for the platform and runs it with
  `EQUICORD_DIRECTORY=<checkout>/dist/desktop` and `EQUICORD_DEV_INSTALL=1`.
  The releasing docs document the equivalent direct Equilotl `--install`
  invocation for managed bundles (`docs/releasing.md`).
- There is no root `package.json`; Bun tooling runs from scripts directly, and
  `bun:test` suites live under `tests/plugin`, `tests/release`, etc.

## Goals / Non-Goals

**Goals:**

- One shared implementation of the install logic, with only the thinnest
  possible per-OS bootstrap, so Linux and Windows behavior cannot drift.
- Fail fast on prerequisites (Bun first) before any clone, update, build, or
  client modification, with per-OS instructions and no automatic installs.
- Reuse the existing build adapter and injection flow unchanged; the installer
  orchestrates documented steps instead of inventing a parallel path.
- Make every destructive-adjacent action (reusing a directory, editing
  `state.json`, injecting) explicit, backed up, or refused with a reason.
- Keep the decision logic unit-testable without a real Discord/Equibop client.

**Non-Goals:**

- Auto-installing Bun, Git, Node, Discord, or Equibop; managing the backend;
  enabling the plugin toggle; setting the backend URL (see proposal scope).
- An uninstaller, a signed/checksummed installer release pipeline, or macOS.
- Changing the submodule pins or backend as part of installation.

## Decisions

### 1. Three layers: thin OS entrypoints + one shared Bun installer script

`scripts/install.sh` (Linux) and `scripts/install.ps1` (Windows) are the
one-command entrypoints. Each does only what must happen before Bun code can
run: confirm the OS, check Bun (presence + version), Git, and Node major,
resolve the install directory, then **clone or self-update the repository**
(Decision 4) and hand off to `bun scripts/install.mjs` inside the updated
checkout (forwarding arguments), setting a guard variable
(`DASS_INSTALL_BOOTSTRAPPED=1`) so the update runs exactly once. Because the
bootstrap is fetched fresh on every piped run and the executed installer code
comes from the updated checkout, the whole installer — bootstrap included —
updates itself; no stale local copy of `install.mjs` ever runs the
build/configure steps in the one-command flow.

`scripts/install.mjs` owns everything after the checkout is current:
argument/env resolution, checkout validation, submodule init/updating,
invoking `bun scripts/build-plugin.mjs`, bundle verification, target
configuration, and the final report. It is plain dependency-free ESM, guarded
so its pure helpers can be imported by tests without executing the install.
Run **directly** (developer path, bypassing the bootstrap), it uses the
checkout as-is unless `--update` is passed, in which case it performs the same
fast-forward self-update itself before proceeding.

Alternatives considered:

- *Duplicating the full logic in sh and PowerShell.* Rejected: two
  implementations of `state.json` editing and path rules will drift, and only
  one side is unit-testable here.
- *A single Bun script fetched and run directly.* Rejected: the Bun-missing
  case is a headline requirement, and a Bun script cannot run when Bun is the
  thing being reported missing.
- *Download-a-release-ZIP flow instead of clone-and-build.* Rejected for this
  change: the request is a from-source one-command install into
  `~/Documents/alkalines-DASS`, and the release ZIP/managed path remains the
  documented alternative, not a replacement.

### 2. Entrypoint distribution: raw scripts from `main`, inspectable on purpose

The documented commands fetch `scripts/install.sh` / `install.ps1` from
`raw.githubusercontent.com/alkalines/DASS/main/...` (Linux:
`curl -fsSL <url> | sh`; Windows: `irm <url> | iex`), matching the promise
already in the README. Because each piped run fetches the current bootstrap,
that layer self-updates by construction; the bootstrap then updates the
checkout and executes its equally current `install.mjs`. The same scripts
also work from a local checkout (`bash scripts/install.sh`,
`pwsh scripts/install.ps1`) — the update step runs first either way — and the
docs will show the download-inspect-run form as the cautious alternative.
Argument passing differs by pipe (`sh -s -- ...` on Linux; on Windows users
can download the script to pass parameters), which the README will state.

Alternatives considered: serving from tagged release assets (more reproducible,
but releases are manual and versioned, so the installer would lag `main` and
not exist until a release ships) and GitHub Pages (new infra for two small
files). Both are follow-ups; pinning/checksumming the entrypoints is recorded
in the proposal as future hardening, not v1.

### 3. Prerequisites: platform-specific recovery before checkout

- Bun: hard minimum 1.3.0 (the upstream Equibop floor) with a warning when
  missing/too old; the tested version (1.4.5) is named in the message as the
  known-good version, not enforced as an exact pin.
- Git: presence required (clone/self-update + submodules); no version floor
  beyond a parseable `git --version`.
- Node: major >= 22, mirroring the adapter's own check, so the failure is
  reported by the installer before the adapter would.

Entrypoints check all three before cloning **or updating** (Git is required
for both); `install.mjs` re-checks the tools. Linux links to the GitHub
guide with official downloads. PowerShell uses a native default-No prompt
before invoking WinGet with exact package IDs, then refreshes PATH and
checks again. Dry runs never install tools. No prompt runtime is required.

On repair, fetch even if HEAD matches the cached remote ref. Fast-forward
to the fetched revision if behind, rebuild and run the selected configuration
again. This supplements the in-client updater when Discord loses injection.

### 4. Install directory and self-update: the bootstrap clones or updates, never clobbers

Resolution order: `--dir <path>` flag, else `$DASS_INSTALL_DIR`, else
`$HOME/Documents/alkalines-DASS` (Windows `$env:USERPROFILE\Documents\alkalines-DASS`),
expanded to an absolute path and printed before any clone or update.
(`~` is expanded by the entrypoints/shell forms rather than passed literally.)

The entrypoint bootstrap owns this git plumbing (a few commands; all
decision-heavy logic stays in `install.mjs`, which re-validates the resulting
checkout):

- **Absent** → `git clone --branch main https://github.com/alkalines/DASS.git <dir>`,
  then `git submodule update --init --recursive` (the adapter enforces the
  pins); report the cloned revision.
- **Existing clean DASS checkout on `main`** (git repo whose `origin` matches
  the `alkalines/DASS` remote, https or ssh forms; `git status --porcelain`
  empty) → record the current revision, `git fetch origin main`, then
  `git pull --ff-only` (equivalently `merge --ff-only origin/main`), refresh
  submodules, and report previous → new revision — or "already up to date"
  when nothing moved. Only fast-forward is ever attempted: no merge commits,
  no reset, no stash.
- **Cannot safely update** — unrelated/non-git directory, different remote,
  dirty tree, diverged history, or a branch other than `main` → stop with the
  path, the reason, and how to resolve it; leave every file untouched; never
  `rm`. A failed fetch (offline) stops the same way, naming `--no-update`.
- **`--no-update`** → skip fetch/pull entirely, report the existing revision,
  and build that checkout as-is. This is the developer/offline escape hatch;
  the piped one-command form without it always self-updates.

Ordering guarantee: clone/update completes **before** `bun scripts/install.mjs`
runs, and the bootstrap sets `DASS_INSTALL_BOOTSTRAPPED=1` so `install.mjs`
never re-updates (no loop, no double pull). When `install.mjs` is run directly
without the bootstrap, it does not pull by default (developer path);
`--update` makes it perform the same fetch/ff-only update first. The
adapter's own protection (preserving a stale `build/Equicord` checkout into
`build/Equicord-backup-*`) is left untouched.

Alternatives considered:

- *Reuse the existing checkout as-is in the one-command flow (no implicit
  pull).* Rejected by explicit user decision: re-running the piped command
  must bring the installer itself current, or a stale `install.mjs` would
  silently build/configure with outdated logic. `--no-update` remains for
  developers who want the old behavior deliberately.
- *Download a fresh `install.mjs` to a temp file and run that.* Rejected:
  then the executed installer and the repository it builds could be different
  revisions; updating the checkout first and running its code keeps one
  revision for everything.

### 5. Build: delegate, then verify entry points

`install.mjs` runs `bun scripts/build-plugin.mjs` from the repo root with
inherited stdio, then verifies `build/Equicord/dist/desktop/patcher.js` and
`build/Equicord/dist/equibop/main.js` exist (the same artifacts the adapter
checks for DASS content). Any failure stops before client configuration. The
installer does not pass `--disable-updater` itself — the adapter already
builds standalone bundles for both targets.

### 6. Equibop configuration: probe, back up, merge, atomic rename

Data-directory resolution, in order:

1. `$EQUICORD_USER_DATA_DIR` if set (mirrors the host's own constant).
2. Platform candidates: Linux `$XDG_CONFIG_HOME/Equibop` or
   `~/.config/Equibop` (plus lowercase `equibop` — Electron's `userData`
   casing for packaged builds is an acceptance-time verification, see Risks);
   Windows `%APPDATA%\Equibop` (plus lowercase variant).

A candidate is usable only if it contains `state.json`. If zero or multiple
candidates qualify, the installer does **not** guess: it prints the manual
Developer Options path and reports partial completion (build done, client not
configured). If Equibop 3.3.6+ is detected as running (Linux process-name
check; Windows when the Equibop target is selected), it refuses the write for
the same reason: the running host rewrites `state.json` from memory.

The write itself mirrors the host's own persistence (`loadSettings` in
`vendor/Equibop/src/main/settings.ts`): parse the existing JSON object
(refuse and stop if it is not a JSON object — never overwrite), copy it to
`state.json.dass-backup-<timestamp>` beside the original, set only
`equicordDir` to the absolute `<repo>/build/Equicord/dist`, write a temp file
in the same directory, and rename over `state.json`. All other keys are
preserved byte-for-byte at the value level. Already-equal values are a no-op.
Before writing, `<dist>/equibop/main.js` must exist — the same validity rule
the host's picker applies. The user is told to fully quit and restart Equibop;
Equibop reads `equicordDir` at startup, so no live reload is promised.

### 7. Windows configuration: reuse `bun run inject`, require Discord quit

For the Discord Desktop target, the installer runs `bun run inject` inside
`<repo>/build/Equicord` with inherited stdio (the Equilotl selection prompt
must reach the user), which sets `EQUICORD_DIRECTORY` to
`<repo>/build/Equicord/dist/desktop` itself. Before that it checks whether
Discord is running (`tasklist` on Windows) and, if so, stops with the
"fully quit including tray" warning instead of injecting under a live client;
it never kills Discord. After a zero exit it reports success *of the step* and
the restart-and-enable instructions — the upstream runner swallows installer
errors (see Risks), so the design does not claim more than "the injector ran".

Alternatives considered: invoking the reviewed Equilotl CLI directly with
`--install` and the env vars set (as `docs/releasing.md` documents for managed
bundles). That gives a cleaner exit code but bypasses the documented
interactive source-build flow; it is left as a possible swap-in only if Windows
acceptance shows `bun run inject` is insufficient, and would need its own
verification against the pinned build checkout.

### 8. Targets and flags

`--target=auto|equibop|discord-desktop` (env `DASS_INSTALL_TARGET`), default
`auto` → `discord-desktop` on Windows, `equibop` on Linux, unsupported
elsewhere. Explicit targets run the corresponding configuration procedure on
either OS (Equibop on Windows uses the `%APPDATA%` candidates). `--no-update`
skips the bootstrap self-update (and the direct-run `--update` pull) and
installs from the existing checkout as-is; it requires that checkout to exist.
`--dry-run` prints the fully resolved plan (prerequisites, paths, target,
clone/update outcome that would apply based on local state, files that would
be written/injected) and performs no clone, fetch, pull, build, write, or
inject — this is also the main vehicle for automated tests of the resolution
logic. `--help` prints usage. No plugin-enable, backend-URL, or credential
flags exist by design.

### 9. Tests: pure logic in `bun:test`, clients only in manual acceptance

New `tests/installer/` suite (following the existing `bun:test` layout)
imports the pure helpers from `scripts/install.mjs` and covers: Bun/Node
version parsing and floors, install-directory resolution and override,
target defaulting, repository classification (absent→clone / clean `main`
behind→fast-forward / current / unrelated / dirty / diverged / wrong branch →
refuse, and `--no-update` bypass), Equibop candidate selection with temp
directories, and the
`state.json` merge (key preservation, backup creation, invalid-JSON refusal,
missing-`main.js` refusal, idempotent no-op). Entrypoints get syntax checks
(`sh -n`; PowerShell parsing when `pwsh` is available). Clone/build/inject
steps invoke external tools and real clients and are deliberately **not**
faked into passing; they are covered by a manual acceptance matrix (standalone
run clones into an empty home; re-run fast-forwards a behind checkout and runs
the updated code; dirty checkout is refused untouched; Linux: existing
Equibop picks up the bundle after restart and DASS enables; Windows: Discord
quits, injection completes, Discord relaunch loads DASS) whose results are
recorded in docs as runtime acceptance, per project rules. Existing suites
(`bun test ./tests/plugin ./tests/release`) must stay green; the adapter and
plugin are not modified.

### 10. Branch selection (`--branch`, default `main`) and updater embedding

Follow-up decision (post-approval): the entrypoints and `install.mjs`
accept `--branch <name>` / `DASS_INSTALL_BRANCH`, defaulting to `main`.
Clone (`--branch`), fetch, `pull --ff-only`, the clean-checkout
classification, and dry-run plans all use the selected branch; the
refuse-* untouched rules are unchanged. This supersedes the earlier
origin/main-only wording in Decisions 1/4/8.

Because a `--branch dev` install was expected to have the DASS updater
already configured for it, the Dev update channel is wired to the branch
embedded at build time instead of hardcoding `main`:

- `scripts/build-plugin.mjs` embeds `DASS_DEV_BRANCH` as the current
  branch when the checkout's origin is the official repository and the
  branch is `main` or known to origin (a remote-tracking ref exists,
  which an installer clone/fetch of that branch guarantees). Detached
  in-client Dev-update builds embed the validated `DASS_DEV_UPDATE`
  value. Release-version builds still embed nothing.
- `plugins/dass/nativeUpdates.ts` derives the Dev branch from the
  validated embedded value (falling back to `main`): `devHead` fetches
  `refs/heads/<branch>`, the Dev build fetches the same ref and passes it
  as `DASS_DEV_UPDATE`, and the confirmation dialog names that branch.

## Risks / Trade-offs

- [Entrypoint executes `main`-branch code via `curl | sh` / `irm | iex`] →
  Mitigation: keep `main` maintainer-only (existing release-branch rules),
  document download-inspect-run and local-checkout forms prominently, and
  track pinned/checksummed installer assets as follow-up hardening.
- [Packaged Equibop `userData` path casing/location differs from candidates
  (e.g. Flatpak `~/.var/app/...`, lowercase `equibop`)] → Mitigation: probe
  multiple candidates, only write when exactly one has `state.json`, otherwise
  fall back to printed manual instructions; verify against a real installed
  Equibop during acceptance (Open Question).
- [Running Equibop overwrites an edited `state.json` on exit/settings change] →
  Mitigation: detect a running Equibop and refuse the write with re-run
  instructions; back up the previous state either way.
- [`bun run inject`'s runner downloads the latest Equilotl and swallows its
  exit code, so injection failure may look like success] → Mitigation: inherit
  and surface its output, report only that the injector ran, and make Windows
  acceptance (quit Discord → inject → relaunch → DASS visible) the gate; do
  not add a second downloader in v1.
- [User's default-path checkout is a development tree with local work, and the
  one-command flow now self-updates by default] → Mitigation: ff-only pull
  only, refused outright for dirty/diverged/non-`main`/foreign-remote trees
  (left byte-untouched with an explanation); `--no-update` opts out explicitly;
  previous → new revision is always reported. Unrelated directories are never
  deleted.
- [A stale bootstrap or `install.mjs` runs before the update] → Mitigation:
  the piped bootstrap is fetched fresh every run and updates the checkout
  **before** exec'ing its `install.mjs`, so executed code is never the stale
  copy; `DASS_INSTALL_BOOTSTRAPPED=1` makes the update happen exactly once.
- [Running a local entrypoint file that the pull then replaces mid-run] →
  Mitigation: the piped form (primary, documented) executes from a stream, not
  the file; the local-file form re-execs the updated entrypoint after updating
  (guarded, once) before any substantive logic, and the acceptance matrix
  exercises the local form. Residual risk is limited to the few bootstrap
  lines before the re-exec.
- [A stale or foreign `state.json` is edited] → Mitigation: JSON-object
  validation, timestamped backup beside the file, single-key merge, atomic
  rename — the same write pattern the host itself uses.
- [Build success is mistaken for runtime compatibility] → Mitigation: the
  completion report and docs state plainly what remains unverified (GUI load,
  capture, audio), matching how `docs/plugin.md` already separates the two.

## Migration Plan

No data migration and no breaking change: the manual procedures keep working
unchanged, and the installer is additive (`scripts/install.{sh,ps1,mjs}` +
tests + docs). Rollback of the feature is removing those files and the docs
references. Rollback for a user who ran it: restore
`state.json.dass-backup-<timestamp>` (or clear the Equicord location in
Developer Options) for Equibop; for Discord Desktop, use Equilotl's standard
uninstall/repair flow — the installer intentionally ships no uninstaller in v1.
Deployment is just landing the scripts on `main`, after which the README
commands become true; until then the README keeps its "coming" wording and the
manual steps stay primary.

## Open Questions

- What is the exact `userData` directory name/casing of packaged Equibop 3.3.6
  builds on Linux and Windows (and under Flatpak)? Candidate probing makes
  this safe to answer during Windows/Linux acceptance without changing the
  design; whichever path is verified gets documented.
- Does `bun run inject` on Windows surface Equilotl failure visibly enough
  (output/exit) for the installer to distinguish failure, or should the
  installer switch to the direct reviewed Equilotl `--install` invocation
  documented for managed bundles? To be settled by the Windows acceptance run.
- Should the long-term entrypoint URL pin to a release tag once releases ship
  the installer scripts as assets? Maintainer decision after v1; the README
  command is the only place that would change.
