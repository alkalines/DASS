/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { createHash, createPublicKey, verify } from "node:crypto";
import { gunzipSync } from "node:zlib";

export const MAX_BUNDLE_BYTES = 16 * 1024 * 1024;
export const BUILD_FILES = {
    desktop: ["patcher.js", "preload.js", "renderer.js", "renderer.css"],
    equibop: ["main.js", "preload.js", "renderer.js", "renderer.css"]
};
export type BuildTarget = keyof typeof BUILD_FILES;

export function object(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid update data.");
    return value as Record<string, unknown>;
}

export function releaseFiles(value: unknown, target: BuildTarget) {
    const files = object(value);
    if (Object.keys(files).length !== BUILD_FILES[target].length) throw new Error("Invalid update file list.");
    return Object.fromEntries(BUILD_FILES[target].map(file => {
        const contents = files[file];
        if (typeof contents !== "string" || !contents.length) throw new Error("An update file is missing.");
        return [file, contents];
    }));
}

export function verifyReleaseManifest(data: Buffer, publicKey: string, version: string) {
    const envelope = object(JSON.parse(data.toString("utf8")));
    if (typeof envelope.manifest !== "string" || typeof envelope.signature !== "string") throw new Error("Invalid release signature.");
    const manifestBytes = Buffer.from(envelope.manifest, "base64");
    const key = createPublicKey(publicKey);
    if (key.asymmetricKeyType !== "ed25519" || !verify(null, manifestBytes, key, Buffer.from(envelope.signature, "base64"))) {
        throw new Error("Release signature verification failed.");
    }
    const manifest = object(JSON.parse(manifestBytes.toString("utf8")));
    if (manifest.schema !== 1 || manifest.version !== version || typeof manifest.commit !== "string" || !/^[a-f0-9]{40}$/.test(manifest.commit)
        || typeof manifest.size !== "number" || !Number.isSafeInteger(manifest.size) || manifest.size <= 0 || manifest.size > MAX_BUNDLE_BYTES
        || typeof manifest.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(manifest.sha256)) {
        throw new Error("Invalid signed release manifest.");
    }
    return { size: manifest.size, sha256: manifest.sha256 };
}

export function unpackReleaseBundle(bundle: Buffer, manifest: { size: number; sha256: string; }, target: BuildTarget) {
    if (bundle.length !== manifest.size || createHash("sha256").update(bundle).digest("hex") !== manifest.sha256) {
        throw new Error("Release download verification failed.");
    }
    const unpacked = gunzipSync(bundle, { maxOutputLength: MAX_BUNDLE_BYTES });
    return releaseFiles(object(JSON.parse(unpacked.toString("utf8")))[target], target);
}
