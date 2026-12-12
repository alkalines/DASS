# DASS public Internet transport

Discord Alternative ScreenShare (DASS) has one production transport mode.
This document describes the Internet target, the admission model, the deployment
requirements, the resource budget and the limits of the current evidence.

The implementation is in `crates/backend/src/transport.rs` (mode and admission
policy), `crates/backend/src/rtc.rs` (the media owner), `crates/backend/src/config.rs`
(deployment rules and limits), `crates/backend/src/listener.rs` (socket and TLS
admission) and `crates/backend/src/metrics.rs` (bounded operational counters).

**Experimental: production use and unrestricted public deployment are not recommended.**
On 2026-10-22 the user reported E2EE and public hosting tested and working in their
setup. Exact revisions, client builds and network/test matrix were not supplied;
this is functional evidence, not independent security review or general network
compatibility. Roadmap section 7 still requires its documented evidence and
explicit operator approval.

## Transport mode

There is exactly one production mode. Admission is bound to the authenticated
signaling session and its observed peer address. There is no transport-mode
setting, no plaintext mode, and no LAN allowlist mechanism: network trust is
never derived from the kind of network a peer is on. A server on a LAN and a
server on the Internet run the same build and the same policy; `DASS_BIND_IP`
and `DASS_ADVERTISED_IP` in `.env` decide which addresses are reachable.

## The public admission model

A public deployment answers one question per media session: *may this session
use this address?* The answer comes from the transport policy, never from a
client-supplied value.

1. The signaling WebSocket is authenticated. The only address the backend
   knows is the TCP peer address observed on that accepted socket. Forwarding
   headers and any client-claimed address are ignored.
2. The media session is bound to that observed peer address. The peer's
   address must be safe to use at all (see the unsafe ranges below); private
   LAN, loopback (only when the client really is on this host) and global
   peers are all admitted, because the binding — not the network — is what
   establishes trust. The backend only ever dials the authenticated peer's
   own address.
3. A signalled candidate is usable only when its address is the observed peer
   address. The port may differ, because a NAT rewrites it. Candidates with
   any other address — a private host candidate, for example — are removed
   from the offer before the media stack ever sees them. The backend never
   dials a client-supplied destination.
4. An inbound datagram is processed only when its source address is the
   observed peer address. This is what makes the peer's effective (NAT
   mapped) address usable, and it is what keeps the backend from becoming a
   scanner, a reflector or an open relay.
5. The server advertises one media address of its own, configured by the
   operator. Clients reach the server; the server never connects to a
   participant.

Addresses that are never valid media endpoints (except loopback, which is usable only as the session's own observed peer): unspecified,
link-local (including `169.254.169.254`), multicast, broadcast, carrier-grade
NAT (`100.64.0.0/10`), documentation, benchmarking, IPv6
6to4, IPv4-mapped IPv6 and known cloud metadata addresses.

### NAT traversal

The server is an ICE-lite agent with a single host candidate (its configured
public address and the bound UDP port). The client performs connectivity
checks; the backend answers them and learns the client's effective address
from the observed traffic. There is **no TURN server, no relay and no
peer-to-peer path**: every media byte travels client → server → client, and
the backend never forwards a participant's address to another participant.

Consequences an operator must accept:

- The client must be able to reach the advertised media address. A
  restrictive UDP network blocks the media path; there is no TCP fallback in
  this build.
- The UDP path and the signaling path must present the same public address to
  the server. Deployments that split TCP and UDP egress (some carrier-grade
  NAT setups) do not work and are not detected as such; the media session
  fails closed instead of opening an unsafe path.
- A server behind a 1:1 NAT advertises its public address and binds its
  private one. The bind and advertised addresses must use the same address
  family.
- IPv4 and IPv6 are supported by the backend. A client that offers only
  IPv6 candidates is usable; the client keeps both families and the backend
  decides which one it may use.

### No third-party STUN

No external STUN or TURN service is used, so no third party learns a
participant's address. The backend does not run a STUN responder in this
build: the ICE-lite exchange is enough for the server-observed model.
This also holds for the browser client: it peers with an empty ICE
server list and may send a candidate-less offer, and no deployment
setting reintroduces a STUN URL for it.

## Deployment requirements

The Compose deployment in this repository is the public configuration: TLS is
mandatory, media is always enabled, and the operator sets only two values in
`.env`.

| Requirement | Value |
| --- | --- |
| Transport encryption | `cert.pem`/`key.pem` in `.secrets/runtime/`, pinned by Compose; TLS 1.3 only |
| Plaintext | none — there is no plaintext mode |
| Media address | `DASS_ADVERTISED_IP` must be a safe literal IP (public for Internet reachability, LAN IP for LAN-only), same family as the media bind |
| Media transport | always on; UDP 50000 plus exactly one above it (pinned in Compose) |
| Published ports | TCP 8080 (signaling/UI) and the UDP media pair, on `DASS_BIND_IP` |
| Accounts | managed in `/admin` (or seeded once with `DASS_USERS` on a brand-new database) |
| Administration | administrator accounts in SQLite plus a network-restricted panel path; the panel is not an Internet-facing surface |

Names are never accepted for the media address: the backend resolves nothing,
so a hostname would add a DNS-rebinding and rebinding-attack surface for no
benefit.

### Certificates and renewal

The backend reads its certificate and key once at startup. An expired
certificate fails every TLS handshake, so the deployment is down for clients
even though the process still runs. The backend therefore reports the leaf
certificate's expiry at startup:

- `certificate_expiring` — the certificate expires within 14 days.
- `certificate_expired` — the certificate has already expired; clients cannot
  connect.

The check is informational. The TLS stack remains the authority on the
certificate; the backend never accepts an untrusted certificate and never
serves a self-signed one.

Renewal replaces the certificate and key files and restarts the container:

```sh
docker compose up -d --force-recreate backend
```

There is no in-process certificate reload. Rotation therefore needs a
restart, and a restart drops every signaling session and every media session;
clients reconnect and re-authenticate, and publisher approvals do not survive
a restart.

### Firewall and exposure

- Publish TCP 8080 and exactly the UDP pair 50000/50001, independent of client count.
- Keep the administration panel on a restricted network path or behind a
  separate, private listener. The panel shares the process with the public
  signaling service; it requires an account with the administrator role,
  not by a second port.
- The container runs non-root, read-only, with no Linux capabilities, a
  256 MiB memory limit, one CPU and a 64-process limit. It never mounts the
  Docker socket and never runs a second service.

### Reverse proxies

This build does not trust forwarding headers, so a reverse proxy in front of
the signaling port hides the client address: the backend would then observe
the proxy's address, and media admission would bind to the proxy instead of
the client — candidates and datagrams from the real client would be refused.

A public deployment therefore needs either

- direct TCP exposure of the signaling port, or
- a transparent layer-4 pass-through that preserves the client source address.

A layer-7 proxy that terminates TLS and re-originates the connection is not
supported in this build. Reviewing that topology (including how authenticated
peer identity survives a load balancer) is an open item of roadmap 4.5.

## Resource budget

Every queue, socket, worker and media path is bounded. The bounds are
compiled-in constants (there is no settings surface for them), listed here so
an operator can size a host and see the cost of a hostile client.

| Limit | Value |
| --- | --- |
| Concurrent HTTP requests | 128 active handlers |
| Control message size | 16384 bytes (HTTP bodies and WebSocket messages) |
| Authenticated signaling sessions | 128 |
| Login handshakes | 16 (anonymous sessions are always zero) |
| Accepted TCP connections | 128 |
| Concurrent password verifications | 2 |
| Concurrent media sessions | 16 publisher uploads plus viewer subscriptions; independent of the fixed two-port UDP pair |
| Media packets | 2000 UDP datagrams per media session per second |
| Media ingress | 2,000,000 bytes per session per second |
| Media egress | 4,000,000 bytes per session per second |

Fairness comes from the per-session budgets: one account or one source cannot
take more than its share of the media path, and a slow viewer loses its route
instead of growing a queue. The total server egress is bounded by the number
of media sessions times the per-session egress budget. Application limits
cannot prevent upstream link saturation; hosting-provider DDoS protection and
the residual availability risk stay with the operator.

The experimental router supports multiple publishers and multiple viewers per
stream, each viewer with an independent 512-packet queue. Publisher and viewer
counts may be unequal. The total number of RTC owners is bounded by the
compiled-in media-session budget (16), not a fixed role topology. Four slots
are needed for two people sharing and watching each other. See [simultaneous-sharing.md](simultaneous-sharing.md)
for UDP mapping requirements and unverified runtime status.

## Operational metrics

`crates/backend/src/metrics.rs` keeps aggregate counters and a bounded ring of
the most recent events (128 in memory, 32 reported). The administrator panel
reads them; clients never do.

Counters cover connections, logins, sessions, streams, view requests and
decisions, rejections, rate limiting and media session outcomes. Events carry
a fixed code, a severity and a timestamp.

The module never records credentials, keys, SDP, captured frames, account
names, room names or addresses. A rejected login is counted as
`login_failed`; it does not record the submitted account name.

Readiness stays `503` and the capability document keeps reporting
`media_available: false` and `ready: false`. The public transport mode does
not change that: the media path has not passed the real-client gate.

## What is not proven

- User-reported E2EE/public-hosting success is recorded above. The detailed
  two-client evidence checklist in [transport-gate.md](transport-gate.md) is still
  open; separate-Internet-network topology and exact build provenance were not
  supplied with that report.
- The Rust changes in this increment have not been compiled, formatted,
  linted or tested in Docker. The Docker socket was not accessible in the
  authoring session, so the canonical checks are blocked, not passed.
- Unit tests cover the public mode's admission policy functions. The user report
  does not supply a hostile-network/admission regression matrix for real ICE.
- The certificate expiry reader is a minimal DER reader. It reports what it
  can parse and stays silent otherwise; it is not a certificate validator.
- There is no TURN, no relay, no TCP media fallback, no IPv6-only deployment
  test and no measured capacity figure.
- No independent security review has been performed. Roadmap section 7
  requires one before a pilot.

## Validation commands

Run from the repository root, in Docker:

```sh
docker compose build backend
```

That runs the locked formatting check, Clippy with warnings denied, the
workspace tests and the locked release build. The client checks are separate:

```sh
bun test ./tests/plugin
bun scripts/generate-protocol.mjs --check
```
