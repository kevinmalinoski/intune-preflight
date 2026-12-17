/**
 * Setting-level coverage: does a TARGET policy set configure every setting a
 * REFERENCE policy set configures, and to the same value?
 *
 * Built for two callers that ask the same question of different references:
 *
 *  - Snapshots' cross-tenant compare: the reference is another tenant's
 *    snapshot (a client's, or a golden tenant), the target is this one.
 *  - The Open Intune Baseline comparison: the reference is the OIB's policies.
 *
 * Neither cares what the policies are called or how the settings are split
 * between them -- every org does that differently. So nothing here keys on a
 * policy. Each setting is matched on its tenant-independent identity
 * (`settingIdentity`) anywhere in the target, and the target's values for it
 * are judged against the reference's.
 *
 * Pure and I/O-free like the rest of the engine: settings in, a report out.
 *
 * Usage:
 *
 *   const reference = coverageInputsFromPolicies(refTenant.policies, { platform: "windows" });
 *   const target = coverageInputsFromPolicies(myTenant.policies, { platform: "windows" });
 *   const report = compareSettingCoverage(reference, target);
 *   report.summary.configuredPercent; // e.g. 87: settings an assigned policy configures
 *   report.rows;                      // one per reference setting
 */
import type { CspSetting, IntunePolicy, Platform, PolicyKind } from "@intune-preflight/shared";
import { rowsToCsv } from "./baseline.js";
import { rowsToXlsx, sheetsToXlsx } from "./xlsx.js";

/** Where a setting came from. Carried through to the report so a row can name its policies. */
export interface CoverageSource {
  policyId: string;
  policyName: string;
  kind: PolicyKind;
  platform: Platform;
  /** The policy has at least one include assignment. A setting in an unassigned policy reaches no device. */
  assigned: boolean;
  /** The policy is a deprecated device-configuration template (see IntunePolicy.legacyTemplate). */
  legacyTemplate?: boolean;
}

/** One configured setting, with its source. The input unit for both sides. */
export interface CoverageSetting {
  setting: CspSetting;
  source: CoverageSource;
}

/**
 * The policy model a setting is configured through. Values are compared
 * literally only within one model; across models they go through the CSP
 * value buckets (see `compareValues`).
 */
export type SettingModel = "catalog" | "omaUri" | "template" | "intent";

/**
 * A setting's tenant-independent identity.
 *
 * - `key` is the primary key: a Settings Catalog definition id, an OMA-URI's
 *   canonical CSP node, or a legacy `<type>:<property>` / intent definition id.
 *   Equal keys are the same setting in any tenant.
 * - `cspKey` is the canonical CSP node (`csp:<node>`) when one is known, which
 *   is what lets a setting configured through a different model match: an
 *   OMA-URI, or a crosswalked legacy template property, against a Settings
 *   Catalog definition with the same CSP path.
 * - `comparable` is false for settings whose id is scoped to one policy
 *   (Wi-Fi, VPN, certificate and custom payload profiles, platform scripts).
 *   Two Wi-Fi profiles are two networks, so there is nothing to match them on
 *   across tenants; they are listed as not compared rather than as missing.
 */
export interface SettingIdentity {
  key: string;
  cspKey?: string;
  model: SettingModel;
  comparable: boolean;
}

/**
 * Per reference setting. The first four are judged on the target's ASSIGNED
 * policies only: a setting in a policy with no assignment reaches no device,
 * so it doesn't count as covered. Those are reported as `unassigned`.
 */
export type CoverageStatus =
  /** Configured in assigned target policies, and every value agrees with the reference. */
  | "match"
  /** Configured in assigned target policies, and every value differs from the reference. */
  | "different"
  /** Configured in several assigned target policies that disagree: some agree with the reference, some don't. */
  | "mixed"
  /** Configured in an assigned target policy of another model whose value can't be mapped to the reference's. */
  | "unverifiable"
  /** Configured in the target, but only in policies with no assignment. Not counted as configured. */
  | "unassigned"
  /** Not configured anywhere in the target. */
  | "missing";

export interface CoverageTargetEntry {
  value: string;
  /** How this entry's value compares with the reference. */
  verdict: "same" | "different" | "unverifiable";
  /** Found by the primary key, or only through the shared CSP node (a different policy model). */
  matchedBy: "key" | "csp";
  settingId: string;
  source: CoverageSource;
}

export interface CoverageRow {
  /** The reference setting's primary identity key. */
  key: string;
  displayName: string;
  cspArea: string;
  cspPath?: string;
  status: CoverageStatus;
  /** Distinct reference values. More than one means the reference disagrees with itself. */
  referenceValues: string[];
  /** The reference policies configuring it. */
  referenceSources: CoverageSource[];
  /**
   * Every target setting found for it, assigned or not (see each entry's
   * `source.assigned`). Empty when `missing`.
   */
  target: CoverageTargetEntry[];
}

/** A reference setting that has no tenant-independent identity, so wasn't compared. */
export interface NotComparedRow {
  settingId: string;
  displayName: string;
  cspArea: string;
  source: CoverageSource;
}

export interface CoverageSummary {
  /** Comparable reference settings: the denominator for both percentages. */
  total: number;
  match: number;
  different: number;
  mixed: number;
  unverifiable: number;
  /** Configured only in unassigned target policies. Not part of `configured`. */
  unassigned: number;
  missing: number;
  /** Settings configured in at least one assigned target policy: total - unassigned - missing. */
  configured: number;
  /** configured / total, 0-100, rounded down so 99.6% never reads as 100. 100 when total is 0. */
  configuredPercent: number;
  /** match / total, 0-100, rounded down. 100 when total is 0. */
  matchPercent: number;
  /** Reference settings left out of `total` because they have no tenant-independent identity. */
  notCompared: number;
}

export interface SettingCoverageReport {
  summary: CoverageSummary;
  /** One per comparable reference setting, sorted by CSP area then name. */
  rows: CoverageRow[];
  notCompared: NotComparedRow[];
}

/** The setting's policy model, from its settingId scheme. Mirrors `modelOf` in baseline.ts's cross-model pass. */
function modelOf(settingId: string): SettingModel {
  if (settingId.startsWith("omaUri:")) return "omaUri";
  if (settingId.startsWith("endpointSecurity:")) return "intent";
  return settingId.includes(":") ? "template" : "catalog";
}

/**
 * The identity a setting is matched on. `policyId` is the setting's own
 * policy: additive profile types put it inside the settingId
 * (`<type>:<policyId>:<key>`), and that is how they are recognised as
 * per-policy and so not comparable.
 */
export function settingIdentity(setting: CspSetting, policyId: string): SettingIdentity {
  const id = setting.settingId;
  const cspKey = setting.cspNode ? `csp:${setting.cspNode}` : undefined;
  const model = modelOf(id);
  const instanceScoped =
    id.startsWith("platformScript:") || (policyId !== "" && id.includes(`:${policyId}:`)) || id.includes("::");
  if (instanceScoped) return { key: `instance:${id}`, model, comparable: false };
  if (model === "catalog") return { key: `def:${id.toLowerCase()}`, cspKey, model, comparable: true };
  if (model === "omaUri") {
    // The OMA-URI IS the CSP path, so its canonical node is its identity.
    return { key: cspKey ?? `oma:${id.slice("omaUri:".length).toLowerCase()}`, cspKey, model, comparable: true };
  }
  return { key: `id:${id.toLowerCase()}`, cspKey, model, comparable: true };
}

/**
 * Flattens policies into coverage inputs. `platform` keeps one OS's policies;
 * `policyIds` keeps only those policies (e.g. the reference policies an admin
 * ticked). Both are optional.
 */
export function coverageInputsFromPolicies(
  policies: IntunePolicy[],
  options: { platform?: Platform; policyIds?: string[] } = {}
): CoverageSetting[] {
  const only = options.policyIds ? new Set(options.policyIds) : undefined;
  const out: CoverageSetting[] = [];
  for (const p of policies) {
    if (options.platform && p.platform !== options.platform) continue;
    if (only && !only.has(p.id)) continue;
    const source: CoverageSource = {
      policyId: p.id,
      policyName: p.displayName,
      kind: p.kind,
      platform: p.platform,
      assigned: p.assignedGroupIds.length > 0,
      ...(p.legacyTemplate ? { legacyTemplate: true } : {}),
    };
    for (const setting of p.settings) out.push({ setting, source });
  }
  return out;
}

/** Trimmed, whitespace-collapsed, lowercased; a comma-separated list sorted so order doesn't matter. */
export function normalizeCoverageValue(value: string): string {
  const flat = value.trim().replace(/\s+/g, " ").toLowerCase();
  if (!flat.includes(",")) return flat;
  return flat
    .split(",")
    .map((part) => part.trim())
    .sort()
    .join(",");
}

// The block/allow buckets cross-model detection uses (detectCrossModel in
// baseline.ts), so "Block" / "Not allowed" / "0" agree across models.
const RESTRICT = new Set(["block", "blocked", "not allowed", "notallowed", "disabled", "deny", "denied", "0", "false"]);
const PERMIT = new Set(["allow", "allowed", "enabled", "1", "true"]);
function bucket(normalized: string): "restrict" | "permit" | undefined {
  return RESTRICT.has(normalized) ? "restrict" : PERMIT.has(normalized) ? "permit" : undefined;
}

/**
 * The option a Settings Catalog choice selects, from its raw option id:
 * "..._allowarchivescanning_1" -> "1". The raw value itself when it isn't an
 * option id of this setting (a collection, say).
 */
function optionOf(setting: CspSetting): string | undefined {
  const raw = setting.rawValue;
  if (!raw) return undefined;
  const prefix = `${setting.settingId}_`;
  return raw.toLowerCase().startsWith(prefix.toLowerCase()) ? raw.slice(prefix.length) : raw;
}

/** A value that is already raw however it is shown: a number or a boolean. */
const RAW_SCALAR = /^(-?\d+(\.\d+)?|true|false)$/i;

/**
 * The values to compare a setting on when the other side is a different model:
 * a crosswalked template's CSP-mapped value; otherwise its own value, and for a
 * Settings Catalog choice also the option it selects ("1"), which is what an
 * OMA-URI carries. A legacy template with no mapped value has nothing comparable.
 */
function crossModelValues(entry: CoverageSetting): string[] {
  const model = modelOf(entry.setting.settingId);
  if (model === "template") return entry.setting.cspNodeValue === undefined ? [] : [entry.setting.cspNodeValue];
  const option = optionOf(entry.setting);
  return option === undefined ? [entry.setting.value] : [entry.setting.value, option];
}

/**
 * Same model. Raw against raw when both sides have a raw value (Settings
 * Catalog option ids, which labels can hide: two definitions can share a
 * label). When only one side has one -- the Open Intune Baseline's exports
 * carry option ids and no labels -- equal shown values still agree, and
 * otherwise the option is compared with the other side's value only when that
 * value is itself raw (a number or a boolean); a label against an option id
 * can't be told, and is unverifiable rather than guessed.
 */
function sameModelVerdict(reference: CspSetting, target: CspSetting): "same" | "different" | "unverifiable" {
  if (reference.rawValue && target.rawValue) {
    return normalizeCoverageValue(reference.rawValue) === normalizeCoverageValue(target.rawValue)
      ? "same"
      : "different";
  }
  if (normalizeCoverageValue(reference.value) === normalizeCoverageValue(target.value)) return "same";
  if (!reference.rawValue && !target.rawValue) return "different";
  const [withRaw, other] = reference.rawValue ? [reference, target] : [target, reference];
  if (normalizeCoverageValue(optionOf(withRaw) ?? "") === normalizeCoverageValue(other.value)) return "same";
  return RAW_SCALAR.test(other.value.trim()) ? "different" : "unverifiable";
}

/**
 * Compares one target setting's value with one reference setting's.
 *
 * Same model: normalized equality, on raw option ids where they exist (see
 * sameModelVerdict). Different models: through the CSP value
 * space; if both land in the block/allow buckets those decide, else equal
 * normalized values are the same, and anything else is unverifiable rather
 * than different -- an OMA-URI "2" and a Settings Catalog "Required" may well
 * be one value, and guessing would turn a passing check into a failing one.
 */
export function compareValues(
  reference: CoverageSetting,
  target: CoverageSetting
): "same" | "different" | "unverifiable" {
  const sameModel = modelOf(reference.setting.settingId) === modelOf(target.setting.settingId);
  if (sameModel) return sameModelVerdict(reference.setting, target.setting);
  const r = crossModelValues(reference).map(normalizeCoverageValue);
  const t = crossModelValues(target).map(normalizeCoverageValue);
  if (r.length === 0 || t.length === 0) return "unverifiable";
  if (r.some((v) => t.includes(v))) return "same";
  const rb = r.map(bucket).find((b) => b !== undefined);
  const tb = t.map(bucket).find((b) => b !== undefined);
  if (rb && tb) return rb === tb ? "same" : "different";
  return "unverifiable";
}

function statusOf(all: CoverageTargetEntry[]): CoverageStatus {
  if (all.length === 0) return "missing";
  const entries = all.filter((e) => e.source.assigned);
  if (entries.length === 0) return "unassigned";
  const verdicts = new Set(entries.map((e) => e.verdict));
  if (verdicts.has("same") && verdicts.has("different")) return "mixed";
  if (verdicts.has("different")) return "different";
  if (verdicts.has("same")) return "match";
  return "unverifiable";
}

const percent = (part: number, total: number) => (total === 0 ? 100 : Math.floor((part / total) * 100));

const uniqueBy = <T>(items: T[], key: (t: T) => string) => [...new Map(items.map((i) => [key(i), i])).values()];

/**
 * The comparison. Every comparable reference setting becomes one row, matched
 * against every target setting with the same primary key, or -- when there is
 * none -- the same CSP node. A target entry agrees with the reference when its
 * value is the same as ANY reference value for that setting (a reference that
 * disagrees with itself is shown with both values; the target can't be wrong
 * for picking either).
 */
export function compareSettingCoverage(reference: CoverageSetting[], target: CoverageSetting[]): SettingCoverageReport {
  // Index the target on both keys.
  const byKey = new Map<string, CoverageSetting[]>();
  const byCsp = new Map<string, CoverageSetting[]>();
  const push = (map: Map<string, CoverageSetting[]>, k: string, v: CoverageSetting) => {
    const list = map.get(k);
    if (list) list.push(v);
    else map.set(k, [v]);
  };
  for (const t of target) {
    const id = settingIdentity(t.setting, t.source.policyId);
    if (!id.comparable) continue;
    push(byKey, id.key, t);
    if (id.cspKey) push(byCsp, id.cspKey, t);
  }

  // Group the reference by primary key.
  const refGroups = new Map<string, { identity: SettingIdentity; entries: CoverageSetting[] }>();
  const notCompared: NotComparedRow[] = [];
  for (const r of reference) {
    const id = settingIdentity(r.setting, r.source.policyId);
    if (!id.comparable) {
      notCompared.push({
        settingId: r.setting.settingId,
        displayName: r.setting.displayName,
        cspArea: r.setting.cspArea,
        source: r.source,
      });
      continue;
    }
    const group = refGroups.get(id.key);
    if (group) group.entries.push(r);
    else refGroups.set(id.key, { identity: id, entries: [r] });
  }

  const rows: CoverageRow[] = [];
  for (const [key, { identity, entries }] of refGroups) {
    let matchedBy: "key" | "csp" = "key";
    let found = byKey.get(key) ?? [];
    if (found.length === 0 && identity.cspKey) {
      // A different model configuring the same CSP: an OMA-URI stored under
      // its csp key as the primary, or a Settings Catalog / template entry
      // carrying it as the alternate.
      //
      // Only a DIFFERENT model, though. Within one model the primary key is
      // already exact, and two Settings Catalog definitions that share a CSP
      // node are two settings: a complex setting's children all normalize to
      // their parent's node (App Control's "Audit mode" and "XML upload", say).
      // Matching on the node there pairs unrelated settings.
      found = uniqueBy(
        [...(byKey.get(identity.cspKey) ?? []), ...(byCsp.get(identity.cspKey) ?? [])],
        (t) => `${t.source.policyId}|${t.setting.settingId}`
      ).filter((t) => settingIdentity(t.setting, t.source.policyId).model !== identity.model);
      matchedBy = "csp";
    }
    const targetEntries: CoverageTargetEntry[] = found.map((t) => {
      const verdicts = entries.map((r) => compareValues(r, t));
      const verdict = verdicts.includes("same")
        ? "same"
        : verdicts.includes("different")
          ? "different"
          : "unverifiable";
      return { value: t.setting.value, verdict, matchedBy, settingId: t.setting.settingId, source: t.source };
    });
    const first = entries[0].setting;
    rows.push({
      key,
      displayName: first.displayName,
      cspArea: first.cspArea,
      ...(first.cspPath ? { cspPath: first.cspPath } : {}),
      status: statusOf(targetEntries),
      referenceValues: [...new Set(entries.map((e) => e.setting.value))],
      referenceSources: uniqueBy(
        entries.map((e) => e.source),
        (s) => s.policyId
      ),
      target: targetEntries,
    });
  }

  rows.sort(
    (a, b) =>
      a.cspArea.localeCompare(b.cspArea, undefined, { sensitivity: "base" }) ||
      a.displayName.localeCompare(b.displayName, undefined, { sensitivity: "base" }) ||
      a.key.localeCompare(b.key)
  );

  const count = (s: CoverageStatus) => rows.filter((r) => r.status === s).length;
  const total = rows.length;
  const missing = count("missing");
  const unassigned = count("unassigned");
  const configured = total - missing - unassigned;
  const match = count("match");
  return {
    summary: {
      total,
      match,
      different: count("different"),
      mixed: count("mixed"),
      unverifiable: count("unverifiable"),
      unassigned,
      missing,
      configured,
      configuredPercent: percent(configured, total),
      matchPercent: percent(match, total),
      notCompared: notCompared.length,
    },
    rows,
    notCompared,
  };
}

const STATUS_LABEL: Record<CoverageStatus, string> = {
  match: "Configured, same value",
  different: "Configured, different value",
  mixed: "Configured, policies disagree",
  unverifiable: "Configured, value not comparable",
  unassigned: "Configured but not assigned",
  missing: "Missing",
};

/** Short label for a status -- a badge, or a CSV cell. */
export function coverageStatusLabel(status: CoverageStatus): string {
  return STATUS_LABEL[status];
}

/** The report as a header row plus one row per reference setting, shared by both export formats. */
function coverageRows(report: SettingCoverageReport): string[][] {
  const header = [
    "Status",
    "CSP area",
    "Setting",
    "Baseline value",
    "Baseline policies",
    "Compared value(s)",
    "Compared policies",
    "Compared policy assigned",
    "Matched by",
    "Identity",
  ];
  const rows = report.rows.map((r) => [
    coverageStatusLabel(r.status),
    r.cspArea,
    r.displayName,
    r.referenceValues.join(" | "),
    r.referenceSources.map((s) => s.policyName).join(" | "),
    [...new Set(r.target.map((t) => t.value))].join(" | "),
    [...new Set(r.target.map((t) => t.source.policyName))].join(" | "),
    r.target.length === 0
      ? ""
      : r.target.every((t) => t.source.assigned)
        ? "Yes"
        : r.target.some((t) => t.source.assigned)
          ? "Some"
          : "No",
    r.target.length === 0 ? "" : r.target[0].matchedBy === "csp" ? "CSP path (other policy model)" : "Setting id",
    r.key,
  ]);
  return [header, ...rows];
}

export function settingCoverageToCsv(report: SettingCoverageReport): string {
  return rowsToCsv(coverageRows(report));
}

/**
 * The report as a workbook. `about`, when given, goes first on a sheet of its
 * own: what was compared, and in which scope.
 */
export function settingCoverageToXlsx(report: SettingCoverageReport, about?: string[][]): Uint8Array {
  if (!about) return rowsToXlsx(coverageRows(report), { sheetName: "Coverage" });
  return sheetsToXlsx([
    { name: "About", rows: about },
    { name: "Coverage", rows: coverageRows(report) },
  ]);
}
