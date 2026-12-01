// SPDX-License-Identifier: GPL-3.0-or-later
import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { validateClientVersion } from "./release-plan.mjs";

const [version, commit, dist, output] = process.argv.slice(2);
validateClientVersion(version);
if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error("Expected the full DASS build commit.");
if (!process.env.DASS_RELEASE_SIGNING_KEY) throw new Error("Configure the DASS_RELEASE_SIGNING_KEY repository secret for full releases.");
const privateKey = createPrivateKey(process.env.DASS_RELEASE_SIGNING_KEY);
if (privateKey.asymmetricKeyType !== "ed25519") throw new Error("Expected an Ed25519 signing key.");
const publicKey = createPublicKey(privateKey).export({ type: "spki", format: "pem" });
const { entryFiles, runtimeFiles } = createRequire(import.meta.url)("./client-bootstrap.cjs");
const files = Object.fromEntries(Object.entries(entryFiles).map(([target, entry]) => [target,
    Object.fromEntries([...runtimeFiles, entry].map(file => [file, readFileSync(join(dist, target, file), "utf8")]))
]));
const contents = Buffer.from(JSON.stringify(files));
if (contents.length > 16 * 1024 * 1024) throw new Error("Client bundle exceeds the updater's size limit.");
const bundle = gzipSync(contents);
const manifest = Buffer.from(JSON.stringify({
    schema: 1, version, commit, size: bundle.byteLength, sha256: createHash("sha256").update(bundle).digest("hex")
}));
writeFileSync(join(output, `dass-client-${version}.json.gz`), bundle);
writeFileSync(join(output, `dass-client-${version}.manifest.json`), JSON.stringify({
    manifest: manifest.toString("base64"), signature: sign(null, manifest, privateKey).toString("base64")
}));
writeFileSync(join(dist, "DASS-release-key.pem"), publicKey);
