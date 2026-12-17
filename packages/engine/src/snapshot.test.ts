import type { IntunePolicy } from "@intune-preflight/shared";
import { describe, expect, it } from "vitest";
import { computeSimulation } from "./baseline.js";
import { VIRTUAL_GROUP_ALL_DEVICES } from "./normalize.js";
import { demoTenantData } from "./demo/demoTenant.js";
import { compareSettingCoverage, coverageInputsFromPolicies } from "./settingCoverage.js";
import {
  createSnapshot,
  diffSimulations,
  fingerprint,
  maskTenantData,
  withTenantPortalLinks,
  parseSnapshot,
  restoreEndpoint,
  simulationOptionsFor,
  snapshotFileName,
  snapshotTenantMatch,
  normalizeTenantId,
  snapshotToJson,
  SNAPSHOT_FORMAT_VERSION,
  type SnapshotEndpoint,
} from "./snapshot.js";
import type { TenantData } from "./tenantData.js";

const endpoint: SnapshotEndpoint = {
  platform: "windows",
  groupIds: ["grp-corp-win"],
  deviceFilterIds: [],
  unassignedPolicyIds: [],
  isAutopilotDevice: false,
  groupTag: "",
};

const snap = (tenant: TenantData = demoTenantData(), over: Partial<Parameters<typeof createSnapshot>[0]> = {}) =>
  createSnapshot({
    tenant,
    endpoint,
    source: { mode: "demo" },
    appVersion: "4.0.0",
    createdAt: "2026-12-01T10:00:00.000Z",
    ...over,
  });

const script: IntunePolicy = {
  id: "pol-script",
  kind: "platformScript",
  displayName: "Set wallpaper",
  platform: "windows",
  assignedGroupIds: ["grp-corp-win"],
  excludedGroupIds: [],
  assignmentFilters: [],
  settings: [
    {
      settingId: "platformScript:pol-script:scriptContent",
      cspArea: "Platform Script",
      displayName: "Script content",
      value: "$pw = 'hunter2'\nSet-Thing",
    },
    {
      settingId: "platformScript:pol-script:runAsAccount",
      cspArea: "Platform Script",
      displayName: "Run as",
      value: "system",
    },
  ],
};

// ---------------------------------------------------------------------------
// Fixture: the demo tenant "a month ago". A few edits, each a kind of change a
// compare has to catch: a policy that didn't exist yet (added now), a policy
// since deleted (removed now), a setting at another value (changed), and an
// app not yet assigned (app added).
// ---------------------------------------------------------------------------

const DEMO_SNAPSHOT_REMOVED_POLICY = "pol-corp-chrome-update";
const DEMO_SNAPSHOT_DELETED_POLICY = "pol-corp-firewall-exceptions";

const deletedPolicy: IntunePolicy = {
  id: DEMO_SNAPSHOT_DELETED_POLICY,
  kind: "settingsCatalog",
  displayName: "Win - CORP - Firewall - Legacy Exceptions",
  platform: "windows",
  assignedGroupIds: [VIRTUAL_GROUP_ALL_DEVICES.id],
  excludedGroupIds: [],
  assignmentFilters: [],
  settings: [
    {
      settingId: "vendor_msft_firewall_mdmstore_publicprofile_allowlocalpolicymerge",
      cspArea: "Firewall",
      displayName: "Allow Local Policy Merge (Public Profile)",
      value: "True",
      cspPath: "./Vendor/MSFT/Firewall/MdmStore/PublicProfile/AllowLocalPolicyMerge",
      cspNode: "firewall/mdmstore/publicprofile/allowlocalpolicymerge",
    },
    {
      settingId: "vendor_msft_firewall_mdmstore_publicprofile_disableinboundnotifications",
      cspArea: "Firewall",
      displayName: "Disable Inbound Notifications (Public Profile)",
      value: "False",
      cspPath: "./Vendor/MSFT/Firewall/MdmStore/PublicProfile/DisableInboundNotifications",
      cspNode: "firewall/mdmstore/publicprofile/disableinboundnotifications",
    },
  ],
};

/** The demo tenant, a month earlier. */
function demoTenantLastMonth(): TenantData {
  const now = demoTenantData();
  const policies = now.policies
    .filter((p) => p.id !== DEMO_SNAPSHOT_REMOVED_POLICY)
    .map((p) =>
      p.id === "pol-oib-edge-security"
        ? {
            ...p,
            settings: p.settings.map((s) =>
              s.settingId ===
              "device_vendor_msft_policy_config_microsoft_edge~policy~microsoft_edge_importsavedpasswords"
                ? {
                    ...s,
                    value: "Enabled",
                    rawValue:
                      "device_vendor_msft_policy_config_microsoft_edge~policy~microsoft_edge_importsavedpasswords_1",
                  }
                : s
            ),
          }
        : p
    );
  // The last app delivered to every device wasn't assigned yet.
  const apps = now.apps ? [...now.apps] : undefined;
  if (apps) {
    let idx = apps.length - 1;
    while (idx >= 0 && !apps[idx].assignments.some((x) => x.groupId === VIRTUAL_GROUP_ALL_DEVICES.id && !x.exclude))
      idx--;
    if (idx >= 0) apps.splice(idx, 1);
  }
  return { ...now, policies: [...policies, deletedPolicy], ...(apps ? { apps } : {}) };
}

describe("createSnapshot / parseSnapshot", () => {
  it("round-trips through JSON", () => {
    const s = snap();
    const parsed = parseSnapshot(snapshotToJson(s));
    expect(parsed).toEqual({ snapshot: s });
  });

  it("replaces script bodies with a fingerprint unless saved unmasked", () => {
    const tenant = { ...demoTenantData(), policies: [script] };
    const redacted = snap(tenant).tenant.policies[0].settings;
    expect(redacted[0].value).not.toContain("hunter2");
    expect(redacted[0].value).toContain("2 lines");
    expect(redacted[0].value).toContain(fingerprint(script.settings[0].value));
    expect(redacted[1].value).toBe("system");
    expect(snap(tenant).masking).toBe("masked");

    const kept = snap(tenant, { unmasked: true });
    expect(kept.tenant.policies[0].settings[0].value).toContain("hunter2");
    expect(kept.masking).toBe("unmasked");
  });

  it("masks a live tenant the way a masked file holds it, so unchanged scripts diff as unchanged", () => {
    const tenant = { ...demoTenantData(), policies: [script] };
    const file = snap(tenant);
    const ep = { ...endpoint, groupIds: ["grp-corp-win"] };
    const then = computeSimulation(file.tenant, simulationOptionsFor(ep));
    expect(diffSimulations(then, computeSimulation(maskTenantData(tenant), simulationOptionsFor(ep))).identical).toBe(
      true
    );
    const edited = {
      ...tenant,
      policies: [{ ...script, settings: [{ ...script.settings[0], value: "Set-Other" }, script.settings[1]] }],
    };
    const diff = diffSimulations(then, computeSimulation(maskTenantData(edited), simulationOptionsFor(ep)));
    expect(diff.settings.changed).toHaveLength(1);
    expect(diff.settings.changed[0].after[0].value).toMatch(/^\[script content not saved/);
  });

  it("fingerprints differ when the script does", () => {
    expect(fingerprint("a")).not.toBe(fingerprint("b"));
    expect(fingerprint("a")).toMatch(/^[0-9a-f]{16}$/);
  });

  it("refuses files that aren't snapshots, with a sentence an admin can act on", () => {
    expect(parseSnapshot("not json")).toEqual({ error: expect.stringContaining("isn't valid JSON") });
    expect(parseSnapshot("{}")).toEqual({ error: expect.stringContaining("isn't an Intune Preflight snapshot") });
    const noTenant = JSON.stringify({ format: "intune-preflight-snapshot", formatVersion: 1 });
    expect(parseSnapshot(noTenant)).toEqual({ error: expect.stringContaining("missing its tenant data") });
  });

  it("refuses a newer format version and names it", () => {
    const newer = JSON.stringify({ ...snap(), formatVersion: SNAPSHOT_FORMAT_VERSION + 1 });
    expect(parseSnapshot(newer)).toEqual({ error: expect.stringContaining(`format ${SNAPSHOT_FORMAT_VERSION + 1}`) });
  });

  it("refuses a damaged policy", () => {
    const s = snap();
    const broken = JSON.stringify({ ...s, tenant: { ...s.tenant, policies: [{ id: 3 }] } });
    expect(parseSnapshot(broken)).toEqual({ error: expect.stringContaining("damaged") });
  });

  it("ignores unknown fields and fills a missing endpoint with defaults", () => {
    const s = snap();
    const { endpoint: _e, ...rest } = s;
    const parsed = parseSnapshot(JSON.stringify({ ...rest, futureField: 1 }));
    expect("snapshot" in parsed && parsed.snapshot.endpoint).toEqual({
      platform: "windows",
      groupIds: [],
      deviceFilterIds: [],
      unassignedPolicyIds: [],
      isAutopilotDevice: false,
      groupTag: "",
    });
  });

  it("names the file after the label and the day", () => {
    expect(snapshotFileName(snap())).toBe("demo-tenant-2026-12-01.preflight.json");
    expect(snapshotFileName(snap(), "Contoso Ltd.")).toBe("contoso-ltd-2026-12-01.preflight.json");
  });
});

describe("tenant identity", () => {
  const TENANT = "72F988BF-86F1-41AF-91AB-2D7CD011DB47";
  const OTHER = "00000000-1111-2222-3333-444444444444";
  const source = { mode: "connected" as const, tenantId: TENANT };

  it("normalizes a GUID and refuses anything else", () => {
    expect(normalizeTenantId(` ${TENANT} `)).toBe(TENANT.toLowerCase());
    expect(normalizeTenantId("contoso.onmicrosoft.com")).toBeUndefined();
  });

  it("saves the tenant id in masked and unmasked files alike", () => {
    expect(snap(demoTenantData(), { source }).source.tenantId).toBe(TENANT.toLowerCase());
    expect(snap(demoTenantData(), { source, unmasked: true }).source.tenantId).toBe(TENANT.toLowerCase());
    expect(
      snap(demoTenantData(), { source: { mode: "connected", tenantId: "contoso.com" } }).source.tenantId
    ).toBeUndefined();
  });

  it("matches the file against the loaded tenant", () => {
    const s = snap(demoTenantData(), { source });
    expect(snapshotTenantMatch(s, TENANT.toLowerCase())).toBe("same");
    expect(snapshotTenantMatch(s, OTHER)).toBe("different");
    expect(snapshotTenantMatch(s, undefined)).toBe("unknown");
    expect(snapshotTenantMatch(snap(), TENANT)).toBe("unknown");
  });

  it("survives a save and load", () => {
    const parsed = parseSnapshot(snapshotToJson(snap(demoTenantData(), { source })));
    expect("snapshot" in parsed && snapshotTenantMatch(parsed.snapshot, TENANT)).toBe("same");
  });
});

describe("restoreEndpoint", () => {
  it("keeps what still exists and names what doesn't", () => {
    const s = snap(demoTenantData(), {
      endpoint: { ...endpoint, groupIds: ["grp-corp-win", "grp-kiosk"], deviceFilterIds: ["flt-corp-owned"] },
    });
    const now: TenantData = {
      ...demoTenantData(),
      groups: demoTenantData().groups.filter((g) => g.id !== "grp-kiosk"),
      assignmentFilters: [],
    };
    const restored = restoreEndpoint(s, now);
    expect(restored.endpoint.groupIds).toEqual(["grp-corp-win"]);
    expect(restored.endpoint.deviceFilterIds).toEqual([]);
    expect(restored.missing).toEqual([
      { kind: "group", id: "grp-kiosk", displayName: "Windows - Kiosk" },
      { kind: "filter", id: "flt-corp-owned", displayName: "Corporate-Owned" },
    ]);
  });
});

describe("diffSimulations", () => {
  const simulate = (tenant: TenantData, ep: SnapshotEndpoint) => computeSimulation(tenant, simulationOptionsFor(ep));

  it("reports nothing for the same tenant and endpoint", () => {
    const sim = simulate(demoTenantData(), endpoint);
    const diff = diffSimulations(sim, sim);
    expect(diff.identical).toBe(true);
    expect(diff.unchangedSettings).toBe(sim.settings.length);
  });

  it("finds each edit between the demo tenant and its month-old copy", () => {
    const sample = snap(demoTenantLastMonth(), {
      endpoint: { ...endpoint, groupIds: ["grp-corp-win", "grp-autopilot"], deviceFilterIds: ["flt-corp-owned"] },
    });
    const before = simulate(sample.tenant, sample.endpoint);
    const after = simulate(demoTenantData(), restoreEndpoint(sample, demoTenantData()).endpoint);
    const diff = diffSimulations(before, after);

    expect(diff.identical).toBe(false);
    expect(diff.policies.added.map((p) => p.id)).toContain(DEMO_SNAPSHOT_REMOVED_POLICY);
    expect(diff.policies.removed.map((p) => p.id)).toEqual([DEMO_SNAPSHOT_DELETED_POLICY]);
    expect(diff.settings.removed.map((s) => s.displayName)).toContain("Allow Local Policy Merge (Public Profile)");
    const edge = diff.settings.changed.find(
      (s) =>
        s.settingId === "device_vendor_msft_policy_config_microsoft_edge~policy~microsoft_edge_importsavedpasswords"
    );
    expect(edge?.before.map((v) => v.value)).toEqual(["Enabled"]);
    expect(edge?.after.map((v) => v.value)).toEqual(["Disabled"]);
    if (demoTenantData().apps?.length) expect(diff.apps.added.length).toBe(1);
  });

  it("reports a conflict gained when a second policy sets a different value", () => {
    const base = demoTenantData();
    const edge = base.policies.find((p) => p.id === "pol-oib-edge-security")!;
    const clash: IntunePolicy = {
      ...edge,
      id: "pol-clash",
      displayName: "Edge override",
      settings: [{ ...edge.settings[1], value: "Enabled" }],
    };
    const after = simulate({ ...base, policies: [...base.policies, clash] }, endpoint);
    const diff = diffSimulations(simulate(base, endpoint), after);
    expect(diff.conflicts.gained.map((c) => c.settingId)).toEqual([edge.settings[1].settingId]);
    expect(diff.settings.changed.map((s) => s.settingId)).toEqual([edge.settings[1].settingId]);
    expect(diff.conflicts.lost).toEqual([]);
  });
});

describe("the month-old copy as a coverage reference", () => {
  it("reports the deleted policy's settings as missing and the edited one as different", () => {
    const reference = coverageInputsFromPolicies(demoTenantLastMonth().policies, { platform: "windows" });
    const target = coverageInputsFromPolicies(demoTenantData().policies, { platform: "windows" });
    const report = compareSettingCoverage(reference, target);
    const missing = report.rows.filter((r) => r.status === "missing").map((r) => r.displayName);
    expect(missing).toEqual([
      "Allow Local Policy Merge (Public Profile)",
      "Disable Inbound Notifications (Public Profile)",
    ]);
    expect(
      report.rows.find(
        (r) =>
          r.key === "def:device_vendor_msft_policy_config_microsoft_edge~policy~microsoft_edge_importsavedpasswords"
      )?.status
    ).toBe("different");
    expect(report.summary.configuredPercent).toBeLessThan(100);
  });
});

describe("withTenantPortalLinks", () => {
  it("points every admin-center link at the file's tenant and drops ones it can't", () => {
    const policy = (id: string, portalUrl?: string): IntunePolicy => ({
      ...script,
      id,
      ...(portalUrl ? { portalUrl } : {}),
    });
    const tenant: TenantData = {
      ...demoTenantData(),
      policies: [
        policy("a", "https://intune.microsoft.com/#view/Microsoft_Intune_Workflows/PolicySummaryBlade/policyId/x"),
        policy("b", "https://example.com/#view/x"),
        policy("c"),
      ],
      groups: [{ id: "g", displayName: "G", portalUrl: "https://entra.microsoft.com/#view/Microsoft_AAD_IAM/x" }],
    };
    const out = withTenantPortalLinks(tenant, "72f988bf-86f1-41af-91ab-2d7cd011db47");
    expect(out.policies.map((p) => p.portalUrl)).toEqual([
      "https://intune.microsoft.com/72f988bf-86f1-41af-91ab-2d7cd011db47/#view/Microsoft_Intune_Workflows/PolicySummaryBlade/policyId/x",
      undefined,
      undefined,
    ]);
    expect("portalUrl" in out.policies[1]).toBe(false);
    expect(out.groups[0].portalUrl).toMatch(/^https:\/\/entra\.microsoft\.com\/72f988bf-/);
  });
});
