import { expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const entrypoint = resolve(import.meta.dir, "../../docker/pterodactyl/entrypoint.sh");

// Redirect only the Wings mount for local shell checks. The actual image
// and arbitrary runtime UID still need Docker/Wings acceptance tests.
const entrypointWrapper = `
            cd() {
                if [[ "$1" == /home/container ]]; then
                    builtin cd "$TEST_CONTAINER_HOME"
                else
                    builtin cd "$@"
                fi
            }
            source "$1"
        `;

function withEntrypoint(
    environment: Record<string, string> | ((directory: string) => Record<string, string>),
    check: (result: ReturnType<typeof spawnSync>, directory: string) => void,
) {
    const directory = mkdtempSync(join(tmpdir(), "dass-entrypoint-"));
    try {
        const resolvedEnvironment = typeof environment === "function" ? environment(directory) : environment;
        const result = spawnSync("/bin/bash", ["-c", entrypointWrapper, "entrypoint-test", entrypoint], {
            encoding: "utf8",
            env: {
                PATH: process.env.PATH,
                TEST_CONTAINER_HOME: directory,
                DASS_DATABASE_FILE: join(directory, "data/dass.sqlite3"),
                ...resolvedEnvironment,
            },
        });
        check(result, directory);
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
}

function writeStub(directory: string, name: string, script: string): string {
    const path = join(directory, name);
    writeFileSync(path, script);
    chmodSync(path, 0o755);
    return path;
}

test("prepares private data directory, mount working directory and allocation", () => {
    withEntrypoint({
        SERVER_PORT: "8443",
        STARTUP: `/bin/bash -c 'printf "%s\\n" "$PWD" "$HOME" "$TZ" "$DASS_LISTEN_ADDR" "$DASS_ADMIN_DATA_FILE"'`,
    }, (result, directory) => {
        expect(result.status).toBe(0);
        expect(result.stdout).toBe(`Starting DASS.\n${directory}\n/home/container\nUTC\n0.0.0.0:8443\n/home/container/data/policy.json\n`);
        expect(statSync(join(directory, "data")).mode & 0o777).toBe(0o700);
    });
});

test("expands repeated quoted placeholders without executing their contents or logging them", () => {
    const value = 'private value $(touch SHOULD_NOT_EXIST); `id` $HOME "quoted"';
    withEntrypoint({
        OPTION: value,
        STARTUP: `/usr/bin/printf '%s\\n' "{{OPTION}}" "{{OPTION}}"`,
    }, (result, directory) => {
        expect(result.status).toBe(0);
        expect(result.stdout).toBe(`Starting DASS.\n${value}\n${value}\n`);
        expect(existsSync(join(directory, "SHOULD_NOT_EXIST"))).toBe(false);
        expect(result.stderr).toBe("");
    });
});

test("preserves explicit listen address and timezone", () => {
    withEntrypoint({
        DASS_LISTEN_ADDR: "127.0.0.1:9443",
        TZ: "Europe/Paris",
        STARTUP: `/bin/bash -c 'printf "%s\\n" "$DASS_LISTEN_ADDR" "$TZ"'`,
    }, result => {
        expect(result.status).toBe(0);
        expect(result.stdout).toBe("Starting DASS.\n127.0.0.1:9443\nEurope/Paris\n");
    });
});

test("rejects missing or malformed egg variables", () => {
    for (const placeholder of ["{{MISSING}}", "{{INVALID-NAME}}", "{{UNCLOSED"]) {
        withEntrypoint({ STARTUP: `/usr/bin/printf '%s' '${placeholder}'` }, result => {
            expect(result.status).toBe(1);
            expect(result.stdout).toBe("");
        });
    }
});

test("allows empty values and preserves process exit status", () => {
    withEntrypoint({ OPTION: "", STARTUP: `/usr/bin/printf '<%s>' "{{OPTION}}"` }, result => {
        expect(result.status).toBe(0);
        expect(result.stdout).toBe("Starting DASS.\n<>");
    });
    withEntrypoint({ STARTUP: "/bin/bash -c 'exit 42'" }, result => {
        expect(result.status).toBe(42);
    });
});

test("replaces the entrypoint process rather than leaving a signal-blocking wrapper", () => {
    withEntrypoint({ STARTUP: `/bin/bash -c 'printf "%s" "$$"'` }, result => {
        expect(result.status).toBe(0);
        expect(result.stdout).toBe(`Starting DASS.\n${result.pid}`);
    });
});

test("default server startup runs backend and web UI with derived loopback wiring", () => {
    withEntrypoint(directory => ({
        SERVER_PORT: "8443",
        DASS_RTC_ADVERTISED_IP: "203.0.113.10",
        DASS_TLS_CERT_FILE: "/home/container/tls/fullchain.pem",
        DASS_BACKEND_BINARY: writeStub(directory, "dass-backend-stub",
            "#!/bin/bash\nprintf '%s\\n' \"$DASS_LISTEN_ADDR\" \"$DASS_WEB_UPSTREAM_ADDR\" \"$DASS_WEB_ORIGINS\" > backend-env.txt\nsleep 0.2\nexit 7\n"),
        DASS_WEB_BINARY: writeStub(directory, "dass-web-stub",
            "#!/bin/bash\nprintf '%s\\n' \"$HOST\" \"$PORT\" \"$DASS_BACKEND_URL\" \"$DASS_WEB_URL\" \"$DASS_BACKEND_TLS_CA_FILE\" \"$DASS_BACKEND_TLS_SERVER_NAME\" > web-env.txt\nexec sleep 5\n"),
        STARTUP: "/usr/local/bin/dass-backend",
    }), (result, directory) => {
        expect(result.status).toBe(7);
        expect(result.stdout).toBe(
            "Starting DASS.\nDASS server mode: backend on 0.0.0.0:8443, web UI relay upstream 127.0.0.1:3000, public web origin https://203.0.113.10:8443.\n",
        );
        expect(readFileSync(join(directory, "backend-env.txt"), "utf8")).toBe(
            "0.0.0.0:8443\n127.0.0.1:3000\nhttps://203.0.113.10:8443,http://127.0.0.1:8443,http://localhost:8443\n",
        );
        expect(readFileSync(join(directory, "web-env.txt"), "utf8")).toBe(
            "127.0.0.1\n3000\nhttps://127.0.0.1:8443\nhttps://203.0.113.10:8443\n/home/container/tls/fullchain.pem\n203.0.113.10\n",
        );
    });
});

test("default server startup honors explicit web wiring overrides", () => {
    withEntrypoint(directory => ({
        SERVER_PORT: "8443",
        DASS_ADVERTISED_IP: "198.51.100.9",
        DASS_RTC_ADVERTISED_IP: "203.0.113.10",
        DASS_WEB_ORIGINS: "https://ui.example:8443",
        DASS_BACKEND_URL: "https://backend.internal:9443",
        DASS_WEB_URL: "https://ui.example:8443",
        DASS_BACKEND_TLS_CA_FILE: "/home/container/tls/ca.pem",
        DASS_BACKEND_TLS_SERVER_NAME: "backend.internal",
        DASS_TLS_CERT_FILE: "/home/container/tls/fullchain.pem",
        DASS_BACKEND_BINARY: writeStub(directory, "dass-backend-stub",
            "#!/bin/bash\nprintf '%s\\n' \"$DASS_LISTEN_ADDR\" \"$DASS_WEB_UPSTREAM_ADDR\" \"$DASS_WEB_ORIGINS\" > backend-env.txt\nsleep 0.2\nexit 0\n"),
        DASS_WEB_BINARY: writeStub(directory, "dass-web-stub",
            "#!/bin/bash\nprintf '%s\\n' \"$HOST\" \"$PORT\" \"$DASS_BACKEND_URL\" \"$DASS_WEB_URL\" \"$DASS_BACKEND_TLS_CA_FILE\" \"$DASS_BACKEND_TLS_SERVER_NAME\" > web-env.txt\nexec sleep 5\n"),
        STARTUP: "/usr/local/bin/dass-backend",
    }), (result, directory) => {
        expect(result.status).toBe(0);
        expect(readFileSync(join(directory, "backend-env.txt"), "utf8")).toBe(
            "0.0.0.0:8443\n127.0.0.1:3000\nhttps://ui.example:8443\n",
        );
        expect(readFileSync(join(directory, "web-env.txt"), "utf8")).toBe(
            "127.0.0.1\n3000\nhttps://backend.internal:9443\nhttps://ui.example:8443\n/home/container/tls/ca.pem\nbackend.internal\n",
        );
    });
});

test("forwards a stop signal to the backend and exits cleanly", async () => {
    const directory = mkdtempSync(join(tmpdir(), "dass-entrypoint-"));
    const backendBinary = writeStub(directory, "dass-backend-stub",
        "#!/bin/bash\ntrap 'printf \"%s\\n\" term > backend-signal.txt; exit 0' TERM\ntrap 'printf \"%s\\n\" int > backend-signal.txt; exit 0' INT\nprintf \"%s\\n\" ready > backend-ready.txt\nwhile true; do sleep 0.1; done\n");
    const webBinary = writeStub(directory, "dass-web-stub",
        "#!/bin/bash\nprintf \"%s\\n\" ready > web-ready.txt\nexec sleep 30\n");
    const child = spawn("/bin/bash", ["-c", entrypointWrapper, "entrypoint-test", entrypoint], {
        env: {
            PATH: process.env.PATH,
            TEST_CONTAINER_HOME: directory,
            DASS_DATABASE_FILE: join(directory, "data/dass.sqlite3"),
            SERVER_PORT: "8443",
            DASS_RTC_ADVERTISED_IP: "203.0.113.10",
            DASS_BACKEND_BINARY: backendBinary,
            DASS_WEB_BINARY: webBinary,
            STARTUP: "/usr/local/bin/dass-backend",
        },
    });
    try {
        const exited = new Promise<number | null>(resolveExit => {
            child.once("exit", code => resolveExit(code));
        });
        const deadline = Date.now() + 5000;
        while (!(existsSync(join(directory, "backend-ready.txt")) && existsSync(join(directory, "web-ready.txt")))) {
            if (Date.now() > deadline) {
                throw new Error("stub backend and web UI did not start");
            }
            await new Promise(resolveDelay => setTimeout(resolveDelay, 25));
        }
        child.kill("SIGINT");
        expect(await exited).toBe(0);
        expect(readFileSync(join(directory, "backend-signal.txt"), "utf8")).toBe("term\n");
    } finally {
        child.kill("SIGKILL");
        rmSync(directory, { recursive: true, force: true });
    }
});
