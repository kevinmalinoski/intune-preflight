import type { CspSetting, Platform, ResolutionRule } from "@intune-preflight/shared";
import { crosswalkTemplateSetting, normalizeCspNode } from "./crosswalk.js";

// Metadata fields present on most Graph device-management resources that aren't
// actual configuration settings -- excluded when flattening a policy into CSP settings.
const METADATA_KEYS = new Set([
  "id",
  "displayName",
  "description",
  "@odata.type",
  "@odata.context",
  "createdDateTime",
  "lastModifiedDateTime",
  "version",
  "roleScopeTagIds",
  "supportsScopeTags",
  "deviceManagementApplicabilityRuleOsEdition",
  "deviceManagementApplicabilityRuleOsVersion",
  "deviceManagementApplicabilityRuleDeviceMode",
  "assignments",
]);

/**
 * Whether a Graph property is metadata rather than a configuration setting.
 * Beyond the fixed fields above, this drops any OData annotation -- keys like
 * `assignments@odata.context`, `@odata.count`, `<nav>@odata.navigationLink` --
 * which ride along on `$expand`ed objects and would otherwise leak into the
 * baseline as a bogus setting (e.g. "Assignments@odata.context" in a compliance
 * policy). Real Graph setting names are plain camelCase identifiers with no `@`.
 */
function isNonSettingKey(key: string): boolean {
  return METADATA_KEYS.has(key) || key.includes("@");
}

function friendlyLabel(key: string): string {
  // camelCase -> "Camel Case"
  const spaced = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function stringifyValue(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return undefined;
    return JSON.stringify(value);
  }
  if (typeof value === "object") {
    if (Object.keys(value as object).length === 0) return undefined;
    return JSON.stringify(value);
  }
  return undefined;
}

/** Strips the `#microsoft.graph.` prefix from an @odata.type, e.g. -> "windowsUpdateForBusinessConfiguration". */
function odataTypeKey(raw: Record<string, unknown>): string {
  const odataType = (raw["@odata.type"] as string | undefined) ?? "";
  return odataType.replace(/^#?microsoft\.graph\./i, "") || "deviceConfiguration";
}

/**
 * ADDITIVE profile types: a device can legitimately carry many of them at once,
 * so two instances are NOT a conflict or overlap -- pushing several is normal,
 * expected configuration. Wi-Fi networks, VPNs, certificates, email accounts,
 * and custom (OMA-URI / .mobileconfig) profiles all belong here. Their settings
 * still show in the baseline, but are namespaced per policy so they never merge
 * into a false conflict/overlap. Only singleton "system config" settings
 * (device restrictions, endpoint protection, Windows Update, Windows Hello,
 * Settings Catalog CSPs, Administrative Templates, ...) are compared.
 *
 * Matched as substrings against the @odata.type so it covers every platform's
 * variant (windowsWifiConfiguration, iosWiFiConfiguration, macOSWiFiConfiguration,
 * ...) without enumerating them all.
 */
const ADDITIVE_TYPE_KEYWORDS = [
  "wifi",
  "vpn",
  "certificate",
  "scep",
  "pkcs",
  "trustedroot",
  "importedpfx",
  "pfxcertificate",
  "derivedcredential",
  "custom", // OMA-URI (Windows) / .mobileconfig (macOS, iOS) custom profiles
  "email",
  "wirednetwork",
];

function isAdditivePolicyType(odataType: string | undefined): boolean {
  const type = (odataType ?? "").toLowerCase();
  return ADDITIVE_TYPE_KEYWORDS.some((keyword) => type.includes(keyword));
}

/**
 * Policy types whose settings DO get compared across policies -- unlike the
 * additive types above -- but which don't resolve a disagreement by one policy
 * overriding another. Reporting those as conflicts says "Intune applies neither
 * value", which is what a conflict means everywhere else in this tool and is
 * simply false here: each of these resolves under a documented rule instead.
 * See ResolutionRule for the rule each one follows, with its Learn citation.
 *
 * Matched as substrings against the @odata.type, like ADDITIVE_TYPE_KEYWORDS,
 * because the resolution model follows the Graph resource type and NOT
 * `PolicyKind` -- Windows Update profiles are all ingested as
 * `deviceConfiguration` (see fetchWindowsUpdateProfiles), so the kind can't tell
 * a feature update profile from an update ring.
 *
 * Deliberately NOT listed: `windowsUpdateForBusinessConfiguration` (update
 * rings). Rings are the one Windows Update type that genuinely IS a plain
 * conflict -- Microsoft documents an alert and that "neither policy will be set
 * until the conflict is resolved" -- so a blanket "update policies aren't
 * conflicts" rule would be wrong. None of the keywords below is a substring of
 * it, which is what keeps rings on the conflict path.
 */
const RESOLUTION_TYPE_RULES: { keyword: string; rule: ResolutionRule }[] = [
  { keyword: "windowsfeatureupdateprofile", rule: "latest-version-wins" },
  { keyword: "windowsdriverupdateprofile", rule: "approved-wins" },
  { keyword: "windowsqualityupdateprofile", rule: "undocumented" },
  { keyword: "windowsqualityupdatepolicy", rule: "undocumented" },
  // Every platform's variant -- windows10CompliancePolicy, macOSCompliancePolicy,
  // androidWorkProfileCompliancePolicy, ... Compliance is the one entry
  // identifiable by PolicyKind too, but keying it here keeps one table.
  { keyword: "compliancepolicy", rule: "most-restrictive-wins" },
];

/**
 * The documented resolution rule for a policy type, or undefined when the type
 * resolves the ordinary way (one policy overriding another -> a real conflict).
 */
export function resolutionRuleFor(odataType: string | undefined): ResolutionRule | undefined {
  const type = (odataType ?? "").toLowerCase();
  return RESOLUTION_TYPE_RULES.find((r) => type.includes(r.keyword))?.rule;
}

/**
 * Flattens a raw Graph device-management resource (deviceConfiguration,
 * deviceCompliancePolicy, etc.) into a normalized list of CSP-level settings.
 * Intune's own resource shapes already expose each configurable property as a
 * top-level field, so flattening the object is a reasonable, schema-agnostic
 * way to get "every CSP setting in one place" without hand-mapping every
 * Intune profile type.
 *
 * The settingId is keyed on the resource's @odata.type plus the property name --
 * NOT the policy's display name. Two policies of the same type that set the same
 * property therefore share one settingId, which is what lets the merge step flag
 * it as a conflict (different values) or overlap (same value). Keying on the
 * policy name instead makes every setting unique per policy and silently hides
 * every cross-policy conflict -- e.g. two Windows Update rings targeting the same
 * device would never be reported as conflicting.
 */
/**
 * Windows Custom (OMA-URI) profiles carry their settings in an `omaSettings`
 * array, where each entry targets a specific CSP path (`omaUri`). Unlike an
 * opaque macOS/iOS .mobileconfig payload, an OMA-URI IS a real CSP setting, so
 * two custom profiles setting the same URI genuinely overlap (same value) or
 * conflict (different values). Keying each on its URI -- stable across policies
 * -- makes that detection work, which is why OMA-URI custom profiles are
 * exempt from the additive treatment that opaque custom payloads get.
 */
function flattenOmaSettings(omaSettings: Array<Record<string, unknown>>): CspSetting[] {
  const settings: CspSetting[] = [];
  for (const oma of omaSettings) {
    const uri = oma["omaUri"] as string | undefined;
    if (!uri) continue;
    const value = stringifyValue(oma["value"]);
    if (value === undefined) continue;
    const lastSegment = uri.split("/").filter(Boolean).pop() ?? uri;
    settings.push({
      settingId: `omaUri:${uri}`,
      cspArea: "Custom (OMA-URI)",
      displayName: (oma["displayName"] as string) || lastSegment,
      value,
      // The OMA-URI IS a real CSP path -> canonical node for cross-model detection.
      cspNode: normalizeCspNode(uri),
    });
  }
  return settings;
}

/**
 * Legacy "template" profiles -- device restrictions / general configuration,
 * endpoint protection, and compliance -- have a FIXED, flat Graph schema:
 * every property is serialized whether or not the admin touched it, untouched
 * ones carrying their schema default. Unlike a Settings Catalog policy (which
 * returns only configured settings), these have no reliable "unset" marker other
 * than the default value itself: `false` for the Block/Require/Disable/Hide/Allow
 * toggles (an unchecked box in the Intune UI), and `"notConfigured"` /
 * `"userDefined"` / `"deviceDefault"` / `"unavailable"` for the enum fields.
 *
 * These represent settings the profile does NOT configure, so emitting them makes
 * the baseline "hallucinate" hundreds of settings the admin never set -- e.g. a
 * Device Restrictions profile that blocks 9 things reports ~200 -- and invents
 * cross-policy conflicts Intune itself never flags (an unchecked toggle doesn't
 * apply or conflict). Drop them so the profile contributes only what it enforces.
 */
function isUnsetTemplateDefault(value: unknown): boolean {
  if (value === false) return true;
  if (typeof value === "string") {
    const v = value.toLowerCase();
    return v === "notconfigured" || v === "userdefined" || v === "devicedefault" || v === "unavailable";
  }
  return false;
}

/**
 * Whether a resource is one of those fixed-schema restriction/protection/
 * compliance template types (Windows/iOS/Android/macOS *General* device
 * configuration, *EndpointProtection*, any *CompliancePolicy*), so the unset
 * defaults above should be dropped. Deliberately NOT applied to types like
 * Windows Update rings, where a boolean `false` (e.g. `allowWindows11Upgrade`)
 * is a genuine enforced value rather than an unchecked restriction.
 */
function isFixedSchemaTemplateType(odataType: string | undefined): boolean {
  const t = (odataType ?? "").toLowerCase();
  return t.includes("general") || t.includes("endpointprotection") || t.includes("compliancepolicy");
}

/**
 * Whether a device configuration is one of the deprecated TEMPLATE types
 * Microsoft is migrating to the Settings Catalog -- Device restrictions/features
 * (`*GeneralDeviceConfiguration` / `windows10GeneralConfiguration`,
 * `*DeviceFeaturesConfiguration`), Endpoint protection
 * (`windows10EndpointProtectionConfiguration`) and Extensions
 * (`macOSExtensionsConfiguration`). Per Microsoft's own guidance these "will be
 * migrated to use the settings catalog policy type and the ability to create new
 * templates will be deprecated." The still-current templates (certificates, VPN,
 * Wi-Fi, email, wired network) are deliberately excluded. Only ever called on
 * `deviceConfigurations` items, so a bare "general" match is unambiguous there.
 */
export function isLegacyTemplateType(odataType: string | undefined): boolean {
  const t = (odataType ?? "").toLowerCase();
  return (
    t.includes("general") ||
    t.includes("devicefeatures") ||
    t.includes("endpointprotection") ||
    t.includes("extensionsconfiguration")
  );
}

export function flattenToCspSettings(raw: Record<string, unknown>): CspSetting[] {
  // Windows Custom (OMA-URI) profiles are the one "custom" type worth comparing
  // -- their omaSettings target real CSP paths. Opaque .mobileconfig payloads
  // (macOS/iOS) have no omaSettings and fall through to the additive path below.
  const omaSettings = raw["omaSettings"];
  if (Array.isArray(omaSettings)) return flattenOmaSettings(omaSettings as Array<Record<string, unknown>>);

  const typeKey = odataTypeKey(raw);
  const cspArea = friendlyLabel(typeKey);
  // Additive profiles (Wi-Fi, VPN, certificates, custom, ...) are namespaced by
  // policy id so multiple instances never collapse into a false conflict/overlap;
  // singleton system-config types keep a shared "<type>:<key>" id so genuine
  // cross-policy disagreements are still detected.
  const additive = isAdditivePolicyType(raw["@odata.type"] as string | undefined);
  // Fixed-schema template profiles (device restrictions/general, endpoint
  // protection, compliance) serialize every property with its default, so their
  // unset defaults must be dropped -- otherwise a profile reports settings it
  // never configured (see isUnsetTemplateDefault / isFixedSchemaTemplateType).
  const suppressUnsetDefaults = isFixedSchemaTemplateType(raw["@odata.type"] as string | undefined);
  // Does this type resolve a cross-policy disagreement by something other than
  // one policy overriding another? Classified here, once, from the resource type
  // -- the merge reads it off the setting rather than re-deriving the type.
  const resolution = resolutionRuleFor(raw["@odata.type"] as string | undefined);
  const policyId = (raw["id"] as string) ?? "";
  const settings: CspSetting[] = [];
  for (const [key, value] of Object.entries(raw)) {
    if (isNonSettingKey(key)) continue;
    // Drop the schema defaults before stringify, so `false` booleans and enum
    // sentinels are caught, not just null/empty.
    if (suppressUnsetDefaults && isUnsetTemplateDefault(value)) continue;
    const stringValue = stringifyValue(value);
    if (stringValue === undefined) continue;
    // "notConfigured" is Intune's sentinel for "this legacy setting isn't set".
    // Dropping it keeps unset defaults out of the baseline and, crucially, out
    // of conflict/overlap detection -- a policy that leaves a setting unset does
    // not actually disagree with one that sets it.
    if (stringValue.toLowerCase() === "notconfigured") continue;
    // Legacy template properties carry no CSP path; the crosswalk resolves the
    // canonical node + mapped value for the (curated) common ones, so a template
    // and a Settings Catalog policy setting the same CSP can be cross-detected.
    const cw = crosswalkTemplateSetting(raw["@odata.type"] as string | undefined, key, stringValue);
    settings.push({
      settingId: additive ? `${typeKey}:${policyId}:${key}` : `${typeKey}:${key}`,
      cspArea,
      displayName: friendlyLabel(key),
      value: stringValue,
      cspNode: cw?.cspNode,
      cspNodeValue: cw?.cspNodeValue,
      resolution,
    });
  }
  return settings;
}

function titleCase(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * Derives a human CSP area and setting name from a Settings Catalog
 * settingDefinitionId, e.g.
 *   device_vendor_msft_policy_config_update_configuredeadlineforqualityupdates
 * -> { area: "Update", name: "configuredeadlineforqualityupdates" }.
 * The boilerplate scope/vendor tokens are dropped; the first remaining segment
 * is the CSP area (see `catalogArea`, which reads ADMX ids differently) and the
 * rest is the setting name. The setting names in these
 * ids are lowercase-concatenated with no word boundaries, so `name` can't be
 * perfectly prettified -- but it's accurate and, together with the full
 * definitionId used as settingId, uniquely identifies the setting.
 */
const CATALOG_BOILERPLATE = new Set(["device", "user", "vendor", "msft", "policy", "config", "admx"]);

/** The literal that separates an ADMX namespace from its category path. */
const ADMX_SEPARATOR = "~policy~";

/**
 * A trailing ADMX version suffix: `v141`, `v2.updates`, `v128.1`, `v80diff`.
 *
 * Microsoft and Google ship a new ADMX namespace per product release rather
 * than versioning in place, so one product accumulates dozens of them. They are
 * the same product and belong in the same area.
 */
const ADMX_VERSION_SUFFIX = /v\d[\w.]*$/;

/** Drops a version suffix, unless that would leave nothing behind. */
function stripAdmxVersion(token: string): string {
  return token.replace(ADMX_VERSION_SUFFIX, "") || token;
}

/**
 * The ADMX namespace as the CSP path spells it, split into its `_` tokens.
 *
 * The definition id has the namespace flattened to lowercase, so reading it
 * there can only ever produce "Onedrivengsc". The path keeps Microsoft's
 * casing for the same namespace -- `OneDriveNGSCv2~Policy~OneDriveNGSC`,
 * `VisualStudiov1~Policy~VisualStudio` -- and the version suffix is stripped
 * from it exactly as it is from the id, so a product's releases still land in
 * one area rather than one per release.
 *
 * Safe to prefer over the id only because the casing is consistent per product.
 * Checked against a tenant before relying on it: all thirteen Edge namespaces
 * spell it `microsoft_edge`, and both OneDrive ones `OneDriveNGSC`. Were one
 * release spelled differently, this would split that product back into two
 * areas -- which is what the version grouping exists to prevent.
 *
 * The separator is matched case-insensitively because the id writes it
 * `~policy~` and the path writes it `~Policy~`.
 */
const ADMX_SEPARATOR_PATTERN = /~policy~/i;

function admxNamespaceFromPath(cspPath: string | undefined): string[] | undefined {
  if (!cspPath) return undefined;
  const segment = cspPath.split("/").find((s) => ADMX_SEPARATOR_PATTERN.test(s));
  if (!segment) return undefined;
  const tokens = segment
    .split(ADMX_SEPARATOR_PATTERN)[0]
    .split("_")
    .filter((p) => p && !CATALOG_BOILERPLATE.has(p.toLowerCase()));
  return tokens.length > 0 ? tokens : undefined;
}

/**
 * The CSP area for a Settings Catalog setting.
 *
 * Plain Policy CSP settings put the area in the first segment after the
 * boilerplate, which is what `titleCase(parts[0])` reads.
 *
 * ADMX-backed settings do not, and taking the first segment got them wrong in
 * two opposite ways. An ADMX id carries its namespace before a literal
 * `~policy~`, and that namespace may itself contain underscores:
 *
 *   device_vendor_msft_policy_config_microsoft_edge~policy~microsoft_edge_relaunchnotification
 *
 * Splitting on `_` stopped at `microsoft`, so every Microsoft Edge setting was
 * filed under "Microsoft" -- a vendor, not a product, and a bucket any other
 * `microsoft_*` namespace would land in too. Meanwhile OneDrive's namespace has
 * no underscore, so `onedrivengscv2`, `v3`, `v4`, `v6` and `v2.updates` each
 * became an area of their own: one product scattered across five buckets while
 * thirteen Edge namespaces were crushed into one mislabelled bucket.
 *
 * Reading the whole namespace and dropping the version suffix fixes both. The
 * result is still the raw identifier, only parsed at the right boundary -- no
 * dictionary of friendly names, so nothing here can claim a product is
 * something it isn't. "Onedrivengsc" is not pretty; it is, however, true, and
 * it is one area instead of five.
 */
function catalogArea(definitionId: string, firstPart: string, cspPath?: string): string {
  const separator = definitionId.indexOf(ADMX_SEPARATOR);
  if (separator === -1) return titleCase(firstPart);
  // The path's spelling when there is one, the id's lowercase otherwise.
  const namespace =
    admxNamespaceFromPath(cspPath) ??
    definitionId
      .slice(0, separator)
      .split("_")
      .filter((p) => p && !CATALOG_BOILERPLATE.has(p.toLowerCase()));
  // An id that is nothing but boilerplate before the separator has no namespace
  // to read; fall back rather than returning an empty area.
  if (namespace.length === 0) return titleCase(firstPart);
  return namespace.map((token) => titleCase(stripAdmxVersion(token))).join(" ");
}

/**
 * Path segments that are scaffolding rather than an area name.
 *
 * `Policy/Config` is stripped as a pair below; these catch a path that does not
 * follow the usual shape, where the first surviving segment would otherwise be
 * a structural word. Real case from a tenant: WinRE's setting is reached
 * through `./Device/Vendor/MSFT/Policy/OpenExtensibilitySettings/...`, which
 * has `Policy` without `Config` after it -- taking the first segment would file
 * every such setting under an area called "Policy".
 */
const CSP_PATH_STRUCTURE = new Set(["policy", "config", "vendor", "msft", "device", "user"]);

/**
 * The CSP area, read from the setting's real CSP path.
 *
 * The area is in the definition id too, but flattened to lowercase --
 * `applicationmanagement`, `localusersandgroups` -- with no case boundaries
 * left to recover, which is why that route can only ever produce
 * "Applicationmanagement". The CSP path carries Microsoft's own casing for the
 * same area:
 *
 *   ./Device/Vendor/MSFT/Policy/Config/ApplicationManagement/RemoveDefault...
 *
 * so `friendlyLabel` splits it into "Application Management". This is the same
 * fact the column always showed, with its capitalisation restored -- not a
 * friendlier name chosen from a list, which could claim an area is something
 * it isn't.
 *
 * Returns undefined rather than guessing whenever the path doesn't yield a
 * clean area, and the caller keeps the id-derived name. That covers a missing
 * path, a structural segment, and an ADMX namespace -- the last of those is
 * `catalogArea`'s job, which groups a product's versions together and would be
 * undone by reading one setting's path.
 */
function areaFromCspPath(cspPath: string | undefined): string | undefined {
  if (!cspPath) return undefined;
  let segments = cspPath.replace(/^\.\//, "").split("/").filter(Boolean);
  if (segments[0] === "Device" || segments[0] === "User") segments = segments.slice(1);
  if (segments[0] === "Vendor" && segments[1] === "MSFT") segments = segments.slice(2);
  if (segments[0] === "Policy" && segments[1] === "Config") segments = segments.slice(2);
  const area = segments[0];
  if (!area || area.includes("~") || CSP_PATH_STRUCTURE.has(area.toLowerCase())) return undefined;
  // Built-in ADMX-backed areas are prefixed in the path (ADMX_W32Time); the
  // prefix names the mechanism, not the area.
  return friendlyLabel(area.replace(/^ADMX_/, ""));
}

/**
 * The CSP area a Settings Catalog setting is filed under.
 *
 * Exported for the demo tenant. Demo mode has no raw Graph payload to flatten,
 * so its settings used to carry hand-written areas -- which meant the public
 * demo could not show the naming this derives, and no test exercised it end to
 * end. Deriving there from the same ids and paths a real tenant returns keeps
 * the two honest about each other.
 *
 * Same order of preference as the flattener: the path's casing when it yields
 * a clean area, the id otherwise.
 */
export function cspAreaForDefinition(definitionId: string, cspPath?: string): string {
  return areaFromCspPath(cspPath) ?? parseCatalogDefinitionId(definitionId, cspPath).area;
}

function parseCatalogDefinitionId(definitionId: string, cspPath?: string): { area: string; name: string } {
  const parts = definitionId.split("_").filter((p) => p && !CATALOG_BOILERPLATE.has(p.toLowerCase()));
  if (parts.length === 0) return { area: "Settings Catalog", name: definitionId };
  return {
    area: catalogArea(definitionId, parts[0], cspPath),
    name: parts.length > 1 ? parts.slice(1).join(" ") : parts[0],
  };
}

/**
 * A Settings Catalog *choice* value is itself an option id of the form
 * "<settingDefinitionId>_<option>" (e.g. "..._allowautoupdate_3", "..._block").
 * Strip the shared definition prefix so the value shows just the selected
 * option ("3", "block") rather than the full CSP string. (Fully human option
 * labels would require a separate settings-catalog definition lookup.)
 */
function cleanChoiceOptionId(optionId: string, definitionId: string): string {
  if (definitionId && optionId.startsWith(definitionId)) {
    return optionId.slice(definitionId.length).replace(/^_+/, "") || optionId;
  }
  const parts = optionId.split("_");
  return parts[parts.length - 1] || optionId;
}

/**
 * Extracts a human-readable value from a Settings Catalog settingInstance,
 * which comes in several shapes. Choice settings carry an option-id string
 * (cleaned above); simple settings a real scalar; simple/group collections a
 * list. Without this, choice settings leak the raw CSP option id while simple
 * settings show a normal value -- the inconsistency this fixes.
 */
/**
 * A choice value is an option itemId. If we have the setting definition, map it
 * to the option's human displayName ("Enabled" instead of "..._1"); otherwise
 * fall back to stripping the definitionId prefix.
 */
function resolveChoiceOption(optionId: string, definitionId: string, def: Record<string, unknown> | undefined): string {
  const options = def?.["options"] as Array<Record<string, unknown>> | undefined;
  const match = options?.find((o) => o["itemId"] === optionId);
  const label = (match?.["displayName"] as string | undefined)?.trim();
  return label || cleanChoiceOptionId(optionId, definitionId);
}

function extractCatalogValue(
  instance: Record<string, unknown>,
  definitionId: string,
  def?: Record<string, unknown>
): string | undefined {
  const choice = instance["choiceSettingValue"] as { value?: unknown } | undefined;
  if (choice && typeof choice.value === "string") return resolveChoiceOption(choice.value, definitionId, def);

  const choiceCollection = instance["choiceSettingCollectionValue"] as Array<{ value?: unknown }> | undefined;
  if (Array.isArray(choiceCollection)) {
    const values = choiceCollection
      .map((c) => (typeof c.value === "string" ? resolveChoiceOption(c.value, definitionId, def) : undefined))
      .filter((v): v is string => v !== undefined);
    return values.length ? values.join(", ") : undefined;
  }

  const simple = instance["simpleSettingValue"] as { value?: unknown } | undefined;
  if (simple && "value" in simple) return stringifyValue(simple.value);

  const simpleCollection = instance["simpleSettingCollectionValue"] as Array<{ value?: unknown }> | undefined;
  if (Array.isArray(simpleCollection)) {
    const values = simpleCollection.map((v) => stringifyValue(v?.value)).filter((v): v is string => v !== undefined);
    return values.length ? values.join(", ") : undefined;
  }

  // Group collections (and any container without a direct value) hold their
  // real settings as child instances -- those are pulled out by the recursive
  // walk in flattenSettingsCatalogEntries, so there's no scalar value here.
  return undefined;
}

/**
 * The value of a Settings Catalog setting instance as Graph stores it, when
 * that differs from the value shown: a choice's option id, or a collection's
 * items as a sorted JSON array. Undefined for a simple scalar, which is shown
 * as stored. See `CspSetting.rawValue`.
 */
export function rawCatalogValue(instance: Record<string, unknown>): string | undefined {
  const choice = instance["choiceSettingValue"] as { value?: unknown } | undefined;
  if (choice && typeof choice.value === "string") return choice.value;
  const collection =
    (instance["choiceSettingCollectionValue"] as Array<{ value?: unknown }> | undefined) ??
    (instance["simpleSettingCollectionValue"] as Array<{ value?: unknown }> | undefined);
  if (Array.isArray(collection)) {
    const items = collection.map((c) => stringifyValue(c?.value)).filter((v): v is string => v !== undefined);
    return items.length ? JSON.stringify([...items].sort()) : undefined;
  }
  return undefined;
}

/**
 * Settings Catalog policies expose settings via a separate /settings
 * sub-collection. Graph only returns settings that are actually configured
 * here (unlike legacy device configurations), so these merge cleanly. The
 * settingDefinitionId is a stable, policy-independent id -- used directly as
 * the settingId so the same setting across policies is detected as a conflict
 * or overlap -- and also yields the CSP area and setting name for display.
 */
export function flattenSettingsCatalogEntries(
  entries: Array<{ settingInstance?: Record<string, unknown>; settingDefinitions?: Record<string, unknown>[] }>
): CspSetting[] {
  const bySettingId = new Map<string, CspSetting>();

  // With ?$expand=settingDefinitions, each entry carries the definitions used by
  // its setting (parent, children, options). Index them so we can resolve the
  // human name, the real CSP path (baseUri + offsetUri), and option value labels.
  const defsById = new Map<string, Record<string, unknown>>();
  for (const e of entries) {
    for (const d of e.settingDefinitions ?? []) {
      const did = d["id"] as string | undefined;
      if (did) defsById.set(did, d);
    }
  }

  const visit = (instance: Record<string, unknown> | undefined): void => {
    if (!instance) return;
    const definitionId = instance["settingDefinitionId"] as string | undefined;
    if (definitionId) {
      const def = defsById.get(definitionId);
      const value = extractCatalogValue(instance, definitionId, def);
      if (value !== undefined && !bySettingId.has(definitionId)) {
        const baseUri = def?.["baseUri"] as string | undefined;
        const offsetUri = def?.["offsetUri"] as string | undefined;
        const cspPath = baseUri ? `${baseUri}${offsetUri ?? ""}` : undefined;
        // Parsed with the path in hand: it carries the casing for an ADMX
        // namespace that the id has flattened away.
        const { area, name } = parseCatalogDefinitionId(definitionId, cspPath);
        const displayName = (def?.["displayName"] as string | undefined)?.trim() || name;
        bySettingId.set(definitionId, {
          settingId: definitionId,
          // The path's casing when it gives a clean area, else the id's.
          cspArea: areaFromCspPath(cspPath) ?? area,
          displayName,
          value,
          cspPath,
          // The real CSP path -> canonical node, so a Settings Catalog setting can
          // cross-detect against an OMA-URI (or crosswalked template) same-CSP setting.
          cspNode: normalizeCspNode(cspPath),
          rawValue: rawCatalogValue(instance),
        });
      }
    }
    // Settings Catalog settings are hierarchical -- a choice or group can carry
    // dependent child settings (e.g. a "Device Lock" parent -> "Max Inactivity
    // Time Device Lock"). Walk every nesting so those children aren't dropped.
    const choice = instance["choiceSettingValue"] as { children?: unknown[] } | undefined;
    choice?.children?.forEach((c) => visit(c as Record<string, unknown>));
    const choiceCollection = instance["choiceSettingCollectionValue"] as Array<{ children?: unknown[] }> | undefined;
    choiceCollection?.forEach((c) => c.children?.forEach((child) => visit(child as Record<string, unknown>)));
    const groupCollection = instance["groupSettingCollectionValue"] as Array<{ children?: unknown[] }> | undefined;
    groupCollection?.forEach((g) => g.children?.forEach((child) => visit(child as Record<string, unknown>)));
  };

  for (const entry of entries) visit(entry.settingInstance);
  return [...bySettingId.values()];
}

/**
 * Decodes base64 to text with what a browser and Node both have: `atob` and
 * `TextDecoder`.
 *
 * This used `Buffer`, which only Node has. The engine also runs in the browser
 * builds, where the call threw a ReferenceError, the caller's fallback kept the
 * raw value, and every script was shown as base64 -- while the self-hosted
 * server, the only place it was ever looked at, decoded them fine.
 *
 * PowerShell scripts are routinely saved as UTF-16, which read as UTF-8 comes
 * out with a NUL between every character. A byte-order mark settles it; without
 * one, NULs in every other byte of the opening stretch do.
 */
export function decodeBase64Text(base64: string): string {
  const binary = atob(base64.replace(/\s+/g, ""));
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));

  let encoding = "utf-8";
  if (bytes[0] === 0xff && bytes[1] === 0xfe) encoding = "utf-16le";
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) encoding = "utf-16be";
  else {
    const sample = Math.min(bytes.length - (bytes.length % 2), 200);
    let oddNuls = 0;
    let evenNuls = 0;
    for (let i = 0; i < sample; i += 2) {
      if (bytes[i] === 0) evenNuls++;
      if (bytes[i + 1] === 0) oddNuls++;
    }
    if (sample >= 8 && oddNuls > sample / 4 && evenNuls === 0) encoding = "utf-16le";
    else if (sample >= 8 && evenNuls > sample / 4 && oddNuls === 0) encoding = "utf-16be";
  }
  // TextDecoder drops a leading byte-order mark itself.
  return new TextDecoder(encoding).decode(bytes);
}

/**
 * Platform Scripts (Windows PowerShell `deviceManagementScripts`, macOS shell
 * `deviceShellScripts`) don't have CSP-style settings -- they're a script
 * plus a handful of execution options. `scriptContent` is base64-encoded in
 * Graph and needs decoding to be human-readable; everything else is flattened
 * the same schema-agnostic way as other policy types.
 *
 * settingId is namespaced with the policy id so two unrelated scripts never
 * collapse into one setting -- scripts don't "conflict" the way a shared CSP
 * setting does, and treating identical run options across different scripts as
 * an overlap would just be noise.
 */
export function flattenScriptToCspSettings(raw: Record<string, unknown>, policyId: string): CspSetting[] {
  const settings: CspSetting[] = [];
  for (const [key, value] of Object.entries(raw)) {
    if (isNonSettingKey(key)) continue;
    let stringValue: string | undefined;
    if (key === "scriptContent" && typeof value === "string") {
      try {
        stringValue = decodeBase64Text(value);
      } catch {
        stringValue = value;
      }
    } else {
      stringValue = stringifyValue(value);
    }
    if (stringValue === undefined) continue;
    settings.push({
      settingId: `platformScript:${policyId}:${key}`,
      cspArea: "Platform Script",
      displayName: key === "scriptContent" ? "Script content" : friendlyLabel(key),
      value: stringValue,
    });
  }
  return settings;
}

/**
 * Legacy Endpoint Security & Security Baseline policies use the older
 * `deviceManagement/intents` model. Each intent's settings come from a separate
 * `/settings` sub-collection as typed "settingInstance" objects keyed on a
 * `definitionId` (e.g. `deviceConfiguration--windows10EndpointProtectionConfiguration_bitLockerEncryptDevice`)
 * with the value carried on `value` (scalar) or `valueJson` (JSON-encoded).
 * Complex/collection settings nest child instances under `value` -- those are
 * walked so a legacy BitLocker/Defender profile contributes each real setting.
 *
 * The settingId keys on the definitionId (not the policy name), so two legacy
 * intents setting the same thing are detected as a conflict/overlap -- the same
 * cross-policy detection the other normalizers provide.
 */
function intentSettingName(definitionId: string): string {
  const tail = definitionId.split("_").filter(Boolean).pop() ?? definitionId;
  return friendlyLabel(tail);
}

/** Child setting instances of a complex/collection intent setting, from `value` or a JSON `valueJson`. */
function intentChildInstances(inst: Record<string, unknown>): Record<string, unknown>[] | undefined {
  const isInstanceArray = (v: unknown): v is Record<string, unknown>[] =>
    Array.isArray(v) &&
    v.length > 0 &&
    v.every((c) => c !== null && typeof c === "object" && "definitionId" in (c as object));
  if (isInstanceArray(inst["value"])) return inst["value"] as Record<string, unknown>[];
  const vj = inst["valueJson"];
  if (typeof vj === "string" && (vj.startsWith("[") || vj.startsWith("{"))) {
    try {
      const parsed = JSON.parse(vj);
      const arr = Array.isArray(parsed) ? parsed : [parsed];
      if (isInstanceArray(arr)) return arr as Record<string, unknown>[];
    } catch {
      /* not structured -- treated as a scalar below */
    }
  }
  return undefined;
}

/** Scalar value of an intent setting, preferring the typed `value`, falling back to `valueJson`. */
function intentScalarValue(inst: Record<string, unknown>): string | undefined {
  const v = inst["value"];
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return stringifyValue(v);
  const vj = inst["valueJson"];
  if (typeof vj === "string" && vj.length > 0 && vj !== "null") {
    try {
      const parsed = JSON.parse(vj);
      if (parsed === null || typeof parsed === "object") return undefined;
      return stringifyValue(parsed);
    } catch {
      return vj;
    }
  }
  return undefined;
}

/**
 * A legacy intent template setting definition, resolved from Graph
 * `settingDefinitions`: the real Intune display name, an optional direct docs
 * URL, and (for enum settings) the raw-value -> human-label map so a stored code
 * like "xtsAes256" reads as "AES 256bit XTS", matching the Settings Catalog.
 */
export interface IntentSettingDef {
  displayName?: string;
  documentationUrl?: string;
  valueLabels?: Map<string, string>;
}

/**
 * Index a template's flat `settingDefinitions` list by `definitionId` -- Graph
 * flattens parent complex settings and their nested children into one array, so
 * one pass captures every setting's display name, docs URL and enum value labels.
 */
export function indexIntentSettingDefinitions(defs: Array<Record<string, unknown>>): Map<string, IntentSettingDef> {
  const byId = new Map<string, IntentSettingDef>();
  for (const d of defs) {
    const id = d["id"] as string | undefined;
    if (!id) continue;
    let valueLabels: Map<string, string> | undefined;
    for (const c of (d["constraints"] as Array<Record<string, unknown>> | undefined) ?? []) {
      if (!((c["@odata.type"] as string | undefined) ?? "").includes("EnumConstraint")) continue;
      for (const v of (c["values"] as Array<Record<string, unknown>> | undefined) ?? []) {
        const raw = v["value"];
        const label = v["displayName"] as string | undefined;
        // Skip the null/"notConfigured" placeholder rows -- unset settings are dropped anyway.
        if (typeof raw === "string" && raw && label) (valueLabels ??= new Map()).set(raw, label);
      }
    }
    byId.set(id, {
      displayName: d["displayName"] as string | undefined,
      documentationUrl: (d["documentationUrl"] as string | undefined) || undefined,
      valueLabels,
    });
  }
  return byId;
}

/**
 * @param defs Optional map of `definitionId` -> its resolved template definition
 * (real name + enum value labels). Present names/values are used; anything
 * missing falls back to the `intentSettingName` heuristic and the raw value, so a
 * failed/partial definitions fetch degrades gracefully rather than dropping data.
 */
export function flattenIntentSettings(
  instances: Array<Record<string, unknown>>,
  cspArea: string,
  defs?: Map<string, IntentSettingDef>
): CspSetting[] {
  const bySettingId = new Map<string, CspSetting>();
  const visit = (inst: Record<string, unknown>): void => {
    const definitionId = inst["definitionId"] as string | undefined;
    if (!definitionId) return;
    const children = intentChildInstances(inst);
    if (children) {
      children.forEach(visit);
      return;
    }
    const raw = intentScalarValue(inst);
    if (raw === undefined) return;
    // "notConfigured" is Intune's sentinel for "this setting isn't set" -- drop it
    // so unset defaults stay out of the baseline and out of conflict detection.
    if (raw.toLowerCase() === "notconfigured") return;
    const settingId = `endpointSecurity:${definitionId}`;
    if (bySettingId.has(settingId)) return;
    const def = defs?.get(definitionId);
    const displayName = def?.displayName ?? intentSettingName(definitionId);
    const value = def?.valueLabels?.get(raw) ?? raw;
    bySettingId.set(settingId, { settingId, cspArea, displayName, value, docUrl: def?.documentationUrl });
  };
  for (const inst of instances) visit(inst);
  return [...bySettingId.values()];
}

/**
 * Platform for a legacy Endpoint Security intent, from its template's
 * `platformType` (e.g. "windows10AndLater", "macOS"). Legacy Endpoint Security
 * intents are overwhelmingly Windows (BitLocker, Defender AV, Firewall, ASR),
 * so an unknown/absent platformType defaults to Windows rather than "other"
 * (which would hide the policy from every platform tab).
 */
export function platformFromIntentTemplate(platformType: string | undefined): Platform {
  const p = classifyPlatform(platformType);
  return p === "other" ? "windows" : p;
}

/**
 * Whether a `deviceManagement/templates` entry is a security / baseline template
 * -- i.e. an intent built from it is genuinely Endpoint Security or a Security
 * Baseline (BitLocker, Defender, Firewall, ASR, the MDM/Edge/Defender baselines,
 * ...) rather than a legacy device-configuration template (the built-in
 * `deviceConfigurationForOffice365` Email / Device restrictions / Compliance
 * templates). Guards the "(Legacy)" Endpoint Security label so a non-security
 * intent can never be mislabeled -- security baselines carry the
 * `securityBaselineTemplate` OData subtype, and every ES/baseline `templateType`
 * reads as security/baseline (or cloudPC for the Windows 365 baseline).
 */
export function isSecurityIntentTemplate(template: Record<string, unknown>): boolean {
  if (
    String(template["@odata.type"] ?? "")
      .toLowerCase()
      .includes("securitybaselinetemplate")
  )
    return true;
  const type = String(template["templateType"] ?? "").toLowerCase();
  return type.includes("security") || type.includes("baseline") || type === "cloudpc";
}

export interface AssignmentTarget {
  groupId?: string;
  isAllDevices?: boolean;
  isAllUsers?: boolean;
  isExclude?: boolean;
  filterId?: string;
  filterType?: "include" | "exclude";
}

/**
 * Intune assignment targets come in distinct OData types. Critically,
 * `#microsoft.graph.exclusionGroupAssignmentTarget` looks identical to a
 * normal group target (same `groupId` field) but means the OPPOSITE: members
 * of that group are excluded from the policy, even if included by another
 * assignment (e.g. All Devices). Treating it as an include -- which earlier
 * versions of this app did -- silently misattributes excluded policies as
 * applied.
 *
 * Independently, an assignment can also carry an Assignment Filter
 * (`deviceAndAppManagementAssignmentFilterId`/`...FilterType`) that further
 * scopes it to devices matching a rule -- e.g. a policy assigned to All
 * Devices but with an `exclude` filter for "Kiosk Devices" does NOT apply to
 * kiosks, even though the group-level logic alone would say it does.
 *
 * Finally, some assignments reference the built-in All Devices / All Users
 * targets via a plain `groupAssignmentTarget` carrying Intune's well-known
 * GUIDs, rather than the dedicated `allDevices`/`allLicensedUsers` OData types.
 * Those GUIDs aren't real Entra groups, so treating them as one leaves an
 * unresolvable raw GUID in the UI -- map them to the virtual targets instead.
 */
const WELL_KNOWN_ALL_DEVICES_GUID = "adadadad-808e-44e2-905a-0b7873a8a531";
const WELL_KNOWN_ALL_USERS_GUID = "acacacac-9df4-4c7d-9d50-4ef0226f57a9";

export function parseAssignmentTarget(assignment: {
  target?: {
    "@odata.type"?: string;
    groupId?: string;
    deviceAndAppManagementAssignmentFilterId?: string | null;
    deviceAndAppManagementAssignmentFilterType?: string;
  };
}): AssignmentTarget {
  const target = assignment.target;
  const type = target?.["@odata.type"] ?? "";
  const groupId = target?.groupId;
  const wellKnown = groupId?.toLowerCase();
  const filterId = target?.deviceAndAppManagementAssignmentFilterId ?? undefined;
  const filterType =
    target?.deviceAndAppManagementAssignmentFilterType === "include" ||
    target?.deviceAndAppManagementAssignmentFilterType === "exclude"
      ? target.deviceAndAppManagementAssignmentFilterType
      : undefined;
  const filter: Pick<AssignmentTarget, "filterId" | "filterType"> =
    filterId && filterType ? { filterId, filterType } : {};

  if (type.includes("exclusionGroupAssignmentTarget")) return { groupId, isExclude: true, ...filter };
  if (type.includes("allDevices") || wellKnown === WELL_KNOWN_ALL_DEVICES_GUID)
    return { isAllDevices: true, ...filter };
  if (type.includes("allLicensedUsers") || wellKnown === WELL_KNOWN_ALL_USERS_GUID)
    return { isAllUsers: true, ...filter };
  return { groupId, ...filter };
}

/**
 * Classifies an OS platform from any Graph string that encodes one -- a
 * resource @odata.type, a Settings Catalog `platforms` field, or an assignment
 * filter platform enum.
 *
 * Order and keywords matter:
 * - `aosp` counts as Android: AOSP / corporate-owned device types are named
 *   `aospDeviceOwner...` and do NOT contain the string "android", so they'd
 *   otherwise fall through to "other" (and nothing would show for Android).
 * - `windows` is checked BEFORE `ios` because "k[ios]k" -- e.g.
 *   windowsKioskConfiguration -- contains the substring "ios" and would
 *   otherwise be misclassified as iOS.
 * ("ios" covers both iOS and iPadOS in Graph's model.)
 */
function classifyPlatform(raw: string | undefined): Platform {
  const value = (raw ?? "").toLowerCase();
  if (value.includes("android") || value.includes("aosp")) return "android";
  if (value.includes("macos")) return "macos";
  if (value.includes("windows")) return "windows";
  if (value.includes("ios")) return "ios";
  return "other";
}

/** Platform from a deviceConfiguration / deviceCompliancePolicy @odata.type. */
export function platformFromOdataType(odataType: string | undefined): Platform {
  return classifyPlatform(odataType);
}

/** Platform from a Settings Catalog (configurationPolicies) `platforms` field. */
export function platformFromSettingsCatalog(platforms: string | undefined): Platform {
  return classifyPlatform(platforms);
}

/** Platform from an Assignment Filter's platform enum (e.g. "windows10AndLater", "androidAOSP"). */
export function platformFromAssignmentFilter(platform: string | undefined): Platform {
  return classifyPlatform(platform);
}

interface RuleClause {
  property: string;
  op: "startsWith" | "eq";
  value: string;
  /** True when this came from the `-any (_ -op "value")` collection form, e.g. devicePhysicalIds entries. */
  isAnyCollection: boolean;
}

/** A clause value like `[ZTDid]` or `[OrderID]` with nothing after the closing bracket -- "has any entry of this tag type" rather than a specific one. */
const BARE_TAG = /^\[[^\]]+\]$/;

/**
 * Multi-valued identity collections Intune/Autopilot populate on a device --
 * currently just devicePhysicalIds (Graph also accepts the differently-cased
 * "devicePhysicalIDs" in some rule exports). Several distinct tag-prefixed
 * entries (ZTDid, OrderID, GroupTag, PurchaseOrderId, SerialNumber, ...) are
 * written into this same array together at Autopilot enrollment, so two
 * `-any` clauses against it using different tags aren't competing
 * alternatives -- a real device can, and typically does, satisfy both at
 * once.
 */
const MULTI_TAG_COLLECTION_PROPERTIES = new Set(["devicephysicalids"]);

/**
 * Extracts simple `device.<property> -startsWith "value"` / `-eq "value"`
 * clauses (including the `-any (_ -startsWith "value")` form used for
 * collection properties like devicePhysicalIds) from an Entra dynamic group
 * membership rule. This is NOT a full parser for the rule language --
 * boolean structure (and/or/not), other operators (-contains, -match, -in,
 * etc.), and non-device properties are ignored. It only extracts what's
 * needed to detect the implication patterns below.
 */
function parseMembershipRuleClauses(rule: string | undefined): RuleClause[] {
  if (!rule) return [];
  const pattern = /device\.(\w+)\s*(-any\s*\(\s*_\s*)?-(startsWith|eq)\s*"([^"]*)"/gi;
  const clauses: RuleClause[] = [];
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(rule))) {
    clauses.push({
      property: match[1].toLowerCase(),
      op: match[3].toLowerCase() as "startsWith" | "eq",
      value: match[4],
      isAnyCollection: Boolean(match[2]),
    });
  }
  return clauses;
}

/**
 * Whether every real device that satisfies `selectedRule` is GUARANTEED to
 * also satisfy `otherRule`, based on the extracted clauses. Two patterns are
 * recognized:
 *
 * 1. Same property, prefix relationship: if the selected clause's value
 *    starts with the other clause's value, anything matching the (narrower)
 *    selected clause necessarily matches the (broader) other clause too --
 *    e.g. selecting a group scoped to OrderID "SALES-KIOSK-SINGLE" implies
 *    membership in a broader group scoped to "SALES-KIOSK".
 *
 * 2. Same multi-tag identity collection (e.g. devicePhysicalIds), other
 *    clause is a bare tag wildcard ("[ZTDid]" with nothing after it, i.e.
 *    "has any entry of this tag type"): implied by ANY other `-any` clause
 *    against that same collection, regardless of tag, since these arrays are
 *    populated with multiple tag types together at Autopilot enrollment --
 *    e.g. selecting an OrderID-scoped Kiosk group implies membership in a
 *    generic "is this device Autopilot-enrolled" group scoped to a bare
 *    "[ZTDid]" check, because a Kiosk device is itself Autopilot-enrolled
 *    and therefore also carries a ZTDid entry.
 *
 * Deliberately conservative/best-effort: only handles single-clause-vs-single-clause
 * matches. Rules with "and"/"or"/"not" combinators are still scanned (the
 * regex finds all clauses regardless of structure), which can occasionally
 * produce a false positive for rules that "and" together unrelated clauses --
 * this is why implied groups are surfaced to the user for verification
 * rather than silently merged into the simulation.
 */
/**
 * Any `device.` / `user.` property reference OTHER than devicePhysicalIds.
 *
 * Implication is only provable over the identity-collection clauses this module
 * understands ([OrderID] / [ZTDId] in devicePhysicalIds). The moment a rule
 * brings in another property -- ownership, OS type, model, trust type, an
 * exclusion by deviceId -- membership depends on a condition we cannot evaluate,
 * so no implication can be claimed. Tested against the RAW rule rather than the
 * parsed clauses so that conditions the clause parser doesn't recognise
 * (`-contains`, `-ne`, `-notContains`, ...) still disqualify the rule instead of
 * being silently ignored.
 */
const NON_PHYSICAL_ID_PROPERTY = /\b(?:device|user)\.(?!devicePhysicalIDs?\b)\w+/i;

function isPurePhysicalIdRule(rule: string): boolean {
  return !NON_PHYSICAL_ID_PROPERTY.test(rule);
}

export function ruleImplies(selectedRule: string | undefined, otherRule: string | undefined): boolean {
  if (!selectedRule || !otherRule) return false;
  // Both rules must be built solely from devicePhysicalIds clauses. Without this
  // guard, two unrelated rules that merely SHARE a condition (e.g. both scoped to
  // `deviceOwnership -eq "Company"`) were reported as implying each other -- which
  // made e.g. a Windows group imply a macOS one, in both directions.
  if (!isPurePhysicalIdRule(selectedRule) || !isPurePhysicalIdRule(otherRule)) return false;

  const selectedClauses = parseMembershipRuleClauses(selectedRule);
  const otherClauses = parseMembershipRuleClauses(otherRule);
  if (selectedClauses.length === 0 || otherClauses.length === 0) return false;

  // Pure physical-id rules are single clauses or `or`-chains, so treat them as
  // such: EVERY branch of the selected rule must land in SOME branch of the other
  // one. (Using `some` on the selected side would claim implication when only one
  // branch qualifies -- a device matching a different branch wouldn't be a member.)
  return selectedClauses.every((selected) =>
    otherClauses.some((other) => {
      if (selected.property !== other.property) return false;
      if (selected.value.length === 0 || other.value.length === 0) return false;

      if (
        selected.isAnyCollection &&
        other.isAnyCollection &&
        MULTI_TAG_COLLECTION_PROPERTIES.has(other.property) &&
        BARE_TAG.test(other.value)
      ) {
        return true;
      }

      if (other.op === "eq") return selected.op === "eq" && selected.value === other.value;
      // other.op === "startsWith": anything starting with `selected.value`
      // also starts with `other.value` iff `other.value` is a prefix of it.
      return selected.value.startsWith(other.value) && selected.value !== other.value;
    })
  );
}

export const VIRTUAL_GROUP_ALL_DEVICES = { id: "virtual-all-devices", displayName: "All Devices", isVirtual: true };
export const VIRTUAL_GROUP_ALL_USERS = { id: "virtual-all-users", displayName: "All Users", isVirtual: true };

/**
 * Maps Intune's well-known All Devices / All Users GUIDs to the virtual group
 * ids. Use this on any groupId collected straight from Graph (e.g. the macOS
 * shell-script `groupAssignments` shape, which carries a raw `targetGroupId`
 * and never passes through parseAssignmentTarget) so those built-in targets
 * don't surface as unresolvable raw GUIDs. Any other id is returned unchanged.
 */
export function mapWellKnownGroupId(groupId: string): string {
  const g = groupId.toLowerCase();
  if (g === WELL_KNOWN_ALL_DEVICES_GUID) return VIRTUAL_GROUP_ALL_DEVICES.id;
  if (g === WELL_KNOWN_ALL_USERS_GUID) return VIRTUAL_GROUP_ALL_USERS.id;
  return groupId;
}
