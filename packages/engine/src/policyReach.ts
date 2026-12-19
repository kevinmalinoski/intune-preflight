/**
 * The Manifest's Policies view: each assigned policy ranked by the managed
 * devices its assignments actually land on. Pure: the device ids come in from
 * the graph package.
 */

import type {
  AssignmentReport,
  Platform,
  GroupEndpointCounts,
  PolicyReachReport,
  PolicyReachRow,
} from "@intune-preflight/shared";
import { VIRTUAL_GROUP_ALL_DEVICES, VIRTUAL_GROUP_ALL_USERS } from "./normalize.js";

/** A group's managed devices, id to platform (undefined when Entra's OS name maps to none). */
export interface ReachDeviceSets {
  active: Map<string, Platform | undefined>;
  stale: Map<string, Platform | undefined>;
}

/** What readManagedMembership returns, by shape. Device ids are Entra device ids. */
export interface ReachDevices {
  /** Null when the tenant's devices could not be read (no Device.Read.All). */
  tenant: ReachDeviceSets | null;
  groups: Map<string, ReachDeviceSets>;
  failed: string[];
}

const EMPTY: ReachDeviceSets = { active: new Map(), stale: new Map() };

/** A policy for a platform lands only on that platform's devices; "other" takes any. */
const lands = (policy: Platform, device: Platform | undefined) => policy === "other" || device === policy;

const countFor = (m: Map<string, Platform | undefined>, platform: Platform) => {
  let n = 0;
  for (const p of m.values()) if (lands(platform, p)) n++;
  return n;
};

/**
 * Per policy: the distinct active and stale managed devices OF ITS PLATFORM in
 * its include groups (All Devices is the whole tenant), less every managed device in its
 * exclude groups, since Intune's exclusion wins. Counted before Assignment
 * Filters. A user group reaches its users' devices, which are not counted, so
 * it is reported (userGroups) rather than guessed at; a user exclusion is not
 * subtracted and is flagged.
 */
export function buildPolicyReach(
  report: AssignmentReport,
  counts: GroupEndpointCounts,
  devices: ReachDevices
): PolicyReachReport {
  const failed = new Set([...devices.failed, ...(counts.failed ?? [])]);
  const setsOf = (groupId: string): ReachDeviceSets | "users" | "uncounted" | "noTenant" => {
    if (groupId === VIRTUAL_GROUP_ALL_DEVICES.id) return devices.tenant ?? "noTenant";
    if (groupId === VIRTUAL_GROUP_ALL_USERS.id) return "users";
    if (failed.has(groupId)) return "uncounted";
    const c = counts.groups[groupId];
    if (!c) return "uncounted";
    const sets = devices.groups.get(groupId);
    if (sets) return sets;
    // Not listed because the counts found no managed devices in it.
    if (c.active + c.stale > 0) return "uncounted";
    return (c.users ?? 0) > 0 ? "users" : EMPTY;
  };

  // The tenant's own count for the platform: what each share is of, when it could be read.
  const platform = report.rows[0]?.platform ?? "other";
  const tenant = devices.tenant
    ? { active: countFor(devices.tenant.active, platform), stale: countFor(devices.tenant.stale, platform) }
    : null;

  const byPolicy = new Map<string, AssignmentReport["rows"]>();
  for (const r of report.rows) {
    const list = byPolicy.get(r.policyId) ?? [];
    list.push(r);
    byPolicy.set(r.policyId, list);
  }

  const rows: PolicyReachRow[] = [];
  for (const [policyId, list] of byPolicy) {
    const includes = [...new Set(list.filter((r) => r.assignment === "Include").map((r) => r.groupId))];
    const excludes = [...new Set(list.filter((r) => r.assignment === "Exclude").map((r) => r.groupId))];
    const active = new Set<string>();
    const stale = new Set<string>();
    let userGroups = 0;
    let uncounted = 0;
    let allDevicesUncounted = false;
    for (const g of includes) {
      const s = setsOf(g);
      if (s === "users") userGroups++;
      else if (s === "uncounted") uncounted++;
      else if (s === "noTenant") allDevicesUncounted = true;
      else {
        const p = list[0].platform;
        for (const [id, dp] of s.active) if (lands(p, dp)) active.add(id);
        for (const [id, dp] of s.stale) if (lands(p, dp)) stale.add(id);
      }
    }
    let userExclusions = false;
    for (const g of excludes) {
      const s = setsOf(g);
      if (s === "uncounted" || s === "noTenant") uncounted++;
      else if (s === "users") userExclusions = true;
      else {
        if ((counts.groups[g]?.users ?? 0) > 0) userExclusions = true;
        for (const id of [...s.active.keys(), ...s.stale.keys()]) {
          active.delete(id);
          stale.delete(id);
        }
      }
    }
    const first = list[0];
    rows.push({
      policyId,
      policyName: first.policyName,
      kind: first.kind,
      platform: first.platform,
      ...(first.portalUrl ? { portalUrl: first.portalUrl } : {}),
      active: active.size,
      stale: stale.size,
      ...(tenant
        ? { share: tenant.active + tenant.stale > 0 ? (active.size + stale.size) / (tenant.active + tenant.stale) : 0 }
        : {}),
      includeGroups: includes.length,
      excludeGroups: excludes.length,
      allDevices: includes.includes(VIRTUAL_GROUP_ALL_DEVICES.id),
      ...(allDevicesUncounted ? { allDevicesUncounted } : {}),
      userGroups,
      uncounted,
      userExclusions,
    });
  }
  rows.sort(
    (a, b) =>
      b.active + b.stale - (a.active + a.stale) ||
      b.active - a.active ||
      a.policyName.localeCompare(b.policyName, undefined, { sensitivity: "base" })
  );
  return {
    rows,
    ...(tenant ? { tenantActive: tenant.active, tenantStale: tenant.stale } : {}),
    ...(counts.tenantUnavailable ? { tenantUnavailable: counts.tenantUnavailable } : {}),
    activeDays: counts.activeDays,
    readAt: counts.readAt,
  };
}
