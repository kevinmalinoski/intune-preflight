import { useContext, useEffect, useState } from "react";
import { SnapshotMenuContext } from "./snapshotSession.ts";

/**
 * The "Snapshots ▾" menu: save the tenant to a file, or open one.
 *
 * It lives only in the full merged baseline panel (the one "Open ↗" opens),
 * beside Export. Its own menu rather than items inside Export, because a
 * snapshot is the whole tenant, not an export of the view. The actions come
 * from App through SnapshotMenuContext; with none -- no provider, or the
 * compact layout, where snapshots are not offered -- nothing renders.
 *
 * Same popover as ExportMenu: a fixed click-away backdrop and Escape to close.
 */
export function SnapshotMenu({ className = "" }: { className?: string }) {
  const actions = useContext(SnapshotMenuContext);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  if (!actions) return null;
  const { save: onSave, open: onOpen, canSave, connectUrl } = actions;

  const item = (label: string, hint: string, run: () => void) => (
    <button
      role="menuitem"
      onClick={() => {
        setOpen(false);
        run();
      }}
      className="block w-full rounded px-2 py-3 text-left hover:bg-ink-800 lg:py-1.5"
    >
      <span className="block text-xs text-slate-200">{label}</span>
      <span className="block text-[10px] leading-snug text-slate-500">{hint}</span>
    </button>
  );

  return (
    <div className={`relative shrink-0 ${className}`}>
      <button
        onClick={() => setOpen((o) => !o)}
        aria-haspopup={connectUrl ? "dialog" : "menu"}
        aria-expanded={open}
        title={
          connectUrl
            ? "Snapshots need your own tenant"
            : "Save this tenant to a snapshot file, or open one to compare or review"
        }
        className={`flex h-8 items-center gap-1.5 rounded-md border px-2 text-xs font-medium transition-colors sm:px-3 ${
          connectUrl
            ? "border-ink-700 text-slate-500 hover:bg-ink-800"
            : open
              ? "border-violet-400/50 bg-violet-500/10 text-violet-200"
              : "border-ink-700 text-slate-300 hover:bg-ink-800"
        }`}
      >
        <span aria-hidden>📄</span>
        <span>Snapshots</span>
        <span aria-hidden className="text-[10px]">
          ▾
        </span>
      </button>
      {open && connectUrl && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
          <div
            role="dialog"
            aria-label="Snapshots need your own tenant"
            className="absolute right-0 top-full z-40 mt-1 w-72 max-w-[calc(100vw-1rem)] rounded-lg border border-ink-700 bg-ink-900 p-3 text-left shadow-2xl"
          >
            <div className="text-xs font-semibold text-slate-100">Snapshots aren’t available in the demo</div>
            <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
              With your own tenant you can save its configuration to a file, then check it for changes or compare
              another tenant against it.
            </p>
            <a
              href={connectUrl}
              className="mt-2.5 block rounded-md border border-emerald-400/50 bg-emerald-500/15 px-2.5 py-1.5 text-center text-xs font-medium text-emerald-200 hover:bg-emerald-500/25"
            >
              Connect your tenant
            </a>
          </div>
        </>
      )}
      {open && !connectUrl && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
          <div
            role="menu"
            aria-label="Snapshots"
            className="absolute right-0 top-full z-40 mt-1 w-64 max-w-[calc(100vw-1rem)] rounded-lg border border-ink-700 bg-ink-900 p-1 shadow-2xl"
          >
            {canSave && item("Save snapshot…", "This tenant and the endpoint set up now, to a file", onSave)}
            {item("Open a snapshot…", "Compare with this tenant, or review another tenant", onOpen)}
          </div>
        </>
      )}
    </div>
  );
}
