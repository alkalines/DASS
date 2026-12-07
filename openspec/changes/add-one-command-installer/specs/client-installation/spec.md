# Spec Delta

## Purpose

Defines the standalone one-command client installer: how prerequisites are
checked, how it clones and self-updates the repository with no prior clone
required, how the pinned Equicord bundle is built, and how each supported
client (Discord Desktop on Windows, Equibop on Linux) is configured, without
overstating what a successful install proves.

## ADDED Requirements

### Requirement: One command per supported platform

The installer SHALL need no prior clone and no other command from the user: a
single shell pipeline on Linux and a single PowerShell pipeline on Windows
(both documented in the README) SHALL clone or self-update the repository and
run the installer from that checkout. macOS SHALL be reported as unsupported.

#### Scenario: Linux user runs the one command

- **WHEN** a Linux user who has not cloned the repository pastes the documented shell command into a terminal
- **THEN** the installer proceeds from prerequisite checks through cloning/updating the repository to a configured Equibop client or an actionable failure, with no other command required from the user

#### Scenario: Windows user runs the one command

- **WHEN** a Windows user who has not cloned the repository pastes the documented PowerShell command into PowerShell
- **THEN** the installer proceeds from prerequisite checks through cloning/updating the repository to a configured Discord Desktop installation or an actionable failure, with no other command required from the user

#### Scenario: Unsupported platform

- **WHEN** the installer runs on a platform other than Linux or Windows
- **THEN** it exits without cloning, building, or modifying any client, and states which platforms are supported

### Requirement: Bun is checked first and missing Bun warns without installing it

Before cloning or building, the installer SHALL verify that Bun is present and
meets the minimum supported version. If Bun is missing or too old, it SHALL
warn the user to install Bun with instructions for their operating system and
exit non-zero. It SHALL NOT install Bun automatically.

#### Scenario: Bun is not installed

- **WHEN** Bun is not found on PATH
- **THEN** the installer prints a warning naming Bun, gives the install instructions for the user's OS, exits non-zero, and has not cloned or updated the repository or modified any client

#### Scenario: Bun is too old

- **WHEN** the installed Bun version is below the minimum supported version
- **THEN** the installer warns that Bun must be upgraded, shows the current and required versions and the per-OS instructions, and exits non-zero before building

#### Scenario: Bun satisfies the version check

- **WHEN** Bun is present at or above the minimum supported version
- **THEN** the installer continues and reports the detected Bun version

### Requirement: Other build prerequisites warn and stop

The installer SHALL check the remaining prerequisites of the existing build
(Git, and Node >= 22 as required by the build adapter) before building. A
missing or too-old prerequisite SHALL produce a warning with per-OS install
instructions and a non-zero exit, and SHALL NOT be installed automatically.

#### Scenario: Git is missing

- **WHEN** Git is not found on PATH
- **THEN** the installer warns with the Git install instructions for the user's OS, exits non-zero, and does not clone, update, build, or modify any client

#### Scenario: Node is too old

- **WHEN** Node is present but older than major version 22
- **THEN** the installer warns that Node >= 22 is required, exits non-zero, and does not start the build

### Requirement: Default installation directory is ~/Documents/alkalines-DASS

The repository SHALL be installed into `~/Documents/alkalines-DASS` by
default (Windows: `%USERPROFILE%\Documents\alkalines-DASS`), expanded to an
absolute path. The user SHALL be able to override it with an explicit option
or environment variable, and the effective path SHALL be shown before any
clone or modification happens.

#### Scenario: No override given

- **WHEN** the installer runs with no directory override on Linux
- **THEN** it uses `$HOME/Documents/alkalines-DASS` as the repository location and prints that absolute path

#### Scenario: Windows default directory

- **WHEN** the installer runs with no directory override on Windows
- **THEN** it uses `%USERPROFILE%\Documents\alkalines-DASS` as the repository location and prints that absolute path

#### Scenario: User overrides the directory

- **WHEN** the user supplies an alternative install directory
- **THEN** the installer uses that absolute path instead of the default and reports it before proceeding

### Requirement: Entrypoint clones and self-updates the repository

Run via the one-command entrypoint, the installer SHALL clone
`https://github.com/alkalines/DASS.git` into an absent install directory, or
fast-forward an existing clean checkout to the latest `origin/<branch>`.
The branch defaults to `main` and is selectable with `--branch <name>` (or
`DASS_INSTALL_BRANCH`), applying to clone, fetch, fast-forward, and the
clean-checkout requirement alike. Build steps SHALL run from that updated
checkout, and an unsafe checkout SHALL stop the run untouched.

#### Scenario: Fresh install clones the repository

- **WHEN** the installation directory does not exist
- **THEN** the installer clones `https://github.com/alkalines/DASS.git` (`main` by default, or the `--branch` selection) into it, initializes the pinned submodules, reports the cloned revision, and builds from that checkout

#### Scenario: User selects a different branch

- **WHEN** the user passes `--branch dev` (or sets `DASS_INSTALL_BRANCH=dev`)
- **THEN** the installer clones or fast-forwards the `dev` checkout instead of `main`, reports the outcome for that branch, and refuses other-branch, dirty, or diverged checkouts for that branch exactly as it would for `main`

#### Scenario: Re-run updates an existing checkout

- **WHEN** the installation directory already contains a clean DASS checkout on `main` that is behind `origin/main`
- **THEN** the installer fetches and fast-forwards it, refreshes the submodules, reports the previous → new revision, and runs the updated checkout's installer code

#### Scenario: Re-run when already current

- **WHEN** the existing checkout is already at the latest `origin/main`
- **THEN** the installer reports it is up to date and proceeds to build from that checkout without rewriting it

#### Scenario: Checkout that cannot be safely updated is left untouched

- **WHEN** the directory is unrelated, not a DASS checkout, dirty, diverged, or not on `main`
- **THEN** the installer stops with an explanation naming the directory and how to resolve it or use `--no-update`, and leaves its contents unchanged

#### Scenario: Update cannot be fetched

- **WHEN** fetching the latest `main` fails (for example, no network)
- **THEN** the installer stops before building, reports that self-update failed, and names `--no-update` as the way to proceed with the existing checkout

#### Scenario: User opts out of self-update

- **WHEN** the user passes `--no-update` with an existing DASS checkout
- **THEN** the installer skips fetch/pull, reports the existing revision it will use, and builds from that checkout as-is

### Requirement: The bundle is built only through the existing pinned adapter

The installer SHALL build the client by initializing the pinned submodules and
running the existing `bun scripts/build-plugin.mjs` adapter (Equicord
`d4c6a3be8a2b40db5ff4342148aaa5912efce903`, Equibop
`033422bb7431ea75791f003016613e9fb32cb464`). A failed build SHALL stop the
install before any client is configured, and success requires the desktop and
Equibop bundle entry points to exist under `<repo>/build/Equicord/dist`.

#### Scenario: Build succeeds

- **WHEN** submodule initialization and the build adapter complete successfully
- **THEN** `<repo>/build/Equicord/dist/desktop/patcher.js` and `<repo>/build/Equicord/dist/equibop/main.js` exist and the installer proceeds to client configuration

#### Scenario: Build fails

- **WHEN** the build adapter exits non-zero
- **THEN** the installer reports the failure, exits non-zero, and does not inject into Discord or modify Equibop settings

### Requirement: A non-default branch build configures the DASS updater for that branch

When the installer builds a checkout of a branch other than `main`, the
build SHALL embed that branch as the updater's Dev tracking branch
(`DASS_DEV_BRANCH`) whenever the branch is known to the official origin
(which a clone or fetch of the branch guarantees), and the in-client Dev
update channel SHALL fetch and build that embedded branch instead of
hardcoding `main`. Release-version builds SHALL remain unchanged (no Dev
tracking branch embedded).

#### Scenario: Build from the dev branch tracks dev updates

- **WHEN** the installer clones or updates `--branch dev` from the official origin and builds it
- **THEN** the resulting bundle embeds `dev` as its Dev tracking branch, so later in-client Dev updates check and build `refs/heads/dev`

#### Scenario: Main builds behave as before

- **WHEN** the installer builds the default `main` checkout
- **THEN** the bundle embeds `main` as its Dev tracking branch and Dev updates continue to track `refs/heads/main`

### Requirement: Windows configures Discord Desktop by injection

On Windows, after a successful build, the installer SHALL install the built
desktop bundle into Discord Desktop using the existing injection flow pointing
at `<repo>/build/Equicord/dist/desktop`. It SHALL warn beforehand that Discord
must be fully quit, including its tray process, and SHALL NOT inject into
Equibop or point Equibop at the desktop bundle.

#### Scenario: Windows injection completes

- **WHEN** the build succeeds on Windows and Discord is fully quit
- **THEN** the desktop bundle under `<repo>/build/Equicord/dist/desktop` is injected into the selected Discord installation and the installer reports the restart step

#### Scenario: Discord is still running

- **WHEN** Discord appears to be running when injection is about to start
- **THEN** the installer warns that Discord must be fully quit (including the tray process) and does not claim injection succeeded

### Requirement: Linux configures Equibop via equicordDir

On Linux, after a successful build, the installer SHALL set Equibop's
`state.json` key `equicordDir` to the absolute `<repo>/build/Equicord/dist`
path — never the `dist/equibop` child — while preserving every other key. It
SHALL only do so when `<dist>/equibop/main.js` exists, and SHALL respect
`EQUICORD_USER_DATA_DIR` when Equibop uses it.

#### Scenario: Equibop state is updated in place

- **WHEN** a valid built bundle exists and an Equibop `state.json` is found
- **THEN** `equicordDir` equals the absolute `<repo>/build/Equicord/dist` path, all pre-existing state keys are unchanged, and the previous state is backed up or recoverable

#### Scenario: No Equibop data directory exists

- **WHEN** no Equibop data directory or `state.json` can be found
- **THEN** the installer does not fabricate Equibop settings and instead prints the exact absolute path the user must select under Developer Options → Equicord location

#### Scenario: Invalid bundle is not configured

- **WHEN** `<repo>/build/Equicord/dist/equibop/main.js` does not exist
- **THEN** the installer refuses to set `equicordDir` and reports that the build output is missing or incomplete

### Requirement: Running clients are not silently edited underfoot

The installer SHALL NOT write Equibop settings while Equibop appears to be
running, and SHALL warn on Windows before injecting while Discord is running.
In both cases it SHALL tell the user to fully quit the client and re-run or
continue, rather than killing the client itself.

#### Scenario: Equibop is running on Linux

- **WHEN** an Equibop process is detected and Equibop configuration is about to run
- **THEN** the installer leaves `state.json` unchanged, explains that Equibop must be fully quit (including the tray) so settings are not overwritten, and exits non-zero or stops before that step

#### Scenario: Client is never killed by the installer

- **WHEN** a client process is detected during installation
- **THEN** the installer warns the user but does not terminate the Discord or Equibop process

### Requirement: Target selection defaults to the platform and can be overridden

Without options, the installer SHALL target Discord Desktop on Windows and
Equibop on Linux. A user SHALL be able to select the other documented target
explicitly, and configuration SHALL follow the selected target rather than the
platform default.

#### Scenario: User selects Equibop explicitly on Windows

- **WHEN** the user explicitly selects the Equibop target on Windows
- **THEN** the installer configures Equibop's `equicordDir` and does not inject into Discord Desktop

### Requirement: Re-running the installer is safe

Re-running the same command SHALL be the update path: it SHALL self-update the
checkout to the latest `main` (or report it current), rebuild the bundle from
the updated code, and re-apply the same client configuration — without
duplicating, deleting user settings, or leaving the client configured for a
stale install path or stale installer code.

#### Scenario: Installer is run twice

- **WHEN** the user runs the installer a second time with the same options
- **THEN** the same repository and bundle locations are reused, the checkout is updated (or reported current), the client ends up configured for the same `<repo>/build/Equicord/dist` path built from the updated code, and no duplicate or destructive change occurs

### Requirement: Completion report is accurate and complete

On success, the installer SHALL report the repository path and revision
(cloned, updated previous → new, already current, or as-is under
`--no-update`), the bundle path, the client configuration it applied, and the
remaining manual steps: fully quit and restart the client, enable DASS in
Equicord → Plugins, and set the backend URL in the plugin settings. It SHALL
NOT claim GUI loading, capture, audio, or media compatibility as verified.

#### Scenario: Successful install summary

- **WHEN** build and client configuration complete
- **THEN** the final output lists the install directory and revision outcome, the bundle directory, what was configured, and the restart/enable/backend steps still required from the user

#### Scenario: Partial completion is reported as partial

- **WHEN** the build succeeds but client configuration cannot be completed (for example, no Equibop data directory exists)
- **THEN** the output distinguishes the built bundle from the unconfigured client and gives the exact manual step, without reporting full success

### Requirement: The installer handles no credentials and installs no prerequisites

The installer SHALL NOT extract or transmit Discord tokens, ask for or store
DASS passwords, set the backend URL, or enable the plugin on the user's
behalf. It SHALL NOT install Bun, Git, Node, Discord Desktop, or Equibop; an
absent prerequisite or client is a warning with instructions, not an automatic
installation.

#### Scenario: Missing client is reported, not installed

- **WHEN** neither Discord Desktop nor Equibop is found on the target platform
- **THEN** the installer completes prerequisite checks and the build only as far as it safely can, then reports which client is missing and how the built bundle is used with it, without installing a client

#### Scenario: No credential prompts

- **WHEN** the installer runs from prerequisite checks through client configuration
- **THEN** it never prompts for a Discord or DASS password and never writes credentials into any settings file
