import { useEffect, useState } from "react";
import { SNAPSHOT_MASKED_ITEMS, type SnapshotEndpoint } from "@intune-preflight/engine";
import { homeApi, type TenantSnapshotSource } from "./api.ts";
import { saveDownload } from "./download.ts";
import { buildSnapshotDownload } from "./snapshotSession.ts";

/**
 * Says plainly what a snapshot file holds before anything downloads, then
 * saves it. The tenant is fetched when the dialog opens rather than on the
 * click, so the click can build the file and start the download in its own
 * task (download.ts explains why iOS needs that).
 */
export function SnapshotSaveDialog({ endpoint, onClose }: { endpoint: SnapshotEndpoint; onClose: () => void }) {
  const [source, setSource] = useState<TenantSnapshotSource | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [unmasked, setUnmasked] = useState(false);

  useEffect(() => {
    let live = true;
    homeApi
      .snapshotSource()
      .then((s) => live && setSource(s))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const save = () => {
    if (!source) return;
    const { download, fileName } = buildSnapshotDownload({
      source,
      endpoint,
      unmasked,
      appVersion: __APP_VERSION__,
      now: new Date(),
    });
    saveDownload(download, fileName);
    onClose();
  };

  const groups = endpoint.groupIds.length;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="snapshot-save-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-lg border border-violet-400/40 bg-ink-900 p-4 text-left shadow-2xl"
      >
        <h2 id="snapshot-save-title" className="text-sm font-semibold text-slate-100">
          Save a snapshot
        </h2>
        <p className="mt-2 text-xs leading-relaxed text-slate-300">
          This file contains your tenant’s Intune configuration: every policy and its settings, assignments, group names
          and dynamic rules, Assignment Filters, Autopilot profiles and apps, plus the endpoint set up in Preflight now
          ({endpoint.platform}, {groups} group{groups === 1 ? "" : "s"}). Treat it like an export from the admin center.
        </p>
        <p className="mt-2 text-xs leading-relaxed text-slate-300">
          It is saved to this computer only. Nothing is uploaded.
          {source?.mode === "demo" && " The file is marked as the sample tenant's."}
          {source?.mode === "connected" && source.tenantId && (
            <>
              {" "}
              The file names the tenant by its ID, <span className="font-mono text-slate-200">{source.tenantId}</span>,
              so Intune Preflight can tell whether a file is from this tenant when you open it.
            </>
          )}
        </p>
        <div className="mt-3 rounded-md border border-ink-700 bg-ink-800/50 p-2.5">
          <p className="text-[11px] font-medium text-slate-300">Masked unless you include everything:</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[11px] leading-snug text-slate-400">
            {SNAPSHOT_MASKED_ITEMS.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
          <label className="mt-2 flex items-start gap-2 text-xs text-slate-200">
            <input
              type="checkbox"
              checked={unmasked}
              onChange={(e) => setUnmasked(e.target.checked)}
              className="mt-0.5"
            />
            <span>
              <span className="font-medium">Include everything (unmasked)</span>
              <span className="block text-[11px] text-slate-400">
                Adds the full text of every platform script. Anyone you give the file to can read them.
              </span>
            </span>
          </label>
        </div>
        {error && <p className="mt-2 text-[11px] text-red-300">Couldn’t read the tenant: {error}</p>}
        <div className="mt-3 flex justify-end gap-2">
          <button
            onClick={onClose}
            className="rounded-md border border-ink-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-ink-800"
          >
            Cancel
          </button>
          <button
            autoFocus
            onClick={save}
            disabled={!source}
            className="rounded-md border border-violet-400/50 bg-violet-500/15 px-3 py-1.5 text-xs font-medium text-violet-200 hover:bg-violet-500/25 disabled:cursor-wait disabled:opacity-50"
          >
            {source ? "Save snapshot" : "Reading tenant…"}
          </button>
        </div>
      </div>
    </div>
  );
}
