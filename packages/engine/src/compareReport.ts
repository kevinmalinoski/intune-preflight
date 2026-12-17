/**
 * The "Compare with an earlier snapshot" result as an Excel workbook, written
 * to be handed to someone who wasn't at the screen: a Summary sheet first
 * (what was compared, and how many things changed in each area), then one
 * detail sheet per area.
 *
 * Every sheet is written even when it has no rows, so a reader always finds
 * the same tabs in the same order and an empty one plainly means "none".
 * Pure, like the rest of the engine; the caller passes the times in.
 */
import type { Platform } from "@intune-preflight/shared";
import { COMPARE_SCOPE_LABEL, type CompareScope } from "./compareScope.js";
import type { DiffSettingValue, RestoredEndpoint, SimulationDiff, Snapshot } from "./snapshot.js";
import { sheetsToXlsx } from "./xlsx.js";

export interface CompareReportContext {
  snapshot: Snapshot;
  /** The endpoint as restored against the current tenant, and what didn't survive. */
  restored: RestoredEndpoint;
  /** When the comparison was run (ISO 8601). */
  comparedAt: string;
  /** The current tenant's id, when known. */
  tenantId?: string;
  /**
   * What was compared. Without it, the file's endpoint then and now (the
   * original compare). "tenant": every policy for `platform`, matched by id,
   * and no endpoint at all. "loaded": the file's endpoint then against the
   * endpoint set up in the cockpit now, as `description` says.
   */
  scope?: { kind: CompareScope; description: string; platform: Platform };
}

const PLATFORM_LABEL: Record<Platform, string> = {
  windows: "Windows",
  macos: "macOS",
  ios: "iOS / iPadOS",
  android: "Android",
  other: "Other",
};

/**
 * An ISO 8601 time as "2026-11-15 09:00 UTC". UTC rather than the reader's
 * zone because the workbook is passed around: everyone who opens it should
 * see the same time.
 */
export function reportTime(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso || "unknown";
  return `${at.toISOString().slice(0, 10)} ${at.toISOString().slice(11, 16)} UTC`;
}

const values = (vs: DiffSettingValue[]) => vs.map((v) => v.value).join(" | ");
const policies = (vs: DiffSettingValue[]) => [...new Set(vs.map((v) => v.policyName))].join(" | ");
const valueByPolicy = (vs: DiffSettingValue[]) => vs.map((v) => `${v.policyName}: ${v.value}`).join(" | ");

/** The Summary sheet's rows: context, then a count per area and change. */
function summaryRows(diff: SimulationDiff, ctx: CompareReportContext): string[][] {
  const { snapshot, restored, scope } = ctx;
  const ep = snapshot.endpoint;
  const wholeTenant = scope?.kind === "tenant";
  const groupName = (id: string) => snapshot.tenant.groups.find((g) => g.id === id)?.displayName ?? id;
  const filterName = (id: string) => snapshot.tenant.assignmentFilters.find((f) => f.id === id)?.displayName ?? id;
  const n = (list: unknown[]) => String(list.length);
  const verdict = diff.identical
    ? wholeTenant
      ? "No changes: every policy for this platform is as it was when the snapshot was saved."
      : "No changes: this endpoint gets the same settings, policies, conflicts and apps as when the snapshot was saved."
    : "Changed since the snapshot. Details on the following sheets.";
  const endpointRows: string[][] = wholeTenant
    ? []
    : [
        [
          scope ? "Groups in the snapshot" : "Groups",
          ep.groupIds.length ? ep.groupIds.map(groupName).join(", ") : "None (All Devices and All Users only)",
        ],
        ["Device filters matched", ep.deviceFilterIds.length ? ep.deviceFilterIds.map(filterName).join(", ") : "None"],
        ["Autopilot device", ep.isAutopilotDevice ? "Yes" : "No"],
        ...(ep.groupTag ? [["Group Tag", ep.groupTag]] : []),
        [
          "No longer in the tenant",
          restored.missing.length
            ? restored.missing.map((m) => `${m.kind} ${m.displayName}`).join(", ")
            : "Nothing: every saved selection still exists",
        ],
      ];
  return [
    ["Intune Preflight: compare with an earlier snapshot"],
    [],
    ["Result", verdict],
    ["Tenant", ctx.tenantId ?? snapshot.source.tenantId ?? "not recorded"],
    ["Snapshot saved", reportTime(snapshot.createdAt)],
    ["Compared", reportTime(ctx.comparedAt)],
    [
      "Scope",
      scope ? `${COMPARE_SCOPE_LABEL[scope.kind]}: ${scope.description}` : "The snapshot's endpoint, then and now",
    ],
    ["Platform", PLATFORM_LABEL[scope?.platform ?? ep.platform]],
    ...endpointRows,
    [],
    ["Area", "Added", "Removed", "Changed", "Unchanged"],
    ["Policies applied", n(diff.policies.added), n(diff.policies.removed), "", ""],
    [
      "Settings",
      n(diff.settings.added),
      n(diff.settings.removed),
      n(diff.settings.changed),
      String(diff.unchangedSettings),
    ],
    ["Conflicts", n(diff.conflicts.gained), n(diff.conflicts.lost), "", ""],
    ["Apps", n(diff.apps.added), n(diff.apps.removed), n(diff.apps.changed), ""],
    [],
    ["For conflicts, Added means gained since the snapshot and Removed means resolved."],
  ];
}

export function compareReportToXlsx(diff: SimulationDiff, ctx: CompareReportContext): Uint8Array {
  const [addedWord, removedWord] =
    ctx.scope?.kind === "tenant"
      ? ["New since the snapshot", "Deleted since the snapshot"]
      : ["Now applies", "No longer applies"];
  const policyRows = [
    ["Change", "Policy", "Type", "Admin center"],
    ...diff.policies.added.map((p) => [addedWord, p.displayName, p.kind, p.portalUrl ?? ""]),
    ...diff.policies.removed.map((p) => [removedWord, p.displayName, p.kind, p.portalUrl ?? ""]),
  ];
  const settingRows = [
    ["Change", "CSP area", "Setting", "Value then", "Policy then", "Value now", "Policy now"],
    ...diff.settings.changed.map((s) => [
      "Changed",
      s.cspArea,
      s.displayName,
      values(s.before),
      policies(s.before),
      values(s.after),
      policies(s.after),
    ]),
    ...diff.settings.added.map((s) => ["Added", s.cspArea, s.displayName, "", "", values(s.after), policies(s.after)]),
    ...diff.settings.removed.map((s) => [
      "Removed",
      s.cspArea,
      s.displayName,
      values(s.before),
      policies(s.before),
      "",
      "",
    ]),
  ];
  const conflictRows = [
    ["Change", "Setting", "Values by policy"],
    ...diff.conflicts.gained.map((c) => ["Gained", c.displayName, valueByPolicy(c.values)]),
    ...diff.conflicts.lost.map((c) => ["Resolved", c.displayName, valueByPolicy(c.values)]),
  ];
  const appRows = [
    ["Change", "App", "Intent then", "Intent now", "Admin center"],
    ...diff.apps.added.map((a) => ["Added", a.displayName, "", a.after.join(", "), a.portalUrl ?? ""]),
    ...diff.apps.removed.map((a) => ["Removed", a.displayName, a.before.join(", "), "", a.portalUrl ?? ""]),
    ...diff.apps.changed.map((a) => [
      "Intent changed",
      a.displayName,
      a.before.join(", "),
      a.after.join(", "),
      a.portalUrl ?? "",
    ]),
  ];
  return sheetsToXlsx([
    { name: "Summary", rows: summaryRows(diff, ctx) },
    { name: "Policies", rows: policyRows },
    { name: "Settings", rows: settingRows },
    { name: "Conflicts", rows: conflictRows },
    { name: "Apps", rows: appRows },
  ]);
}

/** The workbook's file name: `snapshot-compare-<saved day>-to-<compared day>.xlsx`. */
export function compareReportFileName(ctx: CompareReportContext): string {
  return `snapshot-compare-${ctx.snapshot.createdAt.slice(0, 10)}-to-${ctx.comparedAt.slice(0, 10)}.xlsx`;
}
