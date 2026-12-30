import type {
  GroupEndpointCount,
  GroupEndpointsResponse,
  Platform,
  PolicyReachResponse,
} from "@intune-preflight/shared";
import { buildAssignmentReport } from "../baseline.js";
import { VIRTUAL_GROUP_ALL_DEVICES, VIRTUAL_GROUP_ALL_USERS } from "../normalize.js";
import { buildPolicyReach, type ReachDevices, type ReachDeviceSets } from "../policyReach.js";
import { DEMO_GHOST_GROUP_ID, demoTenantData } from "./demoTenant.js";

/**
 * Made-up managed devices for the sample tenant, so the Manifest's device
 * counts have something to count. Each group is a range of one fleet, and the
 * ranges overlap on purpose: a device in two of a policy's groups counts once.
 */
const FLEET: Partial<Record<Platform, number>> = { windows: 240, macos: 40, ios: 60, android: 30 };
const MEMBERS: Record<string, [Platform, number, number]> = {
  "grp-corp-win": ["windows", 0, 180],
  "grp-ring-pilot": ["windows", 0, 12],
  "grp-autopilot": ["windows", 0, 150],
  "grp-autopilot-nocpc": ["windows", 0, 140],
  "grp-kiosk": ["windows", 180, 220],
  "grp-kiosk-multi": ["windows", 180, 192],
  "grp-kiosk-corp": ["windows", 180, 210],
  "grp-mac": ["macos", 0, 38],
  "grp-ios": ["ios", 0, 60],
  "grp-android": ["android", 0, 27],
};
const USERS = { "grp-ap2-users": { users: 85, licensedUsers: 82 } };

function devices(ranges: [Platform, number, number][]): ReachDeviceSets {
  const sets: ReachDeviceSets = { active: new Map(), stale: new Map() };
  for (const [platform, from, to] of ranges) {
    // One in twenty has not signed in lately.
    for (let i = from; i < to; i++) sets[i % 20 === 7 ? "stale" : "active"].set(`${platform}-${i}`, platform);
  }
  return sets;
}

function read() {
  const tenant = devices((Object.entries(FLEET) as [Platform, number][]).map(([p, n]) => [p, 0, n]));
  const reach: ReachDevices = {
    tenant,
    groups: new Map(Object.entries(MEMBERS).map(([id, range]) => [id, devices([range])])),
    // A deleted group can't be counted, as in a real tenant.
    failed: [DEMO_GHOST_GROUP_ID],
  };
  const count = (s: ReachDeviceSets): GroupEndpointCount => ({
    devices: s.active.size + s.stale.size,
    active: s.active.size,
    stale: s.stale.size,
  });
  const groups: Record<string, GroupEndpointCount> = {
    [VIRTUAL_GROUP_ALL_DEVICES.id]: count(tenant),
    [VIRTUAL_GROUP_ALL_USERS.id]: { devices: 0, active: 0, stale: 0 },
  };
  for (const [id, sets] of reach.groups) groups[id] = { ...count(sets), users: 0, licensedUsers: 0 };
  for (const [id, users] of Object.entries(USERS)) groups[id] = { devices: 0, active: 0, stale: 0, ...users };
  return {
    reach,
    counts: {
      tenantActive: tenant.active.size,
      tenantStale: tenant.stale.size,
      groups,
      failed: reach.failed,
      activeDays: 30,
      readAt: new Date().toISOString(),
    },
  };
}

/** The Manifest's Groups view, for the sample tenant. */
export const demoGroupEndpoints = (): GroupEndpointsResponse => ({ counts: read().counts });

/** The Manifest's Policies view, for the sample tenant. */
export function demoPolicyReach(platform: Platform): PolicyReachResponse {
  const { counts, reach } = read();
  return { reach: buildPolicyReach(buildAssignmentReport(demoTenantData(), platform), counts, reach) };
}
