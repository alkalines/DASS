// Runtime configuration for dass-web. Read from the environment at request
// time by the Nitro server; never baked into the client bundle at build
// time, so one binary serves local-dev and TLS deployments. The internal
// backend address is used only server-side (admin proxy + discovery); the
// browser receives only the public signaling URL and whether the backend
// is configured.

import type { PublicRuntimeConfig, RuntimeWebConfig } from "./runtimeConfigTypes";

export type { PublicRuntimeConfig, RuntimeWebConfig };

type EnvLike = Record<string, string | undefined>;

/** Parse and validate an internal backend base URL (origin only). */
export function parseBackendUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return undefined;
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password || url.search || url.hash) {
    return undefined;
  }
  if (url.pathname !== "/" && url.pathname !== "") return undefined;
  return url.origin;
}

/**
 * Normalize a configured web/signaling URL to a full wss/ws URL: a normal
 * web origin (`https://example.com:8080` or loopback
 * `http://127.0.0.1:8080`) becomes `wss://example.com:8080/v1/ws`
 * (`ws://` on loopback); an already-complete signaling URL is accepted
 * as-is. Plain `http`/`ws` off-loopback is refused.
 */
export function normalizeSignalingUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return undefined;
  }
  if (url.username || url.password || url.search || url.hash) return undefined;
  if (url.pathname !== "/" && url.pathname !== "" && url.pathname !== "/v1/ws") return undefined;
  const isLoopback = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "::1" || url.hostname === "[::1]";
  if (url.protocol === "https:") url.protocol = "wss:";
  else if (url.protocol === "http:") {
    if (!isLoopback) return undefined;
    url.protocol = "ws:";
  } else if (url.protocol !== "wss:" && !(url.protocol === "ws:" && isLoopback)) {
    return undefined;
  }
  url.pathname = "/v1/ws";
  return url.href;
}

/**
 * Resolve the browser signaling URL from the environment. Operators
 * configure the normal web URL (`DASS_WEB_URL`, e.g.
 * `https://example.com:8080`), which is transformed to its `wss://` form;
 * `DASS_SIGNALING_URL`/`DASS_PUBLIC_SIGNALING_URL` remain accepted as
 * fallbacks for standalone/dev runs that hand over a full ws(s) URL.
 */
export function signalingUrlFromEnv(env: EnvLike): string | undefined {
  return (
    normalizeSignalingUrl(env.DASS_WEB_URL) ??
    normalizeSignalingUrl(env.DASS_SIGNALING_URL) ??
    normalizeSignalingUrl(env.DASS_PUBLIC_SIGNALING_URL)
  );
}

export function readRuntimeConfig(env: EnvLike = process.env): RuntimeWebConfig {
  const backendUrl = parseBackendUrl(env.DASS_BACKEND_URL);
  const signalingUrl = signalingUrlFromEnv(env);
  // No STUN/TURN configuration exists by design: the browser peer always
  // uses an empty ICE server list and the backend learns media endpoints
  // peer-reflexively from credential-valid connectivity checks.
  return { backendUrl, signalingUrl, backendConfigured: backendUrl !== undefined };
}

export function publicRuntimeConfig(config: RuntimeWebConfig): PublicRuntimeConfig {
  return {
    signalingUrl: config.signalingUrl ?? null,
    backendConfigured: config.backendConfigured,
  };
}

export const BACKEND_NOT_CONFIGURED_MESSAGE =
  "The DASS backend address is not configured on this web server (DASS_BACKEND_URL). Administration is unavailable until an operator configures it.";
