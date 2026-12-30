import type { ServerLoadStatus, TenantLoadProgress } from "@intune-preflight/shared";
import { useTenantProgress } from "./serverLoad.ts";

const STAGE: Record<TenantLoadProgress["stage"], string> = {
  policies: "Reading policies and apps…",
  groups: "Looking up groups…",
  finishing: "Checking nested groups…",
};

export function ProgressDetail({ progress: p }: { progress: TenantLoadProgress }) {
  return (
    <>
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-sky-300">{STAGE[p.stage]}</span>
        <span className="font-medium tabular-nums text-slate-100">{p.percent}%</span>
      </div>
      <div
        role="progressbar"
        aria-label="Tenant load"
        aria-valuenow={p.percent}
        aria-valuemin={0}
        aria-valuemax={100}
        className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-ink-800"
      >
        <div
          className="h-full rounded-full bg-sky-400 transition-[width] duration-500"
          style={{ width: `${p.percent}%` }}
        />
      </div>
      <dl className="mt-2 grid grid-cols-[1fr_auto] gap-y-0.5 text-slate-400">
        <dt>Policies and profiles</dt>
        <dd className="tabular-nums text-slate-200">
          {p.policiesDone} of {p.policiesFound}
          {!p.policiesFinal && " found so far"}
        </dd>
        <dt>Groups</dt>
        <dd className="tabular-nums text-slate-200">
          {p.stage === "policies" ? "after policies" : `${p.groupsDone} of ${p.groupsTotal}`}
        </dd>
        <dt>Graph requests</dt>
        <dd className="tabular-nums text-slate-200">{p.requests}</dd>
      </dl>
    </>
  );
}

/**
 * Under the Refresh button: which tenant this server is connected to, and how
 * its load is going. The self-hosted counterpart of the browser build's lock
 * card. It names an app registration's tenant, not a person: nobody signs in.
 *
 * The tenant ID is only here, on hover, for the same reason as there: it should
 * not be in every screenshot.
 */
export function ServerStatusCard({ load, lastRefresh }: { load: ServerLoadStatus; lastRefresh: string | null }) {
  return (
    <div className="absolute right-0 top-full z-40 w-72 max-w-[calc(100vw-1rem)] pt-1">
      <div className="rounded-lg border border-ink-700 bg-ink-900 p-3 text-left text-[11px] shadow-2xl">
        <div className="font-medium text-emerald-300">Connected to tenant</div>
        <code className="mt-1 block break-all font-mono text-slate-200">{load.tenantId ?? "…"}</code>
        {load.progress ? (
          <div className="mt-2 border-t border-ink-800 pt-2">
            <ProgressDetail progress={load.progress} />
          </div>
        ) : (
          lastRefresh && <div className="mt-1.5 text-slate-400">Last refresh: {lastRefresh}</div>
        )}
        <div className="mt-2 border-t border-ink-800 pt-2 text-slate-500">
          App registration · read-only, never writes to the tenant
        </div>
      </div>
    </div>
  );
}

/**
 * Under the Refresh button in the browser build, during a refresh. Progress
 * only: who and which tenant stay behind the lock, which is opened on purpose.
 */
export function RefreshProgressCard({ progress }: { progress: TenantLoadProgress }) {
  return (
    <div className="absolute right-0 top-full z-40 w-72 max-w-[calc(100vw-1rem)] pt-1">
      <div className="rounded-lg border border-ink-700 bg-ink-900 p-3 text-left text-[11px] shadow-2xl">
        <ProgressDetail progress={progress} />
      </div>
    </div>
  );
}

/** The loading screen: a card with real counts where the load reports them, otherwise a spinner. */
export function TenantLoading({ label, note }: { label: string; note?: string }) {
  const progress = useTenantProgress();
  return (
    <>
      <span className="h-8 w-8 animate-spin rounded-full border-2 border-ink-700 border-t-sky-400" aria-hidden />
      <div className="text-sm text-slate-300">{label}</div>
      {progress ? (
        <div className="w-80 max-w-[calc(100vw-2rem)] rounded-lg border border-ink-700 bg-ink-900 p-3 text-left text-[11px] shadow-2xl">
          <ProgressDetail progress={progress} />
        </div>
      ) : (
        note && <div className="max-w-xs text-xs text-slate-600">{note}</div>
      )}
    </>
  );
}
