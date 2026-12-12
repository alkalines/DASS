import { describe, expect, test } from "bun:test";
import {
  normalizeSignalingUrl,
  parseBackendUrl,
  publicRuntimeConfig,
  readRuntimeConfig,
  signalingUrlFromEnv,
} from "../src/server/runtimeConfig";

describe("runtime configuration", () => {
  test("parses an internal backend origin and rejects non-origins", () => {
    expect(parseBackendUrl("http://backend:8080/")).toBe("http://backend:8080");
    expect(parseBackendUrl("https://backend.example:8080")).toBe("https://backend.example:8080");
    expect(parseBackendUrl("http://backend:8080/path")).toBeUndefined();
    expect(parseBackendUrl("http://user:pass@backend:8080")).toBeUndefined();
    expect(parseBackendUrl("not a url")).toBeUndefined();
    expect(parseBackendUrl(undefined)).toBeUndefined();
  });

  test("normalizes signaling URLs and refuses plain http off-loopback", () => {
    expect(normalizeSignalingUrl("https://dass.example")).toBe("wss://dass.example/v1/ws");
    expect(normalizeSignalingUrl("https://example.com:8080")).toBe("wss://example.com:8080/v1/ws");
    expect(normalizeSignalingUrl("wss://dass.example:8080/v1/ws")).toBe("wss://dass.example:8080/v1/ws");
    expect(normalizeSignalingUrl("http://127.0.0.1:8080")).toBe("ws://127.0.0.1:8080/v1/ws");
    expect(normalizeSignalingUrl("http://dass.example")).toBeUndefined();
    expect(normalizeSignalingUrl("http://example.com:8080")).toBeUndefined();
    expect(normalizeSignalingUrl("wss://dass.example/other")).toBeUndefined();
  });

  test("signaling URL is derived from the normal web URL, with ws fallbacks", () => {
    expect(signalingUrlFromEnv({ DASS_WEB_URL: "https://example.com:8080" })).toBe(
      "wss://example.com:8080/v1/ws",
    );
    expect(signalingUrlFromEnv({ DASS_WEB_URL: "http://127.0.0.1:8080" })).toBe("ws://127.0.0.1:8080/v1/ws");
    // DASS_WEB_URL wins over the legacy full-URL variables.
    expect(
      signalingUrlFromEnv({
        DASS_WEB_URL: "https://example.com:8080",
        DASS_SIGNALING_URL: "wss://other.example/v1/ws",
      }),
    ).toBe("wss://example.com:8080/v1/ws");
    expect(signalingUrlFromEnv({ DASS_SIGNALING_URL: "wss://dass.example/v1/ws" })).toBe(
      "wss://dass.example/v1/ws",
    );
    expect(signalingUrlFromEnv({})).toBeUndefined();
  });

  test("public config never exposes the internal backend address", () => {
    const config = readRuntimeConfig({
      DASS_BACKEND_URL: "http://backend:8080",
      DASS_WEB_URL: "https://dass.example",
    });
    expect(config.backendConfigured).toBe(true);
    const exposed = publicRuntimeConfig(config);
    expect(exposed).toEqual({ signalingUrl: "wss://dass.example/v1/ws", backendConfigured: true });
    expect(JSON.stringify(exposed)).not.toContain("backend:8080");
  });

  test("a configured STUN URL never reaches the public config", () => {
    const config = readRuntimeConfig({
      DASS_BACKEND_URL: "http://backend:8080",
      DASS_SIGNALING_URL: "wss://dass.example/v1/ws",
      DASS_WEB_STUN_URL: "stun:stun.example.net:3478",
    });
    expect("stunUrl" in config).toBe(false);
    const exposed = publicRuntimeConfig(config);
    expect("stunUrl" in exposed).toBe(false);
    expect(JSON.stringify(exposed)).not.toContain("stun");
  });

  test("missing backend address reports backendConfigured=false", () => {
    const exposed = publicRuntimeConfig(readRuntimeConfig({}));
    expect(exposed.backendConfigured).toBe(false);
    expect(exposed.signalingUrl).toBeNull();
  });
});
