import { savedAt, tenantName, type SnapshotMode } from "./snapshotSession.ts";

/**
 * Says which snapshot mode the app is in, for as long as it is in it. Violet,
 * a colour no other banner uses, so it is never mistaken for the demo's amber.
 */
export function SnapshotBanner({
  mode,
  onClose,
  onShowCompare,
}: {
  mode: SnapshotMode;
  onClose: () => void;
  /** Back to the compare screen. */
  onShowCompare: () => void;
}) {
  const { snapshot } = mode;
  const id = snapshot.source.tenantId;
  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b border-violet-400/30 bg-violet-500/10 px-4 py-1.5 text-[11px] text-violet-200"
    >
      {mode.kind === "review" ? (
        <span>
          <span aria-hidden>📄 </span>
          <span className="font-medium">
            Reviewing <span title={id ?? undefined}>{tenantName(snapshot)}</span>
          </span>{" "}
          from a snapshot file saved {savedAt(snapshot)}. Read-only, from a file: nothing is read from Intune.
          {mode.match === "unknown" && " This file doesn’t say which tenant it came from."}
          {mode.match === "same" && " This is an earlier state of your own tenant."}
        </span>
      ) : (
        <span>
          <span aria-hidden>⇄ </span>
          <span className="font-medium">Reference snapshot {mode.fileName} open</span>, saved {savedAt(snapshot)} from{" "}
          {mode.match === "same" ? "this tenant" : <span title={id ?? undefined}>{tenantName(snapshot)}</span>}.
        </span>
      )}
      <span className="flex gap-2">
        <button
          onClick={onShowCompare}
          className="rounded border border-violet-400/50 px-2 py-0.5 font-medium hover:bg-violet-500/20"
        >
          {mode.kind === "review" ? "Back to the health check" : "Show health check"}
        </button>
        <button onClick={onClose} className="rounded border border-ink-700 px-2 py-0.5 hover:bg-ink-800">
          Close file
        </button>
      </span>
    </div>
  );
}
