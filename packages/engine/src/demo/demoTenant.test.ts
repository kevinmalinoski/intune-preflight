import { describe, expect, it } from "vitest";
import { buildAssignmentReport, computeSimulation, listUnassignedPolicies } from "../baseline.js";
import { demoGroupEndpoints, demoPolicyReach } from "./demoEndpoints.js";
import { demoTenantData } from "./demoTenant.js";

// The demo tenant is the tool's shop window -- assert it keeps exercising every
// headline feature so it can't silently go boring as the engine changes. All
// policy names and settings are the real Open Intune Baseline (Windows v3.8 /
// macOS v1.0); only the assignment layer and the two "CORP" overrides are authored.
describe("demo tenant", () => {
  const data = demoTenantData();

  it("produces a real conflict for a corporate Windows device", () => {
    const sim = computeSimulation(data, { selectedGroupIds: ["grp-corp-win"], platform: "windows" });
    // OIB AV Configuration ("High") vs the CORP Cloud Protection Tuning override
    // ("Zero tolerance blocking level") on the same real Defender setting.
    expect(sim.conflicts.some((c) => c.settingId === "device_vendor_msft_policy_config_defender_cloudblocklevel")).toBe(
      true
    );
  });

  it("produces an overlap for a corporate Windows device", () => {
    const sim = computeSimulation(data, { selectedGroupIds: ["grp-corp-win"], platform: "windows" });
    // Real-time monitoring is set the same ("Allowed") in both the OIB baseline
    // and the CORP override -> a redundant overlap, not a conflict.
    expect(
      sim.overlaps.some((o) => o.settingId === "device_vendor_msft_policy_config_defender_allowrealtimemonitoring")
    ).toBe(true);
  });

  it("applies an exclude-wins carve-out (Pilot ring out of Production)", () => {
    const sim = computeSimulation(data, { selectedGroupIds: ["grp-ring-pilot"], platform: "windows" });
    expect(sim.excludedPolicies.some((p) => p.id === "pol-oib-defender-ring3")).toBe(true);
  });

  it("has unassigned policies for the Policy Waitlist", () => {
    const waitlist = listUnassignedPolicies(data, "windows");
    expect(waitlist.some((p) => p.id === "pol-oib-asr-l2-draft")).toBe(true);
    // The Waitlist showcases the OIB update rings (ASR L2 + UAT ring, at least).
    expect(waitlist.length).toBeGreaterThanOrEqual(2);
  });

  it("reads like a real OIB tenant: a rich All Devices baseline", () => {
    const sim = computeSimulation(data, { selectedGroupIds: [], platform: "windows" });
    // The Open Intune Baseline Windows set is broad enough to be representative.
    expect(sim.settings.length).toBeGreaterThan(50);
  });

  it("surfaces legacy Endpoint Security (intents) policies in the merged baseline", () => {
    const sim = computeSimulation(data, { selectedGroupIds: ["grp-corp-win"], platform: "windows" });
    // The org-wide legacy BitLocker intent contributes to the merged baseline,
    // proving legacy intents join the Windows comparison alongside Settings Catalog.
    expect(sim.settings.some((setting) => setting.settingId === "endpointSecurity:bitlocker_requireEncryption")).toBe(
      true
    );
    // A legacy Defender Antivirus intent on corporate devices also contributes.
    expect(sim.settings.some((setting) => setting.settingId === "endpointSecurity:defenderav_cloudBlockLevel")).toBe(
      true
    );
  });

  it("has an implied membership in the manifest (kiosk-multi implies kiosk)", () => {
    const report = buildAssignmentReport(data, "windows");
    const multi = report.groupOverlaps.find((o) => o.groupId === "grp-kiosk-multi");
    expect(multi?.impliedGroupIds).toContain("grp-kiosk");
  });

  it("targets Autopilot v1, with the kiosk exclusion flagged", () => {
    const sim = computeSimulation(data, { selectedGroupIds: ["grp-autopilot"], platform: "windows" });
    expect(sim.autopilotProfiles?.find((a) => a.id === "ap-win11")?.status).toBe("targeted");
    const kiosk = computeSimulation(data, { selectedGroupIds: ["grp-autopilot", "grp-kiosk"], platform: "windows" });
    expect(kiosk.autopilotProfiles?.find((a) => a.id === "ap-win11")?.status).toBe("excluded");
  });

  it("shows Autopilot v1 and v2 together via the shared device group (dual enrollment)", () => {
    // v2 targets through its configured just-in-time DEVICE group, not the
    // user-group assignment -- so the one device group lights up both.
    const sim = computeSimulation(data, { selectedGroupIds: ["grp-autopilot"], platform: "windows" });
    expect(sim.autopilotProfiles?.map((a) => a.generation).sort()).toEqual(["v1", "v2"]);
    // The user-group assignment alone does NOT target the device-focused card.
    const userOnly = computeSimulation(data, { selectedGroupIds: ["grp-ap2-users"], platform: "windows" });
    expect(userOnly.autopilotProfiles).toEqual([]);
  });

  it("flags a legacy device-config template for the Settings Catalog migration nudge", () => {
    const report = buildAssignmentReport(data, "windows");
    expect(report.rows.some((r) => r.policyId === "pol-win-device-restrictions-template" && r.legacyTemplate)).toBe(
      true
    );
  });

  it("surfaces a cross-model overlap (legacy template MS-account block vs the Settings Catalog equivalent)", () => {
    const sim = computeSimulation(data, { selectedGroupIds: [], platform: "windows" });
    const finding = sim.crossModel.find((f) => f.cspNode === "accounts/allowmicrosoftaccountconnection");
    expect(finding).toBeTruthy();
    // Both block -> a redundant cross-model duplicate, and it's NOT a normal conflict/overlap.
    expect(finding?.agreement).toBe("same");
    expect(finding?.entries.some((e) => e.sourceLegacyTemplate)).toBe(true);
  });

  it("derives its CSP areas rather than quoting them", () => {
    // The point of the ADMX/Policy-CSP settings in the demo tenant: their areas
    // come out of the same derivation a connected tenant runs, so demo mode
    // shows what /app shows and a regression fails here rather than only in
    // somebody's live baseline.
    const sim = computeSimulation(data, { selectedGroupIds: [], platform: "windows" });
    const areaOf = (settingId: string) => sim.settings.find((x) => x.settingId === settingId)?.cspArea;

    // Thirteen versioned Edge namespaces exist in the wild; two here, and both
    // must be one area named for the product, not for the vendor. Only the
    // settings carrying a CSP path have a derived area; the OIB ones are keyed
    // by their real ids too, but their areas are written down.
    const edge = sim.settings.filter((x) => x.settingId.includes("microsoft_edge") && x.cspPath);
    expect(edge.length).toBe(2);
    expect(new Set(edge.map((x) => x.cspArea))).toEqual(new Set(["Microsoft Edge"]));

    // One product, two namespaces, cased as its vendor writes it.
    const onedrive = sim.settings.filter((x) => x.settingId.includes("onedrivengsc"));
    expect(onedrive.length).toBe(2);
    expect(new Set(onedrive.map((x) => x.cspArea))).toEqual(new Set(["OneDriveNGSC"]));

    // Capitalisation recovered from the CSP path, which the id flattened.
    expect(areaOf("device_vendor_msft_policy_config_applicationmanagement_removedefaultmicrosofts")).toBe(
      "Application Management"
    );
    expect(areaOf("vendor_msft_sharedpc_enablesharedpcmode")).toBe("Shared PC");
    expect(areaOf("device_vendor_msft_laps_policies_backupdirectory")).toBe("LAPS");

    // And the case where the path yields nothing clean: the old name is kept
    // rather than an area called "Policy" being invented.
    expect(areaOf("device_vendor_msft_policy_config_winre_enablewinre")).toBe("Winre");
  });

  it("shows an uploaded third-party ADMX as imported", () => {
    const sim = computeSimulation(data, { selectedGroupIds: [], platform: "windows" });
    const imported = sim.settings.filter((x) => x.cspArea.startsWith("ADMX (Imported) "));
    expect(imported.length).toBeGreaterThan(0);
    expect(imported.map((x) => x.cspArea)).toContain("ADMX (Imported) Google Chrome");
  });

  it("covers all four OS platforms", () => {
    for (const platform of ["windows", "macos", "ios", "android"] as const) {
      expect(buildAssignmentReport(data, platform).rows.length).toBeGreaterThan(0);
    }
  });

  it("shows every app finding once a corporate Windows device is simulated", () => {
    const sim = computeSimulation(demoTenantData(), { selectedGroupIds: ["grp-corp-win"], platform: "windows" });
    const apps = sim.apps;
    expect(apps?.unavailable).toBeUndefined();
    // Install + uninstall on one app object.
    expect(apps?.conflicts.map((c) => c.displayName)).toEqual(["Legacy VPN Client"]);
    // Required with Available, and one intent through two groups.
    expect(apps?.redundant.map((r) => `${r.kind}:${r.displayName}`).sort()).toEqual([
      "multiple-groups:Microsoft Teams",
      "required-and-available:Notepad++",
    ]);
    // Two products that each exist as two app objects; 7-Zip pulls both ways.
    expect(apps?.sameProduct.map((f) => `${f.product}:${f.opposing}`)).toEqual([
      "7 zip:true",
      "adobe acrobat reader dc:false",
    ]);
    // A line-of-business .msi, beside Win32 apps.
    expect(apps?.lobMsi.map((l) => l.displayName)).toEqual(["Contoso ERP Client"]);
    expect(apps?.lobMixedWithWin32).toBe(true);
    // The VPN client is carved out until the device matches the include filter.
    expect(apps?.excluded.map((a) => a.displayName)).toEqual(["GlobalProtect"]);
    const eligible = computeSimulation(demoTenantData(), {
      selectedGroupIds: ["grp-corp-win"],
      platform: "windows",
      deviceFilterIds: ["flt-vpn-eligible"],
    });
    expect(eligible.apps?.apps.map((a) => a.displayName)).toContain("GlobalProtect");
  });

  it("has apps on every platform", () => {
    for (const [platform, group] of [
      ["macos", "grp-mac"],
      ["ios", "grp-ios"],
      ["android", "grp-android"],
    ] as const) {
      const sim = computeSimulation(demoTenantData(), { selectedGroupIds: [group], platform });
      expect(sim.apps?.apps.length, platform).toBeGreaterThan(0);
    }
  });

  it("has one ghost reference, on a policy and an app", () => {
    const { groups } = buildAssignmentReport(data, "windows").ghosts;
    expect(groups.map((g) => [g.status, g.references.map((r) => `${r.objectType}:${r.usage}`)])).toEqual([
      ["deleted", ["policy:Exclude", "app:Required"]],
    ]);
  });

  it("counts managed devices for every group the manifest lists, on every platform", () => {
    const endpoints = demoGroupEndpoints();
    if (!("counts" in endpoints)) throw new Error("no counts");
    const { groups, failed } = endpoints.counts;
    for (const platform of ["windows", "macos", "ios", "android"] as const) {
      for (const g of buildAssignmentReport(data, platform).groupOverlaps) {
        expect(g.groupId in groups || failed?.includes(g.groupId), g.groupId).toBe(true);
      }
      const reach = demoPolicyReach(platform);
      expect("reach" in reach && reach.reach.rows.some((r) => r.active > 0), platform).toBe(true);
    }
  });
});
