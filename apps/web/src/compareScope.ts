import type { SimulationResult } from "@intune-preflight/shared";
import type { SnapshotEndpoint } from "@intune-preflight/engine";
import { PLATFORM_OPTIONS } from "./platforms.ts";

/**
 * The policy set loaded in the cockpit, for a compare's "Loaded in the
 * cockpit" scope: the simulation the cockpit already ran, and the endpoint it
 * ran for. Passed down from where the compare is opened, never recomputed.
 */
export interface CockpitSet {
  simulation: SimulationResult;
  endpoint: SnapshotEndpoint;
}

export const platformLabel = (platform: string) =>
  PLATFORM_OPTIONS.find((p) => p.value === platform)?.label ?? platform;

/** "Windows · Autopilot · Groups: A, B · Filters: C", for scope notes and exports. */
export function describeEndpoint(
  ep: SnapshotEndpoint,
  groupName: (id: string) => string,
  filterName: (id: string) => string
): string {
  return [
    platformLabel(ep.platform),
    ep.isAutopilotDevice ? "Autopilot device" : "",
    ep.groupTag ? `Group Tag ${ep.groupTag}` : "",
    ep.groupIds.length === 0
      ? "no groups (All Devices and All Users only)"
      : `groups: ${ep.groupIds.map(groupName).join(", ")}`,
    ep.deviceFilterIds.length ? `filters: ${ep.deviceFilterIds.map(filterName).join(", ")}` : "",
    ep.unassignedPolicyIds.length ? `${ep.unassignedPolicyIds.length} waitlisted` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
