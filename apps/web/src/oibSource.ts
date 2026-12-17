// Fetching an Open Intune Baseline release from GitHub, in the tab.
//
// Kevin's decision (2026-12-01): OIB is fetched on an explicit click, never
// bundled. It keeps OIB's GPL-3.0 files out of this MIT project and its builds,
// and "the most recent release" is then literally that. What it costs is one
// request to GitHub's API (the file list of the release's tag) and one per
// policy file to raw.githubusercontent.com, both public, both CORS-open.
//
// What GitHub sees: this browser's IP and the public OIB paths. Nothing from
// the tenant is sent, and the requests carry no referrer and no credentials,
// so not even the page's address goes with them.
//
// Same in all three builds: the self-hosted server never fetches OIB.
import {
  latestOibRelease,
  oibPolicyPaths,
  oibReleaseChoices,
  parseOibRelease,
  type OibRelease,
  type OibReleaseChoice,
} from "@intune-preflight/engine";
import type { Platform } from "@intune-preflight/shared";

const REPO = "SkipToTheEndpoint/OpenIntuneBaseline";
const RAW = `https://raw.githubusercontent.com/${REPO}`;
const API = `https://api.github.com/repos/${REPO}`;
/** Parallel file downloads. Seventy-odd small files; more buys nothing. */
const CONCURRENCY = 6;

const FETCH_OPTIONS: RequestInit = { credentials: "omit", referrerPolicy: "no-referrer", cache: "no-cache" };

async function getJson(url: string, signal?: AbortSignal): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, { ...FETCH_OPTIONS, signal });
  } catch (err) {
    if ((err as Error).name === "AbortError") throw err;
    throw new Error("Couldn't reach GitHub. OIB is downloaded from github.com when you load it.");
  }
  if ((res.status === 403 || res.status === 429) && url.startsWith(API)) {
    throw new Error(
      "GitHub's limit for unauthenticated requests from this network (60 an hour) has been reached. Try again later."
    );
  }
  if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${url}`);
  return res.json();
}

/** The newest stable OIB release for a platform, from OIB's own releases.json. */
export async function findLatestOibRelease(platform: Platform, signal?: AbortSignal): Promise<OibReleaseChoice> {
  const releases = await getJson(`${RAW}/main/releases.json`, signal);
  const choice = latestOibRelease(releases, platform);
  if (!choice) throw new Error(`OIB has no stable release for ${platform}.`);
  return choice;
}

/**
 * Every OIB release Preflight can compare with, newest first: releases.json
 * for the newest, GitHub's releases list for the rest. Fetched only when
 * asked ("Older versions…"). If GitHub refuses the list, just the newest.
 */
export async function listOibReleases(platform: Platform, signal?: AbortSignal): Promise<OibReleaseChoice[]> {
  const [releases, github] = await Promise.all([
    getJson(`${RAW}/main/releases.json`, signal),
    getJson(`${API}/releases?per_page=100`, signal).catch((e: Error) => {
      if (e.name === "AbortError") throw e;
      return null;
    }),
  ]);
  const choices = oibReleaseChoices(releases, github, platform);
  if (choices.length === 0) throw new Error(`OIB has no stable release for ${platform}.`);
  return choices;
}

// Held for the tab's life, like the tenant data: switching modes or tabs
// doesn't download the release again.
const loaded = new Map<string, OibRelease>();

/** A whole release: its file list, then every policy export, parsed. */
export async function fetchOibRelease(
  choice: OibReleaseChoice,
  onProgress?: (done: number, total: number) => void,
  signal?: AbortSignal
): Promise<OibRelease> {
  const cached = loaded.get(choice.tag);
  if (cached) return cached;

  const tree = await getJson(`${API}/git/trees/${encodeURIComponent(choice.tag)}?recursive=1`, signal);
  const paths = oibPolicyPaths(tree, choice.folder);
  if (paths.length === 0) throw new Error(`No policy files found in OIB ${choice.tag}.`);

  const files: { path: string; json: unknown }[] = new Array(paths.length);
  let next = 0;
  let done = 0;
  onProgress?.(0, paths.length);
  const worker = async () => {
    while (next < paths.length) {
      const i = next++;
      const url = `${RAW}/${encodeURIComponent(choice.tag)}/${paths[i].split("/").map(encodeURIComponent).join("/")}`;
      files[i] = { path: paths[i], json: await getJson(url, signal) };
      onProgress?.(++done, paths.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, paths.length) }, worker));

  const release = parseOibRelease({ platform: choice.platform, version: choice.version, tag: choice.tag }, files);
  loaded.set(choice.tag, release);
  return release;
}

/** The release's page on GitHub. */
export const oibReleaseUrl = (tag: string) => `https://github.com/${REPO}/releases/tag/${encodeURIComponent(tag)}`;
