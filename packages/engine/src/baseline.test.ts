import { describe, expect, it } from "vitest";
import type { AutopilotProfile, CspSetting, IntuneGroup, IntunePolicy, ResolutionRule } from "@intune-preflight/shared";
import { UNASSIGNED_SOURCE_GROUP } from "@intune-preflight/shared";
import {
  assignedGroupIds,
  assignmentReportToCsv,
  assignmentReportToXlsx,
  buildAssignmentReport,
  computeSimulation,
  listUnassignedPolicies,
  simulationToCsv,
  simulationToXlsx,
} from "./baseline.js";
import { VIRTUAL_GROUP_ALL_DEVICES } from "./normalize.js";
import type { TenantData } from "./tenantData.js";

// `resolution` is what the real normalizer stamps on a setting whose policy type
// doesn't resolve by one policy overriding another (see resolutionRuleFor).
// Omitted, a setting behaves like an ordinary device-config setting: a
// disagreement over it is a genuine conflict.
const setting = (settingId: string, value: string, resolution?: ResolutionRule): CspSetting => ({
  settingId,
  cspArea: "Test",
  displayName: settingId,
  value,
  resolution,
});

const policy = (over: Partial<IntunePolicy> & Pick<IntunePolicy, "id">): IntunePolicy => ({
  kind: "deviceConfiguration",
  displayName: over.id,
  platform: "windows",
  settings: [],
  assignedGroupIds: [],
  excludedGroupIds: [],
  assignmentFilters: [],
  ...over,
});

const group = (id: string, over: Partial<IntuneGroup> = {}): IntuneGroup => ({ id, displayName: id, ...over });

const tenant = (over: Partial<TenantData> = {}): TenantData => ({
  policies: [],
  groups: [],
  autopilotProfiles: [],
  assignmentFilters: [],
  ...over,
});

describe("computeSimulation", () => {
  it("includes a policy assigned to a selected group", () => {
    const data = tenant({
      groups: [group("g1")],
      policies: [policy({ id: "p1", assignedGroupIds: ["g1"], settings: [setting("s1", "on")] })],
    });
    const sim = computeSimulation(data, { selectedGroupIds: ["g1"], platform: "windows" });
    expect(sim.policies.map((p) => p.id)).toContain("p1");
    expect(sim.settings.map((s) => s.settingId)).toContain("s1");
  });

  it("an include filter drops the policy by default and applies it when the device matches", () => {
    const data = tenant({
      groups: [group("g1")],
      policies: [
        policy({
          id: "p1",
          assignedGroupIds: ["g1"],
          assignmentFilters: [{ groupId: "g1", filterId: "f1", filterType: "include" }],
          settings: [setting("s1", "on")],
        }),
      ],
    });
    // Device does NOT match the include filter -> not applied, flagged with the filter type.
    const off = computeSimulation(data, { selectedGroupIds: ["g1"], platform: "windows" });
    expect(off.policies.map((p) => p.id)).not.toContain("p1");
    expect(off.excludedPolicies.find((p) => p.id === "p1")?.excludedByFilter?.filterType).toBe("include");
    // Device matches the include filter -> applies.
    const on = computeSimulation(data, { selectedGroupIds: ["g1"], platform: "windows", deviceFilterIds: ["f1"] });
    expect(on.policies.map((p) => p.id)).toContain("p1");
  });

  it("applies exclude-wins over include", () => {
    const data = tenant({
      groups: [group("g1")],
      policies: [policy({ id: "p1", assignedGroupIds: [VIRTUAL_GROUP_ALL_DEVICES.id], excludedGroupIds: ["g1"] })],
    });
    const sim = computeSimulation(data, { selectedGroupIds: ["g1"], platform: "windows" });
    expect(sim.policies.map((p) => p.id)).not.toContain("p1");
    expect(sim.excludedPolicies.map((p) => p.id)).toContain("p1");
  });

  it("always applies All Devices, even with no groups selected", () => {
    const data = tenant({
      policies: [policy({ id: "p1", assignedGroupIds: [VIRTUAL_GROUP_ALL_DEVICES.id] })],
    });
    const sim = computeSimulation(data, { selectedGroupIds: [], platform: "windows" });
    expect(sim.policies.map((p) => p.id)).toContain("p1");
  });

  it("filters out policies of a different platform", () => {
    const data = tenant({
      groups: [group("g1")],
      policies: [
        policy({ id: "win", platform: "windows", assignedGroupIds: ["g1"] }),
        policy({ id: "mac", platform: "macos", assignedGroupIds: ["g1"] }),
      ],
    });
    const sim = computeSimulation(data, { selectedGroupIds: ["g1"], platform: "windows" });
    const ids = sim.policies.map((p) => p.id);
    expect(ids).toContain("win");
    expect(ids).not.toContain("mac");
  });

  it("flags a genuine conflict (same setting, different values)", () => {
    const data = tenant({
      groups: [group("g1")],
      policies: [
        policy({ id: "a", assignedGroupIds: ["g1"], settings: [setting("s1", "on")] }),
        policy({ id: "b", assignedGroupIds: ["g1"], settings: [setting("s1", "off")] }),
      ],
    });
    const sim = computeSimulation(data, { selectedGroupIds: ["g1"], platform: "windows" });
    expect(sim.conflicts.map((c) => c.settingId)).toContain("s1");
  });

  it("flags the merged row of a conflicted setting, and does not flag an agreed one", () => {
    // The baseline carries ONE row per setting, so a conflicted row's `value` is
    // whichever policy the merge reached first -- not a computed winner. The flag
    // is what tells a JSON/API consumer to go read `conflicts` instead.
    const data = tenant({
      groups: [group("g1")],
      policies: [
        policy({ id: "a", assignedGroupIds: ["g1"], settings: [setting("s1", "on"), setting("agreed", "yes")] }),
        policy({ id: "b", assignedGroupIds: ["g1"], settings: [setting("s1", "off"), setting("agreed", "yes")] }),
      ],
    });
    const sim = computeSimulation(data, { selectedGroupIds: ["g1"], platform: "windows" });
    expect(sim.settings.find((s) => s.settingId === "s1")?.conflicted).toBe(true);
    // An overlap (same value from both policies) is redundancy, not disagreement.
    expect(sim.settings.find((s) => s.settingId === "agreed")?.conflicted).toBeUndefined();
    // Every flagged setting is cross-referenceable in `conflicts`.
    for (const flagged of sim.settings.filter((s) => s.conflicted)) {
      expect(sim.conflicts.map((c) => c.settingId)).toContain(flagged.settingId);
    }
  });

  it("carries every contributing source kind on a conflict, not just the merged one", () => {
    // What the merged row's own sourceKind can't answer: "is a legacy Endpoint
    // Security intent involved in this setting at all?" -- which is exactly what
    // the baseline panel's "Legacy policies" view asks. The answer has to come
    // from the conflict's values, so each one carries its own sourceKind.
    const data = tenant({
      groups: [group("g1")],
      policies: [
        policy({ id: "modern", kind: "settingsCatalog", assignedGroupIds: ["g1"], settings: [setting("s1", "on")] }),
        policy({ id: "legacy", kind: "endpointSecurity", assignedGroupIds: ["g1"], settings: [setting("s1", "off")] }),
      ],
    });
    const sim = computeSimulation(data, { selectedGroupIds: ["g1"], platform: "windows" });
    const conflict = sim.conflicts.find((c) => c.settingId === "s1");
    expect(conflict?.values.map((v) => v.sourceKind).sort()).toEqual(["endpointSecurity", "settingsCatalog"]);
    // The merged row alone only ever names ONE of them -- hence the view keying
    // on the conflict's values rather than on this.
    expect(sim.settings.find((s) => s.settingId === "s1")?.sourceKind).toBe("settingsCatalog");
  });

  it("carries every contributing source kind on an overlap too", () => {
    const data = tenant({
      groups: [group("g1")],
      policies: [
        policy({ id: "modern", kind: "settingsCatalog", assignedGroupIds: ["g1"], settings: [setting("s1", "on")] }),
        policy({ id: "legacy", kind: "endpointSecurity", assignedGroupIds: ["g1"], settings: [setting("s1", "on")] }),
      ],
    });
    const sim = computeSimulation(data, { selectedGroupIds: ["g1"], platform: "windows" });
    const overlap = sim.overlaps.find((o) => o.settingId === "s1");
    expect(overlap?.sourcePolicies.map((sp) => sp.sourceKind).sort()).toEqual(["endpointSecurity", "settingsCatalog"]);
  });

  it("suppresses conflicts and overlaps off Windows (only trustworthy there)", () => {
    const data = tenant({
      groups: [group("g1")],
      policies: [
        policy({ id: "a", platform: "macos", assignedGroupIds: ["g1"], settings: [setting("s1", "on")] }),
        policy({ id: "b", platform: "macos", assignedGroupIds: ["g1"], settings: [setting("s1", "off")] }),
      ],
    });
    const sim = computeSimulation(data, { selectedGroupIds: ["g1"], platform: "macos" });
    // The conflicting setting is still merged into the baseline...
    expect(sim.settings.map((s) => s.settingId)).toContain("s1");
    // ...but not reported as a conflict/overlap off Windows.
    expect(sim.conflicts).toEqual([]);
    expect(sim.overlaps).toEqual([]);
    // And the per-setting flag follows the same gate, so it never points at the
    // deliberately empty `conflicts` list.
    expect(sim.settings.find((s) => s.settingId === "s1")?.conflicted).toBeUndefined();
  });

  it("reports each policy's own settingsCount even when settings collide", () => {
    // Two Feature Update profiles set the same settingId to different values;
    // the merge keeps one entry, but both must still report their own count.
    // The settings carry the real feature-update resolution rule, so this stays
    // the scenario it is named after rather than quietly becoming a
    // generic-conflict test -- asserted below, where it is NOT a conflict.
    const fu = (v: string) => setting("windowsFeatureUpdateProfile:featureUpdateVersion", v, "latest-version-wins");
    const data = tenant({
      groups: [group("g1")],
      policies: [
        policy({ id: "v24h2", assignedGroupIds: ["g1"], settings: [fu("24H2")] }),
        policy({ id: "v25h2", assignedGroupIds: ["g1"], settings: [fu("25H2")] }),
      ],
    });
    const sim = computeSimulation(data, { selectedGroupIds: ["g1"], platform: "windows" });
    expect(sim.settings).toHaveLength(1); // merged/deduped
    expect(sim.policies.find((p) => p.id === "v24h2")?.settingsCount).toBe(1);
    expect(sim.policies.find((p) => p.id === "v25h2")?.settingsCount).toBe(1);
    expect(sim.conflicts).toEqual([]);
    expect(sim.layered).toHaveLength(1);
  });

  it("reports several Feature Update profiles as layered, not as a conflict, and names no winner", () => {
    // The reported case: three profiles targeting one device, naming three
    // versions. Windows Update evaluates all applicable policies and offers the
    // latest applicable version -- so "Intune applies neither value", which is
    // what a conflict means in this tool, is false here.
    const fu = (v: string) => setting("windowsFeatureUpdateProfile:featureUpdateVersion", v, "latest-version-wins");
    const data = tenant({
      groups: [group("g1")],
      policies: [
        policy({ id: "fu-24h2", displayName: "FU 24H2", assignedGroupIds: ["g1"], settings: [fu("24H2")] }),
        policy({ id: "fu-25h2", displayName: "FU 25H2", assignedGroupIds: ["g1"], settings: [fu("25H2")] }),
        policy({ id: "fu-26h2", displayName: "FU 26H2", assignedGroupIds: ["g1"], settings: [fu("26H2")] }),
      ],
    });
    const sim = computeSimulation(data, { selectedGroupIds: ["g1"], platform: "windows" });

    expect(sim.conflicts).toEqual([]);
    expect(sim.overlaps).toEqual([]);
    const layered = sim.layered.find((l) => l.settingId === "windowsFeatureUpdateProfile:featureUpdateVersion");
    expect(layered?.rule).toBe("latest-version-wins");
    // Every contributing version is listed, with equal standing.
    expect(layered?.values.map((v) => v.value).sort()).toEqual(["24H2", "25H2", "26H2"]);

    const row = sim.settings.find((s) => s.settingId === "windowsFeatureUpdateProfile:featureUpdateVersion");
    expect(row?.layered).toBe(true);
    expect(row?.conflicted).toBeUndefined();
    // THE LINE THAT MUST HOLD: the merged row's single value is still the first
    // contributing policy the load happened to reach -- NOT the value the rule
    // would select. 26H2 is the latest here, so a merge that quietly started
    // applying the rule would surface exactly as this assertion failing.
    expect(row?.value).toBe("24H2");
    expect(row?.sourcePolicyName).toBe("FU 24H2");
  });

  it("lists a layered setting's values in ascending natural order, whatever order the policies loaded in", () => {
    // Graph returned 24H2, 26H2, 25H2 on a real tenant, and the list read as
    // unsorted. The order is for scanning only -- it ranks nothing.
    const fu = (v: string) => setting("windowsFeatureUpdateProfile:featureUpdateVersion", v, "latest-version-wins");
    const data = tenant({
      groups: [group("g1")],
      policies: [
        policy({ id: "fu-24h2", displayName: "FU 24H2", assignedGroupIds: ["g1"], settings: [fu("24H2")] }),
        policy({ id: "fu-26h2", displayName: "FU 26H2", assignedGroupIds: ["g1"], settings: [fu("26H2")] }),
        policy({ id: "fu-25h2", displayName: "FU 25H2", assignedGroupIds: ["g1"], settings: [fu("25H2")] }),
      ],
    });
    const sim = computeSimulation(data, { selectedGroupIds: ["g1"], platform: "windows" });

    expect(sim.layered[0]?.values.map((v) => v.value)).toEqual(["24H2", "25H2", "26H2"]);
    expect(sim.layered[0]?.values.map((v) => v.sourcePolicyName)).toEqual(["FU 24H2", "FU 25H2", "FU 26H2"]);
  });

  describe("Windows Autopatch", () => {
    const ring = (id: string, name: string, deadline: string) =>
      policy({ id, displayName: name, assignedGroupIds: ["g1"], settings: [setting("wu:deadline", deadline)] });
    const run = (...policies: IntunePolicy[]) =>
      computeSimulation(tenant({ groups: [group("g1")], policies }), { selectedGroupIds: ["g1"], platform: "windows" });

    it("leaves Autopatch rings out of conflicts and overlaps, and counts them for the note", () => {
      const sim = run(
        ring("r1", "Windows Autopatch Update Policy - Ring1", "2"),
        ring("r2", "Windows Autopatch Update Policy - Ring2", "5"),
        ring("r3", "Windows Autopatch Update Policy - Ring3", "5"),
        ring("own", "End User - Device Update Policy", "7")
      );
      expect(sim.conflicts).toEqual([]);
      expect(sim.overlaps).toEqual([]);
      expect(sim.layered).toEqual([]);
      expect(sim.autopatchPolicies).toBe(3);
      expect(sim.autopatchRings).toEqual([]);
      // The customer's own ring is the row shown, unflagged.
      expect(sim.settings.map((x) => [x.sourcePolicyId, x.value, x.conflicted])).toEqual([["own", "7", undefined]]);
    });

    it("still shows a setting only Autopatch configures, and still checks other policies", () => {
      const sim = run(
        ring("r1", "Windows Autopatch Update Policy - Ring1", "2"),
        ring("a", "My ring A", "3"),
        ring("b", "My ring B", "4")
      );
      expect(sim.conflicts.map((c) => c.values.map((v) => v.sourcePolicyId))).toEqual([["a", "b"]]);
      expect(run(ring("r1", "Windows Autopatch - Ring1", "2")).settings).toHaveLength(1);
      expect(run(ring("a", "My ring A", "3")).autopatchPolicies).toBeUndefined();
    });

    it("names the Autopatch ring groups the endpoint is in", () => {
      const sim = computeSimulation(
        tenant({
          groups: [
            group("g1", { displayName: "Windows Autopatch - Ring2" }),
            group("g2", { displayName: "Windows Autopatch - Devices All" }),
            group("g3", { displayName: "Windows Autopatch - Parent Group" }),
          ],
          policies: [
            policy({
              id: "r2",
              displayName: "Windows Autopatch Update Policy - Windows Autopatch - Ring2",
              assignedGroupIds: ["g1"],
              settings: [setting("wu:deadline", "2")],
            }),
          ],
        }),
        { selectedGroupIds: ["g3", "g2", "g1"], platform: "windows" }
      );
      expect(sim.autopatchRings).toEqual(["Windows Autopatch - Ring2"]);
    });
  });

  describe("App Control for Business", () => {
    const AC = "device_vendor_msft_policy_config_applicationcontrolv2_";
    const build = (kind: "built_in_controls" | "upload_xml"): CspSetting => ({
      ...setting(`${AC}buildoptions`, kind === "upload_xml" ? "XML upload" : "Built-in controls"),
      rawValue: `${AC}buildoptions_${kind}_selected`,
    });
    const builtIn = (id: string, audit: string) =>
      policy({
        id,
        kind: "settingsCatalog",
        assignedGroupIds: ["g1"],
        settings: [build("built_in_controls"), setting(`${AC}auditmode`, audit)],
      });
    const xml = (id: string, body: string) =>
      policy({
        id,
        kind: "settingsCatalog",
        assignedGroupIds: ["g1"],
        settings: [build("upload_xml"), setting(`${AC}xmlupload`, body)],
      });
    const run = (...policies: IntunePolicy[]) =>
      computeSimulation(tenant({ groups: [group("g1")], policies }), { selectedGroupIds: ["g1"], platform: "windows" });

    it("layers a Built-in base and XML policies as separate policies, never a conflict or an overlap", () => {
      const sim = run(builtIn("base", "Enabled"), xml("audit", "<SiPolicy a/>"), xml("supp", "<SiPolicy b/>"));
      expect(sim.conflicts).toEqual([]);
      expect(sim.overlaps).toEqual([]);
      expect(sim.layered.map((l) => [l.settingId, l.rule])).toEqual([
        [`${AC}buildoptions`, "separate-policies"],
        [`${AC}xmlupload`, "separate-policies"],
      ]);
    });

    it("calls two Built-in profiles that disagree a conflict: they share one policy ID", () => {
      const sim = run(builtIn("a", "Enabled"), builtIn("b", "Disabled"), xml("x", "<SiPolicy/>"));
      expect(sim.conflicts.map((c) => c.settingId)).toEqual([`${AC}auditmode`]);
      // Creation type differs only because of the XML policy, so it stays layered.
      expect(sim.overlaps).toEqual([]);
      expect(sim.layered.map((l) => l.settingId)).toEqual([`${AC}buildoptions`]);
    });

    it("counts two identical Built-in profiles as an overlap", () => {
      const sim = run(builtIn("a", "Enabled"), builtIn("b", "Enabled"));
      expect(sim.conflicts).toEqual([]);
      expect(sim.overlaps.map((o) => o.settingId).sort()).toEqual([`${AC}auditmode`, `${AC}buildoptions`]);
    });
  });

  it("reports compliance policies that disagree as layered, under the most-restrictive rule", () => {
    const data = tenant({
      groups: [group("g1")],
      policies: [
        policy({
          id: "comp-a",
          kind: "compliancePolicy",
          assignedGroupIds: ["g1"],
          settings: [setting("windows10CompliancePolicy:passwordMinimumLength", "8", "most-restrictive-wins")],
        }),
        policy({
          id: "comp-b",
          kind: "compliancePolicy",
          assignedGroupIds: ["g1"],
          settings: [setting("windows10CompliancePolicy:passwordMinimumLength", "14", "most-restrictive-wins")],
        }),
      ],
    });
    const sim = computeSimulation(data, { selectedGroupIds: ["g1"], platform: "windows" });
    expect(sim.conflicts).toEqual([]);
    expect(sim.layered[0]?.rule).toBe("most-restrictive-wins");
    // 14 is the more restrictive value, and the tool still does not promote it.
    expect(sim.settings[0]?.value).toBe("8");
  });

  it("still reports two update rings that disagree as a genuine conflict", () => {
    // The negative control. Update rings are the one Windows Update type that
    // really does resolve by one policy overriding another -- Microsoft
    // documents an alert and that neither policy is set until it's resolved --
    // so a blanket "update policies aren't conflicts" rule would be wrong, and
    // this is the test that would catch it.
    const data = tenant({
      groups: [group("g1")],
      policies: [
        policy({
          id: "ring-prod",
          assignedGroupIds: ["g1"],
          settings: [setting("windowsUpdateForBusinessConfiguration:featureUpdatesDeferralPeriodInDays", "7")],
        }),
        policy({
          id: "ring-pilot",
          assignedGroupIds: ["g1"],
          settings: [setting("windowsUpdateForBusinessConfiguration:featureUpdatesDeferralPeriodInDays", "0")],
        }),
      ],
    });
    const sim = computeSimulation(data, { selectedGroupIds: ["g1"], platform: "windows" });
    expect(sim.layered).toEqual([]);
    expect(sim.conflicts).toHaveLength(1);
    expect(sim.settings[0]?.conflicted).toBe(true);
    expect(sim.settings[0]?.layered).toBeUndefined();
  });

  it("exports a layered setting as every value, named by rule and NOT flagged as a conflict", () => {
    // The CSV is what an admin takes away and acts on, so "Conflict: yes" there
    // carries the same false claim as the badge would -- that Intune applies
    // neither value. Each contributing value still gets its own row.
    const fu = (v: string) => setting("windowsFeatureUpdateProfile:featureUpdateVersion", v, "latest-version-wins");
    const data = tenant({
      groups: [group("g1")],
      policies: [
        policy({ id: "fu-24h2", displayName: "FU 24H2", assignedGroupIds: ["g1"], settings: [fu("24H2")] }),
        policy({ id: "fu-25h2", displayName: "FU 25H2", assignedGroupIds: ["g1"], settings: [fu("25H2")] }),
      ],
    });
    const csv = simulationToCsv(computeSimulation(data, { selectedGroupIds: ["g1"], platform: "windows" }));
    const [header, ...rows] = csv.split("\r\n");
    expect(header).toContain("Resolution");
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row).toContain('"latest version"');
      // The Conflict and Policy Overlap columns, in order, both "no".
      expect(row).toContain('"no","no","latest version"');
    }
    expect(rows.map((r) => (r.includes('"24H2"') ? "24H2" : "25H2")).sort()).toEqual(["24H2", "25H2"]);
  });

  it("treats agreeing Feature Update profiles as a plain overlap, not a layered finding", () => {
    // Agreement is redundancy whatever the type's resolution rule -- there is no
    // disagreement for a rule to resolve.
    const fu = setting("windowsFeatureUpdateProfile:featureUpdateVersion", "24H2", "latest-version-wins");
    const data = tenant({
      groups: [group("g1")],
      policies: [
        policy({ id: "fu-a", assignedGroupIds: ["g1"], settings: [fu] }),
        policy({ id: "fu-b", assignedGroupIds: ["g1"], settings: [fu] }),
      ],
    });
    const sim = computeSimulation(data, { selectedGroupIds: ["g1"], platform: "windows" });
    expect(sim.layered).toEqual([]);
    expect(sim.conflicts).toEqual([]);
    expect(sim.overlaps).toHaveLength(1);
  });

  it("injects a manually-added unassigned policy via the synthetic bucket", () => {
    const data = tenant({
      policies: [policy({ id: "orphan", assignedGroupIds: [], settings: [setting("s9", "v")] })],
    });
    const sim = computeSimulation(data, { selectedGroupIds: [], platform: "windows", unassignedPolicyIds: ["orphan"] });
    const injected = sim.policies.find((p) => p.id === "orphan");
    expect(injected?.unassigned).toBe(true);
    expect(injected?.viaGroupIds).toContain(UNASSIGNED_SOURCE_GROUP.id);
    expect(sim.settings.map((s) => s.settingId)).toContain("s9");
  });
});

describe("computeSimulation Autopilot targeting", () => {
  const ap = (over: Partial<AutopilotProfile> & Pick<AutopilotProfile, "id" | "generation">): AutopilotProfile => ({
    displayName: over.id,
    osLabel: "Windows 11",
    assignedGroupIds: [],
    excludedGroupIds: [],
    settings: [],
    ...over,
  });

  it("targets a v1 profile via its device group, and exclusion wins", () => {
    const data = tenant({
      groups: [group("g-ap"), group("g-kiosk")],
      autopilotProfiles: [
        ap({ id: "v1", generation: "v1", assignedGroupIds: ["g-ap"], excludedGroupIds: ["g-kiosk"] }),
      ],
    });
    const targeted = computeSimulation(data, { selectedGroupIds: ["g-ap"], platform: "windows" }).autopilotProfiles;
    expect(targeted?.[0]).toMatchObject({ id: "v1", status: "targeted" });

    const excluded = computeSimulation(data, {
      selectedGroupIds: ["g-ap", "g-kiosk"],
      platform: "windows",
    }).autopilotProfiles;
    expect(excluded?.[0]).toMatchObject({ status: "excluded", excludedViaGroupIds: ["g-kiosk"] });
  });

  it("targets v2 via its configured device group, never the user assignment", () => {
    const data = tenant({
      groups: [group("g-dev"), group("g-users")],
      autopilotProfiles: [
        ap({ id: "v1", generation: "v1", assignedGroupIds: ["g-dev"] }),
        ap({ id: "v2", generation: "v2", assignedGroupIds: ["g-users"], deviceGroupId: "g-dev" }),
      ],
    });
    // The shared device group lights up both generations (dual enrollment)...
    const both = computeSimulation(data, { selectedGroupIds: ["g-dev"], platform: "windows" }).autopilotProfiles;
    expect(both?.map((a) => a.id).sort()).toEqual(["v1", "v2"]);
    // ...the v2 user-group assignment alone targets nothing...
    expect(computeSimulation(data, { selectedGroupIds: ["g-users"], platform: "windows" }).autopilotProfiles).toEqual(
      []
    );
    // ...and none of it applies off Windows.
    expect(computeSimulation(data, { selectedGroupIds: ["g-dev"], platform: "macos" }).autopilotProfiles).toEqual([]);
  });
});

describe("assignmentReportToCsv (formula-injection safe)", () => {
  it("prefixes formula-triggering values with a quote and RFC-4180 quotes them", () => {
    const data = tenant({
      groups: [group("g1")],
      policies: [
        policy({
          id: '=HYPERLINK("http://evil","x")',
          displayName: '=HYPERLINK("http://evil","x")',
          assignedGroupIds: ["g1"],
        }),
      ],
    });
    const csv = assignmentReportToCsv(buildAssignmentReport(data, "windows"));
    // The dangerous cell is neutralized: leading single quote, wrapped in quotes.
    expect(csv).toContain("\"'=HYPERLINK");
    // A benign value is not altered.
    expect(csv).toContain('"g1"');
  });
});

describe("CSV is shaped for the thing that opens it", () => {
  // Excel on iPadOS rejected these outright as corrupt, while Quick Look
  // rendered the same bytes perfectly -- the file was valid CSV and invalid
  // Excel input. Both halves of the fix are invisible on screen, so nothing but
  // a test stops them being tidied away again.
  const data = tenant({
    groups: [group("g1")],
    policies: [policy({ id: "p1", assignedGroupIds: ["g1"] })],
  });

  it("starts with a UTF-8 BOM, so Excel does not have to guess the encoding", () => {
    expect(assignmentReportToCsv(buildAssignmentReport(data, "windows")).charCodeAt(0)).toBe(0xfeff);
    expect(
      simulationToCsv(computeSimulation(data, { selectedGroupIds: ["g1"], platform: "windows" })).charCodeAt(0)
    ).toBe(0xfeff);
  });

  it("separates records with CRLF, as RFC 4180 specifies", () => {
    const csv = assignmentReportToCsv(buildAssignmentReport(data, "windows"));
    expect(csv).toContain("\r\n");
    // No bare LF anywhere: every newline is part of a CRLF pair. A lone \n is
    // what desktop Excel forgives and mobile Excel does not.
    expect(csv.replace(/\r\n/g, "")).not.toContain("\n");
  });
});

describe("listUnassignedPolicies", () => {
  it("returns only policies with no include assignment, scoped to the platform", () => {
    const data = tenant({
      policies: [
        policy({ id: "assigned", assignedGroupIds: ["g1"] }),
        policy({ id: "orphanWin", assignedGroupIds: [] }),
        policy({ id: "orphanMac", platform: "macos", assignedGroupIds: [] }),
      ],
    });
    const ids = listUnassignedPolicies(data, "windows").map((p) => p.id);
    expect(ids).toEqual(["orphanWin"]);
  });
});

describe("buildAssignmentReport", () => {
  const data = tenant({
    groups: [group("g1"), group("g2")],
    policies: [
      policy({ id: "p1", assignedGroupIds: ["g1", "g2"] }),
      policy({ id: "p2", assignedGroupIds: ["g1"], excludedGroupIds: ["g2"] }),
      policy({ id: "orphan", assignedGroupIds: [] }),
    ],
  });

  it("emits one row per include/exclude edge", () => {
    const report = buildAssignmentReport(data, "windows");
    // p1 -> g1, p1 -> g2, p2 -> g1 (include), p2 -> g2 (exclude) = 4 rows
    expect(report.rows).toHaveLength(4);
    expect(report.rows.filter((r) => r.assignment === "Exclude")).toHaveLength(1);
  });

  it("rolls up per-group policy counts, ranked most-targeted first", () => {
    const report = buildAssignmentReport(data, "windows");
    const g1 = report.groupOverlaps.find((o) => o.groupId === "g1");
    expect(g1?.policyCount).toBe(2); // p1 + p2
    expect(report.groupOverlaps[0].policyCount).toBeGreaterThanOrEqual(report.groupOverlaps[1].policyCount);
  });

  it("counts unassigned policies in totals but not in rows", () => {
    const report = buildAssignmentReport(data, "windows");
    expect(report.totals.policies).toBe(3);
    expect(report.totals.unassigned).toBe(1);
    expect(report.rows.some((r) => r.policyId === "orphan")).toBe(false);
  });
});

describe("detectCrossModel (cross-model conflict/overlap)", () => {
  const ALL = VIRTUAL_GROUP_ALL_DEVICES.id;
  const tmplSetting: CspSetting = {
    settingId: "windows10GeneralConfiguration:microsoftAccountBlocked",
    cspArea: "Windows10 General Configuration",
    displayName: "Microsoft Account Blocked",
    value: "true",
    cspNode: "accounts/allowmicrosoftaccountconnection",
    cspNodeValue: "Block",
  };
  const scSetting = (value: string): CspSetting => ({
    settingId: "device_vendor_msft_policy_config_accounts_allowmicrosoftaccountconnection",
    cspArea: "Accounts",
    displayName: "Allow Microsoft Account Connection",
    value,
    cspNode: "accounts/allowmicrosoftaccountconnection",
  });

  it("flags the same CSP set via a template AND Settings Catalog (invisible to per-model detection)", () => {
    const data = tenant({
      policies: [
        policy({ id: "tmpl", legacyTemplate: true, assignedGroupIds: [ALL], settings: [tmplSetting] }),
        policy({ id: "sc", kind: "settingsCatalog", assignedGroupIds: [ALL], settings: [scSetting("Block")] }),
      ],
    });
    const sim = computeSimulation(data, { selectedGroupIds: [], platform: "windows" });
    expect(sim.conflicts).toHaveLength(0); // different settingIds -> per-model detection can't see it
    expect(sim.overlaps).toHaveLength(0);
    expect(sim.crossModel).toHaveLength(1);
    expect(sim.crossModel[0].cspNode).toBe("accounts/allowmicrosoftaccountconnection");
    expect(sim.crossModel[0].agreement).toBe("same"); // both "Block" -> duplicate
    expect(sim.crossModel[0].entries.some((e) => e.sourceLegacyTemplate)).toBe(true);
  });

  it("classifies differing canonical values as a conflict, and suppresses off Windows", () => {
    const data = tenant({
      policies: [
        policy({ id: "tmpl", legacyTemplate: true, assignedGroupIds: [ALL], settings: [tmplSetting] }),
        policy({ id: "sc", kind: "settingsCatalog", assignedGroupIds: [ALL], settings: [scSetting("Allow")] }),
      ],
    });
    expect(computeSimulation(data, { selectedGroupIds: [], platform: "windows" }).crossModel[0].agreement).toBe(
      "differs"
    );
    expect(computeSimulation(data, { selectedGroupIds: [], platform: "macos" }).crossModel).toEqual([]);
  });

  it("does not flag two policies of the SAME model (that's a normal conflict/overlap)", () => {
    const data = tenant({
      policies: [
        policy({ id: "sc1", kind: "settingsCatalog", assignedGroupIds: [ALL], settings: [scSetting("Block")] }),
        policy({ id: "sc2", kind: "settingsCatalog", assignedGroupIds: [ALL], settings: [scSetting("Block")] }),
      ],
    });
    const sim = computeSimulation(data, { selectedGroupIds: [], platform: "windows" });
    expect(sim.crossModel).toHaveLength(0); // same settingId -> handled as an overlap instead
    expect(sim.overlaps).toHaveLength(1);
  });

  it("does NOT flag many sub-settings of ONE policy that share a cspNode (intra-policy explosion)", () => {
    // A complex/collection Settings Catalog setting expands into several distinct
    // sub-settings that all normalize to ONE cspNode -- from the SAME policy. This
    // is not cross-model and must never fire (the real-tenant false-positive bug).
    const node = "bitlocker/encryptionmethodbydrivetype";
    const sub = (settingId: string, value: string): CspSetting => ({
      settingId,
      cspArea: "BitLocker",
      displayName: settingId,
      value,
      cspNode: node,
    });
    const data = tenant({
      policies: [
        policy({
          id: "bl",
          kind: "settingsCatalog",
          assignedGroupIds: [ALL],
          settings: [
            sub("device_vendor_msft_bitlocker_encryptionmethodbydrivetype", "Enabled"),
            sub("device_vendor_msft_bitlocker_encryptionmethodbydrivetype_osdrive", "XTS-AES 256-bit"),
            sub("device_vendor_msft_bitlocker_encryptionmethodbydrivetype_fixeddrive", "XTS-AES 256-bit"),
          ],
        }),
      ],
    });
    expect(computeSimulation(data, { selectedGroupIds: [], platform: "windows" }).crossModel).toHaveLength(0);
  });

  it("does NOT flag two Settings Catalog policies (same model) sharing a cspNode via different settingIds", () => {
    const node = "bitlocker/encryptionmethodbydrivetype";
    const data = tenant({
      policies: [
        policy({
          id: "a",
          kind: "settingsCatalog",
          assignedGroupIds: [ALL],
          settings: [{ settingId: "def_a", cspArea: "x", displayName: "a", value: "1", cspNode: node }],
        }),
        policy({
          id: "b",
          kind: "settingsCatalog",
          assignedGroupIds: [ALL],
          settings: [{ settingId: "def_b", cspArea: "x", displayName: "b", value: "1", cspNode: node }],
        }),
      ],
    });
    // Two "catalog"-model policies -> not cross-MODEL (would be a same-model concern).
    expect(computeSimulation(data, { selectedGroupIds: [], platform: "windows" }).crossModel).toHaveLength(0);
  });
});

describe("the xlsx and CSV exports describe the same report", () => {
  // Both formats come off one row builder per report. This is what says so: a
  // column added to the CSV and not the workbook (or the reverse) is how the
  // two exports of one report start telling an admin different things.
  //
  // The parts of an .xlsx are STORED, not deflated, so the sheet XML sits in
  // the bytes verbatim and can be read without unzipping. xlsx.test.ts does the
  // real round-trip; this only compares content.
  const sheetBytesAsText = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

  const data = tenant({
    groups: [group("g1")],
    policies: [
      policy({
        id: "p1",
        displayName: "Windows — Encryption & Keys",
        assignedGroupIds: ["g1"],
        settings: [setting("BitLocker/Require", "enabled")],
      }),
    ],
  });

  /** Every cell of the CSV's header row, unquoted. */
  const csvHeader = (csv: string) =>
    csv
      .replace(/^\ufeff/, "")
      .split("\r\n")[0]
      .split(",")
      .map((cell) => cell.replace(/^"|"$/g, ""));

  it("carries the same columns in the assignment report", () => {
    const report = buildAssignmentReport(data, "windows");
    const sheet = sheetBytesAsText(assignmentReportToXlsx(report));
    for (const column of csvHeader(assignmentReportToCsv(report))) {
      expect(sheet).toContain(`>${column}<`);
    }
    // The em-dash survives as itself and the ampersand is escaped: a policy
    // name is where both of those reach the sheet from.
    expect(sheet).toContain(">Windows \u2014 Encryption &amp; Keys<");
  });

  it("carries the same columns in the merged baseline", () => {
    const simulation = computeSimulation(data, { selectedGroupIds: ["g1"], platform: "windows" });
    const sheet = sheetBytesAsText(simulationToXlsx(simulation));
    for (const column of csvHeader(simulationToCsv(simulation))) {
      expect(sheet).toContain(`>${column}<`);
    }
    expect(sheet).toContain(">enabled<");
  });
});

describe("assignedGroupIds", () => {
  it("lists every assigned group once, across platforms, the virtual targets included", async () => {
    const { demoTenantData } = await import("./demo/demoTenant.js");
    const data = demoTenantData();
    const ids = assignedGroupIds(data);
    expect(new Set(ids).size).toBe(ids.length);
    const everyPlatform = new Set(buildAssignmentReport(data).rows.map((r) => r.groupId));
    expect(new Set(ids)).toEqual(everyPlatform);
    expect(ids).toContain(VIRTUAL_GROUP_ALL_DEVICES.id);
  });
});
