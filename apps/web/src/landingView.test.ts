import { describe, expect, it } from "vitest";
import type { LandingFinding } from "@intune-preflight/shared";
import {
  filterFindings,
  formatShare,
  landingByGroup,
  landingByPolicy,
  NO_LANDING_FILTER,
  platformsIn,
  severityCounts,
  stateParts,
} from "./landingView.ts";

const finding = (over: Partial<LandingFinding>): LandingFinding => ({
  key: over.key ?? "k",
  kind: "setting",
  name: "n",
  source: { kind: "profile", id: "p", name: "P" },
  platform: "windows",
  failing: 1,
  targeted: 10,
  share: 0.1,
  severity: "medium",
  ...over,
});

const ALL = [
  finding({ key: "a", severity: "critical", platform: "windows", kind: "app" }),
  finding({ key: "b", severity: "high", platform: "macos" }),
  finding({ key: "c", severity: "low", platform: "windows", kind: "profile" }),
];

describe("filterFindings", () => {
  it("keeps everything with no filter", () => {
    expect(filterFindings(ALL, NO_LANDING_FILTER)).toHaveLength(3);
  });

  it("filters by platform, severity and kind together", () => {
    expect(filterFindings(ALL, { ...NO_LANDING_FILTER, platform: "windows" }).map((f) => f.key)).toEqual(["a", "c"]);
    expect(filterFindings(ALL, { ...NO_LANDING_FILTER, severities: ["high", "low"] }).map((f) => f.key)).toEqual([
      "b",
      "c",
    ]);
    expect(filterFindings(ALL, { ...NO_LANDING_FILTER, kind: "apps" }).map((f) => f.key)).toEqual(["a"]);
    // A whole-profile row is a setting-side row, not an app.
    expect(filterFindings(ALL, { ...NO_LANDING_FILTER, kind: "policies" }).map((f) => f.key)).toEqual(["b", "c"]);
    expect(
      filterFindings([...ALL, finding({ key: "d", kind: "script" })], { ...NO_LANDING_FILTER, kind: "scripts" }).map(
        (f) => f.key
      )
    ).toEqual(["d"]);
  });
});

describe("severityCounts / platformsIn", () => {
  it("counts each severity and lists platforms in a fixed order", () => {
    expect(severityCounts(ALL)).toEqual({ critical: 1, high: 1, medium: 0, low: 1 });
    expect(platformsIn(ALL)).toEqual(["windows", "macos"]);
  });
});

describe("formatShare", () => {
  it("never rounds a partial failure up to 100% or down to 0%", () => {
    expect(formatShare(0.004)).toBe("<1%");
    expect(formatShare(0.996)).toBe("99%");
    expect(formatShare(1)).toBe("100%");
    expect(formatShare(0.125)).toBe("13%");
    expect(formatShare(0)).toBe("0%");
  });
});

describe("stateParts", () => {
  it("keeps pending and not applicable apart from the failing states", () => {
    const parts = stateParts(finding({ error: 3, conflict: 0, pending: 2, notApplicable: 5 }));
    expect(parts).toEqual([
      { label: "Error", value: 3, tone: "bad" },
      { label: "In progress", value: 2, tone: "neutral" },
      { label: "Not applicable", value: 5, tone: "neutral" },
    ]);
  });

  it("shows non-compliance as its own neutral count, never as a failure", () => {
    const parts = stateParts(finding({ category: "compliance", error: 2, nonCompliant: 40 }));
    expect(parts).toContainEqual({ label: "Not compliant", value: 40, tone: "neutral" });
    expect(parts.filter((p) => p.tone === "bad").map((p) => p.label)).toEqual(["Error"]);
  });

  it("leaves out a count Intune did not report", () => {
    expect(stateParts(finding({ error: 1 })).map((p) => p.label)).toEqual(["Error"]);
  });
});

describe("landingByPolicy / landingByGroup", () => {
  const findings = [
    finding({
      key: "1",
      source: { kind: "profile", id: "p1", name: "P1" },
      severity: "medium",
      failing: 2,
      targeted: 20,
      share: 0.1,
    }),
    finding({
      key: "2",
      source: { kind: "profile", id: "p1", name: "P1" },
      severity: "high",
      failing: 9,
      targeted: 20,
      share: 0.45,
    }),
    finding({
      key: "3",
      source: { kind: "profile", id: "p2", name: "P2" },
      severity: "low",
      failing: 1,
      targeted: 50,
      share: 0.02,
    }),
    finding({ key: "4", kind: "app", source: { kind: "app", id: "a1", name: "A" }, severity: "critical" }),
  ];
  const byPolicy = landingByPolicy(findings);

  it("keeps each policy's worst finding and counts its findings; apps are left out", () => {
    expect(byPolicy.get("p1")).toEqual({ severity: "high", failing: 9, targeted: 20, findings: 2 });
    expect(byPolicy.get("p2")).toEqual({ severity: "low", failing: 1, targeted: 50, findings: 1 });
    expect(byPolicy.has("a1")).toBe(false);
  });

  it("summarises each group's directly assigned include policies, worst first, each policy once", () => {
    const groups = landingByGroup(
      [
        { groupId: "g1", policyId: "p1", assignment: "Include" },
        { groupId: "g1", policyId: "p1", assignment: "Include" },
        { groupId: "g1", policyId: "p2", assignment: "Include" },
        { groupId: "g2", policyId: "p2", assignment: "Exclude" },
        { groupId: "g3", policyId: "nothing-wrong", assignment: "Include" },
      ],
      byPolicy
    );
    expect(groups.get("g1")).toEqual({ severity: "high", policies: 2 });
    expect(groups.has("g2")).toBe(false);
    expect(groups.has("g3")).toBe(false);
  });
});
