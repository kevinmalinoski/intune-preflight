/**
 * Snapshots: a tenant's loaded configuration saved to a local file, and the
 * comparison of two simulations of one endpoint ("then" from a file, "now"
 * from the live tenant or a second file).
 *
 * The file holds the engine's own INPUT (`TenantData`) rather than a computed
 * result, so any endpoint can be re-simulated against it later -- not only the
 * one it was saved with. This module is the only place that writes or reads
 * the format. See docs/design/v4-snapshots.md.
 *
 * Pure like the rest of the engine: no I/O, no clock (`createdAt` is passed
 * in), so all three builds produce byte-identical files from the same inputs.
 */
import type { IntunePolicy, Platform, SimulationApp, SimulationResult } from "@intune-preflight/shared";
import { tenantPortalUrl } from "@intune-preflight/shared";
import type { TenantData } from "./tenantData.js";

export const SNAPSHOT_FORMAT = "intune-preflight-snapshot";
/**
 * Bumped only when an existing field changes meaning or is removed. New
 * optional fields don't bump it; readers ignore fields they don't know.
 */
export const SNAPSHOT_FORMAT_VERSION = 1;
export const SNAPSHOT_EXTENSION = ".preflight.json";

/**
 * The tenant id the bundled sample tenant goes by in a snapshot. It has no
 * real one, and without one a demo file could never be recognised as the demo
 * tenant's own, so same-tenant compare would be unreachable in the demo. The
 * all-zero GUID is never issued to a real tenant.
 */
export const DEMO_TENANT_ID = "00000000-0000-0000-0000-000000000000";

/** The simulated endpoint as it was when the snapshot was saved. */
export interface SnapshotEndpoint {
  platform: Platform;
  /** The selected groups, after the simulator resolved Group Tag, Autopilot and nesting. */
  groupIds: string[];
  deviceFilterIds: string[];
  unassignedPolicyIds: string[];
  isAutopilotDevice: boolean;
  groupTag: string;
}

export interface SnapshotSource {
  mode: "connected" | "demo";
  /**
   * The tenant's id (a GUID, lowercased), when the build knows it. Always
   * saved: it is how the app tells this tenant's files from another's
   * (`snapshotTenantMatch`), and what the banner names a tenant by. Tenant ids
   * aren't secret; Entra publishes one for any domain.
   */
  tenantId?: string;
  /** When the tenant data was read from Graph (TenantData.loadedAt). */
  loadedAt?: string;
}

export interface Snapshot {
  format: typeof SNAPSHOT_FORMAT;
  formatVersion: number;
  createdAt: string;
  appVersion: string;
  source: SnapshotSource;
  endpoint: SnapshotEndpoint;
  /** Whether the file was saved with the default masking or with everything included. See SNAPSHOT_MASKED_ITEMS. */
  masking: "masked" | "unmasked";
  tenant: TenantData;
}

/**
 * What a default (masked) snapshot leaves out, and so what "include
 * everything" adds. Worded for the save dialog, which lists these as they are.
 * Keep it in step with `createSnapshot`.
 */
export const SNAPSHOT_MASKED_ITEMS: readonly string[] = [
  "Platform script contents (PowerShell and shell). A masked file keeps each script's line count and a fingerprint, so a changed script still shows as changed in a compare.",
];

/**
 * 64-bit FNV-1a over UTF-16 code units, as 16 hex digits. Not a security hash:
 * it only has to tell "this script changed" from "it didn't" in a compare, and
 * it has to run in both Node and the browser with no async crypto API.
 */
export function fingerprint(text: string): string {
  let h = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < text.length; i++) {
    h ^= BigInt(text.charCodeAt(i));
    h = (h * prime) & mask;
  }
  return h.toString(16).padStart(16, "0");
}

const SCRIPT_CONTENT_SUFFIX = ":scriptContent";

/**
 * A platform script's body, replaced by its line count and fingerprint. The
 * value still changes when the script does, so a compare still reports it.
 */
export function redactScriptContent(content: string): string {
  const lines = content.split(/\r?\n/).length;
  return `[script content not saved: ${lines} line${lines === 1 ? "" : "s"}, fingerprint ${fingerprint(content)}]`;
}

function redactPolicy(policy: IntunePolicy): IntunePolicy {
  if (policy.kind !== "platformScript") return policy;
  return {
    ...policy,
    settings: policy.settings.map((s) =>
      s.settingId.endsWith(SCRIPT_CONTENT_SUFFIX) ? { ...s, value: redactScriptContent(s.value) } : s
    ),
  };
}

/**
 * The tenant as a masked snapshot holds it: platform script bodies replaced by
 * their line count and fingerprint. Comparing a masked file with a live tenant
 * masks the live side the same way first, so an unchanged script reads as
 * unchanged and a changed one as two different fingerprints -- rather than
 * every script reading as changed, with its whole body on screen.
 */
export function maskTenantData(tenant: TenantData): TenantData {
  return { ...tenant, policies: tenant.policies.map(redactPolicy) };
}

/**
 * A simulation as it would have come from a masked tenant: platform script
 * bodies replaced as maskTenantData replaces them. For comparing a masked file
 * with a simulation the app already ran on the live tenant.
 */
export function maskSimulation(sim: SimulationResult): SimulationResult {
  const isScript = (settingId: string) => settingId.endsWith(SCRIPT_CONTENT_SUFFIX);
  const mask = <T extends { value: string }>(v: T): T => ({ ...v, value: redactScriptContent(v.value) });
  return {
    ...sim,
    settings: sim.settings.map((s) => (isScript(s.settingId) ? mask(s) : s)),
    conflicts: sim.conflicts.map((c) => (isScript(c.settingId) ? { ...c, values: c.values.map(mask) } : c)),
    layered: sim.layered.map((c) => (isScript(c.settingId) ? { ...c, values: c.values.map(mask) } : c)),
    overlaps: sim.overlaps.map((o) => (isScript(o.settingId) ? mask(o) : o)),
  };
}

/**
 * The tenant with every admin-center link pointed at `tenantId`
 * (see tenantPortalUrl). For reviewing another tenant's snapshot: the links the
 * load recorded are that tenant's objects, and opened as they are they would
 * land in whatever tenant the browser is signed in to. A link that can't be
 * pointed at the tenant is dropped rather than left pointing at the wrong one.
 */
export function withTenantPortalLinks(tenant: TenantData, tenantId: string): TenantData {
  const relink = <T extends { portalUrl?: string }>(o: T): T => {
    if (!o.portalUrl) return o;
    const { portalUrl, ...rest } = o;
    const url = tenantPortalUrl(portalUrl, tenantId);
    return (url ? { ...rest, portalUrl: url } : rest) as T;
  };
  return {
    ...tenant,
    policies: tenant.policies.map(relink),
    groups: tenant.groups.map(relink),
    ...(tenant.apps ? { apps: tenant.apps.map(relink) } : {}),
    ...(tenant.profileRuleGroups ? { profileRuleGroups: tenant.profileRuleGroups.map(relink) } : {}),
  };
}

export interface CreateSnapshotOptions {
  tenant: TenantData;
  endpoint: SnapshotEndpoint;
  source: SnapshotSource;
  appVersion: string;
  /** ISO 8601. Passed in so this stays free of the clock. */
  createdAt: string;
  /**
   * Save everything, unmasked: script bodies (see SNAPSHOT_MASKED_ITEMS). Off
   * by default: a script is where a pasted secret ends up, and a file often
   * goes to someone outside the tenant.
   */
  unmasked?: boolean;
}

export function createSnapshot(options: CreateSnapshotOptions): Snapshot {
  const unmasked = options.unmasked === true;
  const tenant: TenantData = unmasked ? options.tenant : maskTenantData(options.tenant);
  const { tenantId, ...sourceWithoutId } = options.source;
  const id = tenantId ? normalizeTenantId(tenantId) : undefined;
  return {
    format: SNAPSHOT_FORMAT,
    formatVersion: SNAPSHOT_FORMAT_VERSION,
    createdAt: options.createdAt,
    appVersion: options.appVersion,
    source: { ...sourceWithoutId, ...(id ? { tenantId: id } : {}) },
    endpoint: options.endpoint,
    masking: unmasked ? "unmasked" : "masked",
    tenant,
  };
}

export function snapshotToJson(snapshot: Snapshot): string {
  return JSON.stringify(snapshot, null, 2);
}

/** `<label>-<yyyy-mm-dd>.preflight.json`, with the label reduced to safe filename characters. */
export function snapshotFileName(snapshot: Snapshot, label?: string): string {
  const base =
    (label ?? (snapshot.source.mode === "demo" ? "demo-tenant" : "tenant"))
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "tenant";
  return `${base}-${snapshot.createdAt.slice(0, 10)}${SNAPSHOT_EXTENSION}`;
}

export type ParseSnapshotResult = { snapshot: Snapshot } | { error: string };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
const PLATFORMS: Platform[] = ["windows", "macos", "ios", "android", "other"];

/**
 * Reads a snapshot file's text. Checks the envelope and the shape of what the
 * engine will touch, so a wrong or damaged file fails here with a sentence an
 * admin can act on, instead of throwing somewhere inside a simulation.
 */
export function parseSnapshot(text: string): ParseSnapshotResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { error: "This file isn't valid JSON, so it isn't an Intune Preflight snapshot." };
  }
  if (!isObject(raw) || raw.format !== SNAPSHOT_FORMAT) {
    return {
      error:
        "This file isn't an Intune Preflight snapshot. Snapshots are saved from Intune Preflight as .preflight.json.",
    };
  }
  const version = raw.formatVersion;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    return { error: "This snapshot has no valid format version, so it can't be read safely." };
  }
  if (version > SNAPSHOT_FORMAT_VERSION) {
    return {
      error: `This snapshot was saved by a newer version of Intune Preflight (format ${version}). Update Intune Preflight to open it.`,
    };
  }
  const tenant = raw.tenant;
  if (
    !isObject(tenant) ||
    !Array.isArray(tenant.policies) ||
    !Array.isArray(tenant.groups) ||
    !Array.isArray(tenant.assignmentFilters)
  ) {
    return { error: "This snapshot is missing its tenant data (policies, groups or filters). It may be damaged." };
  }
  for (const p of tenant.policies as unknown[]) {
    if (!isObject(p) || typeof p.id !== "string" || !Array.isArray(p.settings) || !isStringArray(p.assignedGroupIds)) {
      return { error: "A policy in this snapshot is damaged (missing its id, settings or assignments)." };
    }
  }
  const ep = isObject(raw.endpoint) ? raw.endpoint : {};
  const endpoint: SnapshotEndpoint = {
    platform: PLATFORMS.includes(ep.platform as Platform) ? (ep.platform as Platform) : "windows",
    groupIds: isStringArray(ep.groupIds) ? ep.groupIds : [],
    deviceFilterIds: isStringArray(ep.deviceFilterIds) ? ep.deviceFilterIds : [],
    unassignedPolicyIds: isStringArray(ep.unassignedPolicyIds) ? ep.unassignedPolicyIds : [],
    isAutopilotDevice: ep.isAutopilotDevice === true,
    groupTag: typeof ep.groupTag === "string" ? ep.groupTag : "",
  };
  const src = isObject(raw.source) ? raw.source : {};
  return {
    snapshot: {
      format: SNAPSHOT_FORMAT,
      formatVersion: version,
      createdAt: typeof raw.createdAt === "string" ? raw.createdAt : "",
      appVersion: typeof raw.appVersion === "string" ? raw.appVersion : "",
      source: {
        mode: src.mode === "demo" ? "demo" : "connected",
        ...(typeof src.tenantId === "string" && normalizeTenantId(src.tenantId)
          ? { tenantId: normalizeTenantId(src.tenantId) }
          : {}),
        ...(typeof src.loadedAt === "string" ? { loadedAt: src.loadedAt } : {}),
      },
      endpoint,
      masking: raw.masking === "unmasked" ? "unmasked" : "masked",
      tenant: {
        ...(tenant as unknown as TenantData),
        // Optional in older shapes; the engine reads it unconditionally.
        autopilotProfiles: Array.isArray(tenant.autopilotProfiles)
          ? (tenant.autopilotProfiles as TenantData["autopilotProfiles"])
          : [],
      },
    },
  };
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A tenant id as a lowercased GUID, or undefined for anything else. A domain
 * such as contoso.onmicrosoft.com names a tenant too, but two spellings of one
 * tenant must never compare unequal, so only the GUID is used.
 */
export function normalizeTenantId(tenantId: string): string | undefined {
  const id = tenantId.trim().toLowerCase();
  return GUID.test(id) ? id : undefined;
}

/**
 * Which mode a loaded snapshot opens in, from tenant identity alone:
 *
 * - "same": the file is from the tenant the app has loaded now. Compare the
 *   file with it, restoring the file's endpoint.
 * - "different": the file is from another tenant. Open it for review, and
 *   offer the cross-tenant coverage compare.
 * - "unknown": one side has no tenant identity (the demo tenant, an older
 *   file, or a build that couldn't read the id). Treated as "different" by the
 *   UI, which says it couldn't identify the tenant.
 *
 * Group ids are deliberately not used as a fallback: the mode has to be
 * something the admin can trust, and "most of the groups match" isn't.
 */
export function snapshotTenantMatch(
  snapshot: Snapshot,
  currentTenantId: string | undefined
): "same" | "different" | "unknown" {
  const theirs = snapshot.source.tenantId;
  const ours = currentTenantId ? normalizeTenantId(currentTenantId) : undefined;
  if (!theirs || !ours) return "unknown";
  return theirs === ours ? "same" : "different";
}

/** The endpoint's selections, split into what exists in `tenant` and what doesn't, by saved name. */
export interface RestoredEndpoint {
  endpoint: SnapshotEndpoint;
  /** Selections that no longer exist in the tenant, with the name the snapshot saved for them. */
  missing: { kind: "group" | "filter" | "policy"; id: string; displayName: string }[];
}

/**
 * The snapshot's endpoint, restricted to the groups, filters and waitlisted
 * policies that still exist in `tenant`. What was dropped is returned by name,
 * so "Group Kiosk Pilot no longer exists" can be said rather than silently
 * simulating a different endpoint.
 */
export function restoreEndpoint(snapshot: Snapshot, tenant: TenantData): RestoredEndpoint {
  const { endpoint } = snapshot;
  const savedName = (list: { id: string; displayName: string }[], id: string) =>
    list.find((x) => x.id === id)?.displayName ?? id;
  const groups = new Set(tenant.groups.map((g) => g.id));
  const filters = new Set(tenant.assignmentFilters.map((f) => f.id));
  const policies = new Set(tenant.policies.map((p) => p.id));
  const missing: RestoredEndpoint["missing"] = [];
  const keep = (ids: string[], have: Set<string>, kind: "group" | "filter" | "policy") =>
    ids.filter((id) => {
      if (have.has(id)) return true;
      const list: { id: string; displayName: string }[] =
        kind === "group"
          ? snapshot.tenant.groups
          : kind === "filter"
            ? snapshot.tenant.assignmentFilters
            : snapshot.tenant.policies;
      missing.push({ kind, id, displayName: savedName(list, id) });
      return false;
    });
  return {
    endpoint: {
      ...endpoint,
      groupIds: keep(endpoint.groupIds, groups, "group"),
      deviceFilterIds: keep(endpoint.deviceFilterIds, filters, "filter"),
      unassignedPolicyIds: keep(endpoint.unassignedPolicyIds, policies, "policy"),
    },
    missing,
  };
}

/** The `computeSimulation` options for an endpoint. */
export function simulationOptionsFor(endpoint: SnapshotEndpoint) {
  return {
    selectedGroupIds: endpoint.groupIds,
    platform: endpoint.platform,
    deviceFilterIds: endpoint.deviceFilterIds,
    unassignedPolicyIds: endpoint.unassignedPolicyIds,
  };
}

// ---------------------------------------------------------------------------
// Then / now: one endpoint, two simulations.
// ---------------------------------------------------------------------------

export interface DiffSettingValue {
  value: string;
  policyName: string;
  policyId: string;
  /** The policy's admin-center page, when the load knew it (see IntunePolicy.portalUrl). */
  portalUrl?: string;
}

export interface SettingChange {
  settingId: string;
  displayName: string;
  cspArea: string;
  /** Every value set for the setting, one per configuring policy. Empty on the side where it isn't configured. */
  before: DiffSettingValue[];
  after: DiffSettingValue[];
}

export interface PolicyChange {
  id: string;
  displayName: string;
  kind: string;
  portalUrl?: string;
}

export interface ConflictChange {
  settingId: string;
  displayName: string;
  values: DiffSettingValue[];
}

export interface AppChange {
  id: string;
  displayName: string;
  portalUrl?: string;
  /** Landed intents, sorted. Empty on the side where the app doesn't land. */
  before: string[];
  after: string[];
}

export interface SimulationDiff {
  settings: { added: SettingChange[]; removed: SettingChange[]; changed: SettingChange[] };
  policies: { added: PolicyChange[]; removed: PolicyChange[] };
  conflicts: { gained: ConflictChange[]; lost: ConflictChange[] };
  apps: { added: AppChange[]; removed: AppChange[]; changed: AppChange[] };
  /** Number of settings configured identically on both sides. */
  unchangedSettings: number;
  /** True when nothing above has an entry. */
  identical: boolean;
}

/**
 * Every (value, policy) configured per setting. A conflicted or layered
 * setting has one merged row but several values; those come from the
 * conflict / layered entries so a value change on either policy shows.
 */
export function settingValues(sim: SimulationResult): Map<string, { row: SettingChange; values: DiffSettingValue[] }> {
  const links = policyLinks(sim);
  const value = (v: string, policyId: string, policyName: string): DiffSettingValue => ({
    value: v,
    policyName,
    policyId,
    ...(links.get(policyId) ? { portalUrl: links.get(policyId) } : {}),
  });
  const multi = new Map<string, DiffSettingValue[]>();
  for (const c of [...sim.conflicts, ...sim.layered]) {
    multi.set(
      c.settingId,
      c.values.map((v) => value(v.value, v.sourcePolicyId, v.sourcePolicyName))
    );
  }
  for (const o of sim.overlaps) {
    if (!multi.has(o.settingId)) {
      multi.set(
        o.settingId,
        o.sourcePolicies.map((p) => value(o.value, p.sourcePolicyId, p.sourcePolicyName))
      );
    }
  }
  const out = new Map<string, { row: SettingChange; values: DiffSettingValue[] }>();
  for (const s of sim.settings) {
    const values = multi.get(s.settingId) ?? [value(s.value, s.sourcePolicyId, s.sourcePolicyName)];
    out.set(s.settingId, {
      row: { settingId: s.settingId, displayName: s.displayName, cspArea: s.cspArea, before: [], after: [] },
      values,
    });
  }
  return out;
}

/** Each applied policy's admin-center page, by id. */
function policyLinks(sim: SimulationResult): Map<string, string> {
  const out = new Map<string, string>();
  for (const p of sim.policies) if (p.portalUrl) out.set(p.id, p.portalUrl);
  return out;
}

const valueKey = (values: DiffSettingValue[]) =>
  values
    .map((v) => v.value)
    .sort()
    .join("\u0000");
const policyKey = (values: DiffSettingValue[]) =>
  values
    .map((v) => `${v.policyName}\u0001${v.value}`)
    .sort()
    .join("\u0000");

function landedIntents(
  apps: SimulationApp[] | undefined
): Map<string, { name: string; intents: string[]; portalUrl?: string }> {
  const out = new Map<string, { name: string; intents: string[]; portalUrl?: string }>();
  for (const a of apps ?? []) {
    const entry = out.get(a.id) ?? {
      name: a.displayName,
      intents: [],
      ...(a.portalUrl ? { portalUrl: a.portalUrl } : {}),
    };
    if (!entry.intents.includes(a.intent)) entry.intents.push(a.intent);
    out.set(a.id, entry);
  }
  for (const e of out.values()) e.intents.sort();
  return out;
}

const byName = <T extends { displayName: string }>(a: T, b: T) =>
  a.displayName.localeCompare(b.displayName, undefined, { sensitivity: "base" });

/**
 * What changed for one endpoint between two simulations. Settings are keyed
 * on settingId; a setting counts as changed when its set of values differs,
 * or the same values now come from different policies (a setting moved from
 * one policy to another is worth knowing about, though nothing on the device
 * changes -- it shows as changed with equal values).
 */
export function diffSimulations(before: SimulationResult, after: SimulationResult): SimulationDiff {
  const b = settingValues(before);
  const a = settingValues(after);
  const added: SettingChange[] = [];
  const removed: SettingChange[] = [];
  const changed: SettingChange[] = [];
  let unchangedSettings = 0;
  for (const [id, now] of a) {
    const then = b.get(id);
    if (!then) added.push({ ...now.row, after: now.values });
    else if (valueKey(then.values) !== valueKey(now.values) || policyKey(then.values) !== policyKey(now.values)) {
      changed.push({ ...now.row, before: then.values, after: now.values });
    } else unchangedSettings++;
  }
  for (const [id, then] of b) if (!a.has(id)) removed.push({ ...then.row, before: then.values });

  const policyIds = (sim: SimulationResult) => new Map(sim.policies.map((p) => [p.id, p]));
  const bp = policyIds(before);
  const ap = policyIds(after);
  const toPolicy = (p: { id: string; displayName: string; kind: string; portalUrl?: string }): PolicyChange => ({
    id: p.id,
    displayName: p.displayName,
    kind: p.kind,
    ...(p.portalUrl ? { portalUrl: p.portalUrl } : {}),
  });

  const conflictMap = (sim: SimulationResult) => {
    const links = policyLinks(sim);
    return new Map(
      sim.conflicts.map((c) => [
        c.settingId,
        {
          settingId: c.settingId,
          displayName: c.displayName,
          values: c.values.map((v): DiffSettingValue => ({
            value: v.value,
            policyName: v.sourcePolicyName,
            policyId: v.sourcePolicyId,
            ...(links.get(v.sourcePolicyId) ? { portalUrl: links.get(v.sourcePolicyId) } : {}),
          })),
        },
      ])
    );
  };
  const bc = conflictMap(before);
  const ac = conflictMap(after);

  const bApps = landedIntents(before.apps?.apps);
  const aApps = landedIntents(after.apps?.apps);
  const appsAdded: AppChange[] = [];
  const appsRemoved: AppChange[] = [];
  const appsChanged: AppChange[] = [];
  for (const [id, now] of aApps) {
    const then = bApps.get(id);
    const link = now.portalUrl ? { portalUrl: now.portalUrl } : {};
    if (!then) appsAdded.push({ id, displayName: now.name, ...link, before: [], after: now.intents });
    else if (then.intents.join() !== now.intents.join()) {
      appsChanged.push({ id, displayName: now.name, ...link, before: then.intents, after: now.intents });
    }
  }
  for (const [id, then] of bApps) {
    const link = then.portalUrl ? { portalUrl: then.portalUrl } : {};
    if (!aApps.has(id)) appsRemoved.push({ id, displayName: then.name, ...link, before: then.intents, after: [] });
  }

  const diff: SimulationDiff = {
    settings: { added: added.sort(byName), removed: removed.sort(byName), changed: changed.sort(byName) },
    policies: {
      added: [...ap.values()]
        .filter((p) => !bp.has(p.id))
        .map(toPolicy)
        .sort(byName),
      removed: [...bp.values()]
        .filter((p) => !ap.has(p.id))
        .map(toPolicy)
        .sort(byName),
    },
    conflicts: {
      gained: [...ac.values()].filter((c) => !bc.has(c.settingId)).sort(byName),
      lost: [...bc.values()].filter((c) => !ac.has(c.settingId)).sort(byName),
    },
    apps: { added: appsAdded.sort(byName), removed: appsRemoved.sort(byName), changed: appsChanged.sort(byName) },
    unchangedSettings,
    identical: false,
  };
  diff.identical =
    added.length + removed.length + changed.length === 0 &&
    diff.policies.added.length + diff.policies.removed.length === 0 &&
    diff.conflicts.gained.length + diff.conflicts.lost.length === 0 &&
    appsAdded.length + appsRemoved.length + appsChanged.length === 0;
  return diff;
}
