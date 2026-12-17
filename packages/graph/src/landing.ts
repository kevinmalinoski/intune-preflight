/**
 * Reads what the Landing check shows: Intune's own status counts for the
 * configuration profiles and apps it delivers, from the beta
 * `deviceManagement/reports` actions the admin center's blades call.
 *
 * Every call here is a POST that only reads. The research behind which actions,
 * which filters and which permissions is in docs/design/v4-landing-check.md;
 * the short version:
 *
 *   profiles: getConfigurationPolicyNonComplianceSummaryReport (the profiles
 *             with errors or conflicts), then per profile its device summary
 *             (for the in-progress count) and its per-setting summary.
 *   apps:     getAppsInstallSummaryReport (every app's counts), then per
 *             failing app the failed rows of
 *             retrieveDeviceAppInstallationStatusReport (Intune's error codes).
 *
 * The two halves are independent. A 401/403 on one leaves it `unavailable`
 * with the reason, and the other still loads, the way the Apps view is
 * optional. Nothing here throws to the caller.
 */

import {
  LANDING_REPORTS_PERMISSION,
  type LandingAppStatus,
  type LandingErrorDetail,
  type LandingProfileStatus,
  type LandingScriptStatus,
  type LandingSettingStatus,
  type LandingStatusData,
  type LandingUnavailable,
} from "@intune-preflight/shared";
import { type GraphClient, isGraphStatus } from "./graphClient.js";

const REPORTS = "/deviceManagement/reports";
/** Rows per report page. The admin center asks for 50; the actions accept far more. */
const PAGE = 500;
/** Ceiling on rows read from one report, so a huge tenant cannot turn one tab into thousands of calls. */
const MAX_ROWS = 5000;
/** Failed-device rows read per app for its error breakdown. Enough to rank the codes. */
const MAX_ERROR_ROWS = 1000;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The table every report action answers with. */
interface ReportTable {
  TotalRowCount?: number;
  Schema?: { Column?: string }[];
  Values?: unknown[][];
}

type Row = Record<string, unknown>;

/** A report's rows as objects keyed by column NAME: the column order is not part of any contract. */
export function tableRows(table: ReportTable | undefined): Row[] {
  const columns = (table?.Schema ?? []).map((c) => c.Column ?? "");
  return (table?.Values ?? []).map((values) => Object.fromEntries(columns.map((c, i) => [c, values[i]])));
}

/**
 * Every row of a report, paged with `top`/`skip` up to `maxRows`. `partial` is
 * true when the report had more rows than were read.
 */
export async function readReport(
  client: GraphClient,
  action: string,
  body: Record<string, unknown>,
  maxRows = MAX_ROWS
): Promise<{ rows: Row[]; partial: boolean }> {
  const rows: Row[] = [];
  let total = Infinity;
  while (rows.length < total && rows.length < maxRows) {
    const top = Math.min(PAGE, maxRows - rows.length);
    const table = await client.graphPostAction<ReportTable>(
      `${REPORTS}/${action}`,
      { ...body, top, skip: rows.length },
      true
    );
    const page = tableRows(table);
    rows.push(...page);
    total = typeof table?.TotalRowCount === "number" ? table.TotalRowCount : rows.length;
    if (page.length === 0) break;
  }
  return { rows, partial: rows.length < total };
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : Number(v) || 0);
const optNum = (v: unknown): number | undefined =>
  v === undefined || v === null || v === "" ? undefined : Number.isFinite(Number(v)) ? Number(v) : undefined;
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v : undefined);

function unavailableFrom(err: unknown, what: string, permission: string): LandingUnavailable {
  if (isGraphStatus(err, 401, 403)) {
    return {
      reason: "permission",
      detail:
        `Microsoft Graph refused to read Intune's ${what} reports. ` +
        `The app registration needs ${permission} or ${LANDING_REPORTS_PERMISSION}, and when you sign in as yourself, ` +
        `an Intune role that can read reports (Read Only Operator is enough).`,
    };
  }
  console.warn(`Landing check: reading ${what} reports failed: ${(err as Error).message}`);
  return {
    reason: "error",
    detail: `Could not read Intune's ${what} reports. Try again; if it persists, check the log.`,
  };
}

/** The `PolicyBaseTypeName` a Settings Catalog (and Endpoint security) policy carries in the reports. */
const SETTINGS_CATALOG_BASE = "DeviceManagementConfigurationPolicy";
/** Legacy Endpoint security intents: no per-setting report Preflight reads. */
const INTENT_BASE = "Microsoft.Management.Services.Api.DeviceManagementIntent";

async function readProfileDetail(client: GraphClient, row: Row): Promise<LandingProfileStatus | undefined> {
  const id = str(row.PolicyId);
  if (!id || !GUID.test(id)) return undefined;
  const base = str(row.PolicyBaseTypeName) ?? "";

  // The device summary is the only report with the in-progress count. Without
  // it the profile still lists, with pending "not reported". Its other counts
  // are per device and user, so they are not used: see below.
  let detail: Row | undefined;
  try {
    const baseFilter = base ? `(PolicyBaseTypeName eq '${base.replace(/'/g, "''")}') and ` : "";
    const res = await client.graphPostAction<ReportTable>(
      `${REPORTS}/getConfigurationPolicyDeviceSummaryReport`,
      { filter: `(${baseFilter}(PolicyId eq '${id}'))` },
      true
    );
    detail = tableRows(res)[0];
  } catch (err) {
    console.warn(`Landing check: device summary for ${id} failed: ${(err as Error).message}`);
  }
  const from = detail ?? row;

  let settings: LandingSettingStatus[] | undefined;
  if (base !== INTENT_BASE) {
    const action =
      base === SETTINGS_CATALOG_BASE
        ? "getConfigurationPolicySettingsDeviceSummaryReport"
        : "getDeviceConfigurationPolicySettingsSummaryReport";
    try {
      const { rows } = await readReport(client, action, { filter: `(PolicyId eq '${id}')` });
      settings = rows.map((s) => ({
        id: String(s.SettingId ?? ""),
        name: str(s.SettingName) ?? str(s.SettingId_loc) ?? String(s.SettingId ?? ""),
        succeeded: num(s.NumberOfCompliantDevices),
        error: num(s.NumberOfErrorDevices),
        conflict: num(s.NumberOfConflictDevices),
      }));
    } catch (err) {
      console.warn(`Landing check: per-setting summary for ${id} failed: ${(err as Error).message}`);
    }
  }

  // The counts come from the non-compliance summary (`row`), which counts each
  // device once. The device summary counts a status row per device AND user:
  // one device with a user signed in reports twice (seen in a real tenant: a
  // profile assigned to one device read "1 of 2 failing"). It is read only for
  // the in-progress count, which nothing else reports.
  const pending = detail ? optNum(detail.NumberOfInProgressDevices) : undefined;
  const nonCompliant = optNum(row.NumberOfNonCompliantDevices);
  const notApplicable = optNum(row.NumberOfNotApplicableDevices);
  return {
    id,
    name: str(from.PolicyName) ?? id,
    ...(str(from.UnifiedPolicyType_loc) ? { typeLabel: str(from.UnifiedPolicyType_loc) } : {}),
    ...(str(from.UnifiedPolicyPlatformType) ? { platformLabel: str(from.UnifiedPolicyPlatformType) } : {}),
    counts: {
      succeeded: num(row.NumberOfCompliantDevices),
      error: num(row.NumberOfErrorDevices),
      conflict: num(row.NumberOfConflictDevices),
      ...(nonCompliant !== undefined ? { nonCompliant } : {}),
      ...(pending !== undefined ? { pending } : {}),
      ...(notApplicable !== undefined ? { notApplicable } : {}),
    },
    ...(settings ? { settings } : {}),
  };
}

/** Configuration profiles Intune reports errors or conflicts for, with their counts and settings. */
export async function readProfileStatus(
  client: GraphClient
): Promise<Pick<LandingStatusData, "profiles" | "profilesUnavailable">> {
  let summary: Row[];
  try {
    summary = (await readReport(client, "getConfigurationPolicyNonComplianceSummaryReport", {})).rows;
  } catch (err) {
    return {
      profilesUnavailable: unavailableFrom(err, "configuration profile", "DeviceManagementConfiguration.Read.All"),
    };
  }
  // The summary also lists profiles with nothing wrong (Administrative
  // Templates, in practice). Only errors and conflicts are worth a detail read.
  const problems = summary.filter((r) => num(r.NumberOfErrorDevices) + num(r.NumberOfConflictDevices) > 0);
  const details = await client.mapWithConcurrency(problems, client.concurrency, (r) => readProfileDetail(client, r));
  return { profiles: details.filter((p): p is LandingProfileStatus => p !== undefined) };
}

/**
 * Compliance policies Intune reports errors or conflicts for. The summary has
 * the same columns as the configuration one, so `nonCompliant` is read
 * alongside and kept apart: a non-compliant device is the policy working.
 *
 * Intune's compliance summary also lists some Administrative Templates
 * profiles (seen in a real tenant), so only rows whose base type is a
 * compliance policy are kept.
 */
export async function readComplianceStatus(
  client: GraphClient
): Promise<Pick<LandingStatusData, "compliance" | "complianceUnavailable">> {
  let summary: Row[];
  try {
    summary = (await readReport(client, "getCompliancePolicyNonComplianceSummaryReport", {})).rows;
  } catch (err) {
    return {
      complianceUnavailable: unavailableFrom(err, "compliance policy", "DeviceManagementConfiguration.Read.All"),
    };
  }
  const problems = summary.filter(
    (r) =>
      /compliance/i.test(String(r.PolicyBaseTypeName ?? "")) &&
      typeof r.PolicyId === "string" &&
      GUID.test(r.PolicyId) &&
      num(r.NumberOfErrorDevices) + num(r.NumberOfConflictDevices) > 0
  );
  const compliance = await client.mapWithConcurrency(problems, client.concurrency, async (r) => {
    const id = r.PolicyId as string;
    let settings: LandingSettingStatus[] | undefined;
    try {
      const { rows } = await readReport(client, "getDeviceStatusSummaryByCompliancePolicySettingsReport", {
        filter: `(PolicyId eq '${id}')`,
      });
      settings = rows.map((x) => ({
        id: String(x.SettingId ?? ""),
        name: str(x.SettingNm_loc) ?? str(x.SettingName) ?? String(x.SettingId ?? ""),
        succeeded: num(x.NumberOfCompliantDevices),
        error: num(x.NumberOfErrorDevices),
        // The per-setting compliance report has no conflict column.
        conflict: 0,
      }));
    } catch (err) {
      console.warn(`Landing check: per-setting compliance for ${id} failed: ${(err as Error).message}`);
    }
    const nonCompliant = optNum(r.NumberOfNonCompliantDevices);
    const notApplicable = optNum(r.NumberOfNotApplicableDevices);
    const status: LandingProfileStatus = {
      id,
      name: str(r.PolicyName) ?? id,
      category: "compliance",
      typeLabel: "Compliance policy",
      ...(str(r.UnifiedPolicyPlatformType) ? { platformLabel: str(r.UnifiedPolicyPlatformType) } : {}),
      counts: {
        succeeded: num(r.NumberOfCompliantDevices),
        error: num(r.NumberOfErrorDevices),
        conflict: num(r.NumberOfConflictDevices),
        ...(nonCompliant !== undefined ? { nonCompliant } : {}),
        ...(notApplicable !== undefined ? { notApplicable } : {}),
      },
      ...(settings ? { settings } : {}),
    };
    return status;
  });
  return { compliance };
}

/** The script collections and their platforms. Both are beta-only in Graph. */
const SCRIPT_SOURCES = [
  { path: "/deviceManagement/deviceManagementScripts", platform: "windows" },
  { path: "/deviceManagement/deviceShellScripts", platform: "macos" },
] as const;
/** Device run states read per failing script for its error breakdown. */
const MAX_SCRIPT_STATES = 1000;

interface RunSummary {
  successDeviceCount?: number;
  errorDeviceCount?: number;
}

/** Intune's error codes and descriptions for one script's failed runs. The script's own output is never read. */
async function readScriptErrors(
  client: GraphClient,
  path: string,
  id: string
): Promise<{ errors?: LandingErrorDetail[]; errorsPartial?: boolean }> {
  try {
    // Graph ignores a filter on `runState`, so the failed runs are picked out
    // here, from one bounded page.
    const page = await client.graphGetObject<{ value?: Row[]; "@odata.nextLink"?: string }>(
      `${path}/${id}/deviceRunStates?$select=runState,errorCode,errorDescription&$top=${MAX_SCRIPT_STATES}`,
      true
    );
    const groups = new Map<string, LandingErrorDetail>();
    for (const r of page?.value ?? []) {
      if (r.runState !== "fail" && r.runState !== "scriptError") continue;
      const code =
        typeof r.errorCode === "number" && r.errorCode !== 0
          ? `0x${(r.errorCode >>> 0).toString(16).toUpperCase()}`
          : undefined;
      const text = str(r.errorDescription);
      const key = `${code ?? ""}\u0000${text ?? ""}`;
      const g = groups.get(key) ?? { ...(code ? { code } : {}), ...(text ? { text } : {}), devices: 0 };
      g.devices++;
      groups.set(key, g);
    }
    const errors = [...groups.values()].sort((a, b) => b.devices - a.devices);
    return { errors, ...(page?.["@odata.nextLink"] ? { errorsPartial: true } : {}) };
  } catch (err) {
    console.warn(`Landing check: run states for script ${id} failed: ${(err as Error).message}`);
    return {};
  }
}

/** Every platform script with its run summary, and Intune's error codes for the ones with errors. */
export async function readScriptStatus(
  client: GraphClient
): Promise<Pick<LandingStatusData, "scripts" | "scriptsUnavailable">> {
  const scripts: LandingScriptStatus[] = [];
  let refused: unknown;
  for (const source of SCRIPT_SOURCES) {
    let items: Row[];
    try {
      items = await client.graphGetCollection<Row>(`${source.path}?$select=id,displayName`, true);
    } catch (err) {
      refused ??= err;
      continue;
    }
    const valid = items.filter((i) => typeof i.id === "string" && GUID.test(i.id));
    const read = await client.mapWithConcurrency(valid, client.concurrency, async (item) => {
      const id = item.id as string;
      try {
        const summary = await client.graphGetObject<RunSummary>(`${source.path}/${id}/runSummary`, true);
        const status: LandingScriptStatus = {
          id,
          name: str(item.displayName) ?? id,
          platform: source.platform,
          succeeded: num(summary?.successDeviceCount),
          error: num(summary?.errorDeviceCount),
        };
        if (status.error > 0) Object.assign(status, await readScriptErrors(client, source.path, id));
        return status;
      } catch (err) {
        console.warn(`Landing check: run summary for script ${id} failed: ${(err as Error).message}`);
        return undefined;
      }
    });
    scripts.push(...read.filter((x): x is LandingScriptStatus => x !== undefined));
  }
  // Unavailable only when NEITHER collection could be listed: a tenant whose
  // Windows scripts read and whose macOS read was refused still has rows.
  if (refused !== undefined && scripts.length === 0) {
    return { scriptsUnavailable: unavailableFrom(refused, "platform script", "DeviceManagementScripts.Read.All") };
  }
  return { scripts };
}

/** Intune's reasons for one app's failed installs, grouped by code and text, most devices first. */
async function readAppErrors(
  client: GraphClient,
  appId: string
): Promise<{ errors?: LandingErrorDetail[]; errorsPartial?: boolean }> {
  try {
    const { rows, partial } = await readReport(
      client,
      "retrieveDeviceAppInstallationStatusReport",
      {
        // InstallState 2 is a failed install. (AppInstallState, the column the
        // rows show, is rejected in a filter.)
        filter: `(ApplicationId eq '${appId}') and (InstallState eq '2')`,
        select: ["HexErrorCode", "ErrorCode", "AppInstallStateDetails"],
      },
      MAX_ERROR_ROWS
    );
    const groups = new Map<string, LandingErrorDetail>();
    for (const r of rows) {
      const code = str(r.HexErrorCode);
      const text = str(r.AppInstallStateDetails_loc);
      const key = `${code ?? ""}\u0000${text ?? ""}`;
      const g = groups.get(key) ?? { ...(code ? { code } : {}), ...(text ? { text } : {}), devices: 0 };
      g.devices++;
      groups.set(key, g);
    }
    const errors = [...groups.values()].sort((a, b) => b.devices - a.devices);
    return { errors, ...(partial ? { errorsPartial: true } : {}) };
  } catch (err) {
    console.warn(`Landing check: install status for app ${appId} failed: ${(err as Error).message}`);
    return {};
  }
}

/** Every app Intune reports install counts for, with error codes for the ones that fail. */
export async function readAppStatus(client: GraphClient): Promise<Pick<LandingStatusData, "apps" | "appsUnavailable">> {
  let summary: Row[];
  try {
    summary = (await readReport(client, "getAppsInstallSummaryReport", {})).rows;
  } catch (err) {
    return { appsUnavailable: unavailableFrom(err, "app install", "DeviceManagementApps.Read.All") };
  }
  const apps: LandingAppStatus[] = summary
    .filter((r) => typeof r.ApplicationId === "string" && GUID.test(r.ApplicationId))
    .map((r) => ({
      id: r.ApplicationId as string,
      name: str(r.DisplayName) ?? (r.ApplicationId as string),
      ...((str(r.Platform_loc) ?? str(r.AppPlatform))
        ? { platformLabel: str(r.Platform_loc) ?? str(r.AppPlatform) }
        : {}),
      counts: {
        installed: num(r.InstalledDeviceCount),
        failed: num(r.FailedDeviceCount),
        pending: num(r.PendingInstallDeviceCount),
        notInstalled: num(r.NotInstalledDeviceCount),
        notApplicable: num(r.NotApplicableDeviceCount),
      },
    }));
  const failing = apps.filter((a) => a.counts.failed > 0);
  await client.mapWithConcurrency(failing, client.concurrency, async (a) => {
    Object.assign(a, await readAppErrors(client, a.id));
  });
  return { apps };
}

/** Every part of the Landing check, read in parallel. Never throws. */
export async function readLandingStatus(
  client: GraphClient,
  now: () => Date = () => new Date()
): Promise<LandingStatusData> {
  const [profiles, apps, compliance, scripts] = await Promise.all([
    readProfileStatus(client),
    readAppStatus(client),
    readComplianceStatus(client),
    readScriptStatus(client),
  ]);
  return { readAt: now().toISOString(), ...profiles, ...apps, ...compliance, ...scripts };
}
