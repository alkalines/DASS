import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const srcDir = join(import.meta.dir, "..", "src");

function readSource(relative: string): string {
  return readFileSync(join(srcDir, relative), "utf8");
}

describe("browser safety source invariants", () => {
  test("no microphone capture is requested anywhere in the browser client", () => {
    for (const file of ["components/callRoom.tsx", "client/publishSession.ts", "client/watchSession.ts", "client/browserSession.ts"]) {
      expect(readSource(file)).not.toContain(".getUserMedia(");
      expect(readSource(file)).not.toContain("getUserMedia({");
    }
  });

  test("passwords are never written to web storage or cookies", () => {
    const combined = [
      readSource("components/callRoom.tsx"),
      readSource("client/browserSession.ts"),
      readSource("client/browserIdentity.ts"),
      readSource("client/adminApi.ts"),
    ].join("\n");
    expect(combined).not.toContain("localStorage.setItem");
    expect(combined).not.toContain("sessionStorage.setItem");
    expect(combined).not.toContain("document.cookie");
  });

  test("request logging records method/path/status only, never headers or query", () => {
    const server = readSource("server.ts");
    expect(server).toContain("[dass-web] ");
    expect(server).toContain("logRequest");
    expect(server).not.toContain("request.headers");
    expect(server).not.toContain("search");
  });

  test("the room survives reloads via the link, and pending watches say so", () => {
    const index = readSource("components/callRoom.tsx");
    expect(readSource("routes/__root.tsx")).toContain("validateSearch");
    expect(index).toContain("search: { room: nextRoom }");
    expect(index).toContain("Waiting for the publisher to approve");
    expect(index).toContain("Your share");
  });

  test("share start goes through getDisplayMedia only, after capability checks", () => {
    const index = readSource("components/callRoom.tsx");
    expect(index).toContain("getDisplayMedia");
    expect(index).toContain("canShare");
  });

  test("session restore releases the in-flight slot when no session is entered", () => {
    // Regression: the ordinary signed-out restore resolves with no saved
    // account (204), which used to leave the controller set and make manual
    // sign-in silently return without making any request.
    const session = readSource("client/webSession.tsx");
    expect(session).toContain("let entered = false;");
    expect(session).toContain("if (!entered && cancellation.current === controller) cancellation.current = undefined;");
    expect(session).not.toContain("if (cancellation.current) return;");
    expect(session).toContain("already in progress");
  });

  test("copied protocol types match the generated Rust protocol byte-for-byte", () => {
    const repoRoot = join(import.meta.dir, "..", "..", "..");
    for (const name of ["signaling.ts", "validate.ts"]) {
      const copy = readFileSync(join(srcDir, "client", "protocol", name), "utf8");
      const generated = readFileSync(join(repoRoot, "crates", "protocol", "generated", name), "utf8");
      expect(copy).toBe(generated);
    }
  });
});
