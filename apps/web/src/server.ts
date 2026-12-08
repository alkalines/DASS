// Custom server entry (framework-critical, kept small and isolated).
//
// Nitro's production output reads public client assets from
// `.output/public` on the filesystem relative to the server entry.
// When dass-web is compiled into one Bun executable, those assets are
// embedded instead (compile script passes --asset=.output/public) and
// live under import.meta.dir in $bunfs, where Nitro's relative lookup
// cannot find them. This entry therefore serves embedded public assets
// itself in the compiled shape and falls through to TanStack Start /
// Nitro in every other shape (dev server, `.output` under `bun run`).
// No signaling, account, or media logic lives here.

import { createStartHandler, defaultStreamHandler } from "@tanstack/react-start/server";
import { createServerEntry } from "@tanstack/react-start/server-entry";

const startHandler = createStartHandler({ handler: defaultStreamHandler });

// Compiled-shape asset path adjustment: Nitro resolves public assets
// relative to dirname(globalThis.__nitro_main__) + "/../public/...".
// In the compiled binary the entry sits at $bunfs/root/index.mjs while
// embedded assets live at $bunfs/root/public/..., so pointing
// __nitro_main__ one level deeper makes Nitro's lookup land on the
// embedded files. Only applied when embedded assets are present; the
// `.output` under `bun run` shape is untouched.
const bunGlobalForAssets = (globalThis as { Bun?: { embeddedFiles?: readonly Blob[] } }).Bun;
if (bunGlobalForAssets?.embeddedFiles?.length) {
  (globalThis as { __nitro_main__?: string }).__nitro_main__ = "file:///$bunfs/root/dass-web-server/index.mjs";
}

function embeddedAsset(request: Request): Response | undefined {
  const bunGlobal = (globalThis as { Bun?: { embeddedFiles?: readonly Blob[]; file: (path: string) => Blob } }).Bun;
  if (!bunGlobal?.embeddedFiles?.length) return undefined;
  if (request.method !== "GET" && request.method !== "HEAD") return undefined;
  const pathname = new URL(request.url).pathname;
  if (pathname.includes("..")) return undefined;
  const embedded = bunGlobal.embeddedFiles.find((file) =>
    (file as Blob & { name?: string }).name?.endsWith(`public${pathname}`),
  );
  if (!embedded) return undefined;
  const headers = new Headers();
  if (embedded.type) headers.set("content-type", embedded.type);
  headers.set(
    "cache-control",
    pathname.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "public, max-age=3600",
  );
  return new Response(request.method === "HEAD" ? null : embedded, { headers });
}

export default createServerEntry({
  fetch(request, options) {
    return embeddedAsset(request) ?? startHandler(request, options);
  },
});
