import type { CspSetting, IntunePolicy } from "@intune-preflight/shared";
import { describe, expect, it } from "vitest";
import { demoTenantData } from "./demo/demoTenant.js";
import {
  compareSettingCoverage,
  compareValues,
  coverageInputsFromPolicies,
  normalizeCoverageValue,
  settingCoverageToCsv,
  settingCoverageToXlsx,
  settingIdentity,
  type CoverageSetting,
} from "./settingCoverage.js";

const ACCOUNTS_DEF = "device_vendor_msft_policy_config_accounts_allowmicrosoftaccountconnection";
const ACCOUNTS_PATH = "./Device/Vendor/MSFT/Policy/Config/Accounts/AllowMicrosoftAccountConnection";
const ACCOUNTS_NODE = "accounts/allowmicrosoftaccountconnection";

const catalog = (definitionId: string, value: string, cspPath?: string): CspSetting => ({
  settingId: definitionId,
  cspArea: "Accounts",
  displayName: definitionId,
  value,
  ...(cspPath
    ? { cspPath, cspNode: cspPath.replace(/^\.\/Device\/Vendor\/MSFT\/Policy\/Config\//, "").toLowerCase() }
    : {}),
});

const policy = (id: string, settings: CspSetting[], over: Partial<IntunePolicy> = {}): IntunePolicy => ({
  id,
  kind: "settingsCatalog",
  displayName: `Policy ${id}`,
  platform: "windows",
  settings,
  assignedGroupIds: ["g1"],
  excludedGroupIds: [],
  assignmentFilters: [],
  ...over,
});

const inputs = (...policies: IntunePolicy[]): CoverageSetting[] => coverageInputsFromPolicies(policies);

describe("settingIdentity", () => {
  it("keys a Settings Catalog setting on its definition id, with its CSP node as the alternate", () => {
    expect(settingIdentity(catalog(ACCOUNTS_DEF, "Block", ACCOUNTS_PATH), "p1")).toEqual({
      key: `def:${ACCOUNTS_DEF}`,
      cspKey: `csp:${ACCOUNTS_NODE}`,
      model: "catalog",
      comparable: true,
    });
  });

  it("keys an OMA-URI on its CSP node", () => {
    const id = settingIdentity(
      { settingId: `omaUri:${ACCOUNTS_PATH}`, cspArea: "", displayName: "", value: "0", cspNode: ACCOUNTS_NODE },
      "p1"
    );
    expect(id.key).toBe(`csp:${ACCOUNTS_NODE}`);
    expect(id.model).toBe("omaUri");
  });

  it("keys a legacy template property on type and property, case-insensitively", () => {
    const id = settingIdentity(
      { settingId: "windows10GeneralConfiguration:passwordRequired", cspArea: "", displayName: "", value: "true" },
      "p1"
    );
    expect(id).toEqual({
      key: "id:windows10generalconfiguration:passwordrequired",
      model: "template",
      comparable: true,
    });
  });

  it("marks per-policy settings (additive profiles, scripts) as not comparable", () => {
    const wifi = { settingId: "windowsWifiConfiguration:p1:ssid", cspArea: "", displayName: "", value: "Corp" };
    expect(settingIdentity(wifi, "p1").comparable).toBe(false);
    const script = { settingId: "platformScript:p1:runAsAccount", cspArea: "", displayName: "", value: "system" };
    expect(settingIdentity(script, "p1").comparable).toBe(false);
  });
});

describe("normalizeCoverageValue", () => {
  it("ignores case, outer and repeated whitespace, and list order", () => {
    expect(normalizeCoverageValue("  Block ")).toBe("block");
    expect(normalizeCoverageValue("Use  TLS 1.2")).toBe("use tls 1.2");
    expect(normalizeCoverageValue("b, a")).toBe(normalizeCoverageValue("a,b"));
  });
});

describe("compareValues", () => {
  const src = {
    policyId: "t",
    policyName: "t",
    kind: "settingsCatalog" as const,
    platform: "windows" as const,
    assigned: true,
  };
  const ref: CoverageSetting = { setting: catalog(ACCOUNTS_DEF, "Block", ACCOUNTS_PATH), source: src };

  it("compares Settings Catalog option ids when both sides have them, and the option with a raw value when one does", () => {
    const withRaw = (value: string, option?: string): CoverageSetting => ({
      setting: {
        ...catalog(ACCOUNTS_DEF, value, ACCOUNTS_PATH),
        ...(option ? { rawValue: `${ACCOUNTS_DEF}_${option}` } : {}),
      },
      source: src,
    });
    // Same label, different option: the ids decide.
    expect(compareValues(withRaw("Block", "0"), withRaw("Block", "3"))).toBe("different");
    expect(compareValues(withRaw("Block", "0"), withRaw("Not allowed", "0"))).toBe("same");
    // One side has only the option (OIB's exports carry no labels).
    expect(compareValues(withRaw("0", "0"), withRaw("Block"))).toBe("unverifiable");
    expect(compareValues(withRaw("0", "0"), withRaw("0"))).toBe("same");
    expect(compareValues(withRaw("0", "0"), withRaw("3"))).toBe("different");
    // Equal shown values still agree when only one side has an id.
    expect(compareValues(withRaw("Block", "0"), withRaw("Block"))).toBe("same");
    // Across models, the option meets an OMA-URI's plain value.
    const oma = (value: string): CoverageSetting => ({
      setting: {
        settingId: `omaUri:${ACCOUNTS_PATH}`,
        cspArea: "Custom",
        displayName: "x",
        value,
        cspNode: ACCOUNTS_NODE,
      },
      source: src,
    });
    expect(compareValues(withRaw("Some label", "2"), oma("2"))).toBe("same");
  });

  it("compares same-model values literally after normalizing", () => {
    expect(compareValues(ref, { setting: catalog(ACCOUNTS_DEF, "block", ACCOUNTS_PATH), source: src })).toBe("same");
    expect(compareValues(ref, { setting: catalog(ACCOUNTS_DEF, "Allow", ACCOUNTS_PATH), source: src })).toBe(
      "different"
    );
  });

  it("buckets block/allow across models", () => {
    const oma = (value: string): CoverageSetting => ({
      setting: { settingId: `omaUri:${ACCOUNTS_PATH}`, cspArea: "", displayName: "", value, cspNode: ACCOUNTS_NODE },
      source: src,
    });
    expect(compareValues(ref, oma("0"))).toBe("same");
    expect(compareValues(ref, oma("1"))).toBe("different");
  });

  it("calls a cross-model value it can't map unverifiable, never different", () => {
    const oma: CoverageSetting = {
      setting: {
        settingId: "omaUri:./Device/Vendor/MSFT/X/Y",
        cspArea: "",
        displayName: "",
        value: "2",
        cspNode: "x/y",
      },
      source: src,
    };
    const required: CoverageSetting = {
      setting: catalog("device_x_y", "Required", "./Device/Vendor/MSFT/X/Y"),
      source: src,
    };
    expect(compareValues(required, oma)).toBe("unverifiable");
  });

  it("uses a crosswalked template's mapped value, and has nothing to compare without one", () => {
    const template = (cspNodeValue?: string): CoverageSetting => ({
      setting: {
        settingId: "windows10GeneralConfiguration:microsoftAccountBlocked",
        cspArea: "",
        displayName: "",
        value: "true",
        cspNode: ACCOUNTS_NODE,
        ...(cspNodeValue ? { cspNodeValue } : {}),
      },
      source: src,
    });
    expect(compareValues(ref, template("Block"))).toBe("same");
    expect(compareValues(ref, template())).toBe("unverifiable");
  });
});

describe("compareSettingCoverage", () => {
  it("finds a setting wherever the target configures it, whatever the policy is called", () => {
    const reference = inputs(
      policy("ref-1", [catalog("def_a", "1"), catalog("def_b", "Enabled")]),
      policy("ref-2", [catalog("def_c", "30")])
    );
    // The target splits the same three settings differently, under other names.
    const target = inputs(
      policy("t-1", [catalog("def_c", "30"), catalog("def_a", "1")], { displayName: "Contoso – Security" }),
      policy("t-2", [catalog("def_b", "enabled")], { displayName: "Contoso – Misc" })
    );
    const report = compareSettingCoverage(reference, target);
    expect(report.summary).toMatchObject({ total: 3, match: 3, missing: 0, configuredPercent: 100, matchPercent: 100 });
  });

  it("reports missing, different and mixed settings, and rounds percentages down", () => {
    const reference = inputs(policy("r", [catalog("a", "1"), catalog("b", "1"), catalog("c", "1")]));
    const target = inputs(policy("t1", [catalog("b", "2"), catalog("c", "1")]), policy("t2", [catalog("c", "0")]));
    const report = compareSettingCoverage(reference, target);
    const status = Object.fromEntries(report.rows.map((r) => [r.key, r.status]));
    expect(status).toEqual({ "def:a": "missing", "def:b": "different", "def:c": "mixed" });
    expect(report.summary.configured).toBe(2);
    expect(report.summary.configuredPercent).toBe(66);
    expect(report.summary.matchPercent).toBe(0);
  });

  it("matches a Settings Catalog reference through an OMA-URI in the target", () => {
    const reference = inputs(policy("r", [catalog(ACCOUNTS_DEF, "Block", ACCOUNTS_PATH)]));
    const target = inputs(
      policy(
        "t",
        [
          {
            settingId: `omaUri:${ACCOUNTS_PATH}`,
            cspArea: "Custom",
            displayName: "MSA",
            value: "0",
            cspNode: ACCOUNTS_NODE,
          },
        ],
        { kind: "deviceConfiguration" }
      )
    );
    const [row] = compareSettingCoverage(reference, target).rows;
    expect(row.status).toBe("match");
    expect(row.target[0].matchedBy).toBe("csp");
  });

  it("matches an OMA-URI reference through a Settings Catalog setting in the target", () => {
    const reference = inputs(
      policy("r", [
        {
          settingId: `omaUri:${ACCOUNTS_PATH}`,
          cspArea: "Custom",
          displayName: "MSA",
          value: "0",
          cspNode: ACCOUNTS_NODE,
        },
      ])
    );
    const target = inputs(policy("t", [catalog(ACCOUNTS_DEF, "Block", ACCOUNTS_PATH)]));
    expect(compareSettingCoverage(reference, target).rows[0].status).toBe("match");
  });

  it("never pairs two Settings Catalog definitions just because they share a CSP node", () => {
    const node = "./Vendor/MSFT/ApplicationControl/Policies";
    const reference = inputs(policy("r", [catalog("appcontrol_auditmode", "Enabled", node)]));
    const target = inputs(policy("t", [catalog("appcontrol_xmlupload", "<SiPolicy/>", node)]));
    expect(compareSettingCoverage(reference, target).rows[0].status).toBe("missing");
  });

  it("prefers an exact key match over a CSP-node match", () => {
    const reference = inputs(policy("r", [catalog(ACCOUNTS_DEF, "Block", ACCOUNTS_PATH)]));
    const target = inputs(
      policy("t1", [catalog(ACCOUNTS_DEF, "Block", ACCOUNTS_PATH)]),
      policy("t2", [
        {
          settingId: `omaUri:${ACCOUNTS_PATH}`,
          cspArea: "Custom",
          displayName: "MSA",
          value: "1",
          cspNode: ACCOUNTS_NODE,
        },
      ])
    );
    const [row] = compareSettingCoverage(reference, target).rows;
    expect(row.status).toBe("match");
    expect(row.target).toHaveLength(1);
    expect(row.target[0].matchedBy).toBe("key");
  });

  it("reports a setting configured only in unassigned policies apart, and leaves it out of the headline", () => {
    const reference = inputs(policy("r", [catalog("a", "1"), catalog("b", "1")]));
    const target = inputs(
      policy("t", [catalog("a", "1")], { assignedGroupIds: [] }),
      policy("t2", [catalog("b", "1")])
    );
    const report = compareSettingCoverage(reference, target);
    expect(report.rows.find((r) => r.key === "def:a")?.status).toBe("unassigned");
    expect(report.rows.find((r) => r.key === "def:a")?.target).toHaveLength(1);
    expect(report.summary).toMatchObject({
      total: 2,
      configured: 1,
      unassigned: 1,
      configuredPercent: 50,
      matchPercent: 50,
    });
  });

  it("judges values on assigned policies only when both kinds configure a setting", () => {
    const reference = inputs(policy("r", [catalog("a", "1")]));
    const target = inputs(
      policy("t1", [catalog("a", "1")]),
      policy("t2", [catalog("a", "0")], { assignedGroupIds: [] })
    );
    const [row] = compareSettingCoverage(reference, target).rows;
    expect(row.status).toBe("match");
    expect(row.target).toHaveLength(2);
  });

  it("lists per-policy reference settings as not compared and leaves them out of the percentages", () => {
    const reference = inputs(
      policy("r", [
        catalog("a", "1"),
        { settingId: "windowsWifiConfiguration:r:ssid", cspArea: "Wi-Fi", displayName: "SSID", value: "Corp" },
      ])
    );
    const report = compareSettingCoverage(reference, []);
    expect(report.summary).toMatchObject({ total: 1, missing: 1, notCompared: 1, configuredPercent: 0 });
    expect(report.notCompared[0].displayName).toBe("SSID");
  });

  it("collapses a setting the reference configures twice into one row with both values", () => {
    const reference = inputs(policy("r1", [catalog("a", "1")]), policy("r2", [catalog("a", "2")]));
    const target = inputs(policy("t", [catalog("a", "2")]));
    const [row] = compareSettingCoverage(reference, target).rows;
    expect(row.referenceValues).toEqual(["1", "2"]);
    expect(row.referenceSources.map((s) => s.policyId)).toEqual(["r1", "r2"]);
    expect(row.status).toBe("match");
  });

  it("is 100% against an empty reference rather than dividing by zero", () => {
    expect(compareSettingCoverage([], []).summary).toMatchObject({
      total: 0,
      configuredPercent: 100,
      matchPercent: 100,
    });
  });

  it("scores the demo tenant against itself with nothing missing", () => {
    const all = coverageInputsFromPolicies(demoTenantData().policies, { platform: "windows" });
    const report = compareSettingCoverage(all, all);
    expect(report.summary.total).toBeGreaterThan(0);
    expect(report.summary.missing).toBe(0);
    // Its unassigned policies are the only gap: they reach no device.
    expect(report.summary.configured + report.summary.unassigned).toBe(report.summary.total);
    const assignedOnly = coverageInputsFromPolicies(
      demoTenantData().policies.filter((p) => p.assignedGroupIds.length > 0),
      { platform: "windows" }
    );
    expect(compareSettingCoverage(assignedOnly, all).summary.configuredPercent).toBe(100);
  });

  it("filters inputs by platform and by policy id", () => {
    const ps = [policy("w", [catalog("a", "1")]), policy("m", [catalog("b", "1")], { platform: "macos" })];
    expect(coverageInputsFromPolicies(ps, { platform: "macos" }).map((c) => c.source.policyId)).toEqual(["m"]);
    expect(coverageInputsFromPolicies(ps, { policyIds: ["w"] }).map((c) => c.source.policyId)).toEqual(["w"]);
  });
});

describe("exports", () => {
  const report = compareSettingCoverage(
    inputs(policy("r", [catalog("a", "1"), catalog("b", "1")])),
    inputs(policy("t", [catalog("a", "1")]))
  );

  it("writes one CSV row per reference setting under a header", () => {
    const lines = settingCoverageToCsv(report).slice(1).split("\r\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('"Status"');
    expect(lines.some((l) => l.startsWith('"Missing"'))).toBe(true);
  });

  it("writes an xlsx workbook", () => {
    const bytes = settingCoverageToXlsx(report);
    expect([bytes[0], bytes[1]]).toEqual([0x50, 0x4b]); // "PK", a ZIP
  });
});
