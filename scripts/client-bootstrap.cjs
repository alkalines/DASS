// SPDX-License-Identifier: GPL-3.0-or-later
const fs = require("node:fs");
const { join } = require("node:path");
const { randomUUID } = require("node:crypto");

const bridgeKey = Symbol.for("dass.clientUpdate.v1");
const runtimeFiles = ["preload.js", "renderer.js", "renderer.css"];
const entryFiles = { desktop: "patcher.js", equibop: "main.js" };
const slotName = /^(?:initial|[0-9a-f-]{36})$/;

function lockStore(store) {
    const ownLock = join(store, `client-${process.pid}.lock`);
    fs.writeFileSync(ownLock, "", { flag: "wx", mode: 0o600 });
    const unlock = () => fs.rmSync(ownLock, { force: true });
    try {
        for (const file of fs.readdirSync(store)) {
            const other = /^client-(\d+)\.lock$/.exec(file);
            if (!other || Number(other[1]) === process.pid) continue;
            try {
                process.kill(Number(other[1]), 0);
            } catch (error) {
                if (error.code !== "ESRCH") throw error;
                fs.rmSync(join(store, file), { force: true });
                continue;
            }
            throw new Error("Open each Discord installation with its own managed DASS directory.");
        }
    } catch (error) {
        unlock();
        throw error;
    }
    process.once("exit", unlock);
}

function replaceFile(path, contents) {
    const temporary = `${path}.${randomUUID()}.tmp`;
    try {
        fs.writeFileSync(temporary, contents, { flag: "wx", mode: 0o600, flush: true });
        fs.renameSync(temporary, path);
    } finally {
        fs.rmSync(temporary, { force: true });
    }
}

function boot(directory, target) {
    const store = join(directory, ".dass");
    lockStore(store);
    const statePath = join(store, "state.json");
    const readState = () => {
        const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
        if (!slotName.test(state.active) || [state.previous, state.pending, state.trial].some(
            slot => slot !== undefined && !slotName.test(slot)
        )) throw new Error("Invalid DASS update state.");
        return state;
    };
    const save = state => replaceFile(statePath, JSON.stringify(state));
    let state = readState();
    if (state.trial) {
        // The previous process exited without reaching Equicord renderer startup.
        state = { active: state.active, previous: state.previous, rolledBack: true };
        save(state);
    }
    const slot = state.pending ?? state.active;
    if (state.pending) {
        state.trial = slot;
        delete state.pending;
        save(state);
    }

    function loadFiles(selected) {
        const source = join(store, selected);
        for (const file of runtimeFiles) replaceFile(join(directory, file), fs.readFileSync(join(source, file)));
        replaceFile(join(directory, "dass-payload.cjs"), fs.readFileSync(join(source, entryFiles[target])));
    }

    let loaded = slot;
    try {
        loadFiles(slot);
    } catch (error) {
        if (!state.trial) throw error;
        loaded = state.active;
        loadFiles(loaded);
        save({ active: loaded, previous: state.previous, rolledBack: true });
    }

    function prune(state) {
        const keep = [state.active, state.previous, state.pending, state.trial];
        for (const entry of fs.readdirSync(store, { withFileTypes: true })) {
            if (entry.isDirectory() && slotName.test(entry.name) && !keep.includes(entry.name)) {
                try { fs.rmSync(join(store, entry.name), { recursive: true, force: true }); } catch (error) {
                    console.warn("[DASS] Could not clean up a retired client build.", error.code);
                }
            }
        }
    }

    prune(readState());
    globalThis[bridgeKey] = Object.freeze({
        target,
        publicKey: fs.existsSync(join(store, "release-key.pem")) ? fs.readFileSync(join(store, "release-key.pem"), "utf8") : "",
        status() {
            const current = readState();
            return { pending: !!current.pending, canRollback: !!current.previous, rolledBack: !!current.rolledBack };
        },
        stage(files) {
            const current = readState();
            if (current.trial || current.pending || current.active !== loaded) throw new Error("Restart before staging another update.");
            const id = randomUUID();
            const folder = join(store, id);
            fs.mkdirSync(folder, { mode: 0o700 });
            try {
                for (const file of [...runtimeFiles, entryFiles[target]]) {
                    fs.writeFileSync(join(folder, file), files[file], { flag: "wx", flush: true });
                }
                save({ ...current, pending: id, rolledBack: false });
            } catch (error) {
                fs.rmSync(folder, { recursive: true, force: true });
                throw error;
            }
        },
        rollback() {
            const current = readState();
            if (!current.previous || current.trial || current.pending || current.active !== loaded) return false;
            save({ ...current, pending: current.previous });
            return true;
        },
        confirm() {
            const current = readState();
            if (current.trial !== loaded) return;
            const next = { active: loaded, previous: current.active };
            save(next);
            prune(next);
        }
    });
    // Both hosts read companion assets by this fixed directory. Keeping the
    // desktop patcher path fixed also preserves Equicord's host-update hook.
    require(join(directory, "dass-payload.cjs"));
}

module.exports = { boot, entryFiles, runtimeFiles };
