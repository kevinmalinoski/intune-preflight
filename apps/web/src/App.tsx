import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { SimulationResult } from "@intune-preflight/shared";
import { withTenantPortalLinks, type CompareScope, type SnapshotEndpoint } from "@intune-preflight/engine";
import type { CockpitSet } from "./compareScope.ts";
import { homeApi, LIVE_MODE, setReviewApi, STATIC_DEMO } from "./api.ts";
import { createSnapshotApi } from "./demoApi.ts";
import type { EndpointHandoff } from "./endpointDevice.ts";
import { SnapshotBanner } from "./SnapshotBanner.tsx";
import { SnapshotCompare } from "./SnapshotCompare.tsx";
import { SnapshotSaveDialog } from "./SnapshotSaveDialog.tsx";
import {
  EMPTY_ENDPOINT,
  openSnapshot,
  SnapshotMenuContext,
  type SnapshotMenuActions,
  type SnapshotMode,
} from "./snapshotSession.ts";
import { EndpointSimulator } from "./EndpointSimulator.tsx";
import { AssignmentReport } from "./AssignmentReport.tsx";
import { LayoutToggle } from "./LayoutToggle.tsx";
import { ChangeTenantButton, LiveFirstRunGate, SessionLock } from "./LiveSession.tsx";
import { RefreshProgressCard, ServerStatusCard } from "./ServerLoad.tsx";
import { useServerLoad, useTenantProgress } from "./serverLoad.ts";
import { PortalDemoContext } from "./portalDemo.ts";
import { isCompact, subscribeLayout } from "./viewport.ts";

// Public repo, for the "deploy your own / self-host" nudges shown in demo mode.
const REPO_URL = "https://github.com/kevinmalinoski/intune-preflight";
/**
 * Where the public demo sends someone to connect a tenant: the browser app.
 * /demo and /app are published side by side, so this follows the site to any domain.
 */
const CONNECT_URL = STATIC_DEMO ? new URL("../app/", window.location.href).href : undefined;

type Tab = "simulate" | "assignments";

/**
 * "Last refresh" for the refresh dialog: the full date and time, in the
 * viewer's own locale and time zone. Null when there is no valid time.
 */
function formatLoadedAt(iso: string | undefined): string | null {
  if (!iso) return null;
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  return at.toLocaleString(undefined, { dateStyle: "full", timeStyle: "medium" });
}

const TABS: { value: Tab; label: string; short: string; icon: string }[] = [
  { value: "simulate", label: "Endpoint Preflight", short: "Preflight", icon: "💻" },
  { value: "assignments", label: "Assignment Manifest", short: "Manifest", icon: "📋" },
];

export default function App() {
  const [refreshing, setRefreshing] = useState(false);
  const [refreshed, setRefreshed] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  // Bumped by a refresh that keeps the setup: the views refetch in place instead
  // of remounting, so the endpoint and the Manifest selection survive.
  const [reloadToken, setReloadToken] = useState(0);
  const [tab, setTab] = useState<Tab>("simulate");
  // Focus mode lives here rather than in the simulator because the app header
  // and the banners are part of what it hides. Leaving the simulate tab drops
  // it: the manifest has no diagram to focus on, and coming back to a chromeless
  // app you did not ask for would be a nasty surprise.
  const [focus, setFocus] = useState(false);
  // One-shot handoff from the Assignment Manifest: "simulate a device in these
  // groups". Set it and switch to the simulator; the simulator seeds from it on
  // its fresh mount (the tabs unmount, so this is a true ground-up recompute)
  // and clears it so a later manual tab switch doesn't re-apply a stale device.
  const [handoff, setHandoff] = useState<EndpointHandoff | null>(null);

  // Snapshots. `snapshotMode` is null, a compare (the live tenant stays on
  // screen; `comparePanel` says whether the compare screen is over it), or
  // review (the file's tenant replaces it until closed).
  // `endpoint` is what the simulator last reported -- of whichever tenant is on
  // screen -- and `homeEndpoint` is the live one, put aside while reviewing so
  // closing the file brings it back and the coverage check can use it.
  const [snapshotMode, setSnapshotMode] = useState<SnapshotMode | null>(null);
  const [endpoint, setEndpoint] = useState<SnapshotEndpoint>(EMPTY_ENDPOINT);
  const [homeEndpoint, setHomeEndpoint] = useState<SnapshotEndpoint>(EMPTY_ENDPOINT);
  const [savingSnapshot, setSavingSnapshot] = useState(false);
  const [comparePanel, setComparePanel] = useState(false);
  // The compare screen's scope, kept while a file is open: "Simulate endpoint
  // groups" closes the screen, and coming back should find the same scope.
  const [compareScope, setCompareScope] = useState<CompareScope>("tenant");
  // Reference policies hidden from the health check, kept while the file is open.
  const [hiddenPolicies, setHiddenPolicies] = useState<string[]>([]);
  const [snapshotError, setSnapshotError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const reviewing = snapshotMode?.kind === "review";

  // Data-source mode. `demo === null` until the server status loads.
  const [demo, setDemo] = useState<boolean | null>(null);
  const [hasCredentials, setHasCredentials] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [modeError, setModeError] = useState<string | null>(null);
  // Live build only: whether the admin has asked to see the sample tenant, which
  // dismisses the first-run setup panel. It lives here rather than inside the
  // gate because BOTH the panel's own link and the header's Demo button have to
  // set it -- see LiveFirstRunGate for what went wrong while the gate owned it.
  const [sampleTenantChosen, setSampleTenantChosen] = useState(false);
  // Non-empty when the last connected load was incomplete (a category/policy
  // failed even after retries). Surfaced as a banner so a partial load is never
  // silent.
  const [loadWarnings, setLoadWarnings] = useState<string[]>([]);
  // When the connected tenant data on screen was read, for "Last refresh" in the
  // refresh dialog.
  // Undefined in demo and until the first connected load has finished.
  const [loadedAt, setLoadedAt] = useState<string | undefined>();

  useEffect(() => {
    homeApi
      .health()
      .then((s) => {
        setDemo(s.demo);
        setHasCredentials(s.hasCredentials);
        setLoadWarnings(s.loadWarnings ?? []);
        setLoadedAt(s.loadedAt);
      })
      .catch(() => setDemo(null));
    // The first view load triggers the tenant fetch; keep polling health to pick
    // up any warnings it produced and, for "Last refresh", when it finished.
    // Every 3s until a connected load has reported a time -- a first load on a
    // large tenant takes a while -- then every 30s, because the self-hosted
    // server quietly re-reads the tenant when its cache expires and the time
    // shown has to follow the data actually being served.
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const poll = (delay: number) => {
      timer = setTimeout(() => {
        homeApi
          .health()
          .then((s) => {
            if (stopped) return;
            setLoadWarnings(s.loadWarnings ?? []);
            setLoadedAt(s.loadedAt);
            poll(s.loadedAt || s.demo ? 30_000 : 3000);
          })
          .catch(() => !stopped && poll(30_000));
      }, delay);
    };
    poll(3000);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, []);

  // Refresh offers two things. Keeping the setup is the default, because the
  // usual reason to refresh is having just changed an assignment in the admin
  // center and wanting to see this same endpoint re-resolve against it. Resetting
  // remounts both views, which throws away the simulated endpoint -- its groups,
  // filters, Autopilot settings and waitlist picks -- and the Manifest's
  // selection. Either way it asks first: a full re-read takes a while.
  const [confirmingRefresh, setConfirmingRefresh] = useState(false);
  useEffect(() => {
    if (!confirmingRefresh) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setConfirmingRefresh(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [confirmingRefresh]);

  const handleRefresh = async (keepSetup: boolean) => {
    setConfirmingRefresh(false);
    setRefreshing(true);
    setRefreshed(false);
    try {
      const { warnings, loadedAt: readAt } = await homeApi.refresh();
      setLoadWarnings(warnings);
      setLoadedAt(readAt);
      if (keepSetup) setReloadToken((t) => t + 1);
      else setRefreshKey((k) => k + 1);
      setRefreshed(true);
      setTimeout(() => setRefreshed(false), 2500);
    } finally {
      setRefreshing(false);
    }
  };

  const switchMode = async (target: "demo" | "connected") => {
    // Choosing Demo always dismisses the live build's setup panel, and does so
    // BEFORE the no-op guard below. An unconfigured live build already reports
    // `demo === true`, so the guard returns immediately -- which used to leave
    // the header's Demo button doing nothing at all while the panel sat there.
    if (target === "demo") setSampleTenantChosen(true);
    if (switching || demo === (target === "demo")) return;
    // A compare is against the tenant being switched away from.
    if (snapshotMode?.kind === "compare") {
      setSnapshotMode(null);
      setComparePanel(false);
    }
    setSwitching(true);
    setModeError(null);
    try {
      const status = await homeApi.setMode(target);
      setDemo(status.demo);
      setHasCredentials(status.hasCredentials);
      setLoadWarnings([]); // demo has none; connected re-populates on the next health poll
      setLoadedAt(status.loadedAt);
      setRefreshKey((k) => k + 1); // remount views so they refetch from the new source
      if (target === "connected") {
        setTimeout(() => {
          homeApi
            .health()
            .then((s) => {
              setLoadWarnings(s.loadWarnings ?? []);
              setLoadedAt(s.loadedAt);
            })
            .catch(() => {});
        }, 3000);
      }
    } catch (e) {
      setModeError((e as Error).message);
    } finally {
      setSwitching(false);
    }
  };

  // `short` is what a phone shows: "Connected" alone is a fifth of its header.
  const MODES: { value: "demo" | "connected"; label: string; short: string }[] = [
    { value: "connected", label: "Connected", short: "Live" },
    { value: "demo", label: "Demo", short: "Demo" },
  ];

  const lastRefresh = formatLoadedAt(loadedAt);

  // Self-hosted build only: the server says how far its read of the tenant is,
  // and which tenant that is. The browser build has its own lock for both.
  const serverConnected = !LIVE_MODE && !STATIC_DEMO && demo === false && !reviewing;
  const serverLoad = useServerLoad(serverConnected, refreshing);
  const [refreshHover, setRefreshHover] = useState(false);
  const progress = useTenantProgress();
  const percent = reviewing || demo ? undefined : progress?.percent;
  const busy = refreshing || percent !== undefined;
  // Shown on hover or keyboard focus, and by itself during a refresh that was asked for.
  const showServerCard = serverConnected && !confirmingRefresh && (refreshHover || refreshing);
  // Review keeps its admin-center links: this tenant's own as they are, another
  // tenant's pointed at that tenant (enterReview). Only a file that doesn't say
  // which tenant it came from has nowhere to point them, so those go inactive.
  const portalInactive =
    snapshotMode?.kind === "review"
      ? snapshotMode.match === "same" || snapshotMode.snapshot.source.tenantId
        ? false
        : "snapshot"
      : demo === true
        ? "demo"
        : false;

  const toHandoff = (ep: SnapshotEndpoint): EndpointHandoff => ({
    groupIds: ep.groupIds,
    platform: ep.platform,
    filterIds: ep.deviceFilterIds,
    unassignedPolicyIds: ep.unassignedPolicyIds,
    isAutopilotDevice: ep.isAutopilotDevice,
    groupTag: ep.groupTag,
  });

  // Review: the file's tenant goes in front of the home API and both views
  // remount over it, starting from the endpoint the file was saved with --
  // those are that tenant's own groups, so restoring them is right.
  const enterReview = (mode: Extract<SnapshotMode, { kind: "review" }>) => {
    setHomeEndpoint(endpoint);
    // Another tenant's links are pointed at that tenant, so they open there
    // rather than in whichever tenant this browser is signed in to.
    const fileTenantId = mode.snapshot.source.tenantId;
    const tenant =
      mode.match !== "same" && fileTenantId
        ? withTenantPortalLinks(mode.snapshot.tenant, fileTenantId)
        : mode.snapshot.tenant;
    setReviewApi(
      createSnapshotApi(tenant, {
        mode: mode.snapshot.source.mode,
        ...(mode.snapshot.source.tenantId ? { tenantId: mode.snapshot.source.tenantId } : {}),
      })
    );
    setSnapshotMode(mode);
    setComparePanel(false);
    setFocus(false);
    setHandoff(toHandoff(mode.snapshot.endpoint));
    setRefreshKey((k) => k + 1);
  };

  const closeSnapshot = () => {
    if (reviewing) {
      setReviewApi(null);
      setHandoff(toHandoff(homeEndpoint));
      setRefreshKey((k) => k + 1);
    }
    setSnapshotMode(null);
    setComparePanel(false);
  };

  // From review back to the compare screen it was opened from.
  const backToCompare = (mode: Extract<SnapshotMode, { kind: "review" }>) => {
    setReviewApi(null);
    setHandoff(toHandoff(homeEndpoint));
    setRefreshKey((k) => k + 1);
    setSnapshotMode({ ...mode, kind: "compare" });
    setComparePanel(true);
  };

  const onFileChosen = async (file: File) => {
    setSnapshotError(null);
    try {
      const [text, home] = await Promise.all([file.text(), homeApi.snapshotSource()]);
      const result = openSnapshot(text, file.name, home.tenantId);
      if ("error" in result) {
        setSnapshotError(result.error);
        return;
      }
      if (reviewing) closeSnapshot();
      setCompareScope("tenant");
      setHiddenPolicies([]);
      setSnapshotMode(result.mode);
      setComparePanel(true);
    } catch (e) {
      setSnapshotError((e as Error).message);
    }
  };

  // Snapshots are desktop-only (Kevin: "built for the big screen"). The compact
  // layout gets no menu -- no provider value, so SnapshotMenu renders nothing --
  // and the desktop-layout override counts as desktop, as everywhere else.
  const compact = useSyncExternalStore(subscribeLayout, isCompact, () => false);
  const snapshotActions = useMemo<SnapshotMenuActions | null>(
    () =>
      compact
        ? null
        : {
            save: () => setSavingSnapshot(true),
            open: () => fileInput.current?.click(),
            canSave: !reviewing,
            connectUrl: CONNECT_URL,
          },
    [compact, reviewing]
  );

  // A window that shrinks to compact with a file open closes the file rather
  // than leaving a compare or review the compact layout has no room to show.
  useEffect(() => {
    if (!compact) return;
    setSavingSnapshot(false);
    if (snapshotMode) {
      closeSnapshot();
      setSnapshotError("Snapshot closed: snapshots need a wider window (or the desktop layout).");
    }
    // closeSnapshot is a fresh closure each render; the effect is about `compact`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compact]);

  const onEndpointChange = useCallback((ep: SnapshotEndpoint) => setEndpoint(ep), []);
  // The cockpit's latest simulation, for the snapshot compare's "Loaded in the
  // cockpit" scope. Only the live tenant's: while reviewing a file the
  // simulator runs over the file, so nothing is kept from then.
  const [cockpitSim, setCockpitSim] = useState<SimulationResult | null>(null);
  const onSimulationChange = useCallback(
    (sim: SimulationResult | null) => setCockpitSim(reviewing ? null : sim),
    [reviewing]
  );
  const cockpit = useMemo<CockpitSet | null>(
    () => (cockpitSim && !reviewing ? { simulation: cockpitSim, endpoint } : null),
    [cockpitSim, reviewing, endpoint]
  );

  // The tab title says so too, for anyone who switches back to this tab later.
  useEffect(() => {
    const base = document.title.replace(/ \(snapshot\)$/, "");
    document.title = reviewing ? `${base} (snapshot)` : base;
  }, [reviewing]);

  const views =
    tab === "simulate" ? (
      <EndpointSimulator
        key={refreshKey}
        handoff={handoff}
        onHandoffConsumed={() => setHandoff(null)}
        focus={focus}
        onToggleFocus={() => setFocus((f) => !f)}
        reloadToken={reloadToken}
        onEndpointChange={onEndpointChange}
        onSimulationChange={onSimulationChange}
      />
    ) : (
      <AssignmentReport
        key={refreshKey}
        reloadToken={reloadToken}
        onSimulateGroups={(groupIds, platform, filterIds) => {
          setHandoff({ groupIds, platform, filterIds });
          setFocus(false);
          setTab("simulate");
        }}
      />
    );

  return (
    <SnapshotMenuContext.Provider value={snapshotActions}>
      <div className="flex h-full flex-col">
        {/* Single top bar: brand · view tabs · mode · refresh. It wraps rather
          than squeezing, and the tabs take a full row of their own below the
          brand once there isn't width for one line -- a segmented control is
          the shape a narrow window wants anyway. */}
        {/* Every bit of app chrome, hidden together in focus mode: the point of
          that mode is the diagram having the window, and a header left behind
          would just be the part we forgot. */}
        {!focus && (
          <>
            <header className="app-header flex flex-wrap items-center gap-x-2 gap-y-2 border-b border-ink-700 bg-ink-900 px-2 py-2 sm:gap-x-5 sm:px-5 sm:py-2.5">
              {/* The wordmark gives up size before the controls do: below `lg` it
                is a label, not a banner, so the tabs can sit on its row instead
                of claiming one of their own. On a phone it goes altogether.
                Two tabs and five controls are 340px at their tightest, a phone
                is 360 to 390 wide, and with the wordmark the header wrapped to
                a second row -- the most expensive chrome above the canvas, to
                repeat a name the browser's own bar is already showing. The mark
                stays where there is room for it: 390px and up, which is every
                current iPhone but not the 360 and 375 wide phones, where it
                would push the controls back onto a second row. */}
              <div className="hidden items-center gap-2 min-[390px]:flex">
                <Logo />
                <div className="hidden items-baseline gap-2 sm:flex">
                  <h1 className="whitespace-nowrap text-sm font-semibold text-slate-100 lg:text-base">
                    Intune Preflight
                  </h1>
                  <span className="hidden text-[11px] text-slate-500 xl:inline">read-only · no device required</span>
                </div>
              </div>

              <nav className="flex min-w-0 items-center gap-0.5 sm:gap-1">
                {TABS.map((t) => (
                  <button
                    key={t.value}
                    onClick={() => {
                      setFocus(false);
                      setTab(t.value);
                    }}
                    className={`flex min-h-[36px] items-center justify-center gap-1.5 rounded-md px-1.5 py-1.5 text-xs font-medium transition-colors sm:px-2 lg:px-3 ${
                      tab === t.value
                        ? "bg-sky-500/15 text-sky-300"
                        : "text-slate-400 hover:bg-ink-800 hover:text-slate-200"
                    }`}
                  >
                    {/* Decoration, so it is the first thing a phone drops. */}
                    <span aria-hidden className="hidden sm:inline">
                      {t.icon}
                    </span>
                    {/* "Endpoint Preflight" and "Assignment Manifest" do not fit
                      beside a wordmark and four controls at 375px. The short
                      forms are still the nouns people use for these two
                      screens, and the full ones come back with the room. */}
                    <span className="lg:hidden">{t.short}</span>
                    <span className="hidden lg:inline">{t.label}</span>
                  </button>
                ))}
              </nav>

              {/* Data-source toggle: Connected (real tenant) vs Demo (sample data) */}
              {/* The two right-hand controls travel together, so a header that wraps
            moves both or neither -- rather than stranding Refresh on a row of
            its own under them. */}
              <div className="ml-auto flex items-center gap-1 sm:gap-2">
                {demo !== null && !reviewing && (
                  <div className="flex items-center rounded-md border border-ink-700 bg-ink-800 p-0.5">
                    {MODES.map((m) => {
                      const active = demo === (m.value === "demo");
                      const disabled = m.value === "connected" && !hasCredentials;
                      // Static public demo: nothing here can connect, so the
                      // "Connected" control links to the browser app.
                      if (STATIC_DEMO && m.value === "connected") {
                        return (
                          <a
                            key={m.value}
                            href={CONNECT_URL}
                            target="_blank"
                            rel="noreferrer"
                            title="Connect your own Intune tenant in the browser app. Opens in a new tab."
                            className="whitespace-nowrap rounded px-2 py-1 text-xs font-medium text-slate-400 transition-colors hover:text-emerald-300 sm:px-2.5"
                          >
                            <span className="sm:hidden">Connect ↗</span>
                            <span className="hidden sm:inline">Connect your tenant ↗</span>
                          </a>
                        );
                      }
                      return (
                        <button
                          key={m.value}
                          onClick={() => switchMode(m.value)}
                          disabled={disabled || switching}
                          title={
                            disabled
                              ? LIVE_MODE
                                ? "No tenant configured — add your tenant ID and client ID to sign in."
                                : "No tenant configured — add TENANT_ID / CLIENT_ID / CLIENT_SECRET to .env to connect."
                              : m.value === "demo"
                                ? "Use bundled sample data — no tenant required."
                                : LIVE_MODE
                                  ? "Sign in with your own admin account and read your tenant from Microsoft Graph."
                                  : "Use your connected Intune tenant."
                          }
                          aria-label={m.label}
                          className={`rounded px-2 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 sm:px-2.5 ${
                            active
                              ? m.value === "demo"
                                ? "bg-amber-500/20 text-amber-300"
                                : "bg-emerald-500/15 text-emerald-300"
                              : "text-slate-400 hover:text-slate-200"
                          }`}
                        >
                          <span className="sm:hidden">{m.short}</span>
                          <span className="hidden sm:inline">{m.label}</span>
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* Status, not a row: the lock spins while the tenant loads and
                  opens on hover for who is signed in; the layout switch is one
                  glyph instead of the banner that used to announce it. Both sit
                  beside Refresh because that is where "the app's own condition"
                  now lives, all of it one row high. */}
                {LIVE_MODE && !demo && <SessionLock />}
                {LIVE_MODE && demo && hasCredentials && <ChangeTenantButton />}
                <LayoutToggle />

                {/* Reset: a fresh start without re-reading anything. Remounting the
                    views clears the endpoint and the Manifest selection; the
                    tenant data is cached (server or tab), so nothing is fetched
                    from Graph. */}
                <button
                  onClick={() => {
                    setHandoff(null);
                    setRefreshKey((k) => k + 1);
                  }}
                  disabled={refreshing}
                  title="Clear the endpoint (groups, device, filters, Autopilot, waitlist) and the Manifest selection. Nothing is re-read from Intune."
                  className="flex h-8 min-w-8 shrink-0 items-center justify-center gap-2 rounded-md border border-ink-700 px-2 text-xs font-medium text-slate-300 transition-colors hover:bg-ink-800 disabled:opacity-60 sm:px-3"
                >
                  <span aria-hidden>↺</span>
                  <span className="hidden sm:inline">Reset</span>
                </button>

                <div
                  className={`relative shrink-0 ${reviewing ? "hidden" : ""}`}
                  onMouseEnter={() => setRefreshHover(true)}
                  onMouseLeave={() => setRefreshHover(false)}
                  onFocus={(e) => e.target.matches(":focus-visible") && setRefreshHover(true)}
                  onBlur={() => setRefreshHover(false)}
                >
                  {/* aria-disabled, not disabled: a disabled button takes no
                      hover or focus, and the card is wanted most while busy. */}
                  <button
                    onClick={() => !busy && setConfirmingRefresh((open) => !open)}
                    aria-disabled={busy}
                    aria-haspopup="dialog"
                    aria-expanded={confirmingRefresh}
                    title={
                      serverConnected
                        ? undefined
                        : demo
                          ? "Reloads the bundled demo data."
                          : LIVE_MODE
                            ? "Re-reads every policy, assignment and group from Microsoft Graph in this tab — use this after making changes in the Intune admin center."
                            : "Clears the server-side cache and re-fetches all policies, assignments and groups from Intune — use this after making changes in the Intune admin center."
                    }
                    className={`relative flex h-8 min-w-8 items-center justify-center gap-2 overflow-hidden rounded-md border px-2 text-xs font-medium transition-colors sm:px-3 ${
                      busy
                        ? "cursor-wait border-sky-400/40 bg-sky-500/10 text-sky-200"
                        : refreshed
                          ? "border-emerald-400/50 bg-emerald-500/10 text-emerald-300"
                          : "border-ink-700 text-slate-300 hover:bg-ink-800"
                    }`}
                  >
                    {percent !== undefined && (
                      <span
                        aria-hidden
                        className="absolute bottom-0 left-0 h-0.5 bg-sky-400 transition-[width] duration-500"
                        style={{ width: `${percent}%` }}
                      />
                    )}
                    <span className={busy ? "animate-spin" : ""}>{!busy && refreshed ? "✓" : "⟳"}</span>
                    {percent !== undefined && <span className="tabular-nums sm:hidden">{percent}%</span>}
                    {/* Label only once there's room for it; the glyph carries it below. */}
                    <span className="hidden tabular-nums sm:inline">
                      {busy
                        ? percent !== undefined
                          ? `Loading ${percent}%`
                          : "Refreshing…"
                        : refreshed
                          ? "Data refreshed"
                          : demo
                            ? "Reload demo data"
                            : "Refresh from Intune"}
                    </span>
                  </button>
                  {showServerCard && <ServerStatusCard load={serverLoad} lastRefresh={lastRefresh} />}
                  {LIVE_MODE && refreshing && progress && percent !== undefined && (
                    <RefreshProgressCard progress={progress} />
                  )}
                  {confirmingRefresh && (
                    <>
                      {/* Click-away backdrop, the same pattern as the export menu. */}
                      <div className="fixed inset-0 z-30" onClick={() => setConfirmingRefresh(false)} />
                      <div
                        role="dialog"
                        aria-label="Confirm refresh"
                        className="absolute right-0 top-full z-40 mt-1 w-72 max-w-[calc(100vw-1rem)] rounded-lg border border-amber-400/40 bg-ink-900 p-3 text-left shadow-2xl"
                      >
                        <div className="text-xs font-semibold text-slate-100">
                          {demo ? "Reload the demo data?" : "Refresh from Intune?"}
                        </div>
                        <p className="mt-1 text-[11px] leading-relaxed text-slate-300">
                          <span className="font-medium text-slate-100">Keep my setup</span> re-checks the same endpoint
                          and Manifest selection against what is in {demo ? "the demo data" : "Intune"} now. Groups and
                          filters that no longer exist drop out, and a waitlisted policy that has since been assigned
                          leaves the waitlist.
                        </p>
                        <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
                          <span className="font-medium text-slate-300">Reset</span> also clears the endpoint’s groups,
                          device filters, Autopilot settings and waitlist picks, and the Manifest selection.
                        </p>
                        {!demo && (
                          <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
                            Both re-read every policy, app, assignment and group, which can take a little while.
                          </p>
                        )}
                        {!demo && lastRefresh && (
                          <p className="mt-1.5 text-[11px] leading-relaxed text-slate-400">
                            Last refresh: <span className="text-slate-300">{lastRefresh}</span>
                          </p>
                        )}
                        <div className="mt-2.5 flex flex-wrap justify-end gap-2">
                          <button
                            onClick={() => setConfirmingRefresh(false)}
                            className="rounded-md border border-ink-700 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-ink-800"
                          >
                            Cancel
                          </button>
                          <button
                            onClick={() => handleRefresh(false)}
                            className="rounded-md border border-ink-700 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-ink-800"
                          >
                            Reset
                          </button>
                          <button
                            autoFocus
                            onClick={() => handleRefresh(true)}
                            className="rounded-md border border-emerald-400/50 bg-emerald-500/15 px-2.5 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-500/25"
                          >
                            Keep my setup
                          </button>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </div>
            </header>

            {snapshotMode && (
              <SnapshotBanner
                mode={snapshotMode}
                onClose={closeSnapshot}
                onShowCompare={() =>
                  snapshotMode.kind === "review" ? backToCompare(snapshotMode) : setComparePanel(true)
                }
              />
            )}
            {snapshotError && (
              <div className="flex items-center justify-center gap-2 border-b border-red-500/20 bg-red-500/10 px-4 py-1 text-[11px] text-red-300">
                <span>{snapshotError}</span>
                <button onClick={() => setSnapshotError(null)} className="underline">
                  Dismiss
                </button>
              </div>
            )}

            {/* Demo banner */}
            {demo && !reviewing && (
              <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5 border-b border-amber-500/20 bg-amber-500/10 px-4 py-1 text-[11px] text-amber-300">
                <span aria-hidden>🧪</span>
                {STATIC_DEMO ? (
                  <span>
                    <span className="font-medium">Sample tenant</span> — synthetic data modelled on the{" "}
                    <a
                      href="https://github.com/SkipToTheEndpoint/OpenIntuneBaseline"
                      target="_blank"
                      rel="noreferrer"
                      className="underline decoration-amber-400/40 underline-offset-2 hover:text-amber-200"
                    >
                      Open Intune Baseline
                    </a>
                    . Nothing here is connected to a real tenant.{" "}
                    <a
                      href={REPO_URL}
                      target="_blank"
                      rel="noreferrer"
                      className="font-medium text-emerald-300 underline decoration-emerald-400/40 underline-offset-2 hover:text-emerald-200"
                    >
                      Deploy your own to see your Intune →
                    </a>
                  </span>
                ) : (
                  <span>
                    <span className="font-medium">Demo data</span> — a synthetic sample tenant, not connected to Intune.
                    {hasCredentials
                      ? " Switch to Connected to use your tenant."
                      : LIVE_MODE
                        ? " Add your tenant ID and client ID to sign in to your own."
                        : " Add a .env to connect your own tenant."}
                  </span>
                )}
              </div>
            )}

            {modeError && (
              <div className="border-b border-red-500/20 bg-red-500/10 px-4 py-1 text-center text-[11px] text-red-300">
                {modeError}
              </div>
            )}

            {/* Incomplete-load banner: the tenant fetch dropped something even after
          retries, so the baseline is missing data. Never let that be silent. */}
            {!demo && !reviewing && loadWarnings.length > 0 && (
              <div className="border-b border-red-500/30 bg-red-500/10 px-4 py-1.5 text-[11px] text-red-300">
                <div className="flex items-start gap-2">
                  <span aria-hidden>⚠️</span>
                  <div>
                    <span className="font-semibold">
                      Incomplete load — {loadWarnings.length} item(s) failed to import.
                    </span>{" "}
                    The baseline may be missing policies. Try <span className="font-medium">Refresh from Intune</span>;
                    if it persists, check the {LIVE_MODE ? "browser console" : "server logs"}.
                    <ul className="mt-1 list-disc space-y-0.5 pl-4 text-red-300/80">
                      {loadWarnings.slice(0, 4).map((w, i) => (
                        <li key={i}>{w}</li>
                      ))}
                      {loadWarnings.length > 4 && (
                        <li>
                          …and {loadWarnings.length - 4} more (see the {LIVE_MODE ? "browser console" : "server logs"}).
                        </li>
                      )}
                    </ul>
                  </div>
                </div>
              </div>
            )}
          </>
        )}

        {/* Live build with nothing configured: the first-run form is the only
          setup step there is, so it takes the content area. The gate carries its
          own state so the other two builds keep none of it. */}
        <div className="min-h-0 flex-1">
          {LIVE_MODE ? (
            <LiveFirstRunGate
              configured={demo === null ? null : hasCredentials}
              sampleTenantChosen={sampleTenantChosen}
              onUseSampleTenant={() => setSampleTenantChosen(true)}
            >
              <PortalDemoContext.Provider value={portalInactive}>{views}</PortalDemoContext.Provider>
            </LiveFirstRunGate>
          ) : (
            <PortalDemoContext.Provider value={portalInactive}>{views}</PortalDemoContext.Provider>
          )}
        </div>

        <input
          ref={fileInput}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            // Cleared so choosing the same file again still fires a change.
            e.target.value = "";
            if (file) void onFileChosen(file);
          }}
        />
        {savingSnapshot && <SnapshotSaveDialog endpoint={endpoint} onClose={() => setSavingSnapshot(false)} />}
        {snapshotMode?.kind === "compare" && comparePanel && (
          <div className="fixed inset-0 z-50 bg-ink-950">
            <SnapshotCompare
              // A fresh screen for each file opened, so no view or filter carries over.
              key={snapshotMode.snapshot.createdAt + snapshotMode.fileName}
              snapshot={snapshotMode.snapshot}
              fileName={snapshotMode.fileName}
              sameTenant={snapshotMode.match === "same"}
              cockpit={cockpit}
              scope={compareScope}
              onScopeChange={setCompareScope}
              hiddenPolicyIds={hiddenPolicies}
              onHiddenChange={setHiddenPolicies}
              onClose={() => setComparePanel(false)}
              onOpenEndpoint={(ep) => {
                // Back in the compare, the cockpit then holds the file's endpoint.
                setCompareScope("loaded");
                setComparePanel(false);
                setFocus(false);
                setHandoff(toHandoff(ep));
                setTab("simulate");
                setRefreshKey((k) => k + 1);
              }}
              onBrowse={() => enterReview({ ...snapshotMode, kind: "review" })}
            />
          </div>
        )}
      </div>
    </SnapshotMenuContext.Provider>
  );
}

/**
 * The aircraft from the favicon, so the tab and the page carry the same mark.
 * Drawn inline for the reason the favicon is: nothing to request, and nothing
 * to 404 when the app is served from a sub-path.
 */
function Logo() {
  return (
    <svg viewBox="0 0 32 32" className="h-6 w-6 shrink-0" role="img" aria-label="Intune Preflight">
      <rect width="32" height="32" rx="7" className="fill-ink-950 stroke-ink-700" strokeWidth="1" />
      <path
        d="M16 4.5c1.05 0 1.9 1.6 1.9 3.6v3.3l6.6 4v2.4l-6.6-2v4.3l2.5 1.9v1.9L16 22.7l-4.4 1.2v-1.9l2.5-1.9v-4.3l-6.6 2v-2.4l6.6-4V8.1c0-2 .85-3.6 1.9-3.6z"
        className="fill-sky-400"
      />
    </svg>
  );
}
