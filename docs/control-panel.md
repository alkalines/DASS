# Control panel

Discord Alternative ScreenShare (DASS) has an optional control panel. Since
the web-interface change, the pages are served by the `dass-web` binary
(`apps/web`, see [backend web interface](backend.md#web-interface-dass-web))
and every action goes through the Rust backend's `/admin/api/*` JSON API,
which `dass-web` proxies without owning authentication. The Rust backend no
longer serves panel HTML/JS/CSS. It has these pages and a small shared
operational log:

- **Users**: manage regular users and administrators in one table. Granting
  administrator access sets a new password; revoking it keeps the account as
  a regular user except for unfinished setup accounts. Rust protects the last
  administrator. For regular accounts, add, edit, reset passwords, remove
  users, and edit display
  names only. The list also shows whether an account is online, its current
  authenticated connections with their server-observed source addresses, the
  DASS rooms it is in and its publishing/watching activity. Validation is
  shown before saving, including the password's UTF-8 byte count; a new
  password must contain 12–512 bytes. Account management grants no stream or
  room permissions: stream admission is decided live by each publisher
  through approval prompts inside the client.
- **Rooms**: a read-only grouping view of joined DASS sessions; rooms carry no
  authority and cannot be blocked or granted. The page distinguishes
  publishers, viewers and connected members who are not watching, and lists
  the active streams of each room. It is DASS membership, not verified
  Discord call membership, and seeing a room grants no access to its streams.
- **Streams**: connected publishers with the room, the start time, the
  current viewers and their accounts, the viewer count, the bounded
  pending-request count, the connection state and the measured ingress/egress
  bitrate of the live media sessions. The panel never receives media.
  Browser watching/sharing is implemented in the same web app for browsers
  with the required WebRTC E2EE support (see the verified-vs-intended notes
  in [Backend](backend.md#web-interface-dass-web)); administrators still
  watch only through the normal publisher-approval flow. Admin
  authentication never grants media permissions.
- **Recent events**: a bounded operational log shown on every page with a
  timestamp, a severity and a fixed event code (session join and close, stream
  start and stop, view approval, denial and removal, failed authentication,
  administrative actions and operational errors such as a failed media session
  or a rate-limited client). The log never contains addresses, account names,
  credentials, keys, SDP, frames or raw signaling payloads.
- **Settings**: edit SQLite-backed resource limits and LAN admission controls;
  compare saved and active values. Edits require restart. Anonymous access is
  fixed at zero; short-lived login handshakes have their own bounded setting.
- **Initial password setup**: the initial `admin` / `admin` password must be
  changed before accessing other panel functionality. Old Administrators
  bookmarks lead to Users after setup.

Session-level actions live on the **Streams** page: stopping a stream ends
that publisher's route and its approved viewer routes, and disconnecting a
viewer session ends that viewer's connection. Both act through the owning
connection's bounded event queue, so they cannot grant access to anything.
The blunt "disconnect all DASS sessions" action is also on that page.

This is new implementation, **not runtime-accepted or production-ready**. Existing
transport limitations, the open pilot gates and readiness 503 remain unchanged.

## Enable Basic authentication

**SQLite upgrade:** use [SQLite provisioning/migration](sqlite.md) for new
installations. The environment/hash-file steps below are legacy import options
only. Administrators are now read from SQLite after the first import, and removing
their environment seed does not revoke them. Offline `set-admin` provisions or
resets an administrator directly without writing JSON/hash records by hand.
New account-mode databases without imported administrators seed `admin` / `admin`.
Keep setup private and change that password immediately: the server blocks all
other panel operations until a strong replacement is saved. The Administrators
page then manages credentials directly in SQLite without environment edits or
restart. Existing administrator passwords are preserved during migration.

The panel requires a DASS account with the administrator role and is unavailable
in legacy invite mode. The same username and password can be used with DASS
clients. Every configured administrator has full panel privileges.

The exact environment format is:

```text
DASS_ADMIN_USERS=USER1:PASSWORDHASH;USER2:PASSWORDHASH2
```

Hashes must be salted Argon2id PHC hashes with the same fixed, validated parameters
as DASS accounts: version 19, memory 19456 KiB, two iterations, one lane, a 16-byte
salt and a 32-byte output. Plaintext and unsupported hash parameters are rejected.
There are at most 32 unique administrators and 16 KiB of administrator configuration.
Usernames use 1–64 ASCII letters, digits, underscores or hyphens; no trailing `;`.

**This is a one-time seed for a brand-new database only.** Day-to-day
administrator management happens in `/admin` after first start (the bootstrap
`admin`/`admin` login, forced password change), or offline with `set-admin`.
If you seed, put the entry in the root `.env`: `compose.yaml` loads it using
`format: raw` (Compose >= 2.30) for the container, so hash `$` characters
survive byte-exact; because the same file also feeds Compose interpolation,
an uncommented seed makes Compose print harmless "variable is not set"
warnings for the hash segments. Do not paste hashes into commands or print
expanded Compose configuration. Docker administrators can inspect environment
secrets.

All following commands run from the **repository root**. Prepare private
`.secrets/accounts/admin-password.txt` using a trusted editor/password manager:
12–512 UTF-8 bytes, no control characters, with an optional final LF/CRLF. Keep
the directory private and the file mode 0600. Do not mount this password into the
running backend.

```sh
docker build --target tooling -t dass-rust-tools .
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD:/workspace" dass-rust-tools cargo run --locked -p dass-backend -- \
  create-admin .secrets/accounts/admin-auth.txt .secrets/accounts/admin-password.txt admin
```

The command writes `admin:<hash>` to a new mode-0600 file, never overwrites an
existing record, and does not print passwords/hashes. For multiple admins, repeat
with distinct usernames/output files, then join records with `;`.

To seed a brand-new database, append the joined records to the root `.env`
as `DASS_ADMIN_USERS=...` **before first start** (or skip the seed and use the
bootstrap login). Include all desired admin record files in the join. Bun is
tooling only; the backend remains Rust. Once a database exists, this variable
is ignored — manage administrators in `/admin` or with `set-admin`.

For a new setup, first follow [LAN account/TLS setup](lan-accounts.md). A new
account-mode database needs no seed at all: it bootstraps `admin`/`admin`
(forced password change), and accounts are then created in the panel.
Version-1 documents with room grants, expiration, revocation or login IP
allowlists fail closed; see the migration section in
[lan-accounts.md](lan-accounts.md). Basic Auth is **encoding, not encryption**;
the panel is served over the backend's mandatory TLS (loopback publication via
`DASS_BIND_IP=127.0.0.1` remains available for private local installs). The
existing backend TLS configuration is used; no proxy or forwarded IP trust is
introduced.

After formatting/checking/building as below, explicitly start/recreate the backend:

```sh
docker compose up -d --build backend
```

Start the container with `docker compose up -d backend`, then open
`https://YOUR_WEB_SERVER/admin/users` on the server origin (or
`http://127.0.0.1:8080/admin/users` only for isolated local development with
the default compose ports; the UI shares the one server port and is
relayed internally to `dass-web`). Enter your DASS username and password in the
web sign-in form. The sidebar shows the Administration group only after
Rust verifies the account's administrator role. The web app keeps the
password in memory only. If you opt to stay signed in, Rust uses a revocable
session cookie and short-lived access tokens instead of storing the password.
Rust checks the administrator role on every request. Do not use the hash as
the login password. With the initial
`admin`/`admin` account, open `/admin/administrators` to complete password setup first.

## Persistence and policy

- The named `backend-data` Docker volume holds `/var/lib/dass/dass.sqlite3`, writable
  only by backend UID/GID `10001:10001`. The root filesystem remains read-only,
  capability-free and resource-bounded. Protect volume backups: they contain
  password hashes. There is no plaintext password persistence.
- On first database initialization, existing `policy.json` wins over `DASS_USERS`;
  administrator hashes and resource/LAN settings are imported too. Thereafter
  SQLite is authoritative. Environment edits do not overwrite it.
- Do not delete the volume as a routine upgrade/reset. A missing file is initialized
  from the seed; corrupt/unreadable policy stops startup rather than falling back.
  Do not switch to invite mode expecting account/panel policy to apply there.
- Writes validate the complete bounded account policy and commit it in a SQLite
  transaction, then notify signaling. Write failure
  fails authorization closed. Filesystem work/hashing runs in bounded workers.
- **Every policy edit closes all DASS connections**, not just one selected
  room/user. This conservative experimental behavior prevents stale
  authorization and releases RTC-owned UDP admission. Capture/viewer cleanup
  on real clients still needs acceptance. Normal Discord voice is independent;
  DASS streams are not restarted automatically. The panel's own session and
  stream actions are narrower: they close exactly the selected session or
  stream and its viewer routes.
- Rooms are implicit client contexts for discovery grouping only. They carry no
  grants, block flags or persistent media state; a publisher's client decides
  stream admission per request. Account removal or password reset is the only
  administrative containment; every policy edit still disconnects all sessions.
- Account `allowed_ips` login restrictions were removed. The accepted TCP peer
  remains authoritative for login rate limiting and automatic RTC admission;
  `Forwarded`, `X-Forwarded-For`, and client claims are ignored. This does
  **not** change host firewall rules or relax RTC safe-destination/LAN candidate
  policies. RTC automatic admission still supports only private/loopback IPv4,
  not IPv6 media.
- No admin CORS permissions are granted. Writes require JSON and a non-simple
  custom header; cross-site browser requests are denied. Responses disable caching,
  framing and inline scripts. Password hashes never appear in panel API responses.
  Basic checks have a global 8/sec limit and a bounded worker pool (default two), not a production-grade
  brute-force defense. Browser Basic credential caching has no reliable server-side
  logout; use a private browser session and close it when finished.

## Validation

SQLite backend migration/settings tests have been added but have not yet run in
Docker. The dependency lockfile update and full validation commands are in
[SQLite validation](sqlite.md#validation-pending-docker-execution). Earlier
validation counts below predate SQLite and must not be treated as evidence for it.

The embedded panel's frontend tests were retired with the panel. Current
web UI coverage lives in `apps/web/tests` (`bun test` in `apps/web`): proxy
header/challenge pass-through against a mock upstream, runtime config,
discovery, CSP, admin API request shapes and backend-error surfacing,
signaling/approval state machines against a fake socket, E2EE identity
persistence, the standalone transform worker, publish/watch session logic
with fake peers, and capability gating. This does not check real browser
Basic Auth prompts or backend/media behavior; those need the Docker +
browser acceptance runs listed below and in
[Backend](backend.md#web-interface-dass-web).

Docker socket access was denied in the agent environment. Rust formatting, Clippy,
compilation and tests **have not run** for this change. No server was started and
no secrets or existing accounts were changed. Run these Docker-only commands:

```sh
docker build --target tooling -t dass-rust-tools .
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD:/workspace" dass-rust-tools cargo fmt --all
docker compose build backend
```

The build checks formatting, denies Clippy warnings, runs locked workspace tests
and builds the release image. New tests cover credential parsing, panel route
authentication, CSRF refusal, durable account CRUD, hash redaction, legacy
document fail-closed loading, policy-change notifications, the administrative
snapshot of sessions, rooms and streams, and the refusal of stream/session
actions for an unknown identifier. They remain **unexecuted** here.

GUI/runtime acceptance should additionally check browser Basic login, user password
reset/removal, restart persistence, containment during live media, actual TCP source
addresses, release of UDP admission, the panel's stop and disconnect actions
against live sessions, and unauthorized panel access. Build success alone is not
runtime/security evidence.
