# Releases and update notices

Discord Alternative ScreenShare (DASS) releases are ordinary builds of manually
selected source revisions. There are no scheduled merges, scheduled builds,
automatic dependency updates, deployments or unattended client updates.
The workflow is `.github/workflows/release.yml` in this same repository.

For image-only builds without a release, use the separate manual
[Build Docker images workflow](images.md). It can build either target or both,
download loadable image artifacts, or publish isolated manual tags to GHCR.

## Publishing

> [!WARNING]
> Releases are experimental. Production use and unrestricted public deployment
> are not recommended, even when E2EE and public hosting work in a tested setup.

### Changelog and release notes

Before publishing, update [the changelog](change-logs.md) with exactly one
`## [VERSION] - YYYY-MM-DD` entry matching the intended release version (also for
backend-only releases). Group entries under Added, Changed, Fixed, Validation or
Pending / not released as appropriate. Explain the user-visible behavior and
limitations; link implementation commits with short displayed IDs. Never invent
IDs for uncommitted work or describe planned features as shipped. Move pending
items to a future entry before publishing if they are not part of that release.

The workflow rejects missing, empty or duplicate version entries before builds.
Each version needs exactly one `## [VERSION] - YYYY-MM-DD` heading; a
`## [VERSION] - Pre-release - YYYY-MM-DD` heading for the old pre-release does
not count as that entry. `scripts/release-notes.mjs` copies that entry into
GitHub Release notes and adds the experimental warning, full DASS/upstream
revisions and immutable backend image digests.

Record user-reported acceptance separately from automated checks, including date,
tested scope and available revisions. E2EE/public-hosting functional success does
not close independent security review, network/capacity or deployment gates.

### Triggering publication

Push a versioned branch after committing and testing the intended source:

| Branch | Git tag | Contents |
| --- | --- | --- |
| `release/1.0.0` | `backend-v1.0.0` | Backend images only |

Releases are backend-only: clients are installed or rebuilt with the
[one-command installer](plugin.md#one-command-installation), so the workflow
builds no client ZIP and signs no client-update assets. Earlier full releases
(including the retained `v1.0.0` pre-release) are not rewritten.

These are **stable GitHub Releases**, not prereleases. Stable is a distribution
channel, not a production-readiness claim. The project remains experimental.
Creating a branch locally does nothing; pushing it triggers the workflow.
Subsequent pushes to an already released version fail rather than move its tag.
Use a new version for the next release. Versions must increase numerically.
Prerelease suffixes are not supported by this workflow, and two-part versions
such as `1.0` are invalid — use `release/1.0.0`, not `release/1.0`. (The legacy
`release/backend/VERSION` spelling is still accepted and means the same.)

Alternatively, run **Actions → Release → Run workflow**, select the intended
source branch, and supply the backend `version`. A manual run also publishes a
stable release and creates its tag. Keep write access to release branches and
workflow dispatch restricted to trusted maintainers.

The workflow:

1. Validates the version and rejects existing tags or older/equal release versions.
2. Runs the full Bun test suites — plugin, installer, release, admin and
   Pterodactyl tests — without building a client bundle. Client lint, host
   typecheck and bundle builds happen in the one-command installer, not in CI.
3. Builds the existing Dockerfile, including Docker-only Rust formatting,
   warnings-denied Clippy, locked workspace tests and locked release compilation.
4. Pushes `ghcr.io/alkalines/dass:VERSION` and
   `ghcr.io/alkalines/dass:VERSION-pterodactyl` with OCI source/revision/version
   labels, BuildKit provenance and an SBOM. Initial image support is
   **linux/amd64 only**.
5. Creates the Git tag at the exact workflow commit and publishes release assets.
6. Advances standard image aliases `stable` and `latest`, and the Wings image alias
   `pterodactyl`, after GitHub publication succeeds.

All steps run in one workflow: a tag created using `GITHUB_TOKEN` does not need to
trigger another workflow. A failed build does not publish a GitHub Release. An
image push can precede a later publication failure; do not treat an unreferenced
image as a published release. If alias promotion fails after release creation,
use the published version/digest and repair aliases manually; do not move the tag.

The workflow uses GitHub's `GITHUB_TOKEN` with `contents: write` and
`packages: write` only in the publishing job. No registry password or PAT is
needed. Repository/organization policy must permit these permissions and GHCR
package creation. After the first push, make the GHCR package public if anonymous
pulls are intended; public source alone does not guarantee public package access.
Protect release tags against modification/deletion, review workflow changes and
third-party action updates, and retain the corresponding GPL source and notices.

The workflow does not use the `DASS_RELEASE_SIGNING_KEY` secret: it signs
nothing. That secret and `scripts/package-client-update.mjs` remain only for
building signed client-update assets manually (see Update notifications);
existing managed installs keep their original trusted key.

Release assets include:

- Every release: `backend-image.json`, containing the image name, immutable digest,
  source commit, version and platform.
- Every release: `pterodactyl-image.json`, containing the Pterodactyl image's name,
  versioned tag, immutable digest, source commit, version, platform and build target.

The `stable` and `latest` aliases refer only to the standard runtime image.
The `pterodactyl` alias tracks the same digest as the newest published
`VERSION-pterodactyl` tag; use the versioned tag or digest for exact pins. See
[Pterodactyl setup](pterodactyl.md).

Earlier full releases attached a custom Equicord ZIP (`dass-equicord-VERSION.zip`
plus `SHA256SUMS`) and, for signed in-client Stable updates,
`dass-client-VERSION.manifest.json` / `dass-client-VERSION.json.gz`. Those
assets stay attached to their existing releases; new backend-only releases add
none. A ZIP from an earlier release is the **complete custom Equicord `dist`**,
containing desktop and Equibop targets, with the Equicord GPL license and a
corresponding-source pointer; `dist/managed` is preconfigured for in-client
updates, including the release verification key. The separate ZIP checksum is
for manual downloads; the updater verifies the signed manifest and bundle digest.

## Installing a downloaded client bundle

Extract the ZIP to a persistent directory you control. Use `dist/managed`
for in-client updates. For older ZIPs without that directory, see the
[manual installation steps](plugin.md).

- **Equibop:** select `dist/managed` as the custom Equicord location (the host
  appends `equibop`), fully restart and enable DASS.
- **Discord Desktop:** fully quit Discord before the one-time managed injection.
  Run the reviewed [Equilotl CLI](https://github.com/Equicord/Equilotl/releases)
  with `--install`, `EQUICORD_DEV_INSTALL=1`, and `EQUICORD_DIRECTORY` set to the
  absolute path to `dist/managed/desktop`. Preserve the `EQUICORD_USER_DATA_DIR`
  used by your existing installation if it was customized. Subsequent DASS
  updates keep the same injected path. Discord's own host updates can still
  require a repair install if the host removes the injection.

For a local source build, from the repository root:

```sh
bun scripts/build-plugin.mjs
node scripts/setup-client-updates.mjs build/Equicord/dist /absolute/path/to/dass-managed
```

On Windows, use a new absolute directory such as `C:\Users\you\DASS-managed`.
Select that directory in Equibop or use its `desktop` subdirectory for the
Discord Desktop injection above. Use separate managed directories for two
Discord installations that run at the same time. To enable signed Stable
updates in a source install, pass `DASS-release-key.pem` from a trusted
full-release ZIP as the third setup argument.

Both viewers and broadcasters need compatible DASS clients. Neither successful
packaging nor a version match establishes GUI/media compatibility. Ordinary
Discord updates remain independent and can break private hooks. Upstream client
revisions are incorporated deliberately; this workflow does not update their pins.

## Update notifications

Release versions are embedded at build time. Workflow builds set
`DASS_RELEASE_VERSION` for the plugin build and as a Docker build argument for the
backend. Ordinary unversioned local builds identify as `0.1.0-dev` and embed
their source commit. For a manually
versioned local build, from the repository root:

```sh
DASS_RELEASE_VERSION=0.1.0 bun scripts/build-plugin.mjs
docker build --build-arg DASS_RELEASE_VERSION=0.1.0 --target runtime -t dass-backend:0.1.0 .
```

- **Plugin:** **DASS Updates** in plugin settings offers **Check now** and a channel
  selector. With notifications enabled, DASS checks on startup and every six
  hours, retrying failed checks after 15 minutes. Each new build gets one notice
  per loaded client. Equicord's upstream updater remains disabled.
  - **Stable** offers signed releases to managed installs with a trusted key.
    Other installs can open the manual release page. Backend-only releases
    attach no signed client assets, so they never appear as a Stable client
    update; managed installs stay on the last full release until signed assets
    are built manually, while installer/Dev clients rebuild from source.
  - **Pre-release** is opt-in and considers both Stable and GitHub pre-releases
    tagged `v0.2.0` or `v0.2.0-rc.1`. It picks the newest
    eligible build and accepts a newer Stable release. Managed downloads
    require the same signing key and assets as Stable. The release workflow
    publishes no client assets; preview client assets can be built with
    `DASS_RELEASE_VERSION=0.2.0-rc.1 bun scripts/build-plugin.mjs` and signed
    with `scripts/package-client-update.mjs`.
  - **Dev** tracks the branch embedded at build time: the official `main`
    branch for normal builds, or the selected branch (for example `dev`
    from an installer `--branch dev` build known to origin). A build made
    from that branch in an official checkout defaults to Dev; an explicit
    channel choice wins.
    **Build update** asks for consent, then runs Git, Node and Bun in a temporary
    checkout of the advertised commit with its pinned submodules. Those tools
    must be on the client process's PATH. The source checkout is left untouched.
  - Updates stage without replacing the running build. **Restart to apply**
    uses the host restart action and warns if you are in a call. If startup
    never confirms the update, the next full launch restores the working
    version. **Restore previous build** is available after a successful update.
- **Backend:** the authenticated admin panel checks when opened and shows the
  same kind of link for newer backend releases, including full releases. This is
  an admin-panel notice, not a plugin popup for every connected viewer. Headless
  servers without an open panel do not check GitHub. The version endpoint is
  authenticated and reports the compiled version, never an environment override
  supplied to an already built container.

Checks read the newest 100 public GitHub Releases, ignore drafts and (unless
Pre-release is selected in the plugin) pre-releases, and
compare semantic version numbers, not timestamps or lexicographic strings. A
backend-only release does not hide an eligible full plugin release. If the last
100 releases contain no eligible component, no notice is shown. GitHub rate
limits, errors, malformed/oversized responses and offline operation are quiet
and cannot block capture or administration. Release checks time out after 10
seconds and bound release lists to 2 MiB. The backend notice has no background
polling timer.

The plugin makes its request in the existing Electron main process; the admin
browser contacts `api.github.com` directly. These unauthenticated public requests
send no DASS/Discord credentials, backend URL, room identifiers or media. GitHub
still observes the requester's IP. Admin browser requests omit credentials and
referrers; CSP permits only self and the exact GitHub API origin for connections.
Download links are reconstructed from validated tags, not remote-provided URLs.

## Updating the backend

Updates are manual. Back up the SQLite volume before changing versions, review
release notes, and retain all runtime hardening, TLS, port and resource settings.
The published image does not configure hosting or grant public-deployment safety.

For an existing installation, use a local Compose override that changes only the
backend image (example version; substitute an actually published version):

```yaml
# compose.image.yaml, alongside the repository's compose.yaml
services:
  backend:
    image: ghcr.io/alkalines/dass:0.1.0
```

From the repository root:

```sh
docker compose -f compose.yaml -f compose.image.yaml pull backend
docker compose -f compose.yaml -f compose.image.yaml up -d --no-build backend
```

Prefer the immutable `image@sha256:...` from `backend-image.json` for exact pins.
Restore the previous image pin to roll back code, but database/schema downgrade
safety is not guaranteed; use a compatible backup when required. Never remove the
database volume as part of an update. No action here deploys to a running server.

## Validation status

Local Bun validation passed 326 tests across plugin, admin and release suites.
The versioned plugin build passed lint, full Equicord typecheck and both desktop
and Equibop bundle builds with Bun 1.4.3. Workflow YAML and pinned-action checks passed.
The hosted workflow, GHCR permissions, first publication, real notifications,
download installation and Rust changes still require runtime/CI acceptance.
Docker validation was blocked locally by Docker socket access; no host Cargo was used.
