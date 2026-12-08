# Spec Delta

## Purpose

Defines the normal-browser DASS client served by the web interface: a user
with a DASS account can sign in over the existing authenticated signaling
protocol, discover rooms and live publishers, watch streams only with
publisher approval and E2EE identity pinning, and share their screen only
where the browser genuinely supports capture — failing closed everywhere
the guarantees of the plugin client cannot be met.

## ADDED Requirements

### Requirement: Browser sign-in uses separate DASS credentials over WSS

The browser client SHALL sign in with a DASS username/password using the
existing `AccountLogin` operation on the Rust backend's authenticated
`wss://…/v1/ws` signaling connection. It SHALL NOT accept Discord tokens or
identities, SHALL hold the password in memory only for the tab session
(never in `localStorage`, cookies, or any persisted storage), and SHALL
surface backend authentication failures without exposing credentials.

#### Scenario: DASS account signs in from a browser

- **WHEN** a user enters their DASS username and password in the browser client
- **THEN** the client authenticates over WSS and shows the signed-in room view, with the password retained only in memory

#### Scenario: Page reload requires sign-in again

- **WHEN** the browser client page is reloaded or closed without opting to stay signed in
- **THEN** no stored credential remains to sign in automatically and the user is shown the sign-in form again

#### Scenario: An opted-in browser restores a valid sign-in

- **WHEN** a browser returns with an unexpired, backend-issued remembered-session cookie
- **THEN** Rust checks the current account and issues a short-lived access token without recovering or storing the password

#### Scenario: Signing out revokes remembered sign-in

- **WHEN** a remembered user signs out
- **THEN** Rust revokes the remembered session and closes its signaling connections; the browser must sign in again

#### Scenario: Discord credential is not accepted

- **WHEN** a user attempts to sign in with anything other than a DASS account credential
- **THEN** sign-in fails through the normal DASS authentication path and the client never forwards Discord tokens to the backend

### Requirement: Rooms and live publishers are discovered from the protocol

After sign-in and joining a room, the browser client SHALL list live
publishers from the backend's directory response (publisher ID and display
name only) and SHALL offer watching only for publishers the directory
reports as live. It SHALL NOT invent streams, reuse another client's
session, or treat administrator status as a way to list or enter streams.

#### Scenario: Live publisher appears in the directory

- **WHEN** a signed-in browser user joins a room with a live publisher
- **THEN** that publisher is listed by display name and can be selected for a watch request

#### Scenario: Publisher counted by the administrator view is not bypassable

- **WHEN** an administrator-only view shows a live stream
- **THEN** the browser client still needs the normal directory entry and publisher approval to watch it

### Requirement: Watching requires publisher approval and a single-use approval

The browser client SHALL watch only through the existing approval flow: it
sends `RequestView` with its own viewer E2EE identity key, waits for the
publisher's decision, and subscribes only with the single-use
`approval_id` from an approved decision. Deny, block, pending-request
expiry, or a missing approval SHALL result in no media connection, and the
client SHALL pin the publisher identity (publisher key scoped to publisher
account) from the approval exactly as the plugin does.

#### Scenario: Publisher approves the browser viewer

- **WHEN** the publisher approves the browser client's view request
- **THEN** the client subscribes with the issued single-use approval, pins the approved publisher identity, and renders the stream

#### Scenario: Publisher denies or never answers

- **WHEN** the publisher denies, blocks, or does not answer within the request timeout
- **THEN** the client shows the denied/expired outcome and never attempts to subscribe or receive media for that stream

#### Scenario: Changed publisher key is detected

- **WHEN** an approval presents a publisher key different from the previously pinned key for that publisher account
- **THEN** the client treats it as a changed identity and does not silently accept the stream as first contact

### Requirement: E2EE is required and never downgraded in the browser

Browser watching and sharing SHALL require the same E2EE guarantees as the
plugin client (publisher/viewer identity keys, encrypted epoch-key relay,
fail-closed rejection of streams without an identity). If the browser
cannot establish the required E2EE path, the client SHALL refuse to
publish or watch and SHALL NOT fall back to transport-only plaintext
media, and SHALL NOT send media keys to the web server or backend.

#### Scenario: Stream without E2EE identity is refused

- **WHEN** a directory or approval flow offers a stream without the required publisher identity/E2EE path
- **THEN** the browser client refuses that stream with an explanation instead of connecting as a plaintext viewer

#### Scenario: Browser E2EE unavailable fails closed

- **WHEN** the browser lacks a capability the E2EE media path needs
- **THEN** publishing and watching are disabled with a clear message rather than downgraded

### Requirement: Sharing is explicit, consented, and safe to stop

Where the browser exposes `getDisplayMedia` in a secure context, the
browser client SHALL share only after an explicit user action and the
browser's own source picker, publish with its E2EE publisher identity, and
include system/tab audio only when the browser offers it and the user
selected it. It SHALL NEVER request the microphone implicitly, and SHALL
stop all tracks and leave the room on user stop, source end, sign-out, or
page unload.

#### Scenario: Desktop browser shares its screen

- **WHEN** a signed-in user clicks Share in a browser with screen capture and picks a source
- **THEN** the client publishes that source to the joined room after publisher approval handling for viewers, with capture state visible in the page

#### Scenario: User stops sharing or closes the tab

- **WHEN** the user stops the share, ends the picked source, signs out, or closes the page
- **THEN** every captured track is stopped, the publish session leaves the room, and no capture continues in the background

#### Scenario: Microphone is never captured implicitly

- **WHEN** a share starts in the browser client
- **THEN** only the picked display/tab audio (if any) is published and `getUserMedia` microphone capture is not requested

### Requirement: Unsupported browsers degrade to watch-only, honestly

When `getDisplayMedia`, a secure context, or required WebRTC capability is
unavailable (as on most phones), the client SHALL disable sharing with an
explicit unsupported message while keeping directory and watching
available where supported. It SHALL NOT fake capture, promise mobile
screen sharing, or claim a media path that was not verified in that
browser.

#### Scenario: Phone browser can watch but not share

- **WHEN** a user opens the browser client on a phone whose browser offers no screen capture
- **THEN** they can sign in, browse live publishers, and watch approved streams, while Share is disabled with a message that screen sharing is not supported in this browser

#### Scenario: Insecure context disables capture and media

- **WHEN** the client is opened over plain HTTP outside local development
- **THEN** sign-in over WSS, watching, and sharing are refused with a secure-context explanation instead of failing silently

### Requirement: Browser session cleanup matches backend revocation

On sign-out, backend revocation, expiry, or connection loss, the browser
client SHALL close its signaling and peer connections and clear in-memory
identity/session state. Credential reset or account removal on the backend
SHALL end browser sessions through the same mechanisms as plugin sessions,
with no client-side ability to extend a revoked session.

#### Scenario: Account is removed or reset while the browser is signed in

- **WHEN** an administrator removes the account or resets its password
- **THEN** the browser client's session ends, media stops, and re-entry requires the new DASS credential
