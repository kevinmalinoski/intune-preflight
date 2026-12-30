# Setup

Everything needed to point Intune Preflight at your own tenant. If you only want to look
around, you need none of it — the [sample tenant](https://kevinmalinoski.github.io/intune-preflight/demo/)
needs no sign-in and no app registration.

**There are two setups here, and you only need one.**

| | What it costs you | Read this |
|---|---|---|
| **Browser** | one app registration, about 3 minutes. Nothing installed. | [Browser mode](#browser-mode--sign-in-as-yourself-no-backend), or the [walkthrough with a copy-paste script](https://kevinmalinoski.github.io/intune-preflight/connect/) |
| **Self-hosted** | an app registration with a client secret, plus Docker or Node on a host you run | [Self-hosted](#self-hosted) |

Browser mode is the faster path and reads your tenant as *you* — scope tags and all.
Self-hosting uses application credentials and is the only way to see a tenant unfiltered.
Both run the same engine.

- [Browser mode — sign in as yourself, no backend](#browser-mode--sign-in-as-yourself-no-backend)
  - [Who can set it up](#who-can-set-it-up)
  - [Quickest path — one script](#quickest-path--one-script-about-three-minutes)
  - [Or by hand, in the portal](#or-by-hand-in-the-portal)
  - [Hosting the browser build yourself](#hosting-the-browser-build-yourself)
- [Self-hosted](#self-hosted)
  - [Requirements](#requirements)
  - [Who can install it — required Entra roles](#who-can-install-it--required-entra-roles)
  - [1. Create an Entra app registration](#1-create-an-entra-app-registration)
  - [2. Configure](#2-configure)
  - [3. Run](#3-run)
- [Project layout](#project-layout)
- [API reference](#api-reference)
- [Troubleshooting](#troubleshooting)

## Browser mode — sign in as yourself, no backend

The hosted app at [/app/](https://kevinmalinoski.github.io/intune-preflight/app/) is a static page
that an Intune admin opens in a browser tab, signs into with **their own** admin account, and which
reads the tenant straight from Microsoft Graph. No server, no Docker, nothing installed, and **no
client secret anywhere** — a single-page app is a *public* client, so PKCE replaces the secret. The
session lives in the tab and goes when it closes.

This needs its own app registration, because the permissions are **delegated** (acting as the
signed-in user) rather than application-wide, and because a SPA redirect URI is a different kind
of registration.

### Who can set it up

| Step | Who |
|---|---|
| **Create the app registration** (the script below, or the portal) | Application Administrator, Cloud Application Administrator or Global Administrator |
| **Grant admin consent**, once per tenant | The same roles. These are *delegated* permissions, which a Cloud Application Administrator or Application Administrator can consent to ([Microsoft Learn](https://learn.microsoft.com/entra/identity/enterprise-apps/grant-admin-consent#prerequisites)); the self-hosted build's application permissions need more |
| **Sign in and use it**, every day | Any admin whose Intune role can read the configuration, such as Intune Administrator, Global Reader or Intune's built-in Read Only Operator. No Entra admin role is needed |

Because the permissions are delegated, the app can only ever read what the signed-in admin could
already read in the admin center. An admin limited by Intune scope tags sees their slice of the
tenant rather than all of it, so read a browser-mode result as "what this admin can see"; the
self-hosted build is the way to see everything.

### Quickest path — one script, about three minutes

Open [Azure Cloud Shell](https://shell.azure.com) and choose **PowerShell**. It already has the
Graph module and is already signed in as you, so there is nothing to install. Set `$redirectUri`
to the URL the build will be served from (the hosted app is
`https://kevinmalinoski.github.io/intune-preflight/app/`), then paste the whole block:

```powershell
Connect-MgGraph -Scopes "Application.ReadWrite.All"

$displayName = "Intune Preflight (browser)"
$redirectUri = "https://you.github.io/intune-preflight/app/"   # <- the exact URL, trailing slash and all

$wanted = @(
  "DeviceManagementConfiguration.Read.All",
  "Group.Read.All",
  "DeviceManagementServiceConfig.Read.All",
  "DeviceManagementScripts.Read.All",
  "DeviceManagementApps.Read.All",
  "Device.Read.All"
)

# Resolve the delegated permission ids by name, rather than hardcoding GUIDs.
$graphSp = Get-MgServicePrincipal -Filter "appId eq '00000003-0000-0000-c000-000000000000'"
$scopes  = @($graphSp.Oauth2PermissionScopes | Where-Object { $wanted -contains $_.Value } |
  ForEach-Object { @{ Id = $_.Id; Type = "Scope" } })

$app = Get-MgApplication -Filter "displayName eq '$displayName'" | Select-Object -First 1
if ($app) {
  # Already set up: add what this version needs and keep everything else.
  $others = @($app.RequiredResourceAccess | Where-Object { $_.ResourceAppId -ne $graphSp.AppId } |
    ForEach-Object { @{ ResourceAppId = $_.ResourceAppId
                        ResourceAccess = @($_.ResourceAccess | ForEach-Object { @{ Id = $_.Id; Type = $_.Type } }) } })
  $current = @($app.RequiredResourceAccess | Where-Object { $_.ResourceAppId -eq $graphSp.AppId } |
    ForEach-Object { $_.ResourceAccess } | ForEach-Object { @{ Id = $_.Id; Type = $_.Type } })
  $added   = @($scopes | Where-Object { $current.Id -notcontains $_.Id })
  $uris    = @(@($app.Spa.RedirectUris) + $redirectUri | Where-Object { $_ } | Select-Object -Unique)
  Update-MgApplication -ApplicationId $app.Id -Spa @{ RedirectUris = $uris } `
    -RequiredResourceAccess @($others + @{ ResourceAppId = $graphSp.AppId; ResourceAccess = @($current + $added) })
  Write-Host "Updated the existing registration: $($added.Count) permission(s) added." -ForegroundColor Yellow
} else {
  $app = New-MgApplication -DisplayName $displayName `
    -SignInAudience "AzureADMyOrg" `
    -Spa @{ RedirectUris = @($redirectUri) } `
    -RequiredResourceAccess @(@{ ResourceAppId = $graphSp.AppId; ResourceAccess = $scopes })
  New-MgServicePrincipal -AppId $app.AppId | Out-Null
  Start-Sleep -Seconds 5   # let the service principal replicate
}

$tenant  = (Get-MgContext).TenantId
$encoded = [System.Uri]::EscapeDataString($redirectUri)

Write-Host ""
Write-Host "TENANT_ID = $tenant"
Write-Host "CLIENT_ID = $($app.AppId)"
Write-Host ""
Write-Host "Now open this to grant consent:" -ForegroundColor Cyan
Write-Host "https://login.microsoftonline.com/$tenant/adminconsent?client_id=$($app.AppId)&redirect_uri=$encoded"
```

**Already set up from an earlier version?** Run the same script again. It finds the registration
by name, adds any permission this version needs that it lacks (and the redirect URI, if it is new),
keeps everything else, and prints the consent link again. New permissions need consenting to, so
open it.

Open the consent URL it prints, review the six permissions, and accept. The script deliberately
does **not** grant consent for you: consenting is the one step where an admin should see exactly
what they are approving, and granting it programmatically skips that screen.

After consent the browser lands back on your redirect URI with `?admin_consent=True`. If the app
is not deployed there yet you will get a connection error — that is fine, consent has already been
recorded by then.

Paste the two IDs into the app's first-run screen, or carry them in the URL as
`?tenant=…&client=…` to skip it.

**Setup is once per tenant, not once per admin.** One person creates the registration and consents
on behalf of the organisation; everyone else just needs the client ID.

### Or by hand, in the portal

1. **New registration** → under **Redirect URI**, choose **Single-page application (SPA)** and enter
   the URL the build will be served from, *exactly*. For a GitHub Pages deploy at
   `https://you.github.io/intune-preflight/app/` that is that whole string including the trailing
   slash — Entra compares it character for character, and a missing slash fails the sign-in with
   `AADSTS50011`.
2. Under **API permissions → Add a permission → Microsoft Graph → Delegated permissions**, add the
   same read-only scopes the server build uses:

   | Permission | Needed for |
   |---|---|
   | `DeviceManagementConfiguration.Read.All` | Configuration profiles, Compliance, Settings Catalog, Administrative Templates, Assignment Filters, evaluating filters for **Start from a real device**, and the **Landing check**'s setting and compliance status |
   | `Group.Read.All` | Resolving group names and reading dynamic membership rules, and the Assignment Manifest's **Managed devices**, **Managed users** and **Stale** counts per group |
   | `DeviceManagementServiceConfig.Read.All` | Windows Autopilot deployment profiles |
   | `DeviceManagementScripts.Read.All` | Platform Scripts (Windows PowerShell + macOS shell), and the **Landing check**'s script run status |
   | `DeviceManagementApps.Read.All` | The Apps view: the Required, Available and Uninstall apps an endpoint gets, and the **Landing check**'s app install status |
   | `Device.Read.All` | **Start from a real device**: finding a device by name and reading the groups it is in, and the Assignment Manifest's tenant totals (All Devices, and each group's share) |

   Add all six. The first four are named in the sign-in request; the last two are not, so a
   registration set up before they existed keeps signing in. Granting them here is enough — the
   token Entra issues carries every Graph permission the registration has been consented to. If the
   apps permission is missing, the Apps tab is marked **Needs setup** and names it; if the device
   permission is missing, the device search says so, and the Manifest counts every group but leaves
   out All Devices and the shares. Nothing in Preflight needs any permission beyond these six.

3. Click **Grant admin consent** — all of them require it even as delegated permissions.
4. **No client secret.** Don't create one; a public client cannot keep it, and this build has
   nowhere to put it.

### Hosting the browser build yourself

You don't need to: the hosted `/app/` above works for any tenant, with your own registration. To
serve the same static build from your own domain, or to try it locally first, register
`http://localhost:5173/` as a second SPA redirect URI and run:

```bash
npm run dev:live          # web :5173, no server needed
```

Then build it, pointing `--base` at the path it will be served from:

```bash
PREFLIGHT_LIVE_BASE=/intune-preflight/app/ npm run build:live   # -> apps/web/dist-live/
```

Serve `apps/web/dist-live/` as static files. On first visit the app asks for the **Directory (tenant)
ID** and **Application (client) ID** and remembers them in the browser. Neither is a secret, so they
can also be passed in the URL:

```
https://you.github.io/intune-preflight/app/?tenant=<tenant-id>&client=<client-id>
```

which self-configures the page — one bookmark per tenant, which is the point if you manage several.

If the deployed URL isn't `origin` + the `--base` path (a reverse proxy, say), set
`VITE_REDIRECT_URI` at build time to the exact string registered in Entra; otherwise it is derived
and you don't need it.

---

# Self-hosted

## Requirements

Browser mode needs none of this — no Node, no Docker, no host.

- **Node.js 20+** (for the npm path), or **Docker** (recommended for a real deployment)
- An **Entra app registration** with the read-only Graph permissions below
- A Microsoft 365 tenant with Intune

## Who can install it — required Entra roles

The app uses **application (app-only) permissions**, which require **admin consent**. Granting that consent is a privileged action:

- **Reading the data** afterwards only needs the read-only Graph scopes below — well within what an **Intune Administrator** can see.
- **Granting admin consent** needs **Global Administrator** or **Privileged Role Administrator**. These are Microsoft Graph *application* permissions, and those two are the only roles that can consent to them. A **Cloud Application Administrator** or **Application Administrator** can create the app registration, but cannot grant this consent. (Browser mode is different: its permissions are *delegated*, which those two roles can consent to.)

So if you are *only* an Intune Administrator, you'll need a Global Administrator or Privileged Role Administrator to click **Grant admin consent** once. After that, day-to-day use needs no elevated role.

## 1. Create an Entra app registration

1. Go to [entra.microsoft.com](https://entra.microsoft.com) → **Identity → Applications → App registrations → New registration**.
2. Name it something like `intune-preflight`, leave the redirect URI blank, click **Register**.
3. Under **API permissions → Add a permission → Microsoft Graph → Application permissions**, add:

   | Permission | Needed for | Required? |
   |---|---|---|
   | `DeviceManagementConfiguration.Read.All` | Configuration profiles, Compliance, Settings Catalog, Administrative Templates, Assignment Filters, evaluating filters for **Start from a real device**, and the **Landing check**'s setting and compliance status | **Required** |
   | `Group.Read.All` | Resolving group names and reading dynamic membership rules, and the Assignment Manifest's **Managed devices**, **Managed users** and **Stale** counts per group | **Required** |
   | `DeviceManagementServiceConfig.Read.All` | Windows Autopilot deployment profiles | Optional — skipped gracefully if omitted |
   | `DeviceManagementScripts.Read.All` | Platform Scripts (Windows PowerShell + macOS shell), and the **Landing check**'s script run status | Optional — skipped gracefully if omitted |
   | `DeviceManagementApps.Read.All` | The Apps view: the Required, Available and Uninstall apps an endpoint gets, and the **Landing check**'s app install status | **Required** for the Apps view — without it the Apps tab asks for it; the baseline still loads |
   | `Device.Read.All` | **Start from a real device**: finding a device by name and reading the groups it is in, and the Assignment Manifest's tenant totals (All Devices, and each group's share) | Optional — without it the device search names the permission, and the Manifest counts every group but leaves out All Devices and the shares; nothing else is affected |

4. Click **Grant admin consent** for your tenant (needs one of the roles noted above).
5. Under **Certificates & secrets → New client secret**, create a secret and copy its value immediately (it's only shown once).
6. Note your **Application (client) ID**, **Directory (tenant) ID**, and the **client secret** value.

Full reference: [Microsoft Graph permissions reference](https://learn.microsoft.com/en-us/graph/permissions-reference).

> **Every permission is read-only.** The tool never writes to your tenant. See the [security notes](../README.md#security) before hosting it anywhere but your own machine.

## 2. Configure

Copy the example env file to `.env`:

```bash
# macOS / Linux
cp .env.example .env
```
```powershell
# Windows (PowerShell)
Copy-Item .env.example .env
```
```bat
:: Windows (Command Prompt)
copy .env.example .env
```

Fill in `TENANT_ID`, `CLIENT_ID`, and `CLIENT_SECRET` from step 1.

| Variable | Default | Purpose |
|---|---|---|
| `TENANT_ID` | — | Directory (tenant) ID |
| `CLIENT_ID` | — | Application (client) ID |
| `CLIENT_SECRET` | — | Client secret value |
| `PORT` | `4000` | API port |
| `CACHE_TTL_SECONDS` | `300` | How long tenant data is cached before a re-fetch |
| `CORS_ORIGIN` | `http://localhost:5173` | Override if serving the web UI from another host |

> On Windows, save `.env` with **LF** line endings and bare `KEY=value` (no quotes) so Docker reads the values cleanly.

With no `.env` present the app still starts — in **Demo** mode against bundled sample data. That is for `npm run dev`: Docker Compose reads `.env` as a required file, so for Docker create it first, even if you leave the three credentials blank.

## 3. Run

### Option A: Docker (recommended — closest to a real deployment)

```bash
docker compose up --build
```

- Web UI: http://localhost:8080

This builds and runs both the compiled API and the static web app — the same packaging anyone cloning the repo gets.

### Option B: npm (for local development, requires Node.js 20+)

```bash
npm install
npm run dev
```

- Web UI: http://localhost:5173 (dev server, with hot reload)
- API: http://localhost:4000 (the UI proxies `/api` calls here automatically)

`npm run dev` runs both processes together and reloads on every file change. To test the production build locally instead:

```bash
npm run build
npm start -w apps/server      # API
npm run preview -w apps/web   # static web build
```

### Verify

```bash
npm test        # unit tests
npm run lint    # typecheck
```

## Project layout

```
apps/server/      Fastify API — app-only Graph auth, routes, config (the server shell)
apps/web/         React + Vite UI — endpoint simulator (React Flow) + drill-down panel
packages/graph/   The Graph reader — fetches a tenant into a TenantData, runs in Node AND the browser
packages/engine/  The simulation engine — pure, I/O-free, runs in Node AND the browser
packages/shared/  TypeScript types + rule helpers shared by everything
docs/             Documentation and screenshots
```

The **engine** is deliberately its own package. It takes a `TenantData` (the whole
tenant's configuration, already normalized) and computes baselines, conflicts and
reports from it — never fetching anything itself. That's what lets the identical
code run behind the API *and* entirely in the browser for the public demo. It
declares no server dependencies, and a test (`packages/engine/src/purity.test.ts`)
plus an ESLint rule fail the build if one creeps in.

The **Graph reader** is its own package for a related reason. It is the I/O, but it
does that I/O with `fetch` alone and takes its access token as an injected callback,
so the same fetching, retry and v1.0 → beta fallback code can run behind this server
with an app-only token or in a browser with a delegated one. `packages/graph` is
guarded the same way, by `packages/graph/src/purity.test.ts` and an ESLint rule.

The server authenticates to Microsoft Graph using the app registration (client-credentials flow — no per-user sign-in), pulls every policy along with its assignments (included and excluded), the assignment filters, the Autopilot profiles, and the referenced security groups with their dynamic membership rules, then computes a merged baseline for whatever combination of groups / platform / filters you select. Results are cached in memory — there is intentionally **no database**.

## API reference

| Endpoint | Description |
|---|---|
| `GET /api/health` | Liveness check, current mode, any warnings from the last load, and `loadedAt`: when the tenant data was read |
| `GET /api/groups` | Security groups referenced by assignments, with policy/setting counts and membership rules |
| `GET /api/profile-name-warnings` | Dynamic groups anywhere in the tenant whose rule names an enrollment profile that no Autopilot profile has |
| `GET /api/devices?search=<name>` | Active, Intune-managed Entra devices whose name starts with `search` (at least two characters, up to 15 results); `hidden` counts the name matches left out as unmanaged, disabled or not signed in for 90 days. Needs `Device.Read.All` |
| `GET /api/devices/<id>/membership` | One device's OS, Autopilot facts, enrollment profile name, every group it is in (nesting included) and, under `filters`, which device Assignment Filters for its platform Intune says it matches (`filtersUnchecked` says why when they could not be evaluated). Needs `Device.Read.All` |
| `GET /api/filters` | Intune Assignment Filters available in the tenant |
| `GET /api/group-endpoints` | Managed endpoints per assigned group: device and user members (directly or through nesting), Intune-licensed users, and active (signed in within 30 days) and stale Intune-managed devices, read under `Group.Read.All`; plus the tenant's totals when `Device.Read.All` is granted (without it, `tenantUnavailable` says why and every group is still counted). Counts only. A refused group read comes back as `unavailable`; the sample tenant answers `unavailable` too |
| `GET /api/policy-reach?platform=` | The Manifest's Policies view: each assigned policy for the platform with the distinct active and stale managed devices its include groups reach, less its exclude groups. Reads device ids on first call and caches them until a refresh. `unavailable` as above |
| `GET /api/landing` | The Landing check: settings, compliance policies, apps and platform scripts Intune reports failing, ranked by the share of targeted devices failing, with Intune's own counts and (for apps and scripts) error codes. `readAt` says when Intune's reports were read; `profiles`, `compliance`, `apps` and `scripts` each carry `unavailable` with the reason when Graph refused them. The sample tenant answers with made-up counts and `sample: true` |
| `GET /api/unassigned?platform=windows` | Policies with no assignment (the Policy Waitlist) |
| `GET /api/policies` | Every policy, normalised to its settings. The OIB comparison reads it in the browser, which fetches the OIB release itself |
| `GET /api/simulate?groups=id1,id2&platform=windows&deviceFilterIds=id1,id2&unassigned=id3` | Simulated endpoint baseline |
| `GET /api/simulate/export?…&format=json\|csv\|xlsx` | Download the simulated baseline. The workbook carries the endpoint's apps and their finding definitions as extra sheets |
| `GET /api/simulate/export?…&format=apps-xlsx\|apps-csv` | Download the endpoint's apps on their own: a workbook with a finding-definitions sheet, or a CSV (`404` when no app data was read) |
| `GET /api/reports/assignments?platform=windows` | Assignment Manifest data |
| `GET /api/reports/assignments/export?platform=windows&format=csv\|xlsx` | Download the manifest as CSV or as an Excel workbook |
| `GET /api/snapshot` | The loaded tenant data as the engine reads it, with the mode and the tenant ID, for Snapshots. Read from the same cache as `/api/simulate`; no Graph call |
| `POST /api/mode` | Switch between `demo` and `connected` |
| `GET /api/load-progress` | How far the current tenant load is (policies and groups read, percentage, Graph requests), the connected tenant ID and `loadedAt`. Never starts a load |
| `POST /api/refresh` | Clear the cache, re-fetch from Graph, and report any load warnings and the new `loadedAt` |

`GET /api/simulate` returns the endpoint's apps under `apps`: `apps.apps` (one entry per app and intent that lands), `apps.excluded` (assigned, then carved out by an exclusion or filter) and three lists of findings: `apps.conflicts` (one app assigned both to install and to uninstall — listed, never adjudicated), `apps.redundant` (an assignment that changes nothing: Required with Available, or one intent through several groups) and `apps.sameProduct` (different app objects that look like one product, matched on name — best-effort). When the apps permission is missing, `apps.unavailable` carries the reason and the three lists are empty.

Without `Device.Read.All`, the two device routes answer `200` with `unavailable` set and the reason, rather than an error, the way the Apps view does.

> Autopilot "device" and Group Tag selection are resolved in the web UI (they drive which group ids get sent in `groups`), so the API surface stays a simple "given these groups, compute the baseline."

### Reading a conflicted setting from the API

`settings` in a simulation response carries **one row per setting**. When two
applied policies disagree on a value, that row is whichever policy the tenant
load reached first — **not** a computed winner; the tool deliberately doesn't
claim to know which value wins on the device. Such a row is marked
`"conflicted": true`, and the full disagreement is in `conflicts` under the same
`settingId`:

```jsonc
// GET /api/simulate?groups=…&platform=windows
{
  "settings": [
    { "settingId": "defender_cloudblocklevel", "value": "High", "conflicted": true, … }
  ],
  "conflicts": [
    {
      "settingId": "defender_cloudblocklevel",
      "values": [
        { "value": "High", "sourcePolicyName": "OIB — Defender Antivirus" },
        { "value": "Zero tolerance blocking level", "sourcePolicyName": "CORP — AV override" }
      ]
    }
  ]
}
```

So: **if `conflicted` is set, read `conflicts` rather than `value`.** The CSV
export needs no such care — it already writes one row per conflicting value with
a `Conflict` column. Conflict detection is Windows-only (see
[ROADMAP.md](../ROADMAP.md)), and `conflicted` follows the same gate, so the flag
never points at an intentionally empty `conflicts` list.

## Troubleshooting

- **"Network error / network request failed" in the browser, and the groups never load.** The web app reached the server, but the server couldn't reach Microsoft. Check the server logs (`docker compose logs server`) for the real cause:
  - **`ClientAuthError: network_error` / `ENETUNREACH`** — the container has an IPv6 address but no working IPv6 route (common on Docker Desktop / WSL2), so the token call to `login.microsoftonline.com` fails. This repo already disables IPv6 in the container (`sysctls` in `docker-compose.yml`) and prefers IPv4 in the server, which fixes it. If you removed those, put them back.
  - **`ENOTFOUND` / DNS errors** — the container can't resolve names. Restart Docker Desktop, or run `wsl --shutdown` (Windows) and start it again.
- **A `403` in the logs after pointing at a new tenant** — the app registration's permissions were added but **admin consent wasn't granted** (or hasn't propagated yet, which can take several minutes). Confirm each permission shows **"Granted for &lt;tenant&gt;."**
- **Browser mode: the tenant ID or client ID is wrong, or you want a different tenant.** Open the lock in the top bar and choose **Change tenant**. If sign-in never succeeded there is no lock; use the pencil button in its place. Either reopens the setup form with the saved IDs filled in.
- **The Apps tab is marked "Needs setup" and says "Apps need one more permission".** The apps read came back `403`. Add `DeviceManagementApps.Read.All` — as an **Application** permission for the self-hosted build, **Delegated** for browser mode — and grant admin consent. The self-hosted server keeps its Graph token for up to an hour, so **restart the server** after granting it; Refresh alone reuses the old token. This is not an incomplete load: the baseline never depended on it.
- **"Start from a real device" says Graph refused.** Add `Device.Read.All` — **Application** for the self-hosted build, **Delegated** for browser mode — and grant admin consent; for the self-hosted build, restart the server afterwards for the same token reason as above. In browser mode the signed-in admin also needs a role that can read devices, such as Intune Administrator or Global Reader.
- **"Start from a real device" says Graph refused to evaluate Assignment Filters.** The device and its groups still load; only the filters are left for you to tick. The evaluation uses `DeviceManagementConfiguration.Read.All`, which the rest of the tool needs anyway, so check that it is granted with admin consent. In browser mode the signed-in admin's Intune role must also be able to read Assignment Filters.
- **An "Incomplete load" banner appears.** Something failed to import even after retries, so the baseline is missing data — the banner names what dropped and the server log has a summary. Usually a transient Graph error: click **Refresh from Intune**. If it persists, check the named policy in the admin center.
- **The first load is slow.** A cold load reads every policy and assignment in the tenant. It's cached afterwards (`CACHE_TTL_SECONDS`), so only the first request pays for it. The server logs a summary line with call counts and any throttling.
- **Docker CLI says `failed to connect to Docker API at npipe://…`** — Docker Desktop isn't running or hasn't finished starting. Launch it, wait for **"Engine running,"** and confirm with `docker version` (you want a **Server:** section).
- **Can't reach it from another device** (e.g. a tablet) even though `localhost` works — allow Docker through the **Private** profile in Windows Defender Firewall, and browse to `http://<host-ip>:8080`.
- **Changed `.env` but nothing changed** — recreate the container so it picks up the new values: `docker compose down` then `docker compose up --build`. On Windows, make sure `.env` uses **LF** line endings and bare `KEY=value` (no quotes).
