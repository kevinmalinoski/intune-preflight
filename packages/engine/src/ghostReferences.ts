import type { GhostGroup, GhostReference, GhostReport } from "@intune-preflight/shared";
import { appIntentLabel } from "@intune-preflight/shared";
import type { TenantData } from "./tenantData.js";

/** The one label older builds gave deleted groups and failed lookups alike, still found in saved snapshots. */
const LEGACY_LABEL = "⚠ Deleted or inaccessible group";

/**
 * Every group an assignment names that no longer resolves, with the objects
 * naming it. Tenant-wide, and across policies, apps and Autopilot profiles: the
 * group picker is fed by all three, so a ghost seen there is always found here.
 */
export function buildGhostReport(data: TenantData): GhostReport {
  const ghosts = new Map<string, GhostGroup>();
  for (const g of data.groups) {
    const status = g.unresolved ?? (g.displayName.startsWith(LEGACY_LABEL) ? "unconfirmed" : undefined);
    if (status) ghosts.set(g.id, { groupId: g.id, status, references: [] });
  }
  const add = (groupId: string, ref: GhostReference) => ghosts.get(groupId)?.references.push(ref);

  for (const p of data.policies) {
    const ref = {
      objectId: p.id,
      objectName: p.displayName,
      objectType: "policy" as const,
      kind: p.kind,
      platform: p.platform,
      ...(p.portalUrl ? { portalUrl: p.portalUrl } : {}),
    };
    for (const id of p.assignedGroupIds) add(id, { ...ref, usage: "Include" });
    for (const id of p.excludedGroupIds) add(id, { ...ref, usage: "Exclude" });
  }

  for (const a of data.apps ?? []) {
    for (const x of a.assignments) {
      add(x.groupId, {
        objectId: a.id,
        objectName: a.displayName,
        objectType: "app",
        kind: a.appType,
        platform: a.platform,
        usage: x.exclude ? `${appIntentLabel(x.intent)} (exclude)` : appIntentLabel(x.intent),
        ...(a.portalUrl ? { portalUrl: a.portalUrl } : {}),
      });
    }
  }

  for (const a of data.autopilotProfiles) {
    const ref = {
      objectId: a.id,
      objectName: a.displayName,
      objectType: "autopilot" as const,
      kind: a.generation === "v2" ? "Autopilot device preparation" : "Autopilot deployment profile",
      platform: "windows" as const,
    };
    for (const id of a.assignedGroupIds) add(id, { ...ref, usage: "Include" });
    for (const id of a.excludedGroupIds) add(id, { ...ref, usage: "Exclude" });
    // The device group is held twice: as a field, and as the setting it came from.
    const deviceGroups = new Set([a.deviceGroupId, ...a.settings.map((s) => s.groupId)]);
    for (const id of deviceGroups) if (id) add(id, { ...ref, usage: "Device group" });
  }

  const groups = [...ghosts.values()];
  for (const g of groups) {
    g.references.sort((a, b) => a.objectName.localeCompare(b.objectName, undefined, { sensitivity: "base" }));
  }
  groups.sort(
    (a, b) =>
      Number(a.status === "unconfirmed") - Number(b.status === "unconfirmed") ||
      b.references.length - a.references.length ||
      a.groupId.localeCompare(b.groupId)
  );

  const gaps: string[] = [];
  if (data.warnings?.length) gaps.push("Some of the tenant failed to load, so references may be missing.");
  if (data.appsUnavailable) gaps.push(`Apps were not checked. ${data.appsUnavailable.detail}`);
  return { groups, gaps };
}
