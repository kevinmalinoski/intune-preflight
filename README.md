# Intune Preflight

**Validate Intune policies & assignment logic before your devices ever take off.**

[![Latest release](https://img.shields.io/github/v/release/kevinmalinoski/intune-preflight)](https://github.com/kevinmalinoski/intune-preflight/releases/latest)
[![CI](https://github.com/kevinmalinoski/intune-preflight/actions/workflows/ci.yml/badge.svg)](https://github.com/kevinmalinoski/intune-preflight/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Intune makes you click into every configuration profile, compliance policy, Settings Catalog policy, administrative template and app one at a time to work out what actually lands on a device. Intune Preflight reads them all from your tenant and lets you **simulate an endpoint**: pick an OS, the Entra groups it belongs to, its Autopilot Group Tag and the Assignment Filters it matches, or start from a real device. It then computes the merged, CSP-level baseline that endpoint would receive and the apps that would be installed on it or removed from it, with every conflict, overlap and exclusion called out. No hardware, no enrollment, no waiting for a check-in.

**Read-only, free, and nothing to install.** Sign in with your own admin account and your tenant's configuration goes from Microsoft Graph straight into your browser tab and nowhere else. There is no server and no client secret, and every permission it asks for ends in `.Read.All`, so it cannot change anything in your tenant. Prefer your own infrastructure? It also self-hosts, with application credentials in your own `.env`.

**Who it's for:** Intune administrators, and the MSPs who run Intune for others — anyone who has to answer *"what will this device actually get?"* before assigning a policy, onboarding a new device type or cleaning up years of assignments.

**New in v4:** hold a tenant up against a reference. Save a **snapshot** of a best-of configuration and inspect any tenant against it for a configuration health score, compare with the **Open Intune Baseline**, see what Intune reports actually **landed** (and failed), and count the **managed devices and users** each group and policy reaches. Still read-only, with no new permission. See [what changed](CHANGELOG.md).

![Building an endpoint: tick Autopilot, type a Group Tag, and the groups, diagram and merged baseline follow](docs/img/gif-01-build-an-endpoint.gif)

_Define the endpoint on the left, watch it resolve in the middle, read the result on the right. Here: tick **Autopilot device**, type a Group Tag, and the matching group selects itself, the group it is nested in follows, and the baseline goes from nothing to 206 settings._

![The Apps view — apps grouped by type, with findings](docs/img/18-apps-overview.png)

_Switch to **Apps** and the same endpoint shows what gets installed and what gets removed, grouped by app type — with install-versus-uninstall conflicts, redundant assignments, the same product added as several apps, and line-of-business `.msi` packages flagged._

## Try it now

**▶️ [Open Intune Preflight](https://kevinmalinoski.github.io/intune-preflight/app/)** — sign in with your own admin account to read your tenant, or explore the bundled sample tenant with no sign-in at all. It works on a phone and has the most room on a desktop.

Connecting your own tenant takes one PowerShell script and about three minutes: **[walkthrough →](https://kevinmalinoski.github.io/intune-preflight/connect/)**

**What you need:** an app registration in your tenant (the script creates it) with six read-only Microsoft Graph permissions, admin consent granted once, and, for whoever signs in, an Intune role that can read the configuration. See [who can set it up](docs/SETUP.md#who-can-set-it-up).

There is also a **[sign-in-free demo](https://kevinmalinoski.github.io/intune-preflight/demo/)** over the same sample tenant, if you want to send someone a link with nothing to decide.

### Or run it on your own machine

No tenant and no app registration required — it ships with a **bundled sample tenant**. Clone the repo, or download the [latest release](https://github.com/kevinmalinoski/intune-preflight/releases/latest):

```bash
npm install
npm run dev        # server :4000, web :5173 — open http://localhost:5173
```

With no `.env` present it starts in **Demo** mode against synthetic data that exercises every feature: a conflict, an overlap, an exclude-wins case, an All Devices + include-filter case, dynamic Group Tag implication, an unassigned policy, Autopilot V1 + V2, and a set of apps showing each app finding. A **Demo / Connected** toggle in the header flips between the sample data and your real tenant — **Connected** unlocks once you add a `.env`.

## Three ways to run it

All three run the **same engine** — `packages/engine` is pure and I/O-free, and the public demo is the proof that it runs unchanged in a browser. What differs is only where the tenant data comes from.

| | Demo | **Browser** | Self-hosted |
|---|---|---|---|
| **Setup** | none | one app registration, ~3 min | app registration + `.env` + Docker/npm |
| **Auth** | none | **you sign in** (delegated, PKCE) | app-only client secret |
| **Client secret** | — | **none exists** | yes, you manage it |
| **Runs on** | your browser | your browser | your server |
| **Sees** | bundled sample tenant | the tenant, as scoped to **your** Intune RBAC | the **entire** tenant, unfiltered |
| **Data at rest** | — | nothing; dies with the tab | in-memory cache on your server |

The row that decides it for most people is **Sees**. Browser mode signs you in as yourself, so it reads exactly what you could already read: if your Intune role carries scope tags, the preflight carries them too. For an unscoped admin that is the whole tenant and the two modes agree. For a scoped one, only app-only returns the complete picture — which is the reason self-hosting still exists rather than a leftover from before.

Self-hosting is also the answer when Conditional Access won't issue a token to a single-page app.

➡️ **[Connect your tenant — three-minute walkthrough](https://kevinmalinoski.github.io/intune-preflight/connect/)** · **[Browser mode setup](docs/SETUP.md#browser-mode--sign-in-as-yourself-no-backend)** · **[Full setup guide — app registration, config, Docker](docs/SETUP.md)**

## Why preflight?

The normal loop is deploy-and-pray: assign a policy, wait for devices to check in, watch for failures and conflicts, dig into which policy actually won, fix it, then wait a few more days for the next check-in to confirm. **Intune Preflight collapses that loop** — simulate the endpoint up front and see its full merged baseline, its apps, and every conflict, overlap and exclusion *before* you deploy.

## What it does

**The simulator**

- 🛫 **Endpoint simulator** — three columns in the order you work: define the endpoint, watch device → Autopilot → groups → policies resolve as a live diagram, read the merged baseline beside it.
- 🏷️ **Autopilot aware** — Group Tag simulation, plus **V1 deployment profiles and V2 device-preparation** policies shown as an enrollment stage (including dual-targeting).
- 🎯 **Assignment Filter simulation** — toggle the filters a device matches and watch every policy and app re-resolve; include and exclude filters are handled as the opposites they are.
- 🎫 **Policy Waitlist** — pull an *unassigned* policy into the simulation to preview "what if I assigned this?"
- 🏷️ **Group Tag transparency** — dynamic groups are classified against the entered Group Tag (confident match, *+ conditions*, or *conditional*) with each group's `[OrderID]` scope shown inline — surfaced honestly rather than pretending to be Entra's evaluator.
- 🖥️ **Start from a real device** — optionally, search your active, Intune-managed devices by name and the endpoint is set from the one you pick: its platform, Autopilot registration, Group Tag and every group it is actually in, nesting included. Intune evaluates the tenant's Assignment Filters against it and the ones it matches are ticked. It lists the device's groups that nothing is assigned to, and its enrollment profile name in quotes.
- 🪆 **Nested groups and honest dynamic rules** — selecting a group selects the assigned groups it sits inside. Each dynamic rule is judged *member*, *not a member* or *can't tell*; a group that may include the device is sorted up for review, never ticked on a guess.
- 🔤 **Broken enrollment profile names** — any dynamic group in the tenant whose rule names an enrollment profile no Autopilot profile has — a renamed profile, or one with a stray space — is flagged, even before anything is assigned to it.
- 🌐 **Four platforms** — Windows, macOS, iOS/iPadOS, and Android, scoped separately.

![Start from a real device: search by name, pick one, and the endpoint is set from it](docs/img/gif-02-real-device.gif)

_Start from a real device: the platform switches to the device's, Autopilot and its Group Tag are set, and the groups it is really in are ticked._

**Policies and settings**

- 🔍 **Merged baseline drill-down** — every setting from every applied policy in one filterable grid, with the real **CSP path** and a **Microsoft Learn** link per setting.
- ⚔️ **Conflicts, overlaps & cross-model collisions** — genuine value disagreements vs redundant duplicates, surfaced separately (Windows) — plus **"legacy policy collisions"**: the same CSP configured through *different* policy models (a legacy template *and* a Settings Catalog policy) that per-model detection can't see, with a migrate-to-Settings-Catalog nudge.
- 🛡️ **Legacy Endpoint Security & template flags** — intents-based BitLocker, Defender Antivirus, Firewall and ASR policies read and merged with their **real names, value labels and doc links**; deprecated device-config **templates are flagged for migration** to the Settings Catalog.
- 🩹 **Windows Autopatch aware** — Autopatch's ring policies are kept out of conflict checks, since Autopatch puts each device in one ring itself. The baseline says so and names the endpoint's ring when its groups show one.

**Apps**

- 🧳 **Apps for the endpoint** — the **Required, Uninstall and Available** apps the same groups deliver, in their own tab. The diagram switches to draw them, one bubble per app type: Win32, Enterprise App Catalog, Store, line-of-business, built-in.
- 🚨 **App assignment findings** — the counterparts of the baseline's: **install + uninstall conflicts**, **redundant assignments** (Required *and* Available), and the **same product added as several apps**, which Intune itself never compares. Every alert is a button that narrows the list to it.
- 📦 **Line-of-business `.msi` → Win32** — LOB `.msi` apps are flagged with Microsoft's guidance to repackage them, and called out when they reach an endpoint that also gets Win32 apps: the combination that can fail the Autopilot Enrollment Status Page.
- 🔎 **How each app is detected** — the export lists every app's own detection rule (file, registry key, MSI product code) so you don't open each app in the admin center to find out.

**Into the admin center and back**

- ↗️ **Open in Intune** — a small arrow beside a policy, app or group opens that exact object in the Intune or Entra admin center, in a new tab. In the merged baseline the source policy's name is the link. Shown only where the address is known to be right.
- 🔄 **Refresh without losing your place** — fixed something in Intune? **Refresh from Intune → Keep my setup** re-reads the tenant and re-checks the same endpoint, so you can watch a policy drop off. The dialog shows when the data was last read. **Reset** beside it clears the endpoint and the Manifest selection without re-reading anything.

![Fix and verify: open the conflicting policy in Intune, remove its assignment, refresh, and the conflicts clear](docs/img/gif-03-fix-and-verify.gif)

_User Rights shows four conflicts. The source policy's name opens it in the Intune admin center, where its assignment is removed and saved. Back in Preflight, **Refresh from Intune** keeps the endpoint, and the baseline goes from 709 settings and 5 conflicts to 701 and 1._

**Across the tenant**

- 📋 **Assignment Manifest** — a tenant-wide map of which groups carry which policies, with filter simulation and Excel/CSV export.
- 🔗 **Manifest ↔ Simulator** — check groups in the Manifest and *simulate a device in exactly those groups*; per-group **"seating charts"** reveal at a glance whether a group's policies are its own or shared across the tenant.
- 👥 **Managed endpoints per group and policy** — the Manifest counts each group's Intune managed devices (the same devices the device picker offers), its Intune-licensed users, and its stale devices (no sign-in for 30 days). A **Policies** view ranks every policy by the managed devices it reaches, less its exclusions.
- 🛬 **Landing check** — the settings, compliance policies, apps and platform scripts Intune reports **failing**, ranked by the share of targeted devices that fail (low, medium, high, critical), with Intune's own counts and error codes. Read from Intune's reports; it never guesses a cause.

**Compare against a reference** (desktop only, from the full merged baseline panel)

- 📸 **Snapshots and the configuration health check** — save a tenant's configuration to a local file (nothing is uploaded). Open one, such as an MSP's best-of reference, against any tenant you're signed in to: a **health score per platform**, then every finding read like an inspection (*Pass*, *Differs*, *Missing*, *Set but not assigned*), setting by setting, never by policy name. Hide reference policies that don't apply. Exports an inspection report a customer can be handed. A file from your own tenant also shows **what changed** since it was saved.
- 🧭 **OIB Compare** — line production up against the [Open Intune Baseline](https://github.com/SkipToTheEndpoint/OpenIntuneBaseline), the latest release or an older one you deployed, setting by setting: **migrate** to it (what's already set, what differs, what OIB adds, what you'd have to keep) or **audit** against it (coverage per OIB policy and overall). Exports to Excel.
- 🎚️ **Scope** — both compares check the **whole tenant** or only what the endpoint **loaded in the cockpit** gets.
- 📤 **Export** — an Excel workbook (`.xlsx`), CSV or JSON from the simulator — the whole baseline or just the view you have filtered to — and a workbook or CSV from the Manifest and the Apps view. The workbook is the one mobile Excel will open; it carries the endpoint's apps and a sheet defining how every app finding is detected.

➡️ **[Full feature walkthrough with screenshots](docs/FEATURES.md)** · **[What each release added](CHANGELOG.md)**

## What's included in the baseline

**Covered:** Device Configuration profiles (all platforms, incl. Apple/Android Wi-Fi, VPN, certs, custom) · Settings Catalog — **including Security Baselines and Endpoint Security policies** (Antivirus, Disk Encryption, etc.) now delivered through the unified settings platform · **legacy Endpoint Security & Security Baselines** still stored as `deviceManagement/intents` (legacy BitLocker / Disk Encryption, Defender Antivirus, Firewall, ASR, …) · Compliance policies · Administrative Templates (ADMX) · Platform Scripts (Windows PowerShell + macOS shell) · Windows Feature / Quality / Driver Update profiles.

**Alongside the baseline, not in it:** the endpoint's **apps** — Required, Available and Uninstall assignments — resolved through the same groups and filters. They have no settings to merge, so they get their own view. See [FEATURES.md](docs/FEATURES.md#apps-for-this-endpoint).

**Intentionally excluded:** Proactive Remediations, enrollment-time policies (ESP / enrollment restrictions), app-level MAM / app configuration, and Win32 app dependencies and supersedence.

**On user targeting:** policies assigned to Entra **user groups are resolved** — user groups are selectable like any other group, and the **All Users** virtual group always applies. What's out of scope is modelling a **specific user identity**: the tool never evaluates whether a named user belongs to a group, so nothing is inferred from who signs in. (That's also why Autopilot V2 resolves by its configured device group rather than its user assignment — see [FEATURES.md](docs/FEATURES.md#autopilot-profile-associations-v1--v2).)

## Known limitations

Honest edges — none block the core use, but know them before you rely on a result:

- **Dynamic membership is judged, not fully evaluated.** Only Autopilot registration, the Group Tag and a Windows OS are evaluated; a rule that hinges on anything else (enrollment profile, OS version, model, …) is *can't tell*, marked **may include** and left for you to tick. **Start from a real device** replaces the judgement with the device's actual memberships.
- **Conflict & overlap detection is Windows-only.** Other platforms don't map cleanly onto value-level comparison yet. The **merged baseline itself is still shown on every platform** — only the conflict/overlap flags are Windows-scoped.
- **Cross-model collision detection is best-effort.** Settings Catalog ↔ OMA-URI is exact (shared CSP path); the legacy-template → CSP crosswalk is a small, hand-verified set, and legacy Endpoint Security intents aren't crosswalked yet — so it checks *common* cross-model settings, not every one. Migrating legacy templates to the Settings Catalog is the real fix, which the "Legacy template" flag encourages.
- **Settings flattening is schema-agnostic** — derived from each Graph resource's own properties rather than a hand-maintained CSP schema, so raw Graph field names can show up as setting names in some cases (legacy intents now resolve real names/values from their template definitions).
- **Windows Autopatch rings are not modelled.** Autopatch policies are left out of conflict checks; the ring is named from the endpoint's groups, and Autopatch can move a device between rings, so confirm it in Intune.
- **Compares match settings, not payloads.** The health check and OIB Compare match on the Settings Catalog definition or the CSP path. Wi-Fi, VPN, certificate and script payloads have no identity that carries across tenants, so they are listed as not compared.
- **Managed counts come from Entra.** A managed device is one Entra records as enrolled in Intune and signed in within 90 days; stale means no Entra sign-in for 30. Intune's own device list would need a permission the tool doesn't ask for.
- **The Landing check is Intune's report, not a diagnosis.** It shows what Intune counts as failing, from Graph's beta reports, when they were read; it doesn't explain why.
- **Verify before you rely on it.** The tool reads what Microsoft Graph returns, and Graph and Intune keep changing. Check a computed baseline against the Intune admin center before using it for compliance decisions.
- **Apps are listed by assignment, not by outcome.** *Available* apps mostly target user groups and no specific user is modelled, so an available app means "offered if the user is in that group". An app assigned both to install and to uninstall is flagged with every assignment shown; which intent wins depends on user-versus-device targeting the tool can't see. "Same product, several apps" is matched on name, so it is a prompt to verify, not a verdict.
- **A conflicted setting has no computed winner.** The merged baseline shows one row per setting; where applied policies disagree, the UI and CSV expand every value rather than picking one, and the API marks the row `conflicted`. Deciding which value wins on the device is left to Intune — deliberately. See [reading a conflicted setting](docs/SETUP.md#reading-a-conflicted-setting-from-the-api).

➡️ **[Full limitations and what's next — ROADMAP.md](ROADMAP.md)**

## Security

Read this before you host it anywhere other than your own machine:

- **The self-hosted server has no built-in authentication.** This applies to the `apps/server` build only, and it has not changed: there is no login and API callers are not authenticated, so anyone who can reach the web UI or API port can read the policy data it surfaces. Browser mode is a different build with a different security model — see below — and the existence of sign-in *there* changes nothing about the server.
- **The self-hosted server listens on all interfaces** (`0.0.0.0`). Combined with the point above: **run it on localhost or a trusted private network, and never expose it directly to the internet** without putting your own authentication in front of it. Browser mode is the build that is designed to be hosted publicly; the server is not.
- **Read-only.** Every Graph permission is `*.Read.All`; the tool never writes to your tenant. Its only POSTs ask Intune questions and change nothing: `evaluateAssignmentFilter` (does a device match a filter?) and the reports actions the Landing check reads its status counts from. Start from a real device needs `Device.Read.All` and is optional; the Apps view needs `DeviceManagementApps.Read.All`, which is read-only too; if it is missing the Apps tab is marked **Needs setup** and names it, and the baseline still loads.
- **Credentials stay server-side.** `TENANT_ID` / `CLIENT_ID` / `CLIENT_SECRET` live only in the server's `.env`, are never sent to the browser, and `.env` is gitignored.
- **Browser mode has no secret at all.** The static build is a public client using PKCE: the tenant and client IDs it stores in the browser are not secrets, the access token lives in `sessionStorage` and dies with the tab, and the permissions are delegated — bounded by what the signed-in admin can already read.
- **Full-tenant visibility, in self-hosted mode.** App-only permissions mean the server sees the *entire* tenant's configuration, unfiltered by scope tags or admin units. That's intended — but it makes the app registration effectively a tenant-wide read key. Protect it, grant only the permissions listed in the setup guide, and rotate the secret periodically. Browser mode has no such key: it is bounded by the signed-in admin's own RBAC.

## Documentation

| Doc | What's in it |
|---|---|
| **[docs/FEATURES.md](docs/FEATURES.md)** | Full walkthrough of the simulator, the Apps view, the Assignment Manifest and its Landing check, Snapshots and OIB Compare |
| **[docs/SETUP.md](docs/SETUP.md)** | Entra app registration, permissions, `.env`, Docker / npm, API reference, troubleshooting |
| **[ROADMAP.md](ROADMAP.md)** | Known limitations in detail, and what's planned next |
| **[CHANGELOG.md](CHANGELOG.md)** | Release history |

## Acknowledgments

Designed and built by Kevin Malinoski, pair-programmed with [Claude Code](https://claude.com/claude-code) (Anthropic). AI-assisted commits carry a `Co-Authored-By` trailer in the Git history.

OIB Compare compares with the [Open Intune Baseline](https://github.com/SkipToTheEndpoint/OpenIntuneBaseline) by James Robinson (SkipToTheEndpoint), licensed GPL-3.0. It is downloaded from GitHub in your browser when you load it; this project does not include or redistribute it. The sample tenant is modelled on it.

## Disclaimer

Intune Preflight is an independent, community-built tool. It is **not affiliated with, endorsed by, or sponsored by Microsoft**. Microsoft, Intune, and Entra are trademarks of the Microsoft group of companies, used here only to describe what the tool works with.

## License

MIT — see [LICENSE](LICENSE).
