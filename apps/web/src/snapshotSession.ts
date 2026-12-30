/**
 * Snapshots in the web app: which mode a file opens in, and building the file
 * to save. Kept apart from the components so it can be tested without a DOM.
 *
 * Every file opens in COMPARE mode: the live tenant stays on screen and the
 * snapshot compare screen opens over it. A file from the tenant the app has
 * loaded opens on what changed for the file's endpoint; any other file --
 * another tenant's, or one that doesn't say whose it is -- on setting
 * coverage. From there, REVIEW makes the file the data source, read-only,
 * to browse it as it was saved.
 *
 * Only tenant ids decide "same tenant". A file is never treated as this
 * tenant's on a guess, because restoring its endpoint restores group ids,
 * which mean nothing in another tenant.
 */
import { createContext } from "react";
import {
  DEMO_TENANT_ID,
  createSnapshot,
  parseSnapshot,
  snapshotFileName,
  snapshotTenantMatch,
  snapshotToJson,
  type Snapshot,
  type SnapshotEndpoint,
} from "@intune-preflight/engine";
import type { TenantSnapshotSource } from "./api.ts";
import type { Download } from "./download.ts";

/** Whose the file is, against the tenant loaded now. */
export type SnapshotMatch = "same" | "different" | "unknown";

export type SnapshotMode =
  /** The live tenant stays on screen; the file is compared with it. */
  | { kind: "compare"; snapshot: Snapshot; fileName: string; match: SnapshotMatch }
  /** The file is the data source, read-only, browsed from the compare screen. */
  | { kind: "review"; snapshot: Snapshot; fileName: string; match: SnapshotMatch };

export type OpenResult = { mode: SnapshotMode } | { error: string };

/** Reads a snapshot file's text and decides the mode against the loaded (home) tenant. */
export function openSnapshot(text: string, fileName: string, homeTenantId: string | undefined): OpenResult {
  const parsed = parseSnapshot(text);
  if ("error" in parsed) return parsed;
  const match = snapshotTenantMatch(parsed.snapshot, homeTenantId);
  return { mode: { kind: "compare", snapshot: parsed.snapshot, fileName, match } };
}

/** "72f988bf-…" style short form of a tenant id, for a banner. The full id is in the title. */
export function shortTenantId(tenantId: string | undefined): string | undefined {
  return tenantId ? `${tenantId.slice(0, 8)}…` : undefined;
}

/** How the banner and menus name a snapshot's tenant. Kevin: by its tenant id. */
export function tenantName(snapshot: Snapshot): string {
  if (snapshot.source.mode === "demo" || snapshot.source.tenantId === DEMO_TENANT_ID) return "the sample tenant";
  const short = shortTenantId(snapshot.source.tenantId);
  return short ? `tenant ${short}` : "an unidentified tenant";
}

/** The save date, in the viewer's locale. */
export function savedAt(snapshot: Snapshot): string {
  const at = new Date(snapshot.createdAt);
  return Number.isNaN(at.getTime())
    ? "an unknown date"
    : at.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/**
 * The file to save, built synchronously so it can be called straight from the
 * click (see download.ts on why a download must start in the click's own
 * task). The source is fetched earlier, when the dialog opens.
 */
export function buildSnapshotDownload(options: {
  source: TenantSnapshotSource;
  endpoint: SnapshotEndpoint;
  unmasked: boolean;
  appVersion: string;
  now: Date;
}): { download: Download; fileName: string } {
  const { source, endpoint, unmasked, appVersion, now } = options;
  const snapshot = createSnapshot({
    tenant: source.tenant,
    endpoint,
    source: {
      mode: source.mode,
      ...(source.tenantId ? { tenantId: source.tenantId } : {}),
      ...(source.tenant.loadedAt ? { loadedAt: source.tenant.loadedAt } : {}),
    },
    appVersion,
    createdAt: now.toISOString(),
    unmasked,
  });
  const short = snapshot.source.tenantId?.slice(0, 8);
  const label = snapshot.source.mode === "demo" ? "demo-tenant" : short ? `tenant-${short}` : "tenant";
  return {
    download: { kind: "text", text: snapshotToJson(snapshot), mime: "application/json" },
    fileName: snapshotFileName(snapshot, label),
  };
}

/** A fresh endpoint, for a save made before the simulator has reported one. */
export const EMPTY_ENDPOINT: SnapshotEndpoint = {
  platform: "windows",
  groupIds: [],
  deviceFilterIds: [],
  unassignedPolicyIds: [],
  isAutopilotDevice: false,
  groupTag: "",
};

/**
 * What the Snapshots menu does, provided by App (which owns the mode) to the
 * menu inside the merged baseline area. `canSave` is false while reviewing a
 * file: the tenant on screen came from one already.
 */
export interface SnapshotMenuActions {
  save: () => void;
  open: () => void;
  canSave: boolean;
  /** Set in the public demo, where snapshots are off: the menu explains, and links here. */
  connectUrl?: string;
}
export const SnapshotMenuContext = createContext<SnapshotMenuActions | null>(null);
