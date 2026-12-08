// Release update check, reimplementing updates.js from the embedded
// panel. Decision (task 3.2): the GitHub releases fetch runs server-side
// in dass-web (same-origin Nitro route /api/update-check) instead of a
// direct browser fetch, so the app CSP never needs an
// https://api.github.com connect-src allowance. The Rust /admin/api/*
// CSP is unchanged either way.

export interface BackendUpdate {
  version: string;
  url: string;
}

interface GithubReleaseAsset {
  name?: unknown;
  state?: unknown;
}

interface GithubRelease {
  tag_name?: unknown;
  draft?: unknown;
  prerelease?: unknown;
  html_url?: unknown;
  assets?: unknown;
}

const STRICT_SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const RELEASE_TAG = /^(?:backend-)?v(\d+\.\d+\.\d+)$/;

export function parseStrictSemver(value: string): [number, number, number] | undefined {
  const match = STRICT_SEMVER.exec(value);
  if (!match) return undefined;
  const parts = [Number(match[1]), Number(match[2]), Number(match[3])];
  return parts.every((part) => Number.isSafeInteger(part)) ? (parts as [number, number, number]) : undefined;
}

function isNewer(candidate: [number, number, number], current: [number, number, number]): boolean {
  for (let index = 0; index < 3; index++) {
    const candidatePart = candidate[index]!;
    const currentPart = current[index]!;
    if (candidatePart !== currentPart) return candidatePart > currentPart;
  }
  return false;
}

/** Mirrors updates.js availableBackendUpdate: newest stable, uploaded
 * backend-image.json asset, explicit non-draft/non-prerelease flags. */
export function findBackendUpdate(releases: unknown, currentVersion: string): BackendUpdate | undefined {
  if (!Array.isArray(releases) || releases.length > 100) return undefined;
  let newest: [number, number, number] | undefined = parseStrictSemver(currentVersion);
  if (!newest) return undefined;
  let result: BackendUpdate | undefined;
  for (const entry of releases as GithubRelease[]) {
    if (typeof entry !== "object" || entry === null) continue;
    if (entry.draft !== false || entry.prerelease !== false) continue;
    if (typeof entry.tag_name !== "string") continue;
    const tagMatch = RELEASE_TAG.exec(entry.tag_name);
    if (!tagMatch) continue;
    const candidate = parseStrictSemver(tagMatch[1]!);
    if (!candidate || !isNewer(candidate, newest)) continue;
    const assets = Array.isArray(entry.assets) ? (entry.assets as GithubReleaseAsset[]) : [];
    if (!assets.some((asset) => asset && asset.name === "backend-image.json" && asset.state === "uploaded")) continue;
    newest = candidate;
    result = {
      version: tagMatch[1]!,
      url:
        typeof entry.html_url === "string"
          ? entry.html_url
          : `https://github.com/alkalines/DASS/releases/tag/${entry.tag_name}`,
    };
  }
  return result;
}

export async function fetchBackendUpdate(
  currentVersion: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 5_000,
): Promise<BackendUpdate | undefined> {
  try {
    const response = await fetchImpl("https://api.github.com/repos/alkalines/DASS/releases?per_page=100", {
      headers: { accept: "application/vnd.github+json", "user-agent": "dass-web-update-check" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return undefined;
    const releases: unknown = await response.json();
    return findBackendUpdate(releases, currentVersion);
  } catch {
    return undefined;
  }
}
