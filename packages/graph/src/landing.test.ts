import { describe, expect, it } from "vitest";
import { LANDING_REPORTS_PERMISSION } from "@intune-preflight/shared";
import { GraphHttpError, mapWithConcurrency, type GraphClient } from "./graphClient.js";
import { readComplianceStatus, readLandingStatus, readReport, readScriptStatus, tableRows } from "./landing.js";

// The Landing check's reads against tables shaped like the ones Intune returned
// when these actions were probed on a real tenant (2026-12-01): a Schema of
// column names, Values in that order, and a TotalRowCount.

const P1 = "f4eb192b-9bdf-44f5-81ab-ed1b2329365b";
const P2 = "e0e15a6c-48d7-4c66-9379-7195384f2edd";
const P3 = "0dea91f5-a5e6-45b9-bdde-0c2d99d60565";
const APP_FAIL = "eadb6eee-f1a9-4a14-b005-31452038f290";
const APP_OK = "9a46e3e6-08d3-46f7-99e7-704a7d23df34";

const table = (columns: string[], values: unknown[][], total = values.length) => ({
  TotalRowCount: total,
  Schema: columns.map((Column) => ({ Column, PropertyType: "String" })),
  Values: values,
});

const SUMMARY_COLUMNS = [
  "PolicyId",
  "PolicyName",
  "UnifiedPolicyType_loc",
  "PolicyBaseTypeName",
  "UnifiedPolicyPlatformType",
  "NumberOfNotApplicableDevices",
  "NumberOfCompliantDevices",
  "NumberOfNonCompliantDevices",
  "NumberOfErrorDevices",
  "NumberOfConflictDevices",
];

type Handler = (action: string, body: Record<string, unknown>) => unknown;

type GetHandler = (path: string) => unknown;

/** The tenant's script collections and run data; by default, none. */
const noScripts: GetHandler = (path) => {
  if (path.includes("?$select=id,displayName")) return [];
  throw new Error(`unexpected GET ${path}`);
};

function fakeClient(handler: Handler, onGet: GetHandler = noScripts) {
  const calls: { action: string; body: Record<string, unknown> }[] = [];
  const gets: string[] = [];
  const client: GraphClient = {
    graphGetObject: async <T>(path: string): Promise<T> => {
      gets.push(path);
      return onGet(path) as T;
    },
    graphGetCollection: async <T>(path: string): Promise<T[]> => {
      gets.push(path);
      return onGet(path) as T[];
    },
    graphPostAction: async <T>(path: string, body: unknown): Promise<T> => {
      const action = path.replace("/deviceManagement/reports/", "");
      calls.push({ action, body: body as Record<string, unknown> });
      return handler(action, body as Record<string, unknown>) as T;
    },
    graphCount: async () => {
      throw new GraphHttpError("not found", 404);
    },
    mapWithConcurrency,
    concurrency: 4,
    resetGraphStats: () => {},
    getGraphStats: () => ({ requests: 0, retries: 0, throttled: 0, serverErrors: 0, timeouts: 0 }),
  };
  return { client, calls, gets };
}

const forbidden = () => {
  throw new GraphHttpError("Graph request failed (403 Forbidden)", 403);
};

/** A tenant with: a failing Settings Catalog profile, a failing custom profile, and a healthy ADMX one. */
const tenantHandler: Handler = (action, body) => {
  const filter = String(body.filter ?? "");
  switch (action) {
    case "getConfigurationPolicyNonComplianceSummaryReport":
      return table(SUMMARY_COLUMNS, [
        [P1, "EPM", "Settings Catalog", "DeviceManagementConfigurationPolicy", "Windows10", 0, 2, 0, 2, 0],
        [P2, "Custom", "Custom", "Microsoft.Management.Services.Api.DeviceConfiguration", "Windows10", 0, 0, 0, 2, 0],
        [P3, "Chrome ADMX", "Administrative Templates", "DeviceConfigurationAdmxPolicy", "Windows10", 0, 7, 0, 0, 0],
      ]);
    case "getConfigurationPolicyDeviceSummaryReport":
      if (filter.includes(P2)) throw new GraphHttpError("Graph request failed (400 Bad Request)", 400);
      return table(
        [...SUMMARY_COLUMNS, "NumberOfInProgressDevices"],
        // Per device AND user, so double the summary's per-device counts.
        [[P1, "EPM", "Settings Catalog", "DeviceManagementConfigurationPolicy", "Windows10", 2, 4, 0, 4, 0, 3]]
      );
    case "getConfigurationPolicySettingsDeviceSummaryReport":
      return table(
        [
          "PolicyId",
          "SettingId",
          "SettingId_loc",
          "SettingName",
          "NumberOfCompliantDevices",
          "NumberOfErrorDevices",
          "NumberOfConflictDevices",
        ],
        [[P1, "s1", "Default elevation response", "Default elevation response", 0, 2, 0]]
      );
    case "getDeviceConfigurationPolicySettingsSummaryReport":
      return table(
        [
          "PolicyId",
          "SettingId",
          "SettingName",
          "NumberOfCompliantDevices",
          "NumberOfErrorDevices",
          "NumberOfConflictDevices",
        ],
        [[P2, "s9", "Windows10CustomConfiguration", 0, 1, 0]]
      );
    case "getAppsInstallSummaryReport":
      return table(
        [
          "ApplicationId",
          "DisplayName",
          "Platform_loc",
          "InstalledDeviceCount",
          "FailedDeviceCount",
          "PendingInstallDeviceCount",
          "NotApplicableDeviceCount",
          "NotInstalledDeviceCount",
        ],
        [
          [APP_FAIL, "Docker Desktop", "Windows", 1, 3, 0, 0, 0],
          [APP_OK, ".NET 3.5", "Windows", 4, 0, 0, 0, 0],
        ]
      );
    case "getCompliancePolicyNonComplianceSummaryReport":
      return table(SUMMARY_COLUMNS, []);
    case "retrieveDeviceAppInstallationStatusReport":
      return table(
        ["AppInstallStateDetails_loc", "HexErrorCode", "ErrorCode"],
        [
          ["The application was not detected after installation completed successfully", "0x87D1041C", -2016345060],
          ["Fatal error during installation.", "0x80070643", -2147023293],
          ["The application was not detected after installation completed successfully", "0x87D1041C", -2016345060],
        ]
      );
    default:
      throw new Error(`unexpected action ${action}`);
  }
};

describe("tableRows / readReport", () => {
  it("keys rows by column name, whatever order Intune sends the columns in", () => {
    expect(tableRows(table(["B", "A"], [[2, 1]]))).toEqual([{ B: 2, A: 1 }]);
  });

  it("pages with top/skip until TotalRowCount", async () => {
    const { client, calls } = fakeClient((_a, body) => {
      const skip = Number(body.skip);
      return table(
        ["n"],
        skip >= 1200 ? [] : Array.from({ length: Math.min(500, 1200 - skip) }, (_, i) => [skip + i]),
        1200
      );
    });
    const { rows, partial } = await readReport(client, "x", {});
    expect(rows).toHaveLength(1200);
    expect(partial).toBe(false);
    expect(calls.map((c) => c.body.skip)).toEqual([0, 500, 1000]);
  });

  it("stops at the row ceiling and says the read was partial", async () => {
    const { client } = fakeClient((_a, body) =>
      table(
        ["n"],
        Array.from({ length: Number(body.top) }, () => [1]),
        10_000
      )
    );
    const { rows, partial } = await readReport(client, "x", {}, 600);
    expect(rows).toHaveLength(600);
    expect(partial).toBe(true);
  });
});

describe("readLandingStatus", () => {
  it("reads problem profiles with their settings, and apps with Intune's error codes", async () => {
    const { client, calls } = fakeClient(tenantHandler);
    const status = await readLandingStatus(client, () => new Date("2026-12-01T14:00:00Z"));

    expect(status.readAt).toBe("2026-12-01T14:00:00.000Z");
    // The healthy ADMX profile is not read in detail.
    expect(calls.some((c) => String(c.body.filter ?? "").includes(P3))).toBe(false);

    const epm = status.profiles!.find((p) => p.id === P1)!;
    expect(epm).toMatchObject({
      name: "EPM",
      typeLabel: "Settings Catalog",
      platformLabel: "Windows10",
      // Counted per device, from the non-compliance summary; only pending comes from the device summary.
      counts: { succeeded: 2, error: 2, conflict: 0, nonCompliant: 0, pending: 3, notApplicable: 0 },
      settings: [{ id: "s1", name: "Default elevation response", succeeded: 0, error: 2, conflict: 0 }],
    });
    // The device summary needs the base type in its filter, or Intune answers 400.
    const summaryCall = calls.find((c) => c.action === "getConfigurationPolicyDeviceSummaryReport")!;
    expect(summaryCall.body.filter).toBe(
      `((PolicyBaseTypeName eq 'DeviceManagementConfigurationPolicy') and (PolicyId eq '${P1}'))`
    );

    // Its device summary failed: listed from the non-compliance summary, pending not reported.
    const custom = status.profiles!.find((p) => p.id === P2)!;
    expect(custom.counts.pending).toBeUndefined();
    expect(custom.counts.error).toBe(2);
    expect(custom.settings).toEqual([
      { id: "s9", name: "Windows10CustomConfiguration", succeeded: 0, error: 1, conflict: 0 },
    ]);

    expect(status.apps).toHaveLength(2);
    const docker = status.apps!.find((a) => a.id === APP_FAIL)!;
    expect(docker.counts).toEqual({ installed: 1, failed: 3, pending: 0, notInstalled: 0, notApplicable: 0 });
    expect(docker.errors).toEqual([
      {
        code: "0x87D1041C",
        text: "The application was not detected after installation completed successfully",
        devices: 2,
      },
      { code: "0x80070643", text: "Fatal error during installation.", devices: 1 },
    ]);
    const errorCall = calls.find((c) => c.action === "retrieveDeviceAppInstallationStatusReport")!;
    expect(errorCall.body.filter).toBe(`(ApplicationId eq '${APP_FAIL}') and (InstallState eq '2')`);
    // Healthy apps get no per-device read.
    expect(calls.filter((c) => c.action === "retrieveDeviceAppInstallationStatusReport")).toHaveLength(1);
  });

  it("keeps the apps when the profile reports are refused, and names the permission", async () => {
    const { client } = fakeClient((action, body) =>
      action.startsWith("getConfiguration") ? forbidden() : tenantHandler(action, body)
    );
    const status = await readLandingStatus(client);
    expect(status.profiles).toBeUndefined();
    expect(status.profilesUnavailable?.reason).toBe("permission");
    expect(status.profilesUnavailable?.detail).toContain("DeviceManagementConfiguration.Read.All");
    expect(status.profilesUnavailable?.detail).toContain(LANDING_REPORTS_PERMISSION);
    expect(status.apps).toHaveLength(2);
  });

  it("keeps the profiles when the app reports are refused", async () => {
    const { client } = fakeClient((action, body) =>
      action === "getAppsInstallSummaryReport" ? forbidden() : tenantHandler(action, body)
    );
    const status = await readLandingStatus(client);
    expect(status.appsUnavailable?.reason).toBe("permission");
    expect(status.appsUnavailable?.detail).toContain("DeviceManagementApps.Read.All");
    expect(status.profiles).toHaveLength(2);
  });

  it("reports a non-permission failure as an error, without a permission hint", async () => {
    const { client } = fakeClient((action, body) => {
      if (action === "getAppsInstallSummaryReport") throw new GraphHttpError("Graph request failed (500)", 500);
      return tenantHandler(action, body);
    });
    const status = await readLandingStatus(client);
    expect(status.appsUnavailable).toEqual({
      reason: "error",
      detail: "Could not read Intune's app install reports. Try again; if it persists, check the log.",
    });
  });

  it("never sends an id that is not a GUID into a filter", async () => {
    const { client, calls } = fakeClient((action) => {
      if (action === "getConfigurationPolicyNonComplianceSummaryReport") {
        return table(SUMMARY_COLUMNS, [["x') or (1 eq 1", "Bad", "", "", "", 0, 0, 0, 1, 0]]);
      }
      if (action === "getAppsInstallSummaryReport") return table(["ApplicationId"], [["nope"]]);
      if (action === "getCompliancePolicyNonComplianceSummaryReport") return table(SUMMARY_COLUMNS, []);
      throw new Error(`unexpected ${action}`);
    });
    const status = await readLandingStatus(client);
    expect(status.profiles).toEqual([]);
    expect(status.apps).toEqual([]);
    expect(calls.map((c) => c.action).sort()).toEqual([
      "getAppsInstallSummaryReport",
      "getCompliancePolicyNonComplianceSummaryReport",
      "getConfigurationPolicyNonComplianceSummaryReport",
    ]);
  });
});

const C1 = "c0f4911a-7ce6-4804-8563-677a2665d379";
const WIN_SCRIPT = "1bf2e533-63b6-449a-856c-4764cf263672";
const WIN_SCRIPT_OK = "93c90de7-b6d1-4af9-ab9e-4cc700c1e281";

describe("readComplianceStatus", () => {
  it("keeps compliance policies with errors, with non-compliance read but apart", async () => {
    const { client, calls } = fakeClient((action) => {
      if (action === "getCompliancePolicyNonComplianceSummaryReport") {
        return table(SUMMARY_COLUMNS, [
          [
            C1,
            "Default Device Compliance Policy",
            "Unknown",
            "Microsoft.Management.Services.Api.DeviceCompliancePolicy",
            "Windows10",
            3,
            50,
            40,
            2,
            0,
          ],
          // Intune's compliance summary also lists ADMX profiles: not compliance, skipped.
          [P3, "Chrome ADMX", "Endpoint Security", "DeviceConfigurationAdmxPolicy", "Windows10", 6, 0, 7, 1, 0],
        ]);
      }
      if (action === "getDeviceStatusSummaryByCompliancePolicySettingsReport") {
        return table(
          [
            "SettingId",
            "PolicyId",
            "SettingName",
            "SettingNm_loc",
            "NumberOfCompliantDevices",
            "NumberOfNonCompliantDevices",
            "NumberOfErrorDevices",
          ],
          [["bitlocker", C1, "BitLockerEnabled", "Require BitLocker", 90, 8, 2]]
        );
      }
      throw new Error(`unexpected ${action}`);
    });
    const { compliance } = await readComplianceStatus(client);
    expect(compliance).toEqual([
      {
        id: C1,
        name: "Default Device Compliance Policy",
        category: "compliance",
        typeLabel: "Compliance policy",
        platformLabel: "Windows10",
        counts: { succeeded: 50, error: 2, conflict: 0, nonCompliant: 40, notApplicable: 3 },
        settings: [{ id: "bitlocker", name: "Require BitLocker", succeeded: 90, error: 2, conflict: 0 }],
      },
    ]);
    expect(calls.some((c) => String(c.body.filter ?? "").includes(P3))).toBe(false);
  });

  it("is unavailable with the permission named when Graph refuses", async () => {
    const { client } = fakeClient(forbidden);
    const res = await readComplianceStatus(client);
    expect(res.complianceUnavailable?.reason).toBe("permission");
    expect(res.complianceUnavailable?.detail).toContain(LANDING_REPORTS_PERMISSION);
  });
});

describe("readScriptStatus", () => {
  const scriptGets: GetHandler = (path) => {
    if (path === "/deviceManagement/deviceManagementScripts?$select=id,displayName") {
      return [
        { id: WIN_SCRIPT, displayName: "Set time zone" },
        { id: WIN_SCRIPT_OK, displayName: "Fine" },
      ];
    }
    if (path === "/deviceManagement/deviceShellScripts?$select=id,displayName") return [];
    if (path.endsWith(`${WIN_SCRIPT}/runSummary`)) return { successDeviceCount: 7, errorDeviceCount: 3 };
    if (path.endsWith(`${WIN_SCRIPT_OK}/runSummary`)) return { successDeviceCount: 5, errorDeviceCount: 0 };
    if (path.includes(`${WIN_SCRIPT}/deviceRunStates`)) {
      return {
        value: [
          { runState: "fail", errorCode: -2147024894, errorDescription: "The system cannot find the file specified." },
          { runState: "scriptError", errorCode: 1, errorDescription: "" },
          { runState: "fail", errorCode: -2147024894, errorDescription: "The system cannot find the file specified." },
          { runState: "success", errorCode: 0, errorDescription: "" },
        ],
        "@odata.nextLink": "https://graph.microsoft.com/beta/next",
      };
    }
    throw new Error(`unexpected GET ${path}`);
  };

  it("reads each script's run summary, and Intune's codes for the failing ones only", async () => {
    const { client, gets } = fakeClient(tenantHandler, scriptGets);
    const { scripts } = await readScriptStatus(client);
    expect(scripts).toEqual([
      {
        id: WIN_SCRIPT,
        name: "Set time zone",
        platform: "windows",
        succeeded: 7,
        error: 3,
        errors: [
          { code: "0x80070002", text: "The system cannot find the file specified.", devices: 2 },
          { code: "0x1", devices: 1 },
        ],
        errorsPartial: true,
      },
      { id: WIN_SCRIPT_OK, name: "Fine", platform: "windows", succeeded: 5, error: 0 },
    ]);
    // Never the script's output.
    const stateRead = gets.find((g) => g.includes("deviceRunStates"))!;
    expect(stateRead).toContain("$select=runState,errorCode,errorDescription");
    expect(stateRead).not.toContain("resultMessage");
    expect(gets.filter((g) => g.includes(`${WIN_SCRIPT_OK}/deviceRunStates`))).toHaveLength(0);
  });

  it("is unavailable only when neither script collection can be listed", async () => {
    const { client } = fakeClient(tenantHandler, () => forbidden());
    const res = await readScriptStatus(client);
    expect(res.scriptsUnavailable?.reason).toBe("permission");
    expect(res.scriptsUnavailable?.detail).toContain("DeviceManagementScripts.Read.All");
  });
});
