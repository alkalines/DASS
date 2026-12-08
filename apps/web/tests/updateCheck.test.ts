import { describe, expect, test } from "bun:test";
import { findBackendUpdate, parseStrictSemver } from "../src/server/updateCheck";

const release = (tag: string, extra: Record<string, unknown> = {}) => ({
  tag_name: tag,
  draft: false,
  prerelease: false,
  html_url: "https://github.com/alkalines/DASS/releases/tag/v9.9.9",
  assets: [{ name: "backend-image.json", state: "uploaded" }],
  ...extra,
});

describe("update check", () => {
  test("finds a newer stable backend release with the image asset", () => {
    const update = findBackendUpdate([release("v1.2.3"), release("v1.3.0")], "1.2.3");
    expect(update?.version).toBe("1.3.0");
  });

  test("newest qualifying release wins regardless of list order; unuploaded assets do not qualify", () => {
    const update = findBackendUpdate(
      [release("v1.5.0"), release("v1.9.0", { assets: [{ name: "backend-image.json", state: "pending" }] }), release("v1.7.0")],
      "1.2.3",
    );
    expect(update?.version).toBe("1.7.0");
  });

  test("accepts backend- prefixed tags and skips drafts/prereleases", () => {
    const update = findBackendUpdate(
      [release("v2.0.0", { draft: true }), release("backend-v1.5.0", { prerelease: true }), release("backend-v1.4.0")],
      "1.2.3",
    );
    expect(update?.version).toBe("1.4.0");
  });

  test("requires the backend-image.json asset and a strict current semver", () => {
    expect(findBackendUpdate([release("v2.0.0", { assets: [{ name: "other.zip" }] })], "1.2.3")).toBeUndefined();
    expect(findBackendUpdate([release("v2.0.0")], "0.1.0-dev")).toBeUndefined();
    expect(findBackendUpdate([release("v2.0.0")], "1.2.3")).toBeDefined();
    expect(parseStrictSemver("01.2.3")).toBeUndefined();
  });
});
