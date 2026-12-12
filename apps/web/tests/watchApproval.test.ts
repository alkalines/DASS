import { describe, expect, test } from "bun:test";
import { BrowserIdentityStore, MemoryBackend } from "../src/client/browserIdentity";
import { BrowserWatchSession, evaluateAndPinPublisher } from "../src/client/watchSession";
import { generateIdentity } from "../src/client/spike/e2ee";
import type { SpikePeer } from "../src/client/spike/peer";
import { SpikeSignaling, type ViewDecision } from "../src/client/spike/signaling";
import { FakeSocket, tick } from "./fakeSocket";

async function connectedSignaling(socket: FakeSocket): Promise<SpikeSignaling> {
  const pending = SpikeSignaling.connect({
    experimental: true,
    backendUrl: "https://dass.example:8080",
    username: "viewer",
    password: "a-long-password",
    signal: new AbortController().signal,
    createSocket: () => socket,
  });
  socket.open();
  await tick();
  socket.reply({ type: "authenticated", expires_at_unix_seconds: Math.floor(Date.now() / 1000) + 600 });
  return pending;
}

async function requestDecision(
  decisionOperation: Record<string, unknown>,
): Promise<{ decisionType: string; sentTypes: string[] }> {
  const socket = new FakeSocket();
  const signaling = await connectedSignaling(socket);
  try {
    const pending = signaling.requestView("viewer-session", "publisher-session", "viewer-key");
    await tick();
    socket.reply({ type: "view_request_pending", session_id: "viewer-session", request_id: "pending-1" });
    await tick();
    socket.push(decisionOperation, "server_view_decision");
    const decision = await pending;
    return { decisionType: decision.decision, sentTypes: socket.sentOperations().map((op) => op.type) };
  } finally {
    signaling.close();
  }
}

describe("watch approval over signaling", () => {
  test("approved decision resolves and carries the single-use approval", async () => {
    const result = await requestDecision({
      type: "view_decision",
      session_id: "viewer-session",
      request_id: "pending-1",
      decision: "approve",
      approval_id: "approval-1",
      publisher_key: "publisher-key",
      publisher_account: "studio",
    });
    expect(result.decisionType).toBe("approve");
    expect(result.sentTypes).toEqual(["account_login", "request_view"]);
  });

  test.each([
    ["denied", { type: "view_decision", session_id: "viewer-session", request_id: "pending-1", decision: "deny", approval_id: "", publisher_key: "", publisher_account: "" }],
    ["blocked (server forwards deny)", { type: "view_decision", session_id: "viewer-session", request_id: "pending-1", decision: "deny", approval_id: "", publisher_key: "", publisher_account: "" }],
    ["expired (never answered -> deny push)", { type: "view_decision", session_id: "viewer-session", request_id: "pending-1", decision: "deny", approval_id: "", publisher_key: "", publisher_account: "" }],
  ])("%s: no subscribe is attempted", async (_name, decisionOperation) => {
    const result = await requestDecision(decisionOperation as Record<string, unknown>);
    expect(result.decisionType).toBe("deny");
    expect(result.sentTypes).not.toContain("subscribe");
    expect(result.sentTypes).not.toContain("offer");
  });
});

describe("browser watch session with a fake peer", () => {
  function fakeWatchPeer(decision: ViewDecision) {
    const peer = {
      closed: new AbortController().signal,
      tracksChanged: new EventTarget(),
      receivedStream: {
        getVideoTracks: () => [{ readyState: "live", kind: "video" }],
        getTracks: () => [{ readyState: "live", kind: "video" }],
      },
      closeCount: 0,
      close() {
        peer.closeCount++;
      },
      setReceiveEpoch() {},
      retireEpochsBelow() {},
      async activate(options: { e2ee?: { trustPublisher?: (key: string, d: ViewDecision) => Promise<boolean> } }) {
        if (decision.decision !== "approve") throw new Error("rejected:denied");
        const allowed = await options.e2ee?.trustPublisher?.(decision.publisher_key, decision);
        if (!allowed) throw new Error("rejected:e2ee_unavailable");
        return "viewer-session";
      },
    };
    return peer;
  }

  const fakeBrowserSession = {
    connectFresh: async () => ({}),
  };

  test("approval -> trust pin -> stream renders (track returned)", async () => {
    const store = new BrowserIdentityStore(new MemoryBackend());
    const publisher = await generateIdentity();
    const peer = fakeWatchPeer({
      type: "view_decision",
      session_id: "viewer-session",
      request_id: "pending-1",
      decision: "approve",
      approval_id: "approval-1",
      publisher_key: publisher.publicKey,
      publisher_account: "studio",
    });
    const watch = new BrowserWatchSession(fakeBrowserSession as never, "wss://dass.example/v1/ws", store);
    const stream = await watch.watch({
      roomId: "general",
      publisherId: "publisher-session",
      dependencies: {
        preparePeer: async ({ signal, e2ee, ...options }) => {
          signal.throwIfAborted();
          expect(e2ee).toBe(true);
          expect(options).not.toHaveProperty("stunUrl");
          return peer as unknown as SpikePeer;
        },
      },
    });
    expect(stream.getVideoTracks()).toHaveLength(1);
    expect((await store.readPeer("publisher/studio"))?.key).toBe(publisher.publicKey);
    watch.stop();
  });

  test("deny -> watch rejects, no stream, peer closed", async () => {
    const store = new BrowserIdentityStore(new MemoryBackend());
    const peer = fakeWatchPeer({
      type: "view_decision",
      session_id: "viewer-session",
      request_id: "pending-1",
      decision: "deny",
      approval_id: "",
      publisher_key: "",
      publisher_account: "",
    });
    const watch = new BrowserWatchSession(fakeBrowserSession as never, "wss://dass.example/v1/ws", store);
    await expect(
      watch.watch({
        roomId: "general",
        publisherId: "publisher-session",
        dependencies: { preparePeer: async () => peer as unknown as SpikePeer },
      }),
    ).rejects.toThrow();
    expect(await store.readPeer("publisher/")).toBeUndefined();
    expect(watch.active).toBe(false);
  });

  test("stopping during peer preparation never opens a viewer signaling session", async () => {
    const store = new BrowserIdentityStore(new MemoryBackend());
    const browserSession = {
      connectFresh: async () => {
        throw new Error("unexpected viewer signaling");
      },
    };
    const { promise: preparing, resolve: started } = Promise.withResolvers<void>();
    const { promise: preparedPeer, resolve: finish } = Promise.withResolvers<SpikePeer>();
    let closed = false;
    const watch = new BrowserWatchSession(browserSession as never, "wss://dass.example/v1/ws", store);
    const pending = watch.watch({
      roomId: "general",
      publisherId: "publisher-session",
      dependencies: {
        preparePeer: () => {
          started();
          return preparedPeer;
        },
      },
    });
    await preparing;
    watch.stop();
    finish({ close: () => { closed = true; } } as unknown as SpikePeer);
    await expect(pending).rejects.toHaveProperty("name", "AbortError");
    expect(closed).toBe(true);
  });
});

describe("publisher identity pinning", () => {
  const decisionFor = (publisherKey: string, account = "studio") => ({
    type: "view_decision" as const,
    session_id: "viewer-session",
    request_id: "pending-1",
    decision: "approve" as const,
    approval_id: "approval-1",
    publisher_key: publisherKey,
    publisher_account: account,
  });

  test("first contact pins TOFU and allows admission", async () => {
    const store = new BrowserIdentityStore(new MemoryBackend());
    const publisher = await generateIdentity();
    const result = await evaluateAndPinPublisher(store, publisher.publicKey, decisionFor(publisher.publicKey));
    expect(result.allowed).toBe(true);
    const pin = await store.readPeer("publisher/studio");
    expect(pin?.key).toBe(publisher.publicKey);
    expect(pin?.verified).toBe(false);
  });

  test("matching pin allows; changed key is refused and the pin is untouched", async () => {
    const store = new BrowserIdentityStore(new MemoryBackend());
    const first = await generateIdentity();
    const second = await generateIdentity();
    await evaluateAndPinPublisher(store, first.publicKey, decisionFor(first.publicKey));
    expect((await evaluateAndPinPublisher(store, first.publicKey, decisionFor(first.publicKey))).allowed).toBe(true);

    const changed = await evaluateAndPinPublisher(store, second.publicKey, decisionFor(second.publicKey));
    expect(changed.allowed).toBe(false);
    expect(changed.changed?.presentedKey).toBe(second.publicKey);
    expect(changed.pinnedKey).toBe(first.publicKey);
    expect((await store.readPeer("publisher/studio"))?.key).toBe(first.publicKey);
  });
});
