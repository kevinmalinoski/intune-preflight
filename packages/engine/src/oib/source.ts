import type { Platform } from "@intune-preflight/shared";
import type { OibReleaseInfo } from "./parse.js";

// Which OIB release is "the most recent", and which of its files are policies.
// Pure: the browser does the fetching (apps/web/src/oib/source.ts) and hands
// the JSON in, so this runs in tests the same as in the tab.

/** OIB's platform ids in its `releases.json`, for the platforms Preflight compares. */
const OIB_PLATFORM_ID: Partial<Record<Platform, string>> = { windows: "windows" };

/** The platforms an OIB comparison is offered for (Kevin, 2026-12-01: Windows only in v4). */
export const OIB_PLATFORMS: Platform[] = ["windows"];

export interface OibReleaseChoice extends OibReleaseInfo {
  /** OIB's folder for the platform, e.g. "WINDOWS". */
  folder: string;
  /** OIB's name for the release, e.g. "26H2 Edition - Bug Fix". */
  name?: string;
  releaseDate?: string;
}

interface ReleasesJson {
  platforms?: Array<{
    id?: string;
    folder?: string;
    releases?: Array<{
      version?: string;
      name?: string;
      channel?: string;
      releaseDate?: string;
      tag?: string | null;
      prerelease?: boolean;
    }>;
  }>;
}

/** Orders "4.0.1" after "4.0" after "3.8". */
function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/**
 * The newest stable, tagged release of a platform in OIB's `releases.json`, or
 * undefined when there isn't one. Betas and untagged branch releases are left
 * out: "the most recent release" means one OIB has published as a release.
 */
export function latestOibRelease(releasesJson: unknown, platform: Platform): OibReleaseChoice | undefined {
  const id = OIB_PLATFORM_ID[platform];
  if (!id) return undefined;
  const entry = (releasesJson as ReleasesJson)?.platforms?.find((p) => p.id === id);
  if (!entry?.folder) return undefined;
  const stable = (entry.releases ?? []).filter(
    (r) => r.channel === "stable" && !r.prerelease && typeof r.tag === "string" && typeof r.version === "string"
  );
  stable.sort((a, b) => compareVersions(b.version!, a.version!));
  const r = stable[0];
  if (!r) return undefined;
  return {
    platform,
    version: r.version!,
    tag: r.tag!,
    folder: entry.folder,
    name: r.name,
    releaseDate: r.releaseDate,
  };
}

/** The tag prefix of a platform's OIB releases on GitHub ("windows-v4.0.1"). */
const OIB_TAG_PREFIX: Partial<Record<Platform, string>> = { windows: "windows-v" };

/**
 * The oldest release of each platform laid out as Preflight reads it
 * (`<folder>/IntuneManagement/*.json`). Windows v3.2 and earlier used another
 * layout, so they are not offered.
 */
const OIB_OLDEST: Partial<Record<Platform, string>> = { windows: "3.3" };

/**
 * Every stable OIB release of a platform Preflight can compare with, newest
 * first. `releases.json` names only the newest (with OIB's name for it); the
 * older ones come from GitHub's releases list (`githubReleases`, the API's
 * JSON), by tag. Drafts and pre-releases are left out, and so are releases
 * older than the layout Preflight reads. Without `githubReleases` (GitHub
 * refused the list) it is just the newest.
 */
export function oibReleaseChoices(
  releasesJson: unknown,
  githubReleases: unknown,
  platform: Platform
): OibReleaseChoice[] {
  const latest = latestOibRelease(releasesJson, platform);
  const prefix = OIB_TAG_PREFIX[platform];
  const oldest = OIB_OLDEST[platform];
  if (!latest || !prefix) return latest ? [latest] : [];
  const byTag = new Map<string, OibReleaseChoice>([[latest.tag, latest]]);
  const list = Array.isArray(githubReleases) ? githubReleases : [];
  for (const r of list as Array<{
    tag_name?: unknown;
    draft?: unknown;
    prerelease?: unknown;
    published_at?: unknown;
  }>) {
    if (typeof r.tag_name !== "string" || !r.tag_name.startsWith(prefix) || r.draft || r.prerelease) continue;
    const version = r.tag_name.slice(prefix.length);
    if (!/^\d+(\.\d+)*$/.test(version) || (oldest && compareVersions(version, oldest) < 0)) continue;
    if (byTag.has(r.tag_name)) continue;
    byTag.set(r.tag_name, {
      platform,
      version,
      tag: r.tag_name,
      folder: latest.folder,
      ...(typeof r.published_at === "string" ? { releaseDate: r.published_at.slice(0, 10) } : {}),
    });
  }
  return [...byTag.values()].sort((a, b) => compareVersions(b.version, a.version));
}

/**
 * The policy exports in a release, from GitHub's recursive git tree for its
 * tag: every `.json` under `<folder>/IntuneManagement/`. The manifest, the
 * settings documentation and the scripts sit elsewhere and are not read.
 */
export function oibPolicyPaths(treeJson: unknown, folder: string): string[] {
  const tree = (treeJson as { tree?: Array<{ path?: string; type?: string }> })?.tree ?? [];
  const prefix = `${folder}/IntuneManagement/`;
  return tree
    .filter((t) => t.type === "blob" && t.path?.startsWith(prefix) && t.path.endsWith(".json"))
    .map((t) => t.path!)
    .sort();
}
