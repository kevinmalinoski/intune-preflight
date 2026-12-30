import Fastify from "fastify";
import cors from "@fastify/cors";
import { DEVICE_LOOKUP_DEMO, type Platform } from "@intune-preflight/shared";
import {
  buildLandingReport,
  DEMO_TENANT_ID,
  demoLandingStatus,
  listProfileNameWarnings,
} from "@intune-preflight/engine";
import { config } from "./config.js";
import { getMode, setMode, type TenantMode } from "./mode.js";
import {
  loadTenantData,
  clearTenantDataCache,
  deviceMembership,
  findDevices,
  getLastLoadWarnings,
  getLastLoadedAt,
  getResolvedTenantId,
  groupEndpoints,
  policyReach,
  landingStatus,
  getLoadStatus,
} from "./tenantData.js";
import {
  assignmentReportToCsv,
  assignmentReportToXlsx,
  buildAssignmentReport,
  computeSimulation,
  demoGroupEndpoints,
  demoPolicyReach,
  listAssignmentFilters,
  listGroupSummaries,
  listUnassignedPolicies,
  simulationAppsToCsv,
  simulationAppsToXlsx,
  simulationToCsv,
  narrowSimulation,
  simulationToXlsx,
  XLSX_MIME,
  type BaselineCriteria,
} from "@intune-preflight/engine";

/**
 * Builds the API with every route registered, but WITHOUT listening.
 *
 * Split out from the entry point so the routes can be exercised with Fastify's
 * `app.inject()` -- no socket, no port, no network -- which is what
 * `routes.test.ts` does. Before this split the whole documented API surface had
 * no test at all, and the only way to reach a route was to start a real server.
 */
export async function buildServer({ logger = true }: { logger?: boolean } = {}) {
  // `maxHeaderSize` is raised from Node's 16KB default because the simulation
  // endpoints take the selected group ids in the QUERY STRING, and a group id is
  // a 36-character GUID. Around 430 selected groups the request line alone passes
  // 16KB and Node rejects it with a bare 431 before Fastify ever sees it -- which
  // a large tenant can genuinely hit by sending a big Manifest selection to the
  // simulator. 64KB lifts the ceiling past 1,500 groups. (The real fix is a POST
  // body, but that is an API change; this is the honest limit made large enough
  // not to matter.)
  const app = Fastify({ logger, http: { maxHeaderSize: 64 * 1024 } });
  await app.register(cors, { origin: config.corsOrigins });

  const VALID_PLATFORMS: Platform[] = ["windows", "macos", "ios", "android", "other"];

  app.get("/api/health", async () => ({
    status: "ok",
    demo: getMode() === "demo",
    hasCredentials: config.hasCredentials,
    // Warnings from the last connected load -- non-empty means the baseline was
    // incomplete (a category or policy failed to load even after retries).
    loadWarnings: getLastLoadWarnings(),
    // When the connected data was read. Absent in demo mode and before the
    // first connected load has finished.
    loadedAt: getMode() === "connected" ? getLastLoadedAt() : undefined,
  }));

  // Polled by the web UI twice a second during a load, so its requests are not
  // logged. Reads a variable: no Graph call, and it never starts a load.
  app.get("/api/load-progress", { logLevel: "warn" }, async () => getLoadStatus());

  // Flip the active data source between the bundled demo tenant and the real
  // connected tenant. Connected is rejected when no credentials are configured.
  app.post<{ Body: { mode?: string } }>("/api/mode", async (req, reply) => {
    const mode = req.body?.mode;
    if (mode !== "demo" && mode !== "connected") {
      return reply.status(400).send({ error: "mode must be 'demo' or 'connected'" });
    }
    try {
      setMode(mode as TenantMode);
    } catch (err) {
      return reply.status(400).send({ error: (err as Error).message });
    }
    return { demo: getMode() === "demo", hasCredentials: config.hasCredentials };
  });

  app.get("/api/groups", async (_req, reply) => {
    try {
      const data = await loadTenantData();
      return listGroupSummaries(data);
    } catch (err) {
      app.log.error(err);
      return reply.status(502).send({ error: (err as Error).message });
    }
  });

  app.get("/api/profile-name-warnings", async (_req, reply) => {
    try {
      return listProfileNameWarnings(await loadTenantData());
    } catch (err) {
      app.log.error(err);
      return reply.status(502).send({ error: (err as Error).message });
    }
  });

  // "Load a real device". Read live from Graph on each call; the sample tenant
  // has no devices, so demo mode answers `unavailable` rather than an error.
  app.get<{ Querystring: { search?: string } }>("/api/devices", async (req) => {
    if (getMode() === "demo") return { unavailable: DEVICE_LOOKUP_DEMO };
    return findDevices(String(req.query.search ?? "").slice(0, 100));
  });

  app.get<{ Params: { id: string } }>("/api/devices/:id/membership", async (req) => {
    if (getMode() === "demo") return { unavailable: DEVICE_LOOKUP_DEMO };
    return deviceMembership(req.params.id);
  });

  // The Landing check: Intune's own status counts, ranked. Demo mode answers
  // with the sample tenant's made-up counts. Each half reports its own
  // `unavailable` (a refused permission is not an error), so this only fails
  // when the tenant itself cannot load.
  app.get("/api/landing", async (_req, reply) => {
    try {
      const data = await loadTenantData();
      if (getMode() === "demo") return { ...buildLandingReport(demoLandingStatus(), data), sample: true };
      return buildLandingReport(await landingStatus(), data);
    } catch (err) {
      app.log.error(err);
      return reply.status(502).send({ error: (err as Error).message });
    }
  });

  // Managed endpoints per assigned group, counted on request. The sample
  // tenant has no devices, so demo mode answers `unavailable`.
  app.get("/api/group-endpoints", async (_req, reply) => {
    if (getMode() === "demo") return demoGroupEndpoints();
    try {
      return await groupEndpoints(await loadTenantData());
    } catch (err) {
      app.log.error(err);
      return reply.status(502).send({ error: (err as Error).message });
    }
  });

  // The Policies view: each policy's reach in managed devices, per platform.
  app.get<{ Querystring: { platform?: string } }>("/api/policy-reach", async (req, reply) => {
    const platform = (req.query.platform ?? "windows") as Platform;
    if (getMode() === "demo") return demoPolicyReach(platform);
    try {
      return await policyReach(await loadTenantData(), platform);
    } catch (err) {
      app.log.error(err);
      return reply.status(502).send({ error: (err as Error).message });
    }
  });

  app.get("/api/filters", async (_req, reply) => {
    try {
      const data = await loadTenantData();
      return listAssignmentFilters(data);
    } catch (err) {
      app.log.error(err);
      return reply.status(502).send({ error: (err as Error).message });
    }
  });

  app.get<{ Querystring: { platform?: string } }>("/api/unassigned", async (req, reply) => {
    try {
      const data = await loadTenantData();
      const platform = VALID_PLATFORMS.includes(req.query.platform as Platform)
        ? (req.query.platform as Platform)
        : undefined;
      return listUnassignedPolicies(data, platform);
    } catch (err) {
      app.log.error(err);
      return reply.status(502).send({ error: (err as Error).message });
    }
  });

  // Every policy, normalised, for the OIB comparison: the browser fetches the
  // OIB release from GitHub and compares in the tab, so it needs the tenant's
  // policies there. Read-only, like everything else here.
  app.get("/api/policies", async (_req, reply) => {
    try {
      return (await loadTenantData()).policies;
    } catch (err) {
      app.log.error(err);
      return reply.status(502).send({ error: (err as Error).message });
    }
  });

  const parsePlatform = (raw?: string) => (VALID_PLATFORMS.includes(raw as Platform) ? (raw as Platform) : undefined);

  app.get<{ Querystring: { platform?: string } }>("/api/reports/assignments", async (req, reply) => {
    try {
      const data = await loadTenantData();
      return buildAssignmentReport(data, parsePlatform(req.query.platform));
    } catch (err) {
      app.log.error(err);
      return reply.status(502).send({ error: (err as Error).message });
    }
  });

  app.get<{ Querystring: { format?: string; platform?: string } }>(
    "/api/reports/assignments/export",
    async (req, reply) => {
      try {
        const data = await loadTenantData();
        const report = buildAssignmentReport(data, parsePlatform(req.query.platform));
        if (req.query.format === "xlsx") {
          reply.header("Content-Type", XLSX_MIME);
          reply.header("Content-Disposition", `attachment; filename="policy-group-assignments.xlsx"`);
          // A Buffer, so Fastify sends the bytes as they are rather than
          // serialising them -- a Uint8Array would go out as a JSON object of
          // numbered keys, which is a corrupt download and not an error.
          return Buffer.from(assignmentReportToXlsx(report));
        }
        if (req.query.format === "csv") {
          reply.header("Content-Type", "text/csv; charset=utf-8");
          reply.header("Content-Disposition", `attachment; filename="policy-group-assignments.csv"`);
          return assignmentReportToCsv(report);
        }
        reply.header("Content-Type", "application/json");
        reply.header("Content-Disposition", `attachment; filename="policy-group-assignments.json"`);
        return report;
      } catch (err) {
        app.log.error(err);
        return reply.status(502).send({ error: (err as Error).message });
      }
    }
  );

  const csvList = (raw?: string) =>
    (raw ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

  function parseSimulationQuery(query: {
    groups?: string;
    platform?: string;
    deviceFilterIds?: string;
    unassigned?: string;
  }) {
    const platform = VALID_PLATFORMS.includes(query.platform as Platform) ? (query.platform as Platform) : undefined;
    return {
      selectedGroupIds: csvList(query.groups),
      platform,
      deviceFilterIds: csvList(query.deviceFilterIds),
      unassignedPolicyIds: csvList(query.unassigned),
    };
  }

  app.get<{ Querystring: { groups?: string; platform?: string; deviceFilterIds?: string; unassigned?: string } }>(
    "/api/simulate",
    async (req, reply) => {
      try {
        const data = await loadTenantData();
        return computeSimulation(data, parseSimulationQuery(req.query));
      } catch (err) {
        app.log.error(err);
        return reply.status(502).send({ error: (err as Error).message });
      }
    }
  );

  app.get<{
    Querystring: {
      groups?: string;
      platform?: string;
      deviceFilterIds?: string;
      unassigned?: string;
      format?: string;
      // What the panel was showing. Absent on a full export, and absent on
      // every request this route saw before filtered exports existed, so an
      // old client still gets the whole baseline.
      scopeKind?: string;
      scopePolicyId?: string;
      view?: string;
      q?: string;
    };
  }>("/api/simulate/export", async (req, reply) => {
    try {
      const data = await loadTenantData();
      // Narrowed with the same function the panel narrows the screen with. The
      // browser-only builds hold the simulation and call it directly; this
      // build has to be told what "this view" meant, which is what these four
      // parameters are.
      const simulation = narrowSimulation(computeSimulation(data, parseSimulationQuery(req.query)), {
        scopeKind: req.query.scopeKind as BaselineCriteria["scopeKind"],
        scopePolicyId: req.query.scopePolicyId,
        view: req.query.view as BaselineCriteria["view"],
        query: req.query.q,
      });

      if (req.query.format === "xlsx") {
        reply.header("Content-Type", XLSX_MIME);
        reply.header("Content-Disposition", `attachment; filename="endpoint-baseline.xlsx"`);
        return Buffer.from(simulationToXlsx(simulation));
      }

      if (req.query.format === "csv") {
        reply.header("Content-Type", "text/csv; charset=utf-8");
        reply.header("Content-Disposition", `attachment; filename="endpoint-baseline.csv"`);
        return simulationToCsv(simulation);
      }

      // The endpoint's apps as their own CSV: a CSV is one table, and apps
      // don't share the baseline's columns. (The .xlsx carries them as a sheet.)
      if (req.query.format === "apps-xlsx") {
        const workbook = simulationAppsToXlsx(simulation);
        if (workbook === null) return reply.status(404).send({ error: "No app data is available to export." });
        reply.header("Content-Type", XLSX_MIME);
        reply.header("Content-Disposition", `attachment; filename="endpoint-apps.xlsx"`);
        return Buffer.from(workbook);
      }
      if (req.query.format === "apps-csv") {
        const csv = simulationAppsToCsv(simulation);
        if (csv === null) return reply.status(404).send({ error: "No app data is available to export." });
        reply.header("Content-Type", "text/csv; charset=utf-8");
        reply.header("Content-Disposition", `attachment; filename="endpoint-apps.csv"`);
        return csv;
      }

      reply.header("Content-Type", "application/json");
      reply.header("Content-Disposition", `attachment; filename="endpoint-baseline.json"`);
      return simulation;
    } catch (err) {
      app.log.error(err);
      return reply.status(502).send({ error: (err as Error).message });
    }
  });

  // The loaded tenant as the engine reads it, for Snapshots. The browser builds
  // the .preflight.json file from this and compares against it locally; this
  // route only reads the same cache /api/simulate does. No Graph call, no write.
  app.get("/api/snapshot", async (_req, reply) => {
    try {
      const tenant = await loadTenantData();
      const demo = getMode() === "demo";
      // The GUID the token was issued for, not TENANT_ID, which may be a domain.
      const tenantId = demo ? DEMO_TENANT_ID : getResolvedTenantId();
      return { mode: demo ? "demo" : "connected", ...(tenantId ? { tenantId } : {}), tenant };
    } catch (err) {
      app.log.error(err);
      return reply.status(502).send({ error: (err as Error).message });
    }
  });

  app.post("/api/refresh", async (_req, reply) => {
    clearTenantDataCache();
    // Warm the cache here so the reload (and its retries) happen synchronously
    // within the refresh, and return whether it came back complete -- the client
    // shows a banner when the load dropped anything.
    try {
      const data = await loadTenantData();
      return { status: "reloaded", warnings: data.warnings ?? [], loadedAt: data.loadedAt };
    } catch (err) {
      app.log.error(err);
      return reply.status(502).send({ error: (err as Error).message });
    }
  });

  return app;
}
