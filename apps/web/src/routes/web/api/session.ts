import { createFileRoute } from "@tanstack/react-router";
import { loadBackendTls } from "@/server/backendTls";
import { forwardWebSession } from "@/server/proxy";
import { readRuntimeConfig } from "@/server/runtimeConfig";

function session(request: Request): Promise<Response> | Response {
  try {
    return forwardWebSession(request, { config: readRuntimeConfig(), tls: loadBackendTls() });
  } catch {
    return new Response("The DASS backend CA file is unavailable.", {
      status: 503,
      headers: { "cache-control": "no-store" },
    });
  }
}

export const Route = createFileRoute("/web/api/session")({
  server: {
    handlers: {
      POST: ({ request }) => session(request),
      PUT: ({ request }) => session(request),
      DELETE: ({ request }) => session(request),
    },
  },
});
