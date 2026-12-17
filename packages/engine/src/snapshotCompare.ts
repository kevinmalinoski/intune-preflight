/**
 * The snapshot compare screen's two lists, grouped by policy the way the Open
 * Intune Baseline comparison groups by OIB policy: one row per policy with a
 * bar and counts, opening onto its settings.
 *
 *  - `snapshotChanges`: one endpoint, then (the file) and now (this tenant).
 *    Each setting is listed under every policy that set it on either side,
 *    so a setting that moved from one policy to another shows under both.
 *  - `coverageByPolicy`: a setting-coverage report (see settingCoverage.ts),
 *    its baseline settings listed under the baseline policies that set them.
 *
 * Pure, like the rest of the engine.
 */
import type { IntunePolicy, Platform, PolicyKind, SimulationResult } from "@intune-preflight/shared";
import type { CoverageRow, CoverageStatus, SettingCoverageReport } from "./settingCoverage.js";
import {
  diffSimulations,
  settingValues,
  type AppChange,
  type DiffSettingValue,
  type SimulationDiff,
} from "./snapshot.js";

export type ChangeStatus = "changed" | "added" | "removed" | "unchanged";

/** The order the filters, counts and rows use: what needs a look first. */
export const CHANGE_STATUS_ORDER: ChangeStatus[] = ["changed", "added", "removed", "unchanged"];

export const CHANGE_STATUS_LABEL: Record<ChangeStatus, string> = {
  changed: "Changed",
  added: "Added",
  removed: "Removed",
  unchanged: "Unchanged",
};

export interface ChangedSetting {
  settingId: string;
  displayName: string;
  cspArea: string;
  status: ChangeStatus;
  /** Every value set, one per configuring policy. Empty on the side where it isn't configured. */
  before: DiffSettingValue[];
  after: DiffSettingValue[];
  /** Set when the setting became a conflict since the snapshot, or stopped being one. */
  conflict?: "gained" | "resolved";
}

export type ChangeCounts = Record<ChangeStatus, number> & { total: number };

export interface PolicyChanges {
  id: string;
  displayName: string;
  kind: PolicyKind;
  portalUrl?: string;
  /** Whether the policy applied to the endpoint then, now, or both. */
  applies: "both" | "now" | "then";
  counts: ChangeCounts;
  settings: ChangedSetting[];
}

export interface SnapshotChanges {
  /** Each setting counted once, however many policies set it. */
  overall: ChangeCounts;
  /** Share of the settings (then and now together) that are unchanged, 0..1; 1 when there are none. */
  unchangedShare: number;
  /** Policies with a change first, then the rest; by name within each. */
  policies: PolicyChanges[];
  apps: (AppChange & { change: "added" | "removed" | "changed" })[];
  /** The diff the Excel workbook is written from. */
  diff: SimulationDiff;
}

const emptyCounts = (): ChangeCounts => ({ total: 0, changed: 0, added: 0, removed: 0, unchanged: 0 });

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "base" });

export function snapshotChanges(before: SimulationResult, after: SimulationResult): SnapshotChanges {
  const diff = diffSimulations(before, after);
  const then = settingValues(before);
  const now = settingValues(after);

  const statusOf = new Map<string, ChangeStatus>();
  for (const s of diff.settings.changed) statusOf.set(s.settingId, "changed");
  for (const s of diff.settings.added) statusOf.set(s.settingId, "added");
  for (const s of diff.settings.removed) statusOf.set(s.settingId, "removed");
  const conflictOf = new Map<string, "gained" | "resolved">();
  for (const c of diff.conflicts.gained) conflictOf.set(c.settingId, "gained");
  for (const c of diff.conflicts.lost) conflictOf.set(c.settingId, "resolved");

  const overall = emptyCounts();
  const settings: ChangedSetting[] = [];
  for (const id of new Set([...then.keys(), ...now.keys()])) {
    const b = then.get(id);
    const a = now.get(id);
    const row = (a ?? b)!.row;
    const status = statusOf.get(id) ?? "unchanged";
    const conflict = conflictOf.get(id);
    settings.push({
      settingId: id,
      displayName: row.displayName,
      cspArea: row.cspArea,
      status,
      before: b?.values ?? [],
      after: a?.values ?? [],
      ...(conflict ? { conflict } : {}),
    });
    overall[status]++;
    overall.total++;
  }

  // The policies, as each side applied them; "now" wins for the name and link.
  const thenIds = new Set(before.policies.map((p) => p.id));
  const nowIds = new Set(after.policies.map((p) => p.id));
  const groups = new Map<string, PolicyChanges>();
  for (const p of [...before.policies, ...after.policies]) {
    groups.set(p.id, {
      id: p.id,
      displayName: p.displayName,
      kind: p.kind,
      ...(p.portalUrl ? { portalUrl: p.portalUrl } : {}),
      applies: thenIds.has(p.id) && nowIds.has(p.id) ? "both" : nowIds.has(p.id) ? "now" : "then",
      counts: emptyCounts(),
      settings: [],
    });
  }
  for (const s of settings) {
    for (const v of new Map([...s.before, ...s.after].map((v) => [v.policyId, v])).values()) {
      let g = groups.get(v.policyId);
      if (!g) {
        // A value from a policy neither side lists as applied: name it from the value.
        g = {
          id: v.policyId,
          displayName: v.policyName,
          kind: "settingsCatalog" as PolicyKind,
          ...(v.portalUrl ? { portalUrl: v.portalUrl } : {}),
          applies: "both",
          counts: emptyCounts(),
          settings: [],
        };
        groups.set(v.policyId, g);
      }
      g.settings.push(s);
      g.counts[s.status]++;
      g.counts.total++;
    }
  }
  const apps = [
    ...diff.apps.changed.map((a) => ({ ...a, change: "changed" as const })),
    ...diff.apps.added.map((a) => ({ ...a, change: "added" as const })),
    ...diff.apps.removed.map((a) => ({ ...a, change: "removed" as const })),
  ];
  return finish(overall, [...groups.values()], apps, diff);
}

/**
 * The whole tenant, then and now: every configured policy for the platform,
 * assigned or not, matched by policy id (so only meaningful between two states
 * of one tenant). A setting is compared within its own policy: a policy that
 * changed one value shows that one change, whatever other policies set.
 * `applies` reads as exists: "now" is a policy made since, "then" one deleted.
 */
export function tenantChanges(then: IntunePolicy[], now: IntunePolicy[], platform: Platform): SnapshotChanges {
  const onPlatform = (list: IntunePolicy[]) =>
    new Map(list.filter((p) => p.platform === platform).map((p) => [p.id, p]));
  const before = onPlatform(then);
  const after = onPlatform(now);
  const valuesOf = (p: IntunePolicy | undefined) => {
    const out = new Map<string, { displayName: string; cspArea: string; values: DiffSettingValue[] }>();
    for (const s of p?.settings ?? []) {
      const entry = out.get(s.settingId) ?? { displayName: s.displayName, cspArea: s.cspArea, values: [] };
      entry.values.push({
        value: s.value,
        policyName: p!.displayName,
        policyId: p!.id,
        ...(p!.portalUrl ? { portalUrl: p!.portalUrl } : {}),
      });
      out.set(s.settingId, entry);
    }
    return out;
  };
  const key = (vs: DiffSettingValue[]) =>
    vs
      .map((v) => v.value)
      .sort()
      .join("\u0000");

  const overall = emptyCounts();
  const diff: SimulationDiff = {
    settings: { added: [], removed: [], changed: [] },
    policies: { added: [], removed: [] },
    conflicts: { gained: [], lost: [] },
    apps: { added: [], removed: [], changed: [] },
    unchangedSettings: 0,
    identical: false,
  };
  const policies: PolicyChanges[] = [];
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const b = before.get(id);
    const a = after.get(id);
    const p = (a ?? b)!;
    const group: PolicyChanges = {
      id,
      displayName: p.displayName,
      kind: p.kind,
      ...(p.portalUrl ? { portalUrl: p.portalUrl } : {}),
      applies: a && b ? "both" : a ? "now" : "then",
      counts: emptyCounts(),
      settings: [],
    };
    const change = { id, displayName: p.displayName, kind: p.kind, ...(p.portalUrl ? { portalUrl: p.portalUrl } : {}) };
    if (!b) diff.policies.added.push(change);
    if (!a) diff.policies.removed.push(change);
    const bv = valuesOf(b);
    const av = valuesOf(a);
    for (const sid of new Set([...bv.keys(), ...av.keys()])) {
      const then = bv.get(sid);
      const now = av.get(sid);
      const meta = (now ?? then)!;
      const status: ChangeStatus = !then
        ? "added"
        : !now
          ? "removed"
          : key(then.values) !== key(now.values)
            ? "changed"
            : "unchanged";
      const row: ChangedSetting = {
        settingId: sid,
        displayName: meta.displayName,
        cspArea: meta.cspArea,
        status,
        before: then?.values ?? [],
        after: now?.values ?? [],
      };
      group.settings.push(row);
      group.counts[status]++;
      group.counts.total++;
      overall[status]++;
      overall.total++;
      if (status === "unchanged") diff.unchangedSettings++;
      else diff.settings[status].push(row);
    }
    policies.push(group);
  }
  diff.identical =
    diff.settings.added.length + diff.settings.removed.length + diff.settings.changed.length === 0 &&
    diff.policies.added.length + diff.policies.removed.length === 0;
  return finish(overall, policies, [], diff);
}

/** Changed policies first, then by name; each policy's settings by status, then name. */
function finish(
  overall: ChangeCounts,
  groups: PolicyChanges[],
  apps: SnapshotChanges["apps"],
  diff: SimulationDiff
): SnapshotChanges {
  const changedPolicy = (g: PolicyChanges) =>
    g.applies !== "both" || g.counts.changed + g.counts.added + g.counts.removed > 0;
  const policies = [...groups].sort(
    (x, y) => Number(changedPolicy(y)) - Number(changedPolicy(x)) || byName(x.displayName, y.displayName)
  );
  const rank = (s: ChangedSetting) => CHANGE_STATUS_ORDER.indexOf(s.status);
  for (const g of policies) g.settings.sort((x, y) => rank(x) - rank(y) || byName(x.displayName, y.displayName));
  return { overall, unchangedShare: overall.total === 0 ? 1 : overall.unchanged / overall.total, policies, apps, diff };
}

export type CoverageCounts = Record<CoverageStatus, number> & { total: number };

export interface CoveragePolicyGroup {
  /** The baseline policy's id (in the baseline's own tenant). */
  id: string;
  name: string;
  kind: PolicyKind;
  counts: CoverageCounts;
  /** Settings set to the baseline's value in an assigned policy, of the policy's total (0..1). */
  coverage: number;
  rows: CoverageRow[];
}

/** The report's rows under each baseline policy that sets them, by policy name. */
export function coverageByPolicy(report: SettingCoverageReport): CoveragePolicyGroup[] {
  const groups = new Map<string, CoveragePolicyGroup>();
  for (const row of report.rows) {
    for (const src of new Map(row.referenceSources.map((s) => [s.policyId, s])).values()) {
      let g = groups.get(src.policyId);
      if (!g) {
        g = {
          id: src.policyId,
          name: src.policyName,
          kind: src.kind,
          counts: { total: 0, match: 0, different: 0, mixed: 0, unverifiable: 0, unassigned: 0, missing: 0 },
          coverage: 0,
          rows: [],
        };
        groups.set(src.policyId, g);
      }
      g.rows.push(row);
      g.counts[row.status]++;
      g.counts.total++;
    }
  }
  for (const g of groups.values()) g.coverage = g.counts.total ? g.counts.match / g.counts.total : 0;
  return [...groups.values()].sort((x, y) => byName(x.name, y.name));
}
