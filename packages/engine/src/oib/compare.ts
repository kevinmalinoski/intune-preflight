import type { CspSetting, IntunePolicy, PolicyKind } from "@intune-preflight/shared";
import { COMPARE_SCOPE_LABEL, policiesInScope, type CompareScope } from "../compareScope.js";
import type { TenantData } from "../tenantData.js";
import {
  compareSettingCoverage,
  coverageInputsFromPolicies,
  settingIdentity,
  type CoverageSetting,
  type CoverageStatus,
} from "../settingCoverage.js";
import type { OibPolicy, OibRelease, OibReleaseInfo } from "./parse.js";

// The tenant's production configuration against an OIB release, at setting
// level. One result serves both modes: "Audit against OIB" reads the per-OIB-
// policy coverage, "Migrate to OIB" reads the same rows as a worksheet plus the
// production settings OIB doesn't cover. Policy names are never compared.
//
// The matching and the statuses are the shared setting-coverage module's
// (settingCoverage.ts), the same as Snapshots' compare: a setting counts only
// where an ASSIGNED policy configures it (Kevin's rule), and one configured
// only in unassigned policies is "Configured but not assigned", shown apart.

export interface OibComparisonOptions {
  /**
   * The loaded scope (see compareScope.ts): only the policies the cockpit's
   * simulation applies, each counted as applying. Without it, the whole
   * tenant, assigned and unassigned shown apart.
   */
  appliedPolicyIds?: readonly string[];
  /** How the scope is described in the export's About sheet. */
  scopeDescription?: string;
}

/** A production policy, as the comparison shows it. */
export interface OibTenantPolicy {
  id: string;
  displayName: string;
  kind: PolicyKind;
  portalUrl?: string;
  /** True when the policy is itself an imported OIB policy (`OIBID:` in its description). */
  isOibImport: boolean;
  /** Settings in the policy the comparison can read. */
  settingCount: number;
  /** Of those, how many some OIB setting matches. */
  inOibCount: number;
}

/** Where, and with what, production configures an OIB setting. */
export interface OibSettingMatch {
  policyId: string;
  policyName: string;
  value: string;
  /** Undefined when the value couldn't be compared with OIB's. */
  sameValue: boolean | undefined;
  /** Same setting id, or only the same CSP path through another policy model. */
  matchedBy: "id" | "cspPath";
  /** False for a policy with no assignment: it reaches no device, so it doesn't count. */
  assigned: boolean;
}

export interface OibSettingResult {
  settingId: string;
  displayName: string;
  cspArea: string;
  /** OIB's value, as well as it can be shown without OIB's labels (see displayOibValue). */
  oibValue: string;
  status: CoverageStatus;
  matches: OibSettingMatch[];
}

/** Per status, as settingCoverage.ts names them. */
export type OibCounts = Record<CoverageStatus, number> & { total: number };

export interface OibPolicyResult {
  oibId?: string;
  name: string;
  family?: string;
  /** False for a ring that isn't its family's best-covered one: left out of the overall figure. */
  countsTowardOverall: boolean;
  settings: OibSettingResult[];
  counts: OibCounts;
  /** Share of the policy's settings an assigned policy sets to OIB's value (`match`), 0..1. */
  coverage: number;
}

/** A production setting OIB doesn't cover: to be kept, or moved somewhere, on migration. */
export interface OibUncoveredSetting {
  policyId: string;
  policyName: string;
  settingId: string;
  displayName: string;
  cspArea: string;
  value: string;
}

export interface OibComparison {
  release: OibReleaseInfo;
  policies: OibPolicyResult[];
  overall: OibCounts & { coverage: number };
  tenantPolicies: OibTenantPolicy[];
  notInOib: OibUncoveredSetting[];
  /** What was compared, for the export. */
  scope: { kind: CompareScope; description: string };
}

/**
 * Policy kinds that aren't configuration the OIB could cover: a platform
 * script's "settings" are its own properties (the script body, run-as account).
 */
const NOT_CONFIGURATION: ReadonlySet<PolicyKind> = new Set(["platformScript"]);

/** The tenant's policies the comparison looks in: the release's platform, configuration only, assigned or not. */
function comparable(policy: IntunePolicy, release: OibReleaseInfo): boolean {
  return policy.platform === release.platform && !NOT_CONFIGURATION.has(policy.kind);
}

const isAssigned = (p: IntunePolicy) => p.assignedGroupIds.length > 0;

/**
 * OIB's value for display. Its exports carry option ids and no labels, so a
 * choice shows as the option the id selects ("1", "true", "audit") unless the
 * tenant configures the same option, in which case its label is used.
 */
function displayOibValue(ref: CspSetting, matches: OibSettingMatch[], tenantById: Map<string, CspSetting>): string {
  if (!ref.rawValue) return ref.value;
  const sameLabel = matches.find((m) => m.sameValue && m.matchedBy === "id")?.value;
  if (sameLabel) return sameLabel;
  const tenant = tenantById.get(ref.settingId.toLowerCase());
  if (tenant && tenant.rawValue === ref.rawValue) return tenant.value;
  return ref.value;
}

function countsOf(settings: OibSettingResult[]): OibCounts {
  const counts: OibCounts = {
    total: settings.length,
    match: 0,
    different: 0,
    mixed: 0,
    unverifiable: 0,
    unassigned: 0,
    missing: 0,
  };
  for (const s of settings) counts[s.status] += 1;
  return counts;
}

/**
 * A ring's setting matches when ANY assigned production policy has OIB's
 * value: the tenant's rings are alternatives too, each going to its own
 * devices, so the Pilot ring's value differing from a Production ring's is the
 * point of having rings, not a gap (and not "mixed").
 */
function familyStatus(matches: OibSettingMatch[], status: CoverageStatus): CoverageStatus {
  return matches.some((m) => m.assigned && m.sameValue === true) ? "match" : status;
}

const ratio = (part: number, whole: number) => (whole === 0 ? 0 : part / whole);

/** True when a policy's description marks it as an imported OIB policy. */
export function isOibImport(policy: Pick<IntunePolicy, "description">): boolean {
  return /OIBID:/i.test(policy.description ?? "");
}

export function compareWithOib(
  tenant: Pick<TenantData, "policies">,
  release: OibRelease,
  opts: OibComparisonOptions = {}
): OibComparison {
  const inScope = policiesInScope(tenant.policies, opts.appliedPolicyIds).filter((p) => comparable(p, release));
  const production = inScope.filter(isAssigned);
  const targets = coverageInputsFromPolicies(inScope);
  const tenantById = new Map(
    targets.filter((t) => t.source.assigned).map((t) => [t.setting.settingId.toLowerCase(), t.setting])
  );
  const namesById = new Map(
    tenant.policies.flatMap((p) => p.settings).map((s) => [s.settingId.toLowerCase(), s] as const)
  );

  // One comparison per OIB policy, so a setting OIB ships in two policies
  // (Controlled Folder Access in both ASR policies) is a row under each.
  const covered = new Set<string>();
  const policies: OibPolicyResult[] = release.policies.map((p, i) => {
    const policyId = `oib:${i}`;
    const reference: CoverageSetting[] = p.settings.map((setting) => ({
      setting,
      source: { policyId, policyName: p.name, kind: oibKind(p), platform: release.platform, assigned: true },
    }));
    const byKey = new Map(reference.map((r) => [settingIdentity(r.setting, policyId).key, r.setting]));
    const report = compareSettingCoverage(reference, targets);
    const settings: OibSettingResult[] = report.rows.map((row) => {
      const ref = byKey.get(row.key)!;
      const matches: OibSettingMatch[] = row.target.map((t) => {
        covered.add(`${t.source.policyId}|${t.settingId}`);
        return {
          policyId: t.source.policyId,
          policyName: t.source.policyName,
          value: t.value,
          sameValue: t.verdict === "same" ? true : t.verdict === "different" ? false : undefined,
          matchedBy: t.matchedBy === "key" ? "id" : "cspPath",
          assigned: t.source.assigned,
        };
      });
      // OIB's exports have no setting names; a tenant that has the same
      // setting anywhere (even unassigned) has its real name and area.
      const named = namesById.get(ref.settingId.toLowerCase());
      return {
        settingId: ref.settingId,
        displayName: named?.displayName ?? ref.displayName,
        cspArea: named?.cspArea ?? ref.cspArea,
        oibValue: displayOibValue(ref, matches, tenantById),
        status: p.family ? familyStatus(matches, row.status) : row.status,
        matches,
      };
    });
    const counts = countsOf(settings);
    return {
      oibId: p.oibId,
      name: p.name,
      family: p.family,
      countsTowardOverall: true,
      settings,
      counts,
      coverage: ratio(counts.match, counts.total),
    };
  });

  // Of a ring family, only the best-covered ring counts toward the overall
  // figure: a device gets one ring, so the others are bound to differ.
  const bestOfFamily = new Map<string, OibPolicyResult>();
  for (const p of policies) {
    if (!p.family) continue;
    const best = bestOfFamily.get(p.family);
    if (!best || p.coverage > best.coverage) bestOfFamily.set(p.family, p);
  }
  for (const p of policies) {
    if (p.family) p.countsTowardOverall = bestOfFamily.get(p.family) === p;
  }

  const counted = policies.filter((p) => p.countsTowardOverall);
  const overallCounts = countsOf(counted.flatMap((p) => p.settings));

  // What production (assigned) configures that no OIB setting matched.
  const uncovered = targets.filter(
    (t) => t.source.assigned && !covered.has(`${t.source.policyId}|${t.setting.settingId}`)
  );
  const notInOibCount = new Map<string, number>();
  for (const t of uncovered) notInOibCount.set(t.source.policyId, (notInOibCount.get(t.source.policyId) ?? 0) + 1);

  return {
    release: { platform: release.platform, version: release.version, tag: release.tag },
    policies,
    overall: { ...overallCounts, coverage: ratio(overallCounts.match, overallCounts.total) },
    tenantPolicies: production
      .map((p) => ({
        id: p.id,
        displayName: p.displayName,
        kind: p.kind,
        portalUrl: p.portalUrl,
        isOibImport: isOibImport(p),
        settingCount: p.settings.length,
        inOibCount: p.settings.length - (notInOibCount.get(p.id) ?? 0),
      }))
      .sort((a, b) => a.displayName.localeCompare(b.displayName)),
    notInOib: uncovered
      .map((t) => ({
        policyId: t.source.policyId,
        policyName: t.source.policyName,
        settingId: t.setting.settingId,
        displayName: t.setting.displayName,
        cspArea: t.setting.cspArea,
        value: t.setting.value,
      }))
      .sort((a, b) => a.policyName.localeCompare(b.policyName) || a.displayName.localeCompare(b.displayName)),
    scope: opts.appliedPolicyIds
      ? { kind: "loaded", description: opts.scopeDescription ?? COMPARE_SCOPE_LABEL.loaded }
      : {
          kind: "tenant",
          description: opts.scopeDescription ?? `every ${release.platform} policy in the tenant, assigned or not`,
        },
  };
}

/** A PolicyKind for an OIB policy, for the reference side's source. Only labels it; matching ignores it. */
function oibKind(p: OibPolicy): PolicyKind {
  return p.type === "settingsCatalog" ? "settingsCatalog" : "deviceConfiguration";
}
