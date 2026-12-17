# v4 design note: Landing check

Status: built on branch `claude/v4-landing-check-5f496c`, inside the
Assignment Manifest as Kevin approved. Checked in the demo build and against
Kevin's tenant on the self-hosted server (2026-12-01). The browser (delegated)
build shares the same reader but has not been run against a tenant.

Kevin's decisions (2026-12-01): 75% and above is critical; no third tab, it goes
in the Assignment Manifest; no new permission; compliance policies and platform
scripts are in scope.

## What it is for

Kevin's brief: "Landing check, maybe a third tab. main goal is to surface
problematic settings and apps that are not applying or applying inconsistently
with errors."

Everything else in Preflight predicts what an endpoint *should* receive. The
Landing check reports what Intune says *did* happen. It lists the settings and
apps that fail on some share of the devices they target, ranked by that share.

## Data source

Intune's status data comes from the `deviceManagement/reports` actions on
Graph **beta**: the same report actions the admin center's own blades call.
Each is a `POST` that only reads. The response is a table
(`Schema` + `Values` + `TotalRowCount`) and pages with `top`/`skip`.

All of these were probed read-only against Kevin's tenant on 2026-12-01 with
the self-hosted app registration, and all returned 200.

| Need | Action (beta) | Filter | Calls |
| --- | --- | --- | --- |
| Which configuration profiles have errors or conflicts | `getConfigurationPolicyNonComplianceSummaryReport` | none | 1 (paged) |
| One profile's device counts, **including in progress** | `getConfigurationPolicyDeviceSummaryReport` | `((PolicyBaseTypeName eq '<base>') and (PolicyId eq '<id>'))` | 1 per problem profile |
| Per-setting counts, Settings Catalog and Endpoint security | `getConfigurationPolicySettingsDeviceSummaryReport` | `(PolicyId eq '<id>')` | 1 per problem profile |
| Per-setting counts, templates, custom and ADMX | `getDeviceConfigurationPolicySettingsSummaryReport` | `(PolicyId eq '<id>')` | 1 per problem profile |
| Which compliance policies have errors or conflicts (non-compliant counted apart) | `getCompliancePolicyNonComplianceSummaryReport` | none; rows kept only when `PolicyBaseTypeName` is a compliance policy | 1 (paged) |
| Per-setting compliance counts | `getDeviceStatusSummaryByCompliancePolicySettingsReport` | `(PolicyId eq '<id>')` | 1 per problem policy |
| Each platform script's run counts | `GET deviceManagementScripts/{id}/runSummary`, `GET deviceShellScripts/{id}/runSummary` | none | 1 per script |
| Intune's error code and description for a failing script | `GET …/{id}/deviceRunStates?$select=runState,errorCode,errorDescription` | none: Graph ignores a `runState` filter, so failed rows are picked out locally from one page of up to 1,000 | 1 per failing script |
| Every app's install counts | `getAppsInstallSummaryReport` | none | 1 (paged) |
| Intune's error code and text for a failing app | `retrieveDeviceAppInstallationStatusReport` | `(ApplicationId eq '<id>') and (InstallState eq '2')` | 1 per failing app (paged, capped) |

Notes from the probes:

- The non-compliance summary lists only the profiles with something to report,
  not every profile (6 of 143 in Kevin's tenant), so the per-profile calls are
  bounded by the number of *problem* profiles, not by the tenant's size.
- The summary has no in-progress column. The per-profile device summary does
  (`NumberOfInProgressDevices`), and it is what the denominator is built from.
- `getConfigurationPolicyDeviceSummaryReport` answers 400 unless the filter
  names the profile's `PolicyBaseTypeName` as well as its id.
- The app device report rejects `AppInstallState` in a filter. `InstallState eq '2'`
  selects the failed rows. Each failed row carries `HexErrorCode` and
  `AppInstallStateDetails_loc`, Intune's own sentence for the failure
  ("The application was not detected after installation completed
  successfully").
- The compliance summary also lists some Administrative Templates profiles (an
  Intune quirk seen in Kevin's tenant), so rows are kept only when their base
  type is a compliance policy. Its columns match the configuration summary:
  not applicable, compliant, **non-compliant**, error and conflict.
- A script's `runSummary` has success and error counts for devices and users,
  and **no pending count**. Its `deviceRunStates` carry `resultMessage`, the
  script's own output, which Preflight never selects: it can hold anything the
  script printed.
- `getDeviceInstallStatusReport`, which older blog posts name, no longer exists
  ("Resource not found for the segment").

### Rejected

- **`exportJobs`** (the v1.0 export API): creating a job needs
  `DeviceManagementConfiguration.ReadWrite.All`, `DeviceManagementApps.ReadWrite.All`
  or `DeviceManagementManagedDevices.ReadWrite.All`
  ([Create deviceManagementExportJob](https://learn.microsoft.com/graph/api/intune-reporting-devicemanagementexportjob-create?view=graph-rest-1.0)).
  That breaks the read-only rule. It is also asynchronous, and it hands back a
  ZIP on blob storage that the browser build would have to fetch across origins.
- **`getCachedReport`**: it reads a cached report that something must first
  create under `cachedReportConfigurations`, and creating one is a write.
- **`deviceStatusOverview` / `deviceSettingStateSummaries`** (v1.0, legacy
  device configurations and compliance only): Settings Catalog policies, which
  are most of a modern tenant (121 of 143 in Kevin's), have no equivalent.

### Reliability

- These are **beta** actions. They are documented on Learn but have empty
  parameter tables. Column names are read from the response's `Schema` by name,
  never by position, and a missing column reads as "not reported" rather than 0.
- The counts are Intune's report data, and Intune refreshes it on its own
  schedule. A device that checked in a minute ago may not be in it yet. The tab
  says when *Preflight* read the data, and says that Intune's numbers can lag.
- A profile's device count and its settings' counts do not always agree. In
  Kevin's tenant a custom profile reports 2 error devices while its only setting
  reports 1. Both are shown as Intune reports them. A setting's failing count is
  capped at the profile's targeted count, so a share can never pass 100%.
- Throttling: the report actions share Intune's service limits. Reads run at the
  client's normal concurrency and reuse its 429/Retry-After handling.

### Permissions

Each action's Learn page lists the same alternatives: **one of**
`DeviceManagementConfiguration.Read.All`, `DeviceManagementApps.Read.All` or
`DeviceManagementManagedDevices.Read.All` (or their ReadWrite forms). See
[getConfigurationPolicyNonComplianceSummaryReport](https://learn.microsoft.com/graph/api/intune-reporting-devicemanagementreports-getconfigurationpolicynoncompliancesummaryreport?view=graph-rest-beta),
[getConfigurationSettingNonComplianceReport](https://learn.microsoft.com/graph/api/intune-reporting-devicemanagementreports-getconfigurationsettingnoncompliancereport?view=graph-rest-beta)
and [getCachedReport](https://learn.microsoft.com/graph/api/intune-reporting-devicemanagementreports-getcachedreport?view=graph-rest-beta).

So, per the documentation, **no new permission is needed**:

- configuration status reads under `DeviceManagementConfiguration.Read.All`,
  which Preflight already requires;
- app status reads under `DeviceManagementApps.Read.All`, which the Apps view
  already asks for as optional.
- compliance status reads under `DeviceManagementConfiguration.Read.All` too;
- script run status reads under `DeviceManagementScripts.Read.All`, which the
  tenant load already uses (optional) for Platform Scripts.

Kevin agreed (2026-12-01): build on the existing permissions. On a refusal the
UI names `DeviceManagementManagedDevices.Read.All` as the fix, and nothing is
added to `/connect/`.

**Least privilege not proven in a tenant.** Kevin's self-hosted app registration already holds
`DeviceManagementManagedDevices.Read.All`, so a 200 there cannot show that the
narrower permission is enough. The design therefore treats each half as
optional on its own. If Graph answers 401/403, that half of the tab says the
read was refused and names `DeviceManagementManagedDevices.Read.All` as the
permission Learn lists as the alternative. Every other tab is unaffected. The
public `/connect/` page and its setup script are **not** changed on this
branch. If a tenant test shows the extra permission is needed, add it there at
release time, as optional.

Delegated (browser build): the report actions also need the signed-in admin to
hold an Intune role that can read reports. Read Only Operator is the least
privileged built-in role that can
([Intune reports](https://learn.microsoft.com/intune/device-management/reports/overview#who-can-access-the-data)).
A 403 there may be the role, not the app's consent, and the message says so.

## Severity

Share failing = devices failing ÷ devices targeted, where:

- **failing** is Intune's *error* plus *conflict* count for a setting, profile
  or compliance policy, its *failed* count for an app, and its *error* count for
  a script;
- **targeted** is every device Intune counts for it *except* not applicable:
  succeeded, error, conflict, not compliant and in progress for a profile or
  policy; installed, failed, pending and not installed for an app; succeeded
  and error for a script.

**Not applicable** devices are left out of both numbers and shown on their own.
**Pending / in progress** devices are in the denominator, because they are
targeted, but they are never counted as failing. They are shown on their own
too.

**Not compliant is not a failure.** For a compliance policy, a non-compliant
device means the policy applied and found the device short. That is the policy
working. Those devices are targeted, shown on their own as "Not compliant", and
never counted as failing or used for severity. Only Intune's error and conflict
states are. A configuration profile row never shows a non-compliant count.

| Share failing | Severity (Kevin's bands) |
| --- | --- |
| under 5% | Low |
| 5% to under 30% | Medium warning |
| 30% to under 75% | High warning |
| 75% and above | Critical error |

## Where it lives

**Inside the Assignment Manifest** (Kevin, 2026-12-01: a third tab would be
"overdoing it for a small-ish feature add", and Landing goes hand in hand with
the Manifest). It is laid out so the Manifest does not get crowded. A sketch was
mocked on the live demo, Kevin approved it, and it is built:

1. **A "Groups | Landing" switch** beside Export, with the count of critical
   and high findings on it. Landing swaps the Manifest body for the ranked list.
   It uses the Manifest's own platform selector, which already scopes it to one
   OS, so there is no second platform filter. Its own filters: severity, and
   All / Policies / Apps / Scripts.
2. **Group rows:** a small coloured dot and count after the group name, only
   when policies assigned *directly* to the group have problems. Inherited ones
   are left out, or every group would light up from All Devices.
3. **Expanded group detail:** a severity badge on each policy row Intune
   reports failing ("CRITICAL · 9 of 10 failing"). It opens the Landing view
   filtered to that policy, with its failing settings.

Apps and scripts are not rows in the Manifest today, so their problems appear
only in the Landing view.

The Manifest reads Intune's status reports in the background when it opens,
so the group table never waits for them; the switch shows a spinner until they
arrive. They are read once per tenant load and kept across platform switches.

## What a row shows

- the setting (or "Whole profile" when Intune gives no per-setting breakdown),
  the compliance setting or policy, the app, or the script;
- the source profile or app, with the existing **Open in Intune** link when
  Preflight knows the object's address;
- platform;
- devices failing / devices targeted, the share, and the severity;
- the states Intune reported (error, conflict, failed), and pending and not
  applicable on their own;
- for compliance, the non-compliant count on its own, labelled as not a failure;
- for apps and scripts, Intune's error codes and its own wording, with how many
  devices reported each.

Filter by platform and severity. Ranked by severity, then share, then devices
failing.

## Honesty rules

- Numbers are Intune's, labelled as Intune's. Preflight adds only the share and
  the severity band, and says how it works them out.
- The tab shows when Preflight read the data.
- No cause is ever inferred. For a configuration setting Preflight shows the
  state Intune reports (error or conflict) and nothing more. For an app it
  quotes Intune's code and text.

## Scope for v4

In: configuration profiles (Settings Catalog, Endpoint security, device
configuration templates, custom OMA-URI, Administrative Templates), compliance
policies (Intune's error and conflict states only), apps, and platform scripts
(Windows PowerShell and macOS shell).

Out, for now:

- **Remediations** (`deviceHealthScripts`): detection and remediation results
  are a different shape from a script run.
- **Per-device drill-down.** Device names are personal data, and the
  admin center already has that view. Rows link to it instead.

## Demo

The sample tenant gets made-up status counts for some of its own policies and
apps, one per severity band and some with pending and not applicable devices,
so every state of the tab can be seen without a tenant. Two compliance policies
show non-compliance kept apart from errors. The sample tenant has no platform
scripts, so two script rows exist only in the Landing sample data, with made-up
ids and no Open in Intune link.

## Follow-ups noticed

- Not Landing work: on the Manifest, clicking a group row near the bottom of the
  window scrolls the page by about 40px, which shows the hidden "groups
  selected" bar. This happened before this branch.
