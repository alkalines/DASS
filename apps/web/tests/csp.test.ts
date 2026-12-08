import { describe, expect, test } from "bun:test";
import { buildContentSecurityPolicy, signalingConnectSrcOrigin } from "../src/lib/csp";

describe("app CSP", () => {
  test("connect-src is self plus at most the exact signaling origin (no wildcard)", () => {
    const policy = buildContentSecurityPolicy("abc123", signalingConnectSrcOrigin("wss://dass.example:8080/v1/ws"));
    const connectSrc = policy.split("; ").find((part) => part.startsWith("connect-src"))!;
    expect(connectSrc).toBe("connect-src 'self' wss://dass.example:8080");
    expect(connectSrc).not.toContain("*");
    expect(policy).not.toContain("api.github.com");
    expect(policy).toContain("script-src 'self' 'nonce-abc123'");
    expect(policy).toContain("frame-ancestors 'none'");
  });

  test("without a signaling origin, connect-src is self only", () => {
    const policy = buildContentSecurityPolicy(undefined, undefined);
    expect(policy).toContain("connect-src 'self';");
    expect(policy).not.toContain("nonce-undefined");
  });
});
