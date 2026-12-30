import { Fragment, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type {
  AssignmentReport as Report,
  AssignmentReportRow,
  GroupEndpointCounts,
  LandingReport,
  Platform,
} from "@intune-preflight/shared";
import { api, type ManifestExportFormat } from "./api.ts";
import { saveDownload } from "./download.ts";
import { ExportMenu } from "./ExportMenu.tsx";
import { GroupHeatCluster } from "./GroupHeatCluster.tsx";
import { ManifestGroupCards, PolicyDetailRow } from "./ManifestGroupCards.tsx";
import { GROUP_KIND_STYLE } from "./manifestRow.ts";
import { isCompact, subscribeLayout } from "./viewport.ts";
import type { ClusterPolicy } from "./policyHeat.ts";
import { GroupPolicyList } from "./GroupPolicyList.tsx";
import { toggled } from "./collections.ts";
import { TenantLoading } from "./ServerLoad.tsx";
import { LandingView } from "./LandingView.tsx";
import { GroupLandingDot, SeverityDot } from "./LandingBadges.tsx";
import { filterFindings, landingByGroup, landingByPolicy, NO_LANDING_FILTER, severityCounts } from "./landingView.ts";
import {
  endpointCell,
  endpointSortValue,
  managedShareLabel,
  managedTitle,
  staleTitle,
  tenantManaged,
  usersTitle,
} from "./managedView.ts";
import { DeviceFilterMenu } from "./DeviceFilterMenu.tsx";
import { GhostReferencesView } from "./GhostReferencesView.tsx";
import { ManifestPoliciesView } from "./ManifestPoliciesView.tsx";

// An endpoint is defined by its OS, so the manifest is always scoped to one --
// a mixed-OS view mixes assignments no single device would ever see.
const OS_FILTERS: { value: Platform; label: string }[] = [
  { value: "windows", label: "Windows" },
  { value: "macos", label: "macOS" },
  { value: "ios", label: "iOS" },
  { value: "android", label: "Android" },
];

type SortKey = "group" | "direct" | "inherited" | "excl" | "managed" | "users" | "stale";

/** The sort options, for the compact layout's select — the table sorts by header click. */
const SORT_OPTIONS: { key: SortKey; dir: "asc" | "desc"; label: string }[] = [
  { key: "direct", dir: "desc", label: "Most direct" },
  { key: "inherited", dir: "desc", label: "Most inherited" },
  { key: "excl", dir: "desc", label: "Most excluded" },
  { key: "group", dir: "asc", label: "Group A→Z" },
];

/** A clickable column header that shows the active sort direction. */
function SortTh({
  label,
  col,
  sort,
  onSort,
  align = "left",
  title,
}: {
  label: string;
  col: SortKey;
  sort: { key: SortKey; dir: "asc" | "desc" };
  onSort: (key: SortKey) => void;
  align?: "left" | "right";
  title?: string;
}) {
  const active = sort.key === col;
  return (
    <th className={`px-3 py-2 font-medium ${align === "right" ? "text-right" : ""}`} title={title}>
      <button
        onClick={() => onSort(col)}
        className={`inline-flex items-center gap-1 uppercase tracking-wide hover:text-slate-300 ${
          active ? "text-slate-200" : ""
        }`}
      >
        {label}
        <span className={active ? "text-sky-400" : "text-slate-700"}>
          {active ? (sort.dir === "asc" ? "▲" : "▼") : "▾"}
        </span>
      </button>
    </th>
  );
}

/** A group's Managed devices, Managed users and Stale cells. Placeholders while the counts load. */
function EndpointCells({
  cell,
  counts,
  pending,
}: {
  cell: ReturnType<typeof endpointCell> | undefined;
  counts: GroupEndpointCounts | null;
  pending: boolean;
}) {
  if (!counts || !cell) {
    const mark = pending ? "…" : "";
    const title = pending ? "Counting managed endpoints" : undefined;
    return (
      <>
        {[0, 1, 2].map((i) => (
          <td key={i} className="px-3 py-2 text-right text-slate-600" title={title}>
            {mark}
          </td>
        ))}
      </>
    );
  }
  const c = cell;
  const share = managedShareLabel(c);
  const dash = <span className="text-slate-600">—</span>;
  const fallback =
    c.kind === "empty" ? (
      <span className="text-slate-600">0</span>
    ) : c.kind === "unknown" || c.kind === "tenantUnavailable" ? (
      <span className="text-slate-600">?</span>
    ) : (
      dash
    );
  return (
    <>
      <td className="px-3 py-2 text-right tabular-nums" title={managedTitle(c, counts)}>
        {c.kind === "counted" && c.hasDevices ? (
          <div className="ml-auto flex w-28 flex-col items-end gap-1">
            <span className="whitespace-nowrap">
              <span className={c.managed > 0 ? "font-medium text-slate-100" : "text-slate-600"}>
                {c.managed.toLocaleString()}
              </span>
              {share && <span className="text-slate-500"> · {share}</span>}
            </span>
            {c.share !== undefined && (
              <span className="h-1 w-full overflow-hidden rounded-full bg-ink-800" aria-hidden>
                <span
                  className="block h-full rounded-full bg-slate-400"
                  style={{ width: `${Math.min(100, c.share * 100)}%` }}
                />
              </span>
            )}
          </div>
        ) : (
          fallback
        )}
      </td>
      <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums" title={usersTitle(c)}>
        {c.kind === "counted" && c.hasUsers ? (
          <span className={c.users > 0 ? "text-slate-200" : "text-slate-600"}>
            {c.users.toLocaleString()}
            {!c.licensed && <span className="text-slate-500">*</span>}
          </span>
        ) : c.kind === "allUsers" ? (
          <span className="text-slate-400">All</span>
        ) : (
          fallback
        )}
      </td>
      <td className="px-3 py-2 text-right tabular-nums" title={staleTitle(counts)}>
        {c.kind === "counted" && c.hasDevices ? (
          <span className={c.stale > 0 ? "text-amber-300/80" : "text-slate-600"}>{c.stale.toLocaleString()}</span>
        ) : (
          dash
        )}
      </td>
    </>
  );
}

export function AssignmentReport({
  onSimulateGroups,
  reloadToken = 0,
}: {
  /** Bumped by "Refresh, keep my setup": refetch, keeping the selection. */
  reloadToken?: number;
  /** Send the checked groups (and any simulated device filters) to the Simulator
   *  as a fresh device. When omitted, the checkbox column and selection bar are
   *  hidden (the Manifest is read-only). */
  onSimulateGroups?: (groupIds: string[], platform: Platform, filterIds: string[]) => void;
} = {}) {
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [os, setOs] = useState<Platform>("windows");
  // Real Entra groups checked to send to the Simulator (never the virtual
  // All Devices / All Users — those always apply). Cleared when the OS changes,
  // since each OS tab shows a different set of groups.
  const [checked, setChecked] = useState<Set<string>>(new Set());
  // The group whose seating chart is expanded into the full chip list, if any.
  const [openCluster, setOpenCluster] = useState<{ id: string; name: string } | null>(null);
  const canSimulate = !!onSimulateGroups;
  // Live, not read-once: resizing has to swap table <-> cards, since the two
  // are different DOM over the same rows rather than a different state.
  const compact = useSyncExternalStore(subscribeLayout, isCompact, () => false);
  const [showInherited, setShowInherited] = useState(true);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  // Default to Direct, descending: the most directly-assigned groups (the real
  // per-group differentiator) rise to the top -- the "assignment hotspot" view.
  const [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc" }>({ key: "direct", dir: "desc" });
  // Assignment filters the simulated device is treated as matching. Empty (the
  // default) = the broadest view, matching no filter -- exactly as before.
  const [matched, setMatched] = useState<Set<string>>(new Set());
  const [showExportMenu, setShowExportMenu] = useState(false);
  // Groups (the assignment table) or Landing (what Intune reports actually
  // landed). Landing shares this view's platform selector.
  const [view, setView] = useState<"groups" | "policies" | "landing" | "ghosts">("groups");
  const [landing, setLanding] = useState<LandingReport | null>(null);
  const [landingError, setLandingError] = useState<string | null>(null);
  // A policy picked from a badge in a group's expanded list: Landing opens
  // filtered to it.
  const [landingFocus, setLandingFocus] = useState<{ id: string; name: string } | null>(null);
  // Managed endpoints per group: counts only, read in the background once the
  // table has rendered, and never in its way. They cover every assigned group,
  // so a platform switch needs no second read; a refresh recounts.
  const [endpoints, setEndpoints] = useState<GroupEndpointCounts | null>(null);
  const [counting, setCounting] = useState(false);
  const [endpointsNote, setEndpointsNote] = useState<string | null>(null);

  // Built inside the click with nothing awaited first, as the API's synchronous
  // export helpers require -- see download.ts.
  const exportManifest = (format: ManifestExportFormat) =>
    saveDownload(api.assignmentReportExport(os, format), `policy-group-assignments.${format}`);

  // Refetch when the OS filter changes -- the server recomputes rows, the group
  // rollup, AND the totals (incl. the per-OS unassigned count, which can't be
  // derived client-side since unassigned policies produce no assignment rows).
  //
  // Also refetched on a kept-setup refresh, which leaves the selection alone
  // except for groups that are no longer in the report (deleted, or no longer
  // carrying a policy for this OS).
  const loadedOs = useRef<Platform | null>(null);
  useEffect(() => {
    let live = true;
    const osChanged = loadedOs.current !== os;
    loadedOs.current = os;
    if (osChanged) setChecked(new Set()); // the group set differs per OS; don't carry a stale selection across tabs
    api
      .assignmentReport(os)
      .then((r) => {
        if (!live) return;
        setReport(r);
        setError(null);
        if (!osChanged) {
          const present = new Set(r.rows.map((row) => row.groupId));
          setChecked((prev) => new Set([...prev].filter((id) => present.has(id))));
        }
      })
      .catch((e) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [os, reloadToken]);

  // Intune's status reports, read once per load and kept across platform
  // switches: they cover the whole tenant, and the platform is a filter. Read
  // in the background, so the group table never waits for them.
  //
  // Desktop only (Kevin: v4 features are "built for the big screen"): in the
  // compact layout the Landing check is not shown and its reports are not read.
  // The desktop-layout override counts as desktop, through isCompact().
  const landingOn = !compact;
  useEffect(() => {
    if (!landingOn) return;
    let live = true;
    setLandingError(null);
    api
      .landing()
      .then((r) => live && setLanding(r))
      .catch((e: Error) => live && setLandingError(e.message));
    return () => {
      live = false;
    };
  }, [reloadToken, landingOn]);
  // Back to Groups if the window narrows while Landing is open.
  useEffect(() => {
    if (!landingOn) setView("groups");
  }, [landingOn]);

  // Desktop only, like the Landing check.
  const endpointsOn = !compact;
  const reportReady = report !== null;
  useEffect(() => {
    if (!endpointsOn || !reportReady) return;
    let live = true;
    setCounting(true);
    setEndpointsNote(null);
    api
      .groupEndpoints()
      .then((r) => {
        if (!live) return;
        if ("counts" in r) setEndpoints(r.counts);
        else {
          setEndpoints(null);
          setEndpointsNote(r.unavailable.detail);
        }
      })
      .catch((e: Error) => live && setEndpointsNote(e.message))
      .finally(() => live && setCounting(false));
    return () => {
      live = false;
    };
  }, [endpointsOn, reportReady, reloadToken]);
  const colCount = (canSimulate ? 7 : 6) + (endpointsOn ? 3 : 0);
  const cells = useMemo(() => {
    const m = new Map<string, ReturnType<typeof endpointCell>>();
    if (!endpoints) return m;
    for (const o of report?.groupOverlaps ?? []) m.set(o.groupId, endpointCell(o.groupId, endpoints));
    return m;
  }, [endpoints, report]);

  const policyLanding = useMemo(() => landingByPolicy(landing?.findings ?? []), [landing]);
  const groupLanding = useMemo(() => landingByGroup(report?.rows ?? [], policyLanding), [report, policyLanding]);
  const landingCounts = useMemo(
    () => severityCounts(filterFindings(landing?.findings ?? [], { ...NO_LANDING_FILTER, platform: os })),
    [landing, os]
  );
  const openLanding = (policyId: string, policyName: string) => {
    setLandingFocus({ id: policyId, name: policyName });
    setView("landing");
  };

  const toggleChecked = (id: string) => setChecked(toggled(id));

  // Policies targeting each group, for the expandable detail rows.
  const rowsByGroup = useMemo(() => {
    const m = new Map<string, AssignmentReportRow[]>();
    for (const r of report?.rows ?? []) {
      const list = m.get(r.groupId) ?? [];
      list.push(r);
      m.set(r.groupId, list);
    }
    return m;
  }, [report]);

  // Every member of any group also inherits the All Devices / All Users
  // assignments (the two "virtual" groups), so those get listed under each real
  // group too. Deduped so a policy on both All Devices and All Users shows once.
  const inheritedRows = useMemo(() => {
    const seen = new Set<string>();
    const out: AssignmentReportRow[] = [];
    for (const r of report?.rows ?? []) {
      if (r.groupKind !== "virtual") continue;
      const key = `${r.policyId}:${r.assignment}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(r);
    }
    return out;
  }, [report]);

  // Merged detail for a group: what a member effectively receives. Directly-
  // assigned policies + policies inherited from All Devices / All Users, but
  // applying Intune's rule that EXCLUDE WINS -- an inherited All Devices policy
  // is dropped if this group is explicitly excluded from it (otherwise a Kiosk
  // group excluded from an All Devices profile would wrongly show it as applied
  // and then again as an exclude). The exclude rows are kept at the end so it's
  // clear why those policies don't apply. Virtual groups don't self-inherit.
  const detailFor = (
    groupId: string,
    groupKind: string,
    impliedGroupIds: string[],
    withInherited: boolean,
    matched: Set<string>
  ) => {
    const direct = rowsByGroup.get(groupId) ?? [];
    const directIncludes = direct.filter((r) => r.assignment === "Include");
    const directExcludes = direct.filter((r) => r.assignment === "Exclude");

    // Implied (superset) groups this group's members also belong to. Skipped
    // entirely when inheritance is toggled off (then only direct rows show).
    const inheritApplies = groupKind !== "virtual" && withInherited;
    const impliedRows = inheritApplies ? impliedGroupIds.flatMap((hid) => rowsByGroup.get(hid) ?? []) : [];
    const impliedIncludes = impliedRows.filter((r) => r.assignment === "Include");
    const impliedExcludes = impliedRows.filter((r) => r.assignment === "Exclude");

    // Exclude wins: a policy is excluded for this group if the group -- directly
    // OR via an implied (superset) group it belongs to -- is excluded from it.
    const excludedPolicyIds = new Set([...directExcludes, ...impliedExcludes].map((r) => r.policyId));

    type Source = "direct" | "inherited" | "implied";
    type Entry = {
      row: AssignmentReportRow;
      inheritedFrom: string | null;
      implied: boolean;
      filteredOut?: boolean;
    };
    const entry = (row: AssignmentReportRow, source: Source): Entry => ({
      row,
      inheritedFrom: source === "direct" ? null : row.groupName,
      implied: source === "implied",
    });

    // Whether an assignment's filter lets it apply, given which filters the
    // simulated device matches. Mirrors the simulator's passesAssignmentFilter:
    // an exclude filter suppresses the assignment when matched; an include filter
    // requires a match. No filter = always applies.
    const passesFilter = (row: AssignmentReportRow) => {
      if (!row.filterId || !row.filterType) return true;
      return row.filterType === "exclude" ? !matched.has(row.filterId) : matched.has(row.filterId);
    };

    // Evaluate include assignments across every source in priority order. A
    // policy applies if ANY of its includes passes its filter and isn't
    // group-excluded (the best passing source is shown). A policy whose every
    // include is suppressed by a matched filter is surfaced separately as
    // "filtered out" so the toggle's effect is visible, not just a silent drop.
    const candidates: { row: AssignmentReportRow; source: Source }[] = [
      ...directIncludes.map((row) => ({ row, source: "direct" as Source })),
      ...(inheritApplies ? inheritedRows.map((row) => ({ row, source: "inherited" as Source })) : []),
      ...(inheritApplies ? impliedIncludes.map((row) => ({ row, source: "implied" as Source })) : []),
    ];
    const includeEntries: Entry[] = [];
    const applied = new Set<string>();
    const suppressed = new Map<string, { row: AssignmentReportRow; source: Source }>();
    for (const c of candidates) {
      if (excludedPolicyIds.has(c.row.policyId) || applied.has(c.row.policyId)) continue;
      if (passesFilter(c.row)) {
        applied.add(c.row.policyId);
        includeEntries.push(entry(c.row, c.source));
      } else if (!suppressed.has(c.row.policyId)) {
        suppressed.set(c.row.policyId, c);
      }
    }
    const filteredEntries: Entry[] = [];
    for (const [pid, c] of suppressed) {
      if (applied.has(pid)) continue; // still applies via another (unfiltered) source
      filteredEntries.push({ ...entry(c.row, c.source), filteredOut: true });
    }

    // Group excludes to show (why those policies don't apply): direct + implied,
    // de-duped by policy, direct preferred.
    const excludeEntries: Entry[] = [];
    const takenExc = new Set<string>();
    const addExcludes = (rows: AssignmentReportRow[], source: Source) => {
      for (const r of rows) {
        if (r.assignment !== "Exclude" || takenExc.has(r.policyId)) continue;
        takenExc.add(r.policyId);
        excludeEntries.push(entry(r, source));
      }
    };
    addExcludes(directExcludes, "direct");
    if (inheritApplies) addExcludes(impliedExcludes, "implied");

    // Applied first, then filter-suppressed, then group-excludes; A→Z within each.
    const rank = (e: Entry) => (e.filteredOut ? 1 : e.row.assignment === "Exclude" ? 2 : 0);
    const merged = [...includeEntries, ...filteredEntries, ...excludeEntries];
    merged.sort(
      (a, b) =>
        rank(a) - rank(b) || a.row.policyName.localeCompare(b.row.policyName, undefined, { sensitivity: "base" })
    );
    return merged;
  };

  // Compute each group's effective detail ONCE (it was also being recomputed
  // per row on every render -- expensive at 150+ policies). Yields the per-group
  // applied-policy counts the table's columns are built from.
  const details = useMemo(() => {
    const m = new Map<string, ReturnType<typeof detailFor>>();
    for (const o of report?.groupOverlaps ?? []) {
      m.set(o.groupId, detailFor(o.groupId, o.groupKind, o.impliedGroupIds, showInherited, matched));
    }
    return m;
    // detailFor closes over report-derived memos, so report is the only real dep.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [report, showInherited, matched]);

  // The assignment filters that appear anywhere in this platform's assignments,
  // for the "Simulate device filters" toggles. Empty on platforms with none.
  const filtersInPlay = useMemo(() => {
    const m = new Map<string, { id: string; name: string; type: "include" | "exclude" }>();
    for (const r of report?.rows ?? []) {
      if (r.filterId && !m.has(r.filterId)) {
        m.set(r.filterId, { id: r.filterId, name: r.filterName ?? r.filterId, type: r.filterType ?? "exclude" });
      }
    }
    return [...m.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  }, [report]);

  const toggleFilter = (id: string) => setMatched(toggled(id));

  // Per-group counts of APPLIED includes, split into directly-assigned vs
  // inherited (All Devices / All Users + implied) -- distinct from the raw
  // include/exclude assignment EDGE counts (o.includeCount / o.excludeCount),
  // which count what's configured before Intune's exclude-wins is applied.
  const meta = useMemo(() => {
    const byGroup = new Map<string, { direct: number; inherited: number }>();
    for (const [gid, detail] of details) {
      const applied = detail.filter((d) => !d.filteredOut && d.row.assignment === "Include");
      const direct = applied.filter((d) => !d.inheritedFrom).length;
      const inherited = applied.filter((d) => d.inheritedFrom).length;
      byGroup.set(gid, { direct, inherited });
    }
    return byGroup;
  }, [details]);

  // Filter by search, then sort by the chosen column. Numeric sorts tie-break
  // A→Z so the order is stable; the group column sorts alphabetically.
  const overlaps = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = (report?.groupOverlaps ?? []).filter((o) => !q || o.groupName.toLowerCase().includes(q));
    const dir = sort.dir === "asc" ? 1 : -1;
    const valueOf = (groupId: string, includeCount: number, excludeCount: number) => {
      const m = meta.get(groupId) ?? { direct: 0, inherited: 0 };
      switch (sort.key) {
        case "direct":
          return m.direct;
        case "inherited":
          return m.inherited;
        case "excl":
          return excludeCount;
        case "managed":
        case "users":
        case "stale": {
          const cell = cells.get(groupId);
          return cell ? endpointSortValue(cell, sort.key) : -3;
        }
        default:
          return 0;
      }
    };
    return [...list].sort((a, b) => {
      if (sort.key === "group") return dir * a.groupName.localeCompare(b.groupName, undefined, { sensitivity: "base" });
      const diff =
        valueOf(a.groupId, a.includeCount, a.excludeCount) - valueOf(b.groupId, b.includeCount, b.excludeCount);
      if (diff !== 0) return dir * diff;
      return a.groupName.localeCompare(b.groupName, undefined, { sensitivity: "base" });
    });
  }, [report, search, sort, meta, cells]);

  // Toggle direction on the active column; a new column starts descending for
  // the numeric hotspot columns and ascending (A→Z) for the group name.
  const sortBy = (key: SortKey) =>
    setSort((s) =>
      s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: key === "group" ? "asc" : "desc" }
    );

  const toggle = (id: string) => setExpanded(toggled(id));

  // "Which groups carry each policy" -- powers the per-group seating charts.
  // Real (non-virtual) Include edges only: the All Devices / All Users baseline
  // is shared by everyone by definition, so counting it would wash every group
  // hot and hide the real containment-vs-bleed signal.
  const sharedWithByPolicy = useMemo(() => {
    const m = new Map<string, Set<string>>();
    for (const r of report?.rows ?? []) {
      if (r.assignment !== "Include" || r.groupKind === "virtual") continue;
      const s = m.get(r.policyId) ?? new Set<string>();
      s.add(r.groupName);
      m.set(r.policyId, s);
    }
    return m;
  }, [report]);

  // Policies scoped to the virtual All Devices / All Users targets. Intune's UI
  // disables adding groups once you pick All Devices/Users (it's either/or), so a
  // policy that is on one of these AND also directly on a group is an ANOMALY --
  // it can only be created outside the portal. Flag it where it appears in a
  // group's own list rather than mistaking it for the group's own policy.
  const universalByPolicy = useMemo(() => {
    const m = new Map<string, Set<string>>();
    for (const r of report?.rows ?? []) {
      if (r.assignment !== "Include" || r.groupKind !== "virtual") continue;
      const s = m.get(r.policyId) ?? new Set<string>();
      s.add(r.groupName);
      m.set(r.policyId, s);
    }
    return m;
  }, [report]);

  // Seating charts are rebuilt on every render of this view -- including every
  // keystroke in the search box -- and the rest of this component was already
  // memoized for exactly that reason. Index the include rows by group ONCE so a
  // cluster is a lookup rather than a full scan of report.rows per checked
  // group (a large tenant has thousands of rows and you can check many groups).
  // Group display names, from the UNFILTERED list. The seating charts used to
  // read these out of `overlaps`, which is narrowed by the search box -- so
  // checking a group and then typing a search that excluded it relabelled its
  // chart (and the drill-down it opens) with the raw group GUID.
  const groupNameById = useMemo(() => {
    const m = new Map<string, string>();
    for (const o of report?.groupOverlaps ?? []) m.set(o.groupId, o.groupName);
    return m;
  }, [report]);

  const includeRowsByGroup = useMemo(() => {
    const m = new Map<string, AssignmentReportRow[]>();
    for (const r of report?.rows ?? []) {
      if (r.assignment !== "Include") continue;
      const list = m.get(r.groupId);
      if (list) list.push(r);
      else m.set(r.groupId, [r]);
    }
    return m;
  }, [report]);

  const clusterFor = useCallback(
    (groupId: string, groupName: string): ClusterPolicy[] => {
      const seen = new Set<string>();
      const out: ClusterPolicy[] = [];
      for (const r of includeRowsByGroup.get(groupId) ?? []) {
        if (seen.has(r.policyId)) continue;
        seen.add(r.policyId);
        const names = [...(sharedWithByPolicy.get(r.policyId) ?? new Set<string>())];
        out.push({
          id: r.policyId,
          name: r.policyName,
          shared: names.length || 1,
          sharedWith: names.filter((n) => n !== groupName),
          universal: [...(universalByPolicy.get(r.policyId) ?? new Set<string>())],
        });
      }
      return out;
    },
    [includeRowsByGroup, sharedWithByPolicy, universalByPolicy]
  );

  if (error) {
    return <div className="flex h-full items-center justify-center p-8 text-center text-sm text-red-400">{error}</div>;
  }
  if (!report) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
        <TenantLoading label="Building assignment report…" />
      </div>
    );
  }

  const { totals } = report;
  const osLabel = OS_FILTERS.find((f) => f.value === os)?.label ?? os;

  return (
    <div className="relative flex h-full flex-col">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-3 border-b border-ink-700 bg-ink-900 px-4 py-3">
        <div className="mr-auto flex max-w-xl items-start gap-2">
          <span className="mt-0.5 text-sm" aria-hidden>
            📋
          </span>
          <div>
            <div className="text-xs font-semibold text-slate-200">Assignment Manifest</div>
            <div className="text-[11px] leading-snug text-slate-400">
              Which groups carry which policies across your tenant — find your assignment hotspots, and see what a
              device in any group effectively receives.
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
          <span className="rounded bg-ink-800 px-2 py-1">
            <span className="font-medium text-slate-200">{totals.policies}</span> {osLabel} policies
          </span>
          <span className="rounded bg-ink-800 px-2 py-1">{totals.assigned} assigned</span>
          <span className="rounded bg-orange-500/15 px-2 py-1 text-orange-300">{totals.unassigned} unassigned</span>
          <span className="rounded bg-ink-800 px-2 py-1">{totals.groupsTargeted} groups targeted</span>
        </div>
        {/* A menu, not a button per format -- and buttons rather than anchors
            inside it: in the browser-only builds the export is bytes rather
            than a URL, and it is built on click instead of on every render of
            this toolbar. */}
        <ExportMenu
          open={showExportMenu}
          onOpenChange={setShowExportMenu}
          onExport={exportManifest}
          className="rounded-md border border-emerald-400/50 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20"
          options={[
            { format: "xlsx", label: "Excel workbook (.xlsx)", hint: "Opens everywhere, including mobile Excel" },
            { format: "csv", label: "CSV (.csv)", hint: "For scripts and other spreadsheets" },
          ]}
        />
        {landingOn && (
          <div
            className="flex overflow-hidden rounded-md border border-ink-700 text-xs"
            role="group"
            aria-label="Manifest view"
          >
            <button
              aria-pressed={view === "groups"}
              onClick={() => setView("groups")}
              className={`px-2.5 py-1.5 ${view === "groups" ? "bg-sky-500/15 text-sky-300" : "text-slate-400 hover:bg-ink-800"}`}
            >
              Groups
            </button>
            <button
              aria-pressed={view === "policies"}
              onClick={() => setView("policies")}
              title="Each policy ranked by the managed endpoints it reaches"
              className={`border-l border-ink-700 px-2.5 py-1.5 ${view === "policies" ? "bg-sky-500/15 text-sky-300" : "text-slate-400 hover:bg-ink-800"}`}
            >
              Policies
            </button>
            <button
              aria-pressed={view === "landing"}
              onClick={() => {
                setLandingFocus(null);
                setView("landing");
              }}
              title={`What Intune reports actually landed on ${osLabel} devices: the policies, apps and scripts failing on the devices they target.`}
              className={`flex items-center gap-1.5 border-l border-ink-700 px-2.5 py-1.5 ${
                view === "landing" ? "bg-sky-500/15 text-sky-300" : "text-slate-400 hover:bg-ink-800"
              }`}
            >
              Landing
              {landing === null && !landingError ? (
                <span
                  className="h-3 w-3 animate-spin rounded-full border border-ink-700 border-t-sky-400"
                  aria-label="Reading Intune's status reports"
                />
              ) : (
                <>
                  {landingCounts.critical > 0 && (
                    <SeverityDot severity="critical" n={landingCounts.critical} title="Critical" />
                  )}
                  {landingCounts.high > 0 && <SeverityDot severity="high" n={landingCounts.high} title="High" />}
                </>
              )}
            </button>
            <button
              aria-pressed={view === "ghosts"}
              onClick={() => setView("ghosts")}
              title="Policies, apps and Autopilot profiles still pointing at a group that no longer exists, on every platform"
              className={`flex items-center gap-1.5 border-l border-ink-700 px-2.5 py-1.5 ${
                view === "ghosts" ? "bg-sky-500/15 text-sky-300" : "text-slate-400 hover:bg-ink-800"
              }`}
            >
              Ghost references
              {report.ghosts.groups.length > 0 && (
                <span className="rounded bg-amber-500/15 px-1.5 text-[10px] tabular-nums text-amber-300">
                  {report.ghosts.groups.length}
                </span>
              )}
            </button>
          </div>
        )}
      </div>

      {/* OS filter. Ghost references cover every platform at once. */}
      <div
        className={`${view === "ghosts" ? "hidden" : "flex"} flex-wrap items-center gap-x-1 gap-y-1.5 border-b border-ink-800 bg-ink-900/60 px-4 py-1.5`}
      >
        <span className="mr-1 text-[10px] font-medium uppercase tracking-wide text-slate-500">Platform</span>
        {OS_FILTERS.map((f) => (
          <button
            key={f.value}
            onClick={() => setOs(f.value)}
            className={`rounded px-2 py-0.5 text-xs font-medium transition-colors ${
              os === f.value ? "bg-sky-500/20 text-sky-300" : "text-slate-400 hover:text-slate-200"
            }`}
          >
            {f.label}
          </button>
        ))}
        {view === "groups" && filtersInPlay.length > 0 && (
          <div className="ml-auto">
            <DeviceFilterMenu
              filters={filtersInPlay}
              matched={matched}
              onToggle={toggleFilter}
              onClear={() => setMatched(new Set())}
            />
          </div>
        )}
        <label
          className={`flex cursor-pointer items-center gap-1.5 text-xs text-slate-400 ${filtersInPlay.length > 0 ? "ml-3" : "ml-auto"} ${view !== "groups" ? "hidden" : ""}`}
          title="Show policies each group inherits from All Devices / All Users and implied memberships. Off = directly-assigned policies only."
        >
          <input
            type="checkbox"
            checked={showInherited}
            onChange={(e) => setShowInherited(e.target.checked)}
            className="shrink-0 accent-sky-400"
          />
          Show inherited
        </label>
      </div>

      {landingOn && view === "policies" && (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <ManifestPoliciesView platform={os} reloadToken={reloadToken} />
        </div>
      )}

      {landingOn && view === "ghosts" && (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <GhostReferencesView report={report.ghosts} />
        </div>
      )}

      {landingOn && view === "landing" && (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <LandingView
            report={landing}
            error={landingError}
            platform={os}
            focus={landingFocus}
            onClearFocus={() => setLandingFocus(null)}
          />
        </div>
      )}

      {/* Body */}
      <div
        className={`min-h-0 flex-1 overflow-y-auto px-4 py-3 ${canSimulate && checked.size > 0 ? "pb-56" : ""} ${
          view !== "groups" ? "hidden" : ""
        }`}
      >
        <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1">
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search groups…"
            className="w-full max-w-xs rounded-md border border-ink-700 bg-ink-800 px-2.5 py-1.5 text-xs text-slate-200 placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
          />
          {compact ? (
            <select
              value={`${sort.key}:${sort.dir}`}
              onChange={(e) => {
                const [key, dir] = e.target.value.split(":");
                setSort({ key: key as SortKey, dir: dir as "asc" | "desc" });
              }}
              title="There are no column headers to click at this width, so sorting lives here."
              className="rounded-md border border-ink-700 bg-ink-800 px-2 py-1.5 text-xs text-slate-300 focus:border-sky-400 focus:outline-none"
            >
              {SORT_OPTIONS.map((o) => (
                <option key={`${o.key}:${o.dir}`} value={`${o.key}:${o.dir}`}>
                  Sort: {o.label}
                </option>
              ))}
            </select>
          ) : (
            <span className="text-[10px] text-slate-500">Click a column header to sort · click a row to expand</span>
          )}
          {endpointsOn && counting && !endpoints && (
            <span className="text-[10px] text-slate-500" role="status">
              Counting managed endpoints…
            </span>
          )}
          {endpointsOn && endpoints && (counting || tenantManaged(endpoints) !== undefined) && (
            <span
              className="rounded bg-ink-800 px-2 py-0.5 text-[10px] text-slate-400"
              title={`Counted ${new Date(endpoints.readAt).toLocaleString()}. Refresh recounts.`}
            >
              {counting
                ? "Recounting…"
                : `${(tenantManaged(endpoints) ?? 0).toLocaleString()} Intune managed devices in the tenant · ${(endpoints.tenantStale ?? 0).toLocaleString()} stale`}
            </span>
          )}
          {endpointsOn && endpoints?.tenantUnavailable && !counting && (
            <span className="max-w-md text-[10px] text-amber-300" role="status">
              {endpoints.tenantUnavailable.detail}
            </span>
          )}
          {endpointsOn && endpointsNote && (
            <span className="max-w-md text-[10px] text-amber-300" role="status">
              {endpointsNote}
            </span>
          )}
        </div>

        {/* Seven columns do not fit a phone, so below `lg` each group becomes a
            card. Both read the same `overlaps` / `details` / `meta`, and both
            render their policy lists with the same `PolicyDetailRow`. */}
        {compact ? (
          <ManifestGroupCards
            groups={overlaps}
            details={details}
            meta={meta}
            expanded={expanded}
            onToggleExpanded={toggle}
            canSimulate={canSimulate}
            checked={checked}
            onToggleChecked={toggleChecked}
            matched={matched}
            onToggleFilter={toggleFilter}
            emptyMessage={search ? `No groups match “${search}”.` : "No policy assignments for this platform."}
          />
        ) : (
          <div className="overflow-hidden rounded-lg border border-ink-700">
            <table className="w-full text-left text-xs">
              <thead className="bg-ink-900 text-[10px] uppercase tracking-wide text-slate-500">
                <tr>
                  {canSimulate && <th className="w-9 px-2 py-2" title="Select groups to send to the Simulator" />}
                  <SortTh label="Group" col="group" sort={sort} onSort={sortBy} />
                  <th className="px-3 py-2 font-medium">Type</th>
                  <SortTh
                    label="Direct"
                    col="direct"
                    sort={sort}
                    onSort={sortBy}
                    align="right"
                    title="Policies assigned directly to this group that apply (after Intune's exclude-wins)."
                  />
                  <SortTh
                    label="Inherited"
                    col="inherited"
                    sort={sort}
                    onSort={sortBy}
                    align="right"
                    title="Policies this group additionally receives from All Devices / All Users and implied memberships. Roughly the same for every group — the tenant-wide baseline."
                  />
                  <SortTh
                    label="Incl / Excl"
                    col="excl"
                    sort={sort}
                    onSort={sortBy}
                    align="right"
                    title="Raw direct assignment edges configured in Intune (before exclude-wins). Sorts by exclude count — find the groups carved out of the most policies."
                  />
                  {endpointsOn && (
                    <>
                      <SortTh
                        label="Managed devices"
                        col="managed"
                        sort={sort}
                        onSort={sortBy}
                        align="right"
                        title="Intune managed devices in the group, directly or through nested groups, and their share of the tenant's. Sort by it to see which groups carry the most endpoints."
                      />
                      <SortTh
                        label="Managed users"
                        col="users"
                        sort={sort}
                        onSort={sortBy}
                        align="right"
                        title="Users in the group with an Intune license."
                      />
                      <SortTh
                        label="Stale"
                        col="stale"
                        sort={sort}
                        onSort={sortBy}
                        align="right"
                        title="Of the group's managed devices, those that have not checked in with Intune for more than 30 days."
                      />
                    </>
                  )}
                  <th className="px-3 py-2 font-medium">Platforms</th>
                </tr>
              </thead>
              <tbody>
                {overlaps.map((o) => {
                  const open = expanded.has(o.groupId);
                  const detail = details.get(o.groupId) ?? [];
                  const { direct, inherited } = meta.get(o.groupId) ?? { direct: 0, inherited: 0 };
                  return (
                    <Fragment key={o.groupId}>
                      <tr
                        onClick={() => toggle(o.groupId)}
                        className="cursor-pointer border-t border-ink-800 hover:bg-ink-800/60"
                      >
                        {canSimulate && (
                          <td className="px-2 py-2" onClick={(e) => e.stopPropagation()}>
                            {o.groupKind === "virtual" ? (
                              <input
                                type="checkbox"
                                checked
                                disabled
                                title="Always applies — every device inherits All Devices / All Users, so there's nothing to select"
                                className="cursor-not-allowed opacity-40 accent-sky-400"
                              />
                            ) : (
                              <input
                                type="checkbox"
                                checked={checked.has(o.groupId)}
                                onChange={() => toggleChecked(o.groupId)}
                                title={`Add “${o.groupName}” to the device to simulate`}
                                className="cursor-pointer accent-sky-400"
                              />
                            )}
                          </td>
                        )}
                        <td className="px-3 py-2">
                          <div className="flex items-center gap-1.5">
                            <span className="text-slate-500">{open ? "▾" : "▸"}</span>
                            <span className="font-medium text-slate-200">{o.groupName}</span>
                            {groupLanding.get(o.groupId) && <GroupLandingDot landing={groupLanding.get(o.groupId)!} />}
                          </div>
                        </td>
                        <td className="px-3 py-2">
                          <span
                            className={`rounded px-1.5 py-0.5 text-[9px] uppercase ${GROUP_KIND_STYLE[o.groupKind] ?? ""}`}
                          >
                            {o.groupKind}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          <span className={direct > 0 ? "font-medium text-slate-100" : "text-slate-600"}>{direct}</span>
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          <span className={inherited > 0 ? "text-slate-300" : "text-slate-600"}>{inherited}</span>
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums text-slate-400">
                          <span className="text-emerald-300">{o.includeCount}</span>
                          {" / "}
                          <span className={o.excludeCount > 0 ? "text-rose-300" : "text-slate-600"}>
                            {o.excludeCount}
                          </span>
                        </td>
                        {endpointsOn && (
                          <EndpointCells cell={cells.get(o.groupId)} counts={endpoints} pending={counting} />
                        )}
                        <td className="px-3 py-2">
                          <span className="text-slate-400">{o.platforms.join(", ")}</span>
                        </td>
                      </tr>
                      {open && (
                        <tr className="border-t border-ink-800 bg-ink-950/40">
                          <td colSpan={colCount} className="px-3 py-2">
                            <div className="flex flex-col gap-1">
                              {detail.map(({ row: r, inheritedFrom, implied, filteredOut }, i) => (
                                <PolicyDetailRow
                                  key={`${r.policyId}-${r.assignment}-${i}`}
                                  item={{ row: r, inheritedFrom, implied, filteredOut }}
                                  matched={matched}
                                  onToggleFilter={toggleFilter}
                                  landing={policyLanding.get(r.policyId)}
                                  onOpenLanding={openLanding}
                                />
                              ))}
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
                {overlaps.length === 0 && (
                  <tr>
                    <td colSpan={colCount} className="px-3 py-6 text-center text-slate-500">
                      {search ? `No groups match “${search}”.` : "No policy assignments for this platform."}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* Reading key — labeled, scannable, replacing the old run-on paragraph. */}
        <div className="mt-3 space-y-2 text-[11px] leading-snug text-slate-500">
          <dl className="space-y-1">
            <div className="flex gap-2">
              <dt className="w-24 shrink-0 font-medium text-slate-200">Direct</dt>
              <dd>Policies assigned straight to this group. Sort by it to find your assignment hotspots.</dd>
            </div>
            <div className="flex gap-2">
              <dt className="w-24 shrink-0 font-medium text-slate-300">Inherited</dt>
              <dd>
                Also received from All Devices / All Users and implied groups — ≈ the same for every group, so it's a
                count, not a ranking.
              </dd>
            </div>
            <div className="flex gap-2">
              <dt className="w-24 shrink-0 font-medium">
                <span className="text-emerald-300">Incl</span> / <span className="text-rose-300">Excl</span>
              </dt>
              <dd>The raw assignment edges configured in Intune.</dd>
            </div>
            {endpointsOn && endpoints && (
              <>
                <div className="flex gap-2">
                  <dt className="w-24 shrink-0 font-medium text-slate-300">Managed devices</dt>
                  <dd>
                    Enabled devices in the group, directly or through nested groups, that are enrolled in Intune.
                    {tenantManaged(endpoints) !== undefined &&
                      ` The share is of the tenant's ${(tenantManaged(endpoints) ?? 0).toLocaleString()}.`}{" "}
                    Counted across every platform and before Assignment Filters. User groups show — : they reach their
                    users' devices.
                  </dd>
                </div>
                <div className="flex gap-2">
                  <dt className="w-24 shrink-0 font-medium text-slate-300">Managed users</dt>
                  <dd>
                    Users in the group with an enabled Intune license.
                    {Object.values(endpoints.groups).some((g) => (g.users ?? 0) > 0 && g.licensedUsers === undefined) &&
                      " * Microsoft Graph would not filter by license here, so every user is counted."}
                  </dd>
                </div>
                <div className="flex gap-2">
                  <dt className="w-24 shrink-0 font-medium text-amber-300/80">Stale</dt>
                  <dd>
                    Of the managed devices, those that have not signed in for more than {endpoints.activeDays} days.
                    They stay targeted, so Intune's reports count them as pending or failing.
                  </dd>
                </div>
              </>
            )}
          </dl>

          <p>
            <span className="text-slate-400">Expand any row</span> for the full set a device in that group effectively
            gets — sorted A→Z, excludes last. Intune's “exclude wins” rule is applied, so a policy the group is excluded
            from is dropped from the applied list and shown only as an exclude.
          </p>

          {filtersInPlay.length > 0 && (
            <p>
              <span className="text-violet-300">⛃ Simulate a filter:</span> click a filter chip, or tick it under Device
              filters up top, to treat the device as matching it. Every group recomputes live, and policies the filter
              drops move to a struck-through <span className="text-violet-300">Filtered</span> line.
            </p>
          )}

          <p className="text-slate-600">
            Export the raw per-assignment detail — an Excel workbook to pivot by Group or Policy, or CSV.
          </p>
        </div>
      </div>

      {/* Selection bar — rises from the bottom when ≥1 group is checked, and sends
          the checked groups to the Simulator as a fresh, ground-up device. */}
      {canSimulate && (
        <div
          className={`pb-safe absolute inset-x-0 bottom-0 z-20 border-t border-ink-700 bg-ink-900/95 px-4 py-3 shadow-[0_-8px_24px_rgba(0,0,0,0.35)] backdrop-blur transition-transform duration-200 ${
            checked.size > 0 ? "translate-y-0" : "pointer-events-none translate-y-full"
          }`}
        >
          {/* Seating charts — one per checked group: policies as bubbles, cool =
              this group's own, hot = shared. A preflight check for overcrowding. */}
          {checked.size > 0 && (
            <div className="mx-auto mb-2 flex max-w-6xl gap-2 overflow-x-auto pb-1">
              {[...checked].map((gid) => {
                const gname = groupNameById.get(gid) ?? gid;
                return (
                  <GroupHeatCluster
                    key={gid}
                    name={gname}
                    policies={clusterFor(gid, gname)}
                    onOpen={() => setOpenCluster({ id: gid, name: gname })}
                  />
                );
              })}
            </div>
          )}
          <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-3 gap-y-2">
            <span className="text-xs text-slate-300">
              <span className="font-semibold text-slate-100">{checked.size}</span> group{checked.size === 1 ? "" : "s"}{" "}
              selected
            </span>
            <span className="hidden text-[11px] text-slate-500 sm:inline">
              All Devices / All Users always apply and are included automatically.
            </span>
            {matched.size > 0 && (
              <span
                className="text-[11px] text-violet-300"
                title="The device filters you're simulating here carry over to the Simulator"
              >
                ⛃ carrying {matched.size} device filter{matched.size === 1 ? "" : "s"}
              </span>
            )}
            <div className="ml-auto flex items-center gap-2">
              <button
                onClick={() => setChecked(new Set())}
                className="rounded-md px-2.5 py-1.5 text-xs text-slate-400 hover:text-slate-200"
              >
                Clear
              </button>
              <button
                onClick={() => onSimulateGroups?.([...checked], os, [...matched])}
                className="rounded-md border border-emerald-400/50 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20"
              >
                Simulate a device in these {checked.size} group{checked.size === 1 ? "" : "s"} →
              </button>
            </div>
          </div>
        </div>
      )}

      {openCluster && (
        <GroupPolicyList
          name={openCluster.name}
          policies={clusterFor(openCluster.id, openCluster.name)}
          onClose={() => setOpenCluster(null)}
        />
      )}
    </div>
  );
}
