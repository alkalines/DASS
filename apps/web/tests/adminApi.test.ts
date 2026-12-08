import { describe, expect, test } from "bun:test";
import {
  AdminApiError,
  createAdminFetch,
  errorMessage,
  getVersion,
  saveSettings,
  saveUser,
  validateAdminPassword,
  validatePasswordConfirmation,
} from "../src/client/adminApi";

describe("admin API client", () => {
  test("sends explicit Basic credentials only to the admin API and forgets them on abort", async () => {
    const controller = new AbortController();
    const fetchAdmin = createAdminFetch("alice", "example-password", controller.signal, async (path, init) => {
      expect(path).toBe("/admin/api/version");
      expect(new Headers(init?.headers).get("authorization")).toBe(`Basic ${btoa("alice:example-password")}`);
      expect(init?.credentials).toBe("omit");
      expect(init?.redirect).toBe("error");
      return Response.json({ version: "smoke" });
    });
    await expect(getVersion(fetchAdmin)).resolves.toEqual({ version: "smoke" });
    expect(() => fetchAdmin("/admin/api/../../v1/capabilities")).toThrow();
    controller.abort();
    await expect(getVersion(fetchAdmin)).rejects.toThrow();
  });

  test("writes send x-dass-admin and an exact JSON content type", async () => {
    let seenUrl = "";
    let seenInit: RequestInit | undefined;
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      seenUrl = url;
      seenInit = init;
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;
    await saveUser("alice", { password: "correct horse battery", display_name: "Alice" }, fetchImpl);
    expect(seenUrl).toBe("/admin/api/users/alice");
    expect(seenInit?.method).toBe("PUT");
    const headers = seenInit?.headers as Record<string, string>;
    expect(headers["x-dass-admin"]).toBe("1");
    expect(headers["content-type"]).toBe("application/json");
    expect(JSON.parse(seenInit?.body as string).display_name).toBe("Alice");
  });

  test("backend error strings are surfaced unmodified", async () => {
    const fetchImpl = (async () =>
      new Response("Password must contain 12–512 UTF-8 bytes.", { status: 400 })) as unknown as typeof fetch;
    const caught = await saveUser("alice", { password: "short", display_name: null }, fetchImpl).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(caught).toBeInstanceOf(AdminApiError);
    expect(errorMessage(caught)).toBe("Password must contain 12–512 UTF-8 bytes.");

    const lastAdmin = (async () => new Response("cannot remove the last administrator", { status: 400 })) as unknown as typeof fetch;
    const settingsError = await saveSettings({}, lastAdmin).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(errorMessage(settingsError)).toBe("cannot remove the last administrator");
  });

  test("settings save sends the bare settings map", async () => {
    let body = "";
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      body = init?.body as string;
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;
    await saveSettings({ DASS_MAX_SESSIONS: "64" }, fetchImpl);
    expect(JSON.parse(body)).toEqual({ DASS_MAX_SESSIONS: "64" });
  });

  test("password form helpers mirror the backend policy boundaries", () => {
    expect(validateAdminPassword("short")).toContain("12–512");
    expect(validateAdminPassword("a".repeat(12))).toBeUndefined();
    expect(validateAdminPassword("é".repeat(7))).toBeUndefined(); // 14 UTF-8 bytes
    expect(validatePasswordConfirmation("a".repeat(12), "b".repeat(12))).toContain("do not match");
    expect(validatePasswordConfirmation("a".repeat(12), "a".repeat(12))).toBeUndefined();
  });
});
