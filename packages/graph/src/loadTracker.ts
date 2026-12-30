import type { TenantLoadProgress } from "@intune-preflight/shared";

/** Policies are most of the calls, so they get most of the bar. */
const POLICY_SHARE = 80;
const GROUP_SHARE = 15;

/**
 * Turns the loader's own counts into progress. The total is not known at the
 * start: each category says how many policies it has only once it is listed. So
 * the policy part is scaled by how many categories have finished, which stops
 * an early "3 of 3" from reading as nearly done, and the figure never falls.
 */
export class LoadTracker {
  private categoriesDone = 0;
  private state: TenantLoadProgress = {
    stage: "policies",
    percent: 0,
    policiesDone: 0,
    policiesFound: 0,
    policiesFinal: false,
    groupsDone: 0,
    groupsTotal: 0,
    requests: 0,
  };

  constructor(
    private readonly categories: number,
    private readonly requests: () => number,
    private readonly report: (progress: TenantLoadProgress) => void
  ) {
    this.update({});
  }

  found(n: number): void {
    this.update({ policiesFound: this.state.policiesFound + n });
  }
  read(): void {
    this.update({ policiesDone: this.state.policiesDone + 1 });
  }
  categoryDone(): void {
    this.categoriesDone++;
    this.update({ policiesFinal: this.categoriesDone >= this.categories });
  }
  groups(total: number): void {
    this.update({ stage: "groups", groupsTotal: total });
  }
  groupDone(): void {
    this.update({ groupsDone: this.state.groupsDone + 1 });
  }
  finishing(): void {
    this.update({ stage: "finishing" });
  }

  private update(change: Partial<TenantLoadProgress>): void {
    const s = { ...this.state, ...change, requests: this.requests() };
    const policies = s.policiesFound === 0 ? 0 : s.policiesDone / s.policiesFound;
    const groups = s.groupsTotal === 0 ? 0 : s.groupsDone / s.groupsTotal;
    const percent =
      s.stage === "policies"
        ? POLICY_SHARE * policies * (this.categoriesDone / this.categories)
        : s.stage === "groups"
          ? POLICY_SHARE + GROUP_SHARE * groups
          : POLICY_SHARE + GROUP_SHARE;
    s.percent = Math.min(99, Math.max(this.state.percent, Math.floor(percent)));
    this.state = s;
    this.report(s);
  }
}
