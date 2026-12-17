import { describe, expect, it } from "vitest";
import type { IntunePolicy } from "@intune-preflight/shared";
import type { TenantData } from "../tenantData.js";
import { demoTenantData } from "../demo/demoTenant.js";
import { flattenSettingsCatalogEntries } from "../normalize.js";
import type { CspSetting } from "@intune-preflight/shared";
import { compareSettingCoverage, compareValues, type CoverageSetting } from "../settingCoverage.js";
import { compareWithOib } from "./compare.js";
import { oibAuditSheets, oibMigrationSheets, oibMigrationToXlsx, oibPolicyAdvice } from "./export.js";
import { oibFamilyOf, parseOibPolicy, parseOibRelease, type OibSourceFile } from "./parse.js";
import { latestOibRelease, oibPolicyPaths, oibReleaseChoices } from "./source.js";

// Fixtures are written by hand in the SHAPE of OIB's IntuneManagement exports
// (raw Graph objects with OData annotations and action links), using
// Microsoft's own setting ids. No OIB file is copied here: OIB is GPL-3.0.

const AV = "device_vendor_msft_policy_config_defender_";
const choice = (id: string, option: string) => ({
  "@odata.type": "#microsoft.graph.deviceManagementConfigurationSetting",
  id: "0",
  settingInstance: {
    "@odata.type": "#microsoft.graph.deviceManagementConfigurationChoiceSettingInstance",
    settingDefinitionId: id,
    choiceSettingValue: { value: `${id}_${option}`, children: [] },
  },
});
const simple = (id: string, value: number) => ({
  id: "1",
  settingInstance: {
    "@odata.type": "#microsoft.graph.deviceManagementConfigurationSimpleSettingInstance",
    settingDefinitionId: id,
    simpleSettingValue: { "@odata.type": "#microsoft.graph.deviceManagementConfigurationIntegerSettingValue", value },
  },
});

function catalogExport(
  name: string,
  settings: unknown[],
  oibId = "2064828D-FB90-4A27-B4F9-3EE30F5A4DA2"
): OibSourceFile {
  return {
    path: `WINDOWS/IntuneManagement/SettingsCatalog/${name}.json`,
    json: {
      "@odata.type": "#microsoft.graph.deviceManagementConfigurationPolicy",
      "settings@odata.context": "https://graph.microsoft.com/beta/$metadata#...",
      "#microsoft.graph.assign": { target: "https://graph.microsoft.com/...", title: "microsoft.graph.assign" },
      name,
      description: `OIBID:${oibId}`,
      platforms: "windows10",
      technologies: "mdm,microsoftSense",
      settings,
    },
  };
}

const AV_POLICY = catalogExport("Win - OIB - ES - Defender Antivirus - D - AV Configuration - v4.0", [
  choice(`${AV}allowarchivescanning`, "1"),
  choice(`${AV}cloudblocklevel`, "2"),
  simple(`${AV}avgcpuloadfactor`, 50),
  choice(`${AV}puaprotection`, "1"),
]);

const COMPLIANCE: OibSourceFile = {
  path: "WINDOWS/IntuneManagement/CompliancePolicies/Win - OIB - CP - Device Health - U - BitLocker - v4.0.json",
  json: {
    "@odata.type": "#microsoft.graph.windows10CompliancePolicy",
    "#microsoft.graph.scheduleActionsForRules": { target: "x", title: "y" },
    displayName: "Win - OIB - CP - Device Health - U - BitLocker - v4.0",
    description: "OIBID:6DC752AA-1266-4FBD-BCDE-42384B5881EA",
    bitLockerEnabled: true,
    secureBootEnabled: false,
    passwordRequiredType: "deviceDefault",
    scheduledActionsForRule: [{ ruleName: null, scheduledActionConfigurations: [{ actionType: "block" }] }],
  },
};

const ring = (n: number, label: string, grace: number): OibSourceFile => ({
  path: `WINDOWS/IntuneManagement/UpdatePolicies/Win - OIB - WUfB - Ring ${n} - ${label} - v3.0.json`,
  json: {
    "@odata.type": "#microsoft.graph.windowsUpdateForBusinessConfiguration",
    displayName: `Win - OIB - WUfB - Ring ${n} - ${label} - v3.0`,
    description: "Devices in this ring...\nOIBID:F7739B87-82DE-4997-BA25-2561C252EF12",
    deadlineGracePeriodInDays: grace,
    qualityUpdatesPauseExpiryDateTime: "0001-01-01T00:00:00Z",
  },
});

const RELEASE = parseOibRelease({ platform: "windows", version: "4.0.1", tag: "windows-v4.0.1" }, [
  AV_POLICY,
  COMPLIANCE,
  ring(1, "Pilot", 1),
  ring(3, "Production", 3),
  { path: "WINDOWS/IntuneManagement/README.json", json: ["not", "a", "policy"] },
]);

function policy(over: Partial<IntunePolicy> & Pick<IntunePolicy, "id" | "displayName" | "settings">): IntunePolicy {
  return {
    kind: "settingsCatalog",
    platform: "windows",
    assignedGroupIds: ["grp"],
    excludedGroupIds: [],
    assignmentFilters: [],
    ...over,
  };
}

const tenant = (policies: IntunePolicy[]): TenantData => ({
  policies,
  groups: [],
  autopilotProfiles: [],
  assignmentFilters: [],
});

/** A tenant setting as the loader produces it, with the option's label AND its id. */
const tenantChoice = (id: string, option: string, label: string) => ({
  settingId: id,
  cspArea: "Defender",
  displayName: `Tenant name for ${id.replace(AV, "")}`,
  value: label,
  rawValue: `${id}_${option}`,
});

describe("parsing an OIB release", () => {
  it("reads a Settings Catalog export through the tenant's normaliser, keeping the option id", () => {
    const av = RELEASE.policies.find((p) => p.name.includes("AV Configuration"))!;
    expect(av.type).toBe("settingsCatalog");
    expect(av.oibId).toBe("2064828D-FB90-4A27-B4F9-3EE30F5A4DA2");
    const archive = av.settings.find((s) => s.settingId === `${AV}allowarchivescanning`)!;
    expect(archive.rawValue).toBe(`${AV}allowarchivescanning_1`);
    expect(archive.cspArea).toBe("Defender");
    const cpu = av.settings.find((s) => s.settingId === `${AV}avgcpuloadfactor`)!;
    expect(cpu.value).toBe("50");
    expect(cpu.rawValue).toBeUndefined();
  });

  it("reads a template export as the same <type>:<property> ids, without export-only keys or unset defaults", () => {
    const cp = RELEASE.policies.find((p) => p.name.includes("BitLocker"))!;
    expect(cp.type).toBe("template");
    expect(cp.settings.map((s) => s.settingId)).toEqual(["windows10CompliancePolicy:bitLockerEnabled"]);
  });

  it("drops the update rings' empty pause dates", () => {
    const pilot = RELEASE.policies.find((p) => p.name.includes("Pilot"))!;
    expect(pilot.settings.map((s) => s.settingId)).toEqual([
      "windowsUpdateForBusinessConfiguration:deadlineGracePeriodInDays",
    ]);
  });

  it("puts rings in one family and reports what it couldn't read", () => {
    expect(oibFamilyOf("Win - OIB - WUfB - Ring 1 - Pilot - v3.0")).toBe("Win - OIB - WUfB - Ring *");
    expect(oibFamilyOf("Win - OIB - ES - Defender Antivirus Updates - Ring 3 - Production - v3.4")).toBe(
      "Win - OIB - ES - Defender Antivirus Updates - Ring *"
    );
    expect(oibFamilyOf("Win - OIB - SC - Device Security - D - Timezone - v3.4")).toBeUndefined();
    expect(RELEASE.skipped).toEqual([{ path: "WINDOWS/IntuneManagement/README.json", reason: "not a JSON object" }]);
    expect(parseOibPolicy({ path: "x.json", json: { name: "Empty", settings: [] } })).toEqual({
      skipped: "no settings configured",
    });
  });
});

describe("the tenant's raw Settings Catalog value", () => {
  it("is the option id for a choice and a sorted list for a collection", () => {
    const [choiceSetting, list] = flattenSettingsCatalogEntries([
      { settingInstance: choice(`${AV}allowarchivescanning`, "1").settingInstance },
      {
        settingInstance: {
          settingDefinitionId: `${AV}excludedextensions`,
          simpleSettingCollectionValue: [{ value: "tmp" }, { value: "log" }],
        },
      },
    ]);
    expect(choiceSetting.rawValue).toBe(`${AV}allowarchivescanning_1`);
    expect(list.rawValue).toBe('["log","tmp"]');
  });
});

// OIB's matching is the shared setting-coverage module's (settingCoverage.ts).
// These pin what OIB relies on in it: option ids, OMA-URIs and ADMX children.
describe("setting-level coverage, as OIB uses it", () => {
  const ref = RELEASE.policies.find((p) => p.name.includes("AV Configuration"))!.settings;
  const archive = ref.find((s) => s.settingId.endsWith("allowarchivescanning"))!;
  const at = (setting: CspSetting, policyId = "p", assigned = true): CoverageSetting => ({
    setting,
    source: { policyId, policyName: policyId, kind: "settingsCatalog", platform: "windows", assigned },
  });
  const verdict = (target: CspSetting) => compareValues(at(archive, "oib"), at(target));

  it("matches option id to option id, ignoring labels", () => {
    expect(verdict(tenantChoice(`${AV}allowarchivescanning`, "1", "Allowed"))).toBe("same");
    expect(verdict(tenantChoice(`${AV}allowarchivescanning`, "0", "Not allowed"))).toBe("different");
  });

  it("won't guess between an option id and a bare label", () => {
    const labelOnly = { settingId: archive.settingId, cspArea: "Defender", displayName: "x", value: "Allowed" };
    expect(verdict(labelOnly)).toBe("unverifiable");
  });

  it("finds an OMA-URI on the same CSP path, and compares its plain value with the option", () => {
    const oma = (value: string) =>
      at({
        settingId: "omaUri:./Device/Vendor/MSFT/Policy/Config/Defender/AllowArchiveScanning",
        cspArea: "Custom (OMA-URI)",
        displayName: "Archive scanning",
        value,
        cspNode: "defender/allowarchivescanning",
      });
    // The OIB side has no definitions, so its node comes from the id the way the normaliser derives it.
    const reference = [at({ ...archive, cspNode: "defender/allowarchivescanning" }, "oib")];
    const same = compareSettingCoverage(reference, [oma("1")]);
    expect(same.rows[0]).toMatchObject({ status: "match", target: [{ matchedBy: "csp", verdict: "same" }] });
    expect(compareSettingCoverage(reference, [oma("0")]).rows[0].status).toBe("different");
  });

  it("doesn't pair an ADMX setting with its own children, which share its CSP node (Timezone policy)", () => {
    // Shaped like OIB's "Device Security - D - Timezone": an ADMX parent with
    // seven children, plus two plain settings. In the Settings Catalog every
    // child carries its parent's CSP node; only the id tells them apart.
    const NTP = "device_vendor_msft_policy_config_admx_w32time_w32time_policy_configure_ntpclient";
    const ntpNode = "ADMX_W32Time/W32TIME_POLICY_CONFIGURE_NTPCLIENT";
    const raw: [string, string, string | undefined][] = [
      [NTP, "Enabled", `${NTP}_1`],
      [`${NTP}_w32time_ntpserver`, "time.windows.com,0x9", undefined],
      [`${NTP}_w32time_type`, "NTP", `${NTP}_w32time_type_ntp`],
      [`${NTP}_w32time_crossSiteSyncFlags`, "2", undefined],
      [`${NTP}_w32time_resolvepeerbackoffminutes`, "15", undefined],
      [`${NTP}_w32time_resolvepeerbackoffmaxtimes`, "7", undefined],
      [`${NTP}_w32time_specialpollinterval`, "1024", undefined],
      [`${NTP}_w32time_eventlogflags`, "0", undefined],
      [
        "device_vendor_msft_policy_config_admx_w32time_w32time_policy_enable_ntpclient",
        "Enabled",
        "device_vendor_msft_policy_config_admx_w32time_w32time_policy_enable_ntpclient_1",
      ],
      ["device_vendor_msft_policy_config_timelanguagesettings_configuretimezone", "UTC", undefined],
    ];
    const setting = ([settingId, value, rawValue]: (typeof raw)[number]): CspSetting => ({
      settingId,
      cspArea: "Time",
      displayName: settingId,
      value,
      ...(rawValue ? { rawValue } : {}),
      ...(settingId.startsWith(NTP) ? { cspNode: ntpNode } : {}),
    });
    const report = compareSettingCoverage(
      raw.map((r) => at(setting(r), "oib")),
      raw.map((r) => at(setting(r), "Timezone"))
    );
    expect(report.rows.map((r) => r.status)).toEqual(Array(10).fill("match"));
    expect(report.rows.every((r) => r.target.length === 1 && r.target[0].matchedBy === "key")).toBe(true);

    // And through compareWithOib, as the Timezone policy itself.
    const tz: OibSourceFile = {
      path: "WINDOWS/IntuneManagement/SettingsCatalog/Win - OIB - SC - Device Security - D - Timezone - v3.4.json",
      json: { name: "Win - OIB - SC - Device Security - D - Timezone - v3.4", settings: [] },
    };
    const release = { ...parseOibRelease(RELEASE, [AV_POLICY]), policies: [] as typeof RELEASE.policies };
    release.policies.push({ name: tz.path, type: "settingsCatalog", path: tz.path, settings: raw.map(setting) });
    const cmp = compareWithOib(
      tenant([policy({ id: "tz", displayName: "Timezone", settings: raw.map(setting) })]),
      release
    );
    expect(cmp.policies[0].counts).toMatchObject({ total: 10, match: 10 });
    expect(cmp.overall.coverage).toBe(1);
  });

  it("doesn't take a CSP-path match from the same policy model, even with no id match", () => {
    const otherCatalog = at({
      ...tenantChoice(`${AV}allowarchivescanning_child`, "1", "On"),
      cspNode: "Defender/AllowArchiveScanning",
    });
    const reference = [at({ ...archive, cspNode: "Defender/AllowArchiveScanning" }, "oib")];
    expect(compareSettingCoverage(reference, [otherCatalog]).rows[0].status).toBe("missing");
  });
});

describe("comparing a tenant with OIB", () => {
  const data = tenant([
    policy({
      id: "p-av",
      displayName: "Corp AV",
      settings: [
        tenantChoice(`${AV}allowarchivescanning`, "1", "Allowed"),
        tenantChoice(`${AV}cloudblocklevel`, "6", "Zero tolerance blocking level"),
        tenantChoice(`${AV}allowemailscanning`, "1", "Allowed"),
      ],
    }),
    policy({
      id: "p-unassigned",
      displayName: "Draft AV",
      assignedGroupIds: [],
      settings: [tenantChoice(`${AV}puaprotection`, "1", "Enabled")],
    }),
    policy({
      id: "p-imported",
      displayName: "Win - OIB - CP - Device Health - U - BitLocker - v4.0",
      kind: "compliancePolicy",
      description: "OIBID:6DC752AA-1266-4FBD-BCDE-42384B5881EA",
      settings: [
        {
          settingId: "windows10CompliancePolicy:bitLockerEnabled",
          cspArea: "Compliance",
          displayName: "Bit Locker Enabled",
          value: "true",
        },
      ],
    }),
    policy({
      id: "p-ring-pilot",
      displayName: "Corp - Ring - Pilot",
      kind: "deviceConfiguration",
      settings: [
        {
          settingId: "windowsUpdateForBusinessConfiguration:deadlineGracePeriodInDays",
          cspArea: "Windows Update For Business Configuration",
          displayName: "Deadline Grace Period In Days",
          value: "1",
        },
      ],
    }),
    policy({
      id: "p-ring-prod",
      displayName: "Corp - Ring - Broad",
      kind: "deviceConfiguration",
      settings: [
        {
          settingId: "windowsUpdateForBusinessConfiguration:deadlineGracePeriodInDays",
          cspArea: "Windows Update For Business Configuration",
          displayName: "Deadline Grace Period In Days",
          value: "2",
        },
      ],
    }),
    policy({ id: "p-mac", displayName: "macOS thing", platform: "macos", settings: [] }),
  ]);
  const cmp = compareWithOib(data, RELEASE);
  const av = cmp.policies.find((p) => p.name.includes("AV Configuration"))!;
  const row = (suffix: string) => av.settings.find((s) => s.settingId.endsWith(suffix))!;

  it("looks only at the cockpit's policies in the loaded scope, counting each as applying", () => {
    const loaded = compareWithOib(data, RELEASE, { appliedPolicyIds: ["p-unassigned"], scopeDescription: "test" });
    expect(loaded.tenantPolicies.map((p) => p.id)).toEqual(["p-unassigned"]);
    const pua = loaded.policies
      .find((p) => p.name.includes("AV Configuration"))!
      .settings.find((s) => s.settingId.endsWith("puaprotection"))!;
    expect(pua).toMatchObject({ status: "match", matches: [{ policyId: "p-unassigned", assigned: true }] });
    expect(loaded.scope).toEqual({ kind: "loaded", description: "test" });
    expect(cmp.scope.kind).toBe("tenant");
    expect(oibAuditSheets(loaded)[0].rows).toContainEqual(["Scope", "Loaded in the cockpit: test"]);
  });

  it("counts only assigned policies on the release's platform; an unassigned one shows apart and doesn't count", () => {
    expect(cmp.tenantPolicies.map((p) => p.id).sort()).toEqual(["p-av", "p-imported", "p-ring-pilot", "p-ring-prod"]);
    expect(row("puaprotection")).toMatchObject({
      status: "unassigned",
      matches: [{ policyId: "p-unassigned", assigned: false, sameValue: true }],
    });
    expect(av.coverage).toBe(0.25);
  });

  it("gives each OIB setting its status, where it's set and with what, showing the tenant's label", () => {
    expect(row("allowarchivescanning")).toMatchObject({
      status: "match",
      oibValue: "Allowed",
      matches: [{ policyId: "p-av", policyName: "Corp AV", value: "Allowed", sameValue: true }],
    });
    expect(row("cloudblocklevel")).toMatchObject({ status: "different", oibValue: "2" });
    expect(row("avgcpuloadfactor").status).toBe("missing");
    expect(av.counts).toEqual({
      total: 4,
      match: 1,
      different: 1,
      mixed: 0,
      unverifiable: 0,
      unassigned: 1,
      missing: 1,
    });
    expect(av.coverage).toBe(0.25);
  });

  it("names OIB's settings from the tenant where it has them, assigned or not", () => {
    expect(row("allowarchivescanning").displayName).toBe("Tenant name for allowarchivescanning");
    expect(row("puaprotection").displayName).toBe("Tenant name for puaprotection");
    // Nowhere in the tenant: the name comes from the id.
    expect(row("avgcpuloadfactor").displayName).toBe("avgcpuloadfactor");
  });

  it("lists the production settings OIB doesn't cover, and how much of each policy OIB covers", () => {
    expect(cmp.notInOib.map((n) => `${n.policyId}:${n.settingId}`)).toEqual([`p-av:${AV}allowemailscanning`]);
    expect(cmp.tenantPolicies.find((p) => p.id === "p-av")).toMatchObject({ settingCount: 3, inOibCount: 2 });
  });

  it("labels imported OIB policies rather than hiding them, and advises on each policy", () => {
    const imported = cmp.tenantPolicies.find((p) => p.id === "p-imported")!;
    expect(imported.isOibImport).toBe(true);
    expect(oibPolicyAdvice(imported)).toMatch(/^Already an OIB policy/);
    const corp = cmp.tenantPolicies.find((p) => p.id === "p-av")!;
    expect(corp.isOibImport).toBe(false);
    expect(oibPolicyAdvice(corp)).toBe("Keep for the 1 setting OIB doesn't cover");
  });

  it("treats rings as alternatives: one tenant ring with OIB's value covers it, and only the best ring counts overall", () => {
    const pilot = cmp.policies.find((p) => p.name.includes("Pilot"))!;
    const prod = cmp.policies.find((p) => p.name.includes("Production"))!;
    expect(pilot.settings[0].status).toBe("match");
    expect(prod.settings[0].status).toBe("different");
    expect(pilot.countsTowardOverall).toBe(true);
    expect(prod.countsTowardOverall).toBe(false);
    // AV 4 + compliance 1 + the Pilot ring 1.
    expect(cmp.overall).toMatchObject({ total: 6, match: 3, different: 1, unassigned: 1, missing: 1 });
    expect(cmp.overall.coverage).toBe(0.5);
  });
});

describe("the sample tenant against OIB", () => {
  it("matches its OIB-derived settings by real id and shows the CORP override as policies disagreeing", () => {
    const cmp = compareWithOib(demoTenantData(), RELEASE);
    const av = cmp.policies.find((p) => p.name.includes("AV Configuration"))!;
    const archive = av.settings.find((s) => s.settingId.endsWith("allowarchivescanning"))!;
    expect(archive.status).toBe("match");
    expect(archive.displayName).toBe("Allow Archive Scanning");
    const cloud = av.settings.find((s) => s.settingId.endsWith("cloudblocklevel"))!;
    // OIB's value in the OIB-derived policy, the CORP override in another: policies disagree.
    expect(cloud.status).toBe("mixed");
    expect(cloud.oibValue).toBe("High");
    expect(cloud.matches.find((m) => !m.sameValue)?.policyName).toBe("CORP - Defender - Cloud Protection Tuning");
    const bitlocker = cmp.policies.find((p) => p.name.includes("BitLocker"))!;
    expect(bitlocker.settings[0].status).toBe("match");
  });
});

describe("the exports", () => {
  const cmp = compareWithOib(tenant([]), RELEASE);

  it("builds the migration worksheet with an action per OIB setting", () => {
    const sheets = oibMigrationSheets(cmp);
    expect(sheets.map((s) => s.name)).toEqual(["About", "Migration worksheet", "Not in OIB", "Production policies"]);
    expect(sheets[0].rows.some((r) => r[1].includes("GPL-3.0"))).toBe(true);
    const worksheet = sheets[1].rows;
    expect(worksheet[0]).toContain("Action");
    expect(worksheet).toHaveLength(1 + 4 + 1 + 1 + 1);
    expect(worksheet[1][8]).toBe("New: OIB adds this");
  });

  it("builds the audit with coverage per OIB policy and overall", () => {
    const sheets = oibAuditSheets(cmp);
    expect(sheets.map((s) => s.name)).toEqual(["About", "Coverage", "Settings"]);
    const coverage = sheets[1].rows;
    expect(coverage.at(-1)?.[0]).toBe("Overall");
    expect(coverage[0]).toContain("Configured but not assigned");
    expect(coverage.at(-1)?.at(-2)).toBe("0%");
  });

  it("is a real xlsx (a ZIP)", () => {
    const bytes = oibMigrationToXlsx(cmp);
    expect([bytes[0], bytes[1]]).toEqual([0x50, 0x4b]);
  });
});

describe("picking the release", () => {
  const releases = {
    platforms: [
      {
        id: "windows",
        folder: "WINDOWS",
        releases: [
          { version: "4.0", channel: "stable", tag: "windows-v4.0", prerelease: false },
          { version: "4.0.1", channel: "stable", tag: "windows-v4.0.1", name: "Bug Fix", prerelease: false },
          { version: "4.1", channel: "beta", tag: null, prerelease: true },
        ],
      },
      { id: "macos", folder: "MACOS", releases: [{ version: "1.0", channel: "unstable", tag: "macos-v1.0" }] },
    ],
  };

  it("takes the newest stable, tagged release", () => {
    expect(latestOibRelease(releases, "windows")).toMatchObject({
      version: "4.0.1",
      tag: "windows-v4.0.1",
      folder: "WINDOWS",
      name: "Bug Fix",
    });
    expect(latestOibRelease(releases, "macos")).toBeUndefined();
    expect(latestOibRelease({}, "windows")).toBeUndefined();
  });

  it("offers every stable release from v3.3, newest first, keeping OIB's name for the newest", () => {
    const github = [
      { tag_name: "windows-v4.0.1", published_at: "2026-11-05T10:00:00Z" },
      { tag_name: "windows-v4.0", published_at: "2026-09-30T10:00:00Z" },
      { tag_name: "windows-v3.10", published_at: "2026-06-01T10:00:00Z" },
      { tag_name: "windows-v3.8", published_at: "2026-05-08T10:00:00Z" },
      { tag_name: "windows-v4.1", prerelease: true },
      { tag_name: "windows-v3.9", draft: true },
      { tag_name: "windows-v3.3", published_at: "2024-09-02T10:00:00Z" },
      { tag_name: "v3.2" },
      { tag_name: "windows-v3.2" },
      { tag_name: "macos-v1.0" },
    ];
    const choices = oibReleaseChoices(releases, github, "windows");
    expect(choices.map((c) => c.tag)).toEqual([
      "windows-v4.0.1",
      "windows-v4.0",
      "windows-v3.10",
      "windows-v3.8",
      "windows-v3.3",
    ]);
    expect(choices[0]).toMatchObject({ name: "Bug Fix", folder: "WINDOWS" });
    expect(choices[1]).toMatchObject({ version: "4.0", folder: "WINDOWS", releaseDate: "2026-09-30" });
    // GitHub refused the list: just the newest.
    expect(oibReleaseChoices(releases, { message: "rate limited" }, "windows").map((c) => c.tag)).toEqual([
      "windows-v4.0.1",
    ]);
    expect(oibReleaseChoices(releases, github, "macos")).toEqual([]);
  });

  it("reads only the policy exports out of the release's tree", () => {
    const tree = {
      tree: [
        { path: "WINDOWS/PolicyManifest.json", type: "blob" },
        { path: "WINDOWS/IntuneManagement/SettingsCatalog", type: "tree" },
        { path: "WINDOWS/IntuneManagement/SettingsCatalog/b.json", type: "blob" },
        { path: "WINDOWS/IntuneManagement/CompliancePolicies/a.json", type: "blob" },
        { path: "MACOS/IntuneManagement/x.json", type: "blob" },
      ],
    };
    expect(oibPolicyPaths(tree, "WINDOWS")).toEqual([
      "WINDOWS/IntuneManagement/CompliancePolicies/a.json",
      "WINDOWS/IntuneManagement/SettingsCatalog/b.json",
    ]);
  });
});
