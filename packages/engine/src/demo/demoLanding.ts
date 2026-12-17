/**
 * Made-up Landing check data for the sample tenant, so the tab works in the
 * demo build. Every id is one of the sample tenant's own policies or apps, and
 * names are read from it, so the two cannot drift apart.
 *
 * It is built to show every state of the tab once: each severity band
 * (75% and over is critical, like 100%), a setting-level row
 * and a whole-profile row, conflicts beside errors, pending and not
 * applicable devices, Intune's app error codes, and apps that reported no
 * failures at all. The numbers mean nothing beyond that.
 */

import type {
  LandingAppCounts,
  LandingAppStatus,
  LandingErrorDetail,
  LandingProfileCounts,
  LandingProfileStatus,
  LandingScriptStatus,
  LandingSettingStatus,
  LandingStatusData,
} from "@intune-preflight/shared";
import { demoTenantData } from "./demoTenant.js";

const counts = (
  succeeded: number,
  error: number,
  conflict: number,
  pending: number,
  notApplicable: number
): LandingProfileCounts => ({ succeeded, error, conflict, nonCompliant: 0, pending, notApplicable });

const setting = (
  id: string,
  name: string,
  succeeded: number,
  error: number,
  conflict: number
): LandingSettingStatus => ({
  id,
  name,
  succeeded,
  error,
  conflict,
});

const installs = (
  installed: number,
  failed: number,
  pending: number,
  notInstalled: number,
  notApplicable: number
): LandingAppCounts => ({ installed, failed, pending, notInstalled, notApplicable });

const err = (code: string, text: string, devices: number): LandingErrorDetail => ({ code, text, devices });

interface ProfileSeed {
  id: string;
  typeLabel: string;
  platformLabel: string;
  counts: LandingProfileCounts;
  settings?: LandingSettingStatus[];
}

const PROFILES: ProfileSeed[] = [
  // High: one setting conflicting on over a third of the fleet.
  {
    id: "pol-oib-whfb",
    typeLabel: "Settings Catalog",
    platformLabel: "Windows10",
    counts: counts(82, 0, 52, 6, 0),
    settings: [
      setting("whfb.antispoofing", "Facial Features Use Enhanced Anti Spoofing", 82, 0, 52),
      setting("whfb.devicescoped", "Device-scoped settings", 134, 0, 0),
    ],
  },
  // Critical at 90%: nine of ten kiosks error, as a whole profile.
  {
    id: "pol-corp-kiosk",
    typeLabel: "Kiosk",
    platformLabel: "Windows10",
    counts: counts(1, 9, 0, 0, 0),
  },
  // Low: two devices out of a large pilot ring.
  {
    id: "pol-oib-defender-ring1",
    typeLabel: "Settings Catalog",
    platformLabel: "Windows10",
    counts: counts(296, 2, 0, 12, 4),
    settings: [
      setting("defenderupd.enginechannel", "Engine Updates Channel", 308, 0, 0),
      setting("defenderupd.platformchannel", "Platform Updates Channel", 306, 2, 0),
    ],
  },
  // Medium, macOS: two settings failing on the same devices.
  {
    id: "pol-mac-oib-filevault",
    typeLabel: "Settings Catalog",
    platformLabel: "macOS",
    counts: counts(33, 7, 0, 3, 0),
    settings: [
      setting("mac.filevault.enable", "Enable FileVault", 36, 7, 0),
      setting("mac.filevault.escrow", "Escrow recovery key to MDM", 36, 7, 0),
      setting("mac.filevault.deferforcelogout", "Defer enablement until logout", 43, 0, 0),
    ],
  },
  // Medium, whole profile, with a lot still in progress.
  {
    id: "pol-corp-vpn",
    typeLabel: "Settings Catalog",
    platformLabel: "Windows10",
    counts: counts(45, 4, 0, 11, 2),
  },
  // Medium, iOS: a conflict, not an error.
  {
    id: "pol-ios-restrictions",
    typeLabel: "Device restrictions",
    platformLabel: "iOS",
    counts: counts(22, 0, 3, 0, 0),
  },
];

interface AppSeed {
  id: string;
  platformLabel: string;
  counts: LandingAppCounts;
  errors?: LandingErrorDetail[];
}

const APPS: AppSeed[] = [
  // Critical: fails everywhere it is installed.
  {
    id: "app-erp",
    platformLabel: "Windows",
    counts: installs(0, 46, 0, 0, 0),
    errors: [
      err("0x80070643", "Fatal error during installation.", 41),
      err("0x87D1041C", "The application was not detected after installation completed successfully.", 5),
    ],
  },
  // Medium: detection rule mismatch on some devices.
  {
    id: "app-vscode",
    platformLabel: "Windows",
    counts: installs(131, 12, 7, 0, 9),
    errors: [err("0x87D1041C", "The application was not detected after installation completed successfully.", 12)],
  },
  // High on macOS.
  {
    id: "app-mac-defender",
    platformLabel: "macOS",
    counts: installs(24, 14, 2, 0, 0),
    errors: [err("0x87D1041C", "The application was not detected after installation completed successfully.", 14)],
  },
  // Low.
  {
    id: "app-chrome",
    platformLabel: "Windows",
    counts: installs(287, 3, 4, 0, 0),
    errors: [err("0x80070652", "Another installation is already in progress.", 3)],
  },
  // Reported, nothing failing: counted, not listed.
  { id: "app-m365", platformLabel: "Windows", counts: installs(301, 0, 5, 0, 0) },
  { id: "app-edge", platformLabel: "Windows", counts: installs(306, 0, 0, 0, 0) },
  { id: "app-ios-outlook", platformLabel: "iOS", counts: installs(25, 0, 1, 0, 0) },
];

/**
 * Compliance policies with Intune errors. Non-compliant devices are the policy
 * working, so they are here to show they are kept apart, not counted.
 */
const COMPLIANCE: ProfileSeed[] = [
  // Low: three errors among many devices, and plenty simply non-compliant.
  {
    id: "pol-oib-compliance-devhealth",
    typeLabel: "Compliance policy",
    platformLabel: "Windows10",
    counts: { succeeded: 250, error: 3, conflict: 0, nonCompliant: 41, notApplicable: 0 },
    settings: [
      setting("devhealth.bitlocker", "Require BitLocker", 291, 3, 0),
      setting("devhealth.secureboot", "Require Secure Boot to be enabled on the device", 294, 0, 0),
    ],
  },
  // Medium: a conflict between two compliance policies on iOS.
  {
    id: "pol-ios-compliance",
    typeLabel: "Compliance policy",
    platformLabel: "iOS",
    counts: { succeeded: 19, error: 0, conflict: 2, nonCompliant: 4, notApplicable: 0 },
  },
];

/**
 * Platform scripts. The sample tenant has none of its own, so these two exist
 * only here, with made-up ids; they have no Open in Intune link.
 */
const SCRIPTS: LandingScriptStatus[] = [
  {
    id: "script-win-timezone",
    name: "Set time zone from location",
    platform: "windows",
    succeeded: 270,
    error: 18,
    errors: [err("0x1", "The script exited with a non-zero exit code.", 18)],
  },
  {
    id: "script-mac-rosetta",
    name: "Install Rosetta 2",
    platform: "macos",
    succeeded: 34,
    error: 6,
    errors: [err("0x1", "The script exited with a non-zero exit code.", 6)],
  },
];

/** The sample tenant's Landing check status, as `packages/graph` would read it from Intune. */
export function demoLandingStatus(): LandingStatusData {
  const tenant = demoTenantData();
  const policyName = new Map(tenant.policies.map((p) => [p.id, p.displayName]));
  const appName = new Map((tenant.apps ?? []).map((a) => [a.id, a.displayName]));

  const toStatus =
    (category: "configuration" | "compliance") =>
    (p: ProfileSeed): LandingProfileStatus => ({
      id: p.id,
      name: policyName.get(p.id) ?? p.id,
      category,
      typeLabel: p.typeLabel,
      platformLabel: p.platformLabel,
      counts: p.counts,
      ...(p.settings ? { settings: p.settings } : {}),
    });
  const profiles = PROFILES.map(toStatus("configuration"));
  const compliance = COMPLIANCE.map(toStatus("compliance"));
  const apps: LandingAppStatus[] = APPS.map((a) => ({
    id: a.id,
    name: appName.get(a.id) ?? a.id,
    platformLabel: a.platformLabel,
    counts: a.counts,
    ...(a.errors ? { errors: a.errors } : {}),
  }));
  return { profiles, apps, compliance, scripts: SCRIPTS };
}
