import type {
  AssignmentFilter,
  AssignmentReport,
  DeviceMembershipResponse,
  DeviceSearchResponse,
  ProfileNameWarning,
  GroupSummary,
  GroupEndpointsResponse,
  PolicyReachResponse,
  LandingReport,
  IntunePolicy,
  Platform,
  SimulationResult,
  UnassignedPolicy,
} from "@intune-preflight/shared";
import { isWholeBaseline, type BaselineCriteria, type TenantData } from "@intune-preflight/engine";
import { demoApi } from "./demoApi.ts";
import { createLimiter } from "./limiter.ts";
import type { Download } from "./download.ts";
import { createLiveApi } from "./liveApi.ts";
import { ensureReady, ensureSignedIn, getToken, isConfigured, isSignedIn, signedInIdentity } from "./liveSession.ts";

/**
 * When true, the app is the self-contained public demo: it runs the pure engine
 * over bundled sample data entirely in the browser, with no backend. Set at
 * build/dev time via VITE_STATIC_DEMO=1. Statically false in the normal build,
 * so the demo implementation (and the engine it pulls in) is tree-shaken away.
 */
export const STATIC_DEMO = import.meta.env.VITE_STATIC_DEMO === "1";

/**
 * When true, the app is the live build: the admin signs in to their own tenant
 * with MSAL in the browser and `packages/graph` reads it straight from Graph,
 * still with no backend. Set at build/dev time via VITE_MODE=live.
 *
 * "Connected" means something different in each build, which is the whole point
 * of three flags rather than one: the server build connects through a backend
 * holding a client secret, and this one connects as the signed-in user with no
 * secret anywhere.
 */
export const LIVE_MODE = import.meta.env.VITE_MODE === "live";

/**
 * A browser opens at most six connections to one site over HTTP/1.1. During a
 * tenant load every view request waits on the server for the same read, and
 * together they took all six: health and load progress then queued behind the
 * very load they report on. So one connection is always left free, and the slow
 * reads that run behind the Manifest have two of their own: they can take a
 * while, and must not hold up a platform switch.
 */
const tenantReads = createLimiter(3);
const backgroundReads = createLimiter(2);

const getJson = <T>(path: string, signal?: AbortSignal): Promise<T> => tenantReads(() => fetchJson<T>(path, signal));

const getJsonInBackground = <T>(path: string): Promise<T> => backgroundReads(() => fetchJson<T>(path));

async function fetchJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`/api${path}`, { signal });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error ?? `Request failed: ${res.status}`);
  }
  return res.json();
}

/**
 * The formats the merged-baseline export is offered in, and the ones the
 * assignment manifest is. Named rather than written out at each call site
 * because all three API implementations have to declare the same parameter --
 * that structural match is what stops a build offering a format it cannot
 * produce (see the `typeof serverApi` annotation below).
 *
 * `xlsx` is here because Excel for iPadOS will not open a .csv at all; see
 * packages/engine/src/xlsx.ts. JSON has no xlsx counterpart -- it is the raw
 * simulation for scripting, not a table.
 */
export type BaselineExportFormat = "xlsx" | "csv" | "json";
/**
 * Everything `simulateExport` can produce. `apps-csv` is the endpoint's apps as
 * a table of their own -- not offered in the baseline's export menu, because it
 * is not the baseline; the Apps view has its own button for it.
 */
export type AppsExportFormat = "apps-xlsx" | "apps-csv";
export type SimulationExportFormat = BaselineExportFormat | AppsExportFormat;
export type ManifestExportFormat = "xlsx" | "csv";

export interface SimulationInputs {
  groupIds: string[];
  platform?: Platform;
  deviceFilterIds?: string[];
  unassignedPolicyIds?: string[];
}

function simulationQuery({ groupIds, platform, deviceFilterIds, unassignedPolicyIds }: SimulationInputs) {
  const params = new URLSearchParams();
  if (groupIds.length) params.set("groups", groupIds.join(","));
  if (platform) params.set("platform", platform);
  if (deviceFilterIds?.length) params.set("deviceFilterIds", deviceFilterIds.join(","));
  if (unassignedPolicyIds?.length) params.set("unassigned", unassignedPolicyIds.join(","));
  return params.toString();
}

/**
 * What the panel was showing, for the server to narrow by.
 *
 * Only the self-hosted build needs this on the wire: its export is a URL the
 * browser follows, so the server has to be told what "this view" meant. The
 * demo and live builds hold the simulation already and narrow it in the tab.
 * Omitted entirely when nothing is narrowed, so an unfiltered export produces
 * the identical URL it always did.
 */
function criteriaQuery(criteria: BaselineCriteria | undefined): string {
  if (!criteria || isWholeBaseline(criteria)) return "";
  const params = new URLSearchParams();
  if (criteria.scopeKind) params.set("scopeKind", criteria.scopeKind);
  if (criteria.scopePolicyId) params.set("scopePolicyId", criteria.scopePolicyId);
  if (criteria.view && criteria.view !== "all") params.set("view", criteria.view);
  if (criteria.query?.trim()) params.set("q", criteria.query.trim());
  const q = params.toString();
  return q ? `&${q}` : "";
}

export interface ServerStatus {
  status: string;
  demo: boolean;
  hasCredentials: boolean;
  /** Warnings from the last connected load; non-empty means the baseline was incomplete. */
  loadWarnings?: string[];
  /** When the connected tenant data was read (ISO 8601); absent in demo or before the first load. */
  loadedAt?: string;
}

/**
 * The loaded tenant as the engine reads it, for Snapshots: saved to a file, or
 * compared with one. `tenantId` is the tenant's GUID, which decides whether a
 * file is this tenant's (see snapshotTenantMatch); the demo has none.
 */
export interface TenantSnapshotSource {
  mode: "demo" | "connected";
  tenantId?: string;
  tenant: TenantData;
}

/** What a refresh reports back: the reload's warnings and when it finished. */
export interface RefreshResult {
  warnings: string[];
  loadedAt?: string;
}

const serverApi = {
  health: () => fetchJson<ServerStatus>("/health"),
  setMode: async (mode: "demo" | "connected"): Promise<Omit<ServerStatus, "status">> => {
    const res = await fetch("/api/mode", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.error ?? `Failed to switch mode: ${res.status}`);
    }
    return res.json();
  },
  groups: () => getJson<GroupSummary[]>("/groups"),
  filters: () => getJson<AssignmentFilter[]>("/filters"),
  /** Dynamic groups anywhere in the tenant naming an enrollment profile no profile has. */
  profileNameWarnings: () => getJson<ProfileNameWarning[]>("/profile-name-warnings"),
  /** "Load a real device": devices whose name starts with `query`. */
  searchDevices: (query: string, signal?: AbortSignal) =>
    getJson<DeviceSearchResponse>(`/devices?search=${encodeURIComponent(query)}`, signal),
  /** The groups a device is in, and its OS and Autopilot facts. */
  deviceMembership: (id: string) => getJson<DeviceMembershipResponse>(`/devices/${encodeURIComponent(id)}/membership`),
  unassignedPolicies: () => getJson<UnassignedPolicy[]>("/unassigned"),
  /** The Landing check: Intune's own status for its profiles and apps, ranked by share failing. */
  landing: () => getJsonInBackground<LandingReport>("/landing"),
  /** Managed endpoints per assigned group, counted on request. */
  groupEndpoints: () => getJsonInBackground<GroupEndpointsResponse>("/group-endpoints"),
  /** The Manifest's Policies view: each policy's reach in managed devices. */
  policyReach: (platform: Platform) => getJsonInBackground<PolicyReachResponse>(`/policy-reach?platform=${platform}`),
  /**
   * Every policy in the tenant, normalised. For the OIB comparison, which runs
   * in the tab because the OIB release it compares with is fetched there.
   */
  policies: () => getJson<IntunePolicy[]>("/policies"),
  assignmentReport: (platform?: Platform) =>
    getJson<AssignmentReport>(`/reports/assignments${platform ? `?platform=${platform}` : ""}`),
  // The backend answers these with a Content-Disposition, so the browser saves
  // the file itself and there is nothing for `saveDownload` to build.
  assignmentReportExport: (platform?: Platform, format: ManifestExportFormat = "csv"): Download => ({
    kind: "url",
    url: `/api/reports/assignments/export?format=${format}${platform ? `&platform=${platform}` : ""}`,
  }),
  refresh: async (): Promise<RefreshResult> => {
    const res = await fetch("/api/refresh", { method: "POST" });
    if (!res.ok) throw new Error(`Refresh failed: ${res.status}`);
    const body = await res.json().catch(() => ({}));
    return { warnings: body.warnings ?? [], loadedAt: body.loadedAt };
  },
  simulate: (inputs: SimulationInputs, signal?: AbortSignal) =>
    getJson<SimulationResult>(`/simulate?${simulationQuery(inputs)}`, signal),
  /** The server's cached tenant. Read-only, like every other route. */
  snapshotSource: () => getJson<TenantSnapshotSource>("/snapshot"),
  simulateExport: (
    inputs: SimulationInputs,
    format: SimulationExportFormat,
    criteria?: BaselineCriteria
  ): Download => ({
    kind: "url",
    url: `/api/simulate/export?${simulationQuery(inputs)}&format=${format}${criteriaQuery(criteria)}`,
  }),
};

export type Api = typeof serverApi;

/**
 * The home API: the live (delegated-auth) implementation, the static public
 * demo's in-browser one, or the server-backed one. Both flags fold to constants
 * at build time, so each build ships only the implementation it chose -- the
 * server build carries no MSAL and no engine-over-sample-data.
 *
 * All three are real TypeScript, so each alternative is structurally checked
 * against the server surface by this one annotation -- a drift between them is a
 * build error rather than a runtime surprise. That is what has kept `demoApi`
 * honest, and it is now what keeps `liveApi` honest too.
 *
 * "Home" because Snapshots' review mode can put a tenant from a file in front
 * of it for a while (see `api` below). Anything about the app's own data
 * source -- health, the mode switch, refresh, "my tenant" in a comparison --
 * uses this directly, so it is never answered by the file.
 */
export const homeApi: Api = LIVE_MODE
  ? createLiveApi({
      ensureReady,
      getToken,
      ensureSignedIn,
      isSignedIn,
      isConfigured,
      tenantId: () => signedInIdentity()?.tenantId,
    })
  : STATIC_DEMO
    ? demoApi
    : serverApi;

let reviewApi: Api | null = null;

/**
 * Puts a tenant opened from a snapshot file in front of the home API, or
 * takes it away again (`null`). The views read through `api`, so after the
 * caller remounts them they show the file's tenant -- in every build, since
 * the file is served by the in-browser engine and no request leaves the tab.
 */
export function setReviewApi(next: Api | null): void {
  reviewApi = next;
}

/**
 * The API the views read: the file's tenant while one is open for review,
 * otherwise the home API. A delegating object rather than a reassigned
 * binding, so every module's existing `import { api }` follows the switch.
 */
export const api: Api = Object.fromEntries(
  (Object.keys(homeApi) as (keyof Api)[]).map((key) => [
    key,
    (...args: unknown[]) => ((reviewApi ?? homeApi)[key] as (...a: unknown[]) => unknown)(...args),
  ])
) as Api;
