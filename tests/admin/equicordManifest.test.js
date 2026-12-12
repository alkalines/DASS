import { describe, expect, it } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { adaptEquicordManifest } from "../../scripts/equicordManifest.mjs";

const pinnedManifest = await readFile(new URL("../../vendor/Equicord/package.json", import.meta.url), "utf8");
const workspace = await readFile(new URL("../../vendor/Equicord/pnpm-workspace.yaml", import.meta.url), "utf8");

describe("Equicord adapter manifest", () => {
    it("builds the checked-out upstream revision", () => {
        const revision = execFileSync("git", ["-C", "vendor/Equicord", "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
        const buildAdapter = readFileSync(new URL("../../scripts/build-plugin.mjs", import.meta.url), "utf8");
        expect(buildAdapter).toContain(`const EQUICORD_REVISION = "${revision}";`);
    });

    it("keeps only target-build dependencies and patched advisory versions", () => {
        const manifest = JSON.parse(adaptEquicordManifest(pinnedManifest, workspace));

        expect(manifest.devDependencies["@vencord/discord-types"]).toBe("file:packages/discord-types");
        expect(manifest.devDependencies["zip-local"]).toBeUndefined();
        expect(manifest.overrides).toEqual({ dompurify: "3.4.17", moment: "2.31.0" });

        const webBuild = readFileSync(new URL("../../vendor/Equicord/scripts/build/buildWeb.mjs", import.meta.url), "utf8");
        const buildAdapter = readFileSync(new URL("../../scripts/build-plugin.mjs", import.meta.url), "utf8");
        // Upstream dropped zip-local; the web build zips with fflate instead.
        expect(webBuild).toContain('import { zipSync } from "fflate"');
        expect(webBuild).not.toContain("zip-local");
        const zipSearch = spawnSync("git", ["-C", "vendor/Equicord", "grep", "-l", "-e", "zip-local"], { encoding: "utf8" });
        expect(zipSearch.status).toBe(1);
        expect(zipSearch.stdout.trim()).toBe("");
        expect(buildAdapter).toContain('["run", "build", "--disable-updater", "--standalone"]');
    });

    it("rejects an unexpected upstream dependency change", () => {
        const changed = JSON.parse(pinnedManifest);
        changed.devDependencies["zip-local"] = "^1.0.0";
        expect(() => adaptEquicordManifest(JSON.stringify(changed), workspace))
            .toThrow("Pinned web-only zip-local dependency did not match.");
        // The previously pinned zip-local is still accepted and dropped.
        changed.devDependencies["zip-local"] = "^0.3.5";
        expect(JSON.parse(adaptEquicordManifest(JSON.stringify(changed), workspace)).devDependencies["zip-local"]).toBeUndefined();
    });

    it("resolves catalog dependencies and rejects missing versions", () => {
        const manifest = JSON.parse(adaptEquicordManifest(pinnedManifest, workspace));
        expect(manifest.dependencies["@vencord/monaco-editor"]).toBe("0.57.0-beta.4");
        // Bare (unquoted) catalog values added by upstream resolve too, and
        // the overrides section must not leak into the catalog.
        expect(manifest.devDependencies["@electron/asar"]).toBe("^4.3.4");
        expect(manifest.devDependencies["oxlint"]).toBe("^1.97.0");
        expect(manifest.workspaces.catalog["eslint:peer"]).toBeUndefined();
        expect(manifest.workspaces.catalog["zip-local"]).toBeUndefined();
        expect(Object.values(manifest.devDependencies)).not.toContain("catalog:");
        expect(() => adaptEquicordManifest(pinnedManifest, "")).toThrow("Missing pinned catalog version");
    });

    it("excludes only the unsupported web packager from the adapter typecheck", () => {
        const config = JSON.parse(readFileSync(new URL("../../tooling/equicord/tsconfig.json", import.meta.url), "utf8"));
        expect(config).toEqual({
            extends: "../../build/Equicord/tsconfig.json",
            compilerOptions: {
                rootDir: "../../build/Equicord",
                typeRoots: ["../../build/Equicord/node_modules/@types"]
            },
            exclude: ["../../build/Equicord/scripts/build/buildWeb.mjs"]
        });
        const buildAdapter = readFileSync(new URL("../../scripts/build-plugin.mjs", import.meta.url), "utf8");
        expect(buildAdapter).toContain('["run", "testTsc", "--project", join(rootDirectory, "tooling/equicord/tsconfig.json")]');
    });
});
