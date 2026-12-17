import type { IntunePolicy } from "@intune-preflight/shared";
import { describe, expect, it } from "vitest";
import { computeSimulation } from "./baseline.js";
import { compareReportFileName, compareReportToXlsx, type CompareReportContext } from "./compareReport.js";
import { demoTenantData } from "./demo/demoTenant.js";
import { createSnapshot, diffSimulations, restoreEndpoint, simulationOptionsFor } from "./snapshot.js";
import type { TenantData } from "./tenantData.js";

// The workbook is a STORE (uncompressed) ZIP, so its XML parts can be read
// straight out of the bytes.
const text = (bytes: Uint8Array) => new TextDecoder("latin1").decode(bytes);

function compare(then: TenantData, now: TenantData) {
  const snapshot = createSnapshot({
    tenant: then,
    endpoint: {
      platform: "windows",
      groupIds: ["grp-corp-win"],
      deviceFilterIds: [],
      unassignedPolicyIds: [],
      isAutopilotDevice: false,
      groupTag: "",
    },
    source: { mode: "connected", tenantId: "72f988bf-86f1-41af-91ab-2d7cd011db47" },
    appVersion: "4.0.0",
    createdAt: "2026-11-01T09:00:00.000Z",
  });
  const restored = restoreEndpoint(snapshot, now);
  const diff = diffSimulations(
    computeSimulation(snapshot.tenant, simulationOptionsFor(snapshot.endpoint)),
    computeSimulation(now, simulationOptionsFor(restored.endpoint))
  );
  const ctx: CompareReportContext = { snapshot, restored, comparedAt: "2026-12-02T10:00:00.000Z" };
  return { diff, ctx, bytes: compareReportToXlsx(diff, ctx) };
}

describe("compareReportToXlsx", () => {
  it("puts the Summary sheet first, then one sheet per area", () => {
    const { bytes } = compare(demoTenantData(), demoTenantData());
    const workbook = text(bytes);
    const order = ["Summary", "Policies", "Settings", "Conflicts", "Apps"].map((name) =>
      workbook.indexOf(`name="${name}"`)
    );
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("says plainly when nothing changed", () => {
    const { bytes, diff } = compare(demoTenantData(), demoTenantData());
    expect(diff.identical).toBe(true);
    expect(text(bytes)).toContain("No changes: this endpoint gets the same settings");
  });

  it("counts and lists each change", () => {
    const now = demoTenantData();
    const edge = now.policies.find((p) => p.id === "pol-oib-edge-security")!;
    const then: TenantData = {
      ...now,
      policies: now.policies
        .filter((p) => p.id !== "pol-corp-chrome-update")
        .map((p): IntunePolicy =>
          p.id === edge.id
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
        ),
    };
    const { bytes, diff } = compare(then, now);
    expect(diff.policies.added.map((p) => p.id)).toEqual(["pol-corp-chrome-update"]);
    const xml = text(bytes);
    expect(xml).toContain("Changed since the snapshot");
    expect(xml).toContain("Now applies");
    expect(xml).toContain("Win - CORP - Browser - Chrome - Update Policy");
    expect(xml).toContain("Allow importing of saved passwords");
    expect(xml).toContain("Windows - Corporate Devices");
  });

  it("writes times as UTC a reader can scan", () => {
    const xml = text(compare(demoTenantData(), demoTenantData()).bytes);
    expect(xml).toContain("2026-11-01 09:00 UTC");
    expect(xml).toContain("2026-12-02 10:00 UTC");
  });

  it("states a whole-tenant scope and leaves the endpoint out", () => {
    const { diff, ctx } = compare(demoTenantData(), demoTenantData());
    const xml = text(
      compareReportToXlsx(diff, {
        ...ctx,
        scope: { kind: "tenant", description: "every windows policy, matched by id", platform: "windows" },
      })
    );
    expect(xml).toContain("Whole tenant: every windows policy, matched by id");
    expect(xml).not.toContain("Device filters matched");
    expect(xml).toContain("every policy for this platform is as it was");
  });

  it("states the loaded scope", () => {
    const { diff, ctx } = compare(demoTenantData(), demoTenantData());
    const xml = text(
      compareReportToXlsx(diff, {
        ...ctx,
        scope: { kind: "loaded", description: "the cockpit's endpoint", platform: "windows" },
      })
    );
    expect(xml).toContain("Loaded in the cockpit: the cockpit&apos;s endpoint");
    expect(xml).toContain("Groups in the snapshot");
  });

  it("names the file after the two days", () => {
    expect(compareReportFileName(compare(demoTenantData(), demoTenantData()).ctx)).toBe(
      "snapshot-compare-2026-11-01-to-2026-12-02.xlsx"
    );
  });
});
