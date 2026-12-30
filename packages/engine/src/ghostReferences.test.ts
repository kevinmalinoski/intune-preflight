import { describe, expect, it } from "vitest";
import type { IntuneApp, IntunePolicy } from "@intune-preflight/shared";
import { buildAssignmentReport } from "./baseline.js";
import type { TenantData } from "./tenantData.js";

const policy = (over: Partial<IntunePolicy> & Pick<IntunePolicy, "id">): IntunePolicy => ({
  kind: "compliancePolicy",
  displayName: over.id,
  platform: "windows",
  settings: [],
  assignedGroupIds: [],
  excludedGroupIds: [],
  assignmentFilters: [],
  ...over,
});

const tenant = (over: Partial<TenantData> = {}): TenantData => ({
  policies: [],
  groups: [
    { id: "live", displayName: "Live" },
    { id: "gone", displayName: "⚠ Deleted group (gone…)", unresolved: "deleted" },
  ],
  autopilotProfiles: [],
  assignmentFilters: [],
  ...over,
});

describe("ghost references", () => {
  it("finds includes and excludes on every platform, whatever platform the report is for", () => {
    const data = tenant({
      policies: [
        policy({
          id: "a",
          platform: "macos",
          assignedGroupIds: ["gone"],
          portalUrl: "https://intune.microsoft.com/#a",
        }),
        policy({ id: "b", assignedGroupIds: ["live"], excludedGroupIds: ["gone"] }),
        policy({ id: "c", assignedGroupIds: ["live"] }),
      ],
    });
    const { groups } = buildAssignmentReport(data, "ios").ghosts;
    expect(groups).toHaveLength(1);
    expect(groups[0].references.map((r) => [r.objectId, r.usage, r.portalUrl])).toEqual([
      ["a", "Include", "https://intune.microsoft.com/#a"],
      ["b", "Exclude", undefined],
    ]);
  });

  it("finds apps and Autopilot profiles, which the manifest's own rows leave out", () => {
    const app: IntuneApp = {
      id: "app",
      displayName: "App",
      appType: "Win32 app",
      family: "win32",
      platform: "windows",
      assignments: [
        { intent: "required", groupId: "gone", exclude: false },
        { intent: "available", groupId: "gone", exclude: true },
        { intent: "required", groupId: "live", exclude: false },
      ],
    };
    const report = buildAssignmentReport(
      tenant({
        apps: [app],
        autopilotProfiles: [
          {
            id: "dpp",
            displayName: "Prep",
            osLabel: "Windows 11",
            generation: "v2",
            assignedGroupIds: ["live"],
            excludedGroupIds: [],
            deviceGroupId: "gone",
            settings: [{ label: "Device group", value: "x", groupId: "gone" }],
          },
        ],
      })
    );
    expect(report.rows).toHaveLength(0);
    expect(report.ghosts.groups[0].references.map((r) => [r.objectId, r.usage])).toEqual([
      ["app", "Required"],
      ["app", "Available (exclude)"],
      ["dpp", "Device group"],
    ]);
  });

  it("keeps failed lookups apart from deleted groups, including an older snapshot's shared label", () => {
    const { groups } = buildAssignmentReport(
      tenant({
        groups: [
          { id: "old", displayName: "⚠ Deleted or inaccessible group (old…)" },
          { id: "failed", displayName: "⚠ Group lookup failed (failed…)", unresolved: "unconfirmed" },
          { id: "gone", displayName: "⚠ Deleted group (gone…)", unresolved: "deleted" },
        ],
      })
    ).ghosts;
    expect(groups.map((g) => [g.groupId, g.status])).toEqual([
      ["gone", "deleted"],
      ["failed", "unconfirmed"],
      ["old", "unconfirmed"],
    ]);
  });

  it("says what was not checked, so an empty list is not read as a clean tenant", () => {
    const { groups, gaps } = buildAssignmentReport(
      tenant({ groups: [], warnings: ["x"], appsUnavailable: { reason: "permission", detail: "Grant it." } })
    ).ghosts;
    expect(groups).toEqual([]);
    expect(gaps).toHaveLength(2);
    expect(gaps[1]).toContain("Grant it.");
  });
});
