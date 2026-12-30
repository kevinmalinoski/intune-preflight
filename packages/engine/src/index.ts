/**
 * The Intune Preflight engine: the pure, I/O-free core that turns a whole
 * tenant's configuration (`TenantData`) into a simulated endpoint's baseline,
 * assignment report and exports.
 *
 * Nothing in this package touches the network, the filesystem, `process.env`,
 * or any Node built-in. That's not incidental -- it's what lets the SAME code
 * run behind the Fastify API (`apps/server`) and, for the public demo, entirely
 * in the browser over the bundled sample tenant (`apps/web`, VITE_STATIC_DEMO).
 * Keep it that way: a value import from a server-only module here would break
 * the demo build.
 */

export type { TenantData } from "./tenantData.js";

// Assignment resolution, merged baseline, conflict/overlap/cross-model
// detection, the assignment report, and the CSV and xlsx exports.
export {
  assignmentReportToCsv,
  assignmentReportToXlsx,
  assignedGroupIds,
  buildAssignmentReport,
  computeSimulation,
  listAssignmentFilters,
  listGroupSummaries,
  listProfileNameWarnings,
  listUnassignedPolicies,
  simulationAppsToCsv,
  simulationAppsToXlsx,
  simulationToCsv,
  simulationToXlsx,
} from "./baseline.js";

// The minimal .xlsx writer behind those two, and the media type its bytes are
// served and saved under -- one constant so the server's Content-Type and the
// browser builds' Blob cannot drift apart.
export { rowsToXlsx, sheetsToXlsx, XLSX_MIME } from "./xlsx.js";
export type { XlsxSheet } from "./xlsx.js";

// Graph -> CSP-setting normalizers, platform classification, assignment-target
// parsing, and the flat dynamic-membership-rule helpers.
export {
  cspAreaForDefinition,
  flattenIntentSettings,
  flattenScriptToCspSettings,
  flattenSettingsCatalogEntries,
  flattenToCspSettings,
  indexIntentSettingDefinitions,
  isLegacyTemplateType,
  isSecurityIntentTemplate,
  mapWellKnownGroupId,
  parseAssignmentTarget,
  platformFromAssignmentFilter,
  platformFromIntentTemplate,
  platformFromOdataType,
  platformFromSettingsCatalog,
  ruleImplies,
  VIRTUAL_GROUP_ALL_DEVICES,
  VIRTUAL_GROUP_ALL_USERS,
} from "./normalize.js";
export type { IntentSettingDef } from "./normalize.js";

// Apps: Graph app-type classification, assignment normalizing, and resolving
// which apps reach a simulated endpoint under which intent.
export {
  appFamilyFromOdataType,
  appPlatformFromOdataType,
  appPlatforms,
  appProductKey,
  appTypeLabel,
  isLobMsiType,
  normalizeAppAssignments,
  normalizeAppDetection,
  simulateApps,
} from "./apps.js";

// The canonical CSP crosswalk behind cross-model collision detection.
export { crosswalkTemplateSetting, normalizeCspNode } from "./crosswalk.js";

// The bundled synthetic sample tenant that backs Demo mode and the public demo.
export { demoTenantData } from "./demo/demoTenant.js";
export { isWholeBaseline, narrowSimulation } from "./narrow.js";
export type { BaselineCriteria, BaselineView } from "./narrow.js";

// Setting-level coverage: does a target policy set configure every setting a
// reference does, wherever it is configured? Shared by Snapshots' cross-tenant
// compare and the Open Intune Baseline comparison.
export {
  compareSettingCoverage,
  compareValues,
  coverageInputsFromPolicies,
  coverageStatusLabel,
  normalizeCoverageValue,
  settingCoverageToCsv,
  settingCoverageToXlsx,
  settingIdentity,
} from "./settingCoverage.js";
export type {
  CoverageRow,
  CoverageSetting,
  CoverageSource,
  CoverageStatus,
  CoverageSummary,
  CoverageTargetEntry,
  NotComparedRow,
  SettingCoverageReport,
  SettingIdentity,
  SettingModel,
} from "./settingCoverage.js";

// Snapshots: the tenant saved to a local file, and comparing one endpoint
// between two tenants' states.
export {
  createSnapshot,
  DEMO_TENANT_ID,
  diffSimulations,
  fingerprint,
  maskSimulation,
  maskTenantData,
  withTenantPortalLinks,
  parseSnapshot,
  redactScriptContent,
  restoreEndpoint,
  simulationOptionsFor,
  snapshotFileName,
  snapshotTenantMatch,
  normalizeTenantId,
  snapshotToJson,
  SNAPSHOT_EXTENSION,
  SNAPSHOT_FORMAT,
  SNAPSHOT_FORMAT_VERSION,
  SNAPSHOT_MASKED_ITEMS,
} from "./snapshot.js";
export type {
  AppChange,
  ConflictChange,
  CreateSnapshotOptions,
  DiffSettingValue,
  ParseSnapshotResult,
  PolicyChange,
  RestoredEndpoint,
  SettingChange,
  SimulationDiff,
  Snapshot,
  SnapshotEndpoint,
  SnapshotSource,
} from "./snapshot.js";

// The same-tenant compare as an executive Excel workbook: Summary first.
export { compareReportFileName, compareReportToXlsx, reportTime } from "./compareReport.js";
export type { CompareReportContext } from "./compareReport.js";
// The Landing check: Intune's own status counts, ranked by share failing.
export { appTargeted, buildLandingReport, compareFindings, profileTargeted } from "./landing.js";
export { demoGroupEndpoints, demoPolicyReach } from "./demo/demoEndpoints.js";
export { demoLandingStatus } from "./demo/demoLanding.js";
export { buildPolicyReach, type ReachDevices, type ReachDeviceSets } from "./policyReach.js";
// The Open Intune Baseline comparison: parse a release fetched by the browser,
// compare production with it at setting level, and export either mode.
export { parseOibPolicy, parseOibRelease, oibFamilyOf } from "./oib/parse.js";
export type { OibPolicy, OibPolicyType, OibRelease, OibReleaseInfo, OibSourceFile } from "./oib/parse.js";
export { latestOibRelease, OIB_PLATFORMS, oibPolicyPaths, oibReleaseChoices } from "./oib/source.js";
export type { OibReleaseChoice } from "./oib/source.js";
export { compareWithOib, isOibImport } from "./oib/compare.js";
export type {
  OibComparison,
  OibComparisonOptions,
  OibCounts,
  OibPolicyResult,
  OibSettingMatch,
  OibSettingResult,
  OibTenantPolicy,
  OibUncoveredSetting,
} from "./oib/compare.js";
export {
  OIB_CREDIT,
  OIB_REPO_URL,
  OIB_STATUS_LABEL,
  OIB_STATUS_ORDER,
  oibAuditSheets,
  oibAuditToXlsx,
  oibMigrationSheets,
  oibMigrationToXlsx,
  oibPolicyAdvice,
} from "./oib/export.js";
// The snapshot compare screen's lists, grouped by policy like the OIB comparison.
export {
  CHANGE_STATUS_LABEL,
  CHANGE_STATUS_ORDER,
  coverageByPolicy,
  snapshotChanges,
  tenantChanges,
} from "./snapshotCompare.js";
// The two scopes every compare offers: the cockpit's policy set, or the whole tenant.
export { APPLIED_IN_SIMULATION, COMPARE_SCOPE_LABEL, policiesInScope } from "./compareScope.js";
export type { CompareScope } from "./compareScope.js";
export type {
  ChangeCounts,
  ChangedSetting,
  ChangeStatus,
  CoverageCounts,
  CoveragePolicyGroup,
  PolicyChanges,
  SnapshotChanges,
} from "./snapshotCompare.js";
// The snapshot health check: a reference snapshot inspected against a tenant, scored per platform.
export {
  healthScore,
  INSPECTION_LABEL,
  INSPECTION_ORDER,
  inspectionSheets,
  inspectionToXlsx,
  PLATFORM_NAME,
} from "./inspection.js";
export type { PlatformInspection } from "./inspection.js";
