# v4 design note: Open Intune Baseline comparison

Status: decisions taken by Kevin on 2026-12-01 (see the end). Branch `claude/v4-oib-compare-4b4068`.

## What it does

Compare the tenant's production configuration with the [Open Intune Baseline]
(OIB), at **setting level**, never by policy name. It opens on a decision:

- **Migrate to OIB.** For each OIB policy: which of its settings the tenant
  already configures, in which production policies, with the same value or a
  different one, and which it doesn't. Then the production settings OIB doesn't
  cover at all, which have to be kept or moved somewhere. Reads as a migration
  worksheet and exports to Excel.
- **Audit against OIB.** The tenant keeps its own policy structure. For every
  OIB setting: configured somewhere in production with the same value, with a
  different value, or missing. Coverage percentage per OIB policy and overall.

Both modes are two views over one comparison result: the engine computes it
once.

[Open Intune Baseline]: https://github.com/SkipToTheEndpoint/OpenIntuneBaseline

## What OIB actually is (checked 2026-12-01)

- Repo `SkipToTheEndpoint/OpenIntuneBaseline`, by James Robinson
  (SkipToTheEndpoint). Docs at docs.openintunebaseline.com.
- **Licence: GPL-3.0.** This is the main constraint on sourcing (below).
- Releases are **git tags per platform** (`windows-v4.0.1`, `byod-v2.0`, ...)
  with no release assets. A root `releases.json` lists every platform's current
  version, channel (stable / beta / unstable) and tag. Each platform folder has a
  `PolicyManifest.json` (policy name, `oibId`, type, scope, supersession).
- Policies are per-policy JSON exports made with IntuneManagement, i.e. raw
  Graph objects, under `WINDOWS/IntuneManagement/<type>/`:
  - `SettingsCatalog/` (57 at v4.0.1): `deviceManagementConfigurationPolicy`
    with a `settings[]` array of `settingInstance`s. **No `settingDefinitions`**:
    choice values are raw option ids
    (`device_vendor_msft_policy_config_defender_allowarchivescanning_1`), with no
    display names or option labels.
  - `CompliancePolicies/` (9): `windows10CompliancePolicy`, legacy template.
  - `UpdatePolicies/` (3): `windowsUpdateForBusinessConfiguration` rings.
  - `DriverUpdateProfiles/` (3), `DeviceConfiguration/` (1, Endpoint Analytics).
  - Every policy's `description` carries `OIBID:<guid>`, which survives import.
- Platforms: **Windows v4.0.1 stable**; Windows 365 v1.0 and macOS v1.0
  "unstable" (macOS v2.0 beta on a branch); iOS beta on a branch; BYOD v2.0 is
  App Protection, which Preflight doesn't model; Android in development.
- OIB already has tools that compare a tenant with it (OIB Deployer, TenuVault).
  Those compare OIB policies by OIB id. What Preflight adds is the setting-level
  match against a tenant that **didn't** import OIB.

## Sourcing: bundle or fetch

| | Bundle at build time | Fetch from GitHub at runtime |
|---|---|---|
| Freshness | As of our last release (monthly) | Latest tag the moment you click |
| Offline / air-gapped self-host | Works | Needs github.com reachable |
| Privacy | No third-party request | The tab requests `raw.githubusercontent.com` (CORS `*`). GitHub sees an IP and a public file path; **no tenant data is sent** |
| Licence | We redistribute a modified GPL-3.0 work inside an MIT repo and bundle | We redistribute nothing; we link and credit |
| Demo | Works out of the box | Works (the demo is itself served from GitHub Pages) |

**Recommendation: fetch at runtime, on an explicit click, pinned to the tag
`releases.json` names as the platform's stable release.** It is what "the most
recent OIB release" literally means, and it keeps GPL-3.0 content out of the
MIT repo and bundles entirely. The click is the consent: the button says it
downloads OIB from GitHub and that nothing from the tenant is sent. Fetched
JSON is held in memory for the tab, like the tenant data.

Tests use a small hand-written fixture in OIB's export shape, not copied OIB
files.

If Kevin prefers bundling: keep it as a separate static JSON asset (not
compiled into the JS), in its own folder with GPL-3.0's text and a note naming
the source tag and saying it is a modified extract, and ideally ask James
first. That is the "aggregate" reading of GPL-3.0 §5; I'm not a lawyer.

Either way, credit OIB by name, author, licence and link: in the panel itself,
in README/FEATURES and in NOTICE.

## Setting normalisation

The OIB JSON is run through **the same normalisers the tenant goes through**,
so both sides land on one identity:

| OIB export | Normaliser | Identity |
|---|---|---|
| Settings Catalog | `flattenSettingsCatalogEntries` | `settingDefinitionId` |
| Compliance, update rings, other templates | `flattenToCspSettings` | `<odataType>:<property>` |
| (Tenant) OMA-URI custom | `flattenOmaSettings` | `cspNode` |

Matching is two-tier:

1. **Exact id**: same `settingId`.
2. **CSP path**: a tenant OMA-URI or crosswalked template setting whose
   `cspNode` equals the OIB Settings Catalog id with its
   `device_vendor_msft_policy_config_` prefix stripped and `_` read as `/`.
   Reported as "matched by CSP path", so it's visible it's the weaker match.
   Only when the id found nothing, and only for a target of a **different
   policy model**. Two Settings Catalog definitions on one node are two
   settings: an ADMX or complex setting's children all carry their parent's
   node, and pairing them made OIB's Timezone policy score 90% on a tenant
   that matched it 10/10 (fixed 2026-12-03; same rule as `settingCoverage.ts`).

Not matched (documented, not guessed): tenant legacy Endpoint Security intents,
whose ids are intent-definition ids, and legacy template properties outside the
small crosswalk.

**Values.** OIB's choice values are option ids; the tenant's flattened value is
the option's label ("Allowed"). Comparing those would call every setting
"different". So the Settings Catalog normaliser also records the **raw value**
(option id, or the scalar) as a new optional `CspSetting.rawValue`, and the
comparison uses raw against raw where both sides have it, falling back to the
displayed value. Collections compare as sets. A tenant value that can't be put
in the same value space is "configured, value not comparable", never guessed.

OIB setting **names**: the exports have none. Where the tenant configures the
setting, its definition gives the name and option labels; where it doesn't
(the "missing" rows), the name comes from the id via `cspAreaForDefinition`
plus the last segment, and the value is the option id's suffix. Parsing
OIB's `SETTINGSOUTPUT.md` for labels is possible later (open decision 5).

**Update rings.** OIB ships three rings (Pilot / UAT / Production) of which a
device gets one. They're compared as one family: each ring is shown, and the
overall percentage counts only the best-covered ring of the family.

## Shared code

The matching and the statuses are Snapshots' setting-coverage module,
`packages/engine/src/settingCoverage.ts` (swapped in on `v4-integration`,
2026-12-04; OIB's own stand-in, `oib/coverage.ts`, is gone). `compareWithOib`
runs `compareSettingCoverage` once per OIB policy, with the tenant's
same-platform configuration policies, assigned or not, as the target. It then
adds what is OIB's own: names from the tenant, the ring families, the overall
figure, and the production settings no OIB setting matched.

What OIB needed from the shared module, added there for both features:
`compareValues` reads `CspSetting.rawValue`. Raw against raw when both sides
have one; when only one does (OIB's exports have option ids and no labels),
equal shown values agree, then the option ("1") is compared with the other
side's value if that is itself raw, and otherwise the verdict is
*unverifiable*. Across models the option is also tried against an OMA-URI's
plain value.

Statuses are the shared ones: match, different, mixed, unverifiable,
unassigned, missing, with the shared labels (`coverageStatusLabel`). Migrate
mode words them as actions instead (Already set, Decide, New with OIB...).

## Where it lives

- Engine: `packages/engine/src/oib/` — `parse.ts` (OIB JSON -> reference
  policies), `source.ts` (which release is newest, which files are policies),
  `compare.ts` (both modes' result, over `settingCoverage.ts`), `export.ts`
  (the two workbooks). Pure, like the rest of the engine. Tests in
  `oib.test.ts`, on a hand-written fixture in OIB's export shape.
- Web: **no new top-level tab** (Kevin, 2026-12-02). **Compare with OIB…**
  sits beside Export in the full merged baseline panel (the one **Open ↗**
  opens), as its own button next to the Snapshots menu rather than an item in
  it (Kevin, 2026-12-04: "Separate buttons"). It opens
  `apps/web/src/OibCompare.tsx` over the whole window, with Close. The
  comparison itself is tenant-wide and ignores the endpoint set up. Escape is
  left to the comparison while it's open. **Desktop only** (Kevin, 2026-12-02): the button
  is hidden, and an open panel removed, when `isCompact()` (below 1024 px unless
  the desktop-layout override is on); no device detection. It opens on the decision
  (two cards), then the load button, then the mode's view. The mode can be
  switched without reloading the release.
- Fetch: `apps/web/src/oibSource.ts`, in the browser in all three builds, with
  no referrer and no credentials, held in memory for the tab. The self-hosted
  build needs the tenant's policies in the tab for this, so the server has one
  read-only route returning the normalised policies (`GET /api/policies`),
  which the demo and live APIs answer from what they already hold.

## As built: notes

- **Unverifiable** covers a tenant value that is only a label (an Endpoint
  Security template value, a crosswalked legacy property, a sample setting
  without an option id) set against OIB's option id. It counts as
  configured, not as matching.
- When a setting is configured in several assigned policies that disagree,
  it is **mixed** (policies disagree): some devices get another value. Ring
  families are the exception (see above).
- **Only assigned policies count** (Kevin's rule, as in Snapshots): a setting
  configured only in unassigned policies is **unassigned** ("Configured but
  not assigned"), listed with the policy marked "(not assigned)", and is not
  part of the coverage figure.
- Coverage is `match / total`. The overall figure sums the counted policies, so
  a setting OIB ships in two policies (Controlled Folder Access in both ASR
  policies) counts twice.
- OIB's setting names: the tenant's name and area when the tenant has the
  setting anywhere, assigned or not; otherwise derived from the id.
- In the demo, the policies named "Win - OIB - ..." carry no `OIBID:`
  description, so none is labelled as an OIB import there.

## Decisions (Kevin, 2026-12-01)

All five went with the recommendation:

1. **Sourcing**: runtime fetch on click (recommended) or bundled snapshot.
2. **Demo tenant ids**: the demo's OIB-derived settings use made-up ids
   (`defender.allowarchivescanning`), so nothing would match a real OIB
   release. Recommended: re-key those to the real Settings Catalog ids and raw
   values from OIB, so the demo shows what a real tenant shows. Alternative: a
   demo-only alias table (contained, but fakes a match).
3. **Platforms in v4**: Windows only (recommended; it's the only stable OIB
   platform), or Windows and macOS v1.0.
4. **What counts as production**: assigned policies only (recommended; the
   Policy Waitlist isn't production), or every policy. Separately, policies
   that are themselves OIB imports (`OIBID:` in the description) are labelled
   as such in both modes rather than hidden.
5. **Labels from SETTINGSOUTPUT.md**: later, not in v4 (recommended).
