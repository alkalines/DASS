// Server-side discovery: dass-web loads GET /v1/capabilities from the
// Rust backend (no credentials, no CORS change on the Rust side) so the
// served pages can reflect the backend's feature flags and limits.

import { withBackendTls, type BackendTls } from "./backendTls";

export interface BackendCapabilities {
  protocol_version: number;
  stage: string;
  ready: boolean;
  signaling_available: boolean;
  control_plane_available: boolean;
  authentication_available: boolean;
  media_available: boolean;
  e2ee_available: boolean;
  insecure_local_development: boolean;
  limits: {
    max_concurrent_requests: number;
    max_control_message_bytes: number;
  };
}

export type CapabilitiesResult =
  | { available: true; capabilities: BackendCapabilities }
  | { available: false };

function isCapabilities(value: unknown): value is BackendCapabilities {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.protocol_version === "number" &&
    typeof record.stage === "string" &&
    typeof record.limits === "object" &&
    record.limits !== null
  );
}

export async function fetchCapabilities(
  backendUrl: string | undefined,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 5_000,
  tls?: BackendTls,
): Promise<CapabilitiesResult> {
  if (!backendUrl) return { available: false };
  try {
    const init: RequestInit = {
      method: "GET",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "manual",
    };
    const response = await fetchImpl(`${backendUrl}/v1/capabilities`, withBackendTls(init, tls));
    if (!response.ok) return { available: false };
    const parsed: unknown = await response.json();
    if (!isCapabilities(parsed)) return { available: false };
    return { available: true, capabilities: parsed };
  } catch {
    return { available: false };
  }
}
