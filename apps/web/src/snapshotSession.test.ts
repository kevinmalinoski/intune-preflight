import { describe, expect, it } from "vitest";
import { DEMO_TENANT_ID, demoTenantData } from "@intune-preflight/engine";
import { buildSnapshotDownload, EMPTY_ENDPOINT, openSnapshot, tenantName } from "./snapshotSession.ts";

const TENANT = "72f988bf-86f1-41af-91ab-2d7cd011db47";
const OTHER = "00000000-1111-2222-3333-444444444444";

function fileFor(tenantId: string | undefined, unmasked = false) {
  const { download, fileName } = buildSnapshotDownload({
    source: { mode: "connected", ...(tenantId ? { tenantId } : {}), tenant: demoTenantData() },
    endpoint: { ...EMPTY_ENDPOINT, groupIds: ["grp-corp-win"] },
    unmasked,
    appVersion: "4.0.0",
    now: new Date("2026-12-01T10:00:00Z"),
  });
  if (download.kind !== "text") throw new Error("expected text");
  return { text: download.text, fileName };
}

describe("openSnapshot", () => {
  it("opens this tenant's own file as a same-tenant compare", () => {
    const result = openSnapshot(fileFor(TENANT).text, "a.preflight.json", TENANT.toUpperCase());
    expect("mode" in result && result.mode).toMatchObject({ kind: "compare", match: "same" });
  });

  it("opens another tenant's file as a compare that isn't same-tenant", () => {
    const result = openSnapshot(fileFor(OTHER).text, "a.preflight.json", TENANT);
    expect("mode" in result && result.mode).toMatchObject({ kind: "compare", match: "different" });
  });

  it("never treats a file with no tenant id as this tenant's", () => {
    const result = openSnapshot(fileFor(undefined).text, "a.preflight.json", TENANT);
    expect("mode" in result && result.mode).toMatchObject({ kind: "compare", match: "unknown" });
  });

  it("recognises the sample tenant's own file in the demo", () => {
    const result = openSnapshot(fileFor(DEMO_TENANT_ID).text, "a.preflight.json", DEMO_TENANT_ID);
    expect("mode" in result && result.mode).toMatchObject({ kind: "compare", match: "same" });
  });

  it("passes the reason through when the file can't be read", () => {
    expect(openSnapshot("{}", "x.json", TENANT)).toEqual({
      error: expect.stringContaining("isn't an Intune Preflight"),
    });
  });
});

describe("buildSnapshotDownload", () => {
  it("names the file after the tenant id and the day", () => {
    expect(fileFor(TENANT).fileName).toBe("tenant-72f988bf-2026-12-01.preflight.json");
    expect(fileFor(DEMO_TENANT_ID).fileName).toBe("tenant-00000000-2026-12-01.preflight.json");
  });

  it("records the endpoint and the masking choice", () => {
    const parsed = JSON.parse(fileFor(TENANT, true).text);
    expect(parsed.endpoint.groupIds).toEqual(["grp-corp-win"]);
    expect(parsed.masking).toBe("unmasked");
    expect(JSON.parse(fileFor(TENANT).text).masking).toBe("masked");
  });
});

describe("tenantName", () => {
  it("names a tenant by its id, and the sample tenant as such", () => {
    const parse = (id: string) => {
      const r = openSnapshot(fileFor(id).text, "a", undefined);
      if (!("mode" in r)) throw new Error(r.error);
      return r.mode.snapshot;
    };
    expect(tenantName(parse(TENANT))).toBe("tenant 72f988bf…");
    expect(tenantName(parse(DEMO_TENANT_ID))).toBe("the sample tenant");
  });
});
