import { describe, expect, it } from "vitest";
import {
  LANDING_SEVERITIES,
  landingSeverity,
  type LandingProfileStatus,
  type LandingStatusData,
} from "@intune-preflight/shared";
import { buildLandingReport, demoLandingStatus, demoTenantData } from "./index.js";
import type { TenantData } from "./tenantData.js";

describe("landingSeverity (Kevin's bands)", () => {
  it.each([
    [1, 100, "low"],
    [4, 100, "low"],
    [5, 100, "medium"],
    [29, 100, "medium"],
    [30, 100, "high"],
    [74, 100, "high"],
    [75, 100, "critical"],
    [99, 100, "critical"],
    [100, 100, "critical"],
  ] as const)("%i of %i failing is %s", (failing, targeted, expected) => {
    expect(landingSeverity(failing, targeted)).toBe(expected);
  });

  it("is undefined when nothing fails or nothing is targeted", () => {
    expect(landingSeverity(0, 10)).toBeUndefined();
    expect(landingSeverity(3, 0)).toBeUndefined();
  });

  it("calls more failing than targeted critical rather than past 100%", () => {
    expect(landingSeverity(12, 10)).toBe("critical");
  });
});

const profile = (over: Partial<LandingProfileStatus> = {}): LandingProfileStatus => ({
  id: "p1",
  name: "Profile one",
  typeLabel: "Settings Catalog",
  platformLabel: "Windows10",
  counts: { succeeded: 80, error: 10, conflict: 0, nonCompliant: 0, pending: 10, notApplicable: 50 },
  ...over,
});

describe("buildLandingReport", () => {
  it("lists each failing setting against the profile's targeted devices", () => {
    const report = buildLandingReport({
      profiles: [
        profile({
          settings: [
            { id: "s1", name: "Failing", succeeded: 90, error: 10, conflict: 0 },
            { id: "s2", name: "Fine", succeeded: 100, error: 0, conflict: 0 },
          ],
        }),
      ],
    });
    expect(report.findings).toHaveLength(1);
    const f = report.findings[0];
    expect(f).toMatchObject({ kind: "setting", name: "Failing", failing: 10, error: 10, conflict: 0 });
    // Targeted: succeeded 80 + error 10 + in progress 10. Not applicable (50) is out.
    expect(f.targeted).toBe(100);
    expect(f.share).toBeCloseTo(0.1);
    expect(f.severity).toBe("medium");
    expect(f.pending).toBe(10);
    expect(f.notApplicable).toBe(50);
  });

  it("never counts pending or not applicable as failing", () => {
    const report = buildLandingReport({
      profiles: [profile({ counts: { succeeded: 0, error: 1, conflict: 0, pending: 99, notApplicable: 500 } })],
    });
    expect(report.findings[0].failing).toBe(1);
    expect(report.findings[0].targeted).toBe(100);
    expect(report.findings[0].severity).toBe("low");
  });

  it("reports the whole profile when Intune gives no setting breakdown", () => {
    const report = buildLandingReport({ profiles: [profile({ settings: undefined })] });
    expect(report.findings[0]).toMatchObject({ kind: "profile", key: "profile:p1", name: "Profile one", failing: 10 });
  });

  it("caps a setting's failing count at the profile's targeted devices", () => {
    const report = buildLandingReport({
      profiles: [
        profile({
          counts: { succeeded: 0, error: 2, conflict: 0 },
          settings: [{ id: "s1", name: "Over", succeeded: 0, error: 3, conflict: 1 }],
        }),
      ],
    });
    const f = report.findings[0];
    expect(f.failing).toBe(2);
    expect(f.share).toBe(1);
    expect(f.severity).toBe("critical");
    // Intune's own counts are kept as it reported them.
    expect(f.error).toBe(3);
    expect(f.conflict).toBe(1);
  });

  it("leaves pending absent, not zero, when Intune's per-profile report was not read", () => {
    const report = buildLandingReport({
      profiles: [profile({ counts: { succeeded: 5, error: 5, conflict: 0 } })],
    });
    expect(report.findings[0].pending).toBeUndefined();
  });

  it("counts an app's failed installs against every device but not applicable", () => {
    const report = buildLandingReport({
      apps: [
        {
          id: "a1",
          name: "App",
          platformLabel: "Windows",
          counts: { installed: 60, failed: 20, pending: 10, notInstalled: 10, notApplicable: 100 },
          errors: [{ code: "0x87D1041C", text: "Not detected", devices: 20 }],
        },
        {
          id: "a2",
          name: "Healthy",
          counts: { installed: 10, failed: 0, pending: 0, notInstalled: 0, notApplicable: 0 },
        },
      ],
    });
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]).toMatchObject({ kind: "app", failing: 20, targeted: 100, severity: "medium" });
    expect(report.findings[0].errors).toEqual([{ code: "0x87D1041C", text: "Not detected", devices: 20 }]);
    expect(report.apps).toEqual({ reported: 2 });
  });

  it("takes the platform and Open in Intune link from the loaded tenant when it has the object", () => {
    const tenant: TenantData = {
      policies: [
        {
          id: "p1",
          kind: "settingsCatalog",
          displayName: "Profile one",
          platform: "macos",
          settings: [],
          assignedGroupIds: [],
          excludedGroupIds: [],
          assignmentFilters: [],
          portalUrl: "https://intune.microsoft.com/#view/x",
        },
      ],
      groups: [],
      autopilotProfiles: [],
      assignmentFilters: [],
    };
    const report = buildLandingReport({ profiles: [profile()] }, tenant);
    expect(report.findings[0].platform).toBe("macos");
    expect(report.findings[0].source.portalUrl).toBe("https://intune.microsoft.com/#view/x");
    // Not in the tenant: Intune's platform label, and no link.
    const bare = buildLandingReport({ profiles: [profile({ id: "p2" })] }, tenant);
    expect(bare.findings[0].platform).toBe("windows");
    expect(bare.findings[0].source.portalUrl).toBeUndefined();
  });

  it("ranks by severity, then share, then devices failing", () => {
    const report = buildLandingReport({
      profiles: [
        profile({ id: "low", name: "low", counts: { succeeded: 99, error: 1, conflict: 0 } }),
        profile({ id: "crit", name: "crit", counts: { succeeded: 0, error: 3, conflict: 0 } }),
        profile({ id: "high-a", name: "high-a", counts: { succeeded: 6, error: 4, conflict: 0 } }),
        profile({ id: "high-b", name: "high-b", counts: { succeeded: 60, error: 40, conflict: 0 } }),
      ],
    });
    expect(report.findings.map((f) => f.name)).toEqual(["crit", "high-b", "high-a", "low"]);
  });

  it("never counts non-compliant devices as failing a compliance policy", () => {
    const report = buildLandingReport({
      compliance: [
        profile({
          category: "compliance",
          counts: { succeeded: 50, error: 2, conflict: 0, nonCompliant: 48, notApplicable: 3 },
        }),
      ],
    });
    const f = report.findings[0];
    expect(f.category).toBe("compliance");
    expect(f.failing).toBe(2);
    // Targeted includes the non-compliant devices: the policy applied to them.
    expect(f.targeted).toBe(100);
    expect(f.nonCompliant).toBe(48);
    expect(f.severity).toBe("low");
    expect(report.compliance).toEqual({ reported: 1 });
  });

  it("does not report non-compliance on a configuration profile row", () => {
    const report = buildLandingReport({
      profiles: [profile({ counts: { succeeded: 5, error: 5, conflict: 0, nonCompliant: 2 } })],
    });
    expect(report.findings[0].category).toBe("configuration");
    expect(report.findings[0].nonCompliant).toBeUndefined();
  });

  it("ranks a script by its error devices out of every device it ran on", () => {
    const report = buildLandingReport({
      scripts: [
        { id: "s1", name: "Fails", platform: "macos", succeeded: 1, error: 3, errors: [{ code: "0x1", devices: 3 }] },
        { id: "s2", name: "Fine", platform: "windows", succeeded: 9, error: 0 },
      ],
    });
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]).toMatchObject({
      kind: "script",
      platform: "macos",
      failing: 3,
      targeted: 4,
      severity: "critical",
      source: { typeLabel: "macOS shell script" },
    });
    expect(report.findings[0].pending).toBeUndefined();
    expect(report.scripts).toEqual({ reported: 2 });
  });

  it("passes each half's unavailability through on its own", () => {
    const status: LandingStatusData = {
      readAt: "2026-12-01T10:00:00.000Z",
      profilesUnavailable: { reason: "permission", detail: "refused" },
      apps: [],
    };
    const report = buildLandingReport(status);
    expect(report.profiles).toEqual({ unavailable: { reason: "permission", detail: "refused" } });
    expect(report.apps).toEqual({ reported: 0 });
    expect(report.readAt).toBe("2026-12-01T10:00:00.000Z");
  });
});

describe("the sample tenant's Landing check", () => {
  const tenant = demoTenantData();
  const report = buildLandingReport(demoLandingStatus(), tenant);

  it("shows every severity band", () => {
    const severities = new Set(report.findings.map((f) => f.severity));
    for (const s of LANDING_SEVERITIES) expect(severities, s).toContain(s);
  });

  it("only names policies and apps the sample tenant has (scripts are landing-only sample rows)", () => {
    const ids = new Set([...tenant.policies.map((p) => p.id), ...(tenant.apps ?? []).map((a) => a.id)]);
    for (const f of report.findings) if (f.kind !== "script") expect(ids, f.source.id).toContain(f.source.id);
  });

  it("includes compliance policies and scripts", () => {
    expect(report.findings.some((f) => f.category === "compliance")).toBe(true);
    expect(report.findings.some((f) => f.kind === "script")).toBe(true);
    expect(report.compliance).toEqual({ reported: 2 });
    expect(report.scripts).toEqual({ reported: 2 });
  });

  it("covers settings, whole profiles, apps, scripts, and more than one platform", () => {
    const kinds = new Set(report.findings.map((f) => f.kind));
    expect([...kinds].sort()).toEqual(["app", "profile", "script", "setting"]);
    expect(new Set(report.findings.map((f) => f.platform)).size).toBeGreaterThan(2);
  });

  it("has no read time, because it was never read from Intune", () => {
    expect(report.readAt).toBeUndefined();
  });
});
