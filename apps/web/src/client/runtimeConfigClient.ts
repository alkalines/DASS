import type { PublicRuntimeConfig } from "../server/runtimeConfigTypes";

export async function fetchPublicRuntimeConfig(fetchImpl: typeof fetch = fetch): Promise<PublicRuntimeConfig> {
  const response = await fetchImpl("/api/runtime-config", { headers: { accept: "application/json" } });
  if (!response.ok) throw new Error("Could not load web server configuration.");
  return (await response.json()) as PublicRuntimeConfig;
}
