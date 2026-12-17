import { useEffect, useState } from "react";

export interface FilterOption {
  id: string;
  name: string;
  type: "include" | "exclude";
}

/**
 * The Manifest's "Device filters ▾" menu: which Assignment Filters the
 * simulated device matches. One checkbox per filter in play on the platform;
 * the button says how many are matched. Same popover as ExportMenu and
 * SnapshotMenu: a fixed click-away backdrop and Escape to close. The menu stays
 * open while boxes are ticked, so several can be set at once.
 */
export function DeviceFilterMenu({
  filters,
  matched,
  onToggle,
  onClear,
}: {
  filters: FilterOption[];
  matched: ReadonlySet<string>;
  onToggle: (id: string) => void;
  onClear: () => void;
}) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const on = filters.filter((f) => matched.has(f.id)).length;

  return (
    <div className="relative shrink-0">
      <button
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        title="Simulate a device that matches Assignment Filters, and watch every group recompute. None (default) = the broadest view, matching no filter."
        className={`flex items-center gap-1.5 rounded px-2 py-0.5 text-xs transition-colors ${
          on > 0 || open
            ? "bg-violet-500/20 text-violet-200 ring-1 ring-violet-400/50"
            : "text-slate-400 hover:bg-ink-800 hover:text-slate-200"
        }`}
      >
        <span aria-hidden>⛃</span>
        <span>Device filters: {on === 0 ? "None" : `${on} matched`}</span>
        <span aria-hidden className="text-[10px]">
          ▾
        </span>
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
          <div
            role="menu"
            aria-label="Device filters"
            className="absolute right-0 top-full z-40 mt-1 w-80 max-w-[calc(100vw-1rem)] rounded-lg border border-ink-700 bg-ink-900 p-1 shadow-2xl"
          >
            <p className="px-2 pb-1 pt-1.5 text-[10px] leading-snug text-slate-500">
              Tick the filters the simulated device matches. Every group recomputes, and policies a filter drops show
              struck through as Filtered.
            </p>
            <div className="max-h-72 overflow-y-auto">
              {filters.map((f) => (
                <label
                  key={f.id}
                  role="menuitemcheckbox"
                  aria-checked={matched.has(f.id)}
                  className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 hover:bg-ink-800"
                >
                  <input
                    type="checkbox"
                    checked={matched.has(f.id)}
                    onChange={() => onToggle(f.id)}
                    className="shrink-0 accent-violet-400"
                  />
                  <span className="min-w-0 flex-1 truncate text-xs text-slate-200" title={f.name}>
                    {f.name}
                  </span>
                  <span
                    className={`shrink-0 rounded px-1 text-[9px] uppercase ${
                      f.type === "include" ? "bg-emerald-500/10 text-emerald-300" : "bg-rose-500/10 text-rose-300"
                    }`}
                    title={
                      f.type === "include"
                        ? "Used as an include filter: the policy applies only to matching devices"
                        : "Used as an exclude filter: matching devices are left out"
                    }
                  >
                    {f.type}
                  </span>
                </label>
              ))}
            </div>
            {on > 0 && (
              <button
                onClick={onClear}
                className="mt-1 block w-full rounded border-t border-ink-800 px-2 py-1.5 text-left text-[11px] text-slate-400 hover:bg-ink-800 hover:text-slate-200"
              >
                Match none
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
