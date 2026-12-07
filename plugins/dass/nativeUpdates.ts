/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BrowserWindow, dialog, type IpcMainInvokeEvent } from "electron";

import { DASS_COMMIT, DASS_DEV_BRANCH, DASS_RELEASE_BUILD, DASS_VERSION, RELEASE_REPOSITORY } from "./releaseInfo";
import { availablePluginUpdate, fetchPluginUpdate, type ReleaseChannel, releaseChannel, type ReleaseUpdate } from "./releaseUpdates";
import { BUILD_FILES, type BuildTarget, object, releaseFiles, unpackReleaseBundle, verifyReleaseManifest } from "./signedUpdate";

export type Channel = "auto" | ReleaseChannel | "dev";
export type Update = ReleaseUpdate | { channel: "dev"; id: string; };
type UpdateState = { pending: boolean; canRollback: boolean; rolledBack: boolean; };
interface Bootstrap {
    target: BuildTarget;
    publicKey: string;
    status(): UpdateState;
    stage(files: Record<string, string>): void;
    rollback(): boolean;
    confirm(): void;
}

const BRIDGE = Symbol.for("dass.clientUpdate.v1");
const SHA = /^[a-f0-9]{40}$/;
const GITHUB = `https://github.com/${RELEASE_REPOSITORY}`;
const API = `https://api.github.com/repos/${RELEASE_REPOSITORY}`;
const installedRelease = DASS_RELEASE_BUILD ? DASS_VERSION : "0.0.0";

// The branch the Dev channel tracks: the one embedded at build time
// (main for normal builds, the installer's --branch selection otherwise),
// falling back to main for builds that embed none.
function devBranchName(): string {
    return /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(DASS_DEV_BRANCH) && !DASS_DEV_BRANCH.includes("..")
        ? DASS_DEV_BRANCH
        : "main";
}

function devBranchRef(): string {
    return `refs/heads/${devBranchName()}`;
}

function devBranchUrlPath(): string {
    return devBranchName().split("/").map(part => encodeURIComponent(part)).join("/");
}
let backgroundRequest: AbortController | undefined;
let installing = false;

function bootstrap(): Bootstrap | undefined {
    return (globalThis as typeof globalThis & { [BRIDGE]?: Bootstrap; })[BRIDGE];
}

function trustedWindow(event: IpcMainInvokeEvent) {
    const frame = event.senderFrame;
    if (!frame || frame.parent || !URL.canParse(frame.url)) return;
    const { origin } = new URL(frame.url);
    if (!["https://discord.com", "https://ptb.discord.com", "https://canary.discord.com"].includes(origin)) return;
    return BrowserWindow.fromWebContents(event.sender) ?? undefined;
}

function chosenChannel(value: unknown): Update["channel"] | undefined {
    if (value === "stable" || value === "prerelease" || value === "dev") return value;
    if (value === "auto") return DASS_DEV_BRANCH ? "dev" : "stable";
}

async function download(url: string, maxBytes: number, signal: AbortSignal, redirectAssets = false) {
    for (let redirects = 0; redirects <= 3; redirects++) {
        const response = await fetch(url, {
            redirect: "manual", credentials: "omit", signal, headers: { "User-Agent": "DASS-client-updater" }
        });
        if (redirectAssets && [301, 302, 303, 307, 308].includes(response.status)) {
            await response.body?.cancel();
            const next = new URL(response.headers.get("location") ?? "", url);
            if (next.origin !== "https://release-assets.githubusercontent.com") throw new Error("Unexpected download redirect.");
            url = next.href;
            continue;
        }
        if (!response.ok || !response.body) {
            await response.body?.cancel();
            throw new Error(`GitHub returned HTTP ${response.status}.`);
        }
        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let size = 0;
        try {
            while (true) {
                const { value, done } = await reader.read();
                if (done) return Buffer.concat(chunks, size);
                size += value.byteLength;
                if (size > maxBytes) throw new Error("The download exceeds the updater size limit.");
                chunks.push(value);
            }
        } finally {
            await reader.cancel().catch(() => {});
            reader.releaseLock();
        }
    }
    throw new Error("Too many GitHub download redirects.");
}

async function devHead(signal: AbortSignal) {
    const response = object(JSON.parse((await download(`${API}/git/ref/heads/${devBranchUrlPath()}`, 64 * 1024, signal)).toString("utf8")));
    const { sha } = object(response.object);
    if (response.ref !== devBranchRef() || typeof sha !== "string" || !SHA.test(sha)) throw new Error("Invalid dev branch response.");
    return sha;
}

export function clientUpdateStatus(_: IpcMainInvokeEvent) {
    const managed = bootstrap();
    return {
        version: DASS_VERSION, commit: DASS_COMMIT, branch: DASS_DEV_BRANCH, managed: !!managed,
        stableReady: !!managed?.publicKey, ...managed?.status()
    };
}

export async function checkClientUpdate(_: IpcMainInvokeEvent, preference: unknown, background = false): Promise<{ update?: Update; error?: string; }> {
    const channel = chosenChannel(preference);
    if (!channel) return { error: "Invalid update channel." };
    const controller = new AbortController();
    if (background === true) {
        backgroundRequest?.abort();
        backgroundRequest = controller;
    }
    const timeout = setTimeout(() => controller.abort(), 10_000);
    try {
        if (channel === "dev") {
            const id = await devHead(controller.signal);
            return { update: id === DASS_COMMIT ? undefined : { channel, id } };
        }
        return { update: await fetchPluginUpdate(installedRelease, controller.signal, fetch, !!bootstrap()?.publicKey, channel) };
    } catch {
        return { error: "Could not check GitHub for updates. Try again later." };
    } finally {
        clearTimeout(timeout);
        if (backgroundRequest === controller) backgroundRequest = undefined;
    }
}

export function cancelClientUpdateCheck(_: IpcMainInvokeEvent) {
    backgroundRequest?.abort();
}

export function confirmClientBoot(event: IpcMainInvokeEvent) {
    if (trustedWindow(event)) bootstrap()?.confirm();
}

async function signedBuild(version: string, channel: ReleaseChannel, managed: Bootstrap) {
    if (!managed.publicKey) throw new Error("This signed update is unavailable.");
    const release = JSON.parse((await download(`${API}/releases/tags/v${version}`, 256 * 1024, AbortSignal.timeout(10_000))).toString("utf8"));
    const candidate = availablePluginUpdate([release], installedRelease, true, channel);
    if (candidate?.id !== version || candidate.channel !== channel) throw new Error("The release changed. Check for updates again.");
    const base = `${GITHUB}/releases/download/v${version}/dass-client-${version}`;
    const envelope = await download(`${base}.manifest.json`, 16 * 1024, AbortSignal.timeout(15_000), true);
    const manifest = verifyReleaseManifest(envelope, managed.publicKey, version);
    const bundle = await download(`${base}.json.gz`, manifest.size, AbortSignal.timeout(120_000), true);
    return unpackReleaseBundle(bundle, manifest, managed.target);
}

function runTool(tool: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<string> {
    return new Promise((resolve, reject) => {
        const child = spawn(tool, args, { cwd, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
        let output = "";
        const append = (chunk: Buffer) => { output = (output + chunk.toString()).slice(-9000); };
        child.stdout.on("data", append);
        child.stderr.on("data", append);
        child.on("error", error => reject(new Error(`${tool} could not start (${(error as NodeJS.ErrnoException).code ?? "unknown error"}). Check that Git, Node and Bun are on the app's PATH.`)));
        child.on("close", code => {
            if (code === 0) resolve(output.trim());
            else reject(new Error(`${tool} exited with status ${code ?? "unknown"}.\n${output.trim()}`));
        });
    });
}

async function devBuild(commit: string, target: BuildTarget) {
    if (!SHA.test(commit) || commit === DASS_COMMIT || commit !== await devHead(AbortSignal.timeout(10_000))) {
        throw new Error("The dev branch changed. Check for updates again.");
    }
    const directory = await mkdtemp(join(tmpdir(), "dass-dev-update-"));
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
        !/^(?:GIT_|DASS_RELEASE_|DASS_DEV_|NODE_OPTIONS$|NODE_PATH$|ELECTRON_RUN_AS_NODE$)/i.test(name)
    ));
    Object.assign(env, {
        GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null", DASS_DEV_UPDATE: devBranchName()
    });
    const git = (...args: string[]) => runTool("git", ["-c", "protocol.file.allow=never", "-c", "core.hooksPath=.git/no-hooks", ...args], directory, env);
    try {
        await git("init", "--quiet");
        await git("remote", "add", "origin", `${GITHUB}.git`);
        await git("fetch", "--no-tags", "--depth=1", "origin", devBranchRef());
        if (await git("rev-parse", "FETCH_HEAD") !== commit) throw new Error("The dev branch moved during download. Check again.");
        await git("checkout", "--quiet", "--detach", commit);
        await git("submodule", "update", "--init", "--recursive", "--depth=1");
        await runTool("bun", ["scripts/build-plugin.mjs"], directory, env);
        const files = await Promise.all(BUILD_FILES[target].map(async file =>
            [file, await readFile(join(directory, "build", "Equicord", "dist", target, file), "utf8")] as const
        ));
        const result = releaseFiles(Object.fromEntries(files), target);
        if (!result[BUILD_FILES[target][0]].includes(commit) || !result["renderer.js"].includes("confirmClientBoot")) {
            throw new Error("This revision did not produce a build compatible with managed updates.");
        }
        return result;
    } finally {
        await rm(directory, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    }
}

export async function stageClientUpdate(event: IpcMainInvokeEvent, channel: unknown, id: unknown): Promise<{ ok: boolean; error?: string; }> {
    const managed = bootstrap();
    const window = trustedWindow(event);
    if (!managed || !window) return { ok: false, error: "This client does not have a managed DASS installation." };
    if ((channel !== "stable" && channel !== "prerelease" && channel !== "dev") || typeof id !== "string"
        || (channel === "dev" ? !SHA.test(id) : !releaseChannel(id))) {
        return { ok: false, error: "Invalid update selection." };
    }
    if (installing || managed.status().pending) return { ok: false, error: "An update is already running or staged." };
    installing = true;
    try {
        const action = channel === "dev" ? "Build update" : "Download update";
        const { response } = await dialog.showMessageBox(window, {
            type: "question", buttons: [action, "Cancel"], defaultId: 1, cancelId: 1, message: `${action} for DASS?`,
            detail: channel === "dev"
                ? `Build ${id.slice(0, 12)} from the official DASS ${devBranchName()} branch using local Git, Node and Bun.`
                : `Download signed DASS version ${id} from GitHub.`
        });
        if (response !== 0) return { ok: false };
        const files = channel === "dev" ? await devBuild(id, managed.target) : await signedBuild(id, channel, managed);
        managed.stage(files);
        return { ok: true };
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : "The update failed." };
    } finally {
        installing = false;
    }
}

export function stageClientRollback(event: IpcMainInvokeEvent) {
    if (!trustedWindow(event) || installing) return false;
    return bootstrap()?.rollback() ?? false;
}
