import { expect, test } from "bun:test";
import { supportedOffer } from "../src/client/spike/peer";

const literal = "a=candidate:1 1 udp 100 192.168.1.8 50100 typ host";
const hidden = "a=candidate:2 1 udp 100 example.local 50101 typ host";

test("explains an mDNS-only offer without exposing the candidate", () => {
  expect(() => supportedOffer(`v=0\r\n${hidden}\r\n`)).toThrow("mDNS");
  expect(() => supportedOffer("v=0\r\n")).toThrow("did not provide a usable UDP address");
});

test("hidden candidates do not consume the usable candidate budget", () => {
  const hiddenLines = Array.from({ length: 17 }, (_, index) => hidden.replace("example", `hidden-${index}`));
  expect(supportedOffer(["v=0", literal, ...hiddenLines, ""].join("\r\n"))).toBe(`v=0\r\n${literal}\r\n`);
});

test("the offer still enforces the backend's candidate-line limit", () => {
  expect(() => supportedOffer(`${literal}\r\n`.repeat(17))).toThrow("limit: 16");
});
