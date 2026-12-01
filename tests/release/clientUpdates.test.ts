import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BUILD_FILES, unpackReleaseBundle, verifyReleaseManifest } from "../../plugins/dass/signedUpdate";

function fixture() {
    const root = mkdtempSync(join(tmpdir(), "dass-client-test-"));
    const dist = join(root, "dist");
    const managed = join(root, "managed");
    mkdirSync(dist);
    for (const [target, files] of Object.entries(BUILD_FILES)) {
        mkdirSync(join(dist, target));
        for (const file of files) writeFileSync(join(dist, target, file), file === files[0] ? "console.log('initial');" : `initial ${file}`);
    }
    return { root, dist, managed };
}

function node(args: string[], env = process.env) {
    const result = spawnSync("node", args, { env, encoding: "utf8" });
    if (result.status !== 0) throw new Error(result.stderr || String(result.error));
    return result.stdout.trim();
}

test.each(["1.2.3", "1.2.4-rc.1"])("published %s metadata and payload verify for both targets and reject tampering", version => {
    const { root, dist } = fixture();
    try {
        const keys = generateKeyPairSync("ed25519");
        const pem = keys.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
        node(["scripts/package-client-update.mjs", version, "a".repeat(40), dist, root], { ...process.env, DASS_RELEASE_SIGNING_KEY: pem });
        const publicKey = readFileSync(join(dist, "DASS-release-key.pem"), "utf8");
        const envelope = readFileSync(join(root, `dass-client-${version}.manifest.json`));
        const bundle = readFileSync(join(root, `dass-client-${version}.json.gz`));
        const manifest = verifyReleaseManifest(envelope, publicKey, version);
        expect(unpackReleaseBundle(bundle, manifest, "desktop")["patcher.js"]).toContain("initial");
        expect(unpackReleaseBundle(bundle, manifest, "equibop")["main.js"]).toContain("initial");
        expect(() => verifyReleaseManifest(envelope, publicKey, "1.2.4")).toThrow("Invalid signed release manifest");
        const changed = Buffer.from(bundle);
        changed[0] ^= 1;
        expect(() => unpackReleaseBundle(changed, manifest, "equibop")).toThrow("verification failed");
        const badKey = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" }).toString();
        expect(() => verifyReleaseManifest(envelope, badKey, version)).toThrow("signature verification failed");
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("both host entry points stage updates, recover an unconfirmed boot, and restore a previous build", () => {
    const { root, dist, managed } = fixture();
    try {
        node(["scripts/setup-client-updates.mjs", dist, managed]);
        for (const [target, files] of Object.entries(BUILD_FILES)) {
            const directory = join(managed, target);
            const entry = join(directory, files[0]);
            const build = Object.fromEntries(files.map((file, index) => [file, index === 0 ? "console.log('update');" : `update ${file}`]));
            function launch(operation = "") {
                return node(["-e", `require(${JSON.stringify(entry)}); const bridge = globalThis[Symbol.for("dass.clientUpdate.v1")]; ${operation}`]);
            }
            expect(launch(`bridge.stage(${JSON.stringify(build)});`)).toBe("initial");
            expect(readFileSync(join(directory, "renderer.js"), "utf8")).toBe("initial renderer.js");
            expect(launch()).toBe("update");
            expect(launch("console.log(bridge.status().rolledBack);")).toBe("initial\ntrue");
            expect(readFileSync(join(directory, "renderer.js"), "utf8")).toBe("initial renderer.js");
            launch(`bridge.stage(${JSON.stringify(build)});`);
            expect(launch("bridge.confirm();")).toBe("update");
            expect(launch("console.log(bridge.rollback());")).toBe("update\ntrue");
            expect(launch("bridge.confirm();")).toBe("initial");
            expect(launch()).toBe("initial");
        }
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});
