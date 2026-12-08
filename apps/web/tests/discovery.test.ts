import { describe, expect, test } from "bun:test";
import { fetchCapabilities } from "../src/server/discovery";

const capabilities = {
  protocol_version: 1,
  stage: "scaffold",
  ready: false,
  signaling_available: false,
  control_plane_available: true,
  authentication_available: true,
  media_available: false,
  e2ee_available: true,
  insecure_local_development: true,
  limits: { max_concurrent_requests: 128, max_control_message_bytes: 16_384 },
};

describe("server-side discovery", () => {
  test("loads /v1/capabilities without credentials", async () => {
    let seenUrl = "";
    let seenHeaders: Headers | undefined;
    const result = await fetchCapabilities("http://backend:8080", (async (url: string, init?: RequestInit) => {
      seenUrl = url;
      seenHeaders = new Headers(init?.headers);
      return Response.json(capabilities);
    }) as unknown as typeof fetch);
    expect(seenUrl).toBe("http://backend:8080/v1/capabilities");
    expect(seenHeaders?.get("authorization")).toBeNull();
    expect(result.available).toBe(true);
    if (result.available) expect(result.capabilities.e2ee_available).toBe(true);
  });

  test("reports unavailable without a backend or on upstream failure", async () => {
    expect(await fetchCapabilities(undefined)).toEqual({ available: false });
    const failed = await fetchCapabilities("http://backend:8080", (async () => new Response("no", { status: 503 })) as unknown as typeof fetch);
    expect(failed).toEqual({ available: false });
    const threw = await fetchCapabilities("http://backend:8080", (async () => {
      throw new Error("down");
    }) as unknown as typeof fetch);
    expect(threw).toEqual({ available: false });
  });
});
