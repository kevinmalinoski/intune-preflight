/**
 * The Landing check tab's filtering and wording, kept free of React so it can
 * be tested on its own.
 */

import {
  LANDING_BANDS,
  LANDING_SEVERITIES,
  LANDING_SEVERITY_LABEL,
  type LandingFinding,
  type LandingSeverity,
  type Platform,
} from "@intune-preflight/shared";

export type LandingKindFilter = "all" | "policies" | "apps" | "scripts";

export interface LandingFilter {
  platform: Platform | "all";
  /** Empty means every severity. */
  severities: LandingSeverity[];
  kind: LandingKindFilter;
}

export const NO_LANDING_FILTER: LandingFilter = { platform: "all", severities: [], kind: "all" };

/** The findings a filter keeps, in the order they came (already ranked). */
export function filterFindings(findings: LandingFinding[], f: LandingFilter): LandingFinding[] {
  return findings.filter(
    (x) =>
      (f.platform === "all" || x.platform === f.platform) &&
      (f.severities.length === 0 || f.severities.includes(x.severity)) &&
      (f.kind === "all" ||
        (f.kind === "apps"
          ? x.kind === "app"
          : f.kind === "scripts"
            ? x.kind === "script"
            : x.kind === "setting" || x.kind === "profile"))
  );
}

/** How many findings fall in each severity. */
export function severityCounts(findings: LandingFinding[]): Record<LandingSeverity, number> {
  const out = { critical: 0, high: 0, medium: 0, low: 0 } as Record<LandingSeverity, number>;
  for (const f of findings) out[f.severity]++;
  return out;
}

/** The platforms the findings cover, in a fixed order. */
export function platformsIn(findings: LandingFinding[]): Platform[] {
  const order: Platform[] = ["windows", "macos", "ios", "android", "other"];
  const present = new Set(findings.map((f) => f.platform));
  return order.filter((p) => present.has(p));
}

/**
 * A share as a whole percentage that never says what is not true: anything
 * failing is at least "<1%", and only every device failing reads "100%".
 */
export function formatShare(share: number): string {
  if (!(share > 0)) return "0%";
  if (share >= 1) return "100%";
  if (share < 0.01) return "<1%";
  return `${Math.min(99, Math.round(share * 100))}%`;
}

const pct = (n: number) => `${Math.round(n * 100)}%`;

/** Each severity band in words, for the legend. */
export function bandDescription(severity: LandingSeverity): string {
  switch (severity) {
    case "low":
      return `under ${pct(LANDING_BANDS.medium)} of targeted devices failing`;
    case "medium":
      return `${pct(LANDING_BANDS.medium)} to under ${pct(LANDING_BANDS.high)}`;
    case "high":
      return `${pct(LANDING_BANDS.high)} to under ${pct(LANDING_BANDS.critical)}`;
    case "critical":
      return `${pct(LANDING_BANDS.critical)} or more`;
  }
}

/** The legend's rows, most severe first. */
export const LANDING_LEGEND = LANDING_SEVERITIES.map((s) => ({
  severity: s,
  label: LANDING_SEVERITY_LABEL[s],
  detail: bandDescription(s),
}));

/** The states Intune reported for a finding, as short labelled counts. Absent counts are left out. */
export function stateParts(f: LandingFinding): { label: string; value: number; tone: "bad" | "neutral" }[] {
  const parts: { label: string; value: number; tone: "bad" | "neutral" }[] = [];
  if (f.kind === "app") parts.push({ label: "Failed", value: f.failing, tone: "bad" });
  if (f.error !== undefined && f.error > 0) parts.push({ label: "Error", value: f.error, tone: "bad" });
  if (f.conflict !== undefined && f.conflict > 0) parts.push({ label: "Conflict", value: f.conflict, tone: "bad" });
  if (f.nonCompliant !== undefined) parts.push({ label: "Not compliant", value: f.nonCompliant, tone: "neutral" });
  if (f.pending !== undefined)
    parts.push({ label: f.kind === "app" ? "Pending" : "In progress", value: f.pending, tone: "neutral" });
  if (f.notApplicable !== undefined) parts.push({ label: "Not applicable", value: f.notApplicable, tone: "neutral" });
  return parts;
}

/** When Intune's data was read, in the viewer's locale, or null. */
export function formatReadAt(iso: string | undefined): string | null {
  if (!iso) return null;
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  return at.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** What a row is, in a word or two, for its small heading. */
export function subjectLabel(f: LandingFinding): string {
  if (f.kind === "app") return "App";
  if (f.kind === "script") return "Script";
  const compliance = f.category === "compliance";
  if (f.kind === "profile") return compliance ? "Whole compliance policy" : "Whole profile";
  return compliance ? "Compliance setting" : "Setting";
}

/** What the Manifest shows for one policy Intune reports problems for. */
export interface PolicyLanding {
  /** The worst severity among the policy's findings. */
  severity: LandingSeverity;
  /** The worst finding's devices failing and targeted, for the badge text. */
  failing: number;
  targeted: number;
  /** How many findings (failing settings, or the whole policy) it has. */
  findings: number;
}

/**
 * The Landing findings per policy or script id, for the Manifest's badges. App
 * findings are left out: apps are not rows in the Manifest.
 */
export function landingByPolicy(findings: LandingFinding[]): Map<string, PolicyLanding> {
  const out = new Map<string, PolicyLanding>();
  for (const f of findings) {
    if (f.kind === "app") continue;
    const prev = out.get(f.source.id);
    const rank = LANDING_SEVERITIES.indexOf(f.severity);
    const worse =
      !prev ||
      rank < LANDING_SEVERITIES.indexOf(prev.severity) ||
      (rank === LANDING_SEVERITIES.indexOf(prev.severity) && f.share > prev.failing / prev.targeted);
    out.set(f.source.id, {
      severity: worse ? f.severity : prev.severity,
      failing: worse ? f.failing : prev.failing,
      targeted: worse ? f.targeted : prev.targeted,
      findings: (prev?.findings ?? 0) + 1,
    });
  }
  return out;
}

/** A group's Landing summary: the policies assigned DIRECTLY to it that have problems. */
export interface GroupLanding {
  severity: LandingSeverity;
  policies: number;
}

/**
 * Per group, the policies Intune reports problems for among those assigned
 * straight to it (Include rows only). Inherited policies are left out on
 * purpose: everything inherits All Devices, so counting it would light every
 * group up with the same dot.
 */
export function landingByGroup(
  rows: { groupId: string; policyId: string; assignment: string }[],
  byPolicy: Map<string, PolicyLanding>
): Map<string, GroupLanding> {
  const seen = new Map<string, Set<string>>();
  const out = new Map<string, GroupLanding>();
  for (const r of rows) {
    if (r.assignment !== "Include") continue;
    const landing = byPolicy.get(r.policyId);
    if (!landing) continue;
    const ids = seen.get(r.groupId) ?? new Set<string>();
    if (ids.has(r.policyId)) continue;
    ids.add(r.policyId);
    seen.set(r.groupId, ids);
    const prev = out.get(r.groupId);
    const severity =
      prev && LANDING_SEVERITIES.indexOf(prev.severity) <= LANDING_SEVERITIES.indexOf(landing.severity)
        ? prev.severity
        : landing.severity;
    out.set(r.groupId, { severity, policies: ids.size });
  }
  return out;
}

/** The severity colours, shared by every Landing mark so they always agree. */
export const SEVERITY_STYLE: Record<LandingSeverity, { pill: string; bar: string; dot: string; text: string }> = {
  critical: {
    pill: "bg-red-500/15 text-red-300 border-red-500/40",
    bar: "bg-red-400",
    dot: "bg-red-400",
    text: "text-red-300",
  },
  high: {
    pill: "bg-orange-500/15 text-orange-300 border-orange-500/40",
    bar: "bg-orange-400",
    dot: "bg-orange-400",
    text: "text-orange-300",
  },
  medium: {
    pill: "bg-amber-500/10 text-amber-300 border-amber-500/30",
    bar: "bg-amber-300",
    dot: "bg-amber-300",
    text: "text-amber-300",
  },
  low: {
    pill: "bg-ink-800 text-slate-300 border-ink-700",
    bar: "bg-slate-400",
    dot: "bg-slate-400",
    text: "text-slate-400",
  },
};
