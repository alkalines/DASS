import { createFileRoute } from "@tanstack/react-router";
import { loadBackendTls, type BackendTls } from "@/server/backendTls";
import { fetchCapabilities } from "@/server/discovery";
import { readRuntimeConfig } from "@/server/runtimeConfig";

export const Route = createFileRoute("/api/capabilities")({
  server: {
    handlers: {
      GET: async () => {
        const config = readRuntimeConfig();
        let tls: BackendTls | undefined;
        try {
          tls = loadBackendTls();
        } catch {
          return Response.json(
            { available: false },
            { status: 503, headers: { "cache-control": "no-store" } },
          );
        }
        const result = await fetchCapabilities(config.backendUrl, fetch, 5_000, tls);
        if (!result.available) {
          return Response.json(
            { available: false },
            { status: 502, headers: { "cache-control": "no-store" } },
          );
        }
        return Response.json(
          { available: true, capabilities: result.capabilities },
          { headers: { "cache-control": "no-store" } },
        );
      },
    },
  },
});
