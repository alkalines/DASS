// Capability gating for the browser client. Pure and injectable so tests
// can stub absent browser APIs. Sharing requires a secure context and
// navigator.mediaDevices.getDisplayMedia; watching requires WebRTC;
// E2EE media requires RTCRtpScriptTransform (Chromium insertable
// streams). Anything missing fails closed with an honest message.

export interface BrowserCapabilityInput {
  secureContext: boolean;
  hasGetDisplayMedia: boolean;
  hasRtcPeerConnection: boolean;
  hasScriptTransform: boolean;
  hasCryptoSubtle: boolean;
}

export interface BrowserCapabilities {
  canUseSecureContext: boolean;
  canWatch: boolean;
  canShare: boolean;
  e2eeMediaAvailable: boolean;
  shareUnsupportedMessage: string | undefined;
  mediaUnsupportedMessage: string | undefined;
}

export const SHARE_UNSUPPORTED_MESSAGE = "Screen sharing is not supported in this browser";
export const INSECURE_CONTEXT_MESSAGE =
  "This page is not in a secure context. Open DASS over HTTPS (or on localhost for local development) to sign in and use media features.";

export function detectBrowserCapabilities(input: BrowserCapabilityInput): BrowserCapabilities {
  if (!input.secureContext) {
    return {
      canUseSecureContext: false,
      canWatch: false,
      canShare: false,
      e2eeMediaAvailable: false,
      shareUnsupportedMessage: INSECURE_CONTEXT_MESSAGE,
      mediaUnsupportedMessage: INSECURE_CONTEXT_MESSAGE,
    };
  }
  const e2eeMediaAvailable = input.hasScriptTransform && input.hasCryptoSubtle && input.hasRtcPeerConnection;
  const canWatch = input.hasRtcPeerConnection && e2eeMediaAvailable;
  const canShare = input.hasGetDisplayMedia && canWatch;
  return {
    canUseSecureContext: true,
    canWatch,
    canShare,
    e2eeMediaAvailable,
    shareUnsupportedMessage: canShare
      ? undefined
      : !input.hasGetDisplayMedia
        ? SHARE_UNSUPPORTED_MESSAGE
        : "End-to-end encrypted media is not supported in this browser, so sharing is unavailable",
    mediaUnsupportedMessage: canWatch
      ? undefined
      : "Watching requires WebRTC end-to-end encrypted media, which this browser does not support",
  };
}

export function readBrowserCapabilities(): BrowserCapabilities {
  const globalRecord = globalThis as unknown as Record<string, unknown>;
  const mediaDevices = (globalRecord.navigator as { mediaDevices?: { getDisplayMedia?: unknown } } | undefined)?.mediaDevices;
  return detectBrowserCapabilities({
    secureContext: globalRecord.isSecureContext === true,
    hasGetDisplayMedia: typeof mediaDevices?.getDisplayMedia === "function",
    hasRtcPeerConnection: typeof globalRecord.RTCPeerConnection === "function",
    hasScriptTransform: typeof globalRecord.RTCRtpScriptTransform === "function",
    hasCryptoSubtle: typeof (globalRecord.crypto as { subtle?: unknown } | undefined)?.subtle === "object",
  });
}
