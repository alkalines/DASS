# Web interface spike outcome (OpenSpec `add-bun-tanstack-web-interface`, task 1.2)

Date: 2026-12-07. Toolchain: Bun 1.4.5, TanStack Start 1.170.1,
Vite 8.4.1, Nitro 3.0.261103-rc (`preset: "bun"`), React 19.3.1.

## Gate

Build with `bunx vite build`, then compile the Nitro server entry with
`bun build --compile --target=bun-linux-x64 --asset=.output/public`,
copy the single resulting `dass-web` file alone into an empty directory,
and check: SSR pages, `/admin/*` routes, static assets/content types,
env-configured `HOST`/`PORT`, SIGTERM, and the admin proxy route.

## Outcome: PASS with one documented adjustment

- SSR for `/` and `/admin`: 200 from the compiled binary alone.
- Static assets: initially 404. Nitro reads public assets from a path
  relative to `dirname(globalThis.__nitro_main__) + "/../public/..."`,
  but Bun embeds `--asset` files under `$bunfs/root/public/...` while
  the bundled entry sits at `$bunfs/root/index.mjs`, so the relative
  lookup lands at `$bunfs/public/...`. Bun also strips leading `../`
  from embedded asset names, so embedding at the sibling path is not
  possible. `apps/web/src/server.ts` therefore points
  `__nitro_main__` one level deeper (`$bunfs/root/dass-web-server/`)
  when embedded assets are present, making Nitro resolve
  `$bunfs/root/public/...`. After this adjustment all hashed assets
  serve with correct content types and immutable-cache headers.
- `HOST`/`PORT` env: respected.
- SIGTERM: graceful shutdown ("Stopping server gracefully ...
  Server closed successfully").
- Admin proxy: route is served by the same binary; with an unreachable
  backend it returns the fail-closed 502, and with no backend address
  configured a 503 configuration error. Header pass-through against a
  mock upstream is covered by the `bun:test` proxy suite (task 2.1).

The uncompiled shape (`bun run .output/server/index.mjs`, dev server)
was re-verified after the adjustment and is unaffected: the
`__nitro_main__` override only applies when Bun embedded assets exist.

## Chosen artifact shape

Compiled single-file `dass-web` binary (`bun build --compile`,
`--target=bun-linux-x64`, `.output/public` embedded). All packaging
tasks (1.3, 6.1) use this shape. The `.output` under `bun run` shape
remains a working fallback but is not the shipped artifact.

## Related finding: WS Origin gate

The Rust signaling upgrade requires the exact `Origin:
https://discord.com` header. A normal browser cannot forge `Origin`,
so the browser client at the web origin would always be rejected with
403. This change therefore adds an explicit, operator-configured
exact-origin allowlist (`DASS_WEB_ORIGINS`, comma-separated origins)
to the Rust WS upgrade, in addition to the Discord origin. The
`/v1/capabilities` CORS behavior is unchanged.
