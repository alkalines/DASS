// SPDX-License-Identifier: GPL-3.0-or-later
import { createPublicKey } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const [sourceArgument, destinationArgument, keyArgument] = process.argv.slice(2);
if (!sourceArgument || !destinationArgument) {
    throw new Error("Usage: node setup-client-updates.mjs <built dist> <new managed directory> [release public key PEM]");
}

const source = resolve(sourceArgument);
const destination = resolve(destinationArgument);
const bootstrap = fileURLToPath(new URL("./client-bootstrap.cjs", import.meta.url));
const { entryFiles, runtimeFiles } = createRequire(import.meta.url)(bootstrap);
const keyPath = keyArgument ?? join(source, "DASS-release-key.pem");
const publicKey = keyArgument || existsSync(keyPath) ? readFileSync(keyPath, "utf8") : undefined;
if (publicKey && createPublicKey(publicKey).asymmetricKeyType !== "ed25519") throw new Error("Expected an Ed25519 public key.");

for (const [target, entry] of Object.entries(entryFiles)) {
    for (const file of [...runtimeFiles, entry]) readFileSync(join(source, target, file));
}
// Refuse to modify an existing install or a source directory.
mkdirSync(destination, { mode: 0o700 });
for (const [target, entry] of Object.entries(entryFiles)) {
    const folder = join(destination, target);
    const store = join(folder, ".dass");
    const initial = join(store, "initial");
    mkdirSync(initial, { recursive: true, mode: 0o700 });
    for (const file of [...runtimeFiles, entry]) copyFileSync(join(source, target, file), join(initial, file));
    copyFileSync(bootstrap, join(folder, "dass-bootstrap.cjs"));
    writeFileSync(join(folder, entry), `require("./dass-bootstrap.cjs").boot(__dirname, ${JSON.stringify(target)});\n`);
    writeFileSync(join(folder, "package.json"), JSON.stringify({ main: entry }));
    writeFileSync(join(store, "state.json"), JSON.stringify({ active: "initial" }));
    if (publicKey) writeFileSync(join(store, "release-key.pem"), publicKey);
}

console.log(`Equibop: select ${destination} as the custom Equicord directory.`);
console.log(`Discord Desktop: inject once using ${join(destination, "desktop")} as EQUICORD_DIRECTORY.`);
