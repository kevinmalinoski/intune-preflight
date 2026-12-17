import { useMemo, useState } from "react";
import {
  LANDING_SEVERITIES,
  LANDING_SEVERITY_LABEL,
  type LandingFinding,
  type LandingReport,
  type LandingUnavailable,
  type Platform,
} from "@intune-preflight/shared";
import { PortalLink } from "./PortalLink.tsx";
import { SeverityPill } from "./LandingBadges.tsx";
import {
  filterFindings,
  formatReadAt,
  formatShare,
  LANDING_LEGEND,
  NO_LANDING_FILTER,
  SEVERITY_STYLE,
  severityCounts,
  stateParts,
  subjectLabel,
  type LandingFilter,
  type LandingKindFilter,
} from "./landingView.ts";

const PLATFORM_LABEL: Record<Platform, string> = {
  windows: "Windows",
  macos: "macOS",
  ios: "iOS",
  android: "Android",
  other: "Other",
};

const KINDS: { value: LandingKindFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "policies", label: "Policies" },
  { value: "apps", label: "Apps" },
  { value: "scripts", label: "Scripts" },
];

function Unavailable({ what, unavailable }: { what: string; unavailable: LandingUnavailable }) {
  return (
    <div className="rounded-lg border border-ink-700 bg-ink-950/60 p-3 text-xs text-slate-300">
      <div className="font-semibold text-slate-100">
        {unavailable.reason === "permission" ? `${what} status needs a permission` : `${what} status couldn’t be read`}
      </div>
      <p className="mt-1 break-words leading-relaxed">{unavailable.detail}</p>
      <p className="mt-1 leading-relaxed text-slate-400">The rest of Preflight is unaffected.</p>
    </div>
  );
}

function FindingRow({ f }: { f: LandingFinding }) {
  const [open, setOpen] = useState(false);
  const parts = stateParts(f);
  const hasErrors = (f.errors?.length ?? 0) > 0;
  const subject = subjectLabel(f);
  return (
    <li className="border-b border-ink-800 px-4 py-3">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1.5">
        <SeverityPill severity={f.severity} />
        <div className="min-w-0 flex-1 basis-64">
          <div className="flex items-center gap-1.5">
            <span className="text-[10px] uppercase tracking-wide text-slate-500">{subject}</span>
            <span className="text-[10px] text-slate-600">·</span>
            <span className="text-[10px] text-slate-500">{PLATFORM_LABEL[f.platform]}</span>
          </div>
          <div className="break-words text-sm font-medium text-slate-100">{f.name}</div>
          {f.kind !== "app" && f.kind !== "script" && (
            <div className="mt-0.5 flex min-w-0 items-center gap-1 text-[11px] text-slate-400">
              {/* A whole-profile row is already named after its profile. Apps and scripts get the line below. */}
              <span className="truncate">
                {f.kind === "setting" ? `in ${f.source.name}` : null}
                {f.source.typeLabel ? (
                  <span className="text-slate-500">
                    {f.kind === "setting" ? " · " : ""}
                    {f.source.typeLabel}
                  </span>
                ) : null}
              </span>
              <PortalLink url={f.source.portalUrl} name={f.source.name} compact />
            </div>
          )}
          {(f.kind === "app" || f.kind === "script") && (
            <div className="mt-0.5 flex min-w-0 items-center gap-1 text-[11px] text-slate-400">
              <span className="truncate">{f.source.typeLabel ?? "App"}</span>
              <PortalLink url={f.source.portalUrl} name={f.source.name} compact />
            </div>
          )}
        </div>
        <div className="w-full shrink-0 sm:w-56">
          <div className="flex items-baseline justify-between gap-2 text-[11px] text-slate-400">
            <span>
              <span className="font-semibold text-slate-100">{f.failing}</span> of {f.targeted} devices
            </span>
            <span className="font-semibold text-slate-200">{formatShare(f.share)}</span>
          </div>
          <div className="mt-1 h-1.5 overflow-hidden rounded bg-ink-800" aria-hidden>
            <div
              className={`h-full ${SEVERITY_STYLE[f.severity].bar}`}
              style={{ width: `${Math.max(2, Math.min(100, f.share * 100))}%` }}
            />
          </div>
          <div className="mt-1 flex flex-wrap gap-x-2 gap-y-0.5 text-[10px]">
            {parts.map((p) => (
              <span key={p.label} className={p.tone === "bad" ? "text-slate-300" : "text-slate-500"}>
                {p.label} {p.value}
              </span>
            ))}
            {(f.kind === "setting" || f.kind === "profile") &&
              f.category !== "compliance" &&
              f.pending === undefined && (
                <span className="text-slate-600" title="Intune's per-profile report could not be read">
                  In progress not reported
                </span>
              )}
          </div>
        </div>
      </div>
      {hasErrors && (
        <div className="mt-2">
          <button
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            className="text-[11px] text-sky-300 hover:text-sky-200"
          >
            {open ? "▾" : "▸"} Intune’s error {f.errors!.length === 1 ? "code" : `codes (${f.errors!.length})`}
          </button>
          {open && (
            <ul className="mt-1.5 space-y-1 rounded-md border border-ink-800 bg-ink-950/50 p-2 text-[11px]">
              {f.errors!.map((e, i) => (
                <li key={i} className="flex flex-wrap gap-x-2">
                  <code className="text-amber-200">{e.code ?? "no code"}</code>
                  <span className="min-w-0 flex-1 text-slate-300">{e.text ?? "Intune gave no description."}</span>
                  <span className="text-slate-500">
                    {e.devices} device{e.devices === 1 ? "" : "s"}
                  </span>
                </li>
              ))}
              {f.errorsPartial && (
                <li className="text-slate-500">
                  Counted from the first failed devices Intune listed, not all of them.
                </li>
              )}
            </ul>
          )}
        </div>
      )}
    </li>
  );
}

/**
 * The Landing view: Intune's own status for the policies, apps and scripts
 * that fail on the devices they target, worst first. It lives inside the
 * Assignment Manifest, behind its Groups | Landing switch, and takes the
 * Manifest's platform rather than having a platform filter of its own.
 */
export function LandingView({
  report,
  error,
  platform,
  focus,
  onClearFocus,
}: {
  report: LandingReport | null;
  error: string | null;
  platform: Platform;
  /** Show only this policy's findings: set by a badge in a group's expanded list. */
  focus?: { id: string; name: string } | null;
  onClearFocus?: () => void;
}) {
  const [filter, setFilter] = useState<Omit<LandingFilter, "platform">>(NO_LANDING_FILTER);
  const [legend, setLegend] = useState(false);

  const forPlatform = useMemo(
    () => filterFindings(report?.findings ?? [], { ...NO_LANDING_FILTER, platform }),
    [report, platform]
  );
  const focused = useMemo(
    () => (focus ? forPlatform.filter((f) => f.source.id === focus.id) : forPlatform),
    [forPlatform, focus]
  );
  const shown = useMemo(() => filterFindings(focused, { ...filter, platform: "all" }), [focused, filter]);
  // Counts for the severity chips follow the other filters, so a chip says how
  // many it would show.
  const counts = useMemo(
    () => severityCounts(filterFindings(focused, { ...filter, platform: "all", severities: [] })),
    [focused, filter]
  );

  if (error) {
    return (
      <div className="px-4 py-6 text-sm text-red-300">
        Couldn’t read Intune’s status reports: <span className="break-words">{error}</span>
        <p className="mt-1 text-xs text-slate-400">The rest of the Manifest is unaffected.</p>
      </div>
    );
  }
  if (!report) {
    return (
      <div className="flex items-center gap-3 px-4 py-6 text-xs text-slate-500">
        <span
          className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-ink-700 border-t-sky-400"
          aria-hidden
        />
        Reading Intune’s status reports… On a large tenant this can take a minute, because Intune is asked separately
        about each profile, policy, app and script that has failures.
      </div>
    );
  }

  const readAt = formatReadAt(report.readAt);
  // Each part of the report can be refused on its own; the rest still shows.
  const unavailable = (
    [
      ["Configuration profile", report.profiles],
      ["Compliance policy", report.compliance],
      ["App install", report.apps],
      ["Platform script", report.scripts],
    ] as const
  ).flatMap(([what, part]) => ("unavailable" in part ? [{ what, unavailable: part.unavailable }] : []));
  const chip = (active: boolean) =>
    `rounded-md border px-2 py-1 text-[11px] transition-colors ${
      active ? "border-sky-400/50 bg-sky-500/10 text-sky-300" : "border-ink-700 text-slate-400 hover:bg-ink-800"
    }`;

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 border-b border-ink-800 px-4 py-2">
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Severity">
          {LANDING_SEVERITIES.map((s) => (
            <button
              key={s}
              aria-pressed={filter.severities.includes(s)}
              onClick={() =>
                setFilter((f) => ({
                  ...f,
                  severities: f.severities.includes(s) ? f.severities.filter((x) => x !== s) : [...f.severities, s],
                }))
              }
              className={chip(filter.severities.includes(s))}
            >
              {LANDING_SEVERITY_LABEL[s]} <span className="text-slate-500">{counts[s]}</span>
            </button>
          ))}
        </div>
        <span className="hidden h-4 w-px bg-ink-700 sm:block" aria-hidden />
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Kind">
          {KINDS.map((k) => (
            <button
              key={k.value}
              aria-pressed={filter.kind === k.value}
              onClick={() => setFilter((f) => ({ ...f, kind: k.value }))}
              className={chip(filter.kind === k.value)}
            >
              {k.label}
            </button>
          ))}
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
          {report.sample ? (
            <span className="rounded bg-amber-500/10 px-2 py-1 text-amber-300">Sample tenant · made-up counts</span>
          ) : readAt ? (
            <span className="rounded bg-ink-800 px-2 py-1" title="Intune refreshes its report data on its own schedule">
              Read from Intune {readAt}
            </span>
          ) : null}
          <button onClick={() => setLegend((l) => !l)} aria-expanded={legend} className="hover:text-slate-200">
            How this is worked out
          </button>
        </div>
      </div>

      {focus && (
        <div className="flex flex-wrap items-center gap-2 border-b border-ink-800 bg-sky-500/5 px-4 py-2 text-[11px] text-slate-300">
          <span>
            Only <span className="font-medium text-slate-100">{focus.name}</span>
          </span>
          <button onClick={onClearFocus} className="text-sky-300 hover:text-sky-200">
            Show everything
          </button>
        </div>
      )}

      {legend && (
        <div className="border-b border-ink-800 bg-ink-950/40 px-4 py-3 text-[11px] leading-relaxed text-slate-400">
          <p>
            <span className="text-slate-200">Share failing</span> is devices failing out of devices targeted, both as
            Intune reports them. Failing is Intune’s error and conflict count for a setting, profile or compliance
            policy, its failed count for an app, and its error count for a script. Targeted is every device Intune
            counts for it except not applicable. Devices in progress or pending are targeted but never counted as
            failing. Preflight adds the share and the band and nothing else: it never guesses a cause.
          </p>
          <p className="mt-2">
            <span className="text-slate-200">Not compliant is not a failure.</span> A device that doesn’t meet a
            compliance policy means the policy applied and did its job, so it is counted as targeted and shown on its
            own, never as failing. Only Intune’s error and conflict states count against a compliance policy.
          </p>
          <ul className="mt-2 grid gap-1 sm:grid-cols-2">
            {LANDING_LEGEND.map((l) => (
              <li key={l.severity} className="flex items-center gap-2">
                <SeverityPill severity={l.severity} />
                <span>{l.detail}</span>
              </li>
            ))}
          </ul>
          <p className="mt-2">
            Intune refreshes this report data on its own schedule, so a device that checked in moments ago may not be
            counted yet. Intune reports no pending count for platform scripts. In the group list, a dot after a group’s
            name counts the policies assigned directly to it that have problems; inherited ones are left out.
          </p>
        </div>
      )}

      {unavailable.length > 0 && (
        <div className="grid gap-2 px-4 pt-3 sm:grid-cols-2">
          {unavailable.map((u) => (
            <Unavailable key={u.what} what={u.what} unavailable={u.unavailable} />
          ))}
        </div>
      )}

      {shown.length > 0 ? (
        <ul>
          {shown.map((f) => (
            <FindingRow key={f.key} f={f} />
          ))}
        </ul>
      ) : (
        <div className="px-4 py-10 text-center text-xs text-slate-500">
          {report.findings.length === 0
            ? unavailable.length === 4
              ? "Nothing to show until Intune’s status reports can be read."
              : "Intune reports nothing failing on the devices it targets."
            : forPlatform.length === 0
              ? "Intune reports nothing failing on this platform."
              : "Nothing matches these filters."}
        </div>
      )}
    </div>
  );
}
