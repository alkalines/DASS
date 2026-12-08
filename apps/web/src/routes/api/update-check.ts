import { createFileRoute } from "@tanstack/react-router";
import { fetchBackendUpdate, parseStrictSemver } from "@/server/updateCheck";

export const Route = createFileRoute("/api/update-check")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const currentVersion = new URL(request.url).searchParams.get("version") ?? "";
        if (!parseStrictSemver(currentVersion)) {
          return Response.json({ updateAvailable: false }, { headers: { "cache-control": "no-store" } });
        }
        const update = await fetchBackendUpdate(currentVersion);
        return Response.json(
          update ? { updateAvailable: true, version: update.version, url: update.url } : { updateAvailable: false },
          { headers: { "cache-control": "no-store" } },
        );
      },
    },
  },
});
