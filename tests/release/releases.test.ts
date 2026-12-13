import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

import { compareVersions, releasePlan } from "../../scripts/release-plan.mjs";
import { availablePluginUpdate, fetchPluginUpdate, isNewerRelease, pluginReleaseUrl } from "../../plugins/dass/releaseUpdates";
import { fetchBackendUpdate, findBackendUpdate } from "../../apps/web/src/server/updateCheck";

const release = (tag: string, names: string[], extra = {}) => ({ tag_name: tag, draft: false, prerelease: false,
    assets: names.map(name => ({ name, state: "uploaded" })), ...extra });
const full = (version: string) => release(`v${version}`, [`dass-equicord-${version}.zip`, "backend-image.json"]);
const backend = (version: string) => release(`backend-v${version}`, ["backend-image.json"]);
// The backend update logic moved from the embedded updates.js into the
// dass-web server update check (same selection semantics).
function backendUpdate(releases: unknown[], current = "0.1.0") {
    return findBackendUpdate(releases, current);
}

describe("release plans", () => {
    test("branch names select full or backend-only stable releases", () => {
        const env = { event: "push", repository: "alkalines/DASS" };
        expect(releasePlan({ ...env, branch: "release/0.1.0" })).toEqual({ version: "0.1.0", component: "all", tag: "v0.1.0", image: "ghcr.io/alkalines/dass" });
        expect(releasePlan({ ...env, branch: "release/backend/0.2.0" }).tag).toBe("backend-v0.2.0");
        expect(releasePlan({ ...env, event: "workflow_dispatch", version: "1.0.0", component: "backend" }).component).toBe("backend");
    });
    test("invalid, prerelease and shell-like branch versions are rejected", () => {
        for (const version of ["01.0.0", "1.0", "1.0.0-rc.1", "1.0.0;echo nope", "1.0.0/other", "9007199254740992.0.0"]) {
            expect(() => releasePlan({ event: "push", repository: "a/b", branch: `release/${version}` })).toThrow();
        }
        expect(compareVersions("0.10.0", "0.9.0")).toBe(1);
    });
});

test("backend-only releases do not hide or trigger plugin updates", () => {
    const releases = [backend("0.12.0"), full("0.10.0"), full("0.9.0")];
    expect(availablePluginUpdate(releases, "0.9.0")).toEqual({ channel: "stable", id: "0.10.0" });
    expect(backendUpdate(releases)?.version).toBe("0.12.0");
    expect(availablePluginUpdate([backend("0.12.0")], "0.9.0")).toBeUndefined();
});

test("only stable, uploaded component assets qualify, never a downgrade", () => {
    const releases = [full("0.1.0"), full("0.0.9"), release("v9.0.0", ["dass-equicord-9.0.0.zip", "backend-image.json"], { draft: true }),
        release("v8.0.0", ["dass-equicord-8.0.0.zip", "backend-image.json"], { prerelease: true }),
        release("v7.0.0", []), release("v6.0.0-rc.1", ["backend-image.json"]), null];
    expect(availablePluginUpdate(releases, "0.1.0")).toBeUndefined();
    expect(backendUpdate(releases)).toBeUndefined();
    expect(isNewerRelease("0.10.0", "0.9.0")).toBe(true);
    expect(isNewerRelease("1.0.0", "0.1.0-dev")).toBe(true);
    expect(backendUpdate([backend("1.0.0")], "0.1.0-dev")).toBeUndefined();
});

test("managed stable installs only offer releases with both signed assets", () => {
    const manifest = "dass-client-0.2.0.manifest.json";
    const bundle = "dass-client-0.2.0.json.gz";
    expect(availablePluginUpdate([full("0.3.0"), release("v0.2.0", [manifest])], "0.1.0", true)).toBeUndefined();
    expect(availablePluginUpdate([full("0.3.0"), release("v0.2.0", [manifest, bundle])], "0.1.0", true)).toEqual({ channel: "stable", id: "0.2.0" });
});

test("Pre-release is opt-in, orders SemVer suffixes, and can graduate to Stable", () => {
    const preview = (version: string, extra = {}) => release(`v${version}`,
        [`dass-client-${version}.manifest.json`, `dass-client-${version}.json.gz`, `dass-equicord-${version}.zip`],
        { prerelease: true, ...extra });
    const releases = [full("0.2.0"), preview("0.3.0-rc.10"), preview("0.3.0-rc.2"), preview("0.3.0-rc.01"),
        preview("0.4.0-beta.1", { draft: true }), preview("0.5.0-beta.1", { prerelease: false })];
    expect(availablePluginUpdate(releases, "0.2.0")).toBeUndefined();
    expect(availablePluginUpdate(releases, "0.3.0-rc.2", true, "prerelease")).toEqual({ channel: "prerelease", id: "0.3.0-rc.10" });
    expect(availablePluginUpdate(releases, "0.2.0", false, "prerelease")).toEqual({ channel: "prerelease", id: "0.3.0-rc.10" });
    expect(availablePluginUpdate([...releases, full("0.3.0")], "0.3.0-rc.10")).toEqual({ channel: "stable", id: "0.3.0" });
    expect(availablePluginUpdate([...releases, full("0.3.0")], "0.3.0-rc.10", false, "prerelease")).toEqual({ channel: "stable", id: "0.3.0" });
    expect(availablePluginUpdate([preview("1.0.0")], "0.3.0", false, "prerelease")).toEqual({ channel: "prerelease", id: "1.0.0" });
    expect(availablePluginUpdate(releases, "0.3.0", true, "prerelease")).toBeUndefined();
    expect(isNewerRelease("0.3.0-beta", "0.3.0-10")).toBe(true);
    expect(isNewerRelease("0.3.0-rc.1", "0.3.0-rc")).toBe(true);
});

test("download destinations are reconstructed, never taken from remote URLs", () => {
    expect(pluginReleaseUrl("0.2.0")).toBe("https://github.com/alkalines/DASS/releases/tag/v0.2.0");
    expect(pluginReleaseUrl("../../evil")).toBeUndefined();
    expect(backendUpdate([backend("0.2.0")])?.url).toBe("https://github.com/alkalines/DASS/releases/tag/backend-v0.2.0");
});

test("native release fetch omits credentials, refuses redirects and bounds response size", async () => {
    let options: RequestInit | undefined;
    const mockFetch = (async (url, init) => {
        expect(String(url)).toBe("https://api.github.com/repos/alkalines/DASS/releases?per_page=100");
        options = init;
        return Response.json([full("0.2.0")]);
    }) as typeof fetch;
    expect(await fetchPluginUpdate("0.1.0", new AbortController().signal, mockFetch)).toEqual({ channel: "stable", id: "0.2.0" });
    expect(options?.credentials).toBe("omit");
    expect(options?.redirect).toBe("error");
    const oversized = (async () => new Response(" ".repeat(2_097_153))) as typeof fetch;
    expect(await fetchPluginUpdate("0.1.0", new AbortController().signal, oversized)).toBeUndefined();
    const unavailable = (async () => new Response("rate limited", { status: 403 })) as typeof fetch;
    await expect(fetchPluginUpdate("0.1.0", new AbortController().signal, unavailable)).rejects.toThrow("HTTP 403");
});

test("workflow has no schedule, pins actions and keeps image publication behind client validation", () => {
    const workflow = Bun.YAML.parse(readFileSync(new URL("../../.github/workflows/release.yml", import.meta.url), "utf8")) as any;
    expect(workflow.on.schedule).toBeUndefined();
    expect(workflow.on.push.branches).toEqual(["release/backend/**"]);
    expect(workflow.permissions).toEqual({ contents: "read" });
    // Backend-only releases: clients are built by the one-command installer, so
    // the workflow never builds a client bundle or signed update assets. It
    // still runs the full client-side test suites before publishing.
    expect(workflow.jobs.plugin).toBeUndefined();
    expect(workflow.jobs.publish.needs).toBe("plan");
    expect(workflow.jobs.publish.if).toBeUndefined();
    const planTestRun = workflow.jobs.plan.steps.find((step: any) => step.run?.includes("bun test"))?.run;
    expect(planTestRun).toContain("./tests/plugin");
    expect(planTestRun).toContain("./tests/installer");
    for (const job of Object.values(workflow.jobs) as any[]) {
        for (const step of job.steps) expect(step.run ?? "").not.toContain("build-plugin.mjs");
    }
    for (const job of Object.values(workflow.jobs) as any[]) {
        for (const step of job.steps) if (step.uses) expect(step.uses).toMatch(/@[a-f0-9]{40}$/);
    }
    const image = workflow.jobs.publish.steps.find((step: any) => step.id === "image");
    expect(image.with.target).toBe("runtime");
    expect(image.with.platforms).toBe("linux/amd64");
    expect(image.with["build-args"]).toContain("DASS_RELEASE_VERSION=");
});

test("every release publishes a version-suffixed Wings image before release creation", () => {
    const workflow = Bun.YAML.parse(readFileSync(new URL("../../.github/workflows/release.yml", import.meta.url), "utf8")) as any;
    const steps = workflow.jobs.publish.steps;
    const image = steps.find((step: any) => step.id === "image");
    const pterodactyl = steps.find((step: any) => step.id === "pterodactyl");
    expect(pterodactyl.if).toBeUndefined();
    expect(pterodactyl.with.target).toBe("pterodactyl");
    expect(pterodactyl.with.tags).toBe("${{ needs.plan.outputs.image }}:${{ needs.plan.outputs.version }}-pterodactyl");
    expect(pterodactyl.with.platforms).toBe("linux/amd64");
    expect(pterodactyl.with.push).toBe(true);
    expect(pterodactyl.with["build-args"]).toBe(image.with["build-args"]);
    expect(pterodactyl.with.provenance).toBe("mode=max");
    expect(pterodactyl.with.sbom).toBe(true);
    expect(pterodactyl.with["cache-to"]).not.toBe(image.with["cache-to"]);
    const publication = steps.find((step: any) => step.run?.includes("gh release create"));
    expect(steps.indexOf(pterodactyl)).toBeLessThan(steps.indexOf(publication));
    expect(publication.env.PTERODACTYL_DIGEST).toBe("${{ steps.pterodactyl.outputs.digest }}");
    expect(publication.run).toContain("artifacts/pterodactyl-image.json");
    const aliases = steps.find((step: any) => step.run?.includes("imagetools create"));
    expect(aliases.env.DIGEST).toBe("${{ steps.image.outputs.digest }}");
    const pterodactylAlias = steps.find((step: any) => step.run?.includes('--tag "$IMAGE:pterodactyl"'));
    expect(pterodactylAlias.env.DIGEST).toBe("${{ steps.pterodactyl.outputs.digest }}");
    expect(pterodactylAlias.run).toContain('--prefer-index=false');
    expect(pterodactylAlias.run).toContain('"$IMAGE@$DIGEST"');
    expect(steps.indexOf(pterodactylAlias)).toBeGreaterThan(steps.indexOf(publication));
    expect(workflow.jobs.plan.steps.some((step: any) => step.run?.includes("./tests/pterodactyl"))).toBe(true);
});

test("notification teardown suppresses late results and repeated versions", async () => {
    const notifications: { title: string; onClick: () => void; }[] = [];
    type Candidate = { channel: "stable"; id: string; };
    let resolveUpdate: (result: { update: Candidate; }) => void = () => {};
    let cancelled = 0;
    let opened: string | undefined;
    const native = {
        checkClientUpdate: () => new Promise<{ update: Candidate; }>(resolve => { resolveUpdate = resolve; }),
        cancelClientUpdateCheck: async () => { cancelled++; }
    };
    const source = readFileSync(new URL("../../plugins/dass/updateNotifications.ts", import.meta.url), "utf8")
        .replace(/^import .*;\n/gm, "").replace("export function", "function");
    const context = { VencordNative: { pluginHelpers: { DASS: native } }, showNotification: (value: typeof notifications[number]) => { notifications.push(value); },
        setTimeout, clearTimeout, start: undefined as unknown as (channel: "auto", open: (update: Candidate) => void) => () => void };
    runInNewContext(new Bun.Transpiler({ loader: "ts" }).transformSync(source) + "\nglobalThis.start = startUpdateNotifications;", context);
    const start = () => context.start("auto", update => { opened = update.id; });
    const result = { update: { channel: "stable", id: "0.2.0" } } as const;
    const stopped = start();
    stopped();
    resolveUpdate(result);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(notifications).toHaveLength(0);
    expect(cancelled).toBe(1);
    const stop = start();
    resolveUpdate(result);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(notifications).toHaveLength(1);
    notifications[0].onClick();
    expect(opened).toBe("0.2.0");
    stop();
    const stopAgain = start();
    resolveUpdate(result);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(notifications).toHaveLength(1);
    stopAgain();
});

test("admin update notice uses the authenticated local version; the GitHub check is credential-free and server-side", async () => {
    // The version still comes from the authenticated /admin/api/version
    // (via the dass-web admin client); GitHub is now queried by the
    // dass-web server route, so no browser credential or CSP allowance
    // is involved at all.
    const noticeSource = readFileSync(new URL("../../apps/web/src/components/updateNotice.tsx", import.meta.url), "utf8");
    expect(noticeSource).toContain("getVersion(adminFetch)");
    expect(noticeSource).toContain("/api/update-check?version=");
    expect(noticeSource).toContain('credentials: "omit"');
    expect(noticeSource).not.toContain("https://api.github.com");

    const calls: { url: string; options: RequestInit; }[] = [];
    const update = await fetchBackendUpdate("0.1.0", (async (url: string, options: RequestInit) => {
        calls.push({ url, options });
        return Response.json([backend("0.2.0")]);
    }) as unknown as typeof fetch);
    expect(calls[0].url).toBe("https://api.github.com/repos/alkalines/DASS/releases?per_page=100");
    expect(calls[0].options.credentials).toBeUndefined();
    expect(update?.version).toBe("0.2.0");
    expect(update?.url).toBe("https://github.com/alkalines/DASS/releases/tag/backend-v0.2.0");
});
