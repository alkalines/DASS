import { describe, expect, test } from "bun:test";
import { BrowserIdentityStore, MemoryBackend, deviceIdentity } from "../src/client/browserIdentity";
import { E2eeTransforms, transformWorkerSource } from "../src/client/spike/e2ee";

describe("browser E2EE identity", () => {
  test("device identity is a non-extractable CryptoKey that round-trips the store", async () => {
    const backend = new MemoryBackend();
    const store = new BrowserIdentityStore(backend);
    const identity = await deviceIdentity(store);
    expect(identity.privateKey.extractable).toBe(false);
    expect(identity.publicKey.length).toBeGreaterThan(0);
    // Stored as a CryptoKey object (structured-clone semantics), never JSON.
    const stored = backend.values.get("DASS_e2eeDevice_v1") as { privateKey: unknown };
    expect(stored.privateKey).toBeInstanceOf(CryptoKey);
    // A fresh store over the same backend (simulated reload) reuses it.
    const reloaded = await deviceIdentity(new BrowserIdentityStore(backend));
    expect(reloaded.publicKey).toBe(identity.publicKey);
  });

  test("peer pins round-trip and validate shape", async () => {
    const store = new BrowserIdentityStore(new MemoryBackend());
    await store.writePeer("publisher/studio", { key: "abc", fingerprint: "def", verified: true });
    expect(await store.readPeer("publisher/studio")).toEqual({ key: "abc", fingerprint: "def", verified: true });
  });
});

describe("E2EE transform worker", () => {
  test("generated worker source runs standalone in an isolated scope", async () => {
    const factory = new Function(
      "self",
      `${transformWorkerSource()}\nreturn { MediaFrameCipher, ReplayWindow };`,
    ) as (self: unknown) => {
      MediaFrameCipher: { create(key: Uint8Array): Promise<{ encrypt(e: number, c: bigint, f: ArrayBuffer): Promise<ArrayBuffer>; decrypt(f: ArrayBuffer): Promise<{ frame: ArrayBuffer }> }> };
      ReplayWindow: new () => { admit(counter: bigint): boolean };
    };
    const scope: { onrtctransform?: unknown } = {};
    const { MediaFrameCipher, ReplayWindow } = factory(scope);
    expect(typeof scope.onrtctransform).toBe("function");

    const cipher = await MediaFrameCipher.create(new Uint8Array(32).fill(7));
    const frame = new TextEncoder().encode("frame-payload").buffer;
    const encrypted = await cipher.encrypt(1, 0n, frame);
    const decrypted = await cipher.decrypt(encrypted);
    expect(new Uint8Array(decrypted.frame)).toEqual(new Uint8Array(frame));

    const replay = new ReplayWindow();
    expect(replay.admit(0n)).toBe(true);
    expect(replay.admit(0n)).toBe(false);
  });

  test("transforms fail closed when insertable streams are unavailable", () => {
    // Bun (like non-Chromium browsers) has no RTCRtpScriptTransform.
    expect(typeof (globalThis as { RTCRtpScriptTransform?: unknown }).RTCRtpScriptTransform).toBe("undefined");
    expect(() => new E2eeTransforms()).toThrow();
  });
});
