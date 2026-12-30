# Features

A walkthrough of what Intune Preflight does. Two tabs: the **Endpoint Preflight** simulator (what would *this device* get — its settings and its apps) and the **Assignment Manifest** (which groups carry which policies, tenant-wide). From the full merged baseline panel, **OIB Compare** lines production up against the Open Intune Baseline, setting by setting.

> Everything here is read-only. The tool never writes to your tenant.

- [Endpoint Preflight — the simulator](#endpoint-preflight--the-simulator)
  - [Start from a real device](#start-from-a-real-device)
  - [Entra group assignment](#entra-group-assignment) — nested groups, dynamic rules, enrollment profile names
  - [Autopilot Group Tag simulation](#autopilot-group-tag-simulation-v1)
  - [Assignment Filter simulation](#assignment-filter-simulation)
  - [Collapsed vs. Detail view](#collapsed-vs-detail-view) · [Hide a group's policies](#hide-a-groups-policies)
  - [Policy Waitlist](#policy-waitlist--what-if-i-assigned-this)
  - [Merged baseline](#merged-baseline--policy-drill-down) · [CSP paths](#csp-paths--oma-uris) · [Conflicts & overlaps](#policy-overlap--conflict-detection-windows)
  - [Autopilot profile associations](#autopilot-profile-associations-v1--v2)
  - [Apps for this endpoint](#apps-for-this-endpoint)
  - [Open in Intune](#open-in-intune) · [Platform support](#platform-support)
- [Assignment Manifest](#assignment-manifest)
- [Snapshots](#snapshots): save a tenant to a file, compare it later, review another tenant, check setting coverage
- [OIB Compare](#oib-compare): migrate to the Open Intune Baseline, or audit against it
- [Built for real tenants](#built-for-real-tenants) — refreshing, large tenants, incomplete loads

---

# Endpoint Preflight — the simulator

Describe an endpoint, and the tool resolves every policy that would land on it — the way Intune resolves it, including excludes, filters, and inheritance.

![Endpoint simulator overview](img/01-simulator-overview.png)

_The full flow: configured endpoint → Autopilot enrollment → Entra groups → the policies each group brings._

**The screen is three columns, in the order you use them.**

| Column | What it is |
|---|---|
| **Simulated endpoint** (left) | The inputs: OS, Autopilot and Group Tag, device filters, the Entra groups, and the Policy Waitlist. It scrolls on its own and collapses to a strip with **«** when you want the width. |
| **The diagram** (middle) | How the endpoint resolves. It always has the full height — nothing you open on the left resizes it. A **Policies / Apps** switch chooses what it draws. |
| **Results** (right) | What the endpoint gets: the **Baseline** tab (merged settings) and the **Apps** tab. Switching tabs switches the diagram with it. |

On a phone-width screen the left column becomes a one-line summary of the endpoint with an **Edit** button, and the results open as panels over the diagram.

## Start from a real device

This is optional: everything else works on an endpoint you build by hand. When there is a real machine to compare with, type the start of its name under **Start from a real device (optional)** and pick it. The search lists only devices Intune actively manages: enabled in Entra, enrolled in Intune (not registered-only, and not managed by Configuration Manager alone or another MDM), and signed in within the last 90 days. A line under the results counts the name matches it left out. The endpoint is set from what Entra holds for that device: its platform, whether it is registered with Autopilot, its Group Tag, and **every group it is in, including through nested groups**. A note under the search says how many of those groups this tenant assigns anything to, lists the ones it doesn't, and shows the device's enrollment profile name in quotes, so a stray space is visible.

![Start from a real device: search by name, pick one, and the platform, Autopilot, Group Tag and groups are set from it](img/gif-02-real-device.gif)

_Type the start of a name and pick the device. The endpoint switches from Android to Windows, ticks Autopilot with the device's Group Tag, and ticks the groups it is in, each marked **✓ in device**._

It answers the question a hand-built endpoint can't: which groups a real machine is actually in. Everything it sets stays editable, so it is a starting point for a what-if, not a lock. Picking a Mac while you were simulating a Windows Autopilot device switches the platform to macOS and clears the Windows-only settings. If Entra reports an OS Preflight doesn't simulate (Linux, say, or none at all), the platform is left as it was and the note says so in amber. Device filters are set too: each of the tenant's device Assignment Filters for the platform is evaluated **by Intune itself**, the same check as **Preview devices** on a filter in the admin center, and the ones the device matches are ticked. The note names them, or says the device matches none. If Intune can't evaluate them, the note says so in amber and the filters are left for you to tick. Managed-app filters (for app protection) are skipped, since they judge an app, not the device.

It needs `Device.Read.All`, which is optional. Without it the search names the permission and the rest of the tool is unaffected. The sample tenant has no real devices, so in demo mode the search says so.

## Entra group assignment

Pick the Entra security groups the endpoint is associated with. Policies resolve live as you select — you see the merged result immediately, not after a device check-in.

**Device *and* user groups are both resolved.** Any Entra group referenced by an assignment is selectable, so a policy targeted at a user group resolves exactly like one targeted at a device group. The tool doesn't model a specific user identity (it never evaluates whether a named user is in a group) — you tell it which groups are in play, and it does the assignment math from there.

![Selecting Entra groups](img/02-entra-groups.png)

_The endpoint sidebar. Search and tick the groups an endpoint belongs to; selected groups rise to the top. **All Devices** and **All Users** always apply and are added automatically. Each dynamic group's membership rule is one click away under **rule**._

Several things happen automatically:

- **All Devices / All Users** are always in play — every device inherits them, so they're always shown.
- **Exclude wins.** If any selected group is excluded from a policy, that policy is dropped from the applied set and shown as an exclude — never silently omitted, and never wrongly counted as applied.
- **Nested groups.** Intune counts a member of a group inside an assigned group as a member of the assigned group. Selecting a group also selects every group it sits inside, marked **nested · via** the group that brought it in. Untick one to see the device without it; it stays off until you tick a group inside it again, and it goes away by itself when nothing selected is inside it any more. A group nothing is assigned to but that sits inside one that is, such as an Autopilot dynamic group inside a static group, is listed and marked **nested only**, because it is how a device gets there.
- **Dynamic groups the tool can't judge.** Each dynamic rule is evaluated three ways: *member*, *not a member*, or *can't tell*. Only what the simulator models is evaluated: Autopilot registration and Group Tag (`devicePhysicalIds`), and the OS when it is Windows (`deviceOSType -eq "Windows"`). Anything else (enrollment profile, OS version, model, ownership, category, extension attributes, user properties) is *can't tell*, and `and`/`or`/`-not` only settle a rule when the known parts decide it regardless. An unticked group the tool can't judge is marked **may include** and sorted up for review, just below the selected and matching groups, and a line above the list counts them; an unticked group whose rule says the device *is* a member is marked **rule matches**; a ticked group whose rule rules the device out is marked **rule says no**. Once you start from a real device, its actual memberships replace all of this and the groups it is in are marked **✓ in device**.
- **Enrollment profile names that match no profile.** A dynamic rule that compares `device.enrollmentProfileName` with a name no Windows Autopilot profile or device preparation policy has is marked **profile name not found** — usually a profile renamed after the rule was written. When the only difference is spaces at the start or end, it is marked **profile name: spaces differ**: Entra ignores case in that comparison but not spaces, so a profile named with a trailing space never matches a rule written without one. For an exclusion (`-ne`, `-notIn`), either case means the device is not excluded. Apple and Android enrollment profiles are not checked.

  The same check runs over **every dynamic group in the tenant**, not only the ones something is assigned to, because a group waiting for its first assignment is where a broken rule sits unnoticed. Those results are a collapsed line above the group list, naming each group, whether anything is assigned to it, and the names involved, printed in quotes with spaces kept. For a group nothing is assigned to there is no platform to go by, so its rule is only checked when it is evidently about Windows: it tests `deviceOSType` against Windows, or another of its names is a current Autopilot profile. A name kept on purpose, to keep excluding devices enrolled before a rename, is listed too; read it as "verify", not "wrong".
- **Implied groups.** Selecting a dynamic group whose rule logically *guarantees* membership in a broader one adds that group too, flagged **"Implied by rule"** so you can eyeball it against Entra. This is deliberately narrow: it only fires between rules built **solely** from `devicePhysicalIds` clauses — a narrower Group Tag prefix implying a broader one (`SALES-KIOSK-MULTI` ⇒ `SALES-KIOSK`), or any Autopilot-tagged group implying a bare `[ZTDId]` group. The moment a rule mixes in another condition (ownership, OS type, device model), membership depends on something the tool can't evaluate, so **no implication is claimed** — two rules merely *sharing* a condition are not related.

## Autopilot Group Tag simulation (V1)

Flag the endpoint as an Autopilot device and enter its **Group Tag**. Each dynamic group is classified against the tag and the list re-sorts so the relevant ones rise to the top (selected → matches → conditional → rest), with each group's `[OrderID]` scope shown inline (e.g. `KIOSK*`) and matches fading in.

![Autopilot Group Tag simulation](img/03-autopilot-group-tag.png)

_Set the Group Tag and the matching dynamic groups float to the top and select themselves, each badged so you can verify it._

**Three match states — surfaced, not guessed:**

- **`group tag`** — the rule's `[OrderID]` clause confidently matches the tag, and nothing else in the rule needs evaluating. **Auto-selected.**
- **`+ conditions`** — the tag matches, but the rule *also* hinges on a property a Group Tag can't decide (`deviceOSVersion`, `deviceCategory`, enrollment profile, …). **Not auto-selected** — the full membership rule is shown so you can decide, or start from a real device to see its actual groups. A rule whose other parts can't change the answer — the tag clause sits in an `or`, say, or the other part is a Windows OS check the tool does evaluate — is a plain match and is selected.
- **`conditional`** — the tag is referenced but the flat evaluator can't confirm the combined rule (e.g. two ANDed `[OrderID]` tags). **Surfaced but not auto-selected** — review the rule and tick it if it applies.

> **Why not a full evaluator?** Auto-selection reads the `[OrderID]` (Group Tag) and `[ZTDId]` (Autopilot-joined) clauses in `device.devicePhysicalIds` (`-eq` / `-startsWith`, plus `-contains` for `[ZTDId]`). Other device properties can't be evaluated from a Group Tag alone, so rather than pretend to be Entra's membership engine, the tool **shows the rule and the match state** and lets you judge. When the answer matters, [start from a real device](#start-from-a-real-device): its actual memberships replace the judgement. See [ROADMAP.md](../ROADMAP.md) for what more could be modelled.

**`or` is handled correctly, with operator precedence.** A bare `[ZTDId]` clause is satisfied by *every* Autopilot-registered device, so whenever it stands as a top-level `or` branch the group is selected — any satisfied branch grants membership. Entra applies standard precedence (`and` binds tighter than `or`), so this very common real-tenant shape resolves as `(ownership and trust and appId and osType) or (ZTDId)` — and an Autopilot device is a member via that last branch regardless of the `and` chain:

```
(device.deviceOwnership -eq "Company") and (device.deviceTrustType -eq "AzureAD")
  and (device.deviceManagementAppId -contains "0000") and (device.deviceOSType -eq "Windows")
  or (device.devicePhysicalIDs -any (_ -contains "[ZTDId]"))
```

An `and` **inside the ZTDId branch itself** is the opposite case — membership would also depend on a condition this evaluator can't check, so the group is left for manual selection rather than risking a false positive:

```
(device.devicePhysicalIDs -any (_ -contains "[ZTDId]"))
  and (device.deviceModel -not -startsWith "Cloud PC")     ← not auto-selected
```

A `[ZTDId]` pinned to a specific device (`"[ZTDId]:<guid>"`) doesn't count as "any Autopilot device" either.

## Assignment Filter simulation

Choose which Intune Assignment Filters the simulated device matches. Policies scoped by a filter re-resolve accordingly — and the two filter directions are treated as the opposites they are:

| Filter type | Drops the policy when… | Reads as |
|---|---|---|
| **Exclude** | the device **matches** the filter | "this device matches *Kiosk Devices*, which this policy excludes" |
| **Include** | the device **does not match** the filter | "only applies to devices matching *VPN-Eligible*, this device doesn't" |

That distinction matters: an **All Devices assignment with an include filter** looks like it applies to everything, but actually only targets the filtered subset — the tool says so explicitly instead of just reporting "excluded."

## Collapsed vs. Detail view

The diagram groups policies by type by default, so a 150-policy tenant stays readable. Toggle **Detail view** to expand every policy into its own node.

![Detail view](img/04-grouped-vs-detail.png)

_Detail view — every applied policy as its own node, coloured by type. Excluded policies are drawn dashed in red._

## Hide a group's policies

Click any Entra group in the diagram to hide the policies it contributes. Useful for isolating what a *single* group is responsible for when several overlap.

![Hiding a group's policies](img/05-hide-group.png)

_Click a group to fold away its policies; click again to bring them back._

## Policy Waitlist — "what if I assigned this?"

Policies that exist in your tenant but are assigned to **nothing** never show up in a normal simulation. The **Policy Waitlist** — the last section of the endpoint sidebar, since it is one more input to the endpoint — lists them and lets you pull any of them into the simulation to preview the impact before you ever create the assignment.

![Policy Waitlist](img/06-policy-waitlist.png)

_Unassigned policies waiting to board, at the foot of the sidebar. Tick one — or **All** — and it joins the diagram on a dashed orange "No assignment" line, and its settings join the baseline._

## Merged baseline & policy drill-down

The heart of the tool: every CSP setting from every applied policy, merged. The **Baseline** tab beside the diagram shows it by CSP area, with conflicts and overlaps badged on each area, so you watch it change as you tick groups. **Open ↗** expands it into the full filterable grid.

![Merged baseline](img/07-merged-baseline.png)

_Every setting from every applied policy, merged, filterable, and traceable back to its source policy._

- **Drill down from anywhere** — click a policy type bubble or an individual policy in the diagram to open the baseline scoped to it.
- **Resizable columns and a column picker** — show and hide columns Intune-style; your layout persists.
- **Source tracing** — every setting shows which policy set it, and where that policy has a page in the admin center its name is a link to it (see [Open in Intune](#open-in-intune)).
- **Human-readable names and values** — Settings Catalog settings resolve to their real display names and option labels (e.g. "Enabled") rather than raw definition IDs.
- **Export** — an Excel workbook, CSV or JSON of the full merged baseline, from one **Export ▾** menu.

## CSP paths & OMA-URIs

Each setting carries its real **CSP path** (e.g. `./Device/Vendor/MSFT/BitLocker/RequireDeviceEncryption`) plus a direct **Microsoft Learn** documentation link, so you can jump from "this setting applies" to "here's what it actually does."

![CSP path with Microsoft Learn link](img/08-csp-paths.png)

_The CSP path column, with a per-setting link to the Microsoft Learn documentation for that CSP._

**Windows Custom (OMA-URI) profiles** are handled as first-class settings: each `omaSettings` entry is keyed on its OMA-URI, so two custom profiles writing the same URI are correctly detected as a genuine conflict or overlap — not treated as unrelated.

## Policy overlap & conflict detection (Windows)

When two applied policies touch the same setting, the tool distinguishes:

- **Conflict** — same setting, **different** values. A real disagreement Intune will resolve silently; you want to know.
- **Overlap** — same setting, **same** value. Not a problem, but redundant configuration worth cleaning up.

![Conflicts and overlaps](img/09-conflicts-overlaps.png)

_Genuine conflicts and redundant overlaps, surfaced separately with every contributing policy._

### Legacy policy collisions (cross-model)

Native conflict/overlap detection keys each setting on an id derived from its policy **model**, and the models don't share an id space — so the same underlying CSP configured through a **legacy device-config template** *and* a **Settings Catalog** policy (or an OMA-URI custom profile) slips past it entirely, reporting `0 conflicts` even though the device gets both. This is common mid-migration.

The tool catches these separately as **legacy policy collisions**: each setting resolves a canonical `cspNode` — exact for Settings Catalog and OMA-URI (they carry a real CSP path), and via a curated, Microsoft-docs-grounded **template → CSP crosswalk** for legacy templates — and any CSP touched by two different models is surfaced as a **duplicate** (same value), **conflict** (different), or **verify** (values that can't be compared). A count sits next to conflicts/overlaps, a **Legacy collisions** filter lists them, and a one-line disclaimer nudges migrating the legacy template to the Settings Catalog (the real fix). It's **best-effort over common settings** — the crosswalk is a hand-verified set, not every CSP.

> **Windows only.** Value-level comparison isn't trustworthy on other platforms yet — macOS `.mobileconfig` profiles share metadata that reads as false overlaps, and the common one-concern-per-macOS-compliance-policy pattern produces false conflicts. Both flags (and cross-model collisions) are therefore suppressed off Windows. **The merged baseline itself still renders on every platform** — only the conflict/overlap flags are Windows-scoped. See [ROADMAP.md](../ROADMAP.md).

## Autopilot profile associations (V1 & V2)

Autopilot appears as an **enrollment stage** under the endpoint card, showing which deployment profile the device would enroll through.

![Autopilot V1 and V2 associations](img/10-autopilot-v1-v2.png)

_Autopilot V1 deployment profiles and V2 device-preparation policies, with the groups they target. Cards are collapsed by default — click to expand the deployment settings._

Two kinds of line meet at a group, because they are two different relations. A **solid** line from the endpoint card means the device is a *member* of that group. A **dotted** line from an Autopilot card, leaving from the profile's name, means that profile is *assigned* to that group. A profile that is assigned but excluded draws its line dashed in red, like every other exclusion.

- **V1** — `windowsAutopilotDeploymentProfiles`, targeted by device group. Exclusions are evaluated.
- **V2** — Windows Autopilot **device preparation** policies. Targeting keys on the policy's **configured just-in-time device group**, not its user assignment.
- **Dual targeting is detected** — when a V1 and a V2 profile both target the same device group (common where V1 retroactively enrolls after a V2 rollout), both are shown so you can see the overlap.
- Cards are **collapsed by default**; expand for join type, deployment mode, account type, device name template, and the rest.

> **ℹ️ Why V2 resolves by device group.**
> Autopilot V2 is a user-driven experience, but this tool doesn't model a **specific user identity** — it never evaluates whether a named user belongs to a group, so nothing can be inferred from who signs in. V2 is therefore resolved by its **configured just-in-time device group**, which keeps the result deterministic for a device-centric simulation.
>
> To be clear: **user-group assignments are still resolved everywhere else.** Entra user groups are selectable like any other group, the **All Users** virtual group always applies, and both are counted in the Assignment Manifest. What's absent is inferring membership from a sign-in.
>
> We understand this isn't full V2 logic. It's included because the deployment context genuinely helps you understand and validate an Intune configuration. **Richer user / user-group modelling is on the roadmap** — see [ROADMAP.md](../ROADMAP.md).

## Apps for this endpoint

![The Apps view](img/18-apps-overview.png)

_The same endpoint, switched to **Apps**: one bubble per app type in the diagram, and the list grouped the same way, with findings badged on each type._

The same groups that deliver a device's policies deliver its apps, so the simulator resolves those too. The rail beside the diagram has an **Apps** tab next to the baseline, and the diagram follows it: on **Baseline** it draws the endpoint's policies, on **Apps** it draws its apps instead. It is one or the other, never both, so neither view shrinks to make room for the other; a **Policies / Apps** switch on the canvas does the same thing where there is no rail (phone widths and focus mode).

Apps are laid out the way the baseline is. The list is an accordion **grouped by app type** — Win32, Enterprise App Catalog, Store, line-of-business, and so on — with the findings badged on each type's header, and inside each type the apps are sectioned **Required**, **Uninstall** and **Available**. Microsoft 365 Apps, Microsoft Edge and Microsoft Defender — the apps Intune has its own type for — share one **Built-in** group. The diagram matches: one bubble per app type, sectioned the same way, with edges from the groups that deliver them. Click a bubble, or an app in it, to open that type in the list.

Each app object is listed **once**, in the list and in the diagram, showing its publisher and the groups it arrives through — an app that lands under two intents lists both on that one row. Two *different* objects for one product (a Store app and a Win32 package of the same title) stay separate, because they are different payloads; that is what the same-product finding is for.

**Available apps are hidden by default.** An offer in Company Portal changes nothing on the device until a user takes it up, so the space goes to what will be installed and what will be removed. The **Available apps** section at the bottom of the list (and **Show Available** on the canvas) brings them back, and a search or a finding view always includes them. Assignment resolution is the same as for policies: include and exclude groups, All Devices / All Users, and Assignment Filters, so toggling a device filter re-resolves apps along with everything else. Apps a group assigns but an exclusion or filter carves out are listed under **Doesn't land**, with the reason.

Apps are deliberately **not** rows in the merged baseline. The baseline is settings, compared by value; an app has neither, so it gets a surface of its own.

### App types at a glance

Above the list, a **type mix** bar shows the proportions of each app type. Each segment is a button: click one to narrow the list to that type, and click it again to come back.

### App assignment findings

The aim is one product, on the device once, under one intent. Three findings flag where that isn't so, each the counterpart of a baseline finding. **Every alert is a button**: click "Available not needed" or "opposing intents ×4" on an app and the list narrows to that finding — for a same-product alert, to exactly the apps that overlap, side by side with their intents and groups. The row of finding buttons above the list (**All · Conflicts · Redundant · Same product**) does the same from the top, and shows a clean result in green.

| Finding | Baseline counterpart | What it means |
|---|---|---|
| **Install + uninstall conflict** | Conflict | One app is assigned to install (Required or Available) *and* to uninstall on this device, with no exclusion keeping the two apart. |
| **Redundant** | Policy overlap | An assignment that changes nothing: the app is Required *and* Available, or one intent reaches the device through several groups. |
| **Same product, several apps** | Legacy collision | *Different* app objects that look like one product — a Store app and a Win32 package of the same title, or three versions of one installer. Flagged **opposing** when one installs and another uninstalls. |

![Same-product drill-down](img/19-apps-same-product.png)

_Clicking "opposing intents" on 7-Zip narrows the list to the two app objects behind it: the catalog app installing for All Devices, and an older Win32 package uninstalling for one group._

A fourth flag is a recommendation rather than a finding about assignments:

- **Line-of-business `.msi` — convert to Win32.** A Windows LOB app uploaded as an `.msi` is tagged in amber. Microsoft recommends [deploying Windows apps as Win32 apps exclusively](https://learn.microsoft.com/intune/app-management/deployment/win32): repackaged as an `.intunewin`, the same installer gains detection rules, requirements, dependencies and supersedence. When the endpoint gets LOB `.msi` apps *and* Win32 apps together, the view says so, because that is the combination Microsoft warns about — both install through TrustedInstaller, one at a time, and during classic Windows Autopilot the [Enrollment Status Page can fail](https://learn.microsoft.com/intune/device-enrollment/windows/setup-status-page#esp-tracking). Windows Autopilot device preparation supports the mix. MSIX/AppX line-of-business apps are not flagged; the advice is about `.msi`.

![Line-of-business warning](img/20-apps-findings.png)

_A line-of-business `.msi` flagged for conversion, with the Enrollment Status Page warning because this endpoint also gets Win32 apps._

> **ℹ️ How far each finding goes.**
> - **A conflict is flagged, not resolved.** Intune settles it by a [documented table](https://learn.microsoft.com/intune/intune-service/apps/apps-deploy#how-conflicts-between-app-intents-are-resolved): Required always beats Uninstall, but *Available* against *Uninstall* depends on whether each group holds users or devices, which this tool cannot see. Every assignment is listed and no winner is picked. The fix is an exclusion — and exclusions only take precedence between groups of the same kind (user with user, device with device).
> - **Redundant is not broken.** Required with Available is a supported combination that Intune treats as "Required and Available"; the Available assignment isn't needed to deliver the app and only keeps it listed in Company Portal. Keep it if you want that.
> - **Same product is a name match.** Intune compares assignments within one app object and never across two, so it reports nothing here however they are assigned — which is why this is worth surfacing, and also why it can only be a heuristic. Names are compared after dropping versions, architecture and packaging words; a package whose whole job is to remove something will pair with the thing it removes, often deliberately. Read it as "verify".
> - **Available is mostly a user-group assignment.** For almost every app type, Intune only honours *Available* when it targets a user group (Win32 apps, and Android Enterprise fully managed / corporate-owned work profile devices, are the exceptions). An available app is listed when a selected group or **All Users** delivers it; since no specific user is modelled, confirm the signed-in user is actually in that group.
> - **Exclusions count against their own intent.** A group excluded from an app's Required assignment is not thereby excluded from its Available one, matching how the admin center records it.
>
> Not covered: Win32 dependencies and supersedence (which can also install or remove an app nobody assigned), app protection (MAM) and app configuration policies, and install status.

**Export** offers an Excel workbook or a CSV. Each app's row carries its own **detection rule** as configured in Intune — the file, registry key or MSI product code Intune checks to decide the app is installed, with every rule listed when there are several. A custom detection script is named as one and its content is left out; a Store app shows its package id. The workbook also carries a **Finding definitions** sheet, stating for every finding exactly what is tested, what it means, what to do and the Microsoft reference — the same definitions the alerts show on hover, so a flag in a spreadsheet can be checked rather than taken on trust.

The Apps view needs one more read-only permission, `DeviceManagementApps.Read.All`, which [SETUP.md](SETUP.md) has you grant with the others. If it is missing, the Apps tab is marked **Needs setup** and names it; the baseline still loads.

## Open in Intune

Finding a problem here usually means going to fix it there. A small arrow beside a policy, app or group opens that exact object in the admin center, in a new tab: Intune for policies and apps, Entra for groups.

- **Where** — group rows in the sidebar, app rows in the Apps list, policy and app rows in the diagram (both the grouped bubbles and Detail view), policy rows in the Assignment Manifest (a group's expanded list, the Policies view and Ghost references), and each Landing check finding. In the merged baseline, the source policy's name is itself the link.
- **Separate from the row** — the arrow never ticks a group or opens the baseline; the row's own click still does that.
- **Only where the address is known** — Microsoft documents no per-object address for the admin center, so a link is shown only for object types whose address has been confirmed: apps, Entra groups, Settings Catalog policies (including the Endpoint Security policies built on it), administrative templates, Windows PowerShell scripts, Windows compliance policies, feature update profiles, update rings, and custom (OMA-URI) and health monitoring profiles. Other device configuration profile types, compliance policies for other platforms, macOS shell scripts and legacy endpoint security policies have no arrow, rather than one that might land somewhere wrong.
- **Read-only, as ever** — the link opens the admin center in your own session. Preflight itself still never writes to the tenant.
- **In the sample tenant** — its objects are made up, so the arrow is shown inactive and says on hover what it does against a real tenant.

![Fix and verify: open the conflicting policy in Intune, remove its assignment, refresh, and the conflicts clear](img/gif-03-fix-and-verify.gif)

_User Rights shows four conflicts. The source policy's name opens it in the Intune admin center, where its assignment is removed and saved. Back in Preflight, **Refresh from Intune** keeps the endpoint, and the baseline goes from 709 settings and 5 conflicts to 701 and 1. See [Refresh without losing your place](#built-for-real-tenants)._

## Platform support

Windows, macOS, iOS/iPadOS, and Android are scoped separately, so a Windows simulation never gets cluttered with macOS compliance policies.

![Platform support](img/11-platform-support.png)

_Switch platform with the four buttons at the top of the sidebar to scope the whole simulation — groups, policies, apps, filters and the waitlist all follow._

| Platform | Baseline | Conflicts & overlaps | Apps |
|---|---|---|---|
| Windows | ✅ | ✅ | ✅ with every finding |
| macOS | ✅ | Suppressed (see above) | ✅ |
| iOS / iPadOS | ✅ | Suppressed | ✅ |
| Android | ✅ | Suppressed | ✅ |

> **Roadmap:** enrollment profiles, and Android policy-type breakdown, are longer-term items — see [ROADMAP.md](../ROADMAP.md).

---

# Assignment Manifest

The simulator answers *"what would this one device get?"* The Manifest answers the tenant-wide question: **which groups carry which policies, and what does a member of each group actually receive?**

![Assignment Manifest](img/12-manifest-overview.png)

_Every policy → group assignment across the tenant, per platform. Sort by Direct to find your assignment hotspots._

## Purpose

Use it to understand your **policy sets and mappings for every configured Entra group** — where configuration is concentrated, which groups are doing the heavy lifting, and what a device in any given group effectively ends up with.

## Per-group columns

| Column | Meaning |
|---|---|
| **Direct** | Policies assigned straight to this group. The real per-group differentiator — **sort by it to find your assignment hotspots.** |
| **Inherited** | What the group also receives from All Devices / All Users and implied memberships. Roughly constant across groups (it's the tenant-wide baseline), so it's a plain count rather than something to rank by. |
| **Incl / Excl** | The raw assignment edges configured in Intune, before exclude-wins is applied. Sort by it to find the groups carved out of the most policies. |

Every column header sorts; the default is **Direct, descending**.

## Expanding a group

Click any row to see the full set a member of that group effectively receives — sorted A→Z with excludes last.

![Expanded group detail](img/13-manifest-expanded.png)

_The effective policy set for one group: direct assignments, inherited policies tagged with their source, and excludes at the bottom._

- Inherited policies are tagged **"via All Devices"** / **"via <group>"**, and implied ones are flagged as such.
- Intune's **exclude-wins** rule is applied: a policy the group is excluded from is dropped from the applied list and shown only as an exclude, so it's clear *why* it doesn't apply.

## All Devices / All Users inheritance

Every group inherits the All Devices and All Users assignments. The Manifest counts them explicitly in the **Inherited** column and lists them in the expanded detail — so the tenant-wide baseline is visible rather than assumed. A **Show inherited** toggle turns it off if you want to see direct assignments only.

## Assignment filter simulation

Click any **⛃ filter chip** — or use the **Simulate device filters** toggles in the toolbar — to treat the device as matching that filter. Because filter membership is a property of the *device*, the toggle is global: **every group recomputes at once.**

![Filter simulation in the Manifest](img/14-manifest-filter-simulation.png)

_Toggle a filter and watch the whole tenant re-resolve. Policies the filter drops move to a struck-through "Filtered" line with the reason._

This is the fastest way to answer *"what does my Kiosk filter actually do to my policy set?"* — a question that's genuinely painful to work out in the Intune console.

## Send groups to the simulator

The Manifest and the simulator are two lenses on the same data, so they connect. Tick the checkbox on one or more groups and a bar rises from the bottom: **Simulate a device in these N groups →**. It drops you into Endpoint Preflight seeded with exactly those groups — plus any device filters you were simulating here — on the Manifest's current OS, recomputing the full merged baseline from scratch. You go from *"which groups look interesting"* to *"what a device in them actually gets"* in one click. (All Devices / All Users always apply, so they're marked *always applies* rather than something you select.)

![Send groups to the simulator: tick three groups in the Manifest, watch their seating charts appear, then simulate a device in them](img/gif-04-manifest-to-simulator.gif)

_Tick three groups and each one's seating chart joins the bar. **Simulate a device in these 3 groups →** opens Endpoint Preflight with exactly those groups selected and the merged baseline computed._

## Per-group policy "seating charts"

As you check groups, a strip above the bar shows each one as a small bubble cluster — a preflight seating check. Every bubble is a policy the group carries, colored by **how shared it is: cool = unique to this group, hot = carried by many groups (bleed)** — with a distinct indigo ⚠ flag for anything scoped to All Devices / All Users *and* a direct group (an assignment Intune's portal normally disallows). A containment bar reads **"68% its own"** at a glance.

Click a chart to open the full **named policy list**: heat-colored chips, unique policies first, and clicking any policy names exactly which other groups carry it. It answers, in one motion, whether a group is its own tidy container or quietly overcrowded with policies borrowed from everywhere — the shared-use view, with no guesswork.

![Per-group seating charts](img/17-manifest-seating-charts.png)

_Each checked group's policies as a heat cluster; click through to the named chip list and see which groups share each policy._

## Export

Download the full manifest from the **Export ▾** menu, as an Excel workbook (`.xlsx`) or CSV — the raw per-assignment detail, ready to pivot by Group or Policy.

The workbook is there because mobile Excel will not open a `.csv` at all, however correct the file is: it has no Text Import wizard, so it declines a format whose delimiter, encoding and column types have to be inferred. (Confirmed on Excel for iPadOS, where a file that opens cleanly in Excel on Windows and macOS is refused as corrupt.) An `.xlsx` declares all three. It also means values like `=SUM(A1)` and `2026-10-28` arrive as the text they are, with none of the quote-prefixing a CSV needs to stay safe.

![Export](img/15-manifest-export.png)

_Export of every policy → group assignment for the selected platform._

> **Shared use is visible** through the per-group seating charts above — where the *same policy* is assigned across multiple Entra groups. Surfacing group *pairs* whose combined assignment produces conflicts is parked under *Under consideration* in [ROADMAP.md](../ROADMAP.md).

## Managed endpoints per group and per policy (desktop only)

The Groups table shows how many endpoints each group actually holds, which says
which assignments carry the most weight. The counts load on their own once the
table is up, in the background, and fill three columns after Incl / Excl:

- **Managed devices**: the group's devices, directly or through nested groups,
  that are enabled and enrolled in Intune, with their share of the tenant's and
  a grey meter. Sortable, and what the table ranks by.
- **Managed users**: the group's users with an enabled Intune license. Where
  Microsoft Graph will not filter by license, every user is counted and marked
  with *. Sortable.
- **Stale**: of the managed devices, those that have not signed in for more
  than 30 days, with no upper bound. They stay targeted, so they sit in
  Intune's reports as pending or failing. Sortable.

All Devices counts the whole tenant. User groups show "—" for devices: the
devices they reach are their users' devices, which are not counted. The counts
cover every platform and come before Assignment Filters.

The **Policies** view (Groups | Policies | Landing) ranks each assigned policy
for the platform by the managed devices it reaches: the devices in its include
groups, each counted once, less every device in its exclude groups, and only
devices on the policy's own platform. Stale devices are shown beside them.
Notes say when a policy also targets user groups, excludes users, or names a
group that could not be read.

Permissions: nothing new. Each group's members are read under
`Group.Read.All`, which the tenant load already needs. The tenant's totals (All
Devices, and each group's share) need `Device.Read.All`, the optional
permission **Start from a real device** uses; without it every group is still
counted, the shares are left out, and the table says which permission adds them.

Cost: per group, two or three Graph `$count` calls (a few bytes each) and, for
groups with device members, one call per 999 devices; four groups at a time,
plus one read of the tenant's managed devices. It runs once and is cached until
a refresh, read-only.

## Ghost references (desktop only)

Deleting a group in Entra does not remove it from what it was assigned to. **Ghost
references** in the Manifest lists every such group by its full ID, with each
policy, app and Autopilot profile still pointing at it, on every platform at once.

- **Used as** says how: an include, an exclude, an app intent, or the device group
  set inside an Autopilot device preparation policy.
- **Open in Intune** goes to the object, where you remove the group and save, then
  refresh Preflight. Autopilot profiles have no confirmed address, so their rows
  say where to find them. Preflight itself never writes to the tenant.
- **Not confirmed** means the lookup failed, not that the group is gone. Check the
  ID in Entra before removing anything.

Remediations, enrollment status pages, app protection and app configuration
policies are not read, so a reference there is not listed. No new permission is
needed.

## Landing check (desktop only)

Everything else in Preflight predicts what a device *should* get. The Landing
check shows what Intune reports actually *happened*: the configuration settings,
compliance policies, apps and platform scripts failing on the devices they
target, worst first.

- **Groups | Landing**, beside Export, switches the Manifest to the ranked list
  for the selected platform. The switch shows the critical and high counts.
- **A dot after a group's name** counts the policies assigned directly to that
  group that have problems. Inherited ones are left out, or every group would
  light up from All Devices.
- **A severity badge** on a failing policy in a group's expanded list opens
  Landing filtered to that policy.

Severity is the share of targeted devices failing: under 5% low, 5% to under 30%
medium, 30% to under 75% high, 75% and above critical. The counts are Intune's
own. In progress, pending and not applicable devices are shown on their own and
never counted as failing. So are non-compliant devices: a compliance policy
counts against itself only for Intune's error and conflict states. Apps and
scripts show Intune's error codes and wording, never a script's output. No new
permission is needed.

**Desktop only.** The Landing check is built for a big screen, so it is hidden in
the compact (phone and narrow-window) layout, and its reports are not read there.
Turning on the desktop layout from a narrow window brings it back.

---

# Snapshots

Save a tenant's configuration to a file, then hold another tenant up against it. The main use is a managed services engineer's **best-of** snapshot opened against a customer's tenant, read like a vehicle inspection: here is what you have, here is what we recommend, and you are at 70% configuration health for Windows. A file from your own tenant also shows what changed since it was saved. **Save snapshot…** and **Open a snapshot…** are in the **📄 Snapshots** menu beside **Export** in the full merged baseline panel (open it with **Open ↗** on the Baseline list).

Snapshots are a desktop feature: the menu is not shown in the compact layout a window narrower than 1024px gets, unless you switch that window to the desktop layout. If the window shrinks to the compact layout with a snapshot open, Preflight closes the snapshot and says so.

## Save a snapshot

The file (`tenant-<id>-<date>.preflight.json`) holds every policy and its settings, assignments, groups and their dynamic rules, Assignment Filters, Autopilot profiles and apps, plus the endpoint set up in Preflight when you saved. It is written in the browser and saved to your computer; nothing is uploaded, in any build. Rename it as you like (for example `msp-best-of-2026-12.preflight.json`): the compare names the reference by its file name.

- **Masked by default**: platform script contents are replaced by each script's line count and a fingerprint, so a changed script still shows as changed in a compare. **Include everything (unmasked)** keeps the full text.
- **Named by tenant ID**: the file records the tenant's ID, which is how Preflight tells whether a file is from the tenant you have loaded.

## Open a snapshot: the health check

Every file opens on the compare screen over the whole window, laid out like [OIB Compare](#oib-compare). The live tenant stays loaded; **Close** goes back. The file is always the **reference**, never "the past" of the tenant you are signed in to.

- **Configuration health**, per platform the reference configures: the share of the reference's settings your tenant has at the recommended value, in an assigned policy. One tile per platform; clicking a tile switches the report to it.
- **Findings**: chips that count and filter each result, a search box, and the reference's policies with a health bar each. A policy opens onto its settings in aligned columns: Setting, Recommended, Result, What they have (with the policy that sets it).
- **Results**: **Pass**, **Differs** (or *their policies disagree*), **Missing**, **Set, not assigned** (configured only in policies with no assignment, so it reaches no device and doesn't count toward the score), and **Check by hand** (configured in a form whose value can't be put next to the reference's).
- **Scope**, first in the toolbar, the same switch as OIB Compare. **Whole tenant** (the default) checks every configured policy for the platform, whatever any endpoint gets. **Loaded in the cockpit** checks what the endpoint set up in the cockpit gets against what the file's own saved endpoint got, and gives one score, for the cockpit's platform. The line under the score says which was compared.
- **Matching**: setting by setting, never by policy name. On the Settings Catalog definition ID, or the CSP path for OMA-URI and the legacy templates the crosswalk knows, so a setting made through a custom OMA-URI profile in one tenant counts against the Settings Catalog setting in the other. Wi-Fi, VPN, certificate and script settings have no identity that carries across tenants; they are listed as not compared.
- **Export to Excel**: an inspection report a customer can be handed. An **Inspection** sheet first (the tenant inspected, the date, the reference file and where it was saved from, the scope, and per platform the health score with pass, differs, missing, set but not assigned, check by hand and the number checked), then **Findings**, one row per setting, worst first and passes last: platform, result, area, setting, recommended value and the reference policy, their value and where they set it.

## What changed (your own tenant's files)

A file from the tenant you have loaded also offers **What changed**, beside Health check: the endpoint saved in the file, then and now. Policies that now apply or no longer apply, settings added, removed or changed (with both values and their policies), conflicts gained or resolved, and apps added, removed or with a changed intent. Groups or filters deleted since are named. **Simulate endpoint groups** loads the file's groups, filters and endpoint settings into the cockpit, to see what that endpoint gets now. Only a file whose tenant ID matches gets this view, because group IDs mean nothing in another tenant.

## Browse a file as it was saved

**Browse … as it was saved →** on the compare screen makes the file the data source, read-only, until **Close file**: the cockpit and the Manifest run over it, starting from the endpoint saved in the file. A violet banner says so. Nothing is read from Intune, so Refresh and **Start from a real device** are off. **Open in Intune** links open in the file's tenant: the tenant ID goes into the address (`https://intune.microsoft.com/<tenant ID>/#view/…`), so the admin center signs you in to that tenant rather than the one your browser last used. You still need access to it, as a guest or through GDAP. Only a file that doesn't record its tenant ID has its links greyed out.

---

# OIB Compare

The [Open Intune Baseline](https://github.com/SkipToTheEndpoint/OpenIntuneBaseline) (OIB), by James Robinson (SkipToTheEndpoint), is a community baseline for Intune. OIB Compare lines your **assigned Windows policies** up against its latest stable release, **setting by setting**. Every organisation splits its policies differently, so policy names are never compared: a setting counts wherever it is configured.

**Compare with OIB…** sits beside Export in the full merged baseline panel (on Endpoint Preflight, **Open ↗** on the baseline). It opens the comparison over the whole window; **Close** goes back. It's its own button, apart from the Snapshots menu. It opens on a decision. A **Scope** switch, the same as the snapshot health check's, chooses **Whole tenant** (the default: every Windows policy, whatever any endpoint gets) or **Loaded in the cockpit** (only what the endpoint set up in the cockpit gets). The export says which.

> **Desktop only.** OIB Compare is built for a big screen: in the compact layout (below 1024 px wide) its button is hidden. Turning on the desktop layout brings it back.

| Mode | For | What it shows |
|---|---|---|
| **Migrate to OIB** | Moving to OIB's policy set | Each OIB policy with, per setting, *Already set* (and in which of your policies), *Decide* (set to another value), or *New with OIB*. Then **your settings OIB doesn't cover**, which you'd keep or move, and each production policy with whether OIB covers all of it (can be retired), some, or none. |
| **Audit against OIB** | Keeping your own structure | Each OIB setting in the same words as the [snapshot health check](#open-a-snapshot-the-health-check): *same value*, *different value*, *policies disagree*, *value not comparable*, *configured but not assigned*, or *missing*, with a **coverage figure** per OIB policy and overall. |

**How settings are matched.** OIB's files are raw Graph exports, and they go through the same normalisers as your tenant. A Settings Catalog setting matches on its definition id and compares **option ids**, not labels (OIB's files have no labels); a legacy template on its property; an OMA-URI custom setting on its **CSP path**, marked *by CSP path*. When a value can't be put next to OIB's (a label with no option id behind it) it says **value not comparable** rather than guessing. The matching is the same as the [snapshot health check](#open-a-snapshot-the-health-check)'s. Not matched: legacy Endpoint Security intents, whose ids are their own.

**Only assigned policies count.** A setting OIB sets that you configure only in policies with no assignment reaches no device: it shows as *configured but not assigned*, with *(not assigned)* next to the policy, and doesn't count toward the coverage figure.

**Update rings.** OIB ships rings as alternatives (Pilot, UAT, Production). A ring is covered when any of your rings has its value, and only the best-covered ring of each family counts toward the overall figure; the others are marked *alternative ring*.

**Where OIB comes from.** Pressing **Load the latest OIB release** downloads it from GitHub in your browser: OIB's own `releases.json` names the newest stable release, and its policy files come from that release's tag. **Older versions…** beside it lists OIB's earlier stable Windows releases (v3.3 on, from GitHub's release list), to compare with the release you deployed rather than the newest; **Change version** beside the release tag goes back to choose another. Nothing from your tenant is sent, and the requests carry no referrer. Preflight doesn't bundle or redistribute OIB, which is licensed GPL-3.0; a network that blocks github.com can't load it.

**Export.** Each mode exports to Excel: the migration worksheet (an action per OIB setting, the settings OIB doesn't cover, and advice per production policy), or the audit (coverage per OIB policy, then every setting). Both name the OIB release and credit it.

> OIB is a starting point, not a standard. Its own README says to review every setting against your needs, and so does this tool.

---

## Built for real tenants

A few things that matter once you point this at a production-sized tenant:

- **Fast on large tenants.** Assignments are pulled inline with each collection and per-policy detail calls run with bounded concurrency — a 140-policy tenant loads in seconds.
- **Resilient to flaky Graph.** Throttling (429) and transient gateway errors (502/503/504) are retried with backoff, and every request has a timeout so one wedged connection can't stall a load.
- **Never silently incomplete.** If anything fails to import after retries, the app shows a clear **"Incomplete load"** banner naming what dropped, and the server logs a summary. A partial baseline is never presented as a complete one.
- **Refresh without losing your place.** Changed an assignment in the admin center? **Refresh from Intune** re-reads the tenant and asks what to keep. **Keep my setup** (the default) re-checks the same endpoint and Manifest selection against the new data, so you can watch the policy drop off; groups and filters that no longer exist fall out, and a waitlisted policy that has since been assigned leaves the waitlist. **Reset** starts from a clean endpoint. The dialog shows when the data on screen was last read.
- **Changing tenant.** In browser mode the lock in the top bar has **Change tenant**, which reopens the setup form with the saved IDs. The IDs can also be carried in the URL as `?tenant=…&client=…`.
