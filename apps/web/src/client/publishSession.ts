// Browser sharing: explicit getDisplayMedia capture published with the
// browser publisher identity. Mirrors the plugin publishing rules:
// - capture only after an explicit user action; never getUserMedia;
// - viewers are approved one by one (approve/deny/block) with identity
//   pinning; a changed viewer key blocks approval until accepted;
// - every membership change rotates the media epoch first: the new
//   epoch key is wrapped for each remaining member and relayed, and
//   the send epoch switches only after all relays succeed, otherwise
//   publishing stops fail-closed;
// - stop/source-end/sign-out/unload stops every track (idempotent).

import type { DassBrowserSession } from "./browserSession";
import { backendOriginFromSignalingUrl } from "./browserSession";
import { deviceIdentity, type BrowserIdentityStore } from "./browserIdentity";
import {
  evaluateIdentity,
  generateEpochKey,
  identityFingerprint,
  safetyNumber,
  wrapEpochKey,
  type IdentityTrust,
} from "./spike/e2ee";
import { SpikePeer, type CaptureLease } from "./spike/peer";
import type { ViewRequest } from "./spike/signaling";

export interface PendingViewer {
  requestId: string;
  viewerId: string;
  displayName: string;
  trust: IdentityTrust;
  safetyNumber?: string;
}

type Decision = "approve" | "deny" | "block";

interface Member {
  account: string;
  key: string;
}

export class BrowserPublishSession {
  private peer: SpikePeer | undefined;
  private lease: CaptureLease | undefined;
  private signaling: Awaited<ReturnType<DassBrowserSession["connectFresh"]>> | undefined;
  private sessionId: string | undefined;
  private identity: Awaited<ReturnType<typeof deviceIdentity>> | undefined;
  private epoch = 0;
  private readonly members = new Map<string, Member>();
  private readonly pending = new Map<string, PendingViewer & { viewerKey: string }>();
  private stopped = true;
  onPendingChange: ((pending: PendingViewer[]) => void) | undefined;
  onViewerCountChange: ((count: number) => void) | undefined;
  onFailure: ((message: string) => void) | undefined;

  constructor(
    private readonly session: DassBrowserSession,
    private readonly signalingUrl: string,
    private readonly identityStore: BrowserIdentityStore,
    private readonly dependencies: {
      preparePeer?: (options: { experimental: true; signal: AbortSignal; capture?: CaptureLease; e2ee?: boolean }) => Promise<SpikePeer>;
    } = {},
  ) {}

  get publishing(): boolean {
    return !this.stopped && this.peer !== undefined && !this.peer.closed.aborted;
  }

  /** The directory publisher ID of this share, once activated (its session ID). */
  get publisherId(): string | undefined {
    return this.sessionId;
  }

  private emitPending(): void {
    this.onPendingChange?.(
      [...this.pending.values()].map(({ viewerKey: _viewerKey, ...viewer }) => viewer),
    );
  }

  private async rotateEpoch(): Promise<void> {
    if (!this.peer || !this.signaling || !this.sessionId || !this.identity) throw new Error("Publishing is not active.");
    const identity = this.identity;
    const sessionId = this.sessionId;
    const epoch = this.epoch + 1;
    const epochKey = generateEpochKey();
    const members = [...this.members.values()];
    const wraps = await Promise.all(
      members.map(async (member) => ({
        account: member.account,
        blob: await wrapEpochKey(identity, member.key, `stream/${sessionId}`, epoch, epochKey),
      })),
    );
    for (const wrap of wraps) {
      try {
        await this.signaling.keyRelay(sessionId, wrap.account, wrap.blob);
      } catch (error) {
        const code = (error as { code?: unknown } | null)?.code;
        // A member whose viewer session already ended may be skipped;
        // anything else stops publishing fail-closed.
        if (code === "rejected:invalid_state" && !this.signaling.closed.aborted) continue;
        throw error;
      }
      if (this.stopped) throw new Error("Publishing was stopped while rotating the media epoch.");
    }
    this.epoch = epoch;
    this.peer.setSendEpoch(epoch, epochKey);
    this.peer.retireEpochsBelow(epoch);
  }

  /** Accept a changed viewer identity explicitly, pinning it as TOFU. */
  async acceptViewerIdentity(requestId: string): Promise<void> {
    const pending = this.pending.get(requestId);
    if (!pending) return;
    await this.identityStore.writePeer(pending.viewerId, {
      key: pending.viewerKey,
      fingerprint: await identityFingerprint(pending.viewerKey),
      verified: false,
    });
    pending.trust = { kind: "tofu" };
    this.emitPending();
  }

  async decideView(requestId: string, decision: Decision): Promise<void> {
    const pending = this.pending.get(requestId);
    if (!pending || !this.signaling || !this.sessionId) return;
    if (decision === "approve") {
      if (pending.trust.kind === "changed") {
        throw new Error("This viewer's identity changed. Confirm the new key before approving.");
      }
      const existing = this.members.get(pending.viewerId);
      if (existing && existing.key !== pending.viewerKey) {
        throw new Error("This account already approved with a different device key.");
      }
      this.members.set(pending.viewerId, { account: pending.viewerId, key: pending.viewerKey });
    } else {
      // Remove membership before the network call so a queued epoch
      // rotation can never relay to the departing viewer.
      this.members.delete(pending.viewerId);
    }
    this.pending.delete(requestId);
    this.emitPending();
    try {
      await this.signaling.decideView(this.sessionId, requestId, decision);
    } catch (error) {
      this.fail("DASS signaling failed; sharing was stopped. No media was sent unencrypted.");
      throw error;
    }
    if (decision === "approve") {
      const pin = await this.identityStore.readPeer(pending.viewerId).catch(() => undefined);
      if (!pin) {
        await this.identityStore
          .writePeer(pending.viewerId, {
            key: pending.viewerKey,
            fingerprint: await identityFingerprint(pending.viewerKey),
            verified: false,
          })
          .catch(() => undefined);
      }
    }
    try {
      await this.rotateEpoch();
    } catch {
      this.fail("The media epoch could not be delivered safely; sharing was stopped.");
    }
  }

  async removeViewer(viewerId: string): Promise<void> {
    if (!this.signaling || !this.sessionId) return;
    this.members.delete(viewerId);
    try {
      await this.signaling.removeViewer(this.sessionId, viewerId);
      await this.rotateEpoch();
    } catch {
      this.fail("Removing a viewer failed; sharing was stopped.");
    }
  }

  private fail(message: string): void {
    this.onFailure?.(message);
    void this.stop();
  }

  async start(params: { roomId: string; capture: CaptureLease; signal: AbortSignal }): Promise<void> {
    await this.stop();
    this.stopped = false;
    this.lease = params.capture;
    try {
      const identity = await deviceIdentity(this.identityStore);
      params.signal.throwIfAborted();
      this.identity = identity;
      const prepare = this.dependencies.preparePeer ?? ((options) => SpikePeer.prepare(options));
      const peer = await prepare({
        experimental: true,
        signal: params.signal,
        capture: params.capture,
        e2ee: true,
      });
      this.peer = peer;
      peer.closed.addEventListener(
        "abort",
        () => {
          if (!this.stopped && this.peer === peer) this.fail("Sharing ended.");
        },
        { once: true },
      );
      const signaling = await this.session.connectFresh(params.signal);
      this.signaling = signaling;
      const sessionId = await peer.activate({
        backendUrl: backendOriginFromSignalingUrl(this.signalingUrl),
        roomId: params.roomId,
        signaling,
        e2ee: { identityPublicKey: identity.publicKey },
        onViewerPresence: (presence) => this.onViewerCountChange?.(presence.viewer_count),
      });
      this.sessionId = sessionId;
      // Initial epoch with no members: frames stay dropped until the
      // first viewer is approved and an epoch relay succeeds.
      this.epoch = 1;
      peer.setSendEpoch(1, generateEpochKey());
      signaling.onViewRequests(sessionId, (request: ViewRequest) => {
        if (this.pending.has(request.request_id) || this.pending.size >= 16) return;
        const entry: PendingViewer & { viewerKey: string } = {
          requestId: request.request_id,
          viewerId: request.viewer_id,
          viewerKey: request.viewer_key,
          displayName: request.viewer_display_name,
          trust: { kind: "first-contact" },
        };
        this.pending.set(request.request_id, entry);
        signaling.onViewRequestClosed(sessionId, request.request_id, () => {
          if (this.pending.delete(request.request_id)) this.emitPending();
        });
        this.emitPending();
        void this.identityStore
          .readPeer(request.viewer_id)
          .then(async (pin) => {
            if (this.pending.get(request.request_id) !== entry) return;
            entry.trust = evaluateIdentity(pin, request.viewer_key);
            entry.safetyNumber = await safetyNumber(identity.publicKey, request.viewer_key).catch(() => undefined);
            if (this.pending.get(request.request_id) === entry) this.emitPending();
          })
          .catch(() => undefined);
      });
      // Per-request expiry is registered when each request arrives (below).
    } catch (error) {
      await this.stop();
      throw error;
    }
  }

  /** Idempotent teardown: abort peer, close signaling, stop tracks. */
  async stop(): Promise<void> {
    if (this.stopped && !this.peer && !this.lease) return;
    this.stopped = true;
    const peer = this.peer;
    const lease = this.lease;
    const signaling = this.signaling;
    this.peer = undefined;
    this.lease = undefined;
    this.signaling = undefined;
    this.sessionId = undefined;
    this.members.clear();
    this.pending.clear();
    this.epoch = 0;
    peer?.close();
    signaling?.close();
    try {
      await lease?.release();
    } catch {
      // Peer close already stops tracks; lease release is best-effort here.
    }
    this.emitPending();
  }
}

export function createDisplayCapture(stream: MediaStream): CaptureLease {
  let released = false;
  return {
    stream,
    audioSelected: stream.getAudioTracks().length > 0,
    release() {
      if (released) return;
      released = true;
      for (const track of stream.getTracks()) track.stop();
    },
  };
}
