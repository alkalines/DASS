import { createFileRoute } from "@tanstack/react-router";
import { publicRuntimeConfig, readRuntimeConfig } from "@/server/runtimeConfig";

export const Route = createFileRoute("/api/runtime-config")({
  server: {
    handlers: {
      GET: async () => {
        return Response.json(publicRuntimeConfig(readRuntimeConfig()), {
          headers: { "cache-control": "no-store" },
        });
      },
    },
  },
});
