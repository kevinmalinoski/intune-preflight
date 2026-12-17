import type { CspSetting, Platform } from "@intune-preflight/shared";
import { flattenSettingsCatalogEntries, flattenToCspSettings } from "../normalize.js";

// Turns an Open Intune Baseline release into reference policies the comparison
// can read: the OIB JSON runs through the SAME normalisers a connected tenant
// goes through, so both sides land on one setting identity (a Settings Catalog
// definition id, or `<odataType>:<property>` for a legacy template).
//
// OIB (github.com/SkipToTheEndpoint/OpenIntuneBaseline, by James Robinson,
// GPL-3.0) publishes each policy as an IntuneManagement export: the raw Graph
// object. Nothing of OIB is bundled here; the browser fetches a release and
// hands the files in. See docs/design/v4-oib-comparison.md.

/** One file of an OIB release, as fetched: its repository path and parsed JSON. */
export interface OibSourceFile {
  /** e.g. "WINDOWS/IntuneManagement/SettingsCatalog/Win - OIB - ... - v4.0.json" */
  path: string;
  json: unknown;
}

/** Which OIB release this is, from OIB's own `releases.json`. */
export interface OibReleaseInfo {
  platform: Platform;
  /** OIB's version string, e.g. "4.0.1". */
  version: string;
  /** The git tag the files were read at, e.g. "windows-v4.0.1". */
  tag: string;
}

export type OibPolicyType = "settingsCatalog" | "template";

export interface OibPolicy {
  /** OIB's own id for the policy, from `OIBID:<guid>` in its description. */
  oibId?: string;
  /** OIB's policy name, e.g. "Win - OIB - ES - Defender Antivirus - D - AV Configuration - v4.0". */
  name: string;
  type: OibPolicyType;
  /**
   * Set on policies OIB ships as alternatives of which a device gets one: the
   * update rings ("Ring 1 - Pilot", "Ring 2 - UAT", "Ring 3 - Production").
   * Every member of a family has the same value here.
   */
  family?: string;
  /** Where the file sits in the OIB repository. */
  path: string;
  settings: CspSetting[];
}

export interface OibRelease extends OibReleaseInfo {
  policies: OibPolicy[];
  /** Files that were read but not used, and why. */
  skipped: { path: string; reason: string }[];
}

/**
 * Keys an IntuneManagement export adds to a Graph object that are not settings:
 * OData actions (`#microsoft.graph.assign`), and navigation collections that a
 * tenant's loader never reads as settings either.
 */
const EXPORT_ONLY_KEYS = new Set(["assignments", "scheduledActionsForRule", "settings", "technologies", "platforms"]);

/** Graph's "no date" sentinel, carried by update rings' pause fields. Not a setting. */
const EMPTY_DATE = /^0001-01-01T/;

const OIB_ID = /OIBID:\s*([0-9A-Fa-f-]{36})/;
const RING = /\bRing \d+ - [^-]+?(?= - |$)/;

function oibIdOf(description: unknown): string | undefined {
  return typeof description === "string" ? description.match(OIB_ID)?.[1]?.toUpperCase() : undefined;
}

/** The family a ring policy belongs to: its name with the ring and the version taken out. */
export function oibFamilyOf(name: string): string | undefined {
  if (!RING.test(name)) return undefined;
  return name
    .replace(RING, "Ring *")
    .replace(/ - v[\d.]+$/, "")
    .trim();
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseSettingsCatalog(json: Record<string, unknown>): CspSetting[] {
  const entries = (json["settings"] as Array<{ settingInstance?: Record<string, unknown> }>).filter((e) =>
    isObject(e?.settingInstance)
  );
  return flattenSettingsCatalogEntries(entries);
}

function parseTemplate(json: Record<string, unknown>): CspSetting[] {
  const graphObject: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(json)) {
    if (key.startsWith("#") || EXPORT_ONLY_KEYS.has(key)) continue;
    graphObject[key] = value;
  }
  return flattenToCspSettings(graphObject).filter((s) => !EMPTY_DATE.test(s.value));
}

/** One OIB export as a reference policy, or the reason it isn't one. */
export function parseOibPolicy(file: OibSourceFile): OibPolicy | { skipped: string } {
  const json = file.json;
  if (!isObject(json)) return { skipped: "not a JSON object" };
  const name = (json["name"] ?? json["displayName"]) as string | undefined;
  if (!name) return { skipped: "no policy name" };

  let type: OibPolicyType;
  let settings: CspSetting[];
  if (Array.isArray(json["settings"])) {
    type = "settingsCatalog";
    settings = parseSettingsCatalog(json);
  } else if (typeof json["@odata.type"] === "string") {
    type = "template";
    settings = parseTemplate(json);
  } else {
    return { skipped: "neither a Settings Catalog policy nor a Graph template object" };
  }
  if (settings.length === 0) return { skipped: "no settings configured" };

  return {
    oibId: oibIdOf(json["description"]),
    name,
    type,
    family: oibFamilyOf(name),
    path: file.path,
    settings,
  };
}

/**
 * A whole release: every policy export in it, in name order. Files that aren't
 * policy exports (a manifest, a README) are reported in `skipped`, not thrown on,
 * so one odd file in a future release doesn't lose the rest.
 */
export function parseOibRelease(info: OibReleaseInfo, files: OibSourceFile[]): OibRelease {
  const policies: OibPolicy[] = [];
  const skipped: OibRelease["skipped"] = [];
  for (const file of files) {
    const parsed = parseOibPolicy(file);
    if ("skipped" in parsed) skipped.push({ path: file.path, reason: parsed.skipped });
    else policies.push(parsed);
  }
  policies.sort((a, b) => a.name.localeCompare(b.name));
  return { ...info, policies, skipped };
}
