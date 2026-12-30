import { describe, expect, it } from "vitest";
import type { AssignmentReport, AssignmentReportRow, GroupEndpointCounts, Platform } from "@intune-preflight/shared";
import { buildPolicyReach, type ReachDeviceSets } from "./policyReach.js";

const row = (policyId: string, groupId: string, assignment: "Include" | "Exclude", platform: Platform = "windows") =>
  ({
    policyId,
    policyName: policyId.toUpperCase(),
    kind: "settingsCatalog",
    platform,
    assignment,
    groupId,
    groupName: groupId,
    groupKind: "assigned",
  }) as AssignmentReportRow;

const report = (rows: AssignmentReportRow[]): AssignmentReport => ({
  rows,
  ghosts: { groups: [], gaps: [] },
  groupOverlaps: [],
  totals: { policies: 0, assigned: 0, unassigned: 0, groupsTargeted: 0 },
});

const sets = (active: [string, Platform][], stale: [string, Platform][] = []): ReachDeviceSets => ({
  active: new Map(active),
  stale: new Map(stale),
});

const COUNTS: GroupEndpointCounts = {
  tenantActive: 99,
  tenantStale: 9,
  groups: {
    g1: { devices: 3, active: 2, stale: 1, users: 0 },
    g2: { devices: 2, active: 2, stale: 0, users: 0 },
    ex: { devices: 1, active: 1, stale: 0, users: 3 },
    users: { devices: 0, active: 0, stale: 0, users: 40 },
    empty: { devices: 0, active: 0, stale: 0, users: 0 },
    "virtual-all-devices": { devices: 6, active: 4, stale: 1 },
  },
  activeDays: 30,
  readAt: "2026-12-03T12:00:00Z",
};

const DEVICES = {
  tenant: sets(
    [
      ["a", "windows"],
      ["b", "windows"],
      ["c", "windows"],
      ["m", "macos"],
    ],
    [["s", "windows"]]
  ),
  groups: new Map([
    [
      "g1",
      sets(
        [
          ["a", "windows"],
          ["m", "macos"],
        ],
        [["s", "windows"]]
      ),
    ],
    [
      "g2",
      sets([
        ["a", "windows"],
        ["b", "windows"],
      ]),
    ],
    ["ex", sets([["b", "windows"]])],
  ]),
  failed: ["broken"],
};

describe("buildPolicyReach", () => {
  it("counts each device once, subtracts excludes, and keeps to the policy's platform", () => {
    const r = buildPolicyReach(
      report([row("p", "g1", "Include"), row("p", "g2", "Include"), row("p", "ex", "Exclude")]),
      COUNTS,
      DEVICES
    );
    const p = r.rows[0];
    // a (twice) and b, less b excluded; m is a Mac.
    expect(p.active).toBe(1);
    expect(p.stale).toBe(1);
    // The share is of the tenant's managed Windows devices: a, b and c active, one stale.
    expect(r.tenantActive).toBe(3);
    expect(r.tenantStale).toBe(1);
    // Its managed devices, active and stale: 2 of 4.
    expect(p.share).toBeCloseTo(2 / 4);
    expect(p.includeGroups).toBe(2);
    expect(p.excludeGroups).toBe(1);
    // ex has users: excluding them is not something device ids can show.
    expect(p.userExclusions).toBe(true);
  });

  it("leaves out shares and All Devices, and says so, when the tenant could not be counted", () => {
    const { tenantActive: _a, tenantStale: _s, ...rest } = COUNTS;
    const unavailable = { reason: "permission" as const, detail: "Grant Device.Read.All" };
    const r = buildPolicyReach(
      report([row("p", "g2", "Include"), row("p", "virtual-all-devices", "Include"), row("q", "g1", "Include")]),
      { ...rest, tenantUnavailable: unavailable },
      { ...DEVICES, tenant: null }
    );
    const p = r.rows.find((x) => x.policyId === "p");
    expect(p).toMatchObject({ active: 2, allDevices: true, allDevicesUncounted: true, uncounted: 0 });
    expect(p?.share).toBeUndefined();
    expect(r.tenantActive).toBeUndefined();
    expect(r.tenantUnavailable).toEqual(unavailable);
  });

  it("reaches the whole tenant through All Devices, and notes what it cannot count", () => {
    const r = buildPolicyReach(
      report([
        row("all", "virtual-all-devices", "Include"),
        row("all", "g2", "Exclude"),
        row("u", "users", "Include"),
        row("u", "virtual-all-users", "Include"),
        row("u", "broken", "Include"),
        row("u", "empty", "Include"),
      ]),
      COUNTS,
      DEVICES
    );
    expect(r.rows.map((x) => x.policyId)).toEqual(["all", "u"]);
    expect(r.rows[0]).toMatchObject({ active: 1, stale: 1, allDevices: true, userGroups: 0 });
    expect(r.rows[1]).toMatchObject({ active: 0, userGroups: 2, uncounted: 1, allDevices: false });
  });

  it("carries the policy's admin-center link, and leaves it out when there is none", () => {
    const linked = { ...row("p1", "g1", "Include"), portalUrl: "https://intune.microsoft.com/#view/x" };
    const r = buildPolicyReach(report([linked, row("p2", "g1", "Include")]), COUNTS, DEVICES);
    expect(r.rows.find((x) => x.policyId === "p1")?.portalUrl).toBe("https://intune.microsoft.com/#view/x");
    expect(r.rows.find((x) => x.policyId === "p2")).not.toHaveProperty("portalUrl");
  });
});
