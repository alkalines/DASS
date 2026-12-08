// Server-only TLS settings for the Rust backend (see docs/backend.md).
import { readFileSync } from "node:fs";

/**
 * Load the optional PEM CA bundle and certificate name for loopback HTTPS.
 */
export function loadBackendTls(env: Record<string, string | undefined> = process.env): BackendTls | undefined {
  const serverName = env.DASS_BACKEND_TLS_SERVER_NAME?.trim() || undefined;
  const path = env.DASS_BACKEND_TLS_CA_FILE;
  if (!path && !serverName) return undefined;
  const ca = path ? readFileSync(path, "utf8").trim() : undefined;
  if (ca === "") throw new Error("The configured DASS backend CA file is empty.");
  return { ca, serverName };
}

export interface BackendTls {
  ca?: string;
  serverName?: string;
}

/** Attach Bun fetch TLS options (ignored by non-Bun fetch implementations). */
export function withBackendTls(init: RequestInit, tls: BackendTls | undefined): RequestInit {
  return tls ? ({ ...init, tls } as RequestInit) : init;
}
