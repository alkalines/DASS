# Equicord Bun build snapshot

This directory owns the Bun dependency lock used by `scripts/build-plugin.mjs`,
not an Equicord fork or a client runtime helper.

- Upstream source: `https://github.com/Equicord/Equicord.git`
- Revision: `d4c6a3be8a2b40db5ff4342148aaa5912efce903` (1.15.20.0, upstream `dev`)
- Tooling for this update: Bun 1.4.5, Linux x64.
- Upstream license: GPL-3.0-or-later; local Discord type package: LGPL-3.0-or-later.

The pinned manifest uses a relative `link:` dependency that Bun cannot migrate.
The build adapter changes that one specifier to `file:packages/discord-types`.
It resolves the flat catalog in `pnpm-workspace.yaml` into root dependency
versions and registers the local types workspace with the same catalog for its
own dependencies. No pnpm command is run. The lock was intentionally refreshed
for the user-requested upstream update on 2026-11-11; later builds stay frozen.
The subsequent source updates through 2026-12-06 leave dependency declarations,
catalogs and build scripts unchanged, and the frozen installs passed with the
existing Bun lock.
Upstream replaced ESLint and Stylelint with oxlint, oxlint-tsgolint and oxfmt
(MIT), which ship platform-specific prebuilt binaries as optional dependencies;
they are build tooling only. The local type package remains LGPL-3.0-or-later.
No new DASS native helper was introduced.
The local types retain their upstream package identity, and Equicord's dependency
alias remains `@vencord/discord-types`. No React, Electron or media dependency is
added by DASS. Bun then resolved the upstream ranges intentionally to generate
this lock. It is not an exact reproduction of the upstream pnpm lock graph.
The adapter removes `zip-local`, imported only from Equicord's separate web
build script. This adapter runs only the desktop and Equibop build script.
The adapter typecheck uses this directory's `tsconfig.json`, inheriting upstream
settings and source includes but excluding only `scripts/build/buildWeb.mjs`.
The unsupported web packager therefore does not require the removed dependency
during typechecking; all other upstream scripts and client sources remain checked. Bun
overrides DOMPurify to 3.4.17 and Moment to 2.31.0, including the Moment
dependency declared by the local type package. These are adapter-only manifest
changes; upstream sources and manifests remain unchanged. Peer warnings may be
reported during resolution.

Normal builds copy this lock into the dedicated checkout and use
`bun install --frozen-lockfile --ignore-scripts`. Dependency lifecycle scripts are
not needed for the validated build. Upstream `pnpm-lock.yaml` is never removed or
edited. Other dependencies for unrelated Equicord plugins remain; DASS does not
invoke external encoders or helpers.

Revision changes require updating the build adapter, reviewing changed licenses
and native requirements, and repeating the frozen install, lint, typecheck and
bundle validation. Update this lock intentionally when dependencies change.
