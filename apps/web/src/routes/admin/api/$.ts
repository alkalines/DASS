import { createFileRoute } from "@tanstack/react-router";
import { loadBackendTls, type BackendTls } from "@/server/backendTls";
import { forwardAdminApi } from "@/server/proxy";
import { readRuntimeConfig } from "@/server/runtimeConfig";

async function proxy(request: Request): Promise<Response> {
  let tls: BackendTls | undefined;
  try {
    tls = loadBackendTls();
  } catch {
    return new Response("The DASS backend CA file is unavailable.", {
      status: 503,
      headers: { "cache-control": "no-store", "content-type": "text/plain; charset=utf-8" },
    });
  }
  return forwardAdminApi(request, { config: readRuntimeConfig(), tls });
}

export const Route = createFileRoute("/admin/api/$")({
  server: {
    handlers: {
      GET: async ({ request }) => proxy(request),
      HEAD: async ({ request }) => proxy(request),
      POST: async ({ request }) => proxy(request),
      PUT: async ({ request }) => proxy(request),
      DELETE: async ({ request }) => proxy(request),
      PATCH: async ({ request }) => proxy(request),
    },
  },
});
