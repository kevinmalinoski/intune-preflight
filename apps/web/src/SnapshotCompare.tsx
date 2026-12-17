import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { Platform } from "@intune-preflight/shared";
import {
  CHANGE_STATUS_LABEL,
  CHANGE_STATUS_ORDER,
  compareReportFileName,
  compareReportToXlsx,
  COMPARE_SCOPE_LABEL,
  compareSettingCoverage,
  computeSimulation,
  coverageByPolicy,
  coverageInputsFromPolicies,
  maskSimulation,
  maskTenantData,
  policiesInScope,
  healthScore,
  INSPECTION_LABEL,
  INSPECTION_ORDER,
  inspectionToXlsx,
  PLATFORM_NAME,
  reportTime,
  restoreEndpoint,
  simulationOptionsFor,
  snapshotChanges,
  tenantChanges,
  XLSX_MIME,
  type ChangedSetting,
  type CompareScope,
  type RestoredEndpoint,
  type ChangeStatus,
  type CoveragePolicyGroup,
  type CoverageRow,
  type CoverageSetting,
  type PlatformInspection,
  type CoverageStatus,
  type DiffSettingValue,
  type PolicyChanges,
  type Snapshot,
  type SnapshotEndpoint,
  type SnapshotChanges,
} from "@intune-preflight/engine";
import { homeApi, type TenantSnapshotSource } from "./api.ts";
import { COVERAGE_STATUS_STYLE, HEAD, pct, TABLE_BOX } from "./compareStyles.ts";
import { describeEndpoint, platformLabel, type CockpitSet } from "./compareScope.ts";
import {
  CloseButton,
  ExportButton,
  FilterChip,
  ScopeNote,
  ScopeSwitch,
  SearchBox,
  SectionHeading,
  Segmented,
} from "./compareUi.tsx";
import { saveDownload } from "./download.ts";
import { PLATFORM_OPTIONS } from "./platforms.ts";
import { PortalLink } from "./PortalLink.tsx";
import { ClampedValue } from "./snapshotUi.tsx";
import { savedAt, tenantName } from "./snapshotSession.ts";

// The snapshot comparison, over the whole window like the Open Intune Baseline
// comparison and laid out the same way (Kevin: OIB's is logical and simple):
// a headline figure, status filters that carry the counts, a search box, and
// a list of policies with a bar each that opens onto their settings.
//
// Kevin's main case is a managed services engineer: their "best-of" snapshot,
// usually from another tenant, as the reference, inspected against a
// customer's tenant like a 100-point car inspection ("you are at about 70%
// configuration health for Windows endpoints"). So:
//  - Health check (the default, any file): a configuration health score per
//    platform, then each finding: what we recommend, what they have, and
//    whether it passes. The file is the reference, never "the past".
//  - What changed (this tenant's own files only, secondary): then and now,
//    policy by policy. Policy and group ids mean nothing in another tenant.
// And the scope every compare offers, first in the toolbar (compareUi.tsx):
// the policy set loaded in the cockpit -- against, on the file's side, what
// the file's own saved endpoint got -- or the whole tenant.
// Desktop only, as the rest of Snapshots.

type View = "check" | "changes";

const CHANGE_STYLE: Record<ChangeStatus, string> = {
  changed: "bg-amber-500/15 text-amber-300",
  added: "bg-sky-500/15 text-sky-300",
  removed: "bg-rose-500/15 text-rose-300",
  unchanged: "bg-emerald-500/15 text-emerald-300",
};

// One column template for each list, shared by both views where they can be,
// so the policy rows line up from one view to the other, and every table
// starts with the same 1rem lead (the ▸ column), so names line up down the page.
const POLICY_COLS = "grid grid-cols-[1rem_minmax(0,1fr)_8rem_7rem_3rem_4rem] items-center gap-x-4";
const CHANGE_SETTING_COLS = "grid grid-cols-[1rem_minmax(0,4fr)_minmax(0,4fr)_minmax(0,4fr)_6rem] items-start gap-x-4";
const COVERAGE_SETTING_COLS = "grid grid-cols-[1rem_minmax(0,4fr)_minmax(0,3fr)_11rem_minmax(0,6fr)] gap-x-4";
const APP_COLS = "grid grid-cols-[1rem_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_6rem] items-center gap-x-4";

const matches = (query: string, text: string) => !query || text.toLowerCase().includes(query);

function Bar({ parts, total }: { parts: { n: number; className: string }[]; total: number }) {
  return (
    <div className="flex h-1.5 w-full overflow-hidden rounded bg-ink-700" aria-hidden>
      {parts.map((p, i) => (
        <div key={i} className={p.className} style={{ width: `${(p.n / Math.max(total, 1)) * 100}%` }} />
      ))}
    </div>
  );
}

function Pill({ className, children }: { className: string; children: string }) {
  return (
    <span className={`inline-block whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-medium ${className}`}>
      {children}
    </span>
  );
}

/** Values one per policy: `value · policy ↗`. */
function Values({ values, empty }: { values: DiffSettingValue[]; empty: string }) {
  if (values.length === 0) return <span className="text-slate-600">{empty}</span>;
  return (
    <div className="min-w-0 space-y-0.5">
      {values.map((v, i) => (
        <div key={i} className="break-words">
          <span className="text-slate-300">
            <ClampedValue value={v.value} />
          </span>
          <span className="text-slate-500"> · {v.policyName}</span>
          <PortalLink url={v.portalUrl} name={v.policyName} compact className="ml-0.5 align-middle" />
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// What changed
// ---------------------------------------------------------------------------

function ChangePolicyBlock({
  p,
  filter,
  query,
  tenantWide,
}: {
  p: PolicyChanges;
  filter: ChangeStatus | "all";
  query: string;
  /** Whole-tenant scope: a policy is new or deleted, rather than applying or not. */
  tenantWide: boolean;
}) {
  const [open, setOpen] = useState(false);
  const rows = p.settings.filter(
    (s) => (filter === "all" || s.status === filter) && matches(query, `${s.displayName} ${s.cspArea} ${s.settingId}`)
  );
  // A policy that applies on one side only shows under Added / Removed even
  // when it has no settings of its own (an app config, a script).
  const sideMatch = (filter === "added" && p.applies === "now") || (filter === "removed" && p.applies === "then");
  if (rows.length === 0 && !sideMatch && (filter !== "all" || query)) return null;
  const c = p.counts;
  return (
    <div className="border-t border-ink-800 first:border-t-0">
      <div className={`${POLICY_COLS} px-3 py-2 text-[11px] hover:bg-ink-800 ${open ? "bg-ink-800/60" : ""}`}>
        <button
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          aria-label={`${open ? "Close" : "Open"} ${p.displayName}`}
          className="text-left text-slate-500"
        >
          {open ? "▾" : "▸"}
        </button>
        <span className="flex min-w-0 items-center gap-1">
          <button
            onClick={() => setOpen((o) => !o)}
            className="min-w-0 break-words text-left text-xs font-medium text-slate-200"
          >
            {p.displayName}
          </button>
          <PortalLink url={p.portalUrl} name={p.displayName} compact />
        </span>
        <span>
          {p.applies === "now" && (
            <Pill className={CHANGE_STYLE.added}>{tenantWide ? "New since" : "Now applies"}</Pill>
          )}
          {p.applies === "then" && (
            <Pill className={CHANGE_STYLE.removed}>{tenantWide ? "Deleted since" : "No longer applies"}</Pill>
          )}
        </span>
        <Bar
          total={c.total}
          parts={[
            { n: c.unchanged, className: "bg-emerald-400" },
            { n: c.changed, className: "bg-amber-400" },
            { n: c.added, className: "bg-sky-400" },
            { n: c.removed, className: "bg-rose-400" },
          ]}
        />
        <span className="text-right font-medium tabular-nums text-slate-200">
          {c.total ? pct(c.unchanged / c.total) : "–"}
        </span>
        <span className="text-right tabular-nums text-slate-400">
          {c.unchanged}/{c.total}
        </span>
      </div>
      {open && (
        <div className="bg-ink-950/40">
          {rows.length === 0 ? (
            <p className="border-t border-ink-800 px-3 py-2 pl-11 text-xs text-slate-500">
              {p.counts.total === 0 ? "This policy sets no settings Preflight compares." : "No setting matches."}
            </p>
          ) : (
            <>
              <div className={`${CHANGE_SETTING_COLS} border-t border-ink-800 px-3 py-1 ${HEAD}`}>
                <span />
                <span>Setting</span>
                <span>Then</span>
                <span>Now</span>
                <span>Status</span>
              </div>
              <ul>
                {rows.map((s) => (
                  <ChangeSettingRow key={s.settingId} s={s} />
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function ChangeSettingRow({ s }: { s: ChangedSetting }) {
  return (
    <li className={`${CHANGE_SETTING_COLS} border-t border-ink-800 px-3 py-2 text-xs`}>
      <span />
      <div className="min-w-0">
        <div className="break-words text-slate-200">{s.displayName}</div>
        <div className="break-words text-[10px] text-slate-500">{s.cspArea}</div>
      </div>
      <Values values={s.before} empty="Not set" />
      <Values values={s.after} empty="Not set" />
      <div className="space-y-1">
        <Pill className={CHANGE_STYLE[s.status]}>{CHANGE_STATUS_LABEL[s.status]}</Pill>
        {s.conflict && (
          <div>
            <Pill className={s.conflict === "gained" ? CHANGE_STYLE.removed : CHANGE_STYLE.unchanged}>
              {s.conflict === "gained" ? "Now a conflict" : "Conflict resolved"}
            </Pill>
          </div>
        )}
      </div>
    </li>
  );
}

function AppChanges({ apps }: { apps: SnapshotChanges["apps"] }) {
  const LABEL = { added: "Added", removed: "Removed", changed: "Intent changed" } as const;
  const STYLE = { added: CHANGE_STYLE.added, removed: CHANGE_STYLE.removed, changed: CHANGE_STYLE.changed };
  return (
    <div className={`${TABLE_BOX} text-xs`}>
      <div className={`${APP_COLS} border-b border-ink-700 px-3 py-1.5 ${HEAD}`}>
        <span />
        <span>App</span>
        <span>Then</span>
        <span>Now</span>
        <span>Status</span>
      </div>
      <ul className="divide-y divide-ink-800">
        {apps.map((a) => (
          <li key={a.id} className={`${APP_COLS} px-3 py-2`}>
            <span />
            <span className="flex min-w-0 items-center gap-1 text-slate-200">
              <span className="break-words">{a.displayName}</span>
              <PortalLink url={a.portalUrl} name={a.displayName} compact />
            </span>
            <span className={a.before.length ? "text-slate-300" : "text-slate-600"}>
              {a.before.join(", ") || "Not assigned"}
            </span>
            <span className={a.after.length ? "text-slate-300" : "text-slate-600"}>
              {a.after.join(", ") || "Not assigned"}
            </span>
            <span>
              <Pill className={STYLE[a.change]}>{LABEL[a.change]}</Pill>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ChangesView({
  snapshot,
  changes,
  scope,
  scopeNote,
  platform,
  restore,
  onOpenEndpoint,
  query,
  search,
  setSearch,
}: {
  snapshot: Snapshot;
  changes: SnapshotChanges;
  scope: CompareScope;
  scopeNote: ReactNode;
  platform: Platform;
  /** Loaded scope: the file's endpoint as restored here, and whether the cockpit is set up differently. */
  restore: { endpoint: SnapshotEndpoint; missing: RestoredEndpoint["missing"]; differs: boolean } | null;
  onOpenEndpoint: (endpoint: SnapshotEndpoint) => void;
  query: string;
  search: string;
  setSearch: (v: string) => void;
}) {
  const [filter, setFilter] = useState<ChangeStatus | "all">("all");
  const o = changes.overall;
  const tenantWide = scope === "tenant";
  const added = changes.diff.policies.added.length;
  const removed = changes.diff.policies.removed.length;
  const gained = changes.diff.conflicts.gained.length;
  const resolved = changes.diff.conflicts.lost.length;
  const policyNotes = (
    tenantWide
      ? [added && `${added} ${added === 1 ? "policy" : "policies"} new since`, removed && `${removed} deleted since`]
      : [
          added && `${added} ${added === 1 ? "policy" : "policies"} now apply`,
          removed && `${removed} no longer ${removed === 1 ? "applies" : "apply"}`,
          gained && `${gained} ${gained === 1 ? "conflict" : "conflicts"} gained`,
          resolved && `${resolved} resolved`,
        ]
  ).filter(Boolean);

  return (
    <>
      <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
        <div>
          <div className="text-3xl font-semibold text-slate-100">{pct(changes.unchangedShare)}</div>
          <div className="text-[11px] text-slate-400">
            {tenantWide
              ? `of the tenant's ${platformLabel(platform)} settings are as they were on ${savedAt(snapshot)}`
              : `of the endpoint's settings are the same as on ${savedAt(snapshot)}`}
          </div>
        </div>
        <div className="min-w-0 flex-1 space-y-0.5">
          {scopeNote}
          {policyNotes.length > 0 && <p className="text-[11px] text-slate-400">{policyNotes.join(" · ")}</p>}
        </div>
        {restore && (
          <button
            onClick={() => onOpenEndpoint(restore.endpoint)}
            title="Load the file's groups, filters and endpoint settings into the cockpit, to compare the same endpoint then and now"
            className="rounded-md border border-ink-700 bg-ink-800 px-2.5 py-1 text-xs text-slate-200 hover:bg-ink-700"
          >
            Simulate endpoint groups
          </button>
        )}
      </div>

      {restore?.differs && (
        <p className="rounded-md border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
          The cockpit is set up for a different endpoint than the file’s, so some of these differences come from the
          endpoint, not from changes to the tenant. Simulate endpoint groups loads the file’s endpoint into the cockpit.
          {restore.missing.length > 0 &&
            ` No longer in this tenant: ${restore.missing
              .map(
                (m) =>
                  `${m.kind === "group" ? "group" : m.kind === "filter" ? "filter" : "waitlisted policy"} ${m.displayName}`
              )
              .join(", ")}.`}
        </p>
      )}

      {changes.diff.identical && (
        <p className="rounded-md border border-emerald-400/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
          {tenantWide
            ? "No changes. Every policy for this platform is as it was when the snapshot was saved."
            : "No changes. The endpoint gets the same settings, policies, conflicts and apps now as the file's endpoint did then."}
        </p>
      )}

      <SectionHeading title="Policies" note="Then and now. Open a policy to see each setting.">
        <SearchBox value={search} onChange={setSearch} />
      </SectionHeading>
      <div className="flex flex-wrap gap-1">
        <FilterChip active={filter === "all"} onClick={() => setFilter("all")}>
          All {o.total}
        </FilterChip>
        {CHANGE_STATUS_ORDER.map((st) => (
          <FilterChip key={st} active={filter === st} onClick={() => setFilter(st)}>
            {CHANGE_STATUS_LABEL[st]} {o[st]}
          </FilterChip>
        ))}
      </div>
      <div className={TABLE_BOX}>
        <div className={`${POLICY_COLS} sticky top-0 z-10 rounded-t-md border-b border-ink-700 px-3 py-1.5 ${HEAD}`}>
          <span />
          <span>Policy</span>
          <span />
          <span className="col-span-2">Unchanged</span>
          <span className="text-right" title="Settings the same as in the snapshot, of the policy's total">
            Same
          </span>
        </div>
        {changes.policies.map((p) => (
          <ChangePolicyBlock key={p.id} p={p} filter={filter} query={query} tenantWide={tenantWide} />
        ))}
        {changes.policies.length === 0 && (
          <p className="px-3 py-2 text-xs text-slate-500">
            {tenantWide ? "No policy for this platform, then or now." : "No policy applies, then or now."}
          </p>
        )}
      </div>

      {changes.apps.length > 0 && (
        <>
          <SectionHeading title="Apps" note="Apps that reach the endpoint differently now." />
          <AppChanges apps={changes.apps} />
        </>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Health check
// ---------------------------------------------------------------------------

const RESULT_STYLE = COVERAGE_STATUS_STYLE;

function HealthPolicyBlock({
  g,
  filter,
  query,
  onHide,
}: {
  g: CoveragePolicyGroup;
  filter: CoverageStatus | "all";
  query: string;
  onHide: () => void;
}) {
  const [open, setOpen] = useState(false);
  const rows = g.rows.filter(
    (r) => (filter === "all" || r.status === filter) && matches(query, `${r.displayName} ${r.cspArea} ${r.key}`)
  );
  if (rows.length === 0 && (filter !== "all" || query)) return null;
  const c = g.counts;
  return (
    <div className="border-t border-ink-800 first:border-t-0">
      <div
        role="button"
        tabIndex={0}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
          e.preventDefault();
          setOpen((o) => !o);
        }}
        aria-expanded={open}
        className={`group ${POLICY_COLS} w-full cursor-pointer px-3 py-2 text-left text-[11px] hover:bg-ink-800 ${open ? "bg-ink-800/60" : ""}`}
      >
        <span className="text-slate-500">{open ? "▾" : "▸"}</span>
        <span className="min-w-0 break-words text-xs font-medium text-slate-200">{g.name}</span>
        <span>
          <button
            onClick={(e) => {
              e.stopPropagation();
              onHide();
            }}
            title="Leave this policy out of the health check: its settings leave the list, the score and the export"
            className="rounded px-1.5 py-0.5 text-[10px] text-slate-500 opacity-0 hover:bg-ink-700 hover:text-slate-200 focus:opacity-100 group-hover:opacity-100"
          >
            Hide
          </button>
        </span>
        <Bar
          total={c.total}
          parts={[
            { n: c.match, className: "bg-emerald-400" },
            { n: c.different + c.mixed, className: "bg-amber-400" },
            { n: c.unverifiable, className: "bg-slate-400" },
            { n: c.unassigned, className: "bg-orange-300/60" },
          ]}
        />
        <span className="text-right font-medium tabular-nums text-slate-200">{pct(g.coverage)}</span>
        <span className="text-right tabular-nums text-slate-400">
          {c.match}/{c.total}
        </span>
      </div>
      {open && (
        <div className="bg-ink-950/40">
          <div className={`${COVERAGE_SETTING_COLS} border-t border-ink-800 px-3 py-1 ${HEAD}`}>
            <span />
            <span>Setting</span>
            <span>Recommended</span>
            <span>Result</span>
            <span>What they have</span>
          </div>
          <ul>
            {rows.map((r) => (
              <HealthSettingRow key={r.key} r={r} />
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function HealthSettingRow({ r }: { r: CoverageRow }) {
  return (
    <li className={`${COVERAGE_SETTING_COLS} border-t border-ink-800 px-3 py-2 text-xs`}>
      <span />
      <div className="min-w-0">
        <div className="break-words text-slate-200">{r.displayName}</div>
        <div className="break-words text-[10px] text-slate-500">{r.cspArea}</div>
      </div>
      <div className="min-w-0 break-words text-slate-300">
        <ClampedValue value={r.referenceValues.join(" | ")} />
      </div>
      <div>
        <Pill className={RESULT_STYLE[r.status]}>{INSPECTION_LABEL[r.status]}</Pill>
      </div>
      <div className="min-w-0 space-y-0.5">
        {r.target.length === 0 ? (
          <span className="text-slate-600">Not set</span>
        ) : (
          r.target.map((t, i) => (
            <div key={i} className="break-words">
              <span className={t.verdict === "different" ? "text-amber-300" : "text-slate-300"}>
                <ClampedValue value={t.value} />
              </span>
              <span className="text-slate-500"> in {t.source.policyName}</span>
              {!t.source.assigned && (
                <span
                  className="ml-1 text-[10px] text-orange-200"
                  title="This policy has no assignment, so it reaches no device and doesn't count"
                >
                  (not assigned)
                </span>
              )}
              {t.matchedBy === "csp" && (
                <span className="ml-1 text-[10px] text-slate-500" title="Matched on the CSP path, not the setting id">
                  (by CSP path)
                </span>
              )}
            </div>
          ))
        )}
      </div>
    </li>
  );
}

/** One platform's score, as a tile that picks the platform. */
function ScoreTile({ i, active, onClick }: { i: PlatformInspection; active: boolean; onClick?: () => void }) {
  const s = i.report.summary;
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      disabled={!onClick}
      className={`min-w-36 rounded-md border px-3 py-2 text-left ${
        active ? "border-sky-500/60 bg-sky-500/10" : "border-ink-700 bg-ink-900 hover:bg-ink-800"
      } disabled:cursor-default`}
    >
      <div className="text-[11px] text-slate-400">{PLATFORM_NAME[i.platform]}</div>
      <div className="text-xl font-semibold tabular-nums text-slate-100">{healthScore(i.report)}%</div>
      <div className="text-[10px] text-slate-500">
        {s.match} of {s.total} pass
      </div>
    </button>
  );
}

function HealthView({
  inspections,
  platform,
  onPlatform,
  scopeNote,
  query,
  search,
  setSearch,
  hidden,
  onHiddenChange,
}: {
  inspections: PlatformInspection[];
  platform: Platform;
  onPlatform?: (p: Platform) => void;
  scopeNote: ReactNode;
  query: string;
  search: string;
  setSearch: (v: string) => void;
  /** Reference policies left out, by id and name. */
  hidden: { id: string; name: string }[];
  onHiddenChange: (ids: string[]) => void;
}) {
  const [filter, setFilter] = useState<CoverageStatus | "all">("all");
  const shown = inspections.find((i) => i.platform === platform) ?? inspections[0];
  const groups = useMemo(() => (shown ? coverageByPolicy(shown.report) : []), [shown]);
  const hiddenIds = hidden.map((h) => h.id);
  const hiddenLine = hidden.length > 0 && (
    <div className="flex flex-wrap items-center gap-1 text-[11px] text-slate-400">
      <span>
        {hidden.length} {hidden.length === 1 ? "policy" : "policies"} hidden, left out of the score and the export:
      </span>
      {hidden.map((h) => (
        <button
          key={h.id}
          onClick={() => onHiddenChange(hiddenIds.filter((id) => id !== h.id))}
          title="Show this policy again"
          className="rounded border border-ink-700 px-1.5 py-0.5 text-slate-300 hover:bg-ink-800"
        >
          {h.name} <span className="text-slate-500">×</span>
        </button>
      ))}
      {hidden.length > 1 && (
        <button onClick={() => onHiddenChange([])} className="text-sky-300 hover:text-sky-200">
          Show all
        </button>
      )}
    </div>
  );
  if (!shown) {
    return (
      <>
        <p className="text-xs text-slate-400">
          The reference has no settings in an assigned policy to check, for any platform in this scope.
        </p>
        {hiddenLine}
      </>
    );
  }
  const s = shown.report.summary;
  return (
    <>
      <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
        <div>
          <div className="text-3xl font-semibold text-slate-100">{healthScore(shown.report)}%</div>
          <div className="text-[11px] text-slate-400">
            {PLATFORM_NAME[shown.platform]} configuration health: {s.match} of the reference’s {s.total} recommended
            settings are set as recommended in an assigned policy
          </div>
        </div>
        {inspections.length > 1 && (
          <div className="flex flex-wrap gap-2">
            {inspections.map((i) => (
              <ScoreTile
                key={i.platform}
                i={i}
                active={i.platform === shown.platform}
                {...(onPlatform ? { onClick: () => onPlatform(i.platform) } : {})}
              />
            ))}
          </div>
        )}
      </div>
      <div className="space-y-0.5 text-[11px] leading-relaxed text-slate-400">
        {scopeNote}
        <p>
          Policy names and how settings are split between policies don’t matter: a setting passes wherever it’s set.
          {s.notCompared > 0 &&
            ` ${s.notCompared} reference settings belong to per-profile payloads (Wi-Fi, VPN, certificates, scripts) that have no identity across tenants, so they aren’t checked.`}
        </p>
      </div>

      <SectionHeading title="Inspection" note="By recommended policy. Open one to see each setting.">
        <SearchBox value={search} onChange={setSearch} />
      </SectionHeading>
      <div className="flex flex-wrap gap-1">
        <FilterChip active={filter === "all"} onClick={() => setFilter("all")}>
          All {s.total}
        </FilterChip>
        {INSPECTION_ORDER.filter((st) => s[st] > 0 || st === "match" || st === "missing").map((st) => (
          <FilterChip key={st} active={filter === st} onClick={() => setFilter(st)}>
            {INSPECTION_LABEL[st]} {s[st]}
          </FilterChip>
        ))}
      </div>
      {hiddenLine}
      <div className={TABLE_BOX}>
        <div className={`${POLICY_COLS} sticky top-0 z-10 rounded-t-md border-b border-ink-700 px-3 py-1.5 ${HEAD}`}>
          <span />
          <span>Recommended policy</span>
          <span />
          <span className="col-span-2">Health</span>
          <span className="text-right" title="Settings that pass, of the policy's recommended settings">
            Pass
          </span>
        </div>
        {groups.map((g) => (
          <HealthPolicyBlock
            key={g.id}
            g={g}
            filter={filter}
            query={query}
            onHide={() => onHiddenChange([...hiddenIds, g.id])}
          />
        ))}
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// The screen
// ---------------------------------------------------------------------------

const PLATFORMS: Platform[] = ["windows", "macos", "ios", "android"];

export function SnapshotCompare({
  snapshot,
  fileName,
  sameTenant,
  cockpit,
  scope: chosenScope,
  onScopeChange: setScope,
  hiddenPolicyIds,
  onHiddenChange,
  onClose,
  onOpenEndpoint,
  onBrowse,
}: {
  snapshot: Snapshot;
  /** The file's name: an engineer's reference is known by it ("best-of.preflight.json"). */
  fileName: string;
  /** The file is from the tenant loaded now, so its policies and endpoint mean the same here. */
  sameTenant: boolean;
  /** The policy set loaded in the cockpit, for the "Loaded in the cockpit" scope; null until it has one. */
  cockpit: CockpitSet | null;
  /** Held by App, so it outlasts the screen being closed and opened again for the same file. */
  scope: CompareScope;
  onScopeChange: (scope: CompareScope) => void;
  /** Reference policies hidden from the health check. Held by App, like the scope. */
  hiddenPolicyIds: string[];
  onHiddenChange: (ids: string[]) => void;
  onClose: () => void;
  /** Put the restored endpoint into the simulator. */
  onOpenEndpoint: (endpoint: SnapshotEndpoint) => void;
  /** Browse the file's tenant as it was saved, read-only. */
  onBrowse: () => void;
}) {
  // Kevin: the main use is an engineer's best-of snapshot inspected against a
  // customer's tenant, so every file opens on the health check. What changed
  // (the same tenant over time) is the second view, for this tenant's own files.
  const [chosenView, setView] = useState<View>("check");
  const view: View = sameTenant ? chosenView : "check";
  const scope: CompareScope = cockpit ? chosenScope : "tenant";
  const [home, setHome] = useState<TenantSnapshotSource | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [platform, setPlatform] = useState<Platform | null>(null);
  const [search, setSearch] = useState("");

  useEffect(() => {
    let live = true;
    homeApi
      .snapshotSource()
      .then((s) => live && setHome(s))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const masked = snapshot.masking === "masked";
  // The file's side of the loaded scope: what the file's own saved endpoint got.
  const fileSim = useMemo(
    () => computeSimulation(snapshot.tenant, simulationOptionsFor(snapshot.endpoint)),
    [snapshot]
  );

  // The health check: the reference's settings (in its assigned policies) looked
  // for in this tenant. Whole tenant: one inspection per platform the reference
  // configures. Loaded: the two simulated policy sets, everything in them applying.
  const inspections = useMemo<PlatformInspection[] | null>(() => {
    if (!home) return null;
    const hiddenSet = new Set(hiddenPolicyIds);
    const assignedOnly = (inputs: CoverageSetting[]) =>
      inputs.filter((i) => i.source.assigned && !hiddenSet.has(i.source.policyId));
    if (scope === "loaded" && cockpit) {
      const reference = coverageInputsFromPolicies(
        policiesInScope(
          snapshot.tenant.policies,
          fileSim.policies.map((p) => p.id)
        )
      );
      const target = coverageInputsFromPolicies(
        policiesInScope(
          home.tenant.policies,
          cockpit.simulation.policies.map((p) => p.id)
        )
      );
      return [{ platform: cockpit.endpoint.platform, report: compareSettingCoverage(assignedOnly(reference), target) }];
    }
    return PLATFORMS.map((p) => ({
      platform: p,
      reference: assignedOnly(coverageInputsFromPolicies(snapshot.tenant.policies, { platform: p })),
    }))
      .filter((x) => x.reference.length > 0)
      .map((x) => ({
        platform: x.platform,
        report: compareSettingCoverage(
          x.reference,
          coverageInputsFromPolicies(home.tenant.policies, { platform: x.platform })
        ),
      }))
      .filter((x) => x.report.summary.total > 0);
  }, [home, snapshot, scope, cockpit, fileSim, hiddenPolicyIds]);
  const hidden = useMemo(
    () =>
      hiddenPolicyIds.map((id) => ({
        id,
        name: snapshot.tenant.policies.find((p) => p.id === id)?.displayName ?? id,
      })),
    [hiddenPolicyIds, snapshot]
  );

  // The platform shown: the one picked, else the reference's biggest.
  const biggest = inspections?.reduce<PlatformInspection | undefined>(
    (a, b) => (!a || b.report.summary.total > a.report.summary.total ? b : a),
    undefined
  );
  const checkPlatform: Platform =
    scope === "loaded" && cockpit
      ? cockpit.endpoint.platform
      : platform && inspections?.some((i) => i.platform === platform)
        ? platform
        : (biggest?.platform ?? snapshot.endpoint.platform);
  const changesPlatform: Platform = platform ?? snapshot.endpoint.platform;

  const changes = useMemo(() => {
    if (!home || !sameTenant) return null;
    // A masked file holds script fingerprints, so the live side is compared masked too.
    const now = masked ? maskTenantData(home.tenant) : home.tenant;
    const restored = restoreEndpoint(snapshot, now);
    if (scope === "tenant") {
      return { restored, result: tenantChanges(snapshot.tenant.policies, now.policies, changesPlatform) };
    }
    if (!cockpit) return null;
    const after = masked ? maskSimulation(cockpit.simulation) : cockpit.simulation;
    return { restored, result: snapshotChanges(fileSim, after) };
  }, [home, snapshot, sameTenant, masked, scope, changesPlatform, cockpit, fileSim]);

  const fromWhere = sameTenant ? "this tenant" : tenantName(snapshot);
  const fileEndpoint = describeEndpoint(
    snapshot.endpoint,
    (id) => snapshot.tenant.groups.find((g) => g.id === id)?.displayName ?? id,
    (id) => snapshot.tenant.assignmentFilters.find((f) => f.id === id)?.displayName ?? id
  );
  const cockpitEndpoint = cockpit
    ? describeEndpoint(
        cockpit.endpoint,
        (id) => home?.tenant.groups.find((g) => g.id === id)?.displayName ?? id,
        (id) => home?.tenant.assignmentFilters.find((f) => f.id === id)?.displayName ?? id
      )
    : "";
  const count = (n: number) => `${n} ${n === 1 ? "policy" : "policies"}`;
  const loaded = scope === "loaded" && cockpit;
  const scopeText = loaded
    ? view === "check"
      ? `the reference's own saved endpoint (${count(fileSim.policies.length)}: ${fileEndpoint}) checked against the endpoint set up in the cockpit (${count(cockpit.simulation.policies.length)}: ${cockpitEndpoint})`
      : `the file's own saved endpoint (${count(fileSim.policies.length)}: ${fileEndpoint}) against the endpoint set up in the cockpit (${count(cockpit.simulation.policies.length)}: ${cockpitEndpoint})`
    : view === "check"
      ? "every policy the reference assigns, checked against every policy in this tenant, assigned or not; settings set only in unassigned policies are shown apart and don't pass"
      : `every ${platformLabel(changesPlatform)} policy in the tenant, assigned or not, then against now, whatever any endpoint gets`;
  const scopeNote = <ScopeNote scope={scope}>{scopeText}.</ScopeNote>;

  // Loaded scope: is the cockpit set up for the file's endpoint (as restored here)?
  const restore =
    loaded && changes
      ? {
          endpoint: changes.restored.endpoint,
          missing: changes.restored.missing,
          differs: !sameEndpoint(changes.restored.endpoint, cockpit.endpoint),
        }
      : null;

  // Built inside the click, nothing awaited first -- see download.ts.
  const exportXlsx = () => {
    if (view === "changes" && changes) {
      const ctx = {
        snapshot,
        restored: changes.restored,
        comparedAt: new Date().toISOString(),
        scope: { kind: scope, description: scopeText, platform: loaded ? cockpit.endpoint.platform : changesPlatform },
        ...(home?.tenantId ? { tenantId: home.tenantId } : {}),
      };
      saveDownload(
        { kind: "bytes", bytes: compareReportToXlsx(changes.result.diff, ctx), mime: XLSX_MIME },
        compareReportFileName(ctx)
      );
    } else if (view === "check" && inspections) {
      const today = new Date().toISOString();
      const about = [
        ["Intune Preflight", "Configuration health check"],
        ["Tenant inspected", home?.tenantId ?? (home?.mode === "demo" ? "The sample tenant" : "Not recorded")],
        ["Inspected", reportTime(today)],
        [
          "Reference",
          `${fileName}, saved ${reportTime(snapshot.createdAt)} from ${snapshot.source.tenantId ?? fromWhere}`,
        ],
        ["Scope", `${COMPARE_SCOPE_LABEL[scope]}: ${scopeText}`],
        ...(hidden.length ? [["Left out of the check", hidden.map((h) => h.name).join(", ")]] : []),
      ];
      saveDownload(
        { kind: "bytes", bytes: inspectionToXlsx(inspections, about), mime: XLSX_MIME },
        `health-check-${today.slice(0, 10)}.xlsx`
      );
    }
  };

  const query = search.trim().toLowerCase();
  const ready = view === "changes" ? changes : inspections;

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-3 border-b border-ink-700 bg-ink-900 px-4 py-3">
        <ScopeSwitch
          value={scope}
          onChange={setScope}
          {...(cockpit ? {} : { loadedUnavailable: "The cockpit hasn't simulated an endpoint yet" })}
        />
        {sameTenant && (
          <Segmented
            label="View"
            value={view}
            onChange={setView}
            options={[
              {
                value: "check",
                label: "Health check",
                title: "The snapshot's settings as the reference, checked against this tenant",
              },
              { value: "changes", label: "What changed", title: "This tenant then and now, policy by policy" },
            ]}
          />
        )}
        {view === "changes" && scope === "tenant" && (
          <select
            value={changesPlatform}
            onChange={(e) => setPlatform(e.target.value as Platform)}
            aria-label="Platform"
            className="rounded-md border border-ink-700 bg-ink-800 px-2 py-1 text-xs text-slate-200"
          >
            {PLATFORM_OPTIONS.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </select>
        )}
        <span className="min-w-0 truncate text-[11px] text-slate-400" title={snapshot.source.tenantId}>
          Reference <span className="text-slate-300">{fileName}</span>, saved {savedAt(snapshot)} from {fromWhere}
        </span>
        <div className="ml-auto flex items-center gap-2">
          {ready && <ExportButton onClick={exportXlsx} />}
          <CloseButton onClose={onClose} />
        </div>
      </div>

      <div className="flex-1 overflow-auto">
        <div className="mx-auto max-w-6xl space-y-3 px-6 py-5">
          {error && <p className="text-sm text-red-400">Couldn’t read this tenant: {error}</p>}
          {!ready && !error && <p className="text-xs text-slate-400">Inspecting…</p>}
          {view === "check" && inspections && (
            <HealthView
              key={`${scope}-${checkPlatform}`}
              inspections={inspections}
              platform={checkPlatform}
              {...(loaded ? {} : { onPlatform: setPlatform })}
              scopeNote={scopeNote}
              query={query}
              search={search}
              setSearch={setSearch}
              hidden={hidden}
              onHiddenChange={onHiddenChange}
            />
          )}
          {view === "changes" && changes && (
            <ChangesView
              key={`${scope}-${changesPlatform}`}
              snapshot={snapshot}
              changes={changes.result}
              scope={scope}
              scopeNote={scopeNote}
              platform={changesPlatform}
              restore={restore}
              onOpenEndpoint={onOpenEndpoint}
              query={query}
              search={search}
              setSearch={setSearch}
            />
          )}
          <div className="flex flex-wrap items-center gap-3 border-t border-ink-800 pt-4">
            <button onClick={onBrowse} className="text-[11px] text-slate-500 hover:text-slate-300">
              Browse {sameTenant ? "the tenant" : tenantName(snapshot)} as it was saved →
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** The same endpoint, near enough: same platform, filters and waitlist, and every file group selected. */
function sameEndpoint(file: SnapshotEndpoint, cockpit: SnapshotEndpoint): boolean {
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
  return (
    file.platform === cockpit.platform &&
    file.isAutopilotDevice === cockpit.isAutopilotDevice &&
    file.groupTag === cockpit.groupTag &&
    same(file.deviceFilterIds, cockpit.deviceFilterIds) &&
    same(file.unassignedPolicyIds, cockpit.unassignedPolicyIds) &&
    file.groupIds.every((g) => cockpit.groupIds.includes(g))
  );
}
