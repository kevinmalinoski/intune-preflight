import { sheetsToXlsx, type XlsxSheet } from "../xlsx.js";
import { coverageStatusLabel, type CoverageStatus } from "../settingCoverage.js";
import { COMPARE_SCOPE_LABEL } from "../compareScope.js";
import type { OibComparison, OibSettingResult, OibTenantPolicy } from "./compare.js";

// The two modes' Excel exports. Same comparison, two workbooks: the migration
// worksheet is organised around what to do with each setting; the audit around
// how much of OIB production already has.

export const OIB_REPO_URL = "https://github.com/SkipToTheEndpoint/OpenIntuneBaseline";

/** The credit every view and export carries. OIB is GPL-3.0; nothing of it is redistributed here. */
export const OIB_CREDIT =
  "Open Intune Baseline by James Robinson (SkipToTheEndpoint), licensed GPL-3.0. Compared, not redistributed.";

/** The status words, the same as Snapshots' setting coverage. */
export const OIB_STATUS_LABEL: Record<CoverageStatus, string> = {
  match: coverageStatusLabel("match"),
  different: coverageStatusLabel("different"),
  mixed: coverageStatusLabel("mixed"),
  unverifiable: coverageStatusLabel("unverifiable"),
  unassigned: coverageStatusLabel("unassigned"),
  missing: coverageStatusLabel("missing"),
};

/** Statuses in the order the views and sheets list them, as Snapshots' coverage view does: what needs doing first. */
export const OIB_STATUS_ORDER: CoverageStatus[] = [
  "missing",
  "different",
  "mixed",
  "unverifiable",
  "unassigned",
  "match",
];

const MIGRATION_ACTION: Record<CoverageStatus, string> = {
  match: "Nothing to change",
  different: "Decide: keep your value or take OIB's",
  mixed: "Decide: your policies disagree, OIB sets one value",
  unverifiable: "Check the value by hand",
  unassigned: "Assign it, or take OIB's",
  missing: "New: OIB adds this",
};

const pct = (ratio: number) => `${Math.round(ratio * 100)}%`;

function aboutSheet(cmp: OibComparison, mode: string): XlsxSheet {
  return {
    name: "About",
    rows: [
      ["Intune Preflight", `OIB comparison: ${mode}`],
      ["OIB release", `${cmp.release.tag} (version ${cmp.release.version})`],
      ["Source", `${OIB_REPO_URL}/tree/${cmp.release.tag}`],
      ["Credit", OIB_CREDIT],
      ["Scope", `${COMPARE_SCOPE_LABEL[cmp.scope.kind]}: ${cmp.scope.description}`],
      ["Matched on", "Setting identity (Settings Catalog id, template property, or CSP path), never policy name"],
      ["Production policies", `${cmp.tenantPolicies.length} (assigned)`],
      [
        "Counted",
        "Only settings an assigned policy configures. Settings found only in unassigned policies are shown as Configured but not assigned, and don't count.",
      ],
    ],
  };
}

const where = (s: OibSettingResult) =>
  s.matches.map((m) => (m.assigned ? m.policyName : `${m.policyName} (not assigned)`)).join("; ");
const values = (s: OibSettingResult) =>
  s.matches.map((m) => (s.matches.length > 1 ? `${m.policyName}: ${m.value}` : m.value)).join("; ");
const via = (s: OibSettingResult) => (s.matches.some((m) => m.matchedBy === "cspPath") ? "CSP path" : "");

/** What migrating to OIB means for one production policy. Shown in the tab and in the worksheet. */
export function oibPolicyAdvice(p: OibTenantPolicy): string {
  const notInOib = p.settingCount - p.inOibCount;
  if (p.settingCount === 0) return "No settings to compare";
  if (p.isOibImport) return "Already an OIB policy: replace it with the release's version";
  if (notInOib === 0) return "OIB covers every setting: can be retired once OIB is assigned";
  if (p.inOibCount === 0) return "OIB covers none of it: keep";
  return `Keep for the ${notInOib} setting${notInOib === 1 ? "" : "s"} OIB doesn't cover`;
}

export function oibMigrationSheets(cmp: OibComparison): XlsxSheet[] {
  const worksheet: string[][] = [
    ["OIB policy", "Setting", "Area", "OIB value", "Status", "Set in", "Your value", "Matched by", "Action"],
  ];
  for (const p of cmp.policies) {
    for (const s of p.settings) {
      worksheet.push([
        p.name,
        s.displayName,
        s.cspArea,
        s.oibValue,
        OIB_STATUS_LABEL[s.status],
        where(s),
        values(s),
        via(s),
        MIGRATION_ACTION[s.status],
      ]);
    }
  }
  const notInOib: string[][] = [["Policy", "Setting", "Area", "Value", "Action"]];
  for (const n of cmp.notInOib) {
    notInOib.push([n.policyName, n.displayName, n.cspArea, n.value, "Keep: OIB doesn't set this"]);
  }
  const policies: string[][] = [["Policy", "Type", "Imported from OIB", "Settings", "In OIB", "Not in OIB", "Advice"]];
  for (const p of cmp.tenantPolicies) {
    policies.push([
      p.displayName,
      p.kind,
      p.isOibImport ? "Yes" : "No",
      String(p.settingCount),
      String(p.inOibCount),
      String(p.settingCount - p.inOibCount),
      oibPolicyAdvice(p),
    ]);
  }
  return [
    aboutSheet(cmp, "Migrate to OIB"),
    { name: "Migration worksheet", rows: worksheet },
    { name: "Not in OIB", rows: notInOib },
    { name: "Production policies", rows: policies },
  ];
}

export function oibAuditSheets(cmp: OibComparison): XlsxSheet[] {
  const header = [
    "OIB policy",
    "Settings",
    ...OIB_STATUS_ORDER.map((st) => OIB_STATUS_LABEL[st]),
    "Coverage",
    "In overall",
  ];
  const coverage: string[][] = [header];
  for (const p of cmp.policies) {
    coverage.push([
      p.name,
      String(p.counts.total),
      ...OIB_STATUS_ORDER.map((st) => String(p.counts[st])),
      pct(p.coverage),
      p.countsTowardOverall ? "Yes" : "No (another ring of this family is counted)",
    ]);
  }
  const o = cmp.overall;
  coverage.push(["Overall", String(o.total), ...OIB_STATUS_ORDER.map((st) => String(o[st])), pct(o.coverage), ""]);

  const settings: string[][] = [["OIB policy", "Setting", "Area", "OIB value", "Status", "Set in", "Your value"]];
  for (const p of cmp.policies) {
    for (const s of p.settings) {
      settings.push([p.name, s.displayName, s.cspArea, s.oibValue, OIB_STATUS_LABEL[s.status], where(s), values(s)]);
    }
  }
  return [
    aboutSheet(cmp, "Audit against OIB"),
    { name: "Coverage", rows: coverage },
    { name: "Settings", rows: settings },
  ];
}

export const oibMigrationToXlsx = (cmp: OibComparison): Uint8Array => sheetsToXlsx(oibMigrationSheets(cmp));
export const oibAuditToXlsx = (cmp: OibComparison): Uint8Array => sheetsToXlsx(oibAuditSheets(cmp));
