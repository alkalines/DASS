# DASS plugin

## Every DASS connection fails with `socket`

On 2026-11-07, Discord's main-frame Content Security Policy listed only Discord
and partner hosts in `connect-src`, so Chromium refused the WebSocket to the
configured backend before any network request. Logs showed `signaling closed`
with `code: "socket"` milliseconds after every `signaling connecting`, for
account login, watching and publishing alike, while the backend accepted the
same `dass.v1` upgrade from outside Discord.

The plugin's main-process half (`plugins/dass/nativeCsp.ts`) now adds exactly
the configured HTTPS backend origin to Equicord's `CspPolicies` as
`https://host[:port]` and `wss://host[:port]` `connect-src` sources, only while
DASS is enabled. Equicord's **Allow domain** dialog is not sufficient: it stores
scheme-less hosts, and Chromium does not match those against `wss:` from an
`https:` page. Rebuild, then fully quit and restart Equibop or Discord once.
After changing the backend URL, reload Discord (Ctrl+R) to apply the new policy.

## Empty black Equibop window at startup

Discord build 667580 was observed leaving `app-mount` empty with
`TypeError: i.A is not a constructor`. Its webpack export helper accepts a third
argument for value exports, which the old Equicord loader ignored. Equicord
1.15.16.0 includes upstream support for both getter and value exports. The
current build uses that upstream fix without a local loader patch.

From the repository root, run `bun scripts/build-plugin.mjs`, then fully quit and
restart Equibop using `build/Equicord/dist` as its custom Equicord location.
This fix does not require clearing login data or settings. Loader regression
tests cover both export formats; they do not establish DASS media compatibility.

## Unexpected stream disconnects

Discord Alternative ScreenShare (DASS) now uses a shared 24-hour authenticated
session limit instead of the experimental ten-minute limit. RTC uses the same
ceiling; TCP allows an additional 60 seconds for authentication and graceful
closure. This is still a bounded session, not indefinite sharing. A publisher
with no viewers is not stopped for that reason alone. Setup deadlines, the
30-second backend accepted-packet inactivity timeout and capacity limits
remain enforced. Account-policy reloads are scoped to the affected account:
adding a user or editing another account no longer revokes any live session.
Only removing an account or changing its password closes that account's own
sessions; a failed policy commit still fails closed for everyone.

The client gives transient WebRTC `disconnected` states 15 seconds to recover
without discarding capture, the receiver or E2EE state. Recovery cancels that
timer. The backend now applies the same 15-second grace to ICE `Disconnected`
instead of ending the session on the first lost consent check.

A watched stream that drops for a transient reason (media/UDP loss, server-side
`transport_failed`, setup timeout, socket loss, overload or a lingering previous
session) is re-watched automatically: the tile keeps the stream, shows the cause
with its code, and retries after 1, 2, 4, 8 and 15 seconds. A watch that stayed up
for 30 seconds starts a fresh retry budget. A stream that ended or removed you
(`server:left`), denial, an approval timeout, revoked access, rejected
credentials, a changed publisher identity, Stop/Close or leaving the call never
retry. A retry still needs publisher admission: the publisher re-admits the same
account and **same device key** it already approved for this stream without a
new prompt; removal, denial or blocking clears that, and a different device key
is always prompted. Each admission still rotates the media epoch. The publisher
now relays a new epoch to every approved viewer before encrypting with it, and
viewers keep one previous epoch, so a viewer joining or reconnecting no longer
blanks the stream for others. The publisher's own share is not reconnected.

Backend media budgets (packets per second, ingress and egress bytes per second)
drop excess packets with at most one warning per second instead of closing the
session; ICE checks are never dropped by these budgets. A viewer whose forwarding
queue fills drops packets for itself only and requests a keyframe instead of
losing its route. Per-viewer forwarding and per-session UDP ingress queues hold
512 packets, so one screen-share keyframe burst no longer overflows them. The
periodic safety-net keyframe request moved from every second to every three
seconds; viewer loss still requests a keyframe at most every 500 ms, and a request
that arrives inside that interval is kept rather than discarded.

Re-selecting the current voice channel no longer stops sharing or watching; only
an actual channel change does. Error messages now explain each code in plain
language and keep the bracketed code for support.

The ended screen requires a successful directory query started after the viewing
connection closed, so a stale empty directory cannot mislabel a dropped viewer
connection as an ended publisher.

Rebuild both clients with `bun scripts/build-plugin.mjs` from the repository root
and restart them. The media-path fixes require a rebuilt backend:
`docker compose build backend` runs formatting, Clippy and locked Rust tests; only
after those pass, restart with `docker compose up -d backend`. That restart ends
existing shares. Client unit tests and the Equicord build passed; on 2026-10-25
the user reported that the Docker backend build (formatting, Clippy, locked
tests) succeeded and the backend is running. Automatic reconnection, burst
handling, publish-while-watching and multi-stream watching still require
real-client runtime acceptance.

## Black-video diagnostics

The VP8 framing fix requires **both publisher and viewer** to rebuild/restart.
Older video envelopes are rejected, with no plaintext or legacy fallback. The
backend remains a packet forwarder; the header format alone needs no backend
change, but the separate sequence-forwarding correction below does. DASS now
preserves the 3-byte VP8 delta-frame header or 10-byte keyframe header ahead of a
`DAS2` marker and the existing encrypted envelope. WebRTC's receive depacketizer
reads frame type and keyframe dimensions before the decrypt transform; the old
epoch-first layout let it mistake delta frames for keyframes. The clear header
is compared against the fully authenticated decrypted original before emitting a
frame. These header bytes expose codec metadata (including keyframe dimensions),
not decoded screen pixels. Audio framing is unchanged. Synthetic-header and
isolated-worker tests cover this behavior, not real VP8 playback or independent
cryptographic review. Windows-to-Linux runtime acceptance remains pending.

The subsequent backend correction preserves source RTP sequence ordering/gaps
using a fixed per-viewer, per-media offset, rather than numbering arrival order.
The pinned str0m RTP mode does not reorder packets before emitting them. The old
mapping could make reordered fragments look sequential, or hide ingress packet
loss from the viewer, leading to damaged encrypted frames despite viewer-side
`packetsLost: 0`. The new mapping starts within the first SRTP rollover and drops
packets older than its bounded translation origin. No media is decrypted by the
backend. This is a concrete forwarding defect, not proof that it accounts for
every reported authentication failure. Regression tests for reordering, gaps,
rollover and independent media origins were added but have not run because Docker
socket access is denied. Before runtime acceptance, run from the repository root:

```sh
docker compose build backend
docker compose up -d backend
```

The build must pass formatting, Clippy and locked tests before restarting. This
restart ends active media sessions; start sharing/watching again afterwards.

After rebuilding with `bun scripts/build-plugin.mjs` from the repository root and
fully restarting the client, open DevTools Console, enable Info-level messages,
and filter for `DASS`. Both clients should use the updated custom build. Active
DASS peers log `media stats` every five seconds, labeled `publisher` or `viewer`.
These contain allowlisted counters and the active RTP codec, not raw SDP,
addresses, track identifiers, keys or media. Sampling stops with the peer.
The same sampling requests `E2EE frame stats` for video/audio separately. These
report input/output frame counts, missing-key drops, malformed-frame drops,
authentication failures, authenticated-header mismatches (`headerMismatches`),
replay drops and pipeline failure. Earlier diagnostics counted header mismatches
as authentication failures; these are now separate. `E2EE key installation`
reports only installed/stale/rejected status, never keys or epoch identifiers.
Increasing viewer E2EE output with zero decoded frames moves the investigation
past authenticated decryption toward encoded-frame validity, codec metadata and
decoding. Increasing authentication failures or missing-key drops points back to
the encrypted framing/key path. RTP packets with zero transform input instead
point toward depacketization or transform attachment; missing E2EE logs alone
cannot establish whether the worker is running. No encryption fallback is added.
Video preferences currently restrict DASS to VP8; audio uses Opus. These are not
Discord's native stream codec settings.

For black video, compare two successive samples on both clients:

- Publisher `framesEncoded`/`bytesSent` not increasing: investigate capture,
  encoder and encryption/key setup. Counters alone do not prove frames left the transform.
- Viewer `bytesReceived`/`packetsReceived` not increasing: investigate the
  publisher, backend forwarding and UDP path, even if ICE is connected.
- Viewer receives packets but `framesDecoded` stays zero: investigate incomplete
  frames/keyframes, E2EE/key delivery and decoder failures. This is not proof of
  an unsupported codec. `pliCount`, `nackCount`, `packetsLost` and `framesReceived`
  provide additional clues when the browser exposes them.
- Viewer `framesDecoded` increases with valid dimensions but playback is black:
  inspect the publisher's local preview and the receiving video element/rendering.
  Decoding does not prove the captured content is non-black.

`unknown` codec or absent counters mean the browser has not exposed that data;
they are not zero values. Report two samples from each side, whether stopping
local publishing changes remote playback, and the exact OS/client/build versions.
Do not share raw WebRTC dumps without reviewing them for private data. These
diagnostics have unit coverage; Windows-to-Linux simultaneous playback still
requires real-client investigation. The simultaneous publisher/viewer unit test
checks separate peer/stream ownership and teardown with browser doubles; it does
not exercise real encoding, E2EE, backend forwarding or rendering.

## Integration status

For native screenshare UI continuation and the pipeline investigation, see
[native-screenshare-handoff.md](native-screenshare-handoff.md).
The follow-up [native presentation audit](native-presentation-audit.md) maps the
current adapter to the traced native state/media owners and prioritizes remaining
integration gaps. Passing unit tests does not establish native UI acceptance.

Discord Alternative ScreenShare (DASS) now has a build-time Equicord userplugin
in `plugins/dass`. It now includes an experimental authenticated directory and
DASS-owned viewer; see [watching.md](watching.md) for the current behavior,
supervised LAN procedure and unverified exit condition. The earlier manual
transport has user-reported LAN video evidence, not a completed transport gate.
The capability checker described below is still a separate scaffold-only check.

Automatic authenticated call discovery is retained, but the separate DASS Streams
button and call watch panel were removed after user feedback.
Discovery polls the current call every five seconds using its existing signaling
connection. Dropped or expired directory connections now reconnect with backoff
from one to thirty seconds, only while an account and call remain configured.
Transient startup failures retain credentials and can recover through discovery;
an explicit authentication rejection still clears in-memory access. Revoking a
live session stops that session without erasing the reusable account password,
and directory revocation requires a manual retry rather than an automatic loop.
Use `/dass_refresh` to refresh the current call's directory, or reconnect a failed
directory, without stopping publishing or watching. Repeated commands are limited
to one attempt every two seconds. Backend restart still ends active media; start
sharing or watching again after reconnection. These recovery changes have unit
coverage but still need real-client backend-restart and command acceptance tests.
The user reports local preview and LIVE presentation in the intended grid space.
DASS-owned preview/watch tiles use the existing call grid, without a separate
panel. The latest revision projects DASS-owned selection into the connected call
view and reuses the focused layout and filmstrip, with guarded DASS tile rendering.
The sidebar reuses Discord's existing activity-panel frame, action button, Stop
icon and localized tooltip above Voice Connected. Its DASS branch now renders the
approved DASS-owned source/title/quality body inside that frame, using actual
capture settings and an isolated Stop callback. Ordinary Discord shares keep
their original body. No native Discord stream is registered. The separate
comparison-panel card is not mounted in the production sidebar.
These changes and remote playback/audio are not yet runtime-verified. Remote
voice-row badges remain unavailable. Streaming state begins after OS source selection
and quality/audio consent complete, rather than during authentication or the
open picker. Remote Watch Stream requests audible playback, with a Play fallback
only when autoplay is blocked; local preview stays muted. These latest changes
still need runtime acceptance. The full-call center Stop control is user-reported working; the new sidebar pressed/icon/Stop
state patch is built but not runtime-verified. See [discord-hooks.md](discord-hooks.md) for
the required native UI, runtime acceptance checklist and read-only DevTools probe
needed to trace those remaining private hooks. No backend changes are required
by this client integration; latest publisher/viewer runtime acceptance is still
outstanding.

Tiles reuse Discord's actual frame rather than the generic Card. Their LIVE badge,
publisher name and Options overlay now use the approved DASS-owned components.
The quality segment uses measured width and a sliding reveal instead of the
earlier grid-track animation. Quality labels come from track settings; unavailable
resolution/FPS is omitted instead of invented. At the user's request, quality
above 720p or 30FPS uses the Nitro-style icon and purple sidebar text; 720p 30FPS
and below stays standard. This is quality styling, not an entitlement check or a
Discord subscription requirement. The tile quality segment uses the same rule.
Their DASS video and watch content remain independent of Discord's media engine.
All tile videos are muted, including filmstrip previews; the connected call owns
separate audible playback of the receiver stream. Share mute/volume is independent
of Discord voice and uses the researched nonlinear curve over 0..100%, without
amplification. The volume control now uses a host Clickable speaker icon and an
owned, accessible vertical range input above it, replacing the labeled horizontal
slider. The 72px track, 6px rail, 10px thumb and dark rounded panel follow the
native control inspected on Discord build 637268. Hover/focus reveals it; a
150ms hover-exit delay and a pointer bridge keep it reachable. Clicking the
speaker toggles mute without losing the remembered level. Arrow keys change
volume by 5%, Home/End reach the bounds, and Escape dismisses an open panel
without triggering call fullscreen exit. Pointer cancellation and unmount clear
owned interaction state/timers. It does not reuse the native audio-store wrapper
or media bar with the documented popout listener risk, and installs no window
listeners. This is a visual/interaction recreation, not the native component.
Mock DevTools checks covered layout, mute restoration, keyboard changes and
Escape without changing real stream audio. Real pointer dragging, playback and
popout behavior still need runtime acceptance. DASS now reuses Discord's native
stream sound player for local publishing start/end and successful local watch/stop
transitions. A previously playing viewer that disconnects uses the ended cue,
not both ended and viewer-left. Picker cancellation and failed setup are silent;
plugin disable stops owned cues without playing teardown sounds. Discord's sound
toggles, sound pack, streamer-mode muting and native 40% cue volume are preserved.
These hooks and the four MP3 assets were inspected through DevTools in the
connected stable Discord window (release `a935e483c18dcf082c62ce19bc9e3560fce10581`);
the numeric Discord build was not exposed by the inspected globals. Actual DASS
transition playback still needs runtime acceptance.
The publisher now opts into authenticated, publisher-scoped backend viewer
presence before sending its offer. Accepted viewer subscriptions play the native
joined cue for the broadcaster; viewer session cleanup plays the left cue.
Presence means an accepted subscription, not proven RTC connectivity or playback.
Events are checked against the publisher's session and count transitions, and
cannot consume a pending signaling response. Stale events after teardown are
ignored. No viewer identity is disclosed. Directory arrivals/removals do not generate cues.
This plugin requires the matching updated backend for publisher presence; there
is no feature negotiation or silent fallback on an older backend. Rebuild the
backend with `docker compose build backend` from the repository root, then restart
it with `docker compose up -d backend`. New Rust presence tests, formatting,
Clippy and compilation remain unverified in this session because Docker socket
access was denied; real publisher/viewer sound acceptance is also outstanding.
Unexpected viewer disconnection is not proof that the publisher ended its stream.
Browser video controls are removed. Call-level fullscreen/popout controls retain
their native routes, but popout media/audio handoff still needs runtime testing;
individual tile popouts and zoom are unavailable. Discord's picture-in-picture
popup (the floating preview while browsing outside the call view) now also
opens for DASS: the native opener counted only native streams/cameras, so a
DASS-only call closed the popup again; it now counts a DASS own-stream preview
or a focused remote stream that is actually being received. Inside the popup,
DASS renders bare full-bleed video (not the call-grid tile chrome, and never
the LIVE/resolution indicators the popup does not show) with its audio, while
the native popup chrome supplies the channel-name header, the streamer name
at bottom-left, a working Stop Streaming button for your own stream and Stop
Watching for a remote one in the same spot, and — for your own stream — a
Stream Settings cog button opening the DASS actions menu. The popup keeps
the last remote stream you focused, even after you return to the grid or
start sharing. If that stream is unavailable or you never focused one, it
uses the most recently started watch receiving media. Your own preview
appears only when no remote watch qualifies. The native PiP switch menu
still lists native participants only.
The patch anchors were verified against the live client factories on
2026-12-12; real PiP playback and return-to-call behavior still need runtime
acceptance with the rebuilt plugin. Tile overlays use DASS-owned
hover/focus styling rather than the complete native idle/overlay implementation.
The name/screen-icon pill is now independently anchored 12px from the frame's
lower-left corner. Native controls-bottom offsets raise only the actions, not
the name. A DOM-only mock check retained the 12px name inset while actions were
raised 96px.

When the selected DASS participant is the actually received remote share in the
current call, the native center disconnect/stop control uses its **Stop
Watching** branch. Its action stops only DASS reception and clears DASS focus;
it never disconnects ordinary voice, stops another native stream or falls back
to native stopping. Local previews, merely listed shares, errors and other calls
do not own this action. The hook subscribes to DASS watch/presentation state and
includes it in native callback dependencies; the native animation, icon and
tooltip remain native. A stale DASS callback is a no-op after context/selection
changes. Native stream/activity/call branches remain unchanged otherwise.

The missing publishing sidebar follow-up changes the Activity Panel entry
anchor to its unique **ActivityPanelGameCard** configuration location. Live
inspection on build 637268 found the old mounted component had no DASS hook;
the new anchor and all ten card replacements matched once and compiled in a
read-only source check. The six focused-watch replacements also matched once
and compiled. These checks do not prove that the rebuilt hooks mount at runtime:
fully restart with DASS enabled and verify the sidebar card and focused stop
action. No live module factories or active media were modified for the checks.
Stop Streaming and Stop Watching use the owning DASS controllers; Stop Watching
is disabled unless receiving a tile or dismissing its closed-view metadata. The
publishing call button now exposes Discord's native dropdown arrow, and the
Voice Connected share button opens the same DASS menu with **Change Stream** and
**Stop Streaming**, without Report Problem. Change Stream releases the old capture,
waits for host audio cleanup, and opens the existing Equibop source/quality/audio
picker through a fresh authenticated DASS session. Cancelling leaves sharing
stopped; ordinary voice is intended to remain unaffected. Capture cleanup now
lives in the plugin; only the Equicord bundle needs rebuilding. The menu/arrow hooks matched once
against build 638651 through read-only DevTools inspection; end-to-end acceptance
of these changes remains pending. DASS grid and filmstrip tiles now precede native
participant tiles (left first), preserving native participant keys.
Change Stream in the tile overlay and individual popout remain disabled.
Publisher More Options shares its Show My Screen Share
and Pause Preview When Discord Isn’t Focused preferences across grid/focused
tiles. These are session-only presentation preferences. They detach local preview
playback without disabling/stopping capture tracks or interrupting publishing.
Receiver video/audio and ordinary Discord voice are unaffected by those preferences.

The sidebar patch follow-up fixes a grouped-patch rollback: the action-props
wrapper previously opened and closed its call in separate replacements. Equicord
compiles after each replacement, so the incomplete call rejected the whole group
even though the final combined source compiled. The wrapper now uses a single
replacement. Tests compile every intermediate step; a read-only build 637268
check matched all nine replacements once and compiled each step. Lint, typecheck
and desktop/Equibop builds passed. The rebuilt sidebar still needs runtime
acceptance after a full restart; the live client was not patched or reloaded.

The viewer now retains one closed share's room/ID/display-name metadata after an
unexpected closure of actual received media. Peer, signaling, room binding,
candidates and playback are released immediately; no final frame is retained.
Only a successful authenticated directory refresh for the same room that no
longer lists the publisher produces **This stream has ended.** Otherwise the
closed view stays a connection error with a close action, not a false normal end.
The ended card keeps its grid key and focused selection until **Close Stream**;
stop, logout, disable, revocation or context loss clear retained metadata.
Closing changes only DASS viewing, not Discord voice. There is no automatic
resubscription or Discord fallback.

The ended layout uses the host Button/Heading and dynamically resolved native
illustration style, not copied bundled functions, hashed class names or a
hardcoded asset URL. The couch artwork remains a host resource and is not
redistributed in the plugin. If its style module is unavailable, the decorative
illustration is omitted while the heading and close action remain usable.
Small tiles hide the art; medium and large views use 134px/185px art areas.
The safe DevTools preview was checked against the visible native screen without
screenshots. Real publisher-end/directory timing still needs runtime acceptance.

Failed selected-share setup now retains a separate bounded metadata entry for
an error tile, never qualifying for the normal ended card. The native-like error
screen uses a black background, centered 16px semibold heading, muted 14px error
label, help action and host **Close Stream** button. Established media closure
reads **Stream disconnected :(**; failed setup reads **Stream failed to start
:(**. Labels are DASS setup/connection categories, not invented Discord numeric
codes. The help action expands the existing sanitized DASS status and local
troubleshooting advice, without sending diagnostics to Discord or another
service. No automatic retry, capture or fallback is triggered. Close, context
loss, logout, disable and revoked access clear retained entries. DevTools mock
checks verified typography, help expansion and close behavior; real failure
timing still needs runtime acceptance.

The reviewed Discord builds are **634304**, **637268**, **638651**, **661871**, **670026** and **679109**. This list is
informational, not a patch gate: DASS attempts its hooks on every build. On an
unapproved or unidentifiable build, plugin startup shows a **DASS compatibility
warning** once per client session: “The current plugin version is not yet approved
for this Discord build. This could cause the UI to break.” Enabling the plugin
later in the session also performs this check. Source-match and grouped-patch
rollback checks remain in place, but cannot guarantee compatibility or interception
on future builds. If the chooser is missing, do not continue sharing expecting DASS.
On November 23, 2026, focusing a DASS stream tile on stable build 679109 showed
"DASS stream tile failed" with `Unknown stream type dass-remote`: Discord's new
stream drawing toolbar in `CallTileOverlay` decodes the participant id as a
Discord stream key. DASS now skips that toolbar for DASS tile ids. The user
confirmed the focused tile works after rebuilding and restarting.
On November 11, 2026, opening a DASS stream tile on stable build 670026 (hash
`b3c0fdde529de65f069998d669fe1987e4cdbeef`) crashed the call view: Discord now
exports values directly (`n.d(module,{},{Ay:CallTile})`), so the trailing-alias
CallTile wrapper no longer applied and Discord's native tile read
`participant.user.id` from a DASS participant. Anonymous value exports and
renamed or removed props also broke the stream menu, Go Live opener,
focused-call auxiliary participants, VoiceUserIcons and ActivityPanelGameCard
matches. After loading every lazy chunk through DevTools and updating the
matches, all 65 replacements across 16 patches matched once in 19,274 module
factories, with every patched factory compiling. Runtime acceptance after
rebuilding and restarting is still pending.
On November 3, 2026, the Voice Connected Share button stopped opening the chooser
on stable build 661871 (hash `0758a12ada8f466683700289bd55037f8a3010a5`). A
read-only check against that build's downloaded web assets showed four patch
groups (Voice Connected panel, VoiceUserIcons, ActivityPanelGameCard and
CenterControlTray) each losing one replacement to renamed exports or new
properties, so Discord's patcher dropped those groups. After updating the
matches, all 66 replacements across 16 patch groups matched once, with every
intermediate source compiling. Runtime acceptance after rebuilding and
restarting is still pending.
On October 15, 2026, the running stable client
reported build 638651 (hash `5622b31c0cab24812146307b2dd36712a87d7174`). DASS was
enabled, but the previous exact-build gates skipped its share-button hooks,
leaving the native Discord-only action. A read-only DevTools check found all 55
replacements across 13 patch groups matching once, with every intermediate source
compiling. Build 638651 is now included in the reviewed-build list. No live module
factories were modified, and no capture or share was started. The chooser and
media behavior still require runtime acceptance after rebuilding and restarting.
On October 14, 2026, all 46 replacements across 11 patch
groups matched once in a read-only check of build 637268 (hash
`a935e483c18dcf082c62ce19bc9e3560fce10581`). No live module factories were replaced
by that check. Build success and source matching do not establish real media,
preview-blur, popout or sidebar acceptance; testing the built plugin requires a
full client restart and DASS enabled. See [stream-ui-preview.md](stream-ui-preview.md)
for the separate safe visual comparison tool.

The fullscreen follow-up protects the saved native call layout from voice-only
participant updates while the current call has DASS tiles. Native voice mode is
not changed, no Discord stream is registered and other calls retain their normal
layout cleanup. DASS owns a bounded set of native fullscreen-exit callbacks and
releases them on exit/unmount or when its view is lost. Logout/disable/context
exit close owned fullscreen before teardown; exits during Flux dispatch use the
host's deferred-dispatch helper. The CallTile hook also handles the conditional
neighboring frame export found on build 637268, so focused DASS tiles do not fall
through to native media assumptions. These source-level fixes still need a live
fullscreen/escape/stop regression test after restarting the rebuilt client. The
follow-up read-only check found all 50 replacements in 12 patch groups matching
once on build 637268; this did not modify any live module factories.

## Sharing diagnostics

Rebuild from the repository root with `bun scripts/build-plugin.mjs`, then fully
quit and restart the client using the custom build. In Equibop, the selected
custom Equicord location should be `build/Equicord/dist`, not its `equibop` child.

Open the client's Developer Tools Console, enable Info and Error levels, turn on
Preserve log, and filter for `DASS`. Diagnostics are enabled by default and use
Equicord's `Logger` in the staged plugin. They record share-action interception,
account state, publisher/viewer phases, picker availability, fixed failure codes,
signaling operation types, and peer connection/ICE state. They do not record
credentials, usernames, room/channel IDs, backend URLs, candidate addresses, SDP,
track labels or captured media. Browser exception messages and stacks are omitted.

If `share action intercepted` is absent after clicking a supported Share button,
check Equicord's patch warnings and plugin loading; the hooks are build-specific.
`bridge_missing_or_incompatible` means the installed Equibop version does not
expose the picker APIs required by the plugin adapter. Rebuild the plugin and
restart; a custom Equibop host is no longer required. `rejected:unauthorized`
indicates backend authorization failure. Authentication happens before capture,
so a backend login/connection failure also prevents the picker from opening.
An applied answer followed by a connection timeout points to the UDP path or
peer lifecycle, not necessarily an authentication problem.

Backend JSON diagnostics go to container stdout. From the repository root:

```sh
docker compose up -d --build backend
docker compose logs --follow --tail=200 backend
```

Use the equivalent logs command for your LAN deployment's Compose file/service.
The local scaffold Compose configuration is not a TLS media deployment. Backend
logs record upgrade rejection categories, authentication, operation completion
and rejection codes, RTC connection, publisher directory registration, and
closure reasons. A process-local `connection` number groups socket events; it is
not a user identifier and is not shared with the client. Directory polls and media
packets are not logged. Third-party RTC logs remain filtered out, even if
`RUST_LOG` is set. These diagnostics do not establish runtime compatibility or
production readiness.

The current [session and Share-button workflow](session-workflow.md) and
[LAN account setup](lan-accounts.md) replace the manual publishing/refusal path
below. Accounts can be remembered with OS-backed encryption and authenticate
on plugin load; LAN client endpoints are admitted per session automatically.
Supported Share buttons now ask explicitly for Discord or DASS. The retained
`defaultDass` setting only emphasizes the preferred choice. Cancel/dismissal
starts neither transport, and active Stop actions bypass the chooser. The older
sections document development history, not the current normal workflow.

The capability checker sends no credentials, rejects redirects, requires HTTPS except for explicitly
enabled loopback HTTP, and bounds discovery to 5 seconds and 16 KiB. Only the
version-1 scaffold contract is accepted. Discovery is not authentication or an
authorization to capture. E2EE is mandatory in the media path (publisher and
viewer ECDH identities plus AES-256-GCM frame encryption); it is not yet
independently reviewed or validated on real clients, so treat it as
unproven code rather than a security claim. The frame layout is
project-specific: it follows the SFrame shape but is not RFC 9605 SFrame and
has no interoperability.

**Identity verification:** the publisher's approval prompt shows the
viewer's safety number, and the viewer panel shows the publisher's safety
number, so both sides can compare it over an independently authenticated
channel. A confirmed comparison marks that pinned identity as verified and
switches the stream state to "E2EE — identity independently verified";
without it the state stays "E2EE — identity unverified (TOFU)". The
`requireVerifiedViewers` setting makes the publisher refuse approvals for
viewers whose identity was not verified. A first contact is never verified by
the comparison alone, and a changed key always pauses admission until the
publisher explicitly re-confirms it. A changed publisher key pauses the
subscription until the viewer accepts the new identity.

**Approval prompt:** each pending view request opens an Approve/Deny/Block
dialog on the publisher's client, closed automatically once the request is
decided or expires. The backend closes a viewer's setup 15 seconds after it
joins, so an unanswered prompt shows the viewer "The streamer did not approve
your request in time." The `autoApproveViewers` setting (on by default)
approves first-contact and pinned identities without a prompt. Changed
identities and viewers refused by `requireVerifiedViewers` still prompt. Both
publisher and viewer need this build; an older publisher client has no prompt.
Turn it off to require permission for each watch request. Existing saved settings
are retained. Fingerprint pinning and changed-key warnings remain active in either
mode; automatic approval never accepts a changed key. Rejoining with the same
device key is allowed and rotates the media epoch again. A different device key
cannot replace an admitted device until the publisher removes that account from
the stream. Pinning detects changes after first contact, not a malicious key on
first contact; compare safety numbers independently for that protection.

**Historical chooser-only behavior:** On Discord stable build **634304**, the center voice tray and left Voice Connected
panel share buttons now declare an explicit Discord/DASS chooser before their
native start callbacks. The center chooser/refusal is user-observed; the new left
panel patch is not yet runtime-verified. DASS only
shows “DASS transport unavailable.”; choosing Discord still shares through
Discord. Other share entry points remain native and unmodified. Complete
runtime coverage, voice independence and absence of native media/thumbnail leakage
are **not yet verified**. Stock Discord cannot receive future DASS media.

## Publish, watch and detection boundary

**Historical routing/chooser snapshot:** the description below predates the
authenticated watch transport. `WatchController` now supplies `subscribe` and
`listShares` through authenticated WSS and routes DASS-owned watch buttons to the
viewer. `setDassRoom` alone does not authorize a binding. Routing `preparePublish`
still refuses; the separate manual publisher panel remains the publishing path.
Current directory/viewer checks and limitations are recorded in [watching.md](watching.md).

The initial routing implementation is in `plugins/dass/routing.ts`, with the
action boundary isolated in `plugins/dass/discordAdapter.ts`. These are tested
contracts, **not a working server connection**. Narrow center-tray and
Voice Connected panel UI patches are declared separately; see
[discord-hooks.md](discord-hooks.md). The
plugin intentionally supplies no transport, so all DASS operations are refused
before capture. The capability checker does not enable media.

The intended interception sequence is:

1. A verified hook identifies an explicitly selected DASS publish/watch action.
   It calls `routePublish` or `routeWatch` **before** Discord creates a native
   stream, uploads previews or starts a native subscription. `handled: true` is
   synchronous: the caller must return immediately and never run the original
   action, including when `completion` reports failure. Explicit Discord actions
   return `handled: false`; no automatic fallback is allowed.
2. The context adapter binds an independently authenticated DASS room using
   `setDassRoom`, and clears it on voice-context exit. Discord channel/user IDs
   are not DASS authorization. Pending operations and owned media are cancelled
   on room changes, plugin disable, logout and configuration changes.
3. A future Rust-backed transport implements `preparePublish`, `subscribe` and
   `listShares`. Each must authenticate and authorize its scoped operation, use
   TLS/WSS outside explicit loopback development, and enforce required E2EE
   without downgrade. `preparePublish` must reject before capture if those
   prerequisites fail. These interface requirements are **not implemented or
   cryptographically tested** by the routing layer.
4. The [plugin-owned capture adapter](capture-bridge.md) invokes the installed native
   capture function, retaining the existing picker, source selection, quality
   and consent. It returns a `CaptureLease` containing explicit `audioSelected`
   and an idempotent `release()` for host audio/capture cleanup. It must clean up
    returned capture on rejection and handle cancellation while a picker is open.
   Unselected audio is stopped/removed before publishing as a final safeguard;
    the adapter also hides the venmic virtual input from the installed wrapper
    when no audio was selected. Stock-host limitations, including manual pending
    picker dismissal and internally retained partial tracks, are documented in
    the capture guide. GUI acceptance remains outstanding.
5. Watching returns a DASS-owned media stream for a future player adapter.
   Detection reads the authenticated DASS room directory, not Discord stream
   events or invented native stream records. Stock Discord shares remain a
   separate transport. No synthetic Discord `STREAM_CREATE` events are emitted.

One publisher, one subscriber and one directory request are owned per routing
instance. New operations replace the prior operation of the same kind. Setup
has a 15-second cancellation deadline; late resources are disposed even if a
provider ignores abort. Providers must settle on abort; a non-cooperative
provider can leave its awaiting promise pending. Directory results are bounded
to 64 entries and checked against the current DASS room. This is an in-process
contract, not a new wire protocol or a complete untrusted-response parser.

The plugin also offers a local-only capture check in settings through the same
stock Equibop adapter, without a backend transport. See [capture-bridge.md](capture-bridge.md).
The plugin exposes boundary methods and declares a build-scoped share-start
chooser patch. The chooser does not call native capture or instantiate a peer connection,
change voice, or install watch/detection hooks. A Discord build and private
factory excerpts are recorded; runtime hook behavior is not validated. The
plugin-owned Equibop capture lifecycle and stock-host adapter are unit-tested;
runtime acceptance remains outstanding. Pinned upstream capture code remains untouched. See
[capture bridge limitations](capture-bridge.md) and the
[Rust transport gate](transport-gate.md).

The routing tests use fake capture tracks and injected transports. They check
synchronous consumption, refusal before capture, explicit audio, cancellation,
late-result disposal, room isolation and publish/watch cleanup. They do not
prove native interception, live directory detection, server authorization,
E2EE, OS capture compatibility or absence of runtime Discord media leakage.

Validation for the current routing and chooser slice: `bun test ./tests/plugin`
passes with Bun 1.4.3 (286 tests, 2092 assertions), including the capture
consent, teardown and leakage guards in `tests/plugin/captureConsent.test.ts`.
`bun scripts/build-plugin.mjs`
passes DASS lint, full Equicord typecheck and desktop/Equibop bundle builds.
The existing adapter's Bun-version guard was already commented out; this work
does not change it. GUI hook matching and voice/media behavior remain unverified.
The historical build details below describe the earlier discovery-only snapshot.

The capture boundary, the teardown matrix and the metadata the client can
observe are documented in [capture-consent.md](capture-consent.md).

## Verified builds and remaining limitations

- Equicord: `e0e85c8d4f6dc73aac9368cf3f4b2200eac4d4b4` (1.15.11.0), built
  with DASS in `build/Equicord` using local Bun 1.4.2 and Node 24.18.0 on Linux.
- Equibop: submodule `27219be3566589280c0c933b04753805381d3bc8` (3.3.1).
- Discord build: user-reported stable `634304`, version hash
  `17e01cf978c3c10a5688429a38db59a4926e8982`. Candidate factory matches are
  recorded in [discord-hooks.md](discord-hooks.md); runtime compatibility and
  native interception remain unverified.
- All 286 plugin tests passed (2092 assertions). DASS lint, full Equicord typecheck,
  and desktop/Equibop-target bundle builds passed. Both renderers were checked
  for DASS inclusion. Equibop host builds and GUI/plugin loading were not verified
  by the agent; the user has launched the Equibop host.
- Docker daemon access was denied; Rust/backend validation remains blocked.
- Equicord declares Node >=22 and `pnpm@12.8.1`. Its build/test scripts reference
  pnpm, its workspace uses pnpm policy, and its committed lockfile is not a Bun
  lockfile. Bun's automatic migration failed on the relative `link:` dependency.
  The tested DASS build adapter changes only `@vencord/discord-types` from
  `link:packages/discord-types` to `file:packages/discord-types` in the dedicated
  checkout. `tooling/equicord/bun.lock` records an intentional resolution from
  upstream's manifest ranges, not an exact migration of pnpm's dependency graph.
  Subsequent installs use that lock with `--frozen-lockfile --ignore-scripts`.
  The original pnpm lockfile stays untouched. No pnpm command is run. Only the
  selected lint/typecheck/build scripts are validated, not all upstream scripts.
- Author attribution is intentionally pending with approval: `authors: []` avoids
  fabricating Discord IDs. Add a confirmed maintainer name/ID before distribution.

## Local plugin checks; Docker-only backend checks

Run plugin tests locally from the **DASS repository root**:

```sh
bun test ./tests/plugin
```

Only Rust/backend checks require Docker. After configuring Docker access, from
the **DASS repository root**:

```sh
export LOCAL_UID="$(id -u)"
export LOCAL_GID="$(id -g)"
docker build --target tooling -t dass-rust-tools .
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD:/workspace" dass-rust-tools cargo fmt --all -- --check
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD:/workspace" dass-rust-tools cargo test --workspace --locked
```

The Rust commands remain unverified in this session. The Bun tests use built-in
`bun:test`, with no DASS package manifest or dependency resolution needed. There is
no root DASS package manifest. The Equicord build snapshot has a committed Bun lock
in `tooling/equicord`; Equibop retains its upstream `bun.lock`. The Rust test checks the discovery fixture
against the actual serialized protocol so frontend validation cannot silently drift.
Scaffold tests do not typecheck the host-facing plugin or establish interoperability.

## One-command installation

On Linux and Windows, one command automates the manual procedure below. No
prior clone is needed:

```sh
curl -fsSL https://raw.githubusercontent.com/alkalines/DASS/main/scripts/install.sh | sh
```

```powershell
irm https://raw.githubusercontent.com/alkalines/DASS/main/scripts/install.ps1 | iex
```

Linux targets Equibop; Windows targets Discord Desktop. The cautious
alternative is to download `scripts/install.sh` or `scripts/install.ps1`,
inspect it, and run the local file (or run it from a local checkout). On
Linux, options for the piped form go after `--` (`| sh -s -- --dry-run`);
the Windows `irm | iex` form cannot take arguments, so download the script
to pass options. When run from a local file, the entrypoint re-executes
the updated copy once after updating the checkout, because the update may
have replaced the file being run.

What the installer does, in order:

1. **Prerequisites first.** Bun (>= 1.3.0; tested with 1.4.5), Git, and
   Node >= 22 are checked before cloning or updating. Linux lists all missing
   or outdated tools and links to [Linux build tools](#linux-build-tools).
   Windows offers to install only the listed packages with WinGet. Enter
   `Y` or `Yes` to proceed. Enter or `No` stops without installing anything.
   If WinGet is unavailable, use the printed download links. The installer
   checks versions again after installation. If a tool still isn't found,
   reopen PowerShell, check your PATH and rerun. Dry runs never install tools.
2. **Clone or self-update.** The entrypoint clones
   `https://github.com/alkalines/DASS.git` into the install directory when
   absent, or fetch/fast-forwards an existing clean checkout, for the
   selected branch (fast-forward only, no merge commits/reset/stash), refreshes the
   pinned submodules, and reports the cloned or previous -> new revision.
   The branch defaults to `main`; `--branch <name>` (or
   `DASS_INSTALL_BRANCH`) selects another branch such as `dev`, and the
   same clean-checkout rules apply to it. **To repair Equicord after a Discord
   update**, fully quit Discord and rerun the same command. It fetches even
   when the cached revision looks current, rebuilds, and runs the injector
   again. This works independently of in-client DASS Updates. An unrelated
   directory, wrong remote, dirty or diverged tree, or wrong branch
   stops the run untouched with the reason; a failed fetch (for example,
   offline) does the same and names `--no-update`, which builds the
   existing checkout as-is and reports its revision. Direct
   `bun scripts/install.mjs` runs never pull unless `--update` is passed.
3. **Build through the existing adapter.** The installer runs
   `bun scripts/build-plugin.mjs` (Equicord
   `96c4bc842e6a35942754d246ed9f691896ceb21e` 1.15.22.1, Equibop
   `033422bb7431ea75791f003016613e9fb32cb464` 3.3.6) and verifies
   `build/Equicord/dist/desktop/patcher.js` and
   `build/Equicord/dist/equibop/main.js` exist. A failed build stops before
   any client configuration.
4. **Configure the selected client.**
   - *Equibop (Linux default):* sets `equicordDir` in `state.json` to the
     absolute `<repo>/build/Equicord/dist` (never `dist/equibop`),
     preserving every other key, backing up to
     `state.json.dass-backup-<timestamp>` and writing atomically. The data
     directory is `$EQUICORD_USER_DATA_DIR` when set, otherwise the
     platform candidates are probed (`$XDG_CONFIG_HOME`/`~/.config`,
     `%APPDATA%`, lowercase and capitalised `equibop`, plus the Flatpak
     `~/.var/app/org.equicord.equibop/config` paths); the write proceeds
     only when exactly one candidate contains `state.json`. It refuses
     when `<dist>/equibop/main.js` is missing, when `state.json` is not a
     JSON object, or when Equibop appears to be running (fully quit it,
     including the tray, and re-run; the installer never kills it). With
     no unambiguous candidate it reports partial completion and prints the
     exact directory to select in Developer Options.
   - *Discord Desktop (Windows default):* refuses while Discord appears
     to be running (fully quit, including the tray process; never killed),
     then runs the existing `bun run inject` flow in
     `<repo>/build/Equicord` with inherited stdio so you select the
     Discord installation. Completion output reports only that the
     injector ran against `<repo>/build/Equicord/dist/desktop`; it does
     not claim verified GUI loading. Injection is never run for Equibop.
5. **Report.** The final report names the install directory, revision
   outcome (cloned / updated previous -> new / already current / as-is),
   bundle path, and applied configuration, plus the remaining manual
   steps: fully quit and restart the client, enable **DASS** in
   Equicord -> Plugins, and set the backend URL in the plugin settings.
   The installer never installs a Discord client, never enables
   the plugin toggle, never sets the backend URL, and handles no
   credentials.

Options (flag or environment variable): `--dir`/`DASS_INSTALL_DIR`
(default `~/Documents/alkalines-DASS`, Windows
`%USERPROFILE%\Documents\alkalines-DASS`, printed before any change),
`--target=auto|equibop|discord-desktop`/`DASS_INSTALL_TARGET`,
`--branch <name>`/`DASS_INSTALL_BRANCH` (default `main`),
`--dry-run` (prints the resolved plan — prerequisites, paths, target,
branch, clone/update/refuse outcome, would-be writes — and changes
nothing), `--no-update`, and `--update` for direct `install.mjs` runs.
A build of a branch known to origin embeds that branch as the in-client
updater's Dev tracking branch (`DASS_DEV_BRANCH`): normal `main` builds
embed `main`, an installer `--branch dev` build embeds `dev`, and the
Dev update channel then checks and builds that branch. Release-version
builds embed no tracking branch, as before. The manual
procedures below remain the fallback and are unchanged.

Verified on 2026-12-07 during implementation (Linux, Bun 1.4.5, Node 22):
the `tests/installer` suite (version floors, directory/target resolution,
every checkout classification branch including real temporary git
checkouts, candidate selection, `state.json` merge/backup/idempotence and
refusals, process-list parsing); `--dry-run` clone/fast-forward/current/
refuse/`--no-update` plans from both `install.mjs` and `install.sh` in
file and piped-stdin forms, with no disk changes; `install.sh` hand-off to
the updated checkout's `install.mjs` with a stub checkout (bootstrapped
exactly once, local-file re-exec exactly once); Bun-missing failures in
both entrypoints creating nothing; full builds in place and in a scratch
checkout under a temporary `--dir` producing both entry points, with a
forced build failure stopping before configuration; and, on this machine,
packaged Equibop 3.3.6 resolving to exactly one candidate,
`~/.config/equibop/state.json` (lowercase name), with the running-client
guard leaving `state.json` byte-identical while Equibop (AppImage) was
running. `scripts/install.ps1` parses under pwsh 7.4.6 and its dry-run
branches were exercised; the shipped script keeps its Windows host check.
For `--branch`: installer tests cover branch parsing/resolution and
`dev` classification and dry-run plans in `install.mjs`, `install.sh`,
and the PowerShell logic; scratch builds verified the updater embedding
rule end to end (`main` builds embed `main`, a `dev` checkout known to
origin embeds `dev`, a local-only branch embeds nothing).

Intended but not yet verified: the piped commands against the published
`main` branch (the scripts must land on `main` first; the piped-stdin form
was verified locally instead); `--branch dev` against a published `dev`
branch (origin has none yet, so the embedding was verified in a scratch
checkout with `origin/dev` simulated, and a live in-client Dev update
check against `refs/heads/dev` remains pending); a from-clean one-command clone into
`~/Documents/alkalines-DASS`; Equibop GUI loading and DASS enabling after
a full restart with an installer-written `equicordDir`; the Flatpak data
path probe; and all Windows execution — PowerShell dry-run, the
Discord-running guard and `bun run inject` end to end, including whether
`bun run inject` surfaces Equilotl failure reliably enough or the direct
reviewed Equilotl `--install` invocation documented in
[releasing.md](releasing.md) is needed instead. Until that Windows
acceptance runs, the installer keeps the documented `bun run inject` flow
and reports only that the injector ran. Build success alone does not
verify GUI loading, capture, audio, or media on any platform.

### Linux build tools

Install the tools listed by the installer using your distribution's packages
or the official instructions: [Git](https://git-scm.com/download/linux),
[Node.js 22 or newer](https://nodejs.org/en/download), and
[Bun 1.3.0 or newer](https://bun.sh/docs/installation). Open a new terminal
and rerun the [one-command installer](#one-command-installation).

## Build DASS for Equicord and Equibop

Launching `vendor/Equibop` alone uses its default Equicord bundle, which does
**not** contain DASS. You must build the plugin into a custom Equicord bundle and
select it in Equibop. From the **DASS repository root**, with Bun 1.4.5, Node >=22
and Git available locally:

```sh
git submodule update --init --recursive
bun scripts/build-plugin.mjs
```

The current build adapter targets Equicord
`96c4bc842e6a35942754d246ed9f691896ceb21e` (1.15.22.1, upstream `dev` release tag
`v1.15.22.1`), alongside the Equibop submodule
`033422bb7431ea75791f003016613e9fb32cb464` (3.3.6, upstream `main`; re-checked on
2026-12-12, upstream `main` had not advanced). The later Equicord dev tip
`a35dd13a88fd0f55d50290e1583b6dce71055d17` is excluded because upstream TypingTweaks
`b6d8b94ad` breaks upstream's own `testTsc` (TS1016). This update changed
Equicord's catalogs, so the Bun lock in `tooling/equicord` was intentionally
regenerated on 2026-12-12 (oxlint 1.97.0, @electron/asar 4.3.4, @ffmpeg/* 0.12.15/0.12.2,
@types/node 26.6.12, puppeteer-core 25.19.0, fflate 0.8.4, ts-pattern 5.9.2);
upstream also removed the web-only `zip-local` dependency (the web build now zips
with `fflate`) and stopped quoting some catalog versions, which the manifest
adapter now handles. With Bun 1.4.5 on 2026-12-12, lint, typecheck and both
bundles passed with the regenerated lock. GUI loading and capture remain unverified.
Upstream now lints with oxlint, which skips the
gitignored `src/userplugins` directory when walking paths, so the adapter passes
each staged TypeScript file explicitly.

Equibop 3.3.3 changes the picker, venmic and installed `getDisplayMedia` wrapper,
including a `STREAM_UPDATE_SETTINGS` dispatch after capture. DASS capture consent,
ordinary voice independence and absence of Discord media/thumbnail leakage need
fresh runtime acceptance. The archived `archive/legacy/equibop-capture/stage-equibop-capture.mjs` remains
pinned to 3.3.2 and intentionally rejects the new host; it is not part of the
current plugin build or installation path.

`vendor/Equicord` is the shared upstream source. The adapter clones a dedicated
`build/Equicord` checkout from that submodule on
first use, verifies the Equicord pin, adapts the local
types dependency, resolves upstream catalog versions into the Bun manifest,
registers the local types workspace and its catalog, stages `plugins/dass` under
`src/userplugins/dass`, installs the
locked dependencies, runs lint/typecheck, and builds both targets. It refuses
unfamiliar manifest, lockfile and staged-source edits rather than overwriting them.
When the build checkout has a different revision, it is preserved in
`build/Equicord-backup-*/Equicord` before cloning the current pin, including any
local changes and old bundles. Backups are not deleted automatically.
Edit `plugins/dass`, not the staged copy, and rerun this command to rebuild.
The upstream submodule stays unchanged. Both desktop and Equibop renderers are
checked for DASS inclusion.

## Install in standard Discord desktop with Equicord

For update notifications and in-client Stable or Dev installation, use the
[managed client setup](releasing.md#installing-a-downloaded-client-bundle).
The steps below are for installing directly from the build checkout.

Build using the commands above first. A normal installed Equicord bundle does
not include DASS, and copying loose plugin files into Discord will not install it.
Fully quit Discord, including its tray process. Then, only when you intend to
modify your Discord installation, from the **DASS repository root**:

```sh
cd build/Equicord
bun run inject
```

The pinned `inject` script invokes Node directly, not pnpm. It downloads and runs
upstream's Equilotl installer and points it at this checkout's `dist/desktop`.
Review that installer before running it; injection is an explicit installation
step, never part of the build adapter. Select the intended Discord installation
when prompted, restart Discord, then enable **DASS** in **Equicord → Plugins**.
Keep `build/Equicord` on disk. Rebuild from the DASS root after plugin changes and
fully restart Discord.

An existing injection that already points at this checkout's `dist/desktop`
only needs a rebuild and a full Discord restart; `bun run inject` is not rerun.
Desktop bundle checks do not prove plugin loading.

Standard Discord has no Equibop picker or venmic. There, choosing DASS opens
Discord's own Go Live picker in DASS mode: its tabs, source grid, quality
settings and stream-audio switch stay native, but the source grid lists
Chromium's desktop capture sources (`DiscordNative.desktopCapture`) instead of
the native media engine's, and choosing a source hands it to DASS instead of
starting a Discord stream. The camera tab and the OS picker path are hidden in
this mode. The main process grants exactly that source to the renderer's next
`getDisplayMedia` call (`nativeCapture.ts`); other display-media requests are
refused, as they are without a handler. DASS honours the picker's quality without
Discord's Nitro limits: Video and Auto presets use 1440p60, Documents uses the
source resolution at 15 FPS, and Custom uses the selected resolution and frame
rate. No microphone device is requested.

Stream audio follows the picker's switch and uses Windows process loopback, like
Discord's own soundshare. An application source captures only that
application's process tree. A screen captures everything except Discord: the
capture excludes the process tree of Chromium's audio service, so DASS runs that
service inside Discord's browser process (`--disable-features=AudioServiceOutOfProcess`)
when the plugin is enabled at startup. Enabling DASS while Discord runs needs one
restart before screen audio works; until then DASS refuses screen audio instead of
capturing the call. Trade-off: an audio-service crash, for example from an audio
driver, now closes Discord instead of only its audio. Sharing a Discord window
with stream audio is refused, because Discord's own process plays the call.

**Alterar a Transmissão** keeps the current share running while the picker is
open; cancelling changes nothing. A new source with the same stream-audio choice
replaces the published tracks on the live connection (`replaceTrack`), so
viewers stay connected. Turning stream audio on or off needs a new negotiation:
DASS then restarts the share with the chosen source, and viewers rejoin it.

DASS call tiles reuse Discord's own tile pieces: the hover overlay (title,
options and mute buttons), the LIVE badge with its quality pill, the **Watch
Stream** button, the video wrapper and its loading spinner, and Discord's menu
wording. DASS media, state and actions stay DASS-owned; no Discord stream
records, stores or telemetry are created.

On Windows Discord 1.0.9266 (Electron 44, build 655747), the local capture
test was observed through DevTools: the picker opened in DASS mode without the
camera tab, cancelling it left no capture, and a screen with the Video preset
captured native 1920×1080 frames at 60 FPS without dispatching any `STREAM_*`
action. With a 1 kHz tone playing in another application's window and a 440 Hz
tone playing inside Discord, both the application source and the screen source
carried the 1 kHz tone (about −35 dB) and not Discord's tone (about −171 dB,
silence). Mounted DASS tiles rendered Discord's overlay, LIVE badge, Watch Stream
button, spinner and menu labels. Publishing and source changes against a backend,
call-voice exclusion during a real call, viewer playback, the quality popout's
Custom values and macOS/Linux desktop builds are not verified.
See [discord-hooks.md](discord-hooks.md#discord-desktop-go-live-picker-in-dass-mode).

## Install in Equibop

1. In Equibop settings, open **Developer Options** and click **Change** next to
   the Equicord location.
2. Select the absolute `build/Equicord/dist` path printed by the build command.
   Do **not** select `dist/equibop` or the plugin source directory.
3. Fully quit Equibop (including its tray process), then restart it.
4. Open **Equicord → Plugins**, search for **DASS**, and enable it. Open the
   plugin's settings for backend discovery.

The build disables Equicord's updater for both targets so an upstream update cannot replace the
custom bundle and remove DASS. Updates require an intentional pin/lock review and
rebuild. Do not use Discord injection for Equibop.

## Build and run the Equibop host on Linux

This sequence builds **the host only**. The checks and Linux x64 packaging passed
for Equibop 3.3.6 with Bun 1.4.5; GUI launch is unverified. Build and select the
custom bundle above to include DASS. Bun/client tooling runs locally, not in
Docker. Prerequisites are Bun >=1.3.0, a desktop session, Electron's Linux runtime
dependencies, and any native build prerequisites (including `libglib2.0-dev` when
building libvesktop from source). Do not install host packages automatically.
From the **DASS repository root**:

```sh
git submodule update --init --recursive
cd vendor/Equibop
bun install --frozen-lockfile
bun run test
bun run package:dir
./dist/linux-unpacked/equibop
```

Alternatively, after installing dependencies, `bun run start` builds and launches
Equibop directly from this same working directory without packaging.
Do not disable Electron's sandbox to work around launch failures.
Equibop 3.3.3 removes the former arRPC postinstall and uses an in-tree RPC workspace.
Missing venmic/libvesktop warnings do not verify audio
or capture. No extra DASS client process is introduced.

The host appends `equibop` to the selected directory and expects `equibop/main.js`.
An existing installed Equibop can select the custom build without rebuilding the
host. Keep the custom bundle on disk; do not delete `build/Equicord/dist` afterward.

For backend development, follow [backend.md](backend.md). Set the plugin URL to
`http://127.0.0.1:8080` and explicitly enable local development to attempt discovery.
Renderer fetch remains subject to CSP, CORS, mixed-content and local-network policy;
the current HTTP scaffold does not provide a verified cross-origin integration.
A failed check must remain visible. Do not disable browser security or expose the
local scaffold publicly to make discovery work.

## Next integration gate

Private Discord hooks live in a guarded adapter, with interception **before**
the native share-start callbacks at the identified center-tray and Voice Connected
panel buttons. Both build-634304 patches are built; the center chooser/refusal is
user-observed, while the left-panel patch still needs runtime verification. Follow the
acceptance procedure in [discord-hooks.md](discord-hooks.md); source inspection
and unit tests alone cannot establish safety against a live Discord build.

Reuse Equibop's installed capture function and its existing picker/consent. The
pinned Linux wrapper attaches venmic audio when its virtual device exists, and
the picker currently ties audio unmute/cleanup to native `STREAM_UPDATE` and
`STREAM_CLOSE`. DASS cannot rely on those events without native stream creation.
The plugin adapter now owns explicit consent, independent teardown and exclusive
capture admission using standard Equibop's exported picker settings and existing
venmic IPC. Its local capture check still needs GUI acceptance before
production use. An Equicord webpack patch
cannot rewrite Equibop's bundled renderer. The upstream submodule is unchanged.

Release gates remain real Wayland/X11 picker cancellation, optional audio,
disable/logout/context-exit cleanup, independent Discord voice, no Discord
media/thumbnail leakage, authenticated publish/subscribe, mandatory-E2EE
behavior (no transport-only fallback), and the Phase 0 media interoperability
tests in the implementation plan.
