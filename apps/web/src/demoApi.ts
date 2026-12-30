// In-browser implementation of the API surface over a tenant held in memory.
// It runs the EXACT same pure engine the backend uses (computeSimulation,
// buildAssignmentReport, ...) -- no server, no network, nothing leaves the
// browser.
//
// Two uses: the static public demo, over the bundled sample tenant, and
// Snapshots' review mode, over a tenant opened from a .preflight.json file.
// Neither ever calls Microsoft Graph.
import {
  DEVICE_LOOKUP_DEMO,
  DEVICE_LOOKUP_SNAPSHOT,
  type DeviceLookupUnavailable,
  type DeviceMembershipResponse,
  type DeviceSearchResponse,
  type GroupEndpointsResponse,
  type LandingReport,
  type PolicyReachResponse,
  type Platform,
} from "@intune-preflight/shared";
import {
  DEMO_TENANT_ID,
  assignmentReportToCsv,
  assignmentReportToXlsx,
  buildAssignmentReport,
  buildLandingReport,
  computeSimulation,
  demoGroupEndpoints,
  demoLandingStatus,
  demoPolicyReach,
  demoTenantData,
  listAssignmentFilters,
  listGroupSummaries,
  listProfileNameWarnings,
  listUnassignedPolicies,
  narrowSimulation,
  simulationAppsToCsv,
  simulationAppsToXlsx,
  simulationToCsv,
  simulationToXlsx,
  XLSX_MIME,
  type BaselineCriteria,
  type TenantData,
} from "@intune-preflight/engine";
import type { SimulationExportFormat, ManifestExportFormat, SimulationInputs, TenantSnapshotSource } from "./api.ts";
import type { Download } from "./download.ts";

const ok = <T>(v: T) => Promise.resolve(v);

const toInputs = (i: SimulationInputs) => ({
  selectedGroupIds: i.groupIds ?? [],
  platform: i.platform,
  deviceFilterIds: i.deviceFilterIds ?? [],
  unassignedPolicyIds: i.unassignedPolicyIds ?? [],
});

// There is no backend to set a Content-Disposition, so hand the bytes straight
// to `saveDownload` and let it write the file client-side. This used to be a
// `data:` URL on the download anchor, which Safari refuses outright -- see
// download.ts for what that looked like on iPadOS.
const textFile = (mime: string, text: string): Download => ({ kind: "text", text, mime });
/** The xlsx export is a ZIP, so it goes to the Blob as bytes rather than text. */
const xlsxFile = (bytes: Uint8Array): Download => ({ kind: "bytes", bytes, mime: XLSX_MIME });

export interface MemoryApiOptions {
  /** What "Start from a real device" answers: there is no Graph behind an in-memory tenant. */
  deviceLookup: DeviceLookupUnavailable;
  /** What `snapshotSource` reports. A file keeps the mode and tenant id it was saved with. */
  source: Omit<TenantSnapshotSource, "tenant">;
}

/** A snapshot file holds the tenant's configuration, not Intune's reports: the Landing check has nothing to read. */
function snapshotLanding(): LandingReport {
  const unavailable = { reason: "error" as const, detail: "A snapshot file holds no Intune reports." };
  return {
    findings: [],
    profiles: { unavailable },
    apps: { unavailable },
    compliance: { unavailable },
    scripts: { unavailable },
  };
}

/** The API surface over a tenant already in memory. */
export function createMemoryApi(data: () => TenantData, options: MemoryApiOptions) {
  const demo = options.source.mode === "demo";
  return {
    health: () =>
      ok({
        status: "ok",
        demo,
        hasCredentials: false,
        loadWarnings: [] as string[],
        ...(demo ? {} : { loadedAt: data().loadedAt }),
      }),
    setMode: () => ok({ demo, hasCredentials: false, loadWarnings: [] as string[] }),
    groups: () => ok(listGroupSummaries(data())),
    filters: () => ok(listAssignmentFilters(data())),
    profileNameWarnings: () => ok(listProfileNameWarnings(data())),
    searchDevices: (_query: string, _signal?: AbortSignal) =>
      ok<DeviceSearchResponse>({ unavailable: options.deviceLookup }),
    deviceMembership: (_id: string) => ok<DeviceMembershipResponse>({ unavailable: options.deviceLookup }),
    unassignedPolicies: () => ok(listUnassignedPolicies(data())),
    landing: () =>
      ok<LandingReport>(
        demo ? { ...buildLandingReport(demoLandingStatus(), data()), sample: true } : snapshotLanding()
      ),
    // A snapshot file has no devices to count; the sample tenant has made-up ones.
    groupEndpoints: () =>
      ok<GroupEndpointsResponse>(demo ? demoGroupEndpoints() : { unavailable: options.deviceLookup }),
    policyReach: (platform: Platform) =>
      ok<PolicyReachResponse>(demo ? demoPolicyReach(platform) : { unavailable: options.deviceLookup }),
    policies: () => ok(data().policies),
    assignmentReport: (platform?: Platform) => ok(buildAssignmentReport(data(), platform)),
    assignmentReportExport: (platform?: Platform, format: ManifestExportFormat = "csv") => {
      const report = buildAssignmentReport(data(), platform);
      return format === "xlsx"
        ? xlsxFile(assignmentReportToXlsx(report))
        : textFile("text/csv", assignmentReportToCsv(report));
    },
    refresh: () => ok({ warnings: [] as string[] }),
    simulate: (inputs: SimulationInputs) => ok(computeSimulation(data(), toInputs(inputs))),
    snapshotSource: () => ok<TenantSnapshotSource>({ ...options.source, tenant: data() }),
    simulateExport: (inputs: SimulationInputs, format: SimulationExportFormat, criteria?: BaselineCriteria) => {
      // Narrowed in the tab, because the tab already holds the simulation. The
      // server build sends the criteria over the wire instead; both end up in
      // narrowSimulation, so a filtered export is the same rows wherever it is
      // produced.
      const sim = narrowSimulation(computeSimulation(data(), toInputs(inputs)), criteria);
      if (format === "xlsx") return xlsxFile(simulationToXlsx(sim));
      if (format === "apps-xlsx") return xlsxFile(simulationAppsToXlsx(sim) ?? new Uint8Array());
      if (format === "apps-csv") return textFile("text/csv", simulationAppsToCsv(sim) ?? "");
      return format === "csv"
        ? textFile("text/csv", simulationToCsv(sim))
        : textFile("application/json", JSON.stringify(sim, null, 2));
    },
  };
}

/** The static public demo: the bundled sample tenant. The sample's ids are made up; there is no device behind any of them. */
// Marked pure so the server and live builds, which never reference it, drop it
// and the sample tenant with it.
export const demoApi = /* @__PURE__ */ createMemoryApi(demoTenantData, {
  deviceLookup: DEVICE_LOOKUP_DEMO,
  source: { mode: "demo", tenantId: DEMO_TENANT_ID },
});

/** Review mode: a tenant opened from a snapshot file. */
export function createSnapshotApi(tenant: TenantData, source: Omit<TenantSnapshotSource, "tenant">) {
  return createMemoryApi(() => tenant, { deviceLookup: DEVICE_LOOKUP_SNAPSHOT, source });
}
