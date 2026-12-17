import type { CoverageStatus } from "@intune-preflight/engine";

// Styles the two full-window comparisons share (see compareUi.tsx).

/** The app's table-header style (as in the baseline panel and the Manifest). */
export const HEAD = "bg-ink-900 text-[10px] font-medium uppercase tracking-wide text-slate-500";

/** The bordered box every table on the page sits in. */
export const TABLE_BOX = "rounded-md border border-ink-700 bg-ink-900";

/** Setting-coverage statuses: the same colours wherever coverage is shown. */
export const COVERAGE_STATUS_STYLE: Record<CoverageStatus, string> = {
  match: "bg-emerald-500/15 text-emerald-300",
  different: "bg-amber-500/15 text-amber-300",
  mixed: "bg-orange-500/15 text-orange-300",
  unverifiable: "bg-slate-500/20 text-slate-300",
  unassigned: "bg-orange-500/10 text-orange-200",
  missing: "bg-rose-500/15 text-rose-300",
};

export const pct = (r: number) => `${Math.round(r * 100)}%`;
