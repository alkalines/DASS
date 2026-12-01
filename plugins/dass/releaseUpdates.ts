/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { RELEASE_REPOSITORY } from "./releaseInfo";

const MAX_RELEASE_BYTES = 2_097_152;
const NUMERIC_IDENTIFIER = /^\d+$/;
export type ReleaseChannel = "stable" | "prerelease";
export type ReleaseUpdate = { channel: ReleaseChannel; id: string; };

function releaseVersion(value: string) {
    if (value.length > 64) return;
    const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/.exec(value);
    if (!match || match[0] !== value) return;
    const core = match.slice(1, 4).map(Number);
    const identifiers = match[4]?.split(".") ?? [];
    if (!core.every(Number.isSafeInteger) || identifiers.some(id => /^0\d+$/.test(id))) return;
    return { core, identifiers };
}

export function releaseChannel(version: string): ReleaseChannel | undefined {
    const parsed = releaseVersion(version);
    if (parsed) return parsed.identifiers.length ? "prerelease" : "stable";
}

export function isNewerRelease(candidate: string, current: string): boolean {
    const next = releaseVersion(candidate);
    const previous = releaseVersion(current);
    if (!next || !previous) return false;
    for (let i = 0; i < 3; i++) {
        if (next.core[i] !== previous.core[i]) return next.core[i] > previous.core[i];
    }
    if (!next.identifiers.length || !previous.identifiers.length) {
        return next.identifiers.length < previous.identifiers.length;
    }
    for (let i = 0; i < Math.min(next.identifiers.length, previous.identifiers.length); i++) {
        const left = next.identifiers[i];
        const right = previous.identifiers[i];
        if (left === right) continue;
        const leftNumeric = NUMERIC_IDENTIFIER.test(left);
        const rightNumeric = NUMERIC_IDENTIFIER.test(right);
        if (leftNumeric !== rightNumeric) return rightNumeric;
        if (leftNumeric && left.length !== right.length) return left.length > right.length;
        return left > right;
    }
    return next.identifiers.length > previous.identifiers.length;
}

export function pluginReleaseUrl(version: string): string | undefined {
    if (releaseChannel(version)) return `https://github.com/${RELEASE_REPOSITORY}/releases/tag/v${version}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function availablePluginUpdate(releases: unknown, current: string, signed = false, channel: ReleaseChannel = "stable"): ReleaseUpdate | undefined {
    if (!Array.isArray(releases) || releases.length > 100) return;
    let newest: ReleaseUpdate | undefined;
    for (const release of releases) {
        if (!isRecord(release) || release.draft !== false || typeof release.prerelease !== "boolean" || typeof release.tag_name !== "string") continue;
        const version = release.tag_name.startsWith("v") ? release.tag_name.slice(1) : "";
        const kind = releaseChannel(version);
        if (!kind || (release.prerelease ? channel === "stable" : kind !== "stable")) continue;
        if (!isNewerRelease(version, newest?.id ?? current) || !Array.isArray(release.assets)) continue;
        const names = signed
            ? [`dass-client-${version}.manifest.json`, `dass-client-${version}.json.gz`]
            : [`dass-equicord-${version}.zip`];
        const assets: unknown[] = release.assets;
        if (names.every(name => assets.some(asset => isRecord(asset) && asset.name === name && asset.state === "uploaded"))) {
            newest = { channel: release.prerelease ? "prerelease" : "stable", id: version };
        }
    }
    return newest;
}

export async function fetchPluginUpdate(current: string, signal: AbortSignal, fetchImpl: typeof fetch = fetch, signed = false, channel: ReleaseChannel = "stable"): Promise<ReleaseUpdate | undefined> {
    if (!releaseChannel(current)) return;
    const response = await fetchImpl(`https://api.github.com/repos/${RELEASE_REPOSITORY}/releases?per_page=100`, {
        signal, redirect: "error", credentials: "omit", headers: { Accept: "application/vnd.github+json", "User-Agent": "DASS-update-check" }
    });
    if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw new Error(`GitHub returned HTTP ${response.status}.`);
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let size = 0;
    let text = "";
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > MAX_RELEASE_BYTES) return;
            text += decoder.decode(value, { stream: true });
        }
        return availablePluginUpdate(JSON.parse(text + decoder.decode()), current, signed, channel);
    } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
    }
}
