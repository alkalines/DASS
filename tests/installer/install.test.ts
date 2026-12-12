import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
    bunInstallInstructions,
    classifyCheckout,
    collectCheckoutFacts,
    equibopCandidateDirectories,
    executeCheckoutPlan,
    hasRunningProcess,
    isBunVersionSupported,
    isDassRemoteUrl,
    isValidBranchName,
    parseInstallerArgs,
    parseNodeMajor,
    parsePsProcessNames,
    parseTasklistProcessNames,
    parseVersion,
    resolveBranch,
    resolveEquibopDataDirectory,
    resolveInstallDir,
    resolveTarget,
    updateEquibopStateFile,
    verifyBuildOutput
} from "../../scripts/install.mjs";

const installerScript = new URL("../../scripts/install.mjs", import.meta.url).pathname;

function makeTempDirectory(prefix = "dass-installer-test-") {
    return mkdtempSync(join(tmpdir(), prefix));
}

function runInstaller(args: string[], envOverrides: Record<string, string> = {}) {
    return spawnSync(process.execPath, [installerScript, ...args], {
        encoding: "utf8",
        env: { ...process.env, ...envOverrides }
    });
}

function git(directory: string, ...args: string[]) {
    const result = spawnSync("git", ["-C", directory, ...args], {
        encoding: "utf8",
        env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", HOME: directory }
    });
    if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
    return result.stdout.trim();
}

function makeCheckout({ behind = 0, dirty = false, branch = "main" } = {}) {
    const directory = makeTempDirectory("dass-checkout-");
    const home = makeTempDirectory("dass-checkout-home-");
    const run = (...args: string[]) => {
        const result = spawnSync("git", ["-C", directory, ...args], {
            encoding: "utf8",
            env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", HOME: home }
        });
        if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
        return result.stdout.trim();
    };
    run("init", "-b", branch);
    run("remote", "add", "origin", "https://github.com/alkalines/DASS.git");
    writeFileSync(join(directory, "tracked.txt"), "one\n");
    run("add", ".");
    run("-c", "user.email=test@example.invalid", "-c", "user.name=Test", "commit", "-m", "one");
    if (behind > 0) {
        writeFileSync(join(directory, "tracked.txt"), "two\n");
        run("add", ".");
        run("-c", "user.email=test@example.invalid", "-c", "user.name=Test", "commit", "-m", "two");
        const head = run("rev-parse", "HEAD");
        run("update-ref", "refs/remotes/origin/main", head);
        run("update-ref", `refs/remotes/origin/${branch}`, head);
        run("reset", "--hard", "HEAD~1");
    } else {
        run("update-ref", "refs/remotes/origin/main", "HEAD");
        run("update-ref", `refs/remotes/origin/${branch}`, "HEAD");
    }
    if (dirty) writeFileSync(join(directory, "tracked.txt"), "dirty\n");
    return directory;
}

describe("version parsing and floors", () => {
    test("parseVersion extracts semver from tool output", () => {
        expect(parseVersion("1.4.5")).toEqual({ major: 1, minor: 4, patch: 5 });
        expect(parseVersion("v22.23.5")).toEqual({ major: 22, minor: 23, patch: 5 });
        expect(parseVersion("no version here")).toBeNull();
    });

    test("Bun floor is 1.3.0 with 1.4.5 accepted", () => {
        expect(isBunVersionSupported("1.2.9")).toBe(false);
        expect(isBunVersionSupported("1.3.0")).toBe(true);
        expect(isBunVersionSupported("1.4.5")).toBe(true);
        expect(isBunVersionSupported("2.0.0")).toBe(true);
        expect(isBunVersionSupported("garbage")).toBe(false);
    });

    test("Node major parsing enforces >= 22 inputs", () => {
        expect(parseNodeMajor("v22.23.5")).toBe(22);
        expect(parseNodeMajor("v20.11.0")).toBe(20);
        expect(parseNodeMajor("v24")).toBe(24);
        expect(parseNodeMajor("")).toBeNull();
    });

    test("per-OS Bun instructions are the documented commands", () => {
        expect(bunInstallInstructions("linux")).toBe("curl -fsSL https://bun.sh/install | bash");
        expect(bunInstallInstructions("darwin")).toBe("curl -fsSL https://bun.sh/install | bash");
        expect(bunInstallInstructions("win32")).toBe('powershell -c "irm bun.sh/install.ps1 | iex"');
    });
});

describe("argument parsing", () => {
    test("parses --dir in both forms and the boolean flags", () => {
        expect(parseInstallerArgs(["--dir", "/tmp/x", "--dry-run"])).toMatchObject({ dirFlag: "/tmp/x", dryRun: true });
        expect(parseInstallerArgs(["--dir=/tmp/y"])).toMatchObject({ dirFlag: "/tmp/y" });
        expect(parseInstallerArgs(["--target=equibop", "--no-update"])).toMatchObject({ targetFlag: "equibop", noUpdate: true });
        expect(parseInstallerArgs(["--target", "discord-desktop"])).toMatchObject({ targetFlag: "discord-desktop" });
        expect(parseInstallerArgs(["--help"])).toMatchObject({ help: true });
    });

    test("rejects unknown arguments and --update with --no-update", () => {
        expect(() => parseInstallerArgs(["--bogus"])).toThrow(/Unknown argument/);
        expect(() => parseInstallerArgs(["--update", "--no-update"])).toThrow(/cannot be used together/);
        expect(() => parseInstallerArgs(["--dir"])).toThrow(/requires a path/);
    });
});

describe("install directory resolution", () => {
    test("defaults to ~/Documents/alkalines-DASS on Linux", () => {
        expect(resolveInstallDir({ env: { HOME: "/home/test" }, platform: "linux" })).toBe("/home/test/Documents/alkalines-DASS");
    });

    test("defaults to %USERPROFILE%\\Documents\\alkalines-DASS on Windows", () => {
        expect(resolveInstallDir({ env: { USERPROFILE: "C:\\Users\\test" }, platform: "win32" }))
            .toBe("C:\\Users\\test\\Documents\\alkalines-DASS");
    });

    test("env overrides the default and the flag overrides the env", () => {
        const env = { HOME: "/home/test", DASS_INSTALL_DIR: "/opt/dass-env" };
        expect(resolveInstallDir({ env, platform: "linux" })).toBe("/opt/dass-env");
        expect(resolveInstallDir({ dirFlag: "/opt/dass-flag", env, platform: "linux" })).toBe("/opt/dass-flag");
    });

    test("expands ~ and resolves relative paths to absolute", () => {
        expect(resolveInstallDir({ dirFlag: "~/custom", env: { HOME: "/home/test" }, platform: "linux" })).toBe("/home/test/custom");
        const relative = resolveInstallDir({ dirFlag: "relative/dir", env: { HOME: "/home/test" }, platform: "linux" });
        expect(relative.startsWith("/")).toBe(true);
        expect(relative.endsWith("relative/dir")).toBe(true);
    });
});

describe("target resolution", () => {
    test("auto defaults per platform", () => {
        expect(resolveTarget({ env: {}, platform: "linux" })).toBe("equibop");
        expect(resolveTarget({ env: {}, platform: "win32" })).toBe("discord-desktop");
    });

    test("auto on unsupported platforms is an error naming the supported ones", () => {
        expect(() => resolveTarget({ env: {}, platform: "darwin" })).toThrow(/Unsupported platform/);
        expect(() => resolveTarget({ env: {}, platform: "freebsd" })).toThrow(/Linux.*Windows/s);
    });

    test("explicit targets and env win over the platform default", () => {
        expect(resolveTarget({ targetFlag: "equibop", env: {}, platform: "win32" })).toBe("equibop");
        expect(resolveTarget({ targetFlag: "discord-desktop", env: {}, platform: "linux" })).toBe("discord-desktop");
        expect(resolveTarget({ env: { DASS_INSTALL_TARGET: "equibop" }, platform: "win32" })).toBe("equibop");
        expect(() => resolveTarget({ targetFlag: "web", env: {}, platform: "linux" })).toThrow(/Unknown target/);
    });
});

describe("DASS remote recognition", () => {
    test("accepts https and ssh forms of alkalines/DASS only", () => {
        expect(isDassRemoteUrl("https://github.com/alkalines/DASS.git")).toBe(true);
        expect(isDassRemoteUrl("https://github.com/alkalines/DASS")).toBe(true);
        expect(isDassRemoteUrl("git@github.com:alkalines/DASS.git")).toBe(true);
        expect(isDassRemoteUrl("ssh://git@github.com/alkalines/DASS.git")).toBe(true);
        expect(isDassRemoteUrl("https://github.com/someone-else/DASS.git")).toBe(false);
        expect(isDassRemoteUrl("https://github.com/alkalines/Other.git")).toBe(false);
        expect(isDassRemoteUrl("")).toBe(false);
    });
});

describe("checkout classification (pure helper)", () => {
    const cleanMain = {
        exists: true,
        isGitRepository: true,
        isRepositoryRoot: true,
        remoteUrl: "https://github.com/alkalines/DASS.git",
        branch: "main",
        dirty: false,
        aheadOfOriginMain: 0,
        behindOriginMain: 0
    };

    test("absent directory clones; --no-update refuses instead", () => {
        const absent = { ...cleanMain, exists: false, isGitRepository: false, isRepositoryRoot: false };
        expect(classifyCheckout(absent).action).toBe("clone");
        const refused = classifyCheckout(absent, { noUpdate: true });
        expect(refused.action).toBe("refuse");
        expect(refused.reason).toContain("--no-update");
    });

    test("non-git, non-root, and wrong-remote directories are refused", () => {
        expect(classifyCheckout({ ...cleanMain, isGitRepository: false }).action).toBe("refuse");
        expect(classifyCheckout({ ...cleanMain, isRepositoryRoot: false }).action).toBe("refuse");
        const wrongRemote = classifyCheckout({ ...cleanMain, remoteUrl: "https://github.com/example/other.git" });
        expect(wrongRemote.action).toBe("refuse");
        expect(wrongRemote.reason).toContain("origin remote");
        expect(classifyCheckout({ ...cleanMain, isGitRepository: false }, { noUpdate: true }).action).toBe("refuse");
    });

    test("wrong branch, detached HEAD, dirty, and diverged checkouts are refused", () => {
        expect(classifyCheckout({ ...cleanMain, branch: "feature" }).reason).toContain('branch "feature"');
        expect(classifyCheckout({ ...cleanMain, branch: "" }).action).toBe("refuse");
        expect(classifyCheckout({ ...cleanMain, dirty: true }).reason).toContain("uncommitted");
        const diverged = classifyCheckout({ ...cleanMain, aheadOfOriginMain: 1, behindOriginMain: 2 });
        expect(diverged.action).toBe("refuse");
        expect(diverged.reason).toContain("diverged");
    });

    test("behind fast-forwards, equal is current, ahead-only is current, unknown asks to fetch", () => {
        expect(classifyCheckout({ ...cleanMain, behindOriginMain: 3 }).action).toBe("fast-forward");
        expect(classifyCheckout(cleanMain).action).toBe("current");
        expect(classifyCheckout({ ...cleanMain, aheadOfOriginMain: 2 }).action).toBe("current");
        expect(classifyCheckout({ ...cleanMain, aheadOfOriginMain: null, behindOriginMain: null }).action).toBe("update");
    });

    test("--no-update uses any DASS checkout as-is, reporting its revision path", () => {
        expect(classifyCheckout({ ...cleanMain, dirty: true }, { noUpdate: true }).action).toBe("use-as-is");
        expect(classifyCheckout({ ...cleanMain, branch: "feature" }, { noUpdate: true }).action).toBe("use-as-is");
        expect(classifyCheckout(cleanMain, { noUpdate: true }).reason).toContain("--no-update");
    });
});

describe("checkout classification from real git facts", () => {
    test("repair fetches new commits even when HEAD matches cached origin/main", () => {
        const upstream = makeCheckout();
        const checkout = makeTempDirectory();
        git(checkout, "clone", "--quiet", upstream, ".");
        const official = "https://github.com/alkalines/DASS.git";
        git(checkout, "remote", "set-url", "origin", official);
        git(checkout, "config", `url.${upstream}.insteadOf`, official);
        writeFileSync(join(upstream, "tracked.txt"), "updated\n");
        git(upstream, "-c", "user.email=test@example.invalid", "-c", "user.name=Test", "commit", "-am", "update");

        const cached = classifyCheckout(collectCheckoutFacts(checkout));
        expect(cached.action).toBe("current");
        expect(executeCheckoutPlan(checkout, cached).outcome).toBe("updated");
        expect(readFileSync(join(checkout, "tracked.txt"), "utf8")).toBe("updated\n");
        const refreshed = classifyCheckout(collectCheckoutFacts(checkout));
        expect(executeCheckoutPlan(checkout, refreshed).outcome).toBe("current");
    });

    test("clean checkout at origin/main classifies as current", () => {
        const directory = makeCheckout();
        const facts = collectCheckoutFacts(directory);
        expect(facts.isGitRepository).toBe(true);
        expect(facts.isRepositoryRoot).toBe(true);
        expect(facts.branch).toBe("main");
        expect(classifyCheckout(facts).action).toBe("current");
    });

    test("checkout behind its origin/main ref classifies as fast-forward", () => {
        const directory = makeCheckout({ behind: 1 });
        const facts = collectCheckoutFacts(directory);
        expect(facts.behindOriginMain).toBe(1);
        expect(classifyCheckout(facts).action).toBe("fast-forward");
    });

    test("dirty checkout classifies as refuse and --no-update as use-as-is", () => {
        const directory = makeCheckout({ dirty: true });
        const facts = collectCheckoutFacts(directory);
        expect(facts.dirty).toBe(true);
        expect(classifyCheckout(facts).action).toBe("refuse");
        expect(classifyCheckout(facts, { noUpdate: true }).action).toBe("use-as-is");
    });

    test("unrelated directory classifies as refuse without being a repository", () => {
        const directory = makeTempDirectory();
        writeFileSync(join(directory, "keep.txt"), "precious\n");
        const facts = collectCheckoutFacts(directory);
        expect(classifyCheckout(facts).action).toBe("refuse");
        expect(readFileSync(join(directory, "keep.txt"), "utf8")).toBe("precious\n");
    });
});


describe("branch selection", () => {
    test("defaults to main, env overrides, flag wins over env", () => {
        expect(resolveBranch({ env: {} })).toBe("main");
        expect(resolveBranch({ env: { DASS_INSTALL_BRANCH: "dev" } })).toBe("dev");
        expect(resolveBranch({ branchFlag: "release/1.0.0", env: { DASS_INSTALL_BRANCH: "dev" } })).toBe("release/1.0.0");
    });

    test("rejects invalid branch names", () => {
        expect(isValidBranchName("dev")).toBe(true);
        expect(isValidBranchName("feature/some-thing.1")).toBe(true);
        for (const invalid of ["", "-dev", "a..b", "a b", "dev/", "/dev", "dev..", "a//b"]) {
            expect(isValidBranchName(invalid)).toBe(false);
            expect(() => resolveBranch({ branchFlag: invalid, env: {} })).toThrow(/Invalid branch/);
        }
    });

    test("--branch parses in both forms", () => {
        expect(parseInstallerArgs(["--branch", "dev"])).toMatchObject({ branchFlag: "dev" });
        expect(parseInstallerArgs(["--branch=dev"])).toMatchObject({ branchFlag: "dev" });
        expect(() => parseInstallerArgs(["--branch"])).toThrow(/requires a branch/);
    });

    test("classification follows the selected branch", () => {
        const devFacts = {
            exists: true, isGitRepository: true, isRepositoryRoot: true,
            remoteUrl: "https://github.com/alkalines/DASS.git", branch: "dev", dirty: false,
            aheadOfOriginMain: 0, behindOriginMain: 0
        };
        expect(classifyCheckout(devFacts, { branch: "dev" }).action).toBe("current");
        const wrongBranch = classifyCheckout({ ...devFacts, branch: "main" }, { branch: "dev" });
        expect(wrongBranch.action).toBe("refuse");
        expect(wrongBranch.reason).toContain('branch "main" instead of dev');
        const behindDev = classifyCheckout({ ...devFacts, behindOriginMain: 2 }, { branch: "dev" });
        expect(behindDev.action).toBe("fast-forward");
        expect(behindDev.reason).toContain("origin/dev");
    });

    test("real git facts on a dev checkout classify against origin/dev", () => {
        const directory = makeCheckout({ branch: "dev" });
        const devFacts = collectCheckoutFacts(directory, "dev");
        expect(devFacts.branch).toBe("dev");
        expect(classifyCheckout(devFacts, { branch: "dev" }).action).toBe("current");
        expect(classifyCheckout(collectCheckoutFacts(directory), { branch: "main" }).action).toBe("refuse");
    });

    test("CLI dry-run prints the dev clone plan and creates nothing", () => {
        const parent = makeTempDirectory();
        const missing = join(parent, "alkalines-DASS");
        const result = runInstaller(["--dry-run", "--branch", "dev", "--dir", missing]);
        expect(result.status).toBe(0);
        expect(result.stdout).toContain("Branch: dev (explicit)");
        expect(result.stdout).toContain("(dev) into the install directory");
        expect(existsSync(missing)).toBe(false);
    });

    test("CLI dry-run reports a dev checkout current against origin/dev", () => {
        const directory = makeCheckout({ branch: "dev" });
        const result = runInstaller(["--dry-run", "--update", "--branch", "dev", "--dir", directory]);
        expect(result.status).toBe(0);
        expect(result.stdout).toContain("origin/dev");
        expect(result.stdout).toContain("already at the latest known origin/dev");
    });
});

describe("Equibop data directory resolution", () => {
    test("candidates cover lowercase, capitalised, XDG, and Flatpak paths on Linux", () => {
        const candidates = equibopCandidateDirectories({
            platform: "linux",
            env: { HOME: "/home/test", XDG_CONFIG_HOME: "/xdg" },
            homeDirectory: "/home/test"
        });
        expect(candidates).toContain("/xdg/equibop");
        expect(candidates).toContain("/xdg/Equibop");
        expect(candidates).toContain("/home/test/.var/app/org.equicord.equibop/config/equibop");
        expect(equibopCandidateDirectories({ platform: "linux", env: { HOME: "/home/test" }, homeDirectory: "/home/test" }))
            .toContain("/home/test/.config/equibop");
    });

    test("Windows candidates collapse casings into one physical directory", () => {
        const candidates = equibopCandidateDirectories({
            platform: "win32",
            env: { APPDATA: "C:\\Users\\test\\AppData\\Roaming" },
            homeDirectory: "C:\\Users\\test"
        });
        expect(candidates).toEqual(["C:\\Users\\test\\AppData\\Roaming\\equibop"]);
    });

    test("EQUICORD_USER_DATA_DIR is the only candidate when set", () => {
        expect(equibopCandidateDirectories({ platform: "linux", env: { HOME: "/home/test", EQUICORD_USER_DATA_DIR: "/custom/data" } }))
            .toEqual(["/custom/data"]);
    });

    test("exactly one state.json candidate wins; zero and multiple do not guess", () => {
        const home = makeTempDirectory();
        expect(resolveEquibopDataDirectory({ platform: "linux", env: { HOME: home }, homeDirectory: home }).status).toBe("none");

        mkdirSync(join(home, ".config", "equibop"), { recursive: true });
        writeFileSync(join(home, ".config", "equibop", "state.json"), "{}\n");
        const found = resolveEquibopDataDirectory({ platform: "linux", env: { HOME: home }, homeDirectory: home });
        expect(found.status).toBe("found");
        expect(found.directory).toBe(join(home, ".config", "equibop"));

        mkdirSync(join(home, ".config", "Equibop"), { recursive: true });
        writeFileSync(join(home, ".config", "Equibop", "state.json"), "{}\n");
        expect(resolveEquibopDataDirectory({ platform: "linux", env: { HOME: home }, homeDirectory: home }).status).toBe("multiple");
    });
});

describe("Equibop state.json update", () => {
    function makeStateDirectory(stateContents: string, { withEntryPoint = true } = {}) {
        const dataDirectory = makeTempDirectory("dass-equibop-data-");
        const distDirectory = makeTempDirectory("dass-dist-");
        if (withEntryPoint) {
            mkdirSync(join(distDirectory, "equibop"), { recursive: true });
            writeFileSync(join(distDirectory, "equibop", "main.js"), "// bundle\n");
        }
        writeFileSync(join(dataDirectory, "state.json"), stateContents);
        return { dataDirectory, distDirectory };
    }

    test("sets only equicordDir, preserves other keys, and backs up the old file", () => {
        const original = { firstLaunch: false, windowBounds: { x: 1, width: 800 }, equicordDir: "/old/path/", nested: { list: [1, 2] } };
        const { dataDirectory, distDirectory } = makeStateDirectory(JSON.stringify(original, null, 4) + "\n");
        const result = updateEquibopStateFile({ dataDirectory, distDirectory, now: new Date("2026-12-07T10:00:00Z") });
        expect(result.status).toBe("updated");
        const updated = JSON.parse(readFileSync(join(dataDirectory, "state.json"), "utf8"));
        expect(updated.equicordDir).toBe(distDirectory);
        expect(updated.firstLaunch).toBe(false);
        expect(updated.windowBounds).toEqual({ x: 1, width: 800 });
        expect(updated.nested).toEqual({ list: [1, 2] });
        expect(result.backupPath).toContain("state.json.dass-backup-");
        expect(JSON.parse(readFileSync(result.backupPath!, "utf8"))).toEqual(original);
    });

    test("re-running with the same value is a no-op without another backup", () => {
        const { dataDirectory, distDirectory } = makeStateDirectory(JSON.stringify({ equicordDir: "/old" }));
        updateEquibopStateFile({ dataDirectory, distDirectory });
        const second = updateEquibopStateFile({ dataDirectory, distDirectory });
        expect(second.status).toBe("unchanged");
        const backups = readdirSync(dataDirectory).filter(name => name.startsWith("state.json.dass-backup-"));
        expect(backups.length).toBe(1);
    });

    test("refuses invalid JSON, non-object JSON, and a missing bundle entry point", () => {
        const invalid = makeStateDirectory("{not json");
        expect(() => updateEquibopStateFile(invalid)).toThrow(/not valid JSON/);
        expect(readFileSync(join(invalid.dataDirectory, "state.json"), "utf8")).toBe("{not json");

        const arrayState = makeStateDirectory("[1,2,3]");
        expect(() => updateEquibopStateFile(arrayState)).toThrow(/does not contain a JSON object/);
        expect(readFileSync(join(arrayState.dataDirectory, "state.json"), "utf8")).toBe("[1,2,3]");

        const missingBundle = makeStateDirectory("{}", { withEntryPoint: false });
        expect(() => updateEquibopStateFile(missingBundle)).toThrow(/main\.js/);
        expect(readFileSync(join(missingBundle.dataDirectory, "state.json"), "utf8")).toBe("{}");
    });
});

describe("running-client detection helpers", () => {
    const psOutput = ["systemd", "equibop", "equibop.bin", "equibop.appimag", "Discord", "code"].join("\n") + "\n";

    test("parses ps comm lists and matches AppImage process names", () => {
        const names = parsePsProcessNames(psOutput);
        expect(names).toContain("equibop.bin");
        expect(hasRunningProcess(names, "equibop")).toBe(true);
        expect(hasRunningProcess(names, "Equibop")).toBe(true);
        expect(hasRunningProcess(names, "discord")).toBe(true);
        expect(hasRunningProcess(names, "vesktop")).toBe(false);
    });

    test("parses Windows tasklist output and matches Discord.exe", () => {
        const tasklist = [
            "Image Name                     PID Session Name        Session#    Mem Usage",
            "========================= ======== ================ =========== ============",
            "Discord.exe                    1234 Console                    1    456,789 K",
            "Equibop.exe                    5678 Console                    1    123,456 K",
            "Uninstall Equibop.exe          9012 Console                    1      1,000 K"
        ].join("\n");
        const names = parseTasklistProcessNames(tasklist);
        expect(names).toEqual(["Discord.exe", "Equibop.exe"]);
        expect(hasRunningProcess(names, "Discord")).toBe(true);
        expect(hasRunningProcess(names, "equibop")).toBe(true);
    });

    test("an uninstaller process does not count as the client, and empty output matches nothing", () => {
        expect(hasRunningProcess(["Uninstall Equibop.exe"], "equibop")).toBe(false);
        expect(hasRunningProcess(parsePsProcessNames(""), "equibop")).toBe(false);
        expect(hasRunningProcess(parseTasklistProcessNames(""), "Discord")).toBe(false);
    });
});

describe("build output verification", () => {
    test("requires both desktop and Equibop entry points", () => {
        const repo = makeTempDirectory();
        expect(() => verifyBuildOutput(repo)).toThrow(/Missing/);
        mkdirSync(join(repo, "build", "Equicord", "dist", "desktop"), { recursive: true });
        mkdirSync(join(repo, "build", "Equicord", "dist", "equibop"), { recursive: true });
        writeFileSync(join(repo, "build", "Equicord", "dist", "desktop", "patcher.js"), "x");
        expect(() => verifyBuildOutput(repo)).toThrow(/main\.js/);
        writeFileSync(join(repo, "build", "Equicord", "dist", "equibop", "main.js"), "x");
        const output = verifyBuildOutput(repo);
        expect(output.distDirectory).toBe(join(repo, "build", "Equicord", "dist"));
    });
});

describe("installer CLI (dry-run and prerequisite failures)", () => {
    test("--help prints usage and exits zero", () => {
        const result = runInstaller(["--help"]);
        expect(result.status).toBe(0);
        expect(result.stdout).toContain("Usage: bun scripts/install.mjs");
        expect(result.stdout).toContain("--no-update");
    });

    test("--dry-run against an absent directory prints the clone plan and creates nothing", () => {
        const parent = makeTempDirectory();
        const missing = join(parent, "alkalines-DASS");
        const result = runInstaller(["--dry-run", "--dir", missing], { HOME: parent });
        expect(result.status).toBe(0);
        expect(result.stdout).toContain(`Install directory: ${missing}`);
        expect(result.stdout).toContain("clone https://github.com/alkalines/DASS.git");
        expect(existsSync(missing)).toBe(false);
    });

    test("--dry-run against a clean behind checkout prints the fast-forward plan without pulling", () => {
        const directory = makeCheckout({ behind: 1 });
        const before = git(directory, "rev-parse", "HEAD");
        const result = runInstaller(["--dry-run", "--update", "--dir", directory]);
        expect(result.status).toBe(0);
        expect(result.stdout).toContain("fast-forward");
        expect(git(directory, "rev-parse", "HEAD")).toBe(before);
    });

    test("--dry-run against a dirty checkout prints a refusal and changes nothing", () => {
        const directory = makeCheckout({ dirty: true });
        const result = runInstaller(["--dry-run", "--update", "--dir", directory]);
        expect(result.status).toBe(1);
        expect(result.stdout).toContain("uncommitted changes");
        expect(readFileSync(join(directory, "tracked.txt"), "utf8")).toBe("dirty\n");
    });

    test("--dry-run --no-update reports the existing revision outcome", () => {
        const directory = makeCheckout();
        const result = runInstaller(["--dry-run", "--no-update", "--dir", directory]);
        expect(result.status).toBe(0);
        expect(result.stdout).toContain("--no-update");
    });

    test("with Bun removed from PATH it exits non-zero with OS instructions and creates nothing", () => {
        const parent = makeTempDirectory();
        const missing = join(parent, "alkalines-DASS");
        const result = runInstaller(["--dry-run", "--dir", missing], { PATH: "", HOME: parent });
        expect(result.status).not.toBe(0);
        expect(result.stdout + result.stderr).toContain("Bun was not found on PATH");
        if (process.platform !== "win32") {
            expect(result.stdout + result.stderr).toContain("curl -fsSL https://bun.sh/install | bash");
        }
        expect(existsSync(missing)).toBe(false);
    });
});
