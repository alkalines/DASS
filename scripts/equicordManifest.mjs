export function adaptEquicordManifest(contents, workspaceContents) {
    const manifest = JSON.parse(contents);
    // Upstream now quotes only some catalog versions, and later sections
    // (overrides, patchedDependencies) reuse the same indentation, so parse
    // only the catalog block and accept quoted or bare version values.
    const workspaceLines = workspaceContents.split(/\r?\n/);
    const catalogStart = workspaceLines.findIndex(line => line.trim() === "catalog:");
    const catalogLines = [];
    if (catalogStart >= 0) {
        for (const line of workspaceLines.slice(catalogStart + 1)) {
            if (/^\S/.test(line)) break;
            catalogLines.push(line);
        }
    }
    const catalog = Object.fromEntries(catalogLines.flatMap(line => {
        const entry = line.match(/^ {4}"([^"]+)":\s*"?([^"\s]+)"?\s*$/);
        return entry ? [[entry[1], entry[2]]] : [];
    }));
    manifest.workspaces = { packages: ["packages/discord-types"], catalog };
    for (const section of [manifest.dependencies, manifest.devDependencies]) {
        for (const [name, version] of Object.entries(section)) {
            if (version !== "catalog:") continue;
            if (!catalog[name]) throw new Error(`Missing pinned catalog version for ${name}.`);
            section[name] = catalog[name];
        }
    }
    if (!["link:packages/discord-types", "file:packages/discord-types"].includes(manifest.devDependencies?.["@vencord/discord-types"])) {
        throw new Error("Pinned local-types dependency did not match.");
    }
    // Upstream removed zip-local (the web build now zips with fflate, already
    // a dependency). Accept its absence; if it returns, pin it exactly and
    // drop it again, since this adapter never builds the web packager.
    const zipLocal = manifest.devDependencies["zip-local"];
    if (zipLocal !== undefined && zipLocal !== "^0.3.5") {
        throw new Error("Pinned web-only zip-local dependency did not match.");
    }

    manifest.devDependencies["@vencord/discord-types"] = "file:packages/discord-types";
    delete manifest.devDependencies["zip-local"];
    manifest.overrides = { ...manifest.overrides, dompurify: "3.4.17", moment: "2.31.0" };
    return JSON.stringify(manifest, null, 4) + "\n";
}
