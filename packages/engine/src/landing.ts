/**
 * The Landing check: turns what Intune reports about its profiles and apps
 * (`LandingStatusData`, read by `packages/graph`) into the ranked list the tab
 * shows.
 *
 * Every count here is Intune's. The only things this module adds are the
 * share failing, the severity band it falls in, and the join to the loaded
 * tenant for a platform and an Open in Intune link. It never infers a cause.
 */

import {
  LANDING_SEVERITIES,
  landingSeverity,
  platformFromReportLabel,
  type LandingAppStatus,
  type LandingFinding,
  type LandingProfileStatus,
  type LandingReport,
  type LandingScriptStatus,
  type LandingStatusData,
  type Platform,
} from "@intune-preflight/shared";
import type { TenantData } from "./tenantData.js";

/** What a finding takes from the loaded tenant when the object is in it. */
interface Known {
  platform: Platform;
  portalUrl?: string;
  typeLabel?: string;
}

/**
 * Devices a profile targets: every device Intune counts for it except not
 * applicable. In progress counts as targeted (it is), never as failing.
 */
export function profileTargeted(p: LandingProfileStatus): number {
  const c = p.counts;
  return c.succeeded + c.error + c.conflict + (c.nonCompliant ?? 0) + (c.pending ?? 0);
}

/** Devices an app targets: every device Intune counts for it except not applicable. */
export function appTargeted(a: LandingAppStatus): number {
  const c = a.counts;
  return c.installed + c.failed + c.pending + c.notInstalled;
}

function profileFindings(p: LandingProfileStatus, known: Known | undefined): LandingFinding[] {
  const targeted = profileTargeted(p);
  const platform = known?.platform ?? platformFromReportLabel(p.platformLabel);
  const source = {
    kind: "profile" as const,
    id: p.id,
    name: p.name,
    ...(p.typeLabel ? { typeLabel: p.typeLabel } : {}),
    ...(known?.portalUrl ? { portalUrl: known.portalUrl } : {}),
  };
  const shared = {
    platform,
    source,
    category: p.category ?? ("configuration" as const),
    ...(p.category === "compliance" && p.counts.nonCompliant !== undefined
      ? { nonCompliant: p.counts.nonCompliant }
      : {}),
    ...(p.counts.pending !== undefined ? { pending: p.counts.pending } : {}),
    ...(p.counts.notApplicable !== undefined ? { notApplicable: p.counts.notApplicable } : {}),
  };

  const failingSettings = (p.settings ?? []).filter((s) => s.error + s.conflict > 0);
  const out: LandingFinding[] = [];
  for (const s of failingSettings) {
    // A setting's own counts can disagree with its profile's (Intune counts
    // them separately). Capped at the profile's targeted devices, so a share
    // can never pass 100%; the error and conflict counts stay as reported.
    const failing = Math.min(s.error + s.conflict, targeted);
    const severity = landingSeverity(failing, targeted);
    if (!severity) continue;
    out.push({
      key: `setting:${p.id}:${s.id}`,
      kind: "setting",
      name: s.name || s.id,
      failing,
      targeted,
      share: failing / targeted,
      severity,
      error: s.error,
      conflict: s.conflict,
      ...shared,
    });
  }
  if (out.length > 0) return out;

  // No setting-level breakdown that names a failing setting: report the
  // profile as a whole, with the profile's own counts.
  const failing = p.counts.error + p.counts.conflict;
  const severity = landingSeverity(failing, targeted);
  if (!severity) return [];
  return [
    {
      key: `profile:${p.id}`,
      kind: "profile",
      name: p.name,
      failing,
      targeted,
      share: failing / targeted,
      severity,
      error: p.counts.error,
      conflict: p.counts.conflict,
      ...shared,
    },
  ];
}

function appFinding(a: LandingAppStatus, known: Known | undefined): LandingFinding | undefined {
  const targeted = appTargeted(a);
  const failing = a.counts.failed;
  const severity = landingSeverity(failing, targeted);
  if (!severity) return undefined;
  return {
    key: `app:${a.id}`,
    kind: "app",
    name: a.name,
    source: {
      kind: "app",
      id: a.id,
      name: a.name,
      ...(known?.typeLabel ? { typeLabel: known.typeLabel } : {}),
      ...(known?.portalUrl ? { portalUrl: known.portalUrl } : {}),
    },
    platform: known?.platform ?? platformFromReportLabel(a.platformLabel),
    failing,
    targeted,
    share: failing / targeted,
    severity,
    pending: a.counts.pending,
    notApplicable: a.counts.notApplicable,
    ...(a.errors ? { errors: a.errors } : {}),
    ...(a.errorsPartial ? { errorsPartial: true } : {}),
  };
}

function scriptFinding(sc: LandingScriptStatus, portalUrl: string | undefined): LandingFinding | undefined {
  const targeted = sc.succeeded + sc.error;
  const severity = landingSeverity(sc.error, targeted);
  if (!severity) return undefined;
  return {
    key: `script:${sc.id}`,
    kind: "script",
    name: sc.name,
    source: {
      kind: "script",
      id: sc.id,
      name: sc.name,
      typeLabel: sc.platform === "macos" ? "macOS shell script" : "Windows PowerShell script",
      ...(portalUrl ? { portalUrl } : {}),
    },
    platform: sc.platform,
    failing: sc.error,
    targeted,
    share: sc.error / targeted,
    severity,
    error: sc.error,
    ...(sc.errors ? { errors: sc.errors } : {}),
    ...(sc.errorsPartial ? { errorsPartial: true } : {}),
  };
}

/** Most severe first, then the largest share, then the most devices failing, then by name. */
export function compareFindings(a: LandingFinding, b: LandingFinding): number {
  return (
    LANDING_SEVERITIES.indexOf(a.severity) - LANDING_SEVERITIES.indexOf(b.severity) ||
    b.share - a.share ||
    b.failing - a.failing ||
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
  );
}

/**
 * The ranked Landing check. `tenant` is optional: without it every finding
 * still has Intune's name and platform, just no Open in Intune link.
 */
export function buildLandingReport(status: LandingStatusData, tenant?: TenantData): LandingReport {
  const policies = new Map((tenant?.policies ?? []).map((p) => [p.id, p]));
  const apps = new Map((tenant?.apps ?? []).map((a) => [a.id, a]));

  const findings: LandingFinding[] = [];
  for (const p of [...(status.profiles ?? []), ...(status.compliance ?? [])]) {
    const policy = policies.get(p.id);
    findings.push(
      ...profileFindings(
        p,
        policy ? { platform: policy.platform, ...(policy.portalUrl ? { portalUrl: policy.portalUrl } : {}) } : undefined
      )
    );
  }
  for (const a of status.apps ?? []) {
    const app = apps.get(a.id);
    // An app assigned to every platform ("all") has no single platform to
    // file it under; Intune's own label for the row is more specific.
    const known: Known | undefined = app
      ? {
          platform: app.platform === "all" ? platformFromReportLabel(a.platformLabel) : app.platform,
          typeLabel: app.appType,
          ...(app.portalUrl ? { portalUrl: app.portalUrl } : {}),
        }
      : undefined;
    const f = appFinding(a, known);
    if (f) findings.push(f);
  }
  for (const sc of status.scripts ?? []) {
    const f = scriptFinding(sc, policies.get(sc.id)?.portalUrl);
    if (f) findings.push(f);
  }
  findings.sort(compareFindings);

  return {
    ...(status.readAt ? { readAt: status.readAt } : {}),
    findings,
    profiles: status.profilesUnavailable
      ? { unavailable: status.profilesUnavailable }
      : { reported: status.profiles?.length ?? 0 },
    apps: status.appsUnavailable ? { unavailable: status.appsUnavailable } : { reported: status.apps?.length ?? 0 },
    compliance: status.complianceUnavailable
      ? { unavailable: status.complianceUnavailable }
      : { reported: status.compliance?.length ?? 0 },
    scripts: status.scriptsUnavailable
      ? { unavailable: status.scriptsUnavailable }
      : { reported: status.scripts?.length ?? 0 },
  };
}
