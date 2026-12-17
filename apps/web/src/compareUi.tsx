import type { ReactNode } from "react";
import { COMPARE_SCOPE_LABEL, type CompareScope } from "@intune-preflight/engine";

// The pieces the two full-window comparisons share -- Open Intune Baseline and
// Snapshots -- so they look and read the same: one table style, one status
// palette (compareStyles.ts), one heading, one close button.

export function SectionHeading({ title, note, children }: { title: string; note?: string; children?: ReactNode }) {
  return (
    <div className="flex items-center gap-3 border-b border-ink-800 pb-1.5 pt-4">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-300">{title}</h3>
      {note && <span className="text-[11px] text-slate-500">{note}</span>}
      {children && <div className="ml-auto">{children}</div>}
    </div>
  );
}

export function SearchBox({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <input
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder="Search settings"
      className="w-56 rounded-md border border-ink-700 bg-ink-800 px-2 py-1 text-xs text-slate-200 placeholder:text-slate-500"
    />
  );
}

/** One filter in the row of status filters. */
export function FilterChip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      className={`rounded px-2 py-1 text-[11px] ${
        active ? "bg-sky-500/15 text-sky-300" : "bg-ink-800 text-slate-400 hover:text-slate-200"
      }`}
    >
      {children}
    </button>
  );
}

export function CloseButton({ onClose }: { onClose: () => void }) {
  return (
    <button
      onClick={onClose}
      className="rounded-md border border-ink-700 bg-ink-800 px-2.5 py-1 text-xs text-slate-300 hover:bg-ink-700"
    >
      Close
    </button>
  );
}

export function ExportButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="rounded-md border border-ink-700 bg-ink-800 px-2.5 py-1 text-xs text-slate-200 hover:bg-ink-700"
    >
      Export to Excel
    </button>
  );
}

/** A two-way (or more) switch in the toolbar, as OIB's Migrate / Audit. */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string; title?: string; disabled?: boolean }[];
  label: string;
}) {
  return (
    <div
      className="flex items-center rounded-md border border-ink-700 bg-ink-800 p-0.5"
      role="group"
      aria-label={label}
    >
      {options.map((o) => (
        <button
          key={o.value}
          onClick={() => onChange(o.value)}
          aria-pressed={value === o.value}
          disabled={o.disabled}
          title={o.title}
          className={`rounded px-2.5 py-1 text-xs font-medium ${
            value === o.value ? "bg-sky-500/15 text-sky-300" : "text-slate-400 hover:text-slate-200"
          } disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:text-slate-400`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/**
 * The scope every compare offers, first in its toolbar so it sits in the same
 * place on every compare screen. See compareScope.ts in the engine.
 */
export function ScopeSwitch({
  value,
  onChange,
  loadedUnavailable,
}: {
  value: CompareScope;
  onChange: (v: CompareScope) => void;
  /** Why the cockpit's policy set can't be used now, if it can't. */
  loadedUnavailable?: string;
}) {
  return (
    <Segmented
      label="Scope"
      value={value}
      onChange={onChange}
      options={[
        {
          value: "loaded",
          label: COMPARE_SCOPE_LABEL.loaded,
          title:
            loadedUnavailable ??
            "The policies the cockpit's simulation applies to the endpoint set up there: its groups, filters, Autopilot and waitlist. Excluded policies are out.",
          disabled: Boolean(loadedUnavailable),
        },
        {
          value: "tenant",
          label: COMPARE_SCOPE_LABEL.tenant,
          title: "Every configured policy for the platform, assigned or not, whatever any endpoint gets",
        },
      ]}
    />
  );
}

/** The line under a compare's headline that says what was compared. */
export function ScopeNote({ scope, children }: { scope: CompareScope; children: ReactNode }) {
  return (
    <p className="text-[11px] leading-relaxed text-slate-400">
      <span className="font-medium text-slate-300">{COMPARE_SCOPE_LABEL[scope]}:</span> {children}
    </p>
  );
}
