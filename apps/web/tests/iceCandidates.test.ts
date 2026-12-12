import { expect, test } from "bun:test";
import { gatheredCandidates, SpikePeer, supportedOffer } from "../src/client/spike/peer";

const literal = "a=candidate:1 1 udp 100 192.168.1.8 50100 typ host";
const hidden = "a=candidate:2 1 udp 100 example.local 50101 typ host";

test("an mDNS-only offer is stripped to a candidate-less offer, not refused", () => {
  expect(gatheredCandidates(`v=0\r\n${hidden}\r\n`)).toEqual([]);
  expect(supportedOffer(`v=0\r\n${hidden}\r\n`)).toBe("v=0\r\n");
});

test("a candidate-free offer is accepted as candidate-less", () => {
  expect(gatheredCandidates("v=0\r\n")).toEqual([]);
  expect(supportedOffer("v=0\r\n")).toBe("v=0\r\n");
});

test("hidden candidates do not consume the usable candidate budget", () => {
  const hiddenLines = Array.from({ length: 17 }, (_, index) => hidden.replace("example", `hidden-${index}`));
  expect(supportedOffer(["v=0", literal, ...hiddenLines, ""].join("\r\n"))).toBe(`v=0\r\n${literal}\r\n`);
});

test("the offer still enforces the backend's candidate-line limit", () => {
  expect(() => supportedOffer(`${literal}\r\n`.repeat(17))).toThrow("limit: 16");
});

test("prepare constructs the peer with an empty ICE server list and accepts mDNS-only gathering", async () => {
  const captured: Array<{ iceServers?: unknown }> = [];
  class FakeTransceiver {
    setCodecPreferences() {}
  }
  class FakePeerConnection {
    iceGatheringState = "complete";
    connectionState = "new";
    localDescription: { sdp: string } | undefined;
    constructor(config: { iceServers?: unknown }) {
      captured.push(config);
    }
    addEventListener() {}
    removeEventListener() {}
    addTransceiver() {
      return new FakeTransceiver();
    }
    async createOffer() {
      return { type: "offer" as const, sdp: "" };
    }
    async setLocalDescription() {
      this.localDescription = { sdp: `v=0\r\n${hidden}\r\n` };
    }
    close() {}
  }
  class FakeSender {
    static getCapabilities(kind: string) {
      return { codecs: [{ mimeType: kind === "video" ? "video/VP8" : "audio/opus" }] };
    }
  }
  const globals = globalThis as Record<string, unknown>;
  const previous = {
    RTCPeerConnection: globals.RTCPeerConnection,
    RTCRtpSender: globals.RTCRtpSender,
    MediaStream: globals.MediaStream,
  };
  globals.RTCPeerConnection = FakePeerConnection;
  globals.RTCRtpSender = FakeSender;
  globals.MediaStream ??= class FakeMediaStream {
    getTracks() {
      return [];
    }
  };
  try {
    const peer = await SpikePeer.prepare({
      experimental: true,
      signal: new AbortController().signal,
    });
    expect(captured).toHaveLength(1);
    expect(captured[0]?.iceServers).toEqual([]);
    expect(peer.candidates).toEqual([]);
    peer.close();
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete globals[name];
      else globals[name] = value;
    }
  }
});
