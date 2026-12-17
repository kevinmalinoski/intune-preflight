/**
 * The Assignment Manifest's managed-endpoint columns and Policies view, kept
 * free of React so they can be tested on their own.
 */

import type { GroupEndpointCounts, PolicyReachRow } from "@intune-preflight/shared";
import { formatShare } from "./landingView.ts";

const ALL_USERS = "virtual-all-users";
const ALL_DEVICES = "virtual-all-devices";

/** What one group's Managed devices, Managed users and Stale cells show. */
export type EndpointCell =
  | {
      kind: "counted";
      /** The group has device members, so its managed devices are counted and ranked. */
      hasDevices: boolean;
      /** Intune managed devices, active and stale. */
      managed: number;
      stale: number;
      /** managed as a share of the tenant's Intune managed devices; absent when the tenant was not counted. */
      share?: number;
      hasUsers: boolean;
      /** Intune-licensed users, or every user when `licensed` is false. */
      users: number;
      /** False when Graph would not filter users by license, so `users` counts them all. */
      licensed: boolean;
    }
  /** All Users: not counted (that would need User.Read.All). */
  | { kind: "allUsers" }
  /** All Devices when the tenant could not be counted (no Device.Read.All). */
  | { kind: "tenantUnavailable"; detail: string }
  /** No members at all. */
  | { kind: "empty" }
  /** Not counted: Graph failed for this group, or it is not in the counts. */
  | { kind: "unknown" };

export type EndpointColumn = "managed" | "users" | "stale";

/** The tenant's Intune managed devices, active and stale: what each share is of. Undefined when not counted. */
export const tenantManaged = (counts: GroupEndpointCounts): number | undefined =>
  counts.tenantActive === undefined || counts.tenantStale === undefined
    ? undefined
    : counts.tenantActive + counts.tenantStale;

export function endpointCell(groupId: string, counts: GroupEndpointCounts): EndpointCell {
  if (groupId === ALL_USERS) return { kind: "allUsers" };
  if (groupId === ALL_DEVICES && counts.tenantUnavailable)
    return { kind: "tenantUnavailable", detail: counts.tenantUnavailable.detail };
  if (counts.failed?.includes(groupId)) return { kind: "unknown" };
  const c = counts.groups[groupId];
  if (!c) return { kind: "unknown" };
  const allUsers = c.users ?? 0;
  if (c.devices === 0 && allUsers === 0) return { kind: "empty" };
  const managed = c.active + c.stale;
  const total = tenantManaged(counts);
  return {
    kind: "counted",
    hasDevices: c.devices > 0,
    managed,
    stale: c.stale,
    ...(total !== undefined ? { share: total > 0 ? managed / total : 0 } : {}),
    hasUsers: allUsers > 0,
    users: c.licensedUsers ?? allUsers,
    licensed: c.licensedUsers !== undefined,
  };
}

/**
 * A sort value for one of the three columns. A group the column does not
 * apply to (a user group's devices, a device group's users), then any group
 * Graph could not count, sort below a real zero, so ranking never puts a
 * guess above it.
 */
export function endpointSortValue(cell: EndpointCell, column: EndpointColumn): number {
  switch (cell.kind) {
    case "counted":
      if (column === "users") return cell.hasUsers ? cell.users : -1;
      return cell.hasDevices ? cell[column] : -1;
    case "empty":
      return 0;
    case "allUsers":
      return -1;
    case "tenantUnavailable":
    case "unknown":
      return -2;
  }
}

const plural = (n: number, one: string) => `${n.toLocaleString()} ${one}${n === 1 ? "" : "s"}`;

/** The share a group's managed devices are of the tenant's, e.g. "34%". */
export function managedShareLabel(cell: EndpointCell): string | null {
  return cell.kind === "counted" && cell.hasDevices && cell.share !== undefined ? formatShare(cell.share) : null;
}

/** The Managed devices cell's tooltip: what the number counts. */
export function managedTitle(cell: EndpointCell, counts: GroupEndpointCounts): string {
  switch (cell.kind) {
    case "counted": {
      if (!cell.hasDevices)
        return "A user group: it reaches its users' devices, wherever they are enrolled. Managed users shows who.";
      const active = cell.managed - cell.stale;
      const total = tenantManaged(counts);
      return (
        `${plural(cell.managed, "Intune managed device")}${total !== undefined ? ` of the tenant's ${total.toLocaleString()}` : ""}: ` +
        `${active.toLocaleString()} signed in within ${counts.activeDays} days, ${cell.stale.toLocaleString()} stale.`
      );
    }
    case "tenantUnavailable":
      return cell.detail;
    case "allUsers":
      return "All Users reaches every user's devices.";
    case "empty":
      return "The group has no members.";
    case "unknown":
      return "Microsoft Graph could not count this group. Refresh to try again.";
  }
}

/** The Managed users cell's tooltip. */
export function usersTitle(cell: EndpointCell): string {
  if (cell.kind === "allUsers") return "Every user in the tenant. Counting them would need User.Read.All.";
  if (cell.kind !== "counted" || !cell.hasUsers) return "The group has no user members.";
  return cell.licensed
    ? "Users in the group (directly or through nested groups) with an enabled Intune license."
    : "Users in the group (directly or through nested groups). Microsoft Graph would not filter them by Intune license, so all of them are counted.";
}

/** The Stale cell's tooltip. */
export function staleTitle(counts: GroupEndpointCounts): string {
  return `Intune managed devices that have not signed in for more than ${counts.activeDays} days. They stay targeted, so they sit in Intune's reports as pending or failing and blur what really landed.`;
}

/** The Policies view's caveats for one policy, in short phrases. */
export function reachNotes(row: PolicyReachRow): string[] {
  const notes: string[] = [];
  if (row.allDevicesUncounted) notes.push("All Devices not counted");
  else if (row.allDevices) notes.push("All Devices");
  if (row.userGroups > 0) notes.push(`+ ${plural(row.userGroups, "user group")} not counted`);
  if (row.userExclusions) notes.push("user exclusions not subtracted");
  if (row.uncounted > 0) notes.push(`${plural(row.uncounted, "group")} could not be read`);
  return notes;
}
