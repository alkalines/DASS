// DASS one-command installer: shared core.
//
// This module is run by Bun from the updated checkout (see
// scripts/install.sh / scripts/install.ps1, which clone or fast-forward the
// repository and then hand off here). It is also runnable directly from a
// local checkout for development:
//
//   bun scripts/install.mjs --dir <checkout> [--target=equibop|discord-desktop]
//                           [--update|--no-update] [--dry-run]
//
// Direct runs never pull unless --update is passed; when the entrypoint
// bootstrapped the run it sets DASS_INSTALL_BOOTSTRAPPED=1 and this script
// validates (but never re-updates or deletes) the checkout it produced.
//
// The installer builds only through the existing pinned adapter
// (`bun scripts/build-plugin.mjs`), never installs Bun/Git/Node or a client,
// never prompts for credentials, and never claims GUI loading or capture was
// verified. Importing this module runs nothing (see the main guard below).

import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, posix as posixPath, resolve, win32 as win32Path } from "node:path";
import { fileURLToPath } from "node:url";

export const REPOSITORY_URL = "https://github.com/alkalines/DASS.git";
export const MINIMUM_BUN_VERSION = "1.3.0";
export const TESTED_BUN_VERSION = "1.4.5";
export const MINIMUM_NODE_MAJOR = 22;
export const DESKTOP_ENTRY_POINT = "patcher.js";
export const EQUIBOP_ENTRY_POINT = "main.js";

const TARGETS = ["auto", "equibop", "discord-desktop"];
const STATE_FILE_NAME = "state.json";

class InstallerError extends Error {
    constructor(message, exitCode = 1) {
        super(message);
        this.exitCode = exitCode;
    }
}

// ---------------------------------------------------------------------------
// Versions and prerequisite instructions
// ---------------------------------------------------------------------------

export function parseVersion(text) {
    const match = /(\d+)\.(\d+)\.(\d+)/.exec(String(text ?? ""));
    if (!match) return null;
    return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

export function parseNodeMajor(text) {
    const version = parseVersion(text) ?? (() => {
        const match = /v?(\d+)(?:\.|$)/.exec(String(text ?? "").trim());
        return match ? { major: Number(match[1]), minor: 0, patch: 0 } : null;
    })();
    return version?.major ?? null;
}

export function compareVersions(left, right) {
    for (const part of ["major", "minor", "patch"]) {
        if (left[part] !== right[part]) return left[part] < right[part] ? -1 : 1;
    }
    return 0;
}

export function isBunVersionSupported(text) {
    const version = parseVersion(text);
    return version !== null && compareVersions(version, parseVersion(MINIMUM_BUN_VERSION)) >= 0;
}

export function bunInstallInstructions(platform) {
    // Re-verified against https://bun.sh/docs/installation on 2026-12-07: the
    // bun.sh forms below are still served exactly as shown there (the docs
    // page also displays the newer bun.com domain for the same scripts).
    if (platform === "win32") return `powershell -c "irm bun.sh/install.ps1 | iex"`;
    return "curl -fsSL https://bun.sh/install | bash";
}

export function prerequisiteInstructions(tool, platform) {
    if (tool === "bun") {
        const command = bunInstallInstructions(platform);
        return platform === "win32"
            ? `Install Bun in PowerShell with: ${command} (requires Windows 10 1809 or newer; https://bun.sh/docs/installation)`
            : `Install Bun with: ${command} (on Linux you also need the unzip package, e.g. sudo apt install unzip; https://bun.sh/docs/installation)`;
    }
    if (tool === "git") {
        return platform === "win32"
            ? "Install Git for Windows from https://git-scm.com/download/win"
            : "Install Git with your distribution's package manager (for example sudo apt install git or sudo dnf install git), or from https://git-scm.com/download/linux";
    }
    if (tool === "node") {
        return platform === "win32"
            ? `Install Node.js ${MINIMUM_NODE_MAJOR} or newer from https://nodejs.org/en/download (or winget install OpenJS.NodeJS.LTS)`
            : `Install Node.js ${MINIMUM_NODE_MAJOR} or newer from https://nodejs.org/en/download or with your distribution's package manager`;
    }
    return "";
}

// ---------------------------------------------------------------------------
// Argument, directory, and target resolution
// ---------------------------------------------------------------------------

export const USAGE = `Usage: bun scripts/install.mjs [options]

One-command installation of Discord Alternative ScreenShare (DASS). The
normal entrypoints are scripts/install.sh (Linux) and scripts/install.ps1
(Windows); they clone or update the repository first and then run this
script from the updated checkout.

Options:
  --dir <path>              Checkout directory (default: ~/Documents/alkalines-DASS;
                            env DASS_INSTALL_DIR overrides the default)
  --target=<value>          auto | equibop | discord-desktop
                            (default auto: discord-desktop on Windows, equibop on
                            Linux; env DASS_INSTALL_TARGET)
  --branch <name>           Branch to clone/update (default: main;
                            env DASS_INSTALL_BRANCH)
  --update                  Direct runs only: fetch and fast-forward the checkout
                            (clone it first when absent) before building
  --no-update               Never fetch/pull; build the existing checkout as-is
  --dry-run                 Print the resolved plan and change nothing on disk
  --help                    Show this text

Environment:
  DASS_INSTALL_DIR          Default checkout directory when --dir is absent
  DASS_INSTALL_TARGET       Default target when --target is absent
  DASS_INSTALL_BRANCH       Default branch when --branch is absent
  DASS_INSTALL_BOOTSTRAPPED Set by the entrypoints; the checkout was already
                            cloned/updated, so it is validated but not re-updated

Cautious alternatives: download scripts/install.sh or scripts/install.ps1,
inspect it, and run the local file; or run this script directly from a local
checkout with an explicit --dir. Re-running the one-command entrypoint updates
the installed checkout itself (unless --no-update is passed).`;

export function parseInstallerArgs(argv) {
    const options = {
        dirFlag: undefined,
        targetFlag: undefined,
        branchFlag: undefined,
        update: false,
        noUpdate: false,
        dryRun: false,
        help: false
    };
    const args = [...argv];
    for (let index = 0; index < args.length; index += 1) {
        const argument = args[index];
        const [name, inlineValue] = argument.startsWith("--") ? argument.split(/=(.*)/s).slice(0, 2) : [argument, undefined];
        if (name === "--dir") {
            const value = inlineValue ?? args[++index];
            if (!value) throw new InstallerError("--dir requires a path value.");
            options.dirFlag = value;
        } else if (name === "--target") {
            const value = inlineValue ?? args[++index];
            if (!value) throw new InstallerError("--target requires a value (auto, equibop, or discord-desktop).");
            options.targetFlag = value;
        } else if (name === "--branch") {
            const value = inlineValue ?? args[++index];
            if (!value) throw new InstallerError("--branch requires a branch name.");
            options.branchFlag = value;
        } else if (argument === "--update" && inlineValue === undefined) {
            options.update = true;
        } else if (argument === "--no-update" && inlineValue === undefined) {
            options.noUpdate = true;
        } else if (argument === "--dry-run" && inlineValue === undefined) {
            options.dryRun = true;
        } else if ((argument === "--help" || argument === "-h") && inlineValue === undefined) {
            options.help = true;
        } else {
            throw new InstallerError(`Unknown argument: ${argument}. Run with --help for usage.`, 2);
        }
    }
    if (options.update && options.noUpdate) {
        throw new InstallerError("--update and --no-update cannot be used together.");
    }
    return options;
}

function pathModuleFor(platform) {
    // Avoid importing node:path/win32 vs posix dynamically by using the
    // platform-specific implementations exposed through the module namespace.
    return platform === "win32" ? win32Path : posixPath;
}

export function expandHomeDirectory(value, platform, homeDirectory) {
    const pathApi = pathModuleFor(platform);
    let expanded = String(value);
    if (expanded === "~") return homeDirectory;
    if (expanded.startsWith("~/") || expanded.startsWith("~\\")) {
        expanded = pathApi.join(homeDirectory, expanded.slice(2));
    }
    return pathApi.resolve(expanded);
}

export function resolveInstallDir({ dirFlag, env = process.env, platform = process.platform, homeDirectory } = {}) {
    const pathApi = pathModuleFor(platform);
    const home = homeDirectory ?? (platform === "win32" ? env.USERPROFILE : env.HOME) ?? homedir();
    const chosen = dirFlag ?? env.DASS_INSTALL_DIR ?? "";
    if (chosen) return expandHomeDirectory(chosen, platform, home);
    return pathApi.join(home, "Documents", "alkalines-DASS");
}

export function resolveTarget({ targetFlag, env = process.env, platform = process.platform } = {}) {
    const requested = targetFlag ?? env.DASS_INSTALL_TARGET ?? "auto";
    if (!TARGETS.includes(requested)) {
        throw new InstallerError(`Unknown target "${requested}". Expected one of: ${TARGETS.join(", ")}.`);
    }
    if (requested !== "auto") return requested;
    if (platform === "win32") return "discord-desktop";
    if (platform === "linux") return "equibop";
    throw new InstallerError(
        `Unsupported platform "${platform}". The DASS one-command installer supports Linux (Equibop) and Windows (Discord Desktop) only.`
    );
}

export function isValidBranchName(name) {
    return /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(String(name ?? ""))
        && !String(name).includes("..")
        && !String(name).includes("//")
        && !String(name).endsWith("/")
        && !String(name).endsWith(".");
}

export function resolveBranch({ branchFlag, env = process.env } = {}) {
    const branch = branchFlag ?? env.DASS_INSTALL_BRANCH ?? "main";
    if (!isValidBranchName(branch)) {
        throw new InstallerError(`Invalid branch name "${branch}". Use a plain branch name such as main or dev.`);
    }
    return branch;
}

// ---------------------------------------------------------------------------
// Checkout classification and update
// ---------------------------------------------------------------------------

export function isDassRemoteUrl(url) {
    return /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)alkalines\/DASS(?:\.git)?$/i.test(String(url ?? "").trim());
}

/**
 * Pure classification of an install directory from observed git facts.
 * facts: { exists, isGitRepository, isRepositoryRoot, remoteUrl, branch,
 *          dirty, aheadOfOriginMain, behindOriginMain }
 * ahead/behind are numbers, or null when origin/main is not known locally
 * (for example during --dry-run, which never fetches).
 * Returns { action, reason } with action one of:
 * clone | fast-forward | current | update | use-as-is | refuse
 */
export function classifyCheckout(facts, { noUpdate = false, branch = "main" } = {}) {
    if (!facts.exists) {
        return noUpdate
            ? { action: "refuse", reason: "the install directory does not exist and --no-update requires an existing checkout" }
            : { action: "clone", reason: "install directory does not exist yet" };
    }
    if (!facts.isGitRepository || facts.isRepositoryRoot === false) {
        return { action: "refuse", reason: "the install directory is not the root of a git checkout" };
    }
    if (!isDassRemoteUrl(facts.remoteUrl)) {
        return { action: "refuse", reason: `the origin remote is "${facts.remoteUrl || "unset"}" instead of alkalines/DASS` };
    }
    if (noUpdate) {
        return { action: "use-as-is", reason: "using the existing checkout as-is (--no-update)" };
    }
    if (facts.branch !== branch) {
        return { action: "refuse", reason: facts.branch ? `the checkout is on branch "${facts.branch}" instead of ${branch}` : `the checkout is in detached HEAD state instead of ${branch}` };
    }
    if (facts.dirty) {
        return { action: "refuse", reason: "the checkout has uncommitted changes" };
    }
    const { aheadOfOriginMain: ahead, behindOriginMain: behind } = facts;
    if (ahead !== null && ahead !== undefined && behind !== null && behind !== undefined) {
        if (ahead > 0 && behind > 0) {
            return { action: "refuse", reason: `local ${branch} and origin/${branch} have diverged` };
        }
        if (behind > 0) {
            return { action: "fast-forward", reason: `clean DASS checkout on ${branch} is behind origin/${branch} by ${behind} commit(s)` };
        }
        return {
            action: "current",
            reason: ahead > 0
                ? `local ${branch} is ahead of origin/${branch}; there is nothing to fast-forward`
                : `checkout is already at the latest known origin/${branch}`
        };
    }
    return { action: "update", reason: `relation to origin/${branch} is not known without fetching` };
}

function captureCommand(command, args, cwd) {
    const result = spawnSync(command, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    if (result.error || result.status !== 0) return null;
    return result.stdout.trim();
}

function runCheckedInstallerCommand(command, args, cwd, description) {
    const result = spawnSync(command, args, { cwd, encoding: "utf8", stdio: "inherit" });
    if (result.error) throw new InstallerError(`${description}: could not run "${command} ${args.join(" ")}" (${result.error.message}).`);
    if (result.status !== 0) throw new InstallerError(`${description}: "${command} ${args.join(" ")}" exited with code ${result.status}.`);
    return result;
}

export function collectCheckoutFacts(directory, branch = "main") {
    const facts = {
        directory,
        exists: existsSync(directory),
        isGitRepository: false,
        isRepositoryRoot: false,
        remoteUrl: "",
        branch: "",
        dirty: false,
        aheadOfOriginMain: null,
        behindOriginMain: null,
        revision: null
    };
    if (!facts.exists) return facts;
    const topLevel = captureCommand("git", ["-C", directory, "rev-parse", "--show-toplevel"], undefined);
    if (topLevel === null) return facts;
    facts.isGitRepository = true;
    facts.isRepositoryRoot = resolve(topLevel) === resolve(directory);
    facts.remoteUrl = captureCommand("git", ["-C", directory, "config", "--get", "remote.origin.url"], undefined) ?? "";
    facts.branch = captureCommand("git", ["-C", directory, "branch", "--show-current"], undefined) ?? "";
    const status = captureCommand("git", ["-C", directory, "status", "--porcelain"], undefined);
    facts.dirty = status === null ? true : status.length > 0;
    facts.revision = captureCommand("git", ["-C", directory, "rev-parse", "HEAD"], undefined);
    if (facts.revision && captureCommand("git", ["-C", directory, "rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`], undefined) !== null) {
        const counts = captureCommand("git", ["-C", directory, "rev-list", "--left-right", "--count", `HEAD...origin/${branch}`], undefined);
        const match = /^(\d+)\s+(\d+)$/.exec(counts ?? "");
        if (match) {
            facts.aheadOfOriginMain = Number(match[1]);
            facts.behindOriginMain = Number(match[2]);
        }
    }
    return facts;
}

function refreshSubmodules(directory) {
    runCheckedInstallerCommand("git", ["submodule", "update", "--init", "--recursive"], directory, "Refreshing pinned submodules");
}

function revisionOf(directory) {
    return captureCommand("git", ["-C", directory, "rev-parse", "HEAD"], undefined);
}

/**
 * Execute a checkout plan for real (never called for --dry-run).
 * Returns { outcome, previousRevision, newRevision } where outcome is one of
 * cloned | updated | current | use-as-is.
 */
export function executeCheckoutPlan(directory, classification, { noUpdate = false, branch = "main" } = {}) {
    if (classification.action === "refuse") {
        throw new InstallerError(
            `Refusing to touch ${directory}: ${classification.reason}.\n` +
            `Resolve this, or re-run with --no-update to build the existing checkout as-is. Nothing was changed.`
        );
    }
    if (classification.action === "clone") {
        runCheckedInstallerCommand("git", ["clone", "--branch", branch, REPOSITORY_URL, directory], undefined, `Cloning DASS (${branch}) into ${directory}`);
        refreshSubmodules(directory);
        return { outcome: "cloned", previousRevision: null, newRevision: revisionOf(directory) };
    }
    if (classification.action === "use-as-is") {
        return { outcome: "use-as-is", previousRevision: revisionOf(directory), newRevision: revisionOf(directory) };
    }
    if (classification.action === "current") {
        const revision = revisionOf(directory);
        refreshSubmodules(directory);
        return { outcome: "current", previousRevision: revision, newRevision: revisionOf(directory) };
    }
    // fast-forward or update (relation to origin/main unknown until fetching)
    const previousRevision = revisionOf(directory);
    const fetchResult = spawnSync("git", ["-C", directory, "fetch", "origin", branch], { encoding: "utf8", stdio: "inherit" });
    if (fetchResult.error || fetchResult.status !== 0) {
        throw new InstallerError(
            `Self-update failed: fetching the latest ${branch} did not succeed (for example, there is no network connection).\n` +
            "Nothing was built. Re-run with --no-update to proceed with the existing checkout as-is."
        );
    }
    const updatedFacts = collectCheckoutFacts(directory, branch);
    const updatedClassification = classifyCheckout(updatedFacts, { noUpdate, branch });
    if (updatedClassification.action === "refuse") {
        throw new InstallerError(
            `Refusing to touch ${directory}: ${updatedClassification.reason}.\n` +
            `Resolve this, or re-run with --no-update to build the existing checkout as-is. Nothing was changed.`
        );
    }
    if (updatedClassification.action === "current") {
        refreshSubmodules(directory);
        return { outcome: "current", previousRevision, newRevision: revisionOf(directory) };
    }
    if (updatedClassification.action !== "fast-forward") {
        throw new InstallerError(`Refusing to touch ${directory}: ${updatedClassification.reason}. Nothing was changed.`);
    }
    runCheckedInstallerCommand("git", ["pull", "--ff-only", "origin", branch], directory, "Fast-forwarding the checkout (git pull --ff-only)");
    refreshSubmodules(directory);
    return { outcome: "updated", previousRevision, newRevision: revisionOf(directory) };
}

// ---------------------------------------------------------------------------
// Running-client detection
// ---------------------------------------------------------------------------

export function parsePsProcessNames(text) {
    return String(text ?? "").split(/\r?\n/).map(name => name.trim()).filter(Boolean);
}

export function parseTasklistProcessNames(text) {
    const names = [];
    for (const line of String(text ?? "").split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || /^image name$/i.test(trimmed) || /^=+$/.test(trimmed.replace(/\s/g, ""))) continue;
        const name = trimmed.split(/\s+/)[0];
        if (/^[a-z0-9][a-z0-9 ._-]*\.exe$/i.test(name)) names.push(name);
    }
    return names;
}

function normalizedProcessName(name) {
    const base = basename(String(name)).trim().toLowerCase();
    return base.replace(/\.[a-z0-9]+$/, "");
}

export function hasRunningProcess(processNames, processName) {
    const wanted = normalizedProcessName(processName);
    return processNames.some(name => normalizedProcessName(name) === wanted);
}

export function detectRunningProcess(processName, platform = process.platform) {
    if (platform === "win32") {
        const result = spawnSync("tasklist", [], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
        if (result.error || result.status !== 0) return { running: false, checked: false, processNames: [] };
        const processNames = parseTasklistProcessNames(result.stdout);
        return { running: hasRunningProcess(processNames, processName), checked: true, processNames };
    }
    const result = spawnSync("ps", ["-eo", "comm="], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    if (result.error || result.status !== 0) return { running: false, checked: false, processNames: [] };
    const processNames = parsePsProcessNames(result.stdout);
    return { running: hasRunningProcess(processNames, processName), checked: true, processNames };
}

// ---------------------------------------------------------------------------
// Equibop configuration
// ---------------------------------------------------------------------------

export function equibopCandidateDirectories({ platform = process.platform, env = process.env, homeDirectory } = {}) {
    const pathApi = pathModuleFor(platform);
    if (env.EQUICORD_USER_DATA_DIR) return [pathApi.resolve(env.EQUICORD_USER_DATA_DIR)];
    const home = homeDirectory ?? (platform === "win32" ? env.USERPROFILE : env.HOME) ?? homedir();
    const candidates = [];
    const seen = new Set();
    const add = candidate => {
        const resolved = pathApi.resolve(candidate);
        // Windows (and usually macOS) filesystems are case-insensitive, so
        // the two casings are one physical directory there, not two guesses.
        const key = platform === "linux" ? resolved : resolved.toLowerCase();
        if (!seen.has(key)) {
            seen.add(key);
            candidates.push(resolved);
        }
    };
    if (platform === "win32") {
        if (env.APPDATA) {
            add(pathApi.join(env.APPDATA, "equibop"));
            add(pathApi.join(env.APPDATA, "Equibop"));
        }
    } else if (platform === "darwin") {
        add(pathApi.join(home, "Library", "Application Support", "equibop"));
        add(pathApi.join(home, "Library", "Application Support", "Equibop"));
    } else {
        const configHome = env.XDG_CONFIG_HOME || pathApi.join(home, ".config");
        // Packaged Equibop 3.3.6 uses the lowercase "equibop" name (its
        // package name); the capital variant is probed for legacy/manual
        // launches. Flatpak installs live under ~/.var/app/<id>/config.
        add(pathApi.join(configHome, "equibop"));
        add(pathApi.join(configHome, "Equibop"));
        add(pathApi.join(home, ".var", "app", "org.equicord.equibop", "config", "equibop"));
        add(pathApi.join(home, ".var", "app", "org.equicord.equibop", "config", "Equibop"));
    }
    return candidates;
}

export function resolveEquibopDataDirectory(options = {}) {
    const candidates = equibopCandidateDirectories(options).map(directory => ({
        directory,
        statePath: join(directory, STATE_FILE_NAME),
        hasStateFile: existsSync(join(directory, STATE_FILE_NAME))
    }));
    const matching = candidates.filter(candidate => candidate.hasStateFile);
    if (matching.length === 1) return { status: "found", directory: matching[0].directory, statePath: matching[0].statePath, candidates };
    return { status: matching.length === 0 ? "none" : "multiple", directory: null, statePath: null, candidates };
}

export function mergeEquibopState(state, equicordDir) {
    return { ...state, equicordDir };
}

/**
 * Set equicordDir in an Equibop state.json, preserving every other key.
 * Requires <distDir>/equibop/main.js to exist (the host picker's rule) and
 * the existing state file to parse as a JSON object. Backs up the previous
 * file to state.json.dass-backup-<timestamp> and writes atomically via a
 * temp file + rename in the same directory. No-ops when already correct.
 */
export function updateEquibopStateFile({ dataDirectory, distDirectory, now = new Date() }) {
    const entryPoint = join(distDirectory, "equibop", EQUIBOP_ENTRY_POINT);
    if (!existsSync(entryPoint)) {
        throw new InstallerError(`Refusing to configure Equibop: the built bundle is missing ${entryPoint}. The build output is incomplete.`);
    }
    const statePath = join(dataDirectory, STATE_FILE_NAME);
    if (!existsSync(statePath)) {
        throw new InstallerError(`Refusing to configure Equibop: ${statePath} does not exist.`);
    }
    let state;
    try {
        state = JSON.parse(readFileSync(statePath, "utf8"));
    } catch {
        throw new InstallerError(`Refusing to configure Equibop: ${statePath} is not valid JSON. Nothing was changed.`);
    }
    if (state === null || typeof state !== "object" || Array.isArray(state)) {
        throw new InstallerError(`Refusing to configure Equibop: ${statePath} does not contain a JSON object. Nothing was changed.`);
    }
    if (state.equicordDir === distDirectory) {
        return { status: "unchanged", statePath, backupPath: null };
    }
    const timestamp = now.toISOString().replaceAll(":", "-").replaceAll(".", "-");
    const backupPath = join(dataDirectory, `${STATE_FILE_NAME}.dass-backup-${timestamp}`);
    copyFileSync(statePath, backupPath);
    const temporaryPath = join(dataDirectory, `.${STATE_FILE_NAME}.dass-tmp-${process.pid}-${randomUUID()}`);
    try {
        writeFileSync(temporaryPath, JSON.stringify(mergeEquibopState(state, distDirectory), null, 4) + "\n", "utf8");
        renameSync(temporaryPath, statePath);
    } catch (error) {
        try { unlinkSync(temporaryPath); } catch { /* already gone */ }
        throw error;
    }
    return { status: "updated", statePath, backupPath };
}

// ---------------------------------------------------------------------------
// Build delegation
// ---------------------------------------------------------------------------

export function verifyBuildOutput(repoDirectory) {
    const distDirectory = join(repoDirectory, "build", "Equicord", "dist");
    const desktopEntryPoint = join(distDirectory, "desktop", DESKTOP_ENTRY_POINT);
    const equibopEntryPoint = join(distDirectory, "equibop", EQUIBOP_ENTRY_POINT);
    const missing = [desktopEntryPoint, equibopEntryPoint].filter(path => !existsSync(path));
    if (missing.length > 0) {
        throw new InstallerError(`The build did not produce the expected bundle entry points. Missing:\n${missing.map(path => `  ${path}`).join("\n")}`);
    }
    return { distDirectory, desktopEntryPoint, equibopEntryPoint };
}

function runBuildAdapter(repoDirectory) {
    const result = spawnSync("bun", ["scripts/build-plugin.mjs"], { cwd: repoDirectory, encoding: "utf8", stdio: "inherit" });
    if (result.error) throw new InstallerError(`Could not run the build adapter (bun scripts/build-plugin.mjs): ${result.error.message}`);
    if (result.status !== 0) {
        throw new InstallerError("The build failed (bun scripts/build-plugin.mjs exited non-zero). No client was configured.");
    }
}

// ---------------------------------------------------------------------------
// Prerequisites (checked before any clone, update, build, or write)
// ---------------------------------------------------------------------------

function captureVersion(command, args = ["--version"]) {
    const result = spawnSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    if (result.error) return { found: false, text: "" };
    return { found: result.status === 0, text: (result.stdout || result.stderr || "").trim() };
}

export function checkPrerequisites(platform = process.platform) {
    const bun = captureVersion("bun");
    if (!bun.found) {
        throw new InstallerError(
            `Warning: Bun was not found on PATH.\n` +
            `DASS requires Bun ${MINIMUM_BUN_VERSION} or newer (tested with ${TESTED_BUN_VERSION}). The installer will not install Bun automatically.\n` +
            prerequisiteInstructions("bun", platform)
        );
    }
    if (!isBunVersionSupported(bun.text)) {
        throw new InstallerError(
            `Warning: Bun ${bun.text || "unknown version"} is too old; DASS requires Bun ${MINIMUM_BUN_VERSION} or newer (tested with ${TESTED_BUN_VERSION}).\n` +
            prerequisiteInstructions("bun", platform)
        );
    }
    const git = captureVersion("git");
    if (!git.found || !/^git version /.test(git.text)) {
        throw new InstallerError(
            `Warning: Git was not found on PATH (or its version could not be read).\n` +
            `DASS requires Git to clone or update the repository and its pinned submodules. The installer will not install Git automatically.\n` +
            prerequisiteInstructions("git", platform)
        );
    }
    const node = captureVersion("node");
    if (!node.found) {
        throw new InstallerError(
            `Warning: Node.js was not found on PATH.\n` +
            `The DASS build adapter requires Node >= ${MINIMUM_NODE_MAJOR}. The installer will not install Node automatically.\n` +
            prerequisiteInstructions("node", platform)
        );
    }
    const nodeMajor = parseNodeMajor(node.text);
    if (nodeMajor === null || nodeMajor < MINIMUM_NODE_MAJOR) {
        throw new InstallerError(
            `Warning: Node ${node.text || "unknown version"} is too old; the DASS build adapter requires Node >= ${MINIMUM_NODE_MAJOR}.\n` +
            prerequisiteInstructions("node", platform)
        );
    }
    return { bunVersion: bun.text, gitVersion: git.text, nodeVersion: node.text };
}

// ---------------------------------------------------------------------------
// Main flow
// ---------------------------------------------------------------------------

function shortRevision(revision) {
    return revision ? revision.slice(0, 12) : "unknown revision";
}

function describeRevisionOutcome(result) {
    if (result.outcome === "cloned") return `cloned at revision ${shortRevision(result.newRevision)}`;
    if (result.outcome === "updated") return `updated ${shortRevision(result.previousRevision)} -> ${shortRevision(result.newRevision)}`;
    if (result.outcome === "current") return `already up to date at revision ${shortRevision(result.newRevision)}`;
    return `using the existing checkout at revision ${shortRevision(result.newRevision)}`;
}

function planActionText(classification, { noUpdate, bootstrapped, updateRequested, branch = "main" }) {
    if (classification.action === "refuse") return `refuse (nothing would be changed): ${classification.reason}`;
    if (classification.action === "clone") return `clone ${REPOSITORY_URL} (${branch}) into the install directory, refresh submodules, then build`;
    if (classification.action === "fast-forward") return `fetch origin/${branch} and fast-forward the clean checkout (${classification.reason}), refresh submodules, then build`;
    if (classification.action === "current") return `report the checkout current (${classification.reason}), refresh submodules, then build`;
    if (classification.action === "update") return `fetch origin/${branch}, fast-forward if behind (or report current), refresh submodules, then build`;
    if (bootstrapped) return `validate the checkout the entrypoint prepared and build it as-is (${classification.reason})`;
    if (noUpdate) return `skip fetch/pull and build the existing checkout as-is (${classification.reason})`;
    if (updateRequested) return `build the existing checkout as-is (${classification.reason})`;
    return `build the existing checkout as-is without updating (direct run; pass --update to fetch/fast-forward)`;
}

function configureEquibopTarget({ installDirectory, distDirectory, dryRun }) {
    const resolution = resolveEquibopDataDirectory({});
    console.log(`\nEquibop data directory candidates:`);
    for (const candidate of resolution.candidates) {
        console.log(`  ${candidate.directory} ${candidate.hasStateFile ? "(state.json found)" : "(no state.json)"}`);
    }
    if (resolution.status !== "found") {
        const builtText = dryRun
            ? `the DASS bundle would be built in ${distDirectory}, but Equibop would not be configured automatically`
            : `the DASS bundle was built in ${distDirectory}, but Equibop was not configured automatically`;
        console.log(
            `\nPartial completion: ${builtText} ` +
            `(${resolution.status === "none" ? "no candidate directory contains state.json" : "multiple candidate directories contain state.json"}).\n` +
            `In Equibop, open Developer Options and select this exact directory as the Equicord location:\n  ${distDirectory}\n` +
            `Do not select ${join(distDirectory, "equibop")} — the host appends "equibop" itself. Then fully quit and restart Equibop and enable DASS in Equicord -> Plugins.`
        );
        return { configured: false, partial: true };
    }
    const running = detectRunningProcess("equibop");
    if (running.running && dryRun) {
        console.log(`Equibop appears to be running: a real run would stop here and leave ${resolution.statePath} unchanged. Fully quit Equibop (including the tray process) and re-run; the installer never terminates the client.`);
        return { configured: false, dryRun: true, wouldStop: true };
    }
    if (running.running) {
        throw new InstallerError(
            `Equibop appears to be running, so ${resolution.statePath} was left unchanged (a running Equibop rewrites its settings from memory).\n` +
            `Fully quit Equibop, including its tray process, and re-run the installer. The installer never terminates the client for you.`
        );
    }
    if (!running.checked) {
        console.log("Warning: could not check whether Equibop is running. Make sure Equibop is fully quit before its settings are used.");
    }
    if (dryRun) {
        const entryPoint = join(distDirectory, "equibop", EQUIBOP_ENTRY_POINT);
        console.log(`Would set equicordDir in ${resolution.statePath} to ${distDirectory} (backing up to ${STATE_FILE_NAME}.dass-backup-<timestamp> first; requires ${entryPoint} to exist).`);
        return { configured: true, dryRun: true, statePath: resolution.statePath };
    }
    const result = updateEquibopStateFile({ dataDirectory: resolution.directory, distDirectory });
    if (result.status === "unchanged") {
        console.log(`Equibop: equicordDir in ${result.statePath} already points at ${distDirectory}; nothing changed.`);
    } else {
        console.log(`Equibop: set equicordDir in ${result.statePath} to ${distDirectory}. Previous state backed up to ${result.backupPath}.`);
    }
    return { configured: true, statePath: resolution.statePath, status: result.status };
}

function configureDiscordTarget({ installDirectory, distDirectory, dryRun }) {
    const desktopDirectory = join(distDirectory, "desktop");
    const running = detectRunningProcess("Discord");
    if (running.running && dryRun) {
        console.log("Discord appears to be running: a real run would stop here before injection. Fully quit Discord (including the tray process) and re-run; the installer never terminates Discord.");
        return { configured: false, dryRun: true, wouldStop: true };
    }
    if (running.running) {
        throw new InstallerError(
            "Discord appears to be running, so injection was not started.\n" +
            "Fully quit Discord, including the tray process, and re-run the installer. The installer never terminates Discord for you."
        );
    }
    if (!running.checked) {
        console.log("Warning: could not check whether Discord is running. Make sure Discord is fully quit (including the tray process) before injection.");
    }
    if (dryRun) {
        console.log(`Would run bun run inject inside ${join(installDirectory, "build", "Equicord")} with inherited stdio, pointing Equilotl at ${desktopDirectory} (you select the Discord installation when prompted).`);
        return { configured: true, dryRun: true };
    }
    const buildCheckout = join(installDirectory, "build", "Equicord");
    if (!existsSync(join(buildCheckout, "package.json"))) {
        throw new InstallerError(`Cannot inject: ${buildCheckout} does not look like the build checkout produced by the build adapter.`);
    }
    console.log(`\nInjecting the built desktop bundle (${desktopDirectory}) into Discord Desktop via bun run inject...`);
    const result = spawnSync("bun", ["run", "inject"], { cwd: buildCheckout, encoding: "utf8", stdio: "inherit" });
    if (result.error) throw new InstallerError(`Could not run bun run inject: ${result.error.message}`);
    if (result.status !== 0) throw new InstallerError(`bun run inject exited with code ${result.status}. Discord was not (fully) configured; see its output above.`);
    console.log(`The injector ran with EQUICORD_DIRECTORY=${desktopDirectory}. This reports only that the injector completed; GUI loading is not verified by the installer.`);
    return { configured: true };
}

function printFinalReport({ installDirectory, revisionOutcome, distDirectory, target, configuredStatus }) {
    console.log(`\n--- DASS installer report ---`);
    console.log(`Install directory: ${installDirectory}`);
    console.log(`Revision: ${revisionOutcome}`);
    console.log(`Bundle: ${distDirectory}`);
    console.log(`Configuration: ${configuredStatus}`);
    console.log(`Remaining manual steps:`);
    console.log(`  1. Fully quit and restart ${target === "equibop" ? "Equibop" : "Discord Desktop"} (including any tray process).`);
    console.log(`  2. Enable DASS in Equicord -> Plugins.`);
    console.log(`  3. Set the backend URL in the DASS plugin settings.`);
    console.log(`Note: a successful install does not verify GUI loading, capture, audio, or media compatibility.`);
}

export function main(argv = process.argv.slice(2), env = process.env, platform = process.platform) {
    const options = parseInstallerArgs(argv);
    if (options.help) {
        console.log(USAGE);
        return 0;
    }
    const installDirectory = resolveInstallDir({ dirFlag: options.dirFlag, env, platform });
    const target = resolveTarget({ targetFlag: options.targetFlag, env, platform });
    const branch = resolveBranch({ branchFlag: options.branchFlag, env });
    const bootstrapped = env.DASS_INSTALL_BOOTSTRAPPED === "1";
    const updateRequested = options.update && !options.noUpdate;
    const noUpdate = options.noUpdate || bootstrapped;
    const explicitUpdateIgnored = options.update && bootstrapped;

    console.log(`DASS installer (Discord Alternative ScreenShare)`);
    console.log(`Install directory: ${installDirectory}`);
    const targetSource = options.targetFlag || env.DASS_INSTALL_TARGET ? "explicit" : platform === "win32" || platform === "linux" ? "platform default" : "default";
    console.log(`Target: ${target} (${targetSource})`);
    const branchSource = options.branchFlag || env.DASS_INSTALL_BRANCH ? "explicit" : "default";
    console.log(`Branch: ${branch} (${branchSource})`);
    if (bootstrapped) console.log(`Bootstrapped by the one-command entrypoint; the checkout was already cloned/updated (exactly-once update).`);
    if (explicitUpdateIgnored) console.log(`Note: --update is ignored because the entrypoint already updated the checkout (DASS_INSTALL_BOOTSTRAPPED=1).`);

    const prerequisites = checkPrerequisites(platform);
    console.log(`Prerequisites: Bun ${prerequisites.bunVersion} (>= ${MINIMUM_BUN_VERSION}), Git present, Node ${prerequisites.nodeVersion} (>= ${MINIMUM_NODE_MAJOR}).`);

    const facts = collectCheckoutFacts(installDirectory, branch);
    const classification = classifyCheckout(facts, { noUpdate, branch });
    console.log(`Checkout: ${classification.reason}${facts.revision ? ` (HEAD ${shortRevision(facts.revision)})` : ""}` );

    if (options.dryRun) {
        console.log(`\nDry run — resolved plan (nothing on disk will be changed):`);
        console.log(`  1. Prerequisites: Bun ${prerequisites.bunVersion}, Git present, Node ${prerequisites.nodeVersion}.`);
        console.log(`  2. Checkout: ${planActionText(classification, { noUpdate, bootstrapped, updateRequested, branch })}`);
        if (classification.action !== "refuse") {
            console.log(`  3. Build: run bun scripts/build-plugin.mjs in ${installDirectory} and verify`);
            console.log(`     ${join(installDirectory, "build", "Equicord", "dist", "desktop", DESKTOP_ENTRY_POINT)} and`);
            console.log(`     ${join(installDirectory, "build", "Equicord", "dist", "equibop", EQUIBOP_ENTRY_POINT)} exist.`);
            if (target === "equibop") {
                configureEquibopTarget({ installDirectory, distDirectory: join(installDirectory, "build", "Equicord", "dist"), dryRun: true });
            } else {
                configureDiscordTarget({ installDirectory, distDirectory: join(installDirectory, "build", "Equicord", "dist"), dryRun: true });
            }
        }
        console.log(`Dry run finished; no clone, fetch, pull, build, write, or inject was performed.`);
        return classification.action === "refuse" ? 1 : 0;
    }

    const checkoutResult = executeCheckoutPlan(installDirectory, classification, { noUpdate, branch });
    const revisionOutcome = describeRevisionOutcome(checkoutResult);
    console.log(`Checkout outcome: ${revisionOutcome}.`);

    console.log(`\nBuilding DASS with the pinned adapter (bun scripts/build-plugin.mjs)...`);
    runBuildAdapter(installDirectory);
    const buildOutput = verifyBuildOutput(installDirectory);
    console.log(`Build verified: ${buildOutput.desktopEntryPoint} and ${buildOutput.equibopEntryPoint} exist.`);

    let configuredStatus;
    if (target === "equibop") {
        const result = configureEquibopTarget({ installDirectory, distDirectory: buildOutput.distDirectory, dryRun: false });
        if (!result.configured) {
            printFinalReport({
                installDirectory,
                revisionOutcome,
                distDirectory: buildOutput.distDirectory,
                target,
                configuredStatus: "not configured (partial completion — see the manual Developer Options step above)"
            });
            return 1;
        }
        configuredStatus = `Equibop equicordDir set in ${result.statePath}`;
    } else {
        configureDiscordTarget({ installDirectory, distDirectory: buildOutput.distDirectory, dryRun: false });
        configuredStatus = `Discord Desktop injection ran for ${join(buildOutput.distDirectory, "desktop")}`;
    }
    printFinalReport({ installDirectory, revisionOutcome, distDirectory: buildOutput.distDirectory, target, configuredStatus });
    return 0;
}

const invokedFile = process.argv[1] ? resolve(process.argv[1]) : "";
if (invokedFile && invokedFile === fileURLToPath(import.meta.url)) {
    try {
        process.exitCode = main();
    } catch (error) {
        console.error(`\nDASS install failed: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = error instanceof InstallerError ? error.exitCode : 1;
    }
}
