# Christmas Kittens Adult Hoodie pilot

One unpublished Shopify product for Product SKU `7216454957-320`, Artwork SKU
`7216454957`, Mockupify template `10681`, and 18 variants at $33.99. The prior
Phase C approval fixes the artwork and catalog inputs. Each provider operation
requires its own owner approval.

## Evidence for the review packet

| Check | Observation |
|---|---|
| Master Input | Live row 192 shows Christmas Kittens, source title **Cozy Kittens Holiday Squad**, vendor **test test**, garment **Adult Sweatshirt**, supplier codes `11, 50`, and blank completion. The reviewed garment mapping resolves Adult Sweatshirt to the hoodie. Use the current row's full description, tags, and exact designer evidence. |
| Original artwork | Drive metadata for `2.png` returned SHA-256 `29fe79a6b6843659876a3df7842716d38c59b04868712a7bd05d5607f39b3a71`. Drive revision history reported current revision `0Bxp2bQCH2I1McmhVNGFaUWlZSlFWYVk5aGpPRnVXcWhTbVZrPQ`. Both match the existing approved pin. |
| Adult output and mockup | The existing approval pins production SHA-256 `16f8e7f0dc5a961ece79a4abbc1a63721b9f81ab475d1b41afd318c61b149605` and mockup SHA-256 `3ce13eb68ddcbe7e267faa3020fbd95001e2e93bb9615a598261d5cb3e3cc85b`. Connected Drive search did not return the finished PNG. Verify the upload receipt and exact local mockup bytes on PRINTHOST. |
| Shopify duplicate screen | The Tees 4 Admin product view returned no results for the exact Product SKU, artwork name, or source title. Retain the worker's full catalog duplicate check before each POST. |
| Mockupify | The app opened from Tees 4 Admin. Its catalog lists `10681` as **Hoodie**, **Unisex Hoodie**. The complete selected color IDs, sizes, current prices, and remote batch/design/export absence still require the authenticated worker preflight. |
| Publication and Hextom | Initial zero sales-channel publications and an active Hextom hold are unverified. Hextom history showed a daily remove-`adjust` task completed at 6:00 PM on December 8. That observation supplies neither a current pause nor queue-empty evidence. |

The table records point-in-time reads. Use the fresh operation preview as
the approval record. The exact 18-row color and size matrix comes from the
validated crosswalk and provider catalog on PRINTHOST.

## Open and verify the existing isolated checkout

These commands inspect the tasks and prepare the isolated checkout. They
require the reviewed SHA from the current draft PR. Run the update after
authorization to update that checkout. Stop if a relevant worker is still
using it. Task state checks do not change a task.

```powershell
$ErrorActionPreference = 'Stop'
$Checkout = 'C:\Users\austi\tees4-phase-c-review'
$Commit = Read-Host 'Full reviewed PR #19 commit SHA'
if ($Commit -cnotmatch '^[0-9a-f]{40}$') { throw 'A full reviewed commit SHA is required.' }
Get-ScheduledTask -TaskName 'Tees4 Production Artwork','Tees4 Production Artwork - Dry Run' |
    Select-Object TaskName, State, @{Name='Enabled';Expression={$_.Settings.Enabled}}
$ActiveReview = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" |
    Where-Object { $_.CommandLine -and $_.CommandLine -like "*$Checkout*" }
if ($ActiveReview) { throw 'Wait for the active isolated review worker to finish.' }
Set-Location -LiteralPath $Checkout
$Tracked = git status --porcelain --untracked-files=no
if ($LASTEXITCODE -ne 0 -or $Tracked) { throw 'Inspect tracked changes before updating this checkout.' }
git fetch origin fix-18-accepted-shopify-output
if ($LASTEXITCODE -ne 0) { throw 'Fetching the PR failed.' }
git merge-base --is-ancestor $Commit origin/fix-18-accepted-shopify-output
if ($LASTEXITCODE -ne 0) { throw 'The approved commit is outside the PR branch.' }
git merge --ff-only $Commit
if ($LASTEXITCODE -ne 0 -or (git rev-parse HEAD).Trim() -ne $Commit) { throw 'The isolated checkout is not at the reviewed commit.' }
npm.cmd ci
if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed.' }
npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw 'Build failed.' }
```

Use the existing Phase C config and crosswalk, and the isolated SQLite files
from [the established setup](production-mockupify-dispatch.md#preview-the-four-plans-on-printhost).
If an isolated copy is missing, obtain the authorized consistent copy.
Do not substitute a live database or create an empty replacement.

```powershell
$Root = Join-Path $env:LOCALAPPDATA 'Tees4-Production-Worker'
$Review = Join-Path $Root 'phase-c-isolated-discovery'
$env:TEES4_PRODUCTION_QUEUE_DATABASE = Join-Path $Review 'christmas-kittens-queue.sqlite'
$env:TEES4_DATABASE = Join-Path $Review 'registration-worker.sqlite'
$env:TEES4_ARTWORK_UPLOAD_JOURNAL = Join-Path $Review 'artwork-upload-handoff-copy.sqlite'
$Databases = @($env:TEES4_PRODUCTION_QUEUE_DATABASE, $env:TEES4_DATABASE, $env:TEES4_ARTWORK_UPLOAD_JOURNAL)
foreach ($File in $Databases) {
    if (-not (Test-Path -LiteralPath $File -PathType Leaf)) { throw "Missing isolated SQLite file $File" }
}
@'
import { DatabaseSync } from 'node:sqlite';
for (const path of process.argv.slice(2)) {
    using db = new DatabaseSync(path, { readOnly: true });
    const checks = db.prepare('PRAGMA integrity_check').all();
    if (checks.length !== 1 || checks[0].integrity_check !== 'ok') throw Error('SQLite integrity check failed');
}
'@ | node.exe --disable-warning=ExperimentalWarning --input-type=module - @Databases
if ($LASTEXITCODE -ne 0) { throw 'An isolated SQLite file failed integrity verification.' }

$ArtworkConfig = Read-Host 'Full path to the existing reviewed Phase C artwork config'
$ColorMappings = Read-Host 'Full path to the existing verified Tultex crosswalk'
$AdultManifest = Join-Path $Root 'mockupify-staging\7216454957-cbe3c259d855403ebaa4ee24bbae5684\mockupify-artwork-staging.json'
foreach ($File in @($ArtworkConfig, $ColorMappings, $AdultManifest)) {
    if (-not (Test-Path -LiteralPath $File -PathType Leaf)) { throw "Missing existing reviewed evidence $File" }
}
$Evidence = @('--config', $ArtworkConfig, '--manifest', $AdultManifest, '--color-mappings', $ColorMappings)
$Cli = '.\dist\src\cli.js'
$Sku = '7216454957-320'
$Coverage = & node.exe $Cli production-coverage | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or -not $Coverage.complete) { throw 'Verify fresh complete isolated Shopify discovery.' }
$Plan = & node.exe $Cli production-mockupify-registration-preview $Sku @Evidence | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or $Plan.productSku -ne $Sku -or $Plan.templateId -ne 10681 -or
    $Plan.variantCount -ne 18 -or $Plan.retail -ne '33.99') { throw 'Adult Hoodie preflight failed.' }
$Plan.plan.catalogColors | ForEach-Object {
    $Color = $_
    $Color.sizes | ForEach-Object {
        [pscustomobject]@{ Color = $Color.name; ColorId = $Color.id; Size = $_; Retail = $Color.price }
    }
} | Format-Table
$Plan | Select-Object productSku, sourceRow, templateId, variantCount, retail, pngSha256, planDigest, unresolvedReview
```

This preflight writes neither SQLite nor providers. An expired isolated scan
requires the existing [safe isolated discovery procedure](production-preparation.md).
An existing registered or claimed plan goes through workflow status and
reconciliation. Preserve the same journal and do not try to register it again.

## Separate decisions before live actions

1. **Local registration.** With approval to save the plan, rerun the preview
   with a new `--output` path under the isolated directory and verify its
   digest still matches the reviewed preview. Follow
   [local approval, durability, and registration](production-mockupify-dispatch.md#register-one-reviewed-plan-after-separate-owner-approval).
   A verified durability backup is an isolated local write.
2. **Independent provider review.** Collect the actual linked account,
   template output, zero live and staged publications, and exact expected
   metadata. Assemble the provider review JSON described in
   [the supervised runbook](production-mockupify-dispatch.md#supervise-the-first-shopify-product).
   Run the new read-only preview below before recording it. The preview
   checks catalog coverage, duplicates, remote conflicts, source, and
   artwork. Recording the review requires a separate local action.
3. **Provider operations.** Run the supervised command in preview mode for
   `create_batch`, then `upload_design`, then `start_export`. Supply a fresh
   observation for each current batch/design state. Approve each exact
   `approvalDigest` with its expiry before issuing that operation's
   `--execute` command. Use the [exact PowerShell dispatch commands](production-mockupify-dispatch.md#supervise-the-first-shopify-product).
   Export requires the independent Hextom hold, zero publications, and
   the configured margin before 4:20 PM America/Chicago.
4. **Readback.** Run supervised reconciliation and inspect the same
   journal. Require a linked finished export, one Shopify Product GID,
   18 exact verified Variant GIDs, the reviewed matrix at $33.99, the
   expected artwork/design linkage and attribution, zero live or staged
   publications, and an SKU handoff. Continue with
   [separate SKU processing authorization](sku-processing.md#supervised-handoff-from-a-verified-mockupify-export).
   Keep Master Input completion and publication unchanged until separately
   authorized.

```powershell
$ProviderReview = Read-Host 'Full path to the actual provider review JSON'
& node.exe $Cli production-mockupify-supervised-review $Sku @Evidence --review $ProviderReview --preview
if ($LASTEXITCODE -ne 0) { throw 'Provider review preflight is held.' }
```

A lost acknowledgment calls for reconciliation against the original
claim. Do not delete provider objects, restore an older journal over the
claim, or retry a POST while the outcome is unknown. For a product that
appears published or differs from the reviewed matrix, preserve the GIDs
and journal and stop for owner review. The runbook has the exact recovery
proof fields for ambiguous batch or design writes.

## Reconcile the existing Adult Hoodie export

The reported live run for `7216454957-320` used batch `6156`, design
`70333` and finished export `20216`. Independent Shopify reads confirmed
Product GID `gid://shopify/Product/10504471642403`, 18 variants at $33.99,
initial SKUs tied to design `70333`, and zero live or staged publications.
The Shopify tag set contains `Holidays`, `Christmas`, `Animals & Pets`,
`Cats`, and `adjust`, plus `320`, `Adult`, `hoodie`, and `readytobuy`.

On December 9, 2026, the Tees-4 owner approved those nine exact tags
for this existing product in the PR #19 continuation. The authenticated
Mockupify catalog returned a single matching non-library template
`10681` but omitted its tag settings. This approval establishes the
expected Shopify output for the existing export. Future products still
require independent approval of their expected tags.

Reconciliation applies the approval only when the finalized Phase C
journal and the fresh finished export agree on the shop, Product and
Artwork SKUs, template, batch, design, export, exact Shopify GID and
reviewed colors. The stable Shopify read must have all nine tags with
exact spelling and casing, with no duplicates or additional tags.
The journal records the approval scope, provenance, digest and original
expected tags in the reconciliation event. The original plan and
dispatch claims remain intact.

The live sequence to preserve in the unattended worker is:

| Step | Provider operation | Pilot linkage |
| --- | --- | --- |
| 1 | `POST /api/batches/` with the deterministic batch name, then verify the empty batch | Batch `6156` |
| 2 | `POST /api/designs/` with the approved PNG and reviewed multipart metadata, then verify the design in the batch | Design `70333` |
| 3 | `POST /api/exports/` with the batch ID and verified color IDs | Export `20216` |
| 4 | `GET /api/exports/20216/`, confirm one created product for the exact batch, design, template and colors, then independently read the exact Shopify GID twice | `gid://shopify/Product/10504471642403` |
| 5 | Persist the verified SKU handoff in the same journal | Exact product and variant GIDs, initial SKUs, source row and both assigned SKUs |

Steps 1–3 are recorded pilot history. After installing the reviewed
correction, resume at step 4 using the existing isolated journal and
the original export claim. Do not register another plan, repeat a POST,
or replace the journal. The existing
publication and Hextom checks still apply. An expired reconciliation window
or a previously observed publication keeps the handoff held.

```powershell
$Sku = '7216454957-320'
$Cli = '.\dist\src\cli.js'
$Correlation = 'ced0c5fb5cf84e39f7ac7c0fd503ac12a84c47aafcdbb7f14d377d9a8be6b47a'
& node.exe $Cli production-mockupify-workflow-status --product-sku $Sku
& node.exe $Cli mockupify-writer-inspect $Correlation
& node.exe $Cli production-mockupify-supervised-reconcile $Sku
& node.exe $Cli mockupify-writer-inspect $Correlation
```

Before reconciliation, verify the batch, design, export and existing
claim in the inspected journal. Afterward require
`validated_for_binding_review`, no metadata issues, the exact Shopify GID
above and a handoff with 18 variants. The reconciliation event should
include `tagApproval` with scope `existing_export_tag_readback` and the
nine approved tags. Then run the read-only SKU handoff check.

```powershell
& node.exe '.\dist\src\observed-worker.js' mockupify-sku-replacement-handoff $Correlation
```

Any subsequent Shopify SKU mutation follows the existing
[supervised SKU procedure](sku-processing.md#supervised-handoff-from-a-verified-mockupify-export).
Publication remains a separate decision.

### Diagnose a source hold before retrying reconciliation

When Shopify readback passes but the handoff reports
`MOCKUPIFY_SOURCE_CHANGED`, use the existing isolated worker database on
PRINTHOST and run:

```powershell
& node.exe '.\dist\src\cli.js' production-mockupify-source-diagnose 7216454957-320
```

The command opens the journal read-only and uses the same Master Input
reader and exact matching rules as supervised reconciliation. It reports
the SKU's physical row matches and the original and current values of
changed fields, including Column I. Use the same `--header-row` and
`--garment-header` as reconciliation if either default was overridden.
Formatting labels are diagnostic only. Any exact value difference still
blocks the handoff.

For row 192, Column I was blank during Phase C and later displayed
`Yes` while the SKU handoff was still held. Confirm whether the
completion entry is correct before changing anything. A valid completion
requires investigation of the existing recorded product and SKU state.
If the entry was premature, resolve it through the authorized sheet
operator workflow. Rerun the diagnostic and confirm `sourceMatches: true`
before running supervised reconciliation against the same export and
journal. Preserve the original plan, dispatch claims and unpublished
state.

## After the Adult Hoodie passes

Scope the first time-limited policy to `7216454957-202LS`,
`2874528761-235`, and `2874528761-320Y`. Use the
[existing policy format and 15-minute cycle](production-mockupify-dispatch.md#policy-gated-follow-up-cycles).
The cycle advances at most one operation per target per invocation,
capped at three targets, with one dispatcher lock. It requires the verified
Adult Hoodie and Hextom result. Test the arguments in dry-run mode, validate
each finalized plan digest, and keep live execution disabled until the
owner approves scheduling. To pause future sends, withdraw the policy.
Reconcile any in-flight claim before a rollback or build change.

General Master Input admission still needs authoritative retail and
template evidence for new SKUs, independent provider publication and
Hextom observations, and separately approved enrollment limits. The
read-only provider review uses the existing adapter checks and holds if
those prerequisites cannot be established.
