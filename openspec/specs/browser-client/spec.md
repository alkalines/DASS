# browser-client Specification

## Purpose

Defines the normal-browser DASS client served by the web interface: a user
with a DASS account can sign in over the existing authenticated signaling
protocol, discover rooms and live publishers, watch streams only with
publisher approval and E2EE identity pinning, and share their screen only
where the browser genuinely supports capture — failing closed everywhere
the guarantees of the plugin client cannot be met.

## Requirements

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

After sign-in and selecting a room, the browser client SHALL list live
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

### Requirement: Concurrent watches and publishing are independent

The browser client SHALL support watching multiple live publishers while
sharing in the same room. Each watch SHALL require its own approval and
identity check, retain independent playback controls and use the same
local device identity. Joining a room alone SHALL NOT start capture.

#### Scenario: A second publisher denies a watch

- **WHEN** a viewer already watching one publisher requests another and is denied
- **THEN** the denial appears on the second tile without interrupting the first watch or the local share

#### Scenario: Playback starts with sound

- **WHEN** a stream begins playing audibly
- **THEN** its control offers Mute immediately and the first press silences only that tile

#### Scenario: Autoplay is restricted

- **WHEN** the browser refuses audible playback
- **THEN** the player retries muted, offers Unmute and provides Play if muted playback also fails

#### Scenario: The user closes a watch or leaves

- **WHEN** the user closes a single tile
- **THEN** only that watch or pending request stops
- **AND** leaving the room stops all remaining watches, requests and local capture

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

The client SHALL publish with its E2EE identity only after an explicit
`getDisplayMedia` picker action in a secure context. It SHALL include
only picker-selected display audio and never request the microphone.
Stopping capture or ending the source SHALL release all capture tracks
and the publisher session without ending other watches. Sign-out and
page unload SHALL end all media sessions.

#### Scenario: The picker returns video without audio

- **WHEN** the source offers no display audio or the user declines it
- **THEN** the client publishes video only, labels it accordingly and does not require a second audio selection

#### Scenario: The picker returns display audio

- **WHEN** the user selects display audio and the picker returns an audio track
- **THEN** the client includes that track automatically, indicates audio is on and keeps the local preview muted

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

### Requirement: Browser media requires no STUN or TURN server

The browser client SHALL publish and watch with an empty ICE server list
and SHALL NOT depend on, or be configured with, any STUN or TURN server.
The web server SHALL NOT expose a STUN URL to the browser in its runtime
configuration, and no deployment setting SHALL reintroduce one.

#### Scenario: Peer connection is created without ICE servers

- **WHEN** the browser client prepares a publish or watch peer connection
- **THEN** the connection is created with no STUN or TURN servers configured and no third party is contacted to discover a reflexive address

#### Scenario: No STUN configuration reaches the browser

- **WHEN** the web server serves its public runtime configuration
- **THEN** the payload contains no STUN URL field, and media setup proceeds without one

### Requirement: mDNS-hidden or absent candidates do not block browser media

The browser client SHALL strip unusable gathered candidates (including
mDNS `.local` host candidates) from its offer instead of failing
preparation when no usable literal candidate remains. In LAN
auto-admission and public modes the backend SHALL accept such an offer
and learn the client's media endpoint from its connectivity checks.

#### Scenario: Chrome mDNS-only browser publishes on a LAN deployment

- **WHEN** a desktop Chrome browser gathers only mDNS-hidden host candidates and the user starts a share on a LAN auto-admission deployment
- **THEN** preparation sends a candidate-less offer, the backend accepts it, and media flows without any STUN server and without literal IPs being exposed to JavaScript

#### Scenario: Browser watches a plugin publisher without STUN

- **WHEN** a browser viewer with only mDNS-hidden candidates is approved by a plugin publisher
- **THEN** the viewer subscribes with a candidate-less offer and receives media over the learned endpoint

#### Scenario: Public deployment accepts a candidate-less offer

- **WHEN** a browser client on a public deployment offers no usable candidate
- **THEN** the backend accepts the offer as it already does for peer-reflexive learning, with no STUN discovery involved

### Requirement: Peer-reflexive admission stays bound to the observed peer

A learned media endpoint SHALL be admitted only from a connectivity
check that carries the session's ICE credentials and originates from the
IP observed on that session's authenticated signaling connection:
private or loopback with a non-privileged port in LAN mode, globally
routable in public mode. Admission SHALL stay bounded per session, and
no candidate name SHALL ever be resolved.

#### Scenario: Valid check from the observed peer establishes the endpoint

- **WHEN** a binding request with valid session ICE credentials arrives from the observed signaling peer address on the session's media port
- **THEN** that endpoint, and its tuple ownership, become usable for that session's media only

#### Scenario: Check from a different address is dropped

- **WHEN** a binding request arrives from any address other than the observed signaling peer, or with invalid ICE credentials, or beyond the per-session endpoint bound
- **THEN** it is dropped fail-closed and no media path is opened for it

### Requirement: Static allowlist mode keeps the exact-endpoint rule

Deployments with automatic LAN admission disabled SHALL keep admitting
only exactly configured or trusted endpoints and SHALL still require a
usable signalled candidate. An mDNS-only browser SHALL fail closed
there with a clear explanation rather than being admitted implicitly.

#### Scenario: mDNS-only browser is refused in static mode

- **WHEN** automatic LAN admission is disabled and a browser offers only mDNS-hidden candidates
- **THEN** media setup is refused and the user is told a usable literal candidate is required in this mode

#### Scenario: Exact endpoint still works in static mode

- **WHEN** a client in static mode signals its configured exact UDP endpoint
- **THEN** that endpoint is admitted exactly as before this change

### Requirement: Removing STUN weakens no fail-closed guarantee

Candidate-less handling SHALL NOT relax existing bounds or fallbacks:
offer size and candidate-count limits, codec and capture-track checks,
publisher approval, E2EE identity pinning, and the no-Discord-fallback
rule all continue to apply, and unreachable UDP still fails with the
existing diagnostics instead of trying any external server.

#### Scenario: Oversized gathered candidate set is still refused

- **WHEN** gathering yields more usable candidates than the existing per-offer limit
- **THEN** preparation fails with the existing candidate-count error and no offer is sent

#### Scenario: Blocked UDP fails without a STUN fallback attempt

- **WHEN** no connectivity check can succeed because UDP is blocked
- **THEN** publish or watch fails with the existing connection diagnostic, contacts no external STUN/TURN service, and never falls back to Discord media
