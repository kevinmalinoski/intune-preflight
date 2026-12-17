import { useEffect, useMemo, useRef, useState } from "react";
import type { IntunePolicy } from "@intune-preflight/shared";
import {
  compareWithOib,
  OIB_REPO_URL,
  OIB_STATUS_LABEL,
  OIB_STATUS_ORDER,
  oibAuditToXlsx,
  oibMigrationToXlsx,
  oibPolicyAdvice,
  XLSX_MIME,
  type CompareScope,
  type CoverageStatus,
  type OibComparison,
  type OibPolicyResult,
  type OibRelease,
  type OibReleaseChoice,
  type OibSettingResult,
} from "@intune-preflight/engine";
import { api } from "./api.ts";
import { saveDownload } from "./download.ts";
import { COVERAGE_STATUS_STYLE, HEAD, pct, TABLE_BOX } from "./compareStyles.ts";
import type { CockpitSet } from "./compareScope.ts";
import { CloseButton, ScopeNote, ScopeSwitch, SectionHeading } from "./compareUi.tsx";
import { fetchOibRelease, findLatestOibRelease, listOibReleases, oibReleaseUrl } from "./oibSource.ts";

// The Open Intune Baseline comparison, opened from "Compare with OIB…" in the
// full merged baseline panel and shown over the whole window (Kevin: no new
// top-level tab; a separate button beside the Snapshots menu). Desktop layout
// only (Kevin: the v4 features are built for the big screen). It opens on a decision -- migrate to
// OIB, or keep your own policies and audit them against it -- because the two
// read the same comparison for different ends. Both match at SETTING level:
// every org splits policies differently, so names are never compared.

type Mode = "migrate" | "audit";

const MODES: { value: Mode; label: string; icon: string; blurb: string }[] = [
  {
    value: "migrate",
    label: "Migrate to OIB",
    icon: "🧳",
    blurb:
      "Map your production settings onto OIB's policies: what's already set and where, what differs, what OIB adds, and which of your settings OIB doesn't cover and you'd have to keep. Exports as a migration worksheet.",
  },
  {
    value: "audit",
    label: "Audit against OIB",
    icon: "🔍",
    blurb:
      "Keep your own policy structure and measure it against OIB: every OIB setting is set the same, set differently, or missing somewhere in production, with a coverage figure per OIB policy and overall.",
  },
];

/** Migrate mode says what to DO with each; the audit uses the shared words. */
const MIGRATE_LABEL: Record<CoverageStatus, string> = {
  match: "Already set",
  different: "Decide",
  mixed: "Policies disagree",
  unverifiable: "Check value",
  unassigned: "Not assigned",
  missing: "New with OIB",
};

function Credit() {
  return (
    <p className="text-[11px] leading-snug text-slate-500">
      Compared with the{" "}
      <a href={OIB_REPO_URL} target="_blank" rel="noreferrer" className="text-sky-400 hover:underline">
        Open Intune Baseline
      </a>{" "}
      by James Robinson (SkipToTheEndpoint), licensed GPL-3.0. Preflight downloads it from GitHub when you load it and
      doesn't redistribute it. OIB is a starting point, not a standard: review every setting against your own needs.
    </p>
  );
}

// One column template per table, so rows line up with each other, with their
// header, and from one OIB policy to the next. Every table starts with the same
// 1rem lead (the ▸ column), so names line up down the whole page.
const POLICY_COLS: Record<Mode, string> = {
  audit: "grid grid-cols-[1rem_minmax(0,1fr)_7rem_7rem_3rem_4rem] items-center gap-x-4",
  migrate: "grid grid-cols-[1rem_minmax(0,1fr)_7rem_repeat(5,5rem)] items-center gap-x-4",
};
const SETTING_COLS = "grid grid-cols-[1rem_minmax(0,4fr)_minmax(0,3fr)_11rem_minmax(0,6fr)] gap-x-4";
const PRODUCTION_COLS = "grid grid-cols-[1rem_minmax(0,1fr)_7rem_minmax(0,1fr)] items-center gap-x-4";

/** Migrate mode's count columns, in the same order as the filters; "Decide" also counts "policies disagree". */
const MIGRATE_COLUMNS = OIB_STATUS_ORDER.filter((st) => st !== "mixed");
const MIGRATE_TONE: Partial<Record<CoverageStatus, string>> = {
  match: "text-emerald-300",
  different: "text-amber-300",
  unassigned: "text-orange-200",
  missing: "text-rose-300",
};
const migrateCount = (c: OibPolicyResult["counts"], st: CoverageStatus) =>
  st === "different" ? c.different + c.mixed : c[st];

function StatusPill({ status, mode }: { status: CoverageStatus; mode: Mode }) {
  return (
    <span className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-medium ${COVERAGE_STATUS_STYLE[status]}`}>
      {mode === "migrate" ? MIGRATE_LABEL[status] : OIB_STATUS_LABEL[status]}
    </span>
  );
}

function CoverageBar({ p }: { p: OibPolicyResult }) {
  const w = (n: number) => `${(n / Math.max(p.counts.total, 1)) * 100}%`;
  return (
    <div className="flex h-1.5 w-full overflow-hidden rounded bg-ink-700" aria-hidden>
      <div className="bg-emerald-400" style={{ width: w(p.counts.match) }} />
      <div className="bg-amber-400" style={{ width: w(p.counts.different + p.counts.mixed) }} />
      <div className="bg-slate-400" style={{ width: w(p.counts.unverifiable) }} />
      <div className="bg-orange-300/60" style={{ width: w(p.counts.unassigned) }} />
    </div>
  );
}

/** A count cell: right-aligned, and a dim dash for zero so the real numbers stand out. */
function Count({ n, tone = "text-slate-300" }: { n: number; tone?: string }) {
  return <span className={`text-right tabular-nums ${n === 0 ? "text-slate-600" : tone}`}>{n === 0 ? "–" : n}</span>;
}

function PolicyListHeader({ mode }: { mode: Mode }) {
  return (
    <div className={`${POLICY_COLS[mode]} sticky top-0 z-10 rounded-t-md border-b border-ink-700 px-3 py-1.5 ${HEAD}`}>
      <span />
      <span>OIB policy</span>
      <span />
      {mode === "audit" ? (
        <>
          <span className="col-span-2">Coverage</span>
          <span className="text-right" title="Settings set to OIB's value in an assigned policy, of the policy's total">
            Same
          </span>
        </>
      ) : (
        MIGRATE_COLUMNS.map((st) => (
          <span key={st} className="text-right">
            {MIGRATE_LABEL[st]}
          </span>
        ))
      )}
    </div>
  );
}

function SettingTableHeader({ mode }: { mode: Mode }) {
  return (
    <div className={`${SETTING_COLS} border-t border-ink-800 px-3 py-1 ${HEAD}`}>
      <span />
      <span>Setting</span>
      <span>OIB value</span>
      <span>{mode === "migrate" ? "Action" : "Status"}</span>
      <span>Where it's set in production</span>
    </div>
  );
}

function SettingRow({ s, mode }: { s: OibSettingResult; mode: Mode }) {
  return (
    <li className={`${SETTING_COLS} border-t border-ink-800 px-3 py-2 text-xs`}>
      <span />
      <div className="min-w-0">
        <div className="break-words text-slate-200">{s.displayName}</div>
        <div className="break-words text-[10px] text-slate-500">{s.cspArea}</div>
      </div>
      <div className="min-w-0 break-words text-slate-300">{s.oibValue}</div>
      <div>
        <StatusPill status={s.status} mode={mode} />
      </div>
      <div className="min-w-0 space-y-0.5">
        {s.matches.length === 0 ? (
          <span className="text-slate-600">Not set in production</span>
        ) : (
          s.matches.map((m) => (
            <div key={`${m.policyId}-${m.matchedBy}`} className="break-words">
              <span className={m.sameValue === false ? "text-amber-300" : "text-slate-300"}>{m.value}</span>
              <span className="text-slate-500"> in {m.policyName}</span>
              {!m.assigned && (
                <span
                  className="ml-1 text-[10px] text-orange-200"
                  title="This policy has no assignment, so it reaches no device and doesn't count"
                >
                  (not assigned)
                </span>
              )}
              {m.matchedBy === "cspPath" && (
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

function PolicyBlock({
  p,
  mode,
  filter,
  query,
}: {
  p: OibPolicyResult;
  mode: Mode;
  filter: CoverageStatus | "all";
  query: string;
}) {
  const [open, setOpen] = useState(false);
  const rows = p.settings.filter(
    (s) =>
      (filter === "all" || s.status === filter) &&
      (!query || `${s.displayName} ${s.cspArea} ${s.settingId}`.toLowerCase().includes(query))
  );
  if (rows.length === 0 && (filter !== "all" || query)) return null;
  const c = p.counts;
  return (
    <div className="border-t border-ink-800 first:border-t-0">
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className={`${POLICY_COLS[mode]} w-full px-3 py-2 text-left text-[11px] hover:bg-ink-800 ${open ? "bg-ink-800/60" : ""}`}
      >
        <span className="text-slate-500">{open ? "▾" : "▸"}</span>
        <span className="min-w-0 break-words text-xs font-medium text-slate-200">{p.name}</span>
        <span>
          {p.family && !p.countsTowardOverall && (
            <span
              className="whitespace-nowrap rounded bg-ink-800 px-1.5 py-0.5 text-[10px] text-slate-500"
              title="OIB ships its rings as alternatives; only the best-covered one counts toward the overall figure."
            >
              alternative ring
            </span>
          )}
        </span>
        {mode === "audit" ? (
          <>
            <CoverageBar p={p} />
            <span className="text-right font-medium tabular-nums text-slate-200">{pct(p.coverage)}</span>
            <span className="text-right tabular-nums text-slate-400">
              {c.match}/{c.total}
            </span>
          </>
        ) : (
          MIGRATE_COLUMNS.map((st) => <Count key={st} n={migrateCount(c, st)} tone={MIGRATE_TONE[st]} />)
        )}
      </button>
      {open && (
        <div className="bg-ink-950/40">
          <SettingTableHeader mode={mode} />
          <ul>
            {rows.map((s) => (
              <SettingRow key={s.settingId} s={s} mode={mode} />
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function Summary({ cmp, mode }: { cmp: OibComparison; mode: Mode }) {
  const o = cmp.overall;
  if (mode === "audit") {
    return (
      <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
        <div>
          <div className="text-3xl font-semibold text-slate-100">{pct(o.coverage)}</div>
          <div className="text-[11px] text-slate-400">of OIB's settings set to OIB's value in an assigned policy</div>
        </div>
        <div className="flex flex-wrap gap-1.5 text-[11px]">
          {OIB_STATUS_ORDER.filter((st) => o[st] > 0 || st === "match" || st === "missing").map((st) => (
            <span key={st} className={`rounded px-2 py-1 ${COVERAGE_STATUS_STYLE[st]}`}>
              {o[st]} {OIB_STATUS_LABEL[st].toLowerCase()}
            </span>
          ))}
          <span className="rounded bg-ink-800 px-2 py-1 text-slate-400">
            {cmp.tenantPolicies.length} production policies
          </span>
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap gap-1.5 text-[11px]">
      <span className={`rounded px-2 py-1 ${COVERAGE_STATUS_STYLE.missing}`}>{o.missing} new with OIB</span>
      <span className={`rounded px-2 py-1 ${COVERAGE_STATUS_STYLE.different}`}>
        {o.different + o.mixed} set differently: decide
      </span>
      {o.unverifiable > 0 && (
        <span className={`rounded px-2 py-1 ${COVERAGE_STATUS_STYLE.unverifiable}`}>{o.unverifiable} to check</span>
      )}
      {o.unassigned > 0 && (
        <span className={`rounded px-2 py-1 ${COVERAGE_STATUS_STYLE.unassigned}`}>
          {o.unassigned} only in unassigned policies
        </span>
      )}
      <span className={`rounded px-2 py-1 ${COVERAGE_STATUS_STYLE.match}`}>{o.match} already set as OIB sets them</span>
      <span className="rounded bg-ink-800 px-2 py-1 text-slate-300">
        {cmp.notInOib.length} of your settings OIB doesn't cover
      </span>
    </div>
  );
}

function NotInOibGroup({ name, rows }: { name: string; rows: OibComparison["notInOib"] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="border-t border-ink-800 first:border-t-0">
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className={`${PRODUCTION_COLS} w-full px-3 py-2 text-left text-[11px] hover:bg-ink-800 ${open ? "bg-ink-800/60" : ""}`}
      >
        <span className="text-slate-500">{open ? "▾" : "▸"}</span>
        <span className="min-w-0 break-words text-xs font-medium text-slate-200">{name}</span>
        <span className="text-right tabular-nums text-slate-400">{rows.length} to keep</span>
        <span />
      </button>
      {open && (
        <div className="bg-ink-950/40">
          <div className={`${SETTING_COLS} border-t border-ink-800 px-3 py-1 ${HEAD}`}>
            <span />
            <span>Setting</span>
            <span className="col-span-3">Your value</span>
          </div>
          <ul>
            {rows.map((n) => (
              <li key={n.settingId} className={`${SETTING_COLS} border-t border-ink-800 px-3 py-1.5 text-xs`}>
                <span />
                <div className="min-w-0">
                  <div className="break-words text-slate-200">{n.displayName}</div>
                  <div className="break-words text-[10px] text-slate-500">{n.cspArea}</div>
                </div>
                <div className="col-span-3 min-w-0 break-words text-slate-300">{n.value}</div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function NotInOib({ cmp }: { cmp: OibComparison }) {
  const byPolicy = useMemo(() => {
    const m = new Map<string, typeof cmp.notInOib>();
    for (const n of cmp.notInOib) m.set(n.policyName, [...(m.get(n.policyName) ?? []), n]);
    return [...m.entries()];
  }, [cmp]);
  if (byPolicy.length === 0) {
    return <p className="text-xs text-slate-400">Every production setting is one OIB covers.</p>;
  }
  return (
    <div className={TABLE_BOX}>
      <div className={`${PRODUCTION_COLS} border-b border-ink-700 px-3 py-1.5 ${HEAD}`}>
        <span />
        <span>Your policy</span>
        <span className="text-right">Settings</span>
        <span />
      </div>
      {byPolicy.map(([name, rows]) => (
        <NotInOibGroup key={name} name={name} rows={rows} />
      ))}
    </div>
  );
}

function ProductionPolicies({ cmp }: { cmp: OibComparison }) {
  return (
    <div className={`${TABLE_BOX} text-xs`}>
      <div className={`${PRODUCTION_COLS} border-b border-ink-700 px-3 py-1.5 ${HEAD}`}>
        <span />
        <span>Your policy</span>
        <span className="text-right">In OIB</span>
        <span>Suggestion</span>
      </div>
      <ul className="divide-y divide-ink-800">
        {cmp.tenantPolicies.map((p) => (
          <li key={p.id} className={`${PRODUCTION_COLS} px-3 py-2`}>
            <span />
            <span className="min-w-0 break-words text-slate-200">
              {p.portalUrl ? (
                <a href={p.portalUrl} target="_blank" rel="noreferrer" className="hover:underline">
                  {p.displayName}
                </a>
              ) : (
                p.displayName
              )}
              {p.isOibImport && (
                <span className="ml-2 rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] text-sky-300">OIB import</span>
              )}
            </span>
            <span className="text-right tabular-nums text-slate-400">
              {p.inOibCount}/{p.settingCount}
            </span>
            <span className="text-[11px] text-slate-500">{oibPolicyAdvice(p)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const FILTERS: { value: CoverageStatus | "all"; audit: string; migrate: string }[] = [
  { value: "all", audit: "All", migrate: "All" },
  ...OIB_STATUS_ORDER.map((value) => ({ value, audit: OIB_STATUS_LABEL[value], migrate: MIGRATE_LABEL[value] })),
];

export function OibCompare({
  reloadToken = 0,
  cockpit = null,
  cockpitDescription = "",
  onClose,
}: {
  reloadToken?: number;
  /** The policy set loaded in the cockpit, for the "Loaded in the cockpit" scope. */
  cockpit?: CockpitSet | null;
  /** The cockpit's endpoint in words, for the scope note and the export. */
  cockpitDescription?: string;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<Mode | null>(null);
  // Kevin: every compare can look at the cockpit's policy set or the whole
  // tenant. OIB starts on the whole tenant, as it always has.
  const [chosenScope, setScope] = useState<CompareScope>("tenant");
  const scope: CompareScope = cockpit ? chosenScope : "tenant";
  const [policies, setPolicies] = useState<IntunePolicy[] | null>(null);
  const [tenantError, setTenantError] = useState<string | null>(null);
  const [release, setRelease] = useState<OibRelease | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Older releases, listed only when asked; the picked tag, or "" for the newest.
  const [versions, setVersions] = useState<OibReleaseChoice[] | null>(null);
  const [listing, setListing] = useState(false);
  const [pickedTag, setPickedTag] = useState("");
  const [filter, setFilter] = useState<CoverageStatus | "all">("all");
  const [search, setSearch] = useState("");
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    let live = true;
    api
      .policies()
      .then((p) => live && (setPolicies(p), setTenantError(null)))
      .catch((e) => live && setTenantError(e.message));
    return () => {
      live = false;
    };
  }, [reloadToken]);

  useEffect(() => () => abort.current?.abort(), []);

  const applied = cockpit?.simulation.policies.length ?? 0;
  const scopeText =
    scope === "loaded" && cockpit
      ? cockpit.endpoint.platform === "windows"
        ? `the ${applied} ${applied === 1 ? "policy" : "policies"} the cockpit applies to its endpoint (${cockpitDescription}), each counted as assigned`
        : `the cockpit is set up for ${cockpitDescription}, and OIB is for Windows, so none of its policies are in scope`
      : "every Windows policy in the tenant, assigned or not; settings set only in unassigned policies are shown apart and don't count";
  const comparison = useMemo(
    () => {
      if (!policies || !release) return null;
      if (scope === "tenant") return compareWithOib({ policies }, release, { scopeDescription: scopeText });
      return compareWithOib({ policies }, release, {
        appliedPolicyIds: cockpit!.simulation.policies.map((p) => p.id),
        scopeDescription: scopeText,
      });
    },
    // scopeText follows scope and the cockpit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [policies, release, scope, cockpit]
  );

  const loadOib = async () => {
    abort.current?.abort();
    const ctrl = new AbortController();
    abort.current = ctrl;
    setLoadError(null);
    setProgress({ done: 0, total: 0 });
    try {
      const picked = versions?.find((v) => v.tag === pickedTag);
      const choice = picked ?? (await findLatestOibRelease("windows", ctrl.signal));
      const r = await fetchOibRelease(choice, (done, total) => setProgress({ done, total }), ctrl.signal);
      setRelease(r);
    } catch (e) {
      if ((e as Error).name !== "AbortError") setLoadError((e as Error).message);
    } finally {
      if (abort.current === ctrl) setProgress(null);
    }
  };

  const listVersions = async () => {
    setListing(true);
    setLoadError(null);
    try {
      setVersions(await listOibReleases("windows"));
    } catch (e) {
      setLoadError((e as Error).message);
    } finally {
      setListing(false);
    }
  };
  const picked = versions?.find((v) => v.tag === pickedTag);

  // Built inside the click, nothing awaited first -- see download.ts.
  const exportXlsx = () => {
    if (!comparison || !mode) return;
    const bytes = mode === "migrate" ? oibMigrationToXlsx(comparison) : oibAuditToXlsx(comparison);
    saveDownload({ kind: "bytes", bytes, mime: XLSX_MIME }, `oib-${mode}-${comparison.release.tag}.xlsx`);
  };

  if (mode === null) {
    return (
      <div className="h-full overflow-auto">
        <div className="mx-auto max-w-3xl space-y-5 px-4 py-8">
          <div>
            <div className="flex items-start gap-3">
              <h2 className="mr-auto text-base font-semibold text-slate-100">Compare with the Open Intune Baseline</h2>
              <CloseButton onClose={onClose} />
            </div>
            <p className="mt-1 text-xs leading-relaxed text-slate-400">
              Line your production Windows policies up against the latest stable OIB release, setting by setting. How
              you've split your policies doesn't matter: a setting counts wherever it's configured. First, what are you
              deciding?
            </p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {MODES.map((m) => (
              <button
                key={m.value}
                onClick={() => setMode(m.value)}
                className="rounded-lg border border-ink-700 bg-ink-900 p-4 text-left transition-colors hover:border-sky-500/60 hover:bg-ink-800"
              >
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                  <span aria-hidden>{m.icon}</span>
                  {m.label}
                </div>
                <p className="mt-2 text-xs leading-relaxed text-slate-400">{m.blurb}</p>
              </button>
            ))}
          </div>
          <Credit />
        </div>
      </div>
    );
  }

  const query = search.trim().toLowerCase();

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-3 border-b border-ink-700 bg-ink-900 px-4 py-3">
        <ScopeSwitch
          value={scope}
          onChange={setScope}
          {...(cockpit ? {} : { loadedUnavailable: "The cockpit hasn't simulated an endpoint yet" })}
        />
        <div className="flex items-center rounded-md border border-ink-700 bg-ink-800 p-0.5" role="group">
          {MODES.map((m) => (
            <button
              key={m.value}
              onClick={() => setMode(m.value)}
              aria-pressed={mode === m.value}
              className={`rounded px-2.5 py-1 text-xs font-medium ${
                mode === m.value ? "bg-sky-500/15 text-sky-300" : "text-slate-400 hover:text-slate-200"
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>
        <span className="rounded bg-ink-800 px-2 py-1 text-[11px] text-slate-400">Windows</span>
        {release && (
          <a
            href={oibReleaseUrl(release.tag)}
            target="_blank"
            rel="noreferrer"
            className="text-[11px] text-sky-400 hover:underline"
          >
            OIB {release.tag}
          </a>
        )}
        {release && progress === null && (
          <button
            onClick={() => setRelease(null)}
            title="Compare with another OIB release"
            className="text-[11px] text-slate-500 hover:text-slate-300"
          >
            Change version
          </button>
        )}
        <div className="ml-auto flex items-center gap-2">
          {comparison && (
            <button
              onClick={exportXlsx}
              className="rounded-md border border-ink-700 bg-ink-800 px-2.5 py-1 text-xs text-slate-200 hover:bg-ink-700"
            >
              Export to Excel
            </button>
          )}
          <CloseButton onClose={onClose} />
        </div>
      </div>

      <div className="flex-1 overflow-auto">
        <div className="mx-auto max-w-6xl space-y-3 px-6 py-5">
          {tenantError && <p className="text-sm text-red-400">{tenantError}</p>}

          {!release && (
            <div className="rounded-lg border border-ink-700 bg-ink-900 p-4">
              <div className="flex flex-wrap items-center gap-3">
                <button
                  onClick={loadOib}
                  disabled={progress !== null}
                  className="rounded-md bg-sky-500/20 px-3 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-500/30 disabled:opacity-60"
                >
                  {progress
                    ? progress.total
                      ? `Downloading OIB… ${progress.done}/${progress.total}`
                      : "Finding the latest release…"
                    : picked
                      ? `Load OIB ${picked.version} for Windows`
                      : "Load the latest OIB release for Windows"}
                </button>
                {versions ? (
                  <label className="flex items-center gap-1.5 text-[11px] text-slate-400">
                    Version
                    <select
                      value={pickedTag}
                      onChange={(e) => setPickedTag(e.target.value)}
                      disabled={progress !== null}
                      className="rounded-md border border-ink-700 bg-ink-800 px-2 py-1 text-xs text-slate-200"
                    >
                      {versions.map((v, i) => (
                        <option key={v.tag} value={i === 0 ? "" : v.tag}>
                          {v.version}
                          {i === 0 ? " (latest)" : ""}
                          {v.name ? ` · ${v.name}` : ""}
                          {v.releaseDate ? ` · ${v.releaseDate}` : ""}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <button
                    onClick={listVersions}
                    disabled={listing || progress !== null}
                    className="text-[11px] text-slate-400 hover:text-slate-200 disabled:opacity-60"
                  >
                    {listing ? "Listing releases…" : "Older versions…"}
                  </button>
                )}
              </div>
              <p className="mt-2 text-[11px] leading-snug text-slate-400">
                Loading downloads OIB's policy files from github.com (about 2 MB). Nothing from your tenant is sent: the
                comparison runs here, in the browser. Older versions lists OIB's Windows releases from v3.3 on, from
                GitHub, so you can compare with the release you deployed.
              </p>
              {loadError && <p className="mt-2 text-xs text-red-400">{loadError}</p>}
            </div>
          )}

          {release && !policies && !tenantError && <p className="text-xs text-slate-400">Reading your policies…</p>}

          {comparison && (
            <>
              <Summary cmp={comparison} mode={mode} />
              <ScopeNote scope={scope}>{scopeText}.</ScopeNote>

              <SectionHeading
                title={
                  mode === "migrate" ? "OIB's policies, and where your settings for them are today" : "OIB's policies"
                }
                note={
                  mode === "audit"
                    ? "Open a policy to see each setting. Only assigned policies count toward coverage."
                    : "Open a policy to see each setting and what to do with it."
                }
              >
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search settings"
                  className="w-56 rounded-md border border-ink-700 bg-ink-800 px-2 py-1 text-xs text-slate-200 placeholder:text-slate-500"
                />
              </SectionHeading>
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex flex-wrap gap-1">
                  {FILTERS.map((f) => (
                    <button
                      key={f.value}
                      onClick={() => setFilter(f.value)}
                      aria-pressed={filter === f.value}
                      className={`rounded px-2 py-1 text-[11px] ${
                        filter === f.value
                          ? "bg-sky-500/15 text-sky-300"
                          : "bg-ink-800 text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      {mode === "migrate" ? f.migrate : f.audit}
                    </button>
                  ))}
                </div>
              </div>
              <div className={TABLE_BOX}>
                <PolicyListHeader mode={mode} />
                {comparison.policies.map((p) => (
                  <PolicyBlock key={p.name} p={p} mode={mode} filter={filter} query={query} />
                ))}
              </div>

              {mode === "migrate" && (
                <>
                  <SectionHeading
                    title="Your settings OIB doesn't cover"
                    note="Keep them in a policy of your own, or move them somewhere."
                  />
                  <NotInOib cmp={comparison} />
                  <SectionHeading title="Your production policies" note="How much of each one OIB would replace." />
                  <ProductionPolicies cmp={comparison} />
                </>
              )}
            </>
          )}

          <div className="flex flex-wrap items-center gap-3 border-t border-ink-800 pt-4">
            <button onClick={() => setMode(null)} className="text-[11px] text-slate-500 hover:text-slate-300">
              ← Back to the choice
            </button>
          </div>
          <Credit />
        </div>
      </div>
    </div>
  );
}
