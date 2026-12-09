# Mockupify product dispatcher handoff (read-only development stage)

The approved mockup-only resize/palette method is permanently recorded in
`src/production-mockupify-standing-policy.ts`. The new
`production-mockupify-dispatch-plan` command takes the resulting local staged
manifests and binds them to exact Product SKUs from a current verified queue.

Example (use *exact* newly generated manifest paths on PRINTHOST):

```powershell
node dist/src/cli.js production-mockupify-dispatch-plan `
  --manifest "C:\path\7216454957\mockupify-artwork-staging.json" `
  --manifest "C:\path\2874528761\mockupify-artwork-staging.json"
```

The dispatcher planner:
- recomputes SHA-256 of every purported approved mockup PNG and enforces the
  1,500,000-byte limit, its standing method policy and expected transparent PNG format;
- matches each Artwork SKU **and** Adult/Youth/Toddler/Infant variation to the
  exact verified production output Drive ID and SHA-256 in the upload journal;
- reuses one approved image per variation across multiple garment Product SKUs;
- rejects duplicate manifest variation identities and any Shopify existing-product
  claim, unverified Shopify scan or unexpected queue state;
- derives the same deterministic batch name, design reference and correlation ID
  used by the existing Mockupify writer (so interrupted work can be reconciled);
- returns the proposed steps: `create_batch`, `upload_design`,
  `start_export`, `verify_shopify_readback`.

**This command does not make POST requests, authorize publication, or change the
existing live artwork scheduler.** For an otherwise eligible product it reports
`MOCKUP_ASSET_READY_FOR_WRITER_INTEGRATION` with
`FRESH_PHASE_C_AND_UNATTENDED_WRITER_REQUIRED`: current version of the production
writer is still restricted to supervised/pilot registration. The next implementation
must generalize its registration without loosening duplicate verification,
durable claims, publication/Hextom window safety, independent variant/price
verification or Shopify readback. The standing approval authorizes a method of
making mockup images only; it does not grant Mockupify or Shopify write access.

## Step 3: generalized batch journal registration (not remote creation)

The Christmas Kittens bridge turns live-verified Phase C evidence into four
separate pending registration plans. The pilot covers 24 Adult Long Sleeve,
20 Youth T-Shirt, 10 Youth Hoodie, and 18 Adult Hoodie variants. The two
other SKUs stay outside the pilot. The Adult and Youth indexed PNGs are
approved for mockups only.

### Preview the four plans on PRINTHOST

Use the isolated review checkout. Keep the existing
`christmas-kittens-queue.sqlite` and prior Phase C packets. Place standalone
SQLite copies of the authorized worker registry and artwork handoff journal
in the same directory under the names below. Use existing consistent SQLite
backups that contain the relevant evidence. The bridge refuses database
paths outside that directory, symlinks, and hard links. Use the existing
original-artwork config and verified Tultex crosswalk from Phase C.

```powershell
Set-Location 'C:\Users\austi\tees4-phase-c-review'
git fetch origin fix-18-accepted-shopify-output
if ($LASTEXITCODE -ne 0) { throw 'Unable to fetch PR #19.' }
git merge --ff-only origin/fix-18-accepted-shopify-output
if ($LASTEXITCODE -ne 0) { throw 'The isolated checkout needs review before updating.' }
npm.cmd ci
if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed.' }
npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw 'Build failed.' }

$Root = Join-Path $env:LOCALAPPDATA 'Tees4-Production-Worker'
$Review = Join-Path $Root 'phase-c-isolated-discovery'
$env:TEES4_PRODUCTION_QUEUE_DATABASE = Join-Path $Review 'christmas-kittens-queue.sqlite'
$env:TEES4_DATABASE = Join-Path $Review 'registration-worker.sqlite'
$env:TEES4_ARTWORK_UPLOAD_JOURNAL = Join-Path $Review 'artwork-upload-handoff-copy.sqlite'

$ArtworkConfig = $env:TEES4_PRODUCTION_ARTWORK_CONFIG
if (-not $ArtworkConfig) { $ArtworkConfig = Read-Host 'Full path to the reviewed Phase C artwork config' }
$ColorMappings = Join-Path (Get-Location) 'config\tees4-verified-tultex-colors-v1.json'
if (-not (Test-Path -LiteralPath $ColorMappings -PathType Leaf)) {
  $ColorMappings = Read-Host 'Full path to the existing verified Tultex crosswalk'
}
$Evidence = @(
  '--config', $ArtworkConfig,
  '--manifest', (Join-Path $Root 'mockupify-staging\7216454957-cbe3c259d855403ebaa4ee24bbae5684\mockupify-artwork-staging.json'),
  '--manifest', (Join-Path $Root 'mockupify-staging\2874528761-23b4e1db5eda4af8ace05da32e2476b2\mockupify-artwork-staging.json'),
  '--color-mappings', $ColorMappings,
  '--retail-approvals', (Join-Path (Get-Location) 'config\production-retail-approved-2026-12-08.json')
)
$Cli = '.\dist\src\cli.js'
$Coverage = node.exe $Cli production-coverage | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or -not $Coverage.complete) { throw 'Complete isolated Shopify discovery is required.' }

$PreviewId = [Guid]::NewGuid().ToString('N')
$Previews = @{}
$Summary = foreach ($Sku in '7216454957-202LS', '2874528761-235', '2874528761-320Y', '7216454957-320') {
  $PlanFile = Join-Path $Review "$Sku-$PreviewId.registration.json"
  $Raw = node.exe $Cli production-mockupify-registration-preview $Sku @Evidence --output $PlanFile 2>&1
  if ($LASTEXITCODE -ne 0) {
    [pscustomobject]@{ SKU = $Sku; Template = $null; Variants = $null; Retail = $null; Status = ($Raw -join ' ') }
    continue
  }
  $Result = ($Raw -join "`n") | ConvertFrom-Json
  $Previews[$Sku] = $Result
  [pscustomobject]@{ SKU = $Sku; Template = $Result.templateId; Variants = $Result.variantCount; Retail = $Result.retail; Status = 'PREVIEW' }
}
$Summary | Format-Table -Wrap
if ($Previews.Count -ne 4 -or ($Summary | Measure-Object -Property Variants -Sum).Sum -ne 72) {
  throw 'Review the per-SKU blockers. The complete pilot must total 72 variants.'
}
```

Each preview reuses the isolated discovery run and revalidates the current
row, original revision, mockup bytes, approved retail, template and duplicate
evidence through Phase C. The preview does not refresh or write the discovery
database. If the snapshot has expired, run one fresh read-only Shopify
`production-discover --summary` against the same **isolated** discovery SQLite
file and rerun the preview loop. Omit `--output` to inspect a single plan on
stdout without saving it. Saved plans use create-only paths.

### Register one reviewed plan after separate owner approval

Review the full plan and preview image for the exact SKU. The owner must
provide an approval JSON file for that reviewed `planDigest`. Its exact keys
are `scope` (value `local_registration_only`), `planDigest` (the digest in
the preview report), `approvedBy` (the actual owner approver), and
`evidence` (the actual approval reference). The Phase C review, a retailer
price approval, and an artwork approval do not substitute for this receipt.

```powershell
$Sku = '7216454957-320'
$Plan = $Previews[$Sku]
$Plan | Select-Object productSku, planDigest, pngPath, pngSha256, output, unresolvedReview
node.exe $Cli production-mockupify-batch-register --plan $Plan.output --png $Plan.pngPath
if ($LASTEXITCODE -ne 0) { throw 'Local registration preview failed.' }

$ApprovalFile = Read-Host 'Full path to the separate owner registration approval JSON'
$Backup = Join-Path $Review 'registration-backups'
New-Item -ItemType Directory -Force -Path $Backup | Out-Null
node.exe $Cli mockupify-durability-verify $Backup
if ($LASTEXITCODE -ne 0) { throw 'Isolated SQLite durability verification failed.' }
node.exe $Cli production-mockupify-batch-register --plan $Plan.output --png $Plan.pngPath @Evidence --register --approval $ApprovalFile
if ($LASTEXITCODE -ne 0) { throw 'Local registration held. Review the reported blocker.' }
node.exe $Cli production-mockupify-workflow-status --product-sku $Sku
```

Registration revalidates Phase C against the same evidence and checks the
current row, catalog, duplicate status and latest available handoff before
recording one local unclaimed journal and the owner receipt. Registration can
perform two full Shopify scans. Watch the `production_registration_stage`
records on stderr for catalog progress and the local journal commit. If the
console stops updating or the final response is lost, check the original
process and run the read-only workflow status command above before retrying. An exact retry
reuses the pending journal. A conflicting plan or an existing claim requires
review. Expect `pending_review`, a null batch ID, and
`PHASE_C_REGISTERED_PENDING_OPERATION_REVIEW` in workflow status. Title,
description, publication policy, account connection and exclusive batch
control remain open. These commands send zero provider writes. Future
provider operations still require separate approval, fresh duplicate and
provider readback, and the 4:20–9:10 PM America/Chicago protected window.

### Supervise the first Shopify product

See the [Adult Hoodie execution packet](christmas-kittens-pilot-execution.md) for the single-SKU preflight, observed provider evidence, and remaining gates.

Use the same isolated checkout, database paths, and `$Evidence` arguments
as above. Start with one exact SKU. The examples use Adult Hoodie
`7216454957-320`, template 10681, 18 variants at $33.99. Keep the other
products on hold while verifying the first. Use the existing artwork and
mockup approval. The worker rechecks the original revision, finished-artwork
receipt, and PNG before each operation.

1. Register the reviewed plan using the separate local owner approval above.
   Verify SQLite durability and make sure this is the only dispatcher using
   the isolated worker journal. Preserve that journal through reconciliation
   and SKU handoff.
2. Independently verify the linked Mockupify account, isolated batch control,
   exact installed template and color IDs, title, description, vendor, tags,
   options, and retailer-approved prices. Verify the provider will keep the
   product unpublished with zero live and staged channel publications.
   An `ACTIVE` Shopify product can still be unpublished. Hold if any of
   these facts cannot be verified.
3. Save the provider review as `provider-review.json` and record it locally.
   It has the following fields. All times are Unix milliseconds.

   | Field | Required value |
   |---|---|
   | `registeredPlanDigest` | The digest in the registered preview |
   | `by`, `evidence`, `observedAt` | Operator, independent evidence reference, and observation time |
   | `templateId`, `colorIds` | Verified template ID and ordered color IDs |
   | `livePublications`, `stagedPublications`, `remainsUnpublishedUntilReview` | Provider observations of `0`, `0`, and `true` |
   | `review` | The registered plan's `review` object, filled with independently verified `shop.connectionEvidence`, `product.title`, `product.descriptionHtml`, `initialDescriptionEvidence`, `exclusiveBatchControlEvidence`, and `publicationSafety` |
   | `review.publicationSafety` | `evidence`, `startsAt`, `endsAt`, `minimumMinutes`, and, if observed, `hextomHold` with `source`, `verifiedAt`, `noPendingWork:true`, `noInFlightWork:true` |

   Preserve all registered design fields and the exact existing price and
   variant matrix. Include any independently verified template tags alongside
   the registered tags. Supply only the expected description markup for the
   same uploaded text and designer credit.

```powershell
$Sku = '7216454957-320'
$ProviderReview = Join-Path $Review 'provider-review.json'
node.exe $Cli production-mockupify-supervised-review $Sku @Evidence --review $ProviderReview --preview
if ($LASTEXITCODE -ne 0) { throw 'Read-only provider review was held.' }
# Record the previewed review locally after confirming the current evidence.
node.exe $Cli production-mockupify-supervised-review $Sku @Evidence --review $ProviderReview
if ($LASTEXITCODE -ne 0) { throw 'Provider review was held.' }
node.exe $Cli production-mockupify-workflow-status --product-sku $Sku
```

4. Set `TEES4_MOCKUPIFY_EXPORT_MARGIN_MINUTES` to at least 60 minutes.
   Reserve enough time for export, Shopify readback, and supervised SKU
   handoff before the Hextom hold ends. New exports are blocked daily from
   4:20 PM through 9:09 PM America/Chicago and must clear the configured
   margin before cutoff. For each operation, independently record a fresh
   `observation.json` with the current journal's `correlationId`, `shopId`,
   `shopDomain`, `batchId` and `designId` (use JSON null for absent IDs).
   Include `observedAt`, `connectionEvidence`, and
   `exclusiveBatchControlEvidence`. Before export include `publication`
   with `verifiedAt`, `evidence`, `livePublications:0`, and
   `stagedPublications:0`, and `hextom` with `verifiedAt`, `holdUntil`,
   `evidence`, `verifiedBy`, `paused:true`, `noPendingWork:true`, and
   `noInFlightWork:true`. Verify these with the provider before recording
   them. The live observations must be refreshed for each operation.

5. Run the following twice per operation, beginning with `create_batch`,
   then `upload_design`, then `start_export`. First run only the preview
   and review its request. After the owner approves that exact operation,
   use its approval JSON with `operation`, `digest` (the preview's
   `approvalDigest`), `by`, `evidence`, and `expiresAt`. Use the same
   observation file for preview and execute. Refresh preview and approval
   if the observation, journal revision, or approval has expired or changed.

```powershell
$env:TEES4_MOCKUPIFY_EXPORT_MARGIN_MINUTES = '60'
$Operation = 'create_batch'
$Observation = Join-Path $Review 'observation.json'
$OwnerApproval = Join-Path $Review "$Operation-owner-approval.json"
node.exe $Cli production-mockupify-supervised-step $Sku @Evidence --operation $Operation --observation $Observation
if ($LASTEXITCODE -ne 0) { throw 'Operation preview was held.' }

# Run after the owner supplies the approval for this operation.
node.exe $Cli production-mockupify-supervised-step $Sku @Evidence --operation $Operation --observation $Observation --execute --approval $OwnerApproval
if ($LASTEXITCODE -ne 0) { throw 'Inspect the journal and reconcile the operation before proceeding.' }
node.exe $Cli production-mockupify-workflow-status --product-sku $Sku
```

6. After export, reconcile using provider reads. Wait for the trusted export
   to finish, then repeat the reconciliation command as needed within the
   reviewed hold. Require `validated_for_binding_review`, the exact export
   and Shopify Product GID, a matching unpublished snapshot, and a
   `skuHandoff` with 18 variants for this example. If the product appeared
   published, linkage is missing, or metadata or prices differ, stop and
   review the journal. Preserve the product and journal.

```powershell
node.exe $Cli production-mockupify-supervised-reconcile $Sku
node.exe $Cli mockupify-writer-inspect $Plan.plan.correlation.correlationId
node.exe .\dist\src\observed-worker.js mockupify-sku-replacement-handoff $Plan.plan.correlation.correlationId
```

   The handoff command above is the read-only preflight. Any subsequent
   SKU change requires independent binding and SKU authorization. Follow
   [the existing SKU processing runbook](sku-processing.md) before releasing
   the Hextom hold or setting Master Input completion. Publication remains
   a separate owner decision.

If a POST times out or the process stops, use the same journal and the
reconcile command before any further dispatch. For an uncertain batch or
design, first inspect the read-only evidence and then supply `--proof`
through the reconcile command with the exact `operation`, `remoteId`,
`requestDigest`, `by`, `evidence`, and `dispatcherStoppedEvidence`.
Include `artworkSha256` for the upload. An uncertain export is recovered
from the provider's matching isolated batch, design, and export linkage.
If no authoritative result exists, leave the claim held. If an abandoned
process still owns the isolated runner lock, verify it has exited before
using `node.exe .\scripts\production-pipeline.mjs resume --stopped-evidence <reference>`
against the same isolated registry. Clearing the lock preserves the existing
operation claim. Keep the artwork scheduler configuration and unattended
product creation settings as they are.

Both local registration and the eventual design upload must re-read the latest
successful receipt from the protected `TEES4_ARTWORK_UPLOAD_JOURNAL` to
verify the exact finished Drive file ID and production SHA-256. A superseded,
failed or altered handoff is held instead of uploading an old mockup.
The design upload operation also revalidates the exact standing-approved
palette source proof at the moment of upload (not only at registration).
The export stage remains disabled for unattended use until its supervised
readback and Hextom constraints have been connected and tested.

## Step 4–5 state sequencing and recovery

Once a product has its local durable journal, this read-only command reports
the next intended stage without sending a provider request:

```powershell
node dist/src/cli.js production-mockupify-workflow-status --product-sku 7216454957-202
```

Possible stages:
- `REGISTER_BATCH_PLAN`: complete the source-pinned Phase C plan and register it
- `CREATE_ISOLATED_BATCH`: ready for separately approved Mockupify batch dispatch
- `UPLOAD_APPROVED_MOCKUP`: verified batch is present and no design claim exists
- `EXPORT_WINDOW_PREFLIGHT`: check Shopify duplicates, variants/prices, Hextom window and publication before any export
- `VERIFY_SHOPIFY_EXPORT`: observe the export and independently read back the product
- `RECONCILE_REMOTE_OPERATION`: uncertain or running durable claim; never resend
- `HOLD`: incomplete or inconsistent recorded operation evidence

The sequencer is **read-only** and never treats a standing image approval as
permission to export. A first controlled live product still requires separate
approval and the remaining general-production write preflight.

## Fast path: reuse Mockupify catalog instead of manually entering product options

`production-mockupify-catalog-plan` accepts the same local `--manifest`
arguments as the dispatch planner. It reads the current Master Input assignments
once and the authenticated Mockupify `/api/products/` catalog once. For each
otherwise eligible Product SKU it resolves the approved garment template,
exactly matching named colors, Mockupify color IDs, available sizes and catalog
prices. It reports the variant count and source-pinned approved mockup.

```powershell
node dist/src/cli.js production-mockupify-catalog-plan `
  --manifest "C:\path\adult\mockupify-artwork-staging.json" `
  --manifest "C:\path\youth\mockupify-artwork-staging.json"
```

This is strictly **read-only**. It does not create a product or silently
treat Mockupify catalog prices as Tees-4 retail prices.
If Master Input uses supplier two-digit numeric color codes rather than the
exact Mockupify color names, the planner holds
`SUPPLIER_COLOR_CODE_MAPPING_REQUIRED` rather than guessing a color ID.
The current retail-pricing policy and fresh Phase C verification remain the
next prerequisites before production export.

## Reusable supplier-code mapping (read-only catalog prerequisite)

Numeric codes such as `01` and `50` in Master Input are supplier
codes, **not** Mockupify color IDs. The source must be independently
verified by exact Tultex style/template. Do not auto-convert codes using
list order, guessed color names, or codes from another garment.

After verifying the supplier's authoritative style-to-color crosswalk,
create a local `verified-supplier-colors.json`:

```json
{
  "schemaVersion": 1,
  "entries": [
    {
      "templateId": 10679,
      "code": "00",
      "mockupifyColorName": "EXAMPLE - REPLACE WITH VERIFIED NAME",
      "approvedBy": "EXAMPLE - REPLACE",
      "evidence": "EXAMPLE - independently reviewed supplier crosswalk"
    }
  ]
}
```

The sample above is **not** an approved mapping and must not be used
as-is. Each entry must name the actual two-digit supplier code,
a unique exact live color name in its approved Mockupify template,
and its reviewer and independent source evidence. The planner requires
unique `templateId:code` pairs and preserves leading zeroes.

Run `production-mockupify-catalog-plan` with the same `--manifest` paths
and add `--color-mappings "C:\path\verified-supplier-colors.json"`.
Successfully verified pairs resolve the actual live color ID, sizes
and catalog price, while unresolved pairs appear in a consolidated
`supplierColorMappingRequired` array. The resulting plan is still
read-only and does not authorize retail pricing, batch creation or export.

## December 8 owner-approved retail prices — Phase C prerequisite

The following exact SKUs and prices were explicitly approved by the owner
on December 8, 2026: `7216454957-202LS` $21.99, `2874528761-235`
$17.99, `2874528761-320Y` $29.99, and `7216454957-320` $33.99.
The scope is **price approval only**, not approval to create batches or
publish/export Shopify products. The canonical approval record is
`config/production-retail-approved-2026-12-08.json`.

Add `--retail-approvals config/production-retail-approved-2026-12-08.json`
to `production-mockupify-catalog-plan` together with the existing
`--color-mappings` and `--manifest` options. The planner compares every
selected live Mockupify catalog color price against the exact SKU price
and marks fully reconciled products `RETAIL_APPROVED_AWAITING_PHASE_C`.
Unapproved SKUs or changed prices remain blocked from Phase C advancement.

The next step is **not** to export. Phase C still requires the complete
current source and designer-attribution evidence, original artwork identity
and approved compact PNG evidence, independently verified Shopify duplicate
scan, unique Mockupify batch/design/export observations, and its preparation
record. Existing `production-prepare` cannot be substituted by the
catalog plan. The two unresolved colors remain held for their complete
product assignments.

## Policy-gated follow-up cycles

The first Adult Hoodie remains a supervised product. Use the
[first-product procedure](#supervise-the-first-shopify-product) and the
existing [SKU procedure](sku-processing.md#supervised-handoff-from-a-verified-mockupify-export).
Before updating the isolated review checkout, inspect the tasks and Node
processes on PRINTHOST. Leave task registrations and the staging checkout
alone. Wait for any process using the isolated directory to finish before
building there.

```powershell
Get-ScheduledTask -TaskName 'Tees4 Production Artwork','Tees4 Production Artwork - Dry Run' |
    Select-Object TaskName, State, @{Name='Enabled';Expression={$_.Settings.Enabled}}
Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Select-Object ProcessId, CreationDate
git -C 'C:\Users\austi\tees4-phase-c-review' status --short
```

Use the earlier isolated checkout and SQLite durability commands. Keep
untracked config and journal files in place. Retain the existing handoff
and drive evidence. The preview must show SKU `7216454957-320`, template
`10681`, 18 variants, and `33.99` retail. Reconcile it to one unpublished
Shopify Product GID, confirm the initial SKUs, then complete the separately
authorized SKU path and verify Hextom. The limited follow-up policy requires
the same pilot to remain unpublished during that rollout.

The new cycle accepts an owner-authored JSON policy version 1, stored
outside Git in a file writable only by authorized operators. The policy
expires within seven days. Use actual recorded evidence and identifiers.

| Field | Value |
|---|---|
| `schemaVersion`, `enabled` | `1` and `true` for an approved policy |
| `owner`, `evidence` | Approver and explicit limited-automation approval reference |
| `shopId` | Exact Shopify shop GID |
| `approvedAt`, `expiresAt` | Unix milliseconds, with the expiry at most seven days after approval |
| `pilot` | Object with `productSku: "7216454957-320"`, verified numeric `exportId`, and exact Shopify `productGid` |
| `targets` | Up to three distinct follow-up SKUs from the existing Christmas Kittens pilot. Each entry has `productSku`, `planDigest` of the **finalized** journal plan, and the absolute `observation` path |

Obtain each finalized plan digest from
`production-mockupify-workflow-status --product-sku <sku>`. For dispatch, the
observation file has the same independent provider observations as the
supervised operation. Refresh it when batch or design IDs change. Supply
fresh zero-publication and Hextom evidence for export. The provider adapters
have no verified interface for observing all of those facts automatically.
Missing, stale, or contradictory observations hold the row. Existing
artwork and mockup approvals carry forward through the normal byte and
source checks.

Run the policy cycle without writes after review and before any scheduling.
Use the same `$Cli` and isolated database environment from the earlier
procedure.

```powershell
$Policy = Read-Host 'Full path to the owner Phase C policy JSON'
node.exe $Cli production-mockupify-authorized-cycle --policy $Policy
if ($LASTEXITCODE -ne 0) { throw 'Policy or isolated connection preflight failed.' }
```

For a future approved 15-minute task, use the existing worker cycle script
with explicit `--phase-c --execute` in the isolated product runner
environment. Before any approval, use `--phase-c --dry-run` to inspect the
arguments. Required environment entries for an approved invocation are
`TEES4_PHASE_C_POLICY_FILE`, `TEES4_PHASE_C_COLOR_MAPPINGS`,
`TEES4_PRODUCTION_ARTWORK_CONFIG`, `TEES4_PHASE_C_MANIFESTS` (a JSON array
of absolute staging-manifest paths), and
`TEES4_MOCKUPIFY_EXPORT_MARGIN_MINUTES` (at least 60). Remote dispatch
also requires `TEES4_PIPELINE_UNATTENDED_ENABLED=true` after separate
owner approval. Configure the product task to ignore overlapping runs and
preserve the shared SQLite dispatcher lock. Leave the artwork task alone.

Each run advances at most one operation per authorized SKU under the
existing lock. An ambiguous batch or design follows the existing operator
recovery path. Once export readback has produced a verified Shopify handoff,
configure the existing automatic SKU policy and independent Hextom hold to
let the cycle continue to the SKU-only update. A durable SKU claim is
reconciled by readback. After final Hextom readback, the separately authorized completion writer
verifies a Pending Integrations record and then marks the source completion
fields. TeeInBlue and Flash Transfers remain independently pending. See the [rollout runbook](unattended-production-rollout.md)
for configuration, monitoring, and recovery.

### Implementation audit

| Stage | Connection | Gate retained |
|---|---|---|
| Sheet eligibility and duplicate discovery | Existing queue and fresh source/catalog checks | Exact physical row and complete Shopify coverage |
| Original, production PNG, and staged mockup | Existing approved Drive identity and receipt readers | Exact revision, digest, dimensions, attribution, and current handoff |
| Phase C and provider review | Existing isolated registration and supervised review | Exact plan, template, variants, retail, and independent output evidence |
| Batch, upload, and export | Policy cycle uses the supervised writer and durable claims | Prior verified pilot, current observations, duplicate checks, export window, and revocable scope |
| Shopify verification | Existing Mockupify linkage and stable Shopify readback | Exact Product and Variant GIDs, unpublished status, metadata, prices, and initial SKUs |
| SKU handoff, Hextom, and completion | Existing journals and completion verifier | Separate SKU/completion authorization and final exact SKU readback |

The limited policy handles the already-reviewed Christmas Kittens follow-up
rows. Automatic admission of arbitrary new Master Input designs still
requires a validated provider-evidence source and an approved general
rollout. Keep unattended execution disabled until the supervised product,
SKU handoff, policy, and final scheduler configuration are approved.
