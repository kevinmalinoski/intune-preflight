import { ConfidentialClientApplication } from "@azure/msal-node";
import {
  createGraphClient,
  loadTenantData as loadFromGraph,
  readDeviceMembership,
  membershipCounts,
  readManagedMembership,
  type ManagedMembership,
  readLandingStatus,
  searchDevices,
  TtlCache,
} from "@intune-preflight/graph";
import type {
  DeviceLookupUnavailable,
  DeviceMembershipResponse,
  DeviceSearchResponse,
  GroupEndpointsResponse,
  LandingStatusData,
  Platform,
  PolicyReachResponse,
  ServerLoadStatus,
  TenantLoadProgress,
} from "@intune-preflight/shared";
import { assignedGroupIds, buildAssignmentReport, buildPolicyReach, type TenantData } from "@intune-preflight/engine";
import { config } from "./config.js";
import { getMode } from "./mode.js";

/**
 * Wires the portable Graph layer (`packages/graph`) to this server's
 * environment: an app-only MSAL token, the configured cache TTL, and the
 * runtime Demo/Connected mode.
 *
 * Everything server-specific about reading a tenant lives here, which is what
 * keeps the package itself free of `process.env`, MSAL-node and `./mode.js` --
 * the same fetching code can run in a browser against a delegated token. The
 * routes see the same three functions they always did.
 */

const SCOPE = "https://graph.microsoft.com/.default";

// Built lazily so the server can start (in demo mode) without credentials --
// constructing MSAL with empty clientId/authority would throw at import time.
let msalApp: ConfidentialClientApplication | null = null;
function getMsalApp(): ConfidentialClientApplication {
  if (!config.hasCredentials) {
    throw new Error(
      "No tenant configured. Set TENANT_ID / CLIENT_ID / CLIENT_SECRET in .env to connect to Intune, or use demo mode."
    );
  }
  if (!msalApp) {
    msalApp = new ConfidentialClientApplication({
      auth: {
        clientId: config.clientId,
        authority: `https://login.microsoftonline.com/${config.tenantId}`,
        clientSecret: config.clientSecret,
      },
    });
  }
  return msalApp;
}

let cachedToken: { token: string; expiresAt: number } | null = null;
// The tenant GUID the token was issued for. TENANT_ID may be a domain; this is
// what it resolved to, and what a snapshot's tenant fingerprint is built from.
let resolvedTenantId: string | undefined;

/**
 * The `tid` claim of a JWT access token: the GUID of the tenant it was issued
 * for. Only read, never trusted for anything but naming the tenant in a
 * snapshot -- the token came straight from Entra over TLS a moment ago.
 */
export function tenantIdFromAccessToken(token: string): string | undefined {
  const payload = token.split(".")[1];
  if (!payload) return undefined;
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { tid?: unknown };
    return typeof claims.tid === "string" ? claims.tid : undefined;
  } catch {
    return undefined;
  }
}

/** The connected tenant's GUID, once a token has been acquired. */
export function getResolvedTenantId(): string | undefined {
  return resolvedTenantId;
}

async function getAccessToken(): Promise<string> {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 30_000) {
    return cachedToken.token;
  }
  const result = await getMsalApp().acquireTokenByClientCredential({ scopes: [SCOPE] });
  if (!result?.accessToken) {
    throw new Error(
      "Failed to acquire Graph access token. Check TENANT_ID/CLIENT_ID/CLIENT_SECRET and app permissions."
    );
  }
  // Not `result.tenantId`: MSAL fills that from the ID token, and the
  // client-credentials flow has none, so it is empty here.
  resolvedTenantId = tenantIdFromAccessToken(result.accessToken) ?? resolvedTenantId;
  cachedToken = {
    token: result.accessToken,
    expiresAt: result.expiresOn ? result.expiresOn.getTime() : Date.now() + 3000 * 1000,
  };
  return cachedToken.token;
}

const client = createGraphClient({ getToken: getAccessToken });
const cache = new TtlCache(config.cacheTtlSeconds);

// Warnings from the most recent CONNECTED load. Kept here rather than in the
// package because it exists for the /api/health surface: a non-empty list means
// the last baseline was incomplete. Demo loads never touch it, so a glance at
// the demo tenant doesn't erase the record of a bad connected load.
let lastLoadWarnings: string[] = [];
// When the connected data being served was read. Read off the data itself on
// every load, so a cache hit leaves it alone and the TTL's silent re-read
// moves it forward -- it always describes what the API is answering from.
let lastLoadedAt: string | undefined;

let loadProgress: TenantLoadProgress | undefined;

/** Where the connected tenant's load is, for the web UI to poll. Never starts one. */
export function getLoadStatus(): ServerLoadStatus {
  if (getMode() !== "connected") return {};
  return {
    ...(loadProgress ? { progress: loadProgress } : {}),
    tenantId: getResolvedTenantId() ?? config.tenantId,
    ...(lastLoadedAt ? { loadedAt: lastLoadedAt } : {}),
  };
}

export async function loadTenantData(): Promise<TenantData> {
  const mode = getMode();
  // The cache shares one read between callers, and only the caller that starts
  // it is given progress. That call also outlives the read, so it clears it.
  let reading = false;
  const data = await loadFromGraph({
    client,
    mode,
    cache,
    onProgress: (p) => {
      reading = true;
      loadProgress = p;
    },
  }).finally(() => {
    if (reading) loadProgress = undefined;
  });
  if (mode === "connected") {
    lastLoadWarnings = data.warnings ?? [];
    lastLoadedAt = data.loadedAt;
  }
  return data;
}

/** Warnings from the most recent connected tenant load, for the /api/health surface. */
export function getLastLoadWarnings(): string[] {
  return lastLoadWarnings;
}

/** When the most recent connected tenant load finished, for the /api/health surface. */
export function getLastLoadedAt(): string | undefined {
  return lastLoadedAt;
}

/** "Load a real device": a live Graph read, never cached -- the point is the device as it is now. */
export function findDevices(query: string): Promise<DeviceSearchResponse> {
  return searchDevices(client, query);
}

export function deviceMembership(id: string): Promise<DeviceMembershipResponse> {
  return readDeviceMembership(client, id);
}

/**
 * The Landing check's status reads, connected mode only. Cached with the same
 * TTL as the tenant, and dropped by the same refresh: a report re-read on
 * every tab switch would be dozens of Graph calls each time.
 */
export function landingStatus(): Promise<LandingStatusData> {
  return cache.getOrFetch("landing-status", () => readLandingStatus(client));
}

/** Thrown inside a cache fetcher so an `unavailable` answer is returned but never cached. */
class Unavailable extends Error {
  constructor(readonly answer: { unavailable: unknown }) {
    super("unavailable");
  }
}

async function uncachedUnavailable<T extends object>(key: string, read: () => Promise<T>): Promise<T> {
  try {
    return await cache.getOrFetch(key, async () => {
      const r = await read();
      if ("unavailable" in r) throw new Unavailable(r as { unavailable: unknown });
      return r;
    });
  } catch (err) {
    if (err instanceof Unavailable) return err.answer as T;
    throw err;
  }
}

/**
 * Intune's managed devices and each assigned group's managed members, read in
 * the background once the Manifest opens and cached like the tenant (a refresh
 * drops it). Both Manifest views read from it. A refused permission is not
 * cached, so a retry after granting it works.
 */
function managedMembership(data: TenantData): Promise<ManagedMembership | { unavailable: DeviceLookupUnavailable }> {
  return uncachedUnavailable("managed-membership", () => readManagedMembership(client, assignedGroupIds(data)));
}

/** The Groups view: managed devices and users per assigned group. */
export async function groupEndpoints(data: TenantData): Promise<GroupEndpointsResponse> {
  const m = await managedMembership(data);
  return "unavailable" in m ? m : { counts: membershipCounts(m, assignedGroupIds(data)) };
}

/** The Policies view: every platform rolls up from the same membership read. */
export async function policyReach(data: TenantData, platform: Platform): Promise<PolicyReachResponse> {
  const m = await managedMembership(data);
  if ("unavailable" in m) return m;
  const counts = membershipCounts(m, assignedGroupIds(data));
  return { reach: buildPolicyReach(buildAssignmentReport(data, platform), counts, m) };
}

export function clearTenantDataCache() {
  cache.clear();
}
