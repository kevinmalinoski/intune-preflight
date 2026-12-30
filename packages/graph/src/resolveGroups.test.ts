import { describe, expect, it, vi } from "vitest";
import { GraphHttpError, type GraphClient } from "./graphClient.js";
import { resolveReferencedGroups } from "./intuneData.js";

describe("resolveReferencedGroups", () => {
  it("tells a deleted group from one whose lookup failed", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const client = {
      concurrency: 2,
      graphGetCollection: async (path: string) => {
        if (path.includes("'live'")) {
          return [{ id: "live", displayName: "Live", groupTypes: ["DynamicMembership"], membershipRule: "rule" }];
        }
        if (path.includes("'gone'")) return [];
        if (path.includes("'notfound'")) throw new GraphHttpError("Resource does not exist", 404);
        throw new GraphHttpError("Forbidden", 403);
      },
    } as unknown as GraphClient;

    const [live, gone, notFound, failed] = await resolveReferencedGroups(client, [
      "live",
      "gone",
      "notfound",
      "failed",
    ]);
    expect(live).toMatchObject({ displayName: "Live", isDynamic: true, membershipRule: "rule" });
    expect(live.unresolved).toBeUndefined();
    expect(gone.unresolved).toBe("deleted");
    expect(gone.portalUrl).toBeUndefined();
    // What Graph actually answers for a deleted group.
    expect(notFound.unresolved).toBe("deleted");
    expect(failed.unresolved).toBe("unconfirmed");
    warn.mockRestore();
  });
});
