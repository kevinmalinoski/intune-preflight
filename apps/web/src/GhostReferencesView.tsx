import { useContext, useState } from "react";
import type { GhostGroup, GhostReference, GhostReport, PolicyKind } from "@intune-preflight/shared";
import { KIND_STYLE } from "./manifestRow.ts";
import { PortalDemoContext } from "./portalDemo.ts";
import { PortalLink } from "./PortalLink.tsx";

const PLATFORM_LABEL: Record<string, string> = {
  windows: "Windows",
  macos: "macOS",
  ios: "iOS",
  android: "Android",
  all: "All platforms",
};

/** Autopilot profiles have no confirmed address, so the row says where to look instead of guessing one. */
const whereToFind = (r: GhostReference) =>
  r.objectType !== "autopilot"
    ? "No direct link for this type. Search for it by name in Intune."
    : r.kind === "Autopilot device preparation"
      ? "In Intune: Devices › Enrollment › Device preparation policies"
      : "In Intune: Devices › Enrollment › Deployment profiles";

const kindLabel = (r: GhostReference) =>
  r.objectType === "policy" ? (KIND_STYLE[r.kind as PolicyKind]?.label ?? r.kind) : r.kind;

function CopyId({ id }: { id: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() =>
        void navigator.clipboard.writeText(id).then(
          () => setCopied(true),
          () => {}
        )
      }
      onBlur={() => setCopied(false)}
      aria-label={`Copy group ID ${id}`}
      className="rounded border border-ink-700 px-1.5 py-0.5 text-[10px] text-slate-400 hover:bg-ink-800 hover:text-slate-200"
    >
      {copied ? "Copied" : "Copy ID"}
    </button>
  );
}

function GhostCard({ ghost }: { ghost: GhostGroup }) {
  const deleted = ghost.status === "deleted";
  // The sample tenant, or a file that doesn't name its tenant: links go nowhere useful.
  const linksOff = Boolean(useContext(PortalDemoContext));
  return (
    <section className="mb-3 overflow-hidden rounded-lg border border-ink-700">
      <div className="flex flex-wrap items-center gap-2 bg-ink-900 px-3 py-2">
        <span
          className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
            deleted ? "bg-rose-500/15 text-rose-300" : "bg-amber-500/15 text-amber-300"
          }`}
        >
          {deleted ? "Deleted" : "Not confirmed"}
        </span>
        <span className="break-all font-mono text-xs text-slate-200">{ghost.groupId}</span>
        <CopyId id={ghost.groupId} />
        <span className="ml-auto text-[11px] text-slate-500">
          {ghost.references.length} reference{ghost.references.length === 1 ? "" : "s"}
        </span>
      </div>
      {!deleted && (
        <p className="border-t border-ink-800 px-3 py-2 text-[11px] text-amber-200">
          Preflight couldn't confirm this group is gone, so it may still exist. Look up the ID in Entra before removing
          anything.
        </p>
      )}
      <table className="w-full table-fixed text-left text-xs">
        <thead className="text-[10px] uppercase tracking-wide text-slate-500">
          <tr className="border-t border-ink-800">
            <th className="w-1/2 px-3 py-2 font-medium">Referenced by</th>
            <th className="px-3 py-2 font-medium">Type</th>
            <th className="px-3 py-2 font-medium">Platform</th>
            <th className="px-3 py-2 font-medium">Used as</th>
          </tr>
        </thead>
        <tbody>
          {ghost.references.map((r, i) => (
            <tr key={`${r.objectId}:${r.usage}:${i}`} className="border-t border-ink-800">
              <td className="px-3 py-2 font-medium text-slate-200">
                <span className="inline-flex max-w-full items-center gap-1 align-middle">
                  {r.portalUrl && !linksOff ? (
                    <a
                      href={r.portalUrl}
                      target="_blank"
                      rel="noreferrer"
                      title="Open in Intune ↗"
                      className="min-w-0 break-words hover:text-sky-300 hover:underline"
                    >
                      {r.objectName}
                    </a>
                  ) : (
                    <span className="min-w-0 break-words">{r.objectName}</span>
                  )}
                  <PortalLink url={r.portalUrl} name={r.objectName} compact />
                </span>
                {!r.portalUrl && !linksOff && (
                  <div className="text-[10px] font-normal text-slate-500">{whereToFind(r)}</div>
                )}
              </td>
              <td className="px-3 py-2 text-slate-400">{kindLabel(r)}</td>
              <td className="px-3 py-2 text-slate-400">{PLATFORM_LABEL[r.platform ?? ""] ?? "Other"}</td>
              <td className="px-3 py-2 text-slate-300">{r.usage}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/** Groups that are gone but still referenced, each with the objects to fix. */
export function GhostReferencesView({ report }: { report: GhostReport }) {
  return (
    <div className="px-4 py-3">
      <p className="mb-3 max-w-3xl text-[11px] leading-snug text-slate-400">
        Groups that are still assigned somewhere but no longer exist in Entra, across every platform. To clear one, open
        each item below, remove the group and save. For assignments that is Properties › Assignments; a “Device group”
        is a setting in the Autopilot policy itself. Then refresh Preflight.
      </p>
      {report.gaps.map((gap) => (
        <div
          key={gap}
          role="status"
          className="mb-3 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-200"
        >
          {gap}
        </div>
      ))}
      {report.groups.map((g) => (
        <GhostCard key={g.groupId} ghost={g} />
      ))}
      {report.groups.length === 0 && (
        <div className="rounded-lg border border-ink-700 px-3 py-6 text-center text-xs text-slate-500">
          No ghost references found in what was loaded.
        </div>
      )}
      <p className="mt-3 max-w-3xl text-[11px] leading-snug text-slate-500">
        Checks the policies, platform scripts, update profiles, apps and Autopilot profiles Preflight loads. Scripts and
        Autopilot need their optional Graph permissions. Remediations, enrollment status pages, app protection and app
        configuration policies are not read, so a reference there will not show up here.
      </p>
    </div>
  );
}
