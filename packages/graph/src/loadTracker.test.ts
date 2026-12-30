import { describe, expect, it } from "vitest";
import type { TenantLoadProgress } from "@intune-preflight/shared";
import { TtlCache } from "./cache.js";
import type { GraphClient } from "./graphClient.js";
import { loadTenantData } from "./intuneData.js";
import { LoadTracker } from "./loadTracker.js";

describe("LoadTracker", () => {
  it("never goes backwards, even when a late category adds many policies", () => {
    const seen: TenantLoadProgress[] = [];
    const t = new LoadTracker(
      2,
      () => 7,
      (p) => seen.push(p)
    );
    t.found(2);
    t.read();
    t.read();
    t.categoryDone();
    const early = seen.at(-1)!.percent;
    expect(early).toBe(40);
    t.found(100);
    expect(seen.at(-1)).toMatchObject({ percent: early, policiesFound: 102, policiesFinal: false, requests: 7 });
    for (let i = 0; i < 100; i++) t.read();
    t.categoryDone();
    expect(seen.at(-1)).toMatchObject({ percent: 80, policiesDone: 102, policiesFinal: true });
    t.groups(3);
    t.groupDone();
    expect(seen.at(-1)!.percent).toBe(85);
    t.finishing();
    expect(seen.at(-1)!.percent).toBe(95);
    const percents = seen.map((p) => p.percent);
    expect(percents).toEqual([...percents].sort((a, b) => a - b));
  });

  it("counts every category of a real load, including ones that fail", async () => {
    const seen: TenantLoadProgress[] = [];
    let calls = 0;
    const client = {
      concurrency: 4,
      graphGetCollection: async (path: string) => {
        calls++;
        if (path.startsWith("/deviceManagement/deviceCompliancePolicies")) {
          return [{ id: "p", displayName: "P", assignments: [{ target: { groupId: "g" } }] }];
        }
        if (path.startsWith("/deviceManagement/deviceConfigurations")) throw new Error("boom");
        return [];
      },
      graphGetObject: async () => ({}),
      resetGraphStats: () => (calls = 0),
      getGraphStats: () => ({ requests: calls, retries: 0, throttled: 0, serverErrors: 0, timeouts: 0 }),
    } as unknown as GraphClient;
    const cache = new TtlCache(60);
    const load = () => loadTenantData({ client, mode: "connected", cache, onProgress: (p) => seen.push(p) });
    await load();
    // If LOAD_CATEGORIES drifts from the real list, policiesFinal gives it away.
    expect(seen.filter((p) => p.stage === "policies" && p.policiesFinal)).toHaveLength(1);
    expect(seen.at(-1)).toMatchObject({ stage: "finishing", policiesDone: 1, policiesFound: 1, policiesFinal: true });
    const n = seen.length;
    await load();
    expect(seen).toHaveLength(n); // a cache hit reports nothing
  });
});
