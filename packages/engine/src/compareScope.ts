/**
 * What a comparison looks at. Every compare (Snapshots, Open Intune Baseline)
 * offers the same two scopes:
 *
 *  - "loaded": the policies a simulation applies to an endpoint -- the policy
 *    set behind the merged baseline the compare was opened from. Excluded
 *    policies are out, and everything in it counts as applying, waitlisted
 *    policies included: that is what the simulation says the endpoint gets.
 *  - "tenant": every configured policy for the platform, assigned or not,
 *    whatever any endpoint would get. Unassigned policies are shown apart.
 *
 * Pure, like the rest of the engine.
 */
import type { IntunePolicy } from "@intune-preflight/shared";

export type CompareScope = "loaded" | "tenant";

export const COMPARE_SCOPE_LABEL: Record<CompareScope, string> = {
  loaded: "Loaded in the cockpit",
  tenant: "Whole tenant",
};

/**
 * Stands in for the groups of a waitlisted policy in the loaded scope: it has
 * no assignment in Intune, but the simulation applies it, so it counts as
 * assigned wherever "assigned" is decided by having one.
 */
export const APPLIED_IN_SIMULATION = "applied-in-simulation";

/**
 * The policies a comparison looks at. With `appliedPolicyIds` (the loaded
 * scope): only those policies, each marked as assigned. Without: all of them,
 * as they are.
 */
export function policiesInScope(policies: IntunePolicy[], appliedPolicyIds?: readonly string[]): IntunePolicy[] {
  if (!appliedPolicyIds) return policies;
  const applied = new Set(appliedPolicyIds);
  return policies
    .filter((p) => applied.has(p.id))
    .map((p) => (p.assignedGroupIds.length > 0 ? p : { ...p, assignedGroupIds: [APPLIED_IN_SIMULATION] }));
}
