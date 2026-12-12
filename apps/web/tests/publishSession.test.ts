import { describe, expect, test } from "bun:test";
import { BrowserIdentityStore, MemoryBackend } from "../src/client/browserIdentity";
import { BrowserPublishSession, createDisplayCapture } from "../src/client/publishSession";
import { generateIdentity } from "../src/client/spike/e2ee";
import type { SpikePeer, CaptureLease } from "../src/client/spike/peer";
import type { ViewRequest } from "../src/client/spike/signaling";

interface FakeSignaling {
  closed: AbortSignal;
  close(): void;
  decisions: Array<{ requestId: string; decision: string }>;
  relays: Array<{ viewerId: string; blob: string }>;
  viewRequestListener: ((request: ViewRequest) => void) | undefined;
  closedListener: ((requestId: string) => void) | undefined;
  decideView(sessionId: string, requestId: string, decision: string): Promise<void>;
  keyRelay(sessionId: string, viewerId: string, blob: string): Promise<void>;
  removeViewer(sessionId: string, viewerId: string): Promise<void>;
  onViewRequests(sessionId: string, listener: (request: ViewRequest) => void): void;
  onViewRequestClosed(sessionId: string, requestId: string, listener: () => void): void;
}

function fakeSignaling(): FakeSignaling {
  const controller = new AbortController();
  const fake: FakeSignaling = {
    closed: controller.signal,
    close: () => controller.abort(),
    decisions: [],
    relays: [],
    viewRequestListener: undefined,
    closedListener: undefined,
    async decideView(_sessionId, requestId, decision) {
      fake.decisions.push({ requestId, decision });
    },
    async keyRelay(_sessionId, viewerId, blob) {
      fake.relays.push({ viewerId, blob });
    },
    async removeViewer() {},
    onViewRequests(_sessionId, listener) {
      fake.viewRequestListener = listener;
    },
    onViewRequestClosed(_sessionId, _requestId, listener) {
      fake.closedListener = listener;
    },
  };
  return fake;
}

interface FakePeer {
  closed: AbortSignal;
  closeCount: number;
  sentEpochs: number[];
  activate(): Promise<string>;
  close(): void;
  setSendEpoch(epoch: number): void;
  retireEpochsBelow(): void;
}

function fakePeer(): FakePeer {
  const peer: FakePeer = {
    closed: new AbortController().signal,
    closeCount: 0,
    sentEpochs: [],
    async activate() {
      return "publisher-session";
    },
    close() {
      peer.closeCount++;
    },
    setSendEpoch(epoch) {
      peer.sentEpochs.push(epoch);
    },
    retireEpochsBelow() {},
  };
  return peer;
}

function fakeLease(): { lease: CaptureLease; releases: () => number } {
  let releases = 0;
  return {
    lease: {
      stream: {
        getTracks: () => [],
        getVideoTracks: () => [],
        getAudioTracks: () => [],
      } as unknown as MediaStream,
      audioSelected: false,
      release() {
        releases++;
      },
    },
    releases: () => releases,
  };
}

async function startPublishing(store: BrowserIdentityStore) {
  const signaling = fakeSignaling();
  const peer = fakePeer();
  const { lease, releases } = fakeLease();
  const fakeSession = {
    connectFresh: async () => signaling,
  };
  const prepareOptions: unknown[] = [];
  const publish = new BrowserPublishSession(
    fakeSession as never,
    "wss://dass.example/v1/ws",
    store,
    {
      preparePeer: async (options) => {
        prepareOptions.push(options);
        return peer as unknown as SpikePeer;
      },
    },
  );
  const pendingSnapshots: string[][] = [];
  publish.onPendingChange = (pending) => pendingSnapshots.push(pending.map((viewer) => viewer.requestId));
  await publish.start({ roomId: "general", capture: lease, signal: new AbortController().signal });
  return { publish, signaling, peer, releases, pendingSnapshots, prepareOptions };
}

const viewRequest = (overrides: Partial<ViewRequest> = {}): ViewRequest => ({
  type: "view_request",
  session_id: "publisher-session",
  request_id: "req-1",
  viewer_id: "alice",
  viewer_display_name: "Alice",
  viewer_key: "unused",
  ...overrides,
});

describe("browser publish session", () => {
  test("prepares the peer with the STUN-free signature (no stunUrl option)", async () => {
    const store = new BrowserIdentityStore(new MemoryBackend());
    const { publish, prepareOptions } = await startPublishing(store);
    expect(prepareOptions).toHaveLength(1);
    expect(prepareOptions[0]).not.toHaveProperty("stunUrl");
    await publish.stop();
  });

  test("approve pins the viewer, relays a wrapped epoch, then switches the send epoch", async () => {
    const store = new BrowserIdentityStore(new MemoryBackend());
    const { publish, signaling, peer } = await startPublishing(store);
    const viewer = await generateIdentity();
    signaling.viewRequestListener!(viewRequest({ viewer_key: viewer.publicKey }));
    // Let the async pin evaluation land.
    await new Promise((resolve) => setTimeout(resolve, 0));
    await publish.decideView("req-1", "approve");
    expect(signaling.decisions).toEqual([{ requestId: "req-1", decision: "approve" }]);
    expect(signaling.relays).toHaveLength(1);
    expect(signaling.relays[0]?.viewerId).toBe("alice");
    expect(signaling.relays[0]?.blob.length).toBeGreaterThan(0);
    expect(peer.sentEpochs.length).toBeGreaterThanOrEqual(2);
    expect((await store.readPeer("alice"))?.key).toBe(viewer.publicKey);
    await publish.stop();
  });

  test("deny sends no epoch relay to that viewer", async () => {
    const store = new BrowserIdentityStore(new MemoryBackend());
    const { publish, signaling, peer } = await startPublishing(store);
    const viewer = await generateIdentity();
    signaling.viewRequestListener!(viewRequest({ viewer_key: viewer.publicKey }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    await publish.decideView("req-1", "deny");
    expect(signaling.decisions).toEqual([{ requestId: "req-1", decision: "deny" }]);
    expect(signaling.relays).toHaveLength(0);
    // The denied viewer got no relay; the epoch still rotated with no members.
    expect(peer.sentEpochs).toEqual([1, 2]);
    await publish.stop();
  });

  test("changed viewer key blocks approval until explicitly accepted", async () => {
    const store = new BrowserIdentityStore(new MemoryBackend());
    const { publish, signaling } = await startPublishing(store);
    const pinned = await generateIdentity();
    const presented = await generateIdentity();
    await store.writePeer("alice", { key: pinned.publicKey, fingerprint: "x", verified: false });
    signaling.viewRequestListener!(viewRequest({ viewer_key: presented.publicKey }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    await expect(publish.decideView("req-1", "approve")).rejects.toThrow("identity changed");
    expect(signaling.decisions).toHaveLength(0);
    await publish.acceptViewerIdentity("req-1");
    await publish.decideView("req-1", "approve");
    expect(signaling.decisions).toEqual([{ requestId: "req-1", decision: "approve" }]);
    await publish.stop();
  });

  test("stop is idempotent, closes the peer once and releases capture once", async () => {
    const store = new BrowserIdentityStore(new MemoryBackend());
    const { publish, peer, releases } = await startPublishing(store);
    await publish.stop();
    await publish.stop();
    expect(peer.closeCount).toBe(1);
    expect(releases()).toBe(1);
    expect(publish.publishing).toBe(false);
  });
});

describe("display capture lease", () => {
  test("release stops every track and repeated release is safe", () => {
    let stops = 0;
    const track = (kind: string) => ({
      kind,
      readyState: "live" as const,
      stop: () => {
        stops++;
      },
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    });
    const video = track("video");
    const audio = track("audio");
    const stream = {
      getTracks: () => [video, audio],
      getVideoTracks: () => [video],
      getAudioTracks: () => [audio],
    } as unknown as MediaStream;
    const lease = createDisplayCapture(stream);
    expect(lease.audioSelected).toBe(true);
    lease.release();
    lease.release();
    expect(stops).toBe(2);
  });

  test("a picker without display audio produces a video-only lease", () => {
    const stream = { getAudioTracks: () => [] } as unknown as MediaStream;
    expect(createDisplayCapture(stream).audioSelected).toBe(false);
  });
});
