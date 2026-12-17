import { describe, expect, it } from "vitest";
import type { GroupEndpointCounts, PolicyReachRow } from "@intune-preflight/shared";
import {
  endpointCell,
  endpointSortValue,
  managedShareLabel,
  managedTitle,
  reachNotes,
  usersTitle,
} from "./managedView.ts";

const COUNTS: GroupEndpointCounts = {
  tenantActive: 200,
  tenantStale: 50,
  groups: {
    kiosk: { devices: 70, active: 50, stale: 12, users: 0, licensedUsers: 0 },
    mixed: { devices: 3, active: 1, stale: 0, users: 4, licensedUsers: 3 },
    users: { devices: 0, active: 0, stale: 0, users: 25, licensedUsers: 20 },
    unlicensable: { devices: 0, active: 0, stale: 0, users: 9 },
    empty: { devices: 0, active: 0, stale: 0, users: 0 },
    "virtual-all-devices": { devices: 250, active: 200, stale: 50 },
    "virtual-all-users": { devices: 0, active: 0, stale: 0 },
  },
  failed: ["broken"],
  activeDays: 30,
  readAt: "2026-12-03T12:00:00Z",
};

describe("endpointCell", () => {
  it("counts a device group's managed devices, active and stale, as a share of the tenant's", () => {
    const cell = endpointCell("kiosk", COUNTS);
    expect(cell).toMatchObject({ kind: "counted", hasDevices: true, managed: 62, stale: 12, hasUsers: false });
    expect(managedShareLabel(cell)).toBe("25%");
    expect(managedTitle(cell, COUNTS)).toBe(
      "62 Intune managed devices of the tenant's 250: 50 signed in within 30 days, 12 stale."
    );
  });

  it("shows counts without a share when the tenant could not be counted", () => {
    const { tenantActive: _a, tenantStale: _s, ...rest } = COUNTS;
    const noTenant = { ...rest, tenantUnavailable: { reason: "permission" as const, detail: "Grant Device.Read.All" } };
    const cell = endpointCell("kiosk", noTenant);
    expect(cell).toMatchObject({ kind: "counted", managed: 62 });
    expect(managedShareLabel(cell)).toBeNull();
    expect(managedTitle(cell, noTenant)).toBe("62 Intune managed devices: 50 signed in within 30 days, 12 stale.");
    expect(endpointCell("virtual-all-devices", noTenant)).toEqual({
      kind: "tenantUnavailable",
      detail: "Grant Device.Read.All",
    });
  });

  it("is the whole tenant for All Devices", () => {
    expect(managedShareLabel(endpointCell("virtual-all-devices", COUNTS))).toBe("100%");
  });

  it("shows a user group's licensed users and does not guess at their devices", () => {
    const users = endpointCell("users", COUNTS);
    expect(users).toMatchObject({ kind: "counted", hasDevices: false, hasUsers: true, users: 20, licensed: true });
    expect(managedShareLabel(users)).toBeNull();
    expect(endpointCell("virtual-all-users", COUNTS)).toEqual({ kind: "allUsers" });
  });

  it("falls back to every user when the license count is missing, and says so", () => {
    const cell = endpointCell("unlicensable", COUNTS);
    expect(cell).toMatchObject({ users: 9, licensed: false });
    expect(usersTitle(cell)).toContain("all of them are counted");
    expect(usersTitle(endpointCell("users", COUNTS))).toContain("Intune license");
  });

  it("names a group Graph could not count, and one with no members", () => {
    expect(endpointCell("gone", COUNTS)).toEqual({ kind: "unknown" });
    expect(endpointCell("broken", COUNTS)).toEqual({ kind: "unknown" });
    expect(endpointCell("empty", COUNTS)).toEqual({ kind: "empty" });
  });
});

describe("endpointSortValue", () => {
  it("puts a real zero above a group the column does not apply to", () => {
    const order = (column: "managed" | "users") =>
      ["users", "empty", "gone", "kiosk", "mixed"]
        .map((id) => ({ id, v: endpointSortValue(endpointCell(id, COUNTS), column) }))
        .sort((a, b) => b.v - a.v)
        .map((x) => x.id);
    expect(order("managed")).toEqual(["kiosk", "mixed", "empty", "users", "gone"]);
    expect(order("users")).toEqual(["users", "mixed", "empty", "kiosk", "gone"]);
    expect(endpointSortValue(endpointCell("kiosk", COUNTS), "stale")).toBe(12);
  });
});

describe("reachNotes", () => {
  it("says what a policy's numbers leave out", () => {
    const row: PolicyReachRow = {
      policyId: "p",
      policyName: "P",
      kind: "settingsCatalog",
      platform: "windows",
      active: 1,
      stale: 0,
      share: 0.1,
      includeGroups: 3,
      excludeGroups: 1,
      allDevices: true,
      userGroups: 2,
      uncounted: 1,
      userExclusions: true,
    };
    expect(reachNotes(row)).toEqual([
      "All Devices",
      "+ 2 user groups not counted",
      "user exclusions not subtracted",
      "1 group could not be read",
    ]);
  });
});
