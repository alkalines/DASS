// Browser watching: publisher-approved, E2EE-pinned subscribe flow.
// Mirrors plugins/dass watching rules through SpikePeer:
// - the viewer's ECDH identity key goes in RequestView;
// - the publisher key+account from the approval are pinned (TOFU on
//   first contact, before subscribing) or admission is refused when
//   the presented key differs from the pin (changed identity);
// - no subscribe/media attempt happens on deny/block/expiry;
// - epoch blobs are unwrapped only against the pinned publisher key.

import type { DassBrowserSession } from "./browserSession";
import { backendOriginFromSignalingUrl } from "./browserSession";
import { deviceIdentity, type BrowserIdentityStore } from "./browserIdentity";
import { evaluateIdentity, identityFingerprint, safetyNumber, unwrapEpochKey } from "./spike/e2ee";
import { SpikePeer, type CaptureLease } from "./spike/peer";
import type { ViewDecision } from "./spike/signaling";

export interface ChangedPublisherIdentity {
  publisherAccount: string;
  presentedKey: string;
}

export interface WatchSessionDependencies {
  /** Injected for tests: prepares a peer (publisher-prepare is unused here). */
  preparePeer?: (options: { experimental: true; signal: AbortSignal; e2ee?: boolean; stunUrl?: string }) => Promise<SpikePeer>;
}

export interface PublisherTrustResult {
  allowed: boolean;
  /** The key now pinned for this publisher (old pin when refused as changed). */
  pinnedKey: string;
  changed?: ChangedPublisherIdentity;
}

/**
 * Admission decision for an approved publisher identity: pin first
 * contact as TOFU before subscribing, refuse changed keys without
 * touching the existing pin. Exported for tests; the watch flow uses
 * it as its trust gate.
 */
export async function evaluateAndPinPublisher(
  identityStore: BrowserIdentityStore,
  publisherKey: string,
  decision: ViewDecision,
): Promise<PublisherTrustResult> {
  const scope = `publisher/${decision.publisher_account}`;
  const pin = await identityStore.readPeer(scope).catch(() => undefined);
  const trust = evaluateIdentity(pin, publisherKey);
  if (trust.kind === "changed") {
    return {
      allowed: false,
      pinnedKey: trust.pinned.key,
      changed: { publisherAccount: decision.publisher_account, presentedKey: publisherKey },
    };
  }
  if (!pin) {
    await identityStore.writePeer(scope, {
      key: publisherKey,
      fingerprint: await identityFingerprint(publisherKey),
      verified: false,
    });
  }
  return { allowed: true, pinnedKey: publisherKey };
}

function waitForVideoTrack(peer: SpikePeer, signal: AbortSignal): Promise<MediaStream> {
  return new Promise((resolve, reject) => {
    const check = () => {
      if (signal.aborted || peer.closed.aborted) {
        onClosed();
        return;
      }
      if (peer.receivedStream.getVideoTracks().some((track) => track.readyState === "live")) {
        cleanup();
        resolve(peer.receivedStream);
      }
    };
    const onClosed = () => {
      cleanup();
      reject(new Error("The stream ended before any video arrived."));
    };
    const cleanup = () => {
      peer.tracksChanged.removeEventListener("change", check);
      peer.closed.removeEventListener("abort", onClosed);
      signal.removeEventListener("abort", onClosed);
    };
    peer.tracksChanged.addEventListener("change", check);
    peer.closed.addEventListener("abort", onClosed);
    signal.addEventListener("abort", onClosed, { once: true });
    check();
  });
}

export class BrowserWatchSession {
  private peer: SpikePeer | undefined;
  private abortController: AbortController | undefined;
  /** Set when an approval presents a changed publisher key (refused). */
  changedIdentity: ChangedPublisherIdentity | undefined;
  /** Safety number for the pinned publisher identity, when available. */
  safetyNumberValue: string | undefined;
  onStreamEnded: (() => void) | undefined;

  constructor(
    private readonly session: DassBrowserSession,
    private readonly signalingUrl: string,
    private readonly identityStore: BrowserIdentityStore,
  ) {}

  get active(): boolean {
    return this.peer !== undefined && !this.peer.closed.aborted;
  }

  /**
   * Accept a changed publisher identity explicitly (user action after
   * out-of-band confirmation). Pins the presented key as TOFU; the next
   * watch attempt then proceeds. Returns false when nothing is pending.
   */
  async acceptChangedIdentity(): Promise<boolean> {
    const changed = this.changedIdentity;
    if (!changed) return false;
    await this.identityStore.writePeer(`publisher/${changed.publisherAccount}`, {
      key: changed.presentedKey,
      fingerprint: await identityFingerprint(changed.presentedKey),
      verified: false,
    });
    this.changedIdentity = undefined;
    return true;
  }

  stop(): void {
    const peer = this.peer;
    this.peer = undefined;
    this.abortController?.abort();
    this.abortController = undefined;
    peer?.close();
  }

  async watch(params: {
    roomId: string;
    publisherId: string;
    dependencies?: WatchSessionDependencies;
  }): Promise<MediaStream> {
    this.stop();
    this.changedIdentity = undefined;
    const controller = new AbortController();
    this.abortController = controller;
    const { signal } = controller;
    const identity = await deviceIdentity(this.identityStore);
    signal.throwIfAborted();
    const prepare = params.dependencies?.preparePeer ?? ((options) => SpikePeer.prepare(options));
    const peer = await prepare({ experimental: true, signal, e2ee: true, stunUrl: this.session.stunUrl });
    if (signal.aborted) {
      peer.close();
      signal.throwIfAborted();
    }
    this.peer = peer;
    peer.closed.addEventListener(
      "abort",
      () => {
        if (this.peer === peer) this.onStreamEnded?.();
      },
      { once: true },
    );

    let pinnedPublisherKey: string | undefined;
    let pinReadyResolve: ((key: string) => void) | undefined;
    const pinReady = new Promise<string>((resolve) => {
      pinReadyResolve = resolve;
    });

    try {
      // Registration of the relay listener happens inside SpikePeer.activate
      // before RequestView; the decision then gates subscribe through
      // trustPublisher. Deny/block/expiry never reach subscribe.
      await peer.activate({
        backendUrl: backendOriginFromSignalingUrl(this.signalingUrl),
        roomId: params.roomId,
        publisherId: params.publisherId,
        signaling: await this.session.connectFresh(signal),
        e2ee: {
          identityPublicKey: identity.publicKey,
          trustPublisher: async (publisherKey: string, decision: ViewDecision) => {
            const result = await evaluateAndPinPublisher(this.identityStore, publisherKey, decision);
            if (!result.allowed) {
              this.changedIdentity = result.changed;
              // Unblock epoch handling with the old pin; activation aborts.
              pinReadyResolve?.(result.pinnedKey);
              return false;
            }
            pinnedPublisherKey = result.pinnedKey;
            this.safetyNumberValue = await safetyNumber(identity.publicKey, publisherKey).catch(() => undefined);
            pinReadyResolve?.(publisherKey);
            return true;
          },
          onEpochBlob: (blob: string) => {
            void (async () => {
              const key = pinnedPublisherKey ?? (await pinReady);
              const unwrapped = await unwrapEpochKey(identity, key, `stream/${params.publisherId}`, blob);
              peer.setReceiveEpoch(unwrapped.epoch, unwrapped.keyBytes);
              if (unwrapped.epoch > 0) peer.retireEpochsBelow(unwrapped.epoch - 1);
            })().catch(() => {
              // Unwrap failures drop frames in the transform worker
              // (fail-closed); they never fall back to plaintext.
            });
          },
        },
      });
      return await waitForVideoTrack(peer, signal);
    } catch (error) {
      if (this.abortController === controller) this.stop();
      throw error;
    }
  }
}

// Re-exported so UI code does not need the spike layer directly.
export type { CaptureLease };
