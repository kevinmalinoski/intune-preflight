# v4 design note: Snapshots

Status: built on `claude/v4-snapshots-a9c9c8` (2026-12-01), following Kevin's
answers on masking, placement, coverage, scope and the two modes keyed on the
tenant ID. Checked in the demo build and in the self-hosted build against a
real tenant; see [Verification](#verification). No open questions.
Target release: January 2027.

Snapshots save a tenant's loaded configuration to a local file. Opening the
file later does one of two things, decided by whose tenant it is: compare it
with the same tenant as it is now, or open another tenant's configuration for
review and check it against your own.

## What Kevin asked for

> local file export, compare from file same tenant with auto group selections
> from exported file, or cross tenant compare with no auto selection, more for
> comparing against baseline policies to see if a client has 100% of them
> configured across their existing policy set since every org does things
> different

That is three features:

1. **Export.** Save the loaded tenant and the simulated endpoint to a file.
2. **Same-tenant compare.** Load a file, restore the endpoint it was saved
   with, and show what changed for that endpoint between then and now.
3. **Cross-tenant coverage.** Load another tenant's file and check, setting by
   setting, whether one tenant configures what the other configures, wherever
   and however it is split across policies.

Kevin's later framing (2026-12-01) adds a fourth: **review another tenant from
its file**, browsing it in Preflight as if connected. And: "I think we need to
key off the tenant ID so the user knows what mode they are in."

## Two modes, keyed on the tenant

Opening a file compares its tenant ID with the tenant the app has
loaded (`snapshotTenantMatch` in `snapshot.ts`):

| Result | Mode | What the admin gets |
| --- | --- | --- |
| `same` | **Compare with this tenant** | The live tenant stays on screen. The file's endpoint is restored and simulated then and now; a panel shows what changed. |
| `different` | **Review another tenant** | The file becomes the data source. Preflight, the Manifest and the exports run over it, read-only. "Compare with my tenant…" opens the coverage check. |
| `unknown` | **Review another tenant**, with "This file doesn't say which tenant it came from" in the banner | One side has no tenant ID: a file saved by a build that couldn't read one. Same-tenant compare restores group ids, which is wrong for a different tenant, so an unidentified file never gets it. |

Group-id overlap is no longer used to guess the mode. The mode has to be
something the admin can trust at a glance, and "most of the groups match" is a
guess.

A file from the same tenant can still be opened for review ("Open as review
instead" in the compare panel), to look at last month's configuration as it
was. The reverse is never offered.

### The mode indicator

A banner directly under the header, present for as long as the mode lasts,
in a colour no other banner uses (the demo banner is amber; this is violet):

```
Review mode
┌──────────────────────────────────────────────────────────────────────────┐
│ 📄 Reviewing Contoso from a snapshot file, saved 1 Dec 2026 14:02.       │
│    Read-only and not live: nothing here is read from Intune.             │
│                         [Compare with my tenant…]  [Close file]          │
└──────────────────────────────────────────────────────────────────────────┘

Compare mode (the live tenant stays on screen; the panel opens over it)
┌──────────────────────────────────────────────────────────────────────────┐
│ ⇄ Comparing with an earlier snapshot of this tenant, saved 1 Nov 2026.  │
│                                           [Show changes]  [Close file]   │
└──────────────────────────────────────────────────────────────────────────┘
```

In review mode the Connected/Demo switch is hidden (it describes the live
source, which isn't on screen) and Refresh is replaced by Close file, since
there is nothing to re-read. The browser tab title gains "(snapshot)".

### Review mode: what it takes

The engine needs nothing new: the demo build already runs every view over an
in-memory `TenantData`, and review mode does the same over the file's. The
work is in `apps/web`:

| Piece | Size |
| --- | --- |
| Generalise `demoApi` into an in-memory API over any `TenantData`; the demo becomes one use of it | small |
| Make `api` switchable at run time (a delegating object), so the self-hosted and browser builds can swap to the file and back without a reload | small |
| App state for the mode, the banner, Close file, remounting both views on enter and exit | medium |
| Restore the file's own endpoint on open: the file's groups are that tenant's groups, so automatic selection is correct here | small |
| Turn off what can't work from a file: Start from a real device (no Graph access to that tenant). Point Open in Intune links at the file's tenant (`withTenantPortalLinks`); only a file with no tenant ID greys them out | small |
| Export file names carry the file's tenant label | small |
| Tests: API conformance for the in-memory source, mode reducer | small |

Overall, about the size of the compare panel itself. The live tenant stays
loaded behind the file, so closing it returns at once, and the coverage check
has both sides in memory (a large tenant is around 15 MB; two fit).

### Tenant ID handling

Kevin: "just use tenant ID". Every file stores the tenant's GUID, lowercased,
masked or not, and the banner and file name name a tenant by it
(`tenant 72f988bf…`). There is no name field and no new Graph permission.
Tenant IDs aren't secret: Entra publishes the one for any domain at
`login.microsoftonline.com/<domain>/v2.0/.well-known/openid-configuration`.

An earlier pass stored only a SHA-256 fingerprint in masked files. It was
dropped: a fingerprint of a public value hides nothing from anyone who
suspects the tenant, and it left review mode with no ID to show.

Where the GUID comes from, with no new permission in either build:

- Browser build: the signed-in MSAL account's `tenantId`.
- Self-hosted build: the `tid` claim of the app token it already acquires.
  MSAL's own `result.tenantId` can't be used: it comes from the ID token, and
  the client-credentials flow gets none. `TENANT_ID` in `.env` can't either:
  it may be a domain, and two spellings of one tenant must never compare
  unequal.
- Demo: the sample tenant goes by the all-zero GUID (`DEMO_TENANT_ID`), never
  issued to a real tenant, so a demo file is recognised as the demo's own.

Only a GUID is ever stored or compared (`normalizeTenantId`); a file whose
tenant isn't known opens for review, and the banner says it couldn't be
identified.

## The file

One JSON document, saved as `<tenant label>-<yyyy-mm-dd>.preflight.json`.

```jsonc
{
  "format": "intune-preflight-snapshot", // fixed; anything else is rejected
  "formatVersion": 1,                    // integer; see Versioning
  "createdAt": "2026-12-01T14:02:11.000Z",
  "appVersion": "4.0.0",
  "source": {
    "mode": "connected",                 // "connected" | "demo"
    "tenantId": "72f988bf-…",            // lowercased GUID; every file
    "loadedAt": "2026-12-01T13:58:40.000Z"
  },
  "endpoint": {                          // the simulator's endpoint when saved
    "platform": "windows",
    "groupIds": ["…"],
    "deviceFilterIds": ["…"],
    "unassignedPolicyIds": ["…"],
    "isAutopilotDevice": true,
    "groupTag": "KIOSK"
  },
  "masking": "masked",                   // "masked" | "unmasked"
  "tenant": { /* TenantData, as the engine reads it */ }
}
```

`tenant` is the engine's own input type (`TenantData` in
`packages/engine/src/tenantData.ts`): policies with their normalized settings
and assignments, groups (names, dynamic rules, nesting), Assignment Filters,
Autopilot profiles, apps and their assignments, and the load's warnings. Storing
the engine's input rather than a computed result is what makes compare work: any
endpoint can be re-simulated against a file, not only the one it was saved with.

### What it leaves out

- **Tokens, secrets, credentials.** None of the three builds holds any of these
  in `TenantData`, and the file is built from `TenantData` only.
- **Devices and users.** Preflight never reads user objects, and a real device
  picked with "Start from a real device" is saved as the groups and filters it
  produced, not as the device.
- **Masked by default** (`SNAPSHOT_MASKED_ITEMS` in `snapshot.ts`):
  - Platform script content (PowerShell and shell), the one field likely to
    hold something sensitive: a pasted password, an internal host name. Each
    script is replaced by its line count and a fingerprint, so a changed script
    still shows as changed in a compare.

  The save dialog has one explicit choice, **Include everything (unmasked)**,
  which keeps the scripts, and says what it adds. When a masked file is
  compared with a live tenant, the live side is masked the same way first
  (`maskTenantData`), so an unchanged script reads as unchanged. Nothing else in the file is
  masked in either mode: secret values in Settings Catalog and OMA-URI settings
  arrive from Graph already encrypted or empty, and app detection scripts are
  never read.

### Versioning

`formatVersion` is a single integer, bumped only when an existing field changes
meaning or is removed. New optional fields do not bump it; readers ignore fields
they don't know. A file with a higher version than the app reads is refused with
"This snapshot was saved by a newer version of Intune Preflight (format N).
Update to open it." A lower version is migrated on load by
`parseSnapshot` in `packages/engine/src/snapshot.ts`, which is the only place
that reads the file.

`TenantData` itself changes between releases (v3.0 added apps, v3.1 added
`portalUrl`). Everything added to it so far has been optional, and the engine
already treats a missing optional field as absent, so an older file loads. If a
release ever makes a `TenantData` field required, that release bumps
`formatVersion` and adds a migration.

### Where it is produced

| Build | Where the tenant lives | How the file is made |
| --- | --- | --- |
| Demo (static) | in the tab | `createSnapshot` over `demoTenantData()` |
| Browser (delegated) | in the tab | `createSnapshot` over the loaded tenant |
| Self-hosted | in the server | new read-only `GET /api/snapshot`, returns the cached `TenantData`; the browser builds the file |

The self-hosted route reads the same cache `/api/simulate` reads; it makes no
new Graph call and writes nothing. The browser saves the file through the
existing `saveDownload` Blob path, so nothing is uploaded anywhere.

Compare runs the engine in the browser in all three builds, because the "then"
side only exists in the file. The self-hosted build's bundle therefore gains the
engine (it is pure, about the size of the demo's). No tenant data goes back to
the server.

## Same-tenant compare

1. The file's tenant ID matches the loaded tenant's.
2. The endpoint is restored from the file: platform, groups, filters, Group
   Tag, Autopilot, waitlisted policies. Ids that no longer exist in the current
   tenant are listed by their saved names ("Group *Kiosk – Pilot* no longer
   exists") and dropped from the "now" side.
3. Both sides are simulated with `computeSimulation` and compared by
   `diffSimulations`:
   - settings added, removed, or with a changed value (keyed on `settingId`);
   - policies that now apply or no longer apply, and policies whose settings
     changed;
   - conflicts gained and lost;
   - apps added, removed, or with a changed intent.
4. The panel has three buttons: **Export to Excel**, **Open for review** and
   **Simulate endpoint groups**. The last replaces the simulator's endpoint
   with the restored one; a line under the buttons says so. (Round two made
   it a link below the buttons; round four made it a button again, because
   it takes you into the working simulator, from where the analysis can be
   opened again.)

## Cross-tenant coverage

Reached from review mode ("Compare with my tenant…"). No endpoint is mapped
across: group ids and names mean nothing in another tenant. The two sides are
the file's tenant and the signed-in tenant, and a switch picks which is the
**reference**: the file (a golden tenant's file checked against a client you
are signed in to) or my tenant (your golden tenant checked against a client's
file). It defaults to the file. The admin picks the platform and, optionally,
which reference policies count.

The question per reference setting is: does the target configure it, anywhere,
and with what value? Policy names and the way settings are split into policies
are ignored. This logic is the shared module below; the OIB comparison uses it
with the OIB's policies as the reference.

Only settings that reach an assignment count (Kevin, decision 3). Result per
setting, judged on the target's assigned policies: **match**, **different
value**, **mixed** (several assigned policies disagree with each other),
**can't compare value** (configured in a different policy model whose value
can't be mapped). A setting found only in unassigned policies is **configured
but not assigned**, listed on its own and not counted. Otherwise **missing**.

Two headline numbers, each a percentage of the comparable reference settings:
configured (in at least one assigned policy) and matching.

Exported as xlsx and CSV, one row per reference setting, for handing to a
client.

## Shared module: `packages/engine/src/settingCoverage.ts`

Pure, no I/O, no UI. API:

```ts
coverageInputsFromPolicies(policies, { platform?, policyIds? }): CoverageSetting[]
settingIdentity(setting, policyId): SettingIdentity
compareSettingCoverage(reference: CoverageSetting[], target: CoverageSetting[]): SettingCoverageReport
settingCoverageToCsv(report) / settingCoverageToXlsx(report)
```

`CoverageSetting` is a `CspSetting` plus where it came from (policy id, name,
kind, platform, and whether the policy is assigned to anything). Statuses are
judged on assigned target entries; `unassigned` covers the rest. The report
still lists every target entry, assigned or not.

### Setting identity

Matching is only as good as the key. In order:

| Setting comes from | Primary key | Also matches on |
| --- | --- | --- |
| Settings Catalog | `def:<settingDefinitionId>` | `csp:<cspNode>` when the definition has a CSP path |
| OMA-URI | `csp:<cspNode>` | |
| Legacy template in the crosswalk | `id:<type>:<property>` | `csp:<cspNode>` |
| Other legacy template, compliance, update ring | `id:<type>:<property>` | |
| Legacy Endpoint Security intent | `id:endpointSecurity:<definitionId>` | |
| Wi-Fi, VPN, certificate, custom payload, script | not comparable | |

A Settings Catalog definition id is the same string in every tenant, which is
why it is the primary key. The CSP node lets a tenant that sets
`Accounts/AllowMicrosoftAccountConnection` through OMA-URI, or through a Device
Restrictions template property in the crosswalk, count as configuring the
reference's Settings Catalog setting.

The last row is the honest edge: those settings are namespaced per policy
(`<type>:<policyId>:<key>`) because two Wi-Fi profiles are two networks, not a
conflict. There is no tenant-independent identity to match them on, so they are
counted and listed as "not compared" rather than reported as missing.

### Value comparison

- Same model on both sides: trimmed, whitespace-collapsed, case-insensitive;
  comma-separated lists compare as sets, so `"a, b"` matches `"b, a"`.
- Different models: a crosswalked template uses its mapped CSP value. Values
  are bucketed the way cross-model detection already does (block, disabled, 0
  versus allow, enabled, 1). If either side is outside those buckets and the
  raw values differ, the result is **can't compare value**, not different. An
  OMA-URI `2` and a Settings Catalog `Required` may well mean the same thing,
  and the tool does not guess.

## UI

No new tab (Kevin): the top bar stays at two tabs.

- A **📄 Snapshots ▾** menu beside **Export** in the full merged baseline
  panel, the one **Open ↗** opens (Kevin: its own menu, not inside Export,
  and only once you drill into the baseline; not in the app header or the
  Baseline rail). **Save snapshot…** opens the save dialog.
- **Desktop only** (Kevin: "built for the big screen"). The compact layout
  (below 1024px, `isCompact()` in `viewport.ts`) shows no Snapshots menu; the
  desktop-layout override counts as desktop. A window that shrinks to compact
  with a file open closes the file and says why, rather than squeezing a
  compare or review into the compact layout.
- **Open a snapshot…** is the menu's other item. It reads the file, works out the mode
  from the tenant ID, and either opens the compare panel over the
  live screen (same tenant) or switches into review mode (another tenant).
  The mode banner says which, before anything else on screen changes.

The save dialog says plainly what is in the file before anything downloads:

> This file contains your tenant's Intune configuration: every policy and its
> settings, assignments, group names and dynamic rules, Assignment Filters,
> Autopilot profiles and apps, plus the endpoint set up in Preflight now.
> Treat it like an export from the admin center. It is saved to this computer
> only; nothing is uploaded.
>
> It is saved to this computer only. Nothing is uploaded. The file names the
> tenant by its ID, `72f988bf-…`, so Intune Preflight can tell whether a file
> is from this tenant when you open it.
>
> Masked unless you include everything: platform script contents (kept as a
> line count and fingerprint).
>
> [ ] Include everything (unmasked): adds the full text of every platform
> script. Anyone you give the file to can read them.

Demo work (a sample snapshot to compare against) is deferred until the design
is settled (Kevin).

## Scope: this endpoint or whole tenant

Scope is chosen when comparing, not when saving (Kevin, agreed). The file
always holds the whole tenant plus the endpoint, so one file serves both, and
the compare panel switches between them without reloading.

| | Group memberships (this endpoint) | Settings only |
| --- | --- | --- |
| **Same tenant** | The file's endpoint, restored and simulated then and now. Built (`diffSimulations`). | Not in v4.0. Kevin: this is drift detection and audit, a different use case. See [Later](#later). |
| **Cross tenant** | Reference: what the file's saved endpoint receives in its own tenant (the golden device; Kevin, agreed). Target: what the endpoint set up in Preflight receives in the signed-in tenant. Each side is simulated in its own tenant, so no group mapping is needed. | Every reference policy for the platform (or the ones ticked) against every target policy; assigned settings only. Built (`compareSettingCoverage`). |

Same tenant therefore has one scope and no switch. Cross tenant opens on
**Settings only**, the baseline question Kevin started with. (Kevin renamed
the two scopes in round two, from "This endpoint" and "Whole tenant", and the
coverage panel's "Reference" to "Baseline".)

## Later

- **Drift detection and audit**: a whole-tenant diff over time, by object id
  (policies, apps, assignments, group rules, filters, Autopilot profiles added,
  removed, renamed or changed). Needs a new `diffTenants`. Kevin sees it as a
  separate, on-demand use case.
- **Two files, no live tenant**: review file A, compare with file B. The engine
  already takes any two `TenantData`; this is UI only.

## Admin-center links in review

Kevin (2026-12-02) wants Open in Intune to work in review. The file already
holds each object's admin-center address, recorded by the load. For another
tenant's file, `withTenantPortalLinks` puts the file's tenant ID first in the
path: `https://intune.microsoft.com/<tenantId>/#view/...`, and the same for
entra.microsoft.com. Microsoft's Q&A answers give this form for the Azure
portal. Opening one with Microsoft's own public tenant ID showed both admin
centers honour it: the sign-in goes to `login.microsoftonline.com/<tenantId>/`
instead of the generic endpoint. Not yet confirmed past sign-in: that a GDAP
or guest admin then lands on the object itself.

## Verification

Walked through in the browser pane, 2026-12-01:

- **Demo build**: save masked and unmasked; the saved file reopened with one
  setting edited and one policy removed opens as a compare and lists exactly
  those changes; "Open this endpoint in Preflight" restores it; the same file
  under another tenant ID opens for review; coverage in both directions and
  both scopes; CSV export; Close file returns the live endpoint.
- **Self-hosted build, Kevin's tenant** (163 policies, 5 platform scripts):
  masked save fingerprints all 5 scripts, unmasked keeps them; the file
  reopened compares as "No changes" across 266 settings; under another tenant
  ID it opens for review with the Manifest and simulator over the file and
  device lookup explaining why it can't run; coverage with three policies
  removed reports 15 missing.

Bugs the walk-through found, all fixed: the server reported no tenant GUID
(see above); every script read as changed against a masked file; the CSP-node
fallback paired two Settings Catalog settings under one App Control node;
reference settings from unassigned policies counted as requirements; long
values (an App Control XML policy) filled the panel.

## Settled

- File name and extension: `.preflight.json`, plain JSON, not compressed. A
  large tenant is around 15 MB uncompressed; gzip in the browser would need
  `CompressionStream`, which iPadOS Safari got only in 16.4.
- The self-hosted build gets `GET /api/snapshot`, read-only.
- The mode is decided by the tenant ID alone, with no group-id guessing; an
  unidentified file opens in review mode and the banner says so.
- Coverage takes reference settings from assigned policies only: a policy that
  reaches none of the reference tenant's devices isn't part of its baseline.
- The CSP-node fallback only matches across policy models. Two Settings
  Catalog definitions under one node are two settings.
- Not-comparable settings are excluded from both percentages and listed.
- Kevin's answers, 2026-12-01:
  1. Mask by default; one explicit "include everything (unmasked)" choice
     that says what it adds.
  2. No tab. Save and compare live in the existing export menus; the compare
     opens as a panel over the current screen.
  3. Only settings reaching an assignment count toward coverage; the rest are
     listed as "configured but not assigned".
  4. No demo-specific work until the design is settled.
- Kevin's scope answers, 2026-12-01: scope is chosen at compare time; cross
  tenant "this endpoint" uses the file's saved endpoint as the golden device;
  whole-tenant drift is a separate, later use case; the mode keys off the
  tenant ID.
- Kevin's last answers, 2026-12-01: review mode ships in v4.0; tenants are
  named by their ID, with no name field; the coverage reference switch
  defaults to the file.
