import { describe, expect, it } from "vitest";
import { demoTenantData } from "./demo/demoTenant.js";
import { inspectionSheets, healthScore } from "./inspection.js";
import { compareSettingCoverage, coverageInputsFromPolicies } from "./settingCoverage.js";

const EDGE = "device_vendor_msft_policy_config_microsoft_edge~policy~microsoft_edge_importsavedpasswords";

describe("inspection", () => {
  const reference = demoTenantData();
  // The customer: one recommended policy missing, one setting at another value.
  const customer = {
    ...reference,
    policies: reference.policies
      .filter((p) => p.id !== "pol-corp-chrome-update")
      .map((p) =>
        p.id === "pol-oib-edge-security"
          ? {
              ...p,
              settings: p.settings.map((s) =>
                s.settingId === EDGE ? { ...s, value: "Enabled", rawValue: `${EDGE}_1` } : s
              ),
            }
          : p
      ),
  };
  const report = compareSettingCoverage(
    coverageInputsFromPolicies(reference.policies, { platform: "windows" }).filter((i) => i.source.assigned),
    coverageInputsFromPolicies(customer.policies, { platform: "windows" })
  );
  const sheets = inspectionSheets([{ platform: "windows", report }], [["Intune Preflight", "Health check"]]);

  it("scores the share of recommended settings at the recommended value", () => {
    expect(healthScore(report)).toBe(report.summary.matchPercent);
    expect(healthScore(report)).toBeLessThan(100);
  });

  it("puts the score per platform first, then the findings worst first", () => {
    expect(sheets.map((s) => s.name)).toEqual(["Inspection", "Findings"]);
    expect(sheets[0].rows).toContainEqual(expect.arrayContaining(["Windows", `${healthScore(report)}%`]));
    const results = sheets[1].rows.slice(1).map((r) => r[1]);
    expect(results[0]).toBe("Missing");
    expect(results.at(-1)).toBe("Pass");
    expect(sheets[1].rows.find((r) => r[3] === "Allow importing of saved passwords")?.[1]).toBe("Differs");
  });
});
