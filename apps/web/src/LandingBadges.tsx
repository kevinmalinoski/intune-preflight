import { LANDING_SEVERITY_LABEL, type LandingSeverity } from "@intune-preflight/shared";
import { formatShare, SEVERITY_STYLE, type GroupLanding, type PolicyLanding } from "./landingView.ts";

/**
 * The Landing check's severity marks, shared by the Landing view and the
 * Assignment Manifest's group and policy rows so the colours always agree.
 */

export function SeverityPill({ severity }: { severity: LandingSeverity }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${SEVERITY_STYLE[severity].pill}`}
    >
      {LANDING_SEVERITY_LABEL[severity]}
    </span>
  );
}

/** A coloured dot and a number, e.g. on the Groups | Landing switch. */
export function SeverityDot({ severity, n, title }: { severity: LandingSeverity; n: number; title?: string }) {
  return (
    <span
      className={`inline-flex items-center gap-1 text-[10px] tabular-nums ${SEVERITY_STYLE[severity].text}`}
      title={title}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${SEVERITY_STYLE[severity].dot}`} aria-hidden />
      {n}
    </span>
  );
}

/** After a group's name: how many of its directly assigned policies Intune reports problems for. */
export function GroupLandingDot({ landing }: { landing: GroupLanding }) {
  const what = `${landing.policies} polic${landing.policies === 1 ? "y" : "ies"} assigned directly to this group`;
  return (
    <SeverityDot
      severity={landing.severity}
      n={landing.policies}
      title={`${what} ${landing.policies === 1 ? "has" : "have"} problems Intune reports (worst: ${LANDING_SEVERITY_LABEL[landing.severity]}). See Landing.`}
    />
  );
}

/**
 * On a policy row in a group's expanded list: its worst Landing finding.
 * A button, because it opens the Landing view filtered to this policy.
 */
export function PolicyLandingBadge({
  landing,
  policyName,
  onOpen,
}: {
  landing: PolicyLanding;
  policyName: string;
  onOpen?: () => void;
}) {
  const share = formatShare(landing.failing / landing.targeted);
  const label = `${LANDING_SEVERITY_LABEL[landing.severity]} · ${landing.failing} of ${landing.targeted} failing`;
  const detail =
    landing.findings > 1
      ? `${landing.findings} findings; the worst has ${share} of targeted devices failing.`
      : `${share} of targeted devices failing.`;
  return (
    <button
      onClick={(e) => {
        // The row underneath has a click of its own.
        e.stopPropagation();
        onOpen?.();
      }}
      title={`Intune reports problems for ${policyName}: ${detail} Open in Landing.`}
      className={`whitespace-nowrap rounded border px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide hover:brightness-125 ${SEVERITY_STYLE[landing.severity].pill}`}
    >
      {label}
    </button>
  );
}
