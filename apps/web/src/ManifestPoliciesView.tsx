import { useEffect, useMemo, useState } from "react";
import type { Platform, PolicyReachReport } from "@intune-preflight/shared";
import { api } from "./api.ts";
import { PortalLink } from "./PortalLink.tsx";
import { formatShare } from "./landingView.ts";
import { KIND_STYLE } from "./manifestRow.ts";
import { reachNotes } from "./managedView.ts";

const PLATFORM_LABEL: Record<Platform, string> = {
  windows: "Windows",
  macos: "macOS",
  ios: "iOS",
  android: "Android",
  other: "",
};

/**
 * The Manifest's Policies view (desktop only): every assigned policy for the
 * platform, ranked by the managed endpoints it actually lands on. Its device
 * ids are read the first time the view opens and kept until a refresh, so
 * switching platform or coming back is instant.
 */
export function ManifestPoliciesView({ platform, reloadToken }: { platform: Platform; reloadToken: number }) {
  const [reach, setReach] = useState<PolicyReachReport | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");

  useEffect(() => {
    let live = true;
    setLoading(true);
    setNote(null);
    api
      .policyReach(platform)
      .then((r) => {
        if (!live) return;
        if ("reach" in r) setReach(r.reach);
        else {
          setReach(null);
          setNote(r.unavailable.detail);
        }
      })
      .catch((e: Error) => live && setNote(e.message))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [platform, reloadToken]);

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (reach?.rows ?? []).filter((r) => !q || r.policyName.toLowerCase().includes(q));
  }, [reach, search]);

  return (
    <div className="px-4 py-3">
      <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1">
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search policies…"
          className="w-full max-w-xs rounded-md border border-ink-700 bg-ink-800 px-2.5 py-1.5 text-xs text-slate-200 placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
        />
        <span className="text-[10px] text-slate-500">
          Each policy ranked by the managed endpoints it reaches: its include groups' devices, less its exclude groups'
        </span>
        {reach && reach.tenantActive !== undefined && reach.tenantStale !== undefined && (
          <span
            className="ml-auto rounded bg-ink-800 px-2 py-0.5 text-[10px] text-slate-400"
            title={`Read ${new Date(reach.readAt).toLocaleString()}. Refresh reads again.`}
          >
            {(reach.tenantActive + reach.tenantStale).toLocaleString()} Intune managed {PLATFORM_LABEL[platform]}{" "}
            devices in the tenant · {reach.tenantStale.toLocaleString()} stale
          </span>
        )}
        {reach?.tenantUnavailable && (
          <span className="ml-auto max-w-md text-[10px] text-amber-300" role="status">
            {reach.tenantUnavailable.detail}
          </span>
        )}
      </div>

      {loading && !reach && (
        <div className="rounded-lg border border-ink-700 px-3 py-6 text-center text-xs text-slate-500" role="status">
          Reading which managed devices are in each group… This runs once; the result is kept until you refresh.
        </div>
      )}
      {note && (
        <div
          className="rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-200"
          role="status"
        >
          {note}
        </div>
      )}

      {reach && (
        <div className="overflow-hidden rounded-lg border border-ink-700">
          <table className="w-full text-left text-xs">
            <thead className="bg-ink-900 text-[10px] uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-3 py-2 font-medium">Policy</th>
                <th className="px-3 py-2 font-medium">Type</th>
                <th className="px-3 py-2 text-right font-medium" title="Include / exclude groups">
                  Incl / Excl groups
                </th>
                <th
                  className="px-3 py-2 text-right font-medium"
                  title="Distinct Intune managed devices the policy lands on, and their share of the tenant's on this platform."
                >
                  Managed devices ▼
                </th>
                <th
                  className="px-3 py-2 text-right font-medium"
                  title={`Of those, the devices that have not checked in with Intune for more than ${reach.activeDays} days.`}
                >
                  Stale
                </th>
                <th className="px-3 py-2 font-medium">Notes</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const kind = KIND_STYLE[r.kind] ?? { label: r.kind, cls: "bg-slate-500/15 text-slate-400" };
                const notes = reachNotes(r);
                return (
                  <tr key={r.policyId} className="border-t border-ink-800">
                    <td className="px-3 py-2 font-medium text-slate-200">
                      <span className="inline-flex max-w-full items-center gap-1 align-middle">
                        <span className="min-w-0 break-words">{r.policyName}</span>
                        <PortalLink url={r.portalUrl} name={r.policyName} compact />
                      </span>
                    </td>
                    <td className="px-3 py-2">
                      <span className={`rounded px-1.5 py-0.5 text-[9px] font-medium uppercase ${kind.cls}`}>
                        {kind.label}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums text-slate-400">
                      <span className="text-emerald-300">{r.includeGroups}</span>
                      {" / "}
                      <span className={r.excludeGroups > 0 ? "text-rose-300" : "text-slate-600"}>
                        {r.excludeGroups}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      <div className="ml-auto flex w-28 flex-col items-end gap-1">
                        <span className="whitespace-nowrap">
                          <span className={r.active + r.stale > 0 ? "font-medium text-slate-100" : "text-slate-600"}>
                            {(r.active + r.stale).toLocaleString()}
                          </span>
                          {r.share !== undefined && <span className="text-slate-500"> · {formatShare(r.share)}</span>}
                        </span>
                        {r.share !== undefined && (
                          <span className="h-1 w-full overflow-hidden rounded-full bg-ink-800" aria-hidden>
                            <span
                              className="block h-full rounded-full bg-slate-400"
                              style={{ width: `${Math.min(100, r.share * 100)}%` }}
                            />
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      <span className={r.stale > 0 ? "text-amber-300/80" : "text-slate-600"}>
                        {r.stale.toLocaleString()}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-[11px] text-slate-500">{notes.join(" · ")}</td>
                  </tr>
                );
              })}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-3 py-6 text-center text-slate-500">
                    {search ? `No policies match “${search}”.` : "No assigned policies for this platform."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      <p className="mt-3 text-[11px] leading-snug text-slate-500">
        A device in several of a policy's groups counts once, and a device in any of its exclude groups not at all,
        since Intune's exclusion wins. Only devices on this platform count, and before Assignment Filters, so a filtered
        assignment can reach fewer. User groups reach their users' devices, which are not counted; the Notes column says
        when a policy has them.
      </p>
    </div>
  );
}
