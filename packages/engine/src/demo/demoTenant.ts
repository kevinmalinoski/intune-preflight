import type {
  AppAssignment,
  AppDetection,
  CspSetting,
  IntuneApp,
  IntuneGroup,
  IntunePolicy,
} from "@intune-preflight/shared";
import type { TenantData } from "../tenantData.js";
import { appFamilyFromOdataType, appPlatformFromOdataType, appTypeLabel, isLobMsiType } from "../apps.js";
import { cspAreaForDefinition, VIRTUAL_GROUP_ALL_DEVICES, VIRTUAL_GROUP_ALL_USERS } from "../normalize.js";

// Synthetic sample tenant for demo mode -- no real tenant identifiers, and no
// invented settings. Every Windows/macOS profile NAME and every setting name +
// value below is taken verbatim from the community-standard Open Intune Baseline
// (github.com/SkipToTheEndpoint/OpenIntuneBaseline, Windows v3.8 / macOS v1.0),
// so the demo reads like a real hardened tenant to any Intune admin. Only the
// grouping/assignment layer and two clearly-labelled "CORP" override policies are
// authored, to exercise the tool's features on real settings. The Windows OIB
// settings carry their real Settings Catalog definition ids (and, through
// RAW_VALUES, their option ids), so the OIB comparison matches them exactly as
// it would a connected tenant's:
//   * a genuine conflict   (Defender Cloud Block Level: OIB "High" vs a corp
//                            override "Zero tolerance blocking level")
//   * an overlap           (Defender real-time monitoring set the same in two policies)
//   * an exclude-wins case  (Pilot ring carved out of the Production ring)
//   * an include filter     (VPN policy scoped to VPN-Eligible devices)
//   * an exclude filter     (baseline scoped away from Corporate-Owned)
//   * a dynamic group       (kiosk devices by Group Tag)
//   * All Devices + All Users virtual scopes
//   * legacy Endpoint Security intents  (the older template model)
//   * a Policy Waitlist     (unassigned OIB rings/policies)
//   * Autopilot v1 + v2
//   * apps                  (see `apps` below: one of each finding the Apps
//                            view reports, on plausible app names)
// The demoTenant test asserts those cases still hold as the engine evolves.

const ALL_DEVICES = VIRTUAL_GROUP_ALL_DEVICES.id;
const ALL_USERS = VIRTUAL_GROUP_ALL_USERS.id;
/**
 * The raw value behind a sample setting's label, for the settings that came
 * from the Open Intune Baseline. A connected tenant's Settings Catalog setting
 * carries both: the label it shows ("Allowed") and the option id Graph stores
 * ("..._allowarchivescanning_1", `CspSetting.rawValue`). The OIB comparison
 * matches on the option id, because OIB's own exports have no labels, so the
 * sample needs them too or nothing in it could match a real OIB release.
 *
 * Keyed by setting id, then by the label used below. A value starting with "_"
 * is an option suffix (the id is prepended); anything else is the raw value
 * itself, as for the legacy compliance properties. Option ids are the ones OIB
 * windows-v4.0.1 uses for that label. A setting or label not listed here has no
 * raw value, and compares by its label.
 */
const RAW_VALUES: Record<string, Record<string, string>> = {
  device_vendor_msft_policy_config_defender_allowrealtimemonitoring: { Allowed: "_1" },
  device_vendor_msft_policy_config_defender_allowcloudprotection: { Allowed: "_1" },
  device_vendor_msft_policy_config_defender_allowbehaviormonitoring: { Allowed: "_1" },
  device_vendor_msft_policy_config_defender_cloudblocklevel: { High: "_2", "Zero tolerance blocking level": "_6" },
  device_vendor_msft_policy_config_defender_allowarchivescanning: { Allowed: "_1" },
  device_vendor_msft_policy_config_defender_allowfullscanremovabledrivescanning: { Allowed: "_1" },
  device_vendor_msft_policy_config_defender_allowscanningnetworkfiles: { Allowed: "_1" },
  device_vendor_msft_policy_config_defender_allowemailscanning: { Allowed: "_1" },
  vendor_msft_defender_configuration_tamperprotection_options: { On: "_0" },
  device_vendor_msft_policy_config_windowsdefendersecuritycenter_hidewindowssecuritynotificationareacontrol: {
    Disabled: "_0",
  },
  device_vendor_msft_policy_config_windowsdefendersecuritycenter_disableenhancednotifications: { Disabled: "_1" },
  device_vendor_msft_defender_configuration_enablefilehashcomputation: { Enabled: "_1" },
  device_vendor_msft_defender_configuration_hideexclusionsfromlocaladmins: { Enabled: "_1" },
  device_vendor_msft_defender_configuration_hideexclusionsfromlocalusers: { Enabled: "_1" },
  device_vendor_msft_defender_configuration_enableconvertwarntoblock: { Enabled: "_1" },
  device_vendor_msft_policy_config_defender_enablecontrolledfolderaccess: { "Audit Mode": "_2" },
  device_vendor_msft_bitlocker_requiredeviceencryption: { Enabled: "_1" },
  device_vendor_msft_bitlocker_systemdrivesencryptiontype: { Enabled: "_1" },
  device_vendor_msft_bitlocker_systemdrivesrequirestartupauthentication: { Enabled: "_1" },
  device_vendor_msft_bitlocker_encryptionmethodbydrivetype: { Enabled: "_1" },
  device_vendor_msft_bitlocker_configurerecoverypasswordrotation: { "Refresh on for Entra ID-joined devices": "_1" },
  device_vendor_msft_bitlocker_systemdrivesdisallowstandarduserscanchangepin: { Enabled: "_1" },
  vendor_msft_firewall_mdmstore_domainprofile_enablefirewall: { True: "_true" },
  vendor_msft_firewall_mdmstore_privateprofile_enablefirewall: { True: "_true" },
  vendor_msft_firewall_mdmstore_publicprofile_enablefirewall: { True: "_true" },
  vendor_msft_firewall_mdmstore_global_disablestatefulftp: { True: "_true" },
  device_vendor_msft_policy_config_audit_objectaccess_auditfilteringplatformconnection: { Failure: "_2" },
  device_vendor_msft_passportforwork_biometrics_facialfeaturesuseenhancedantispoofing: { Enabled: "_true" },
  device_vendor_msft_policy_config_mssecurityguide_configuresmbv1clientdriver: { Enabled: "_1" },
  device_vendor_msft_policy_config_mssecurityguide_configuresmbv1server: { Disabled: "_0" },
  device_vendor_msft_policy_config_windowspowershell_turnonpowershellscriptblocklogging: { Enabled: "_1" },
  device_vendor_msft_policy_config_remotemanagement_allowbasicauthentication_client: { Disabled: "_0" },
  device_vendor_msft_policy_config_remotemanagement_allowbasicauthentication_service: { Disabled: "_0" },
  device_vendor_msft_policy_config_autoplay_turnoffautoplay: { Enabled: "_1" },
  device_vendor_msft_policy_config_admx_windowsexplorer_enablesmartscreen: { Enabled: "_1" },
  device_vendor_msft_policy_config_internetexplorer_disableinternetexplorerapp_v2: { Enabled: "_1" },
  device_vendor_msft_policy_config_admx_credssp_allowencryptionoracle: { Enabled: "_1" },
  device_vendor_msft_policy_config_admx_sharing_disablehomegroup: { Enabled: "_1" },
  device_vendor_msft_policy_config_connectivity_allowphonepclinking: { Block: "_0" },
  device_vendor_msft_policy_config_remoteassistance_solicitedremoteassistance: { Disabled: "_0" },
  "device_vendor_msft_policy_config_microsoft_edgeupdates.2~policy~microsoft_edge_downloadrestrictions": {
    Enabled: "_1",
  },
  "device_vendor_msft_policy_config_microsoft_edge~policy~microsoft_edge_importsavedpasswords": { Disabled: "_0" },
  "device_vendor_msft_policy_config_microsoft_edge~policy~microsoft_edge_importpaymentinfo": { Disabled: "_0" },
  "device_vendor_msft_policy_config_microsoft_edgev78diff~policy~microsoft_edge_adssettingforintrusiveadssites": {
    Enabled: "_1",
  },
  "device_vendor_msft_policy_config_microsoft_edgev80diff~policy~microsoft_edge_personalizationreportingenabled": {
    Disabled: "_0",
  },
  "device_vendor_msft_policy_config_microsoft_edgev92~policy~microsoft_edge_internetexplorerintegrationreloadiniemodeallowed":
    { Disabled: "_0" },
  "device_vendor_msft_policy_config_secguidev22h2~policy~cat_secguide_pol_secguide_a001_block_flash": { Enabled: "_1" },
  "device_vendor_msft_policy_config_secguidev22h2~policy~cat_secguide_pol_secguide_legacy_jscript": { Enabled: "_1" },
  "device_vendor_msft_policy_config_office16v2~policy~l_microsoftofficemachine~l_securitysettingsmachine~l_iesecurity_l_addonmanagement":
    { Enabled: "_1" },
  "device_vendor_msft_policy_config_office16v2~policy~l_microsoftofficemachine~l_securitysettingsmachine~l_iesecurity_l_consistentmimehandling":
    { Enabled: "_1" },
  "device_vendor_msft_policy_config_office16v2~policy~l_microsoftofficemachine~l_securitysettingsmachine~l_iesecurity_l_localmachinezonelockdownsecurity":
    { Enabled: "_1" },
  device_vendor_msft_policy_config_admx_w32time_w32time_policy_configure_ntpclient: { Enabled: "_1" },
  device_vendor_msft_policy_config_admx_w32time_w32time_policy_enable_ntpclient: { Enabled: "_1" },
  device_vendor_msft_policy_config_abovelock_allowcortanaabovelock: { Block: "_0" },
  device_vendor_msft_policy_config_devicelock_preventenablinglockscreencamera: { Enabled: "_1" },
  device_vendor_msft_policy_config_devicelock_preventlockscreenslideshow: { Enabled: "_1" },
  device_vendor_msft_policy_config_windowslogon_disablelockscreenappnotifications: { Enabled: "_1" },
  device_vendor_msft_policy_config_deliveryoptimization_dodownloadmode: {
    "HTTP blended with peering behind the same NAT": "_1",
  },
  device_vendor_msft_policy_config_deliveryoptimization_dorestrictpeerselectionby: { "Local discovery (DNS-SD)": "_2" },
  device_vendor_msft_policy_config_deliveryoptimization_dogroupidsource: { "Entra ID Tenant ID": "_5" },
  device_vendor_msft_defender_configuration_engineupdateschannel: {
    "Current Channel (Preview)": "_3",
    "Current Channel (Broad)": "_5",
  },
  device_vendor_msft_defender_configuration_platformupdateschannel: {
    "Current Channel (Preview)": "_3",
    "Current Channel (Broad)": "_5",
  },
  device_vendor_msft_defender_configuration_securityintelligenceupdateschannel: {
    "Not configured": "_0",
    Current: "_5",
  },
  "windows10CompliancePolicy:bitLockerEnabled": { Require: "true" },
  "windows10CompliancePolicy:secureBootEnabled": { Require: "true" },
  "windows10CompliancePolicy:codeIntegrityEnabled": { Require: "true" },
  "windows10CompliancePolicy:activeFirewallRequired": { Require: "true" },
  "windows10CompliancePolicy:antivirusRequired": { Require: "true" },
  "windows10CompliancePolicy:antiSpywareRequired": { Require: "true" },
  "windows10CompliancePolicy:rtpEnabled": { Require: "true" },
};

function rawValueFor(settingId: string, value: string): string | undefined {
  const raw = RAW_VALUES[settingId]?.[value];
  if (raw === undefined) return undefined;
  return raw.startsWith("_") ? `${settingId}${raw}` : raw;
}

const s = (settingId: string, cspArea: string, displayName: string, value: string, cspPath?: string): CspSetting => ({
  settingId,
  cspArea,
  displayName,
  value,
  cspPath,
  rawValue: rawValueFor(settingId, value),
});

/**
 * A Settings Catalog setting whose CSP area is DERIVED, not written down.
 *
 * `s` above takes the area as an argument, which is right for the hand-authored
 * OIB settings: they have no Graph definition id to derive from. These do. The
 * id and path are the real identifiers Microsoft ships -- not tenant data, the
 * same strings any tenant returns -- so the area comes out of exactly the code
 * a connected tenant runs, and demo mode shows what /app shows.
 *
 * That is the point of them. Before this, demo mode could not demonstrate the
 * area naming at all, because every area was a string typed into this file.
 */
const sc = (definitionId: string, cspPath: string, displayName: string, value: string): CspSetting => ({
  settingId: definitionId,
  cspArea: cspAreaForDefinition(definitionId, cspPath),
  displayName,
  value,
  cspPath,
});

/** Deleted from Entra, still assigned: the sample tenant's one ghost reference. */
export const DEMO_GHOST_GROUP_ID = "7c1f0e52-3a7b-4d0e-9b61-2f5d8c04a9e3";

const groups: IntuneGroup[] = [
  { id: DEMO_GHOST_GROUP_ID, displayName: "⚠ Deleted group (7c1f0e52…)", unresolved: "deleted" },
  { id: "grp-corp-win", displayName: "Windows - Corporate Devices" },
  { id: "grp-ring-pilot", displayName: "Windows - Update Ring - Pilot" },
  {
    id: "grp-kiosk",
    displayName: "Windows - Kiosk",
    isDynamic: true,
    membershipRule: '(device.devicePhysicalIds -any (_ -startsWith "[OrderID]:KIOSK"))',
  },
  {
    id: "grp-kiosk-multi",
    displayName: "Windows - Autopilot - Kiosk - Multi User",
    isDynamic: true,
    // Rule starts with "[OrderID]:KIOSK-MULTI", which implies the broader
    // "[OrderID]:KIOSK" kiosk rule -> a dynamic membership implication.
    membershipRule: '(device.devicePhysicalIds -any (_ -startsWith "[OrderID]:KIOSK-MULTI"))',
  },
  {
    id: "grp-autopilot",
    displayName: "Windows - Autopilot Devices",
    isDynamic: true,
    membershipRule: '(device.devicePhysicalIDs -any (_ -startsWith "[ZTDId]"))',
  },
  {
    // A real-tenant Autopilot pattern: every Autopilot device EXCEPT Windows 365
    // Cloud PCs. The [ZTDId] marker is evaluable, but the ANDed deviceModel
    // condition is not -- so simulating an Autopilot device surfaces this as an
    // Autopilot "+ conditions" opt-in (with the rule shown) rather than
    // auto-selecting it, the way a Group Tag "+ conditions" match works.
    id: "grp-autopilot-nocpc",
    displayName: "Windows - Autopilot Devices (excl. Cloud PC)",
    isDynamic: true,
    membershipRule:
      '(device.devicePhysicalIDs -any (_ -contains "[ZTDId]")) and (device.deviceModel -not -startsWith "Cloud PC")',
  },
  {
    // Combined rule: the Group Tag clause is evaluable, but the extra
    // deviceOSType condition is not -- so a tag match here is flagged
    // "+ conditions" (verify) rather than claimed outright.
    id: "grp-kiosk-corp",
    displayName: "Windows - Kiosk - Corporate (Win only)",
    isDynamic: true,
    membershipRule:
      '(device.devicePhysicalIds -any (_ -startsWith "[OrderID]:KIOSK")) and (device.deviceOSType -eq "Windows")',
  },
  { id: "grp-ap2-users", displayName: "Users - Autopilot Device Preparation" },
  { id: "grp-mac", displayName: "macOS - Laptops" },
  { id: "grp-ios", displayName: "iOS - Corporate" },
  { id: "grp-android", displayName: "Android - Enterprise" },
];

const policies: IntunePolicy[] = [
  // ============================ WINDOWS -- Open Intune Baseline (All Devices) ============================
  {
    id: "pol-oib-av-config",
    kind: "settingsCatalog",
    displayName: "Win - OIB - ES - Defender Antivirus - D - AV Configuration - v3.3",
    platform: "windows",
    assignedGroupIds: [ALL_DEVICES],
    excludedGroupIds: [],
    // Exclude filter: the baseline applies by default; selecting "Corporate-Owned"
    // in the simulator drops it (exclude wins), so the filter interaction is visible.
    assignmentFilters: [{ groupId: ALL_DEVICES, filterId: "flt-corp-owned", filterType: "exclude" }],
    settings: [
      s(
        "device_vendor_msft_policy_config_defender_allowrealtimemonitoring",
        "Defender",
        "Allow Realtime Monitoring",
        "Allowed"
      ),
      s(
        "device_vendor_msft_policy_config_defender_allowcloudprotection",
        "Defender",
        "Allow Cloud Protection",
        "Allowed"
      ),
      s(
        "device_vendor_msft_policy_config_defender_allowbehaviormonitoring",
        "Defender",
        "Allow Behavior Monitoring",
        "Allowed"
      ),
      s("device_vendor_msft_policy_config_defender_cloudblocklevel", "Defender", "Cloud Block Level", "High"),
      s("device_vendor_msft_policy_config_defender_cloudextendedtimeout", "Defender", "Cloud Extended Timeout", "50"),
      s("device_vendor_msft_policy_config_defender_avgcpuloadfactor", "Defender", "Avg CPU Load Factor", "50"),
      s(
        "device_vendor_msft_policy_config_defender_allowarchivescanning",
        "Defender",
        "Allow Archive Scanning",
        "Allowed"
      ),
      s(
        "device_vendor_msft_policy_config_defender_allowfullscanremovabledrivescanning",
        "Defender",
        "Allow Full Scan Removable Drive Scanning",
        "Allowed"
      ),
      s(
        "device_vendor_msft_policy_config_defender_allowscanningnetworkfiles",
        "Defender",
        "Allow Scanning Network Files",
        "Allowed"
      ),
      s("device_vendor_msft_policy_config_defender_allowemailscanning", "Defender", "Allow Email Scanning", "Allowed"),
    ],
  },
  {
    id: "pol-oib-av-security-exp",
    kind: "settingsCatalog",
    displayName: "Win - OIB - ES - Defender Antivirus - D - Security Experience - v3.3",
    platform: "windows",
    assignedGroupIds: [ALL_DEVICES],
    excludedGroupIds: [],
    assignmentFilters: [],
    settings: [
      s(
        "vendor_msft_defender_configuration_tamperprotection_options",
        "Windows Security Experience",
        "Tamper Protection",
        "On"
      ),
      s(
        "device_vendor_msft_policy_config_windowsdefendersecuritycenter_hidewindowssecuritynotificationareacontrol",
        "Windows Security Experience",
        "Hide Windows Security Notification Area Control",
        "Disabled"
      ),
      s(
        "device_vendor_msft_policy_config_windowsdefendersecuritycenter_disableenhancednotifications",
        "Windows Security Experience",
        "Disable Enhanced Notifications",
        "Disabled"
      ),
    ],
  },
  {
    id: "pol-oib-av-additional",
    kind: "settingsCatalog",
    displayName: "Win - OIB - SC - Defender Antivirus - D - Additional Configuration - v3.8",
    platform: "windows",
    assignedGroupIds: [ALL_DEVICES],
    excludedGroupIds: [],
    assignmentFilters: [],
    settings: [
      s(
        "device_vendor_msft_defender_configuration_enablefilehashcomputation",
        "Defender",
        "Enable File Hash Computation",
        "Enabled"
      ),
      s(
        "device_vendor_msft_defender_configuration_hideexclusionsfromlocaladmins",
        "Defender",
        "Hide Exclusions From Local Admins",
        "Enabled"
      ),
      s(
        "device_vendor_msft_defender_configuration_hideexclusionsfromlocalusers",
        "Defender",
        "Hide Exclusions From Local Users",
        "Enabled"
      ),
      s(
        "device_vendor_msft_defender_configuration_enableconvertwarntoblock",
        "Defender",
        "Enable Convert Warn To Block",
        "Enabled"
      ),
    ],
  },
  {
    id: "pol-oib-asr",
    kind: "settingsCatalog",
    displayName: "Win - OIB - ES - Attack Surface Reduction - D - ASR Rules (Audit Mode) - v3.1",
    platform: "windows",
    assignedGroupIds: [ALL_DEVICES],
    excludedGroupIds: [],
    assignmentFilters: [],
    settings: [
      s("defender.asrrules", "Defender", "Attack Surface Reduction Rules", "Configured"),
      s(
        "device_vendor_msft_policy_config_defender_enablecontrolledfolderaccess",
        "Defender",
        "Enable Controlled Folder Access",
        "Audit Mode"
      ),
    ],
  },
  {
    id: "pol-oib-bitlocker",
    kind: "settingsCatalog",
    displayName: "Win - OIB - ES - Encryption - D - BitLocker (OS Disk) - v3.7",
    platform: "windows",
    assignedGroupIds: [ALL_DEVICES],
    excludedGroupIds: [],
    assignmentFilters: [],
    settings: [
      s("device_vendor_msft_bitlocker_requiredeviceencryption", "BitLocker", "Require Device Encryption", "Enabled"),
      s(
        "device_vendor_msft_bitlocker_systemdrivesencryptiontype",
        "Operating System Drives",
        "Enforce drive encryption type on operating system drives",
        "Enabled"
      ),
      s(
        "device_vendor_msft_bitlocker_systemdrivesrequirestartupauthentication",
        "Operating System Drives",
        "Require additional authentication at startup",
        "Enabled"
      ),
      s(
        "device_vendor_msft_bitlocker_encryptionmethodbydrivetype",
        "BitLocker Drive Encryption",
        "Choose drive encryption method and cipher strength (Windows 10 [Version 1511] and later)",
        "Enabled"
      ),
      s(
        "device_vendor_msft_bitlocker_configurerecoverypasswordrotation",
        "BitLocker",
        "Configure Recovery Password Rotation",
        "Refresh on for Entra ID-joined devices"
      ),
      s(
        "device_vendor_msft_bitlocker_systemdrivesdisallowstandarduserscanchangepin",
        "Operating System Drives",
        "Disallow standard users from changing the PIN or password",
        "Enabled"
      ),
    ],
  },
  {
    id: "pol-oib-firewall",
    kind: "settingsCatalog",
    displayName: "Win - OIB - ES - Windows Firewall - D - Firewall Configuration - v3.1",
    platform: "windows",
    assignedGroupIds: [ALL_DEVICES],
    excludedGroupIds: [],
    assignmentFilters: [],
    settings: [
      s(
        "vendor_msft_firewall_mdmstore_domainprofile_enablefirewall",
        "Firewall",
        "Enable Domain Network Firewall",
        "True"
      ),
      s(
        "vendor_msft_firewall_mdmstore_privateprofile_enablefirewall",
        "Firewall",
        "Enable Private Network Firewall",
        "True"
      ),
      s(
        "vendor_msft_firewall_mdmstore_publicprofile_enablefirewall",
        "Firewall",
        "Enable Public Network Firewall",
        "True"
      ),
      s("vendor_msft_firewall_mdmstore_global_disablestatefulftp", "Firewall", "Disable Stateful Ftp", "True"),
      s(
        "device_vendor_msft_policy_config_audit_objectaccess_auditfilteringplatformconnection",
        "Auditing",
        "Object Access Audit Filtering Platform Connection",
        "Failure"
      ),
    ],
  },
  {
    id: "pol-oib-whfb",
    kind: "settingsCatalog",
    displayName: "Win - OIB - ES - Windows Hello for Business - D - WHfB Configuration - v3.2",
    platform: "windows",
    assignedGroupIds: [ALL_DEVICES],
    excludedGroupIds: [],
    assignmentFilters: [],
    settings: [
      s(
        "device_vendor_msft_passportforwork_biometrics_facialfeaturesuseenhancedantispoofing",
        "Windows Hello For Business",
        "Facial Features Use Enhanced Anti Spoofing",
        "Enabled"
      ),
      s("whfb.devicescoped", "Windows Hello For Business", "Device-scoped settings", "Not configured"),
    ],
  },
  {
    id: "pol-oib-hardening",
    kind: "settingsCatalog",
    displayName: "Win - OIB - SC - Device Security - D - Security Hardening - v3.7",
    platform: "windows",
    assignedGroupIds: [ALL_DEVICES],
    excludedGroupIds: [],
    assignmentFilters: [],
    settings: [
      s(
        "device_vendor_msft_policy_config_mssecurityguide_configuresmbv1clientdriver",
        "MS Security Guide",
        "Configure SMB v1 client driver",
        "Enabled"
      ),
      s(
        "device_vendor_msft_policy_config_mssecurityguide_configuresmbv1server",
        "MS Security Guide",
        "Configure SMB v1 server",
        "Disabled"
      ),
      s(
        "device_vendor_msft_policy_config_windowspowershell_turnonpowershellscriptblocklogging",
        "Windows PowerShell",
        "Turn on PowerShell Script Block Logging",
        "Enabled"
      ),
      s(
        "device_vendor_msft_policy_config_remotemanagement_allowbasicauthentication_client",
        "WinRM Client",
        "Allow Basic authentication",
        "Disabled"
      ),
      s(
        "device_vendor_msft_policy_config_remotemanagement_allowbasicauthentication_service",
        "WinRM Service",
        "Allow Basic authentication",
        "Disabled"
      ),
      s(
        "device_vendor_msft_policy_config_autoplay_turnoffautoplay",
        "AutoPlay Policies",
        "Turn off Autoplay",
        "Enabled"
      ),
      s(
        "device_vendor_msft_policy_config_admx_windowsexplorer_enablesmartscreen",
        "File Explorer",
        "Configure Windows Defender SmartScreen",
        "Enabled"
      ),
      s(
        "device_vendor_msft_policy_config_internetexplorer_disableinternetexplorerapp_v2",
        "Internet Explorer",
        "Disable Internet Explorer 11 as a standalone browser",
        "Enabled"
      ),
      s(
        "device_vendor_msft_policy_config_admx_credssp_allowencryptionoracle",
        "Credentials Delegation",
        "Encryption Oracle Remediation",
        "Enabled"
      ),
      s(
        "device_vendor_msft_policy_config_admx_sharing_disablehomegroup",
        "HomeGroup",
        "Prevent the computer from joining a homegroup",
        "Enabled"
      ),
      s(
        "device_vendor_msft_policy_config_connectivity_allowphonepclinking",
        "Connectivity",
        "Allow Phone PC Linking",
        "Block"
      ),
      s(
        "device_vendor_msft_policy_config_remoteassistance_solicitedremoteassistance",
        "Remote Assistance",
        "Configure Solicited Remote Assistance",
        "Disabled"
      ),
    ],
  },
  {
    id: "pol-oib-edge-security",
    kind: "settingsCatalog",
    displayName: "Win - OIB - SC - Microsoft Edge - D - Security - v3.8",
    platform: "windows",
    assignedGroupIds: [ALL_DEVICES],
    excludedGroupIds: [],
    assignmentFilters: [],
    settings: [
      s(
        "device_vendor_msft_policy_config_microsoft_edgeupdates.2~policy~microsoft_edge_downloadrestrictions",
        "Microsoft Edge",
        "Allow download restrictions",
        "Enabled"
      ),
      s(
        "device_vendor_msft_policy_config_microsoft_edge~policy~microsoft_edge_importsavedpasswords",
        "Microsoft Edge",
        "Allow importing of saved passwords",
        "Disabled"
      ),
      s(
        "device_vendor_msft_policy_config_microsoft_edge~policy~microsoft_edge_importpaymentinfo",
        "Microsoft Edge",
        "Allow importing of payment info",
        "Disabled"
      ),
      s(
        "device_vendor_msft_policy_config_microsoft_edgev78diff~policy~microsoft_edge_adssettingforintrusiveadssites",
        "Microsoft Edge",
        "Ads setting for sites with intrusive ads",
        "Enabled"
      ),
      s(
        "device_vendor_msft_policy_config_microsoft_edgev80diff~policy~microsoft_edge_personalizationreportingenabled",
        "Microsoft Edge",
        "Allow personalization of ads, search and news by sending browsing history to Microsoft",
        "Disabled"
      ),
      s(
        "device_vendor_msft_policy_config_microsoft_edgev92~policy~microsoft_edge_internetexplorerintegrationreloadiniemodeallowed",
        "Microsoft Edge",
        "Allow unconfigured sites to be reloaded in Internet Explorer mode",
        "Disabled"
      ),
    ],
  },
  {
    id: "pol-oib-office-security",
    kind: "settingsCatalog",
    displayName: "Win - OIB - SC - Microsoft Office - D - Security - v3.6",
    platform: "windows",
    assignedGroupIds: [ALL_DEVICES],
    excludedGroupIds: [],
    assignmentFilters: [],
    settings: [
      s(
        "device_vendor_msft_policy_config_secguidev22h2~policy~cat_secguide_pol_secguide_a001_block_flash",
        "MS Security Guide",
        "Block Flash activation in Office documents",
        "Enabled"
      ),
      s(
        "device_vendor_msft_policy_config_secguidev22h2~policy~cat_secguide_pol_secguide_legacy_jscript",
        "MS Security Guide",
        "Restrict legacy JScript execution for Office",
        "Enabled"
      ),
      s(
        "device_vendor_msft_policy_config_office16v2~policy~l_microsoftofficemachine~l_securitysettingsmachine~l_iesecurity_l_addonmanagement",
        "IE Security",
        "Add-on Management",
        "Enabled"
      ),
      s(
        "device_vendor_msft_policy_config_office16v2~policy~l_microsoftofficemachine~l_securitysettingsmachine~l_iesecurity_l_consistentmimehandling",
        "IE Security",
        "Consistent Mime Handling",
        "Enabled"
      ),
      s(
        "device_vendor_msft_policy_config_office16v2~policy~l_microsoftofficemachine~l_securitysettingsmachine~l_iesecurity_l_localmachinezonelockdownsecurity",
        "IE Security",
        "Local Machine Zone Lockdown Security",
        "Enabled"
      ),
    ],
  },
  {
    id: "pol-oib-timezone",
    kind: "settingsCatalog",
    displayName: "Win - OIB - SC - Device Security - D - Timezone - v3.4",
    platform: "windows",
    assignedGroupIds: [ALL_DEVICES],
    excludedGroupIds: [],
    assignmentFilters: [],
    settings: [
      s(
        "device_vendor_msft_policy_config_admx_w32time_w32time_policy_configure_ntpclient",
        "Time Providers",
        "Configure Windows NTP Client",
        "Enabled"
      ),
      s(
        "device_vendor_msft_policy_config_admx_w32time_w32time_policy_enable_ntpclient",
        "Time Providers",
        "Enable Windows NTP Client",
        "Enabled"
      ),
    ],
  },
  {
    id: "pol-oib-loginlock",
    kind: "settingsCatalog",
    displayName: "Win - OIB - SC - Device Security - D - Login and Lock Screen - v3.8",
    platform: "windows",
    assignedGroupIds: [ALL_DEVICES],
    excludedGroupIds: [],
    assignmentFilters: [],
    settings: [
      s(
        "device_vendor_msft_policy_config_abovelock_allowcortanaabovelock",
        "Above Lock",
        "Allow Cortana Above Lock",
        "Block"
      ),
      s(
        "device_vendor_msft_policy_config_devicelock_preventenablinglockscreencamera",
        "Personalization",
        "Prevent enabling lock screen camera",
        "Enabled"
      ),
      s(
        "device_vendor_msft_policy_config_devicelock_preventlockscreenslideshow",
        "Personalization",
        "Prevent enabling lock screen slide show",
        "Enabled"
      ),
      s(
        "device_vendor_msft_policy_config_windowslogon_disablelockscreenappnotifications",
        "Logon",
        "Turn off app notifications on the lock screen",
        "Enabled"
      ),
    ],
  },
  {
    id: "pol-oib-delivery-opt",
    kind: "settingsCatalog",
    displayName: "Win - OIB - SC - Windows Update for Business - D - Delivery Optimisation - v3.0",
    platform: "windows",
    assignedGroupIds: [ALL_DEVICES],
    excludedGroupIds: [],
    assignmentFilters: [],
    settings: [
      s(
        "device_vendor_msft_policy_config_deliveryoptimization_dodownloadmode",
        "Delivery Optimization",
        "DO Download Mode",
        "HTTP blended with peering behind the same NAT"
      ),
      s(
        "device_vendor_msft_policy_config_deliveryoptimization_dorestrictpeerselectionby",
        "Delivery Optimization",
        "DO Restrict Peer Selection By",
        "Local discovery (DNS-SD)"
      ),
      s(
        "device_vendor_msft_policy_config_deliveryoptimization_dominbatterypercentageallowedtoupload",
        "Delivery Optimization",
        "DO Min Battery Percentage Allowed To Upload",
        "40"
      ),
      s(
        "device_vendor_msft_policy_config_deliveryoptimization_dogroupidsource",
        "Delivery Optimization",
        "DO Group Id Source",
        "Entra ID Tenant ID"
      ),
      s(
        "device_vendor_msft_policy_config_deliveryoptimization_domaxcachesize",
        "Delivery Optimization",
        "DO Max Cache Size",
        "20"
      ),
    ],
  },

  // ---- Defender AV update rings: Production to All Devices (minus Pilot), Pilot to the pilot ring ----
  {
    id: "pol-oib-defender-ring3",
    kind: "settingsCatalog",
    displayName: "Win - OIB - ES - Defender Antivirus Updates - Ring 3 - Production - v3.4",
    platform: "windows",
    assignedGroupIds: [ALL_DEVICES],
    // Pilot devices are carved out of Production -> exclude-wins demo.
    excludedGroupIds: ["grp-ring-pilot"],
    assignmentFilters: [],
    settings: [
      s(
        "device_vendor_msft_defender_configuration_engineupdateschannel",
        "Defender Update controls",
        "Engine Updates Channel",
        "Current Channel (Broad)"
      ),
      s(
        "device_vendor_msft_defender_configuration_platformupdateschannel",
        "Defender Update controls",
        "Platform Updates Channel",
        "Current Channel (Broad)"
      ),
      s(
        "device_vendor_msft_defender_configuration_securityintelligenceupdateschannel",
        "Defender Update controls",
        "Security Intelligence Updates Channel",
        "Current"
      ),
    ],
  },
  {
    id: "pol-oib-defender-ring1",
    kind: "settingsCatalog",
    displayName: "Win - OIB - ES - Defender Antivirus Updates - Ring 1 - Pilot - v3.4",
    platform: "windows",
    assignedGroupIds: ["grp-ring-pilot"],
    excludedGroupIds: [],
    assignmentFilters: [],
    settings: [
      s(
        "device_vendor_msft_defender_configuration_engineupdateschannel",
        "Defender Update controls",
        "Engine Updates Channel",
        "Current Channel (Preview)"
      ),
      s(
        "device_vendor_msft_defender_configuration_platformupdateschannel",
        "Defender Update controls",
        "Platform Updates Channel",
        "Current Channel (Preview)"
      ),
      s(
        "device_vendor_msft_defender_configuration_securityintelligenceupdateschannel",
        "Defender Update controls",
        "Security Intelligence Updates Channel",
        "Not configured"
      ),
    ],
  },

  // ---- Windows feature updates: two profiles reaching the same device ----
  // The case that motivated LayeredSetting. Both reach a corporate device (one
  // via All Devices, one via the pilot ring), and they name different versions.
  // That is NOT a conflict: Windows Update evaluates every applicable policy and
  // offers the LATEST applicable version, so the tool reports it as layered,
  // names the rule, and lists both versions without picking one.
  //
  // Their settingIds and `resolution` are exactly what the real normalizer
  // produces for a `windowsFeatureUpdateProfile` (see resolutionRuleFor), so the
  // invariant suite exercises the layered path over the demo tenant rather than
  // only over hand-built fixtures.
  {
    id: "pol-win-featureupdate-23h2",
    kind: "deviceConfiguration",
    displayName: "Win - Feature Update - Windows 11 23H2 - Production",
    platform: "windows",
    assignedGroupIds: [ALL_DEVICES],
    excludedGroupIds: [],
    assignmentFilters: [],
    settings: [
      {
        settingId: "windowsFeatureUpdateProfile:featureUpdateVersion",
        cspArea: "Windows Feature Update Profile",
        displayName: "Feature Update Version",
        value: "Windows 11, version 23H2",
        resolution: "latest-version-wins",
      },
    ],
  },
  {
    id: "pol-win-featureupdate-24h2",
    kind: "deviceConfiguration",
    displayName: "Win - Feature Update - Windows 11 24H2 - Pilot",
    platform: "windows",
    assignedGroupIds: ["grp-ring-pilot"],
    excludedGroupIds: [],
    assignmentFilters: [],
    settings: [
      {
        settingId: "windowsFeatureUpdateProfile:featureUpdateVersion",
        cspArea: "Windows Feature Update Profile",
        displayName: "Feature Update Version",
        value: "Windows 11, version 24H2",
        resolution: "latest-version-wins",
      },
    ],
  },

  // ---- Compliance (OIB assigns these to users -> All Users virtual scope) ----
  {
    id: "pol-oib-compliance-devhealth",
    kind: "compliancePolicy",
    displayName: "Win - OIB - Compliance - U - Device Health - v3.1",
    platform: "windows",
    assignedGroupIds: [ALL_USERS],
    excludedGroupIds: [],
    assignmentFilters: [],
    settings: [
      s("windows10CompliancePolicy:bitLockerEnabled", "Compliance", "Require BitLocker", "Require"),
      s(
        "windows10CompliancePolicy:secureBootEnabled",
        "Compliance",
        "Require Secure Boot to be enabled on the device",
        "Require"
      ),
      s("windows10CompliancePolicy:codeIntegrityEnabled", "Compliance", "Require code integrity", "Require"),
    ],
  },
  {
    id: "pol-oib-compliance-devsec",
    kind: "compliancePolicy",
    displayName: "Win - OIB - Compliance - U - Device Security - v3.1",
    platform: "windows",
    assignedGroupIds: [ALL_USERS],
    excludedGroupIds: [],
    assignmentFilters: [],
    settings: [
      s("windows10CompliancePolicy:activeFirewallRequired", "Compliance", "Firewall", "Require"),
      s("windows10CompliancePolicy:antivirusRequired", "Compliance", "Antivirus", "Require"),
      s("windows10CompliancePolicy:antiSpywareRequired", "Compliance", "Antispyware", "Require"),
      s(
        "windows10CompliancePolicy:rtpEnabled",
        "Compliance",
        "Microsoft Defender Antimalware real-time protection",
        "Require"
      ),
    ],
  },

  // ---- Legacy Endpoint Security (deviceManagement/intents template model) ----
  // Still present in many tenants; namespaced `endpointSecurity:` like the real
  // normalizer, and shown as "(Legacy)" in the UI.
  {
    id: "pol-es-bitlocker-legacy",
    kind: "endpointSecurity",
    displayName: "Windows - BitLocker (Legacy Disk Encryption Intent)",
    platform: "windows",
    assignedGroupIds: [ALL_DEVICES],
    excludedGroupIds: [],
    assignmentFilters: [],
    settings: [
      s("endpointSecurity:bitlocker_requireEncryption", "BitLocker", "Require Device Encryption", "Enabled"),
      s(
        "endpointSecurity:bitlocker_encryptionMethod",
        "BitLocker",
        "Encryption Method For Operating System Drives",
        "XTS-AES 256-bit"
      ),
    ],
  },
  {
    id: "pol-es-defender-av-legacy",
    kind: "endpointSecurity",
    displayName: "Windows - Microsoft Defender Antivirus (Legacy Intent)",
    platform: "windows",
    assignedGroupIds: ["grp-corp-win"],
    excludedGroupIds: [],
    assignmentFilters: [],
    settings: [
      s(
        "endpointSecurity:defenderav_allowRealtimeMonitoring",
        "Microsoft Defender Antivirus",
        "Allow Realtime Monitoring",
        "Enabled"
      ),
      s("endpointSecurity:defenderav_cloudBlockLevel", "Microsoft Defender Antivirus", "Cloud Block Level", "High"),
    ],
  },

  // ---- Authored CORP layer on top of OIB (real settings, alternative real values) ----
  {
    id: "pol-corp-defender-override",
    kind: "settingsCatalog",
    displayName: "CORP - Defender - Cloud Protection Tuning",
    platform: "windows",
    description: "Corporate override layered on the OIB baseline for managed corporate devices.",
    assignedGroupIds: ["grp-corp-win"],
    excludedGroupIds: [],
    assignmentFilters: [],
    settings: [
      // CONFLICT with OIB AV Configuration (High vs Zero tolerance) on the same setting.
      s(
        "device_vendor_msft_policy_config_defender_cloudblocklevel",
        "Defender",
        "Cloud Block Level",
        "Zero tolerance blocking level"
      ),
      // OVERLAP with OIB AV Configuration (same value, same setting).
      s(
        "device_vendor_msft_policy_config_defender_allowrealtimemonitoring",
        "Defender",
        "Allow Realtime Monitoring",
        "Allowed"
      ),
    ],
  },
  {
    id: "pol-corp-vpn",
    kind: "settingsCatalog",
    displayName: "CORP - Always On VPN",
    platform: "windows",
    description: "Device Tunnel VPN, scoped to VPN-eligible devices by an include filter.",
    assignedGroupIds: [ALL_DEVICES],
    excludedGroupIds: [],
    // Include filter: applies ONLY to devices that match "VPN-Eligible Devices".
    // A default device does NOT get it until the filter is selected in the simulator.
    assignmentFilters: [{ groupId: ALL_DEVICES, filterId: "flt-vpn-eligible", filterType: "include" }],
    settings: [
      s("vpn.alwayson", "VPN", "Always On", "Enabled"),
      s("vpn.devicetunnel", "VPN", "Device Tunnel", "Enabled"),
    ],
  },
  {
    id: "pol-corp-kiosk",
    kind: "deviceConfiguration",
    displayName: "CORP - Kiosk Lockdown (Single App)",
    platform: "windows",
    assignedGroupIds: ["grp-kiosk"],
    excludedGroupIds: [],
    assignmentFilters: [],
    settings: [
      s("kiosk.mode", "Kiosk", "Kiosk mode", "Single app, full-screen"),
      s("kiosk.autologon", "Kiosk", "User logon type", "Auto logon"),
    ],
  },
  {
    id: "pol-corp-kiosk-branding",
    kind: "settingsCatalog",
    displayName: "CORP - Kiosk Branding",
    platform: "windows",
    assignedGroupIds: ["grp-kiosk-corp"],
    excludedGroupIds: [],
    assignmentFilters: [],
    settings: [s("kiosk.branding.logo", "Kiosk", "Custom lock-screen logo", "Enabled")],
  },
  {
    id: "pol-corp-sharedpc",
    kind: "settingsCatalog",
    displayName: "CORP - Shared PC Mode",
    platform: "windows",
    assignedGroupIds: ["grp-kiosk-multi"],
    // The group was deleted and the exclusion left behind -> a ghost reference.
    excludedGroupIds: [DEMO_GHOST_GROUP_ID],
    assignmentFilters: [],
    settings: [
      s("sharedpc.enablesharedpcmode", "Shared PC", "Enable Shared PC Mode", "True"),
      s("sharedpc.accountmanagement", "Shared PC", "Enable Account Management", "True"),
    ],
  },
  {
    // Targets the "excl. Cloud PC" Autopilot group so it carries a policy and thus
    // appears in the picker -- letting the demo show the Autopilot "+ conditions"
    // surfacing when the Autopilot device toggle is on.
    id: "pol-corp-autopilot-hardening",
    kind: "settingsCatalog",
    displayName: "CORP - Autopilot Device Hardening",
    platform: "windows",
    assignedGroupIds: ["grp-autopilot-nocpc"],
    excludedGroupIds: [],
    assignmentFilters: [],
    settings: [
      s("dmaguard.deviceenumerationpolicy", "Endpoint Security", "DMA guard — device enumeration", "Block all"),
      s(
        "localsecurityauthority.configurelsaprotectedmode",
        "Endpoint Security",
        "LSA protected mode",
        "Enabled with UEFI lock"
      ),
    ],
  },
  {
    // A legacy device-configuration TEMPLATE (Microsoft recommends migrating these
    // to the Settings Catalog) -> shows the "Legacy template" flag. Its settings
    // key on the windows10GeneralConfiguration schema, which deliberately does NOT
    // cross-match the equivalent Settings Catalog CSPs -- the cross-model gap.
    id: "pol-win-device-restrictions-template",
    kind: "deviceConfiguration",
    displayName: "Windows - Device Restrictions (Template)",
    platform: "windows",
    legacyTemplate: true,
    assignedGroupIds: [ALL_DEVICES],
    excludedGroupIds: [],
    assignmentFilters: [],
    settings: [
      // Carries a canonical cspNode -> cross-detects against the Settings Catalog
      // "Allow Microsoft Account Connection" below (the classic migration overlap).
      {
        settingId: "windows10GeneralConfiguration:microsoftAccountBlocked",
        cspArea: "Windows10 General Configuration",
        displayName: "Microsoft Account Blocked",
        value: "true",
        cspNode: "accounts/allowmicrosoftaccountconnection",
        cspNodeValue: "Block",
      },
      s(
        "windows10GeneralConfiguration:settingsBlockGamingPage",
        "Windows10 General Configuration",
        "Settings Block Gaming Page",
        "true"
      ),
      s(
        "windows10GeneralConfiguration:windowsSpotlightBlocked",
        "Windows10 General Configuration",
        "Windows Spotlight Blocked",
        "true"
      ),
    ],
  },
  {
    // Modern Settings Catalog equivalent of the template's "Microsoft Account
    // Blocked" -> same CSP, different model -> a cross-model overlap the per-model
    // detection can't see. Mirrors the real migration-era duplication.
    id: "pol-oib-accounts",
    kind: "settingsCatalog",
    displayName: "Win - OIB - SC - Microsoft Accounts - D - Configuration - v3.2",
    platform: "windows",
    assignedGroupIds: [ALL_DEVICES],
    excludedGroupIds: [],
    assignmentFilters: [],
    settings: [
      {
        settingId: "device_vendor_msft_policy_config_accounts_allowmicrosoftaccountconnection",
        cspArea: "Accounts",
        displayName: "Allow Microsoft Account Connection",
        value: "Block",
        cspPath: "./Device/Vendor/MSFT/Policy/Config/Accounts/AllowMicrosoftAccountConnection",
        cspNode: "accounts/allowmicrosoftaccountconnection",
        rawValue: "device_vendor_msft_policy_config_accounts_allowmicrosoftaccountconnection_0",
      },
    ],
  },

  // ---- Unassigned OIB policies -> Policy Waitlist ("what if I assigned this?") ----
  {
    id: "pol-oib-asr-l2-draft",
    kind: "settingsCatalog",
    displayName: "Win - OIB - ES - Attack Surface Reduction - D - ASR Rules (L2) - v3.7",
    platform: "windows",
    assignedGroupIds: [],
    excludedGroupIds: [],
    assignmentFilters: [],
    settings: [
      s("defender.asrrules.l2", "Defender", "Attack Surface Reduction Rules", "Configured"),
      s("defender.controlledfolderaccess.l2", "Defender", "Enable Controlled Folder Access", "Block"),
    ],
  },
  {
    id: "pol-oib-defender-ring2-draft",
    kind: "settingsCatalog",
    displayName: "Win - OIB - ES - Defender Antivirus Updates - Ring 2 - UAT - v3.4",
    platform: "windows",
    assignedGroupIds: [],
    excludedGroupIds: [],
    assignmentFilters: [],
    settings: [
      s(
        "device_vendor_msft_defender_configuration_engineupdateschannel",
        "Defender Update controls",
        "Engine Updates Channel",
        "Current Channel (Staged)"
      ),
      s(
        "device_vendor_msft_defender_configuration_platformupdateschannel",
        "Defender Update controls",
        "Platform Updates Channel",
        "Current Channel (Staged)"
      ),
      s(
        "device_vendor_msft_defender_configuration_securityintelligenceupdateschannel",
        "Defender Update controls",
        "Security Intelligence Updates Channel",
        "Current"
      ),
    ],
  },

  // ============================ ADMX-backed and Policy CSP naming ============================
  // These exist so demo mode exercises the area derivation rather than quoting
  // it. Every id and path below is a Microsoft identifier, so the areas they
  // produce here are the areas a real tenant produces.
  {
    id: "pol-corp-browser-edge",
    kind: "settingsCatalog",
    displayName: "Win - CORP - Browser - Edge - Relaunch and Updates",
    platform: "windows",
    assignedGroupIds: [ALL_DEVICES],
    excludedGroupIds: [],
    assignmentFilters: [],
    settings: [
      // Two ADMX namespaces, one product. Vendors ship a namespace per release
      // (`microsoft_edge`, `microsoft_edgev141`), and both must land in one
      // "Microsoft Edge" area -- not a vendor bucket called "Microsoft", and
      // not one area per release.
      sc(
        "device_vendor_msft_policy_config_microsoft_edge~policy~microsoft_edge_relaunchnotification",
        "./Device/Vendor/MSFT/Policy/Config/microsoft_edge~Policy~microsoft_edge/RelaunchNotification",
        "Notify a user that a browser relaunch or device restart is recommended or required",
        "Required"
      ),
      sc(
        "device_vendor_msft_policy_config_microsoft_edgev141~policy~microsoft_edge_relaunchfastifoutdated",
        "./Device/Vendor/MSFT/Policy/Config/microsoft_edgev141~Policy~microsoft_edge/RelaunchFastIfOutdated",
        "Relaunch fast if outdated",
        "Enabled"
      ),
      // The path spells the namespace as its vendor does, which the definition
      // id has flattened to lowercase -- "OneDriveNGSC", not "Onedrivengsc".
      sc(
        "device_vendor_msft_policy_config_onedrivengscv2~policy~onedrivengsc_blocktenantlist",
        "./Device/Vendor/MSFT/Policy/Config/OneDriveNGSCv2~Policy~OneDriveNGSC/BlockTenantList",
        "Block syncing OneDrive accounts for specific organizations",
        "Enabled"
      ),
      sc(
        "device_vendor_msft_policy_config_onedrivengscv2.updates~policy~onedrivengsc_kfmoptinnowizard",
        "./Device/Vendor/MSFT/Policy/Config/OneDriveNGSCv2.Updates~Policy~OneDriveNGSC/KFMOptInNoWizard",
        "Silently move Windows known folders to OneDrive",
        "Enabled"
      ),
    ],
  },
  {
    id: "pol-corp-device-controls",
    kind: "settingsCatalog",
    displayName: "Win - CORP - Device - Local Accounts and Store",
    platform: "windows",
    assignedGroupIds: [ALL_DEVICES],
    excludedGroupIds: [],
    assignmentFilters: [],
    settings: [
      // Plain Policy CSP areas. The id flattens the case away; the path keeps
      // it, so these read as words rather than as one run-on token.
      sc(
        "device_vendor_msft_policy_config_applicationmanagement_removedefaultmicrosofts",
        "./Device/Vendor/MSFT/Policy/Config/ApplicationManagement/RemoveDefaultMicrosoftStorePackages",
        "Remove default Microsoft Store packages",
        "Enabled"
      ),
      sc(
        "device_vendor_msft_policy_config_localusersandgroups_configure",
        "./Device/Vendor/MSFT/Policy/Config/LocalUsersAndGroups/Configure",
        "Configure local users and groups",
        "Configured"
      ),
      sc(
        "vendor_msft_sharedpc_enablesharedpcmode",
        "./Vendor/MSFT/SharedPC/EnableSharedPCMode",
        "Enable Shared PC mode",
        "Disabled"
      ),
      sc(
        "device_vendor_msft_laps_policies_backupdirectory",
        "./Device/Vendor/MSFT/LAPS/Policies/BackupDirectory",
        "Backup directory",
        "Microsoft Entra ID"
      ),
      // The path has no area segment where one normally sits -- `Policy` with
      // no `Config` after it -- so the derivation declines and the id's name is
      // kept. "Winre", not an area called "Policy".
      sc(
        "device_vendor_msft_policy_config_winre_enablewinre",
        "./Device/Vendor/MSFT/Policy/OpenExtensibilitySettings/IntunePolicyAdaptor/Device_Vendor_MSFT_Policy_Config_WinRE_EnableWinRE",
        "Enable Windows Recovery Environment",
        "Enabled"
      ),
    ],
  },
  {
    id: "pol-corp-chrome-update",
    kind: "adminTemplate",
    displayName: "Win - CORP - Browser - Chrome - Update Policy",
    platform: "windows",
    assignedGroupIds: [ALL_DEVICES],
    excludedGroupIds: [],
    assignmentFilters: [],
    settings: [
      // Written out rather than derived, deliberately: an Administrative
      // Template's area comes from Graph's categoryPath, or from its category
      // id where Graph leaves that null, and both of those live in
      // packages/graph -- which demo mode never calls. These are the strings
      // that pipeline produces for an uploaded Chrome ADMX, including the case
      // where only the category name is recoverable and no path is.
      s(
        "adminTemplate:demo-chrome-relaunch-notification",
        "ADMX (Imported) Google Chrome",
        "Notify a user that a browser relaunch is recommended or required",
        "Enabled"
      ),
      s(
        "adminTemplate:demo-chrome-target-channel",
        "ADMX (Imported) Google\\Google Update\\Applications\\Google Chrome",
        "Target Channel override",
        "Enabled"
      ),
    ],
  },

  // ============================ macOS -- Open Intune Baseline (macOS v1.0) ============================
  {
    id: "pol-mac-oib-filevault",
    kind: "settingsCatalog",
    displayName: "MacOS - OIB - Disk Encryption - D - FileVault - v1.0",
    platform: "macos",
    assignedGroupIds: ["grp-mac"],
    excludedGroupIds: [],
    assignmentFilters: [],
    settings: [
      s("mac.filevault.enable", "FileVault", "Enable FileVault", "Enabled"),
      s("mac.filevault.escrow", "FileVault", "Escrow recovery key to MDM", "Enabled"),
      s("mac.filevault.deferforcelogout", "FileVault", "Defer enablement until logout", "Enabled"),
    ],
  },
  {
    id: "pol-mac-oib-gatekeeper",
    kind: "settingsCatalog",
    displayName: "MacOS - OIB - Firewall - D - Gatekeeper - v1.0",
    platform: "macos",
    assignedGroupIds: ["grp-mac"],
    excludedGroupIds: [],
    assignmentFilters: [],
    settings: [
      s("mac.firewall.enable", "Firewall", "Enable Firewall", "Enabled"),
      s("mac.firewall.stealth", "Firewall", "Enable stealth mode", "Enabled"),
      s(
        "mac.gatekeeper.allowedsources",
        "Gatekeeper",
        "Allowed app sources",
        "Mac App Store and identified developers"
      ),
    ],
  },
  {
    id: "pol-mac-oib-updates",
    kind: "settingsCatalog",
    displayName: "MacOS - OIB - Updates - D - Update Configuration - v1.0",
    platform: "macos",
    assignedGroupIds: ["grp-mac"],
    excludedGroupIds: [],
    assignmentFilters: [],
    settings: [
      s("mac.update.autoinstallos", "Software Update", "Automatically install macOS updates", "Enabled"),
      s("mac.update.autoinstallapp", "Software Update", "Automatically install app updates", "Enabled"),
      s("mac.update.securityresponses", "Software Update", "Install security responses and system files", "Enabled"),
    ],
  },
  {
    id: "pol-mac-oib-compliance",
    kind: "compliancePolicy",
    displayName: "MacOS - OIB - Compliance - Device Security - v1.0",
    platform: "macos",
    assignedGroupIds: ["grp-mac"],
    excludedGroupIds: [],
    assignmentFilters: [],
    settings: [
      s("mac.compliance.filevault", "Compliance", "Require FileVault", "Require"),
      s("mac.compliance.firewall", "Compliance", "Require the firewall", "Require"),
      s("mac.compliance.sip", "Compliance", "Require System Integrity Protection", "Require"),
    ],
  },

  // ============================ iOS / Android (real Intune settings) ============================
  {
    id: "pol-ios-restrictions",
    kind: "deviceConfiguration",
    displayName: "iOS - Device Restrictions",
    platform: "ios",
    assignedGroupIds: ["grp-ios"],
    excludedGroupIds: [],
    assignmentFilters: [],
    settings: [
      s("ios.blockappstore", "Restrictions", "Block App Store", "Blocked"),
      s("ios.blockuntrustedtls", "Restrictions", "Block untrusted TLS certificates", "Blocked"),
    ],
  },
  {
    id: "pol-ios-compliance",
    kind: "compliancePolicy",
    displayName: "iOS - Compliance Policy",
    platform: "ios",
    assignedGroupIds: ["grp-ios"],
    excludedGroupIds: [],
    assignmentFilters: [],
    settings: [
      s("ios.compliance.passcode", "Compliance", "Require a password to unlock mobile devices", "Require"),
      s("ios.compliance.jailbroken", "Compliance", "Jailbroken devices", "Block"),
      s("ios.compliance.passcodetype", "Compliance", "Required password type", "Alphanumeric"),
    ],
  },
  {
    id: "pol-android-compliance",
    kind: "compliancePolicy",
    displayName: "Android - Compliance Policy",
    platform: "android",
    assignedGroupIds: ["grp-android"],
    excludedGroupIds: [],
    assignmentFilters: [],
    settings: [
      s(
        "android.compliance.playprotect",
        "Compliance",
        "Require the device to be at or under the Device Threat Level",
        "Require"
      ),
      s("android.compliance.rooted", "Compliance", "Rooted devices", "Block"),
      s("android.compliance.encryption", "Compliance", "Require encryption of data storage on device", "Require"),
    ],
  },
  {
    id: "pol-android-restrictions",
    kind: "deviceConfiguration",
    displayName: "Android - Work Profile Restrictions",
    platform: "android",
    assignedGroupIds: ["grp-android"],
    excludedGroupIds: [],
    assignmentFilters: [],
    settings: [
      s("android.restrict.screencapture", "Work Profile", "Screen capture", "Block"),
      s(
        "android.restrict.crossprofilecopy",
        "Work Profile",
        "Copy and paste between work and personal profiles",
        "Block"
      ),
    ],
  },
];

// Apps. Authored, like the assignment layer: there is no community baseline of
// app assignments to quote, so these are ordinary, recognisable titles arranged
// to produce each thing the Apps view reports exactly once or twice --
//   * an install + uninstall conflict   (Legacy VPN Client: Required for the
//                                        corporate group, Uninstall for All Devices)
//   * a redundant Available             (Notepad++: Required AND Available)
//   * one intent through two groups     (Microsoft Teams)
//   * the same product as two apps      (Adobe Acrobat Reader: Store + Win32)
//   * ... with opposing intents         (7-Zip: catalog app installs, an old
//                                        Win32 package uninstalls)
//   * a line-of-business .msi           (Contoso ERP Client), beside Win32 apps
//   * an include filter that carves out (GlobalProtect, VPN-Eligible only)
//   * every detection method            (file, registry, MSI code, script, Store)
// The type, family and platform are derived from the Graph type name by the
// same functions a real load uses, so the demo cannot drift from them.
const req = (groupId: string, over: Partial<AppAssignment> = {}): AppAssignment => ({
  intent: "required",
  groupId,
  exclude: false,
  ...over,
});
const avail = (groupId: string): AppAssignment => ({ intent: "available", groupId, exclude: false });
const uninstall = (groupId: string): AppAssignment => ({ intent: "uninstall", groupId, exclude: false });
const demoApp = (
  id: string,
  graphType: string,
  displayName: string,
  publisher: string,
  assignments: AppAssignment[],
  detection: AppDetection[] = []
): IntuneApp => {
  const odataType = `#microsoft.graph.${graphType}`;
  return {
    id,
    displayName,
    publisher,
    appType: appTypeLabel(odataType),
    family: appFamilyFromOdataType(odataType),
    ...(isLobMsiType(odataType) ? { lobMsi: true } : {}),
    platform: appPlatformFromOdataType(odataType),
    assignments,
    ...(detection.length > 0 ? { detection } : {}),
  };
};
const file = (summary: string): AppDetection => ({ method: "file", summary: `File ${summary}` });
const registry = (summary: string): AppDetection => ({ method: "registry", summary: `Registry ${summary}` });
const msi = (code: string): AppDetection => ({ method: "msi", summary: `MSI product code ${code}` });
const script: AppDetection = { method: "script", summary: "Custom detection script (not exported)" };
const store = (id: string): AppDetection => ({ method: "store", summary: `Store package ${id}` });

const apps: IntuneApp[] = [
  // Built in
  demoApp("app-m365", "officeSuiteApp", "Microsoft 365 Apps for Windows 10 and later", "Microsoft", [req(ALL_DEVICES)]),
  demoApp("app-edge", "windowsMicrosoftEdgeApp", "Microsoft Edge for Windows 10 and later", "Microsoft", [
    req(ALL_DEVICES),
  ]),
  // Store
  demoApp(
    "app-portal",
    "winGetApp",
    "Company Portal",
    "Microsoft Corporation",
    [req(ALL_DEVICES)],
    [store("9WZDNCRFJ3PZ")]
  ),
  demoApp(
    "app-acrobat-store",
    "winGetApp",
    "Adobe Acrobat Reader DC",
    "Adobe Inc.",
    [req(ALL_DEVICES)],
    [store("XPDP273C0XHQH2")]
  ),
  demoApp(
    "app-vscode",
    "winGetApp",
    "Visual Studio Code",
    "Microsoft Corporation",
    [avail(ALL_USERS)],
    [store("XP9KHM4BK9FZ7Q")]
  ),
  demoApp(
    "app-kiosk-browser",
    "winGetApp",
    "Kiosk Browser",
    "Microsoft Corporation",
    [req("grp-kiosk"), req(DEMO_GHOST_GROUP_ID)],
    [store("9NGB5S5XG2KP")]
  ),
  // Enterprise App Catalog
  demoApp(
    "app-7zip-catalog",
    "win32CatalogApp",
    "7-Zip (x64)",
    "Igor Pavlov",
    [req(ALL_DEVICES)],
    [
      registry(
        "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\7-Zip “DisplayVersion” version ≥ 24.08"
      ),
    ]
  ),
  // Win32
  demoApp(
    "app-7zip-old",
    "win32LobApp",
    "7-Zip 23.01",
    "Igor Pavlov",
    [uninstall("grp-corp-win")],
    [file("C:\\Program Files\\7-Zip\\7z.exe version < 24.0")]
  ),
  demoApp("app-chrome", "win32LobApp", "Google Chrome", "Google", [req("grp-corp-win")], [script]),
  demoApp(
    "app-notepad",
    "win32LobApp",
    "Notepad++",
    "Don Ho",
    [req("grp-corp-win"), avail(ALL_USERS)],
    [file("C:\\Program Files\\Notepad++\\notepad++.exe version ≥ 8.6")]
  ),
  demoApp(
    "app-teams",
    "win32LobApp",
    "Microsoft Teams",
    "Microsoft",
    [req(ALL_DEVICES), req("grp-corp-win")],
    [script]
  ),
  demoApp(
    "app-acrobat-win32",
    "win32LobApp",
    "Adobe Acrobat Reader DC (Win32)",
    "Adobe Inc.",
    [avail(ALL_USERS)],
    [msi("{AC76BA86-7AD7-1033-7B44-AC0F074E4100}")]
  ),
  demoApp(
    "app-vpn-legacy",
    "win32LobApp",
    "Legacy VPN Client",
    "Contoso IT",
    [req("grp-corp-win"), uninstall(ALL_DEVICES)],
    [registry("HKEY_LOCAL_MACHINE\\SOFTWARE\\Contoso\\LegacyVPN exists")]
  ),
  demoApp(
    "app-globalprotect",
    "win32LobApp",
    "GlobalProtect",
    "Palo Alto Networks",
    [req("grp-corp-win", { filter: { filterId: "flt-vpn-eligible", filterType: "include" } })],
    [msi("{2B0B2B1F-7C0E-4E3A-9C1D-6A1D5E0F4C21}")]
  ),
  demoApp(
    "app-zoom",
    "win32LobApp",
    "Zoom Workplace",
    "Zoom",
    [avail(ALL_USERS)],
    [file("C:\\Program Files\\Zoom\\bin\\Zoom.exe exists")]
  ),
  demoApp(
    "app-av-removal",
    "win32LobApp",
    "Legacy Antivirus Removal Tool",
    "Contoso IT",
    [uninstall(ALL_DEVICES)],
    [registry("HKEY_LOCAL_MACHINE\\SOFTWARE\\LegacyAV exists")]
  ),
  // Line-of-business .msi
  demoApp(
    "app-erp",
    "windowsMobileMSI",
    "Contoso ERP Client",
    "Contoso",
    [req("grp-corp-win")],
    [msi("{5F1C2A70-93B4-4C5E-8E2B-0D9A7B6C1E33}, version 4.2.0")]
  ),
  // Other platforms
  demoApp("app-mac-defender", "macOSMicrosoftDefenderApp", "Microsoft Defender for Endpoint", "Microsoft", [
    req("grp-mac"),
  ]),
  demoApp("app-mac-portal", "macOSPkgApp", "Company Portal", "Microsoft", [req("grp-mac")]),
  demoApp("app-ios-outlook", "iosVppApp", "Microsoft Outlook", "Microsoft Corporation", [req("grp-ios")]),
  demoApp("app-ios-authenticator", "iosStoreApp", "Microsoft Authenticator", "Microsoft Corporation", [
    avail(ALL_USERS),
  ]),
  demoApp("app-android-outlook", "androidManagedStoreApp", "Microsoft Outlook", "Microsoft Corporation", [
    req("grp-android"),
  ]),
];

const demoData: TenantData = {
  policies,
  groups,
  apps,
  autopilotProfiles: [
    {
      id: "ap-win11",
      displayName: "Autopilot - Windows 11",
      osLabel: "Windows 11 23H2",
      generation: "v1",
      assignedGroupIds: ["grp-autopilot"],
      // Kiosks are carved out of the standard deployment profile -- selecting the
      // kiosk group alongside Autopilot demos exclusion evaluation on the card.
      excludedGroupIds: ["grp-kiosk"],
      settings: [
        { label: "Join type", value: "Microsoft Entra joined" },
        { label: "Deployment mode", value: "singleUser" },
        { label: "User account type", value: "standard" },
        { label: "Device name template", value: "CORP-%SERIAL%" },
        { label: "Pre-provisioning allowed", value: "Yes" },
        { label: "Convert targeted devices to Autopilot", value: "Yes" },
      ],
    },
    {
      id: "ap-v2-dpp",
      displayName: "Autopilot Device Preparation - Corporate",
      osLabel: "Windows 11",
      generation: "v2",
      assignedGroupIds: ["grp-ap2-users"],
      excludedGroupIds: [],
      // Device-focused targeting: the configured (just-in-time) Autopilot device
      // group. Selecting it shows v1 AND v2 -- the dual-enrollment scenario.
      deviceGroupId: "grp-autopilot",
      settings: [
        { label: "Deployment mode", value: "Standard mode" },
        { label: "Deployment type", value: "User-driven" },
        { label: "Join type", value: "Microsoft Entra joined" },
        { label: "Account type", value: "Standard User" },
        { label: "Just-in-time device group", value: "Windows - Autopilot Devices", groupId: "grp-autopilot" },
        { label: "Installation timeout (minutes)", value: "60" },
      ],
    },
  ],
  assignmentFilters: [
    {
      id: "flt-corp-owned",
      displayName: "Corporate-Owned",
      platform: "windows",
      rule: '(device.deviceOwnership -eq "Company")',
    },
    {
      id: "flt-vpn-eligible",
      displayName: "VPN-Eligible Devices",
      platform: "windows",
      rule: '(device.deviceCategory -eq "VPN")',
    },
  ],
};

/** The bundled sample tenant served in demo mode. */
export function demoTenantData(): TenantData {
  return demoData;
}
