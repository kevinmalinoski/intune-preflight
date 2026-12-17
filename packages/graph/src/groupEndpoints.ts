/**
 * Managed endpoints for the Assignment Manifest, read-only.
 *
 * "Managed" means exactly what the cockpit's device picker offers: an enabled
 * Entra device enrolled in Intune (`isManaged`, with Intune's MDM app id) that
 * signed in within DEVICE_ACTIVE_DAYS days. Older records are left out: they
 * are usually devices Intune has already cleaned up. A device is ACTIVE when
 * it signed in within MANAGED_ACTIVE_DAYS days (or has no sign-in recorded
 * yet), STALE between the two.
 *
 * No permission beyond what the tool already asks for:
 * - Each group's members are read under Group.Read.All, which the tenant load
 *   needs anyway: users counted with Graph `$count` (all of them, and those
 *   holding an enabled Intune service plan), devices listed by id with a
 *   `$filter` for managed, active and platform. Under Group.Read.All alone
 *   Graph returns a device member's properties as null, but still filters on
 *   them, so the filters do the work and only ids come back.
 * - The tenant's devices (All Devices, and what each share is of) need
 *   Device.Read.All, which is optional and already named by "Start from a real
 *   device". Without it every group is still counted; only the tenant totals
 *   are missing, and `tenantUnavailable` says why.
 *
 * Intune's own device list (`deviceManagement/managedDevices`) is deliberately
 * not read: it needs DeviceManagementManagedDevices.Read.All, which the tool
 * does not otherwise ask for.
 *
 * One read serves both Manifest views: the Groups view's counts and the
 * Policies view's device sets, which have to union and subtract groups.
 */

import {
  DEVICE_GRAPH_PERMISSION,
  DEVICE_ACTIVE_DAYS,
  MANAGED_ACTIVE_DAYS,
  platformFromOperatingSystem,
  type Platform,
  type DeviceLookupUnavailable,
  type GroupEndpointCount,
  type GroupEndpointCounts,
  type GroupEndpointsResponse,
} from "@intune-preflight/shared";
import { isGraphStatus, type GraphClient } from "./graphClient.js";

/** The virtual targets' ids, as the engine names them (see normalize.ts). */
const ALL_DEVICES = "virtual-all-devices";
const ALL_USERS = "virtual-all-users";
const INTUNE_MDM_APP_ID = "0000000a-0000-0000-c000-000000000000";
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/**
 * Groups read at once. Each runs at most three counts together, then pages its
 * device members, so this stays near the tenant load's ceiling of eight
 * requests in flight (it starts after the tenant loads, so never overlaps it).
 */
const GROUP_CONCURRENCY = 4;
const DEVICE_FIELDS = "id,operatingSystem,accountEnabled,isManaged,mdmAppId,approximateLastSignInDateTime";

/**
 * The Intune service plan's service name in a user's `assignedPlans`. Every
 * license that includes Intune (Intune Plan 1, EMS, Microsoft 365 E3/E5/F3,
 * Business Premium, Intune for Education) carries a plan with this service.
 */
export const INTUNE_SERVICE = "SCO";
const LICENSED_FILTER = `assignedPlans/any(a:a/service eq '${INTUNE_SERVICE}' and a/capabilityStatus eq 'Enabled')`;

/** Enabled devices Intune manages, in OData. */
const INTUNE_FILTER = `accountEnabled eq true and isManaged eq true and mdmAppId eq '${INTUNE_MDM_APP_ID}'`;

const signedInSince = (now: number, days: number) => {
  const since = new Date(now - days * 86_400_000).toISOString().slice(0, 19) + "Z";
  return `(approximateLastSignInDateTime ge ${since} or approximateLastSignInDateTime eq null)`;
};

/**
 * The devices the cockpit's device picker offers (isActiveIntuneDevice): Intune
 * managed and signed in within DEVICE_ACTIVE_DAYS days, or with no sign-in
 * recorded. Older records are usually ones Intune has already cleaned up.
 */
export function managedFilter(now: number): string {
  return `${INTUNE_FILTER} and ${signedInSince(now, DEVICE_ACTIVE_DAYS)}`;
}

/** managedFilter, signed in within MANAGED_ACTIVE_DAYS days: managedState's "active". */
export function activeFilter(now: number): string {
  return `${INTUNE_FILTER} and ${signedInSince(now, MANAGED_ACTIVE_DAYS)}`;
}

/** platformFromOperatingSystem's rules as OData, for a group's devices when the tenant read is unavailable. */
const PLATFORM_FILTERS: [Platform, string][] = [
  ["windows", "startswith(operatingSystem,'Windows')"],
  ["macos", "startswith(operatingSystem,'Mac')"],
  ["ios", "(operatingSystem eq 'iOS' or startswith(operatingSystem,'iPhone') or startswith(operatingSystem,'iPad'))"],
  ["android", "startswith(operatingSystem,'Android')"],
];

/**
 * An Entra device's state: null when it is disabled or not managed by Intune.
 * Active when it signed in within MANAGED_ACTIVE_DAYS days, or has no sign-in
 * recorded (a device that has just enrolled); stale otherwise.
 */
export function managedState(raw: Record<string, unknown>, now: number): "active" | "stale" | null {
  if (raw.accountEnabled !== true || raw.isManaged !== true) return null;
  if (typeof raw.mdmAppId !== "string" || raw.mdmAppId.toLowerCase() !== INTUNE_MDM_APP_ID) return null;
  const at =
    typeof raw.approximateLastSignInDateTime === "string" ? Date.parse(raw.approximateLastSignInDateTime) : NaN;
  if (Number.isNaN(at)) return "active";
  if (now - at > DEVICE_ACTIVE_DAYS * 86_400_000) return null;
  return now - at <= MANAGED_ACTIVE_DAYS * 86_400_000 ? "active" : "stale";
}

/** A set of Intune managed devices, Entra device object id to platform, split by sign-in. */
export interface DeviceSets {
  active: Map<string, Platform | undefined>;
  stale: Map<string, Platform | undefined>;
}

/** One group's user members. */
interface UserCounts {
  users: number;
  /** Absent when Graph would not filter users by license. */
  licensed?: number;
}

export interface ManagedMembership {
  /** Every Intune managed device: what All Devices reaches. Null when the tenant could not be read. */
  tenant: DeviceSets | null;
  /** Why `tenant` is null. */
  tenantUnavailable?: DeviceLookupUnavailable;
  /** Per group id that was read: its managed devices. */
  groups: Map<string, DeviceSets>;
  /** Per group id that was read: its Entra device members of any kind, and its users. */
  members: Map<string, { devices: number } & UserCounts>;
  /** Groups Graph could not read (deleted since the tenant loaded, or a passing failure), and non-GUID ids. */
  failed: string[];
  readAt: string;
}

const emptySets = (): DeviceSets => ({ active: new Map(), stale: new Map() });

/** Adds each managed device in `raw` (properties readable: the tenant read) to `sets`, by object id. */
function addDevices(sets: DeviceSets, raw: Record<string, unknown>[], now: number) {
  for (const d of raw) {
    const state = managedState(d, now);
    if (!state || typeof d.id !== "string") continue;
    sets[state].set(d.id.toLowerCase(), platformFromOperatingSystem(d.operatingSystem as string | undefined));
  }
}

const idsOf = (raw: { id?: unknown }[]) => raw.flatMap((d) => (typeof d.id === "string" ? [d.id.toLowerCase()] : []));

function tenantUnavailableFrom(err: unknown): DeviceLookupUnavailable {
  if (isGraphStatus(err, 401, 403)) {
    return {
      reason: "permission",
      detail: `Microsoft Graph refused to list the tenant's devices, so All Devices and each group's share are not counted. Grant ${DEVICE_GRAPH_PERMISSION} (optional) to add them; every other group is counted without it.`,
    };
  }
  console.warn(`Tenant device read failed: ${(err as Error).message}`);
  return { reason: "error", detail: "Could not count the tenant's devices. Refresh to try again." };
}

function groupsUnavailableFrom(err: unknown): DeviceLookupUnavailable {
  if (isGraphStatus(err, 401, 403)) {
    return {
      reason: "permission",
      detail:
        "Microsoft Graph refused to read group members. Check that Group.Read.All is granted (the tenant load needs it too).",
    };
  }
  console.warn(`Managed endpoint read failed: ${(err as Error).message}`);
  return {
    reason: "error",
    detail: "Could not count managed endpoints. Try again; if it persists, check the server log.",
  };
}

/**
 * Reads the tenant's managed devices (when Device.Read.All allows) and each
 * group in `groupIds`: its managed device members and its user counts. All
 * Users is counted by neither (it would need User.Read.All). A group that
 * fails on its own is listed in `failed`; a refused group read fails the whole
 * read, since every other group would be refused too.
 */
export async function readManagedMembership(
  client: GraphClient,
  groupIds: string[],
  now: number = Date.now()
): Promise<ManagedMembership | { unavailable: DeviceLookupUnavailable }> {
  let tenant: DeviceSets | null = emptySets();
  let tenantUnavailable: DeviceLookupUnavailable | undefined;
  try {
    const raw = await client.graphGetCollection<Record<string, unknown>>(
      // The sign-in cut is applied here (managedState): /devices only filters on dates as an advanced query.
      `/devices?$filter=${encodeURIComponent(INTUNE_FILTER)}&$select=${DEVICE_FIELDS}&$top=999`
    );
    addDevices(tenant, raw, now);
  } catch (err) {
    tenant = null;
    tenantUnavailable = tenantUnavailableFrom(err);
  }

  const groups = new Map<string, DeviceSets>();
  const members = new Map<string, { devices: number } & UserCounts>();
  const failed: string[] = [];
  let refused: unknown;
  const ids = [...new Set(groupIds)];
  failed.push(...ids.filter((id) => id !== ALL_DEVICES && id !== ALL_USERS && !GUID.test(id)));
  // License filtering is tried once; if Graph refuses it, users are counted without it.
  let licensing = true;

  await client.mapWithConcurrency(
    ids.filter((id) => GUID.test(id)),
    GROUP_CONCURRENCY,
    async (id) => {
      if (refused) return;
      const path = `/groups/${id}/transitiveMembers`;
      try {
        const [devices, users] = await Promise.all([
          client.graphCount(`${path}/microsoft.graph.device/$count`),
          client.graphCount(`${path}/microsoft.graph.user/$count`),
        ]);
        let licensed: number | undefined;
        if (users > 0 && licensing) {
          try {
            licensed = await client.graphCount(
              `${path}/microsoft.graph.user/$count?$filter=${encodeURIComponent(LICENSED_FILTER)}`
            );
          } catch (err) {
            if (!isGraphStatus(err, 400, 401, 403)) throw err;
            licensing = false;
          }
        } else if (users === 0) {
          licensed = 0;
        }
        const sets = emptySets();
        if (devices > 0) {
          const list = (filter: string) =>
            client
              .graphGetCollection<{ id?: unknown }>(
                `${path}/microsoft.graph.device?$filter=${encodeURIComponent(filter)}&$select=id&$count=true&$top=999`,
                false,
                { advanced: true }
              )
              .then(idsOf);
          const [managed, active] = await Promise.all([list(managedFilter(now)), list(activeFilter(now))]);
          if (managed.length > 0) {
            // The tenant read knows every managed device's platform; without it, ask per platform.
            const platformOf = new Map<string, Platform>();
            if (!tenant) {
              for (const [platform, filter] of PLATFORM_FILTERS) {
                for (const d of await list(`${managedFilter(now)} and ${filter}`)) platformOf.set(d, platform);
              }
            }
            const platform = (d: string) =>
              tenant ? (tenant.active.get(d) ?? tenant.stale.get(d)) : platformOf.get(d);
            const isActive = new Set(active);
            for (const d of managed) sets[isActive.has(d) ? "active" : "stale"].set(d, platform(d));
          }
        }
        groups.set(id, sets);
        members.set(id, { devices, users, ...(licensed !== undefined ? { licensed } : {}) });
      } catch (err) {
        if (isGraphStatus(err, 401, 403)) refused = err;
        else failed.push(id);
      }
    }
  );
  if (refused) return { unavailable: groupsUnavailableFrom(refused) };
  // A refusal partway through leaves some groups with a licensed count and some without: drop them all.
  if (!licensing) for (const m of members.values()) delete m.licensed;

  return {
    tenant,
    ...(tenantUnavailable ? { tenantUnavailable } : {}),
    groups,
    members,
    failed,
    readAt: new Date(now).toISOString(),
  };
}

/** The counts the Groups view shows, from a membership read. */
export function membershipCounts(m: ManagedMembership, groupIds: string[]): GroupEndpointCounts {
  const groups: Record<string, GroupEndpointCount> = {};
  const tenant: GroupEndpointCount | undefined = m.tenant
    ? {
        devices: m.tenant.active.size + m.tenant.stale.size,
        active: m.tenant.active.size,
        stale: m.tenant.stale.size,
      }
    : undefined;
  for (const id of new Set(groupIds)) {
    if (id === ALL_DEVICES) {
      if (tenant) groups[id] = tenant;
    } else if (id === ALL_USERS) groups[id] = { devices: 0, active: 0, stale: 0 };
    else {
      const sets = m.groups.get(id);
      const mem = m.members.get(id);
      if (!sets || !mem) continue;
      groups[id] = {
        devices: mem.devices,
        active: sets.active.size,
        stale: sets.stale.size,
        users: mem.users,
        ...(mem.licensed !== undefined ? { licensedUsers: mem.licensed } : {}),
      };
    }
  }
  return {
    ...(m.tenant ? { tenantActive: m.tenant.active.size, tenantStale: m.tenant.stale.size } : {}),
    ...(m.tenantUnavailable ? { tenantUnavailable: m.tenantUnavailable } : {}),
    groups,
    ...(m.failed.length > 0 ? { failed: m.failed } : {}),
    activeDays: MANAGED_ACTIVE_DAYS,
    readAt: m.readAt,
  };
}

/** Reads and counts in one call: what the Groups view asks for. */
export async function readGroupEndpoints(
  client: GraphClient,
  groupIds: string[],
  now: number = Date.now()
): Promise<GroupEndpointsResponse> {
  const m = await readManagedMembership(client, groupIds, now);
  return "unavailable" in m ? m : { counts: membershipCounts(m, groupIds) };
}
