import { describe, expect, test } from "bun:test";
import {
  detectBrowserCapabilities,
  INSECURE_CONTEXT_MESSAGE,
  SHARE_UNSUPPORTED_MESSAGE,
} from "../src/client/browserCapabilities";

const full = {
  secureContext: true,
  hasGetDisplayMedia: true,
  hasRtcPeerConnection: true,
  hasScriptTransform: true,
  hasCryptoSubtle: true,
};

describe("browser capability gating", () => {
  test("full desktop support enables watch and share", () => {
    const caps = detectBrowserCapabilities(full);
    expect(caps.canWatch).toBe(true);
    expect(caps.canShare).toBe(true);
    expect(caps.shareUnsupportedMessage).toBeUndefined();
  });

  test("no getDisplayMedia (phone browser): watch-only with the explicit message", () => {
    const caps = detectBrowserCapabilities({ ...full, hasGetDisplayMedia: false });
    expect(caps.canWatch).toBe(true);
    expect(caps.canShare).toBe(false);
    expect(caps.shareUnsupportedMessage).toBe(SHARE_UNSUPPORTED_MESSAGE);
  });

  test("insecure context disables sign-in media features with an explanation", () => {
    const caps = detectBrowserCapabilities({ ...full, secureContext: false });
    expect(caps.canUseSecureContext).toBe(false);
    expect(caps.canWatch).toBe(false);
    expect(caps.canShare).toBe(false);
    expect(caps.mediaUnsupportedMessage).toBe(INSECURE_CONTEXT_MESSAGE);
  });

  test("missing E2EE script transform fails closed (no plaintext watch/share)", () => {
    const caps = detectBrowserCapabilities({ ...full, hasScriptTransform: false });
    expect(caps.e2eeMediaAvailable).toBe(false);
    expect(caps.canWatch).toBe(false);
    expect(caps.canShare).toBe(false);
    expect(caps.mediaUnsupportedMessage).toContain("end-to-end encrypted media");
  });
});
