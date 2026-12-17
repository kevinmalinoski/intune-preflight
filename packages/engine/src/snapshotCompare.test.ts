import { describe, expect, it } from "vitest";
import { computeSimulation } from "./baseline.js";
import type { TenantData } from "./tenantData.js";
import { demoTenantData } from "./demo/demoTenant.js";
import { compareSettingCoverage, coverageInputsFromPolicies } from "./settingCoverage.js";
import { simulationOptionsFor, type SnapshotEndpoint } from "./snapshot.js";
import { coverageByPolicy, snapshotChanges, tenantChanges } from "./snapshotCompare.js";
import { APPLIED_IN_SIMULATION, policiesInScope } from "./compareScope.js";
import { maskSimulation } from "./snapshot.js";

const endpoint: SnapshotEndpoint = {
  platform: "windows",
  groupIds: ["grp-corp-win", "grp-autopilot"],
  deviceFilterIds: ["flt-corp-owned"],
  unassignedPolicyIds: [],
  isAutopilotDevice: false,
  groupTag: "",
};
const EDGE = "device_vendor_msft_policy_config_microsoft_edge~policy~microsoft_edge_importsavedpasswords";
/** Applies now, but not a month ago. */
const NEW_POLICY = "pol-corp-chrome-update";
/** A copy of the Edge policy that only existed a month ago. */
const DELETED_POLICY = "pol-old-edge";

/** The demo tenant a month earlier: one policy not yet made, one since deleted, one setting at another value. */
function demoTenantLastMonth(): TenantData {
  const now = demoTenantData();
  const edge = now.policies.find((p) => p.id === "pol-oib-edge-security")!;
  const policies = now.policies
    .filter((p) => p.id !== NEW_POLICY)
    .map((p) =>
      p.id === edge.id
        ? {
            ...p,
            settings: p.settings.map((s) =>
              s.settingId === EDGE ? { ...s, value: "Enabled", rawValue: `${EDGE}_1` } : s
            ),
          }
        : p
    );
  const old = { ...edge, id: DELETED_POLICY, displayName: "Old Edge", settings: edge.settings.slice(0, 1) };
  return { ...now, policies: [...policies, old] };
}

const simulate = (tenant = demoTenantData()) => computeSimulation(tenant, simulationOptionsFor(endpoint));

describe("snapshotChanges", () => {
  it("counts everything unchanged for the same simulation", () => {
    const sim = simulate();
    const c = snapshotChanges(sim, sim);
    expect(c.overall.total).toBe(sim.settings.length);
    expect(c.overall.unchanged).toBe(sim.settings.length);
    expect(c.unchangedShare).toBe(1);
    expect(c.policies.every((p) => p.applies === "both" && p.counts.unchanged === p.counts.total)).toBe(true);
  });

  it("groups the month-old copy's edits under their policies, changed policies first", () => {
    const c = snapshotChanges(simulate(demoTenantLastMonth()), simulate());
    expect(c.diff.identical).toBe(false);
    expect(c.overall.total).toBe(c.overall.changed + c.overall.added + c.overall.removed + c.overall.unchanged);
    expect(c.unchangedShare).toBeLessThan(1);
    expect(c.policies.find((p) => p.id === DELETED_POLICY)?.applies).toBe("then");
    expect(c.policies.find((p) => p.id === NEW_POLICY)?.applies).toBe("now");
    const edgeId = EDGE;
    const edge = c.policies.find((p) => p.settings.some((s) => s.settingId === edgeId));
    expect(edge?.settings.find((s) => s.settingId === edgeId)?.status).toBe("changed");
    // Changed first in the list, and in each policy's settings.
    const firstUnchanged = c.policies.findIndex((p) => p.applies === "both" && p.counts.unchanged === p.counts.total);
    expect(c.policies.slice(firstUnchanged).every((p) => p.counts.unchanged === p.counts.total)).toBe(true);
    expect(edge?.settings[0].status).not.toBe("unchanged");
  });
});

describe("coverageByPolicy", () => {
  it("lists each baseline setting under its policy with a coverage share", () => {
    const report = compareSettingCoverage(
      coverageInputsFromPolicies(demoTenantLastMonth().policies, { platform: "windows" }),
      coverageInputsFromPolicies(demoTenantData().policies, { platform: "windows" })
    );
    const groups = coverageByPolicy(report);
    expect(groups.length).toBeGreaterThan(0);
    for (const g of groups) {
      expect(g.counts.total).toBe(g.rows.length);
      expect(g.coverage).toBeCloseTo(g.counts.match / g.counts.total);
    }
    const edge = groups.find((g) => g.id === "pol-oib-edge-security");
    expect(edge?.rows.find((r) => r.key === `def:${EDGE}`)?.status).toBe("different");
    expect(edge!.coverage).toBeLessThan(1);
  });
});

describe("tenantChanges", () => {
  it("diffs every policy for the platform by id, whatever any endpoint gets", () => {
    const then = demoTenantLastMonth().policies;
    const now = demoTenantData().policies;
    const c = tenantChanges(then, now, "windows");
    expect(c.policies.find((p) => p.id === NEW_POLICY)?.applies).toBe("now");
    expect(c.policies.find((p) => p.id === DELETED_POLICY)?.applies).toBe("then");
    const edge = c.policies.find((p) => p.id === "pol-oib-edge-security")!;
    expect(edge.counts.changed).toBe(1);
    expect(edge.settings[0]).toMatchObject({ settingId: EDGE, status: "changed" });
    expect(c.diff.policies.added.map((p) => p.id)).toEqual([NEW_POLICY]);
    expect(c.policies.every((p) => now.concat(then).find((x) => x.id === p.id)?.platform === "windows")).toBe(true);
    expect(tenantChanges(now, now, "windows").diff.identical).toBe(true);
  });
});

describe("policiesInScope", () => {
  it("keeps every policy for the whole tenant, and only the applied ones, all counted assigned, when loaded", () => {
    const all = demoTenantData().policies;
    expect(policiesInScope(all)).toBe(all);
    const unassigned = all.find((p) => p.assignedGroupIds.length === 0)!;
    const assigned = all.find((p) => p.assignedGroupIds.length > 0)!;
    const loaded = policiesInScope(all, [unassigned.id, assigned.id]);
    expect(loaded.map((p) => p.id)).toEqual(all.filter((p) => p === unassigned || p === assigned).map((p) => p.id));
    expect(loaded.find((p) => p.id === unassigned.id)?.assignedGroupIds).toEqual([APPLIED_IN_SIMULATION]);
    expect(loaded.find((p) => p.id === assigned.id)).toBe(assigned);
  });
});

describe("maskSimulation", () => {
  it("leaves a simulation with no scripts as it is", () => {
    const sim = simulate();
    expect(snapshotChanges(sim, maskSimulation(sim)).diff.identical).toBe(true);
  });
});
