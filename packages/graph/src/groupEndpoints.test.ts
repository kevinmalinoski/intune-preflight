import { describe, expect, it } from "vitest";
import { isActiveIntuneDevice } from "./devices.js";
import {
  activeFilter,
  managedFilter,
  managedState,
  membershipCounts,
  readGroupEndpoints,
  readManagedMembership,
} from "./groupEndpoints.js";
import { GraphHttpError, mapWithConcurrency, type GraphClient } from "./graphClient.js";

const NOW = Date.parse("2026-12-03T12:00:00Z");
const DAY = 86_400_000;
const G1 = "11111111-1111-1111-1111-111111111111";
const G2 = "22222222-2222-2222-2222-222222222222";

/** A client whose counts and lists come from the two functions given. */
function fakeClient(
  count: (path: string) => number | Error,
  list: (path: string) => unknown[] | Error = () => []
): GraphClient & { paths: string[] } {
  const paths: string[] = [];
  const never = async (): Promise<never> => {
    throw new Error("not expected");
  };
  return {
    paths,
    graphGetObject: never,
    graphPostAction: never,
    graphGetCollection: async <T>(path: string): Promise<T[]> => {
      paths.push(path);
      const v = list(path);
      if (v instanceof Error) throw v;
      return v as T[];
    },
    graphCount: async (path: string) => {
      paths.push(path);
      const n = count(path);
      if (n instanceof Error) throw n;
      return n;
    },
    mapWithConcurrency,
    concurrency: 8,
    resetGraphStats: () => {},
    getGraphStats: () => ({ requests: 0, retries: 0, throttled: 0, serverErrors: 0, timeouts: 0 }),
  };
}

const at = (days: number) => new Date(NOW - days * DAY).toISOString();
const INTUNE = "0000000a-0000-0000-c000-000000000000";
const dev = (n: number, os: string, days: number | null, extra: Record<string, unknown> = {}) => ({
  id: `d000000${n}-0000-0000-0000-000000000000`,
  operatingSystem: os,
  accountEnabled: true,
  isManaged: true,
  mdmAppId: INTUNE,
  approximateLastSignInDateTime: days === null ? null : at(days),
  ...extra,
});
const D = (n: number) => dev(n, "", null).id;

/** The tenant's managed devices, as `/devices` with managedFilter returns them (properties readable). */
const TENANT = [dev(1, "Windows", 1), dev(2, "Windows", 29), dev(3, "MacMDM", 45), dev(4, "Android", null)];

/**
 * G1: five device members, of which D1 (Windows, active) and D3 (Mac, stale)
 * are Intune managed; 3 users, 2 licensed. G2: 4 users only. Under
 * Group.Read.All Graph hides member properties, so the fake answers member
 * reads by filter, as Graph does, with ids only.
 */
const count = (path: string): number => {
  const g1 = path.includes(G1);
  if (path.includes("microsoft.graph.device")) return g1 ? 5 : 0;
  if (path.includes("$filter")) return g1 ? 2 : 3;
  return g1 ? 3 : 4;
};
const list = (path: string): unknown[] | Error => {
  if (path.startsWith("/devices")) return TENANT;
  if (!path.includes(G1)) return [];
  const f = decodeURIComponent(path);
  const only = (...n: number[]) => n.map((i) => ({ id: D(i).toUpperCase() }));
  if (f.includes("'Windows'")) return only(1);
  if (f.includes("'Mac'")) return only(3);
  if (f.includes("operatingSystem")) return [];
  if (f.includes("ge 2026-11-03")) return only(1); // activeFilter: 30 days
  return only(1, 3);
};

describe("managedState", () => {
  it("matches activeFilter: active when signed in within 30 days, or with no sign-in recorded yet", () => {
    expect(activeFilter(NOW)).toContain("approximateLastSignInDateTime ge 2026-11-03T12:00:00Z");
    expect(managedState(dev(1, "Windows", 29), NOW)).toBe("active");
    expect(managedState(dev(1, "Windows", 31), NOW)).toBe("stale");
    expect(managedState(dev(1, "Windows", null), NOW)).toBe("active");
  });

  it("leaves out disabled devices and devices Intune does not manage", () => {
    expect(managedState(dev(1, "Windows", 1, { accountEnabled: false }), NOW)).toBeNull();
    expect(managedState(dev(1, "Windows", 1, { isManaged: false }), NOW)).toBeNull();
    expect(managedState(dev(1, "Windows", 1, { mdmAppId: "11111111-0000-0000-0000-000000000000" }), NOW)).toBeNull();
  });

  it("counts only what the device picker offers: nothing idle past 90 days", () => {
    expect(managedFilter(NOW)).toContain("approximateLastSignInDateTime ge 2026-09-04T12:00:00Z");
    expect(managedState(dev(1, "Windows", 90), NOW)).toBe("stale");
    expect(managedState(dev(1, "Windows", 91), NOW)).toBeNull();
    for (const days of [1, 45, 91, null]) {
      expect(managedState(dev(1, "Windows", days), NOW) !== null).toBe(
        isActiveIntuneDevice(dev(1, "Windows", days), NOW)
      );
    }
  });
});

describe("readManagedMembership / membershipCounts", () => {
  it("counts each group's Intune managed devices by filter, takes platforms from the tenant, and counts licensed users", async () => {
    const client = fakeClient(count, list);
    const ids = [G1, G2, G1, "virtual-all-devices", "virtual-all-users"];
    const m = await readManagedMembership(client, ids, NOW);
    if ("unavailable" in m) throw new Error("expected a read");
    expect([...(m.tenant?.active.keys() ?? [])].sort()).toEqual([D(1), D(2), D(4)]);
    expect([...(m.tenant?.stale ?? [])]).toEqual([[D(3), "macos"]]);
    expect([...(m.groups.get(G1)?.active ?? [])]).toEqual([[D(1), "windows"]]);
    expect([...(m.groups.get(G1)?.stale ?? [])]).toEqual([[D(3), "macos"]]);

    const c = membershipCounts(m, ids);
    expect(c.tenantActive).toBe(3);
    expect(c.tenantStale).toBe(1);
    expect(c.tenantUnavailable).toBeUndefined();
    expect(c.groups[G1]).toEqual({ devices: 5, active: 1, stale: 1, users: 3, licensedUsers: 2 });
    expect(c.groups[G2]).toEqual({ devices: 0, active: 0, stale: 0, users: 4, licensedUsers: 3 });
    expect(c.groups["virtual-all-devices"]).toEqual({ devices: 4, active: 3, stale: 1 });
    expect(c.groups["virtual-all-users"]).toEqual({ devices: 0, active: 0, stale: 0 });
    expect(c.failed).toBeUndefined();
    expect(c.activeDays).toBe(30);
    // G2 has no devices, so its members are never listed.
    expect(client.paths.some((p) => p.includes(G2) && p.includes("$select"))).toBe(false);
    // Intune's own device list, which needs a permission the tool does not ask for, is never read.
    expect(client.paths.some((p) => p.includes("managedDevices"))).toBe(false);
    // With the tenant read, platforms come from it: no per-platform member reads.
    expect(client.paths.some((p) => decodeURIComponent(p).includes("startswith"))).toBe(false);
  });

  it("still counts every group without Device.Read.All, leaving out only the tenant totals", async () => {
    const client = fakeClient(count, (p) =>
      p.startsWith("/devices") ? new GraphHttpError("forbidden", 403) : list(p)
    );
    const ids = [G1, "virtual-all-devices"];
    const res = await readGroupEndpoints(client, ids, NOW);
    if (!("counts" in res)) throw new Error("expected counts");
    expect(res.counts.groups[G1]).toEqual({ devices: 5, active: 1, stale: 1, users: 3, licensedUsers: 2 });
    expect(res.counts.groups["virtual-all-devices"]).toBeUndefined();
    expect(res.counts.tenantActive).toBeUndefined();
    expect(res.counts.tenantUnavailable?.reason).toBe("permission");
    expect(res.counts.tenantUnavailable?.detail).toContain("Device.Read.All");
  });

  it("counts users without the license split when Graph refuses the filter", async () => {
    const client = fakeClient((p) => (p.includes("$filter") ? new GraphHttpError("forbidden", 403) : count(p)), list);
    const res = await readGroupEndpoints(client, [G1, G2], NOW);
    if (!("counts" in res)) throw new Error("expected counts");
    expect(res.counts.groups[G1]).toEqual({ devices: 5, active: 1, stale: 1, users: 3 });
    expect(res.counts.groups[G2]).toEqual({ devices: 0, active: 0, stale: 0, users: 4 });
  });

  it("names a group that fails on its own instead of failing the read", async () => {
    const client = fakeClient((p) => (p.includes(G2) ? new GraphHttpError("gone", 404) : count(p)), list);
    const res = await readGroupEndpoints(client, [G1, G2, "not-a-guid"], NOW);
    if (!("counts" in res)) throw new Error("expected counts");
    expect(res.counts.groups[G1]).toBeDefined();
    expect(res.counts.groups[G2]).toBeUndefined();
    expect(res.counts.failed?.sort()).toEqual([G2, "not-a-guid"].sort());
    expect(client.paths.some((p) => p.includes("not-a-guid"))).toBe(false);
  });

  it("names Group.Read.All when Graph refuses the group reads", async () => {
    const res = await readGroupEndpoints(
      fakeClient((p) => (p.startsWith("/groups/") ? new GraphHttpError("forbidden", 403) : count(p)), list),
      [G1, G2],
      NOW
    );
    expect("unavailable" in res && res.unavailable.reason).toBe("permission");
    expect("unavailable" in res && res.unavailable.detail).toContain("Group.Read.All");
  });
});
