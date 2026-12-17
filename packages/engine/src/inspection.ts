/**
 * The snapshot health check: a reference snapshot -- typically an engineer's
 * "best-of" configuration, from another tenant -- held up against a customer's
 * tenant like a car inspection. Per platform, a configuration health score
 * (the share of the reference's settings the tenant has at the recommended
 * value, in an assigned policy), then each finding: what they have, what we
 * recommend, and whether it passes.
 *
 * The comparison itself is the setting-coverage report (settingCoverage.ts),
 * with the reference as its baseline; this module names its statuses for an
 * inspection and writes the workbook a customer can be handed. Pure.
 */
import type { Platform } from "@intune-preflight/shared";
import type { CoverageStatus, SettingCoverageReport } from "./settingCoverage.js";
import { sheetsToXlsx, type XlsxSheet } from "./xlsx.js";

/** The statuses as inspection results. */
export const INSPECTION_LABEL: Record<CoverageStatus, string> = {
  match: "Pass",
  different: "Differs",
  mixed: "Differs (their policies disagree)",
  unverifiable: "Check by hand",
  unassigned: "Set, not assigned",
  missing: "Missing",
};

/** Findings first, passes last. */
export const INSPECTION_ORDER: CoverageStatus[] = [
  "missing",
  "different",
  "mixed",
  "unassigned",
  "unverifiable",
  "match",
];

export const PLATFORM_NAME: Record<Platform, string> = {
  windows: "Windows",
  macos: "macOS",
  ios: "iOS / iPadOS",
  android: "Android",
  other: "Other",
};

export interface PlatformInspection {
  platform: Platform;
  report: SettingCoverageReport;
}

/** Configuration health, 0-100: the share of the reference's settings set to the recommended value. */
export const healthScore = (report: SettingCoverageReport): number => report.summary.matchPercent;

const counts = (r: SettingCoverageReport) => {
  const s = r.summary;
  return [s.match, s.different + s.mixed, s.missing, s.unassigned, s.unverifiable].map(String);
};

/**
 * The workbook: an Inspection sheet with `about` (who, what, when, scope) and
 * the score per platform, then every finding on one sheet, worst first.
 */
export function inspectionSheets(inspections: PlatformInspection[], about: string[][]): XlsxSheet[] {
  const summary: string[][] = [
    ...about,
    [],
    ["Platform", "Configuration health", "Pass", "Differs", "Missing", "Set, not assigned", "Check by hand", "Checked"],
    ...inspections.map((i) => [
      PLATFORM_NAME[i.platform],
      `${healthScore(i.report)}%`,
      ...counts(i.report),
      String(i.report.summary.total),
    ]),
    [],
    [
      "Configuration health is the share of the recommended settings this tenant sets to the recommended value in an assigned policy. Policy names and how settings are split between policies don't matter.",
    ],
  ];
  const rank = (s: CoverageStatus) => INSPECTION_ORDER.indexOf(s);
  const findings: string[][] = [
    [
      "Platform",
      "Result",
      "Area",
      "Setting",
      "Recommended value",
      "Recommended in",
      "Their value",
      "Where they set it",
    ],
    ...inspections.flatMap((i) =>
      [...i.report.rows]
        .sort((a, b) => rank(a.status) - rank(b.status) || a.cspArea.localeCompare(b.cspArea))
        .map((r) => [
          PLATFORM_NAME[i.platform],
          INSPECTION_LABEL[r.status],
          r.cspArea,
          r.displayName,
          r.referenceValues.join(" | "),
          [...new Set(r.referenceSources.map((s) => s.policyName))].join(" | "),
          [...new Set(r.target.map((t) => t.value))].join(" | "),
          [
            ...new Set(
              r.target.map((t) => (t.source.assigned ? t.source.policyName : `${t.source.policyName} (not assigned)`))
            ),
          ].join(" | "),
        ])
    ),
  ];
  return [
    { name: "Inspection", rows: summary },
    { name: "Findings", rows: findings },
  ];
}

export const inspectionToXlsx = (inspections: PlatformInspection[], about: string[][]): Uint8Array =>
  sheetsToXlsx(inspectionSheets(inspections, about));
