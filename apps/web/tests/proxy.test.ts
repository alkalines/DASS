import { describe, expect, test } from "bun:test";
import { forwardAdminApi, forwardWebSession } from "../src/server/proxy";
import type { RuntimeWebConfig } from "../src/server/runtimeConfigTypes";

const config: RuntimeWebConfig = {
  backendUrl: "http://backend.internal:8080",
  signalingUrl: "wss://dass.example/v1/ws",
  backendConfigured: true,
};

describe("admin proxy", () => {
  test("session cookies are relayed only on the remembered sign-in endpoint", async () => {
    const observed: (string | null)[] = [];
    const cookie = "__Secure-dass-session=opaque; Path=/web/api/session; HttpOnly; Secure; SameSite=Strict";
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      observed.push(new Headers(init?.headers).get("cookie"));
      return new Response(null, { headers: { "set-cookie": cookie } });
    }) as unknown as typeof fetch;
    const headers = { cookie: "other=secret; __Secure-dass-session=opaque" };
    const session = await forwardWebSession(new Request("http://web.example/web/api/session", { method: "PUT", headers }), { config, fetchImpl });
    const admin = await forwardAdminApi(new Request("http://web.example/admin/api/status", { headers }), { config, fetchImpl });
    expect(observed).toEqual(["__Secure-dass-session=opaque", null]);
    expect(session.headers.get("set-cookie")).toBe(cookie);
    expect(admin.headers.get("set-cookie")).toBeNull();
  });

  test("passes through a 401 Basic challenge and preserves no-store", async () => {
    const upstream = async () =>
      new Response("sign in required", {
        status: 401,
        headers: {
          "www-authenticate": 'Basic realm="DASS administration", charset="UTF-8"',
          "cache-control": "no-store",
          "content-security-policy": "default-src 'none'",
        },
      });
    const response = await forwardAdminApi(
      new Request("http://web.example/admin/api/status"),
      { config, fetchImpl: upstream as unknown as typeof fetch },
    );
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain("DASS administration");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-security-policy")).toBe("default-src 'none'");
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(await response.text()).toBe("sign in required");
  });

  test("forwards Authorization and x-dass-admin verbatim, adding nothing", async () => {
    let seenUrl = "";
    let seenInit: RequestInit | undefined;
    const upstream = async (url: string, init?: RequestInit) => {
      seenUrl = url;
      seenInit = init;
      return new Response(null, { status: 204 });
    };
    const response = await forwardAdminApi(
      new Request("http://web.example/admin/api/users/alice?x=1", {
        method: "PUT",
        headers: {
          authorization: "Basic dGVzdA==",
          "x-dass-admin": "1",
          "content-type": "application/json",
        },
        body: JSON.stringify({ password: null, display_name: "Alice" }),
      }),
      { config, fetchImpl: upstream as unknown as typeof fetch },
    );
    expect(response.status).toBe(204);
    expect(seenUrl).toBe("http://backend.internal:8080/admin/api/users/alice?x=1");
    const headers = seenInit?.headers as Headers;
    expect(headers.get("authorization")).toBe("Basic dGVzdA==");
    expect(headers.get("x-dass-admin")).toBe("1");
    expect(headers.get("content-type")).toBe("application/json");
    expect(await new Response(seenInit?.body as BodyInit).text()).toContain("Alice");
  });

  test("does not invent x-dass-admin for a write that lacks it", async () => {
    let seenHeader: string | null = "unset";
    const upstream = async (_url: string, init?: RequestInit) => {
      seenHeader = new Headers(init?.headers).get("x-dass-admin");
      // Mimic the Rust gate: writes without the header are refused.
      return new Response("write refused", { status: 403 });
    };
    const response = await forwardAdminApi(
      new Request("http://web.example/admin/api/settings", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
      { config, fetchImpl: upstream as unknown as typeof fetch },
    );
    expect(seenHeader).toBeNull();
    expect(response.status).toBe(403);
  });

  test("fails closed with a configuration error when no backend is configured", async () => {
    const response = await forwardAdminApi(new Request("http://web.example/admin/api/status"), {
      config: { backendUrl: undefined, signalingUrl: undefined, backendConfigured: false },
    });
    expect(response.status).toBe(503);
    expect(await response.text()).toContain("DASS_BACKEND_URL");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  test("passes the configured CA and certificate name to loopback HTTPS", async () => {
    let seenTls: unknown;
    const upstream = async (url: string, init?: RequestInit & { tls?: { ca?: string; serverName?: string } }) => {
      expect(url).toBe("https://127.0.0.1:8080/admin/api/version");
      seenTls = init?.tls;
      return new Response(null, { status: 204 });
    };
    await forwardAdminApi(new Request("http://web.example/admin/api/version"), {
      config: { backendUrl: "https://127.0.0.1:8080", signalingUrl: undefined, backendConfigured: true },
      fetchImpl: upstream as unknown as typeof fetch,
      tls: { ca: "test CA", serverName: "dass.example" },
    });
    expect(seenTls).toEqual({ ca: "test CA", serverName: "dass.example" });
  });

  test("rejects oversized bodies instead of forwarding them", async () => {
    const response = await forwardAdminApi(
      new Request("http://web.example/admin/api/settings", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: "x".repeat(70_000),
      }),
      { config, fetchImpl: (async () => new Response(null, { status: 204 })) as unknown as typeof fetch },
    );
    expect(response.status).toBe(413);
  });
});
