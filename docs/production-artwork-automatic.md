# Phase E automatic artwork production

For the separate scheduled artwork-only command and Drive activation, see [Run production artwork automatically](production-artwork-worker.md).

Phase E extends `production-artwork-discover` with local PNG sizing and a create-only Drive upload plan. The command still uses the Phase D read-only Drive client and can still prepare independently reviewed existing production artwork. No new credential, service, write command, or database migration is needed.

## Configuration

Add the following optional block to the [version 1 artwork configuration](production-artwork.md). Use the verified Source Artwork folder ID, Finished Production Artwork folder ID, and shared-drive ID supplied for this workflow. The IDs below are synthetic. Keep the operational config and its approval references in protected, ignored storage.

```json
{
  "automaticProduction": {
    "sourceFolderId": "fixture-source-folder",
    "destinationFolderId": "fixture-finished-folder",
    "sharedDriveId": "fixture-shared-drive",
    "filenameTemplate": "{ArtworkSKU}-{Variation}.png"
  }
}
```

The shared-drive ID applies to both folder IDs. The worker verifies both folders and inventories direct children with `supportsAllDrives`, `includeItemsFromAllDrives`, and `corpora=drive`. The two IDs must differ. The block adds these folders to the allowlist. The source may also appear in `folders` if its role is `original` and its Drive ID agrees. The destination comes from this block. Keep `folders` for any legacy artwork locations. Use an explicit `slot` on a reviewed finished-folder link.

### Owner-approved filenames

The Tees-4 business owner approved `{ArtworkSKU}-{Variation}.png` for `Adult`, `Youth`, `Toddler`, and `Infant`. The worker uses the exact Artwork SKU from column K of Design Input Master's Master Input tab, preserving leading zeroes and case. For the synthetic SKU `000123`, the Adult filename is `000123-Adult.png`. SKUs outside the supported filename character set require a naming decision.

Record the approval under `automaticProduction.namingApproval` in the protected local configuration.

| Field | Value to record |
| --- | --- |
| `filenameTemplate` | `{ArtworkSKU}-{Variation}.png`, exactly matching `automaticProduction.filenameTemplate` |
| `approvedBy` | The approving business owner's identity as documented in the actual approval record |
| `evidence` | A reference to the actual owner approval that the operator can retrieve for review |

Capture the owner identity and approval reference from the actual record before completing the local entry. Leave `namingApproval` absent if either is unavailable. In that case local previews remain available, while upload planning and Phase C handoff for generated files stay on hold. Naming approval covers filenames only. Independent source approval, version or revision pinning, SHA-256 verification, and attribution are still required. Phase E keeps Google Drive uploads, Mockupify dispatch, and Shopify writes disabled.

## Source and output checks

Column K of Design Input Master's Master Input tab supplies Artwork SKU. Column H identifies the Product SKU. The exact displayed garment from the verified row maps through `garmentVariations`. Keep independent source approval in `approvedLinks` with the exact SKU, source folder and file IDs, current version or head revision, SHA-256, approver and evidence. Provide a separate `attributions` record that agrees with the Master Input description for affiliate artwork or with the exact reviewed Vendor on every current sibling row for an explicitly opted-in company-owned SKU. Filename and Drive metadata matches help locate candidates. Only a verified, unambiguous link establishes source provenance. The worker compares Drive metadata across download and rechecks the staged source hash before resizing. Completed assignments, existing verified Shopify products and known dispatch claims remain fenced.

One original can support multiple Artwork SKUs. Record a separate `original` link for each reviewed SKU and let its evidence identify the approved Master Input assignment. Links to the same file must agree on SHA-256 and on any overlapping version, revision, and owner claims. Each SKU needs its own matching source link and attribution record. Conflicting attribution or Drive SKU metadata holds the affected artwork for review. The worker downloads the original once per scan, verifies each link, and names generated files using the corresponding SKU. The audit record retains each SKU's approval evidence and distinct upload plan. Phase C uses each assignment's own garment and supplier color evidence.

The worker generates only missing variations required by eligible assignments. Product SKUs that share an Artwork SKU and variation share a single staged result within the scan. The staged static PNGs preserve transparency and aspect ratio to the nearest whole pixel. They carry 300 DPI metadata in both axes. The Adult, Youth, Toddler, and Infant widths are 3300, 2700, 1800, and 1200 px respectively. A variation requiring enlargement is held unless the pin for that exact source revision has an `upscaleApproval` object containing `approvedBy`, `evidence` and a `variations` array with the expressly approved sizes. This records the owner’s decision to accept lower native resolution. Other variations continue independently. Malformed and animated PNGs and files above the bounded processing limits are held for review. The original is retained byte-for-byte.

Each completed `report.json` lists Phase E results under `automaticProduction.results`. Review the source pin, attribution, proposed name, dimensions, DPI, byte count, SHA-256, and any blocking issue. Open the PNG named in `generated.stagedPath` relative to the report directory. The local filename is the verified SHA-256, and `name` is the intended destination filename. Repeating a scan against the same inputs produces the same PNG hashes and operation IDs for the same worker build. Each attempt records separate local evidence and only the latest completed scan can supply Phase C evidence. A partially written or superseded scan cannot authorize a handoff.

The worker holds case-folded and normalized name collisions across queued output names and destination entries, including shortcuts and folders. Existing candidates or pinned production evidence prevent an automatic replacement. A single independently approved existing file can still follow the Phase D route if its evidence verifies. A generated PNG above the worker’s 1,500,000-byte ceiling for Mockupify design files stays available for local inspection and is held from the assignment draft. Unsupported garment templates and supplier colors remain subject to Phase C review.

## Review one PNG locally

Use `production-artwork-review` with the exact physical row, Product SKU, Artwork SKU, Drive file ID and filename, attribution and variation. Use the read-only Sheets and Drive credentials and the reviewed Phase E configuration. The original link must include the independently recorded Drive head revision ID and SHA-256. The exact displayed garment must map to the requested variation. The worker checks live Master Input before processing and again before writing the review.

Master Input column A can contain a descriptive artwork name. Keep it populated and consistent across rows that share the Artwork SKU. Pass the exact Drive filename to `--source-name`. Both names help detect competing files. The original's identity comes from the independently approved link and verified Drive metadata and bytes.

For an original in a mixed folder, add the actual folder and shared-drive IDs to `folders` with `role: "mixed"` and the folder's permitted production `variations`. Use `slot: "original"` on the approved link for the exact Artwork SKU and file ID. Keep the real approver and review reference, the pinned revision and SHA-256, and the version if it was recorded. Use the existing independently reviewed attribution entry. The local command can use a config with just that mixed folder and no `automaticProduction` block. Keep the original-only automatic configuration for Phase E discovery and upload planning.

Reviewed filename rules and Drive metadata can distinguish related production files in the folder. A competing or unresolved original, a conflicting approval, or a classification rule contradicting the original slot holds the review. The command checks the pinned file's verified PNG dimensions against applicable rules and downloads only the pinned original.

Pass an unused local directory as `--output`. It will contain one PNG named `{ArtworkSKU}-{Variation}.png` and `local-artwork-review.json` with the source digest, reviewed Drive identity and output verification details. Use the report and open the PNG to review the design bounds and transparency. Enlargement still requires approval for that variation on the pinned original.

This command works while Phase B is incomplete and uses only live Sheets and read-only Drive source access. Its report is for local review. Phase C preparation and other duplicate-sensitive operations still require their existing catalog and journal checks.

## Record the owner's visual approval

After the business owner reviews the exact PNG, run `production-artwork-approve` with the path to `local-artwork-review.json`, the owner's actual name and approval date, the SHA-256 of the PNG the owner reviewed, and the full Git commit used to generate it. The original review report does not attest to the Git checkout. Establish the generating commit from the operator's run record before passing it as `--worker-commit`. Keep the directory under local access controls, together with the approval record.

```powershell
npm.cmd run worker -- production-artwork-approve --report "$report" --approved-by "$owner" --approved-on 2026-11-30 --worker-commit "$generatingCommit" --sha256 "$reviewedHash"
npm.cmd run worker -- production-artwork-approval-status --report "$report"
```

Use the reviewed artwork config for both commands via `--config` or `TEES4_PRODUCTION_ARTWORK_CONFIG`. The first command creates `local-artwork-approval.json` alongside the reviewed report and PNG. It refuses to replace an existing receipt. Both commands verify the current live Master Input row and approved Drive original, hash the reviewed report and PNG, and check output dimensions and DPI. A changed report, PNG, source identity, or assignment fails verification and requires a new review. A valid receipt records visual review only. It supplies no Phase C manifest, destination authorization, upload permission, or dispatch approval.

### Verify a metadata-only Drive version change

Keep the original source configuration, review and receipts intact. Compare the proposed current configuration with the preserved one and pin the exact current Drive version. For an existing approval, the worker independently reads Drive metadata before and after downloading the full source, recalculates SHA-256, and requires the same file, folder, ownership, head revision, approved source evidence and attribution. The Master Input checks and production PNG hash still apply. A newer version can carry forward the existing approval when the version alone changed. A stale pin, missing revision, or changed bytes or provenance blocks verification.

To create a separate proposal without editing the preserved configuration, use the existing parent `local-artwork-review.json` and its recorded visual approval. This command changes only the version field of the matching original pin in memory, runs the existing approval-status verification against that proposal, and creates the requested JSON file only after verification succeeds. It neither generates artwork nor activates the proposed pin. A shared source with conflicting pins blocks the proposal.

```powershell
# Use the preserved Row 2 version-4 configuration and the existing parent review.
node.exe .\dist\src\cli.js production-artwork-version-propose --report "$originalReport" --config "$approvedV4Config" --observed-version 5 --output "$proposedV5Config"
```

A successful proposal reports `awaiting_owner_review` and `executionAuthorized: false`. Compare the two files and obtain separate owner authorization before adopting the new pin. For a mixed folder, an overall Drive evidence error can leave the original slot unresolved even when a reviewed original link exists. The command rechecks the pin, source role, attribution, competing originals, and classification rules after verifying the current bytes. If you inspect the proposed configuration in inventory, use a fresh isolated inventory root so cached observations from the older version do not raise a separate version-change flag.

Newer review reports contain the original pin digest. The worker checks that replacing only the new version with the reviewed version reconstructs that digest. For legacy reports without a pin digest, point `TEES4_PRODUCTION_ARTWORK_PREVIOUS_CONFIG` to the preserved historical configuration so the worker can compare both pins directly. Keep the existing scratch queue selected if the sheet’s title or description changed after approval.

```powershell
# $previousConfig is the preserved version-3 configuration.
# $currentConfig is the separate proposed version-4 configuration.
$env:TEES4_PRODUCTION_ARTWORK_PREVIOUS_CONFIG = $previousConfig
npm.cmd run --silent worker -- production-artwork-lossy-status --report "$lossyReport" --config "$currentConfig"
if ($LASTEXITCODE -ne 0) { throw 'Drive version revalidation failed.' }
```

The result shows `driveVersionVerification` with both versions, the revision ID, verified content SHA-256 and the audit digests. The original review, PNGs, approvals, and existing receipt digests are preserved. Phase C returns the verification alongside its existing plan, so a metadata-only update leaves the reviewed plan digest intact. Save the read-only JSON to a separate local audit file if desired.

### Revalidate artwork after a product copy edit

The full source digest covers the spreadsheet identity and physical row, A (artwork name), B (title), C (description), D (Vendor), E (garment), F (colors), G (tags), H (Product SKU), I (completion), and K (Artwork SKU). New visual review reports also bind an artwork digest that omits only B and C and bind the exact reviewed Drive source pin. Description-based affiliate credit still has to pass against the current description. The worker also rechecks the approved attribution, Drive ownership, revision and checksum, garment variation, and exact parent and derivative bytes. Phase C and dispatch continue to require the current full row.

For an older receipt whose full digest differs, the status command uses the isolated queue’s archived source observation. It recomputes the old full digest and compares every retained field with the current live row. The old parent and derivative reports and receipts stay byte-for-byte intact. A successful result reports `sourceVerification: verified_historical_source` for a legacy receipt and `artwork_identity` for a newer report when only copy changed. An unchanged full row reports `exact_source`. If the queue lacks the exact pre-edit observation, use a trusted isolated queue copy containing it or obtain a new visual review in a separate directory. A new scan supplies current evidence and cannot reconstruct a missing old observation.

#### Windows electrician revalidation

Use the built checkout and the existing Windows scratch session. Keep `TEES4_PRODUCTION_QUEUE_DATABASE` pointed to the same isolated queue that contains the pre-edit observation and the current complete scan, and keep `TEES4_DATABASE` pointed at the existing isolated worker database. Set `$dir` to the actual Step 127 directory if it is outside the checkout. The commands resolve the existing lossy review from the named-color manifest and print the read-only Phase C packet after visual approval verifies.

```powershell
npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw 'Build failed.' }
$sku = '7392638536-202'
$cfg = $env:TEES4_PRODUCTION_ARTWORK_CONFIG
$dir = (Resolve-Path -LiteralPath 'step-127-electrician-preparation').Path
$manifest = Join-Path $dir 'electrician-preparation-named-colors.json'
$entry = @((Get-Content -Raw -LiteralPath $manifest | ConvertFrom-Json).assignments |
    Where-Object { $_.productSku -ceq $sku })
if ($entry.Count -ne 1 -or -not $entry[0].artwork.lossyReview) { throw 'Expected one exact assignment with its lossy review.' }
$lossyReport = $entry[0].artwork.lossyReview
if (-not [IO.Path]::IsPathRooted($lossyReport)) { $lossyReport = Join-Path $dir $lossyReport }
$status = npm.cmd run --silent worker -- production-artwork-lossy-status --report "$lossyReport" --config "$cfg"
if ($LASTEXITCODE -ne 0) { throw 'Lossy artwork revalidation failed.' }
$approval = ($status -join "`n") | ConvertFrom-Json
if ($approval.status -cne 'lossy_visual_approval_current') { throw 'Lossy visual approval is not current.' }
$approval | Select-Object status, sourceVerification, sourceDigest, currentSourceDigest

$json = npm.cmd run --silent worker -- production-prepare $sku --evidence "$manifest" --config "$cfg"
if ($LASTEXITCODE -ne 0) { throw 'Read-only Phase C preparation failed.' }
$packet = ($json -join "`n") | ConvertFrom-Json
if ($packet.state -cne 'AWAITING_OWNER_REVIEW' -or $packet.executionAuthorized -ne $false) { throw 'Unexpected preparation result.' }
$packet | ConvertTo-Json -Depth 40
```

Review the current title and description, the independently proposed Shopify title if supplied, and the new `planDigest`. Stop at owner review. If the current complete scan is stale, Phase C requires fresh authorized read-only discovery.

For read-only readiness on the Windows queue, run `production-coverage`, `production-candidates --sku <product-sku>`, and `production-preparation-status --sku <product-sku>`. Use the existing Phase C evidence and mapping configuration for preparation status. A failed or stale scan continues to block preparation. Resolve product candidates and existing journal claims, verify the exact supplier template and color mappings, and review the independently approved artwork destination and evidence before any further handoff.

## Prepare a lossless Mockupify copy for visual review

Use the existing `local-artwork-review.json` for an approved **production PNG**. The optimizer first rechecks `visual_approval_current` against the recorded PNG, current Master Input row, and pinned Drive source. Its input is the already approved production PNG. From PowerShell on the reviewed Windows checkout, use a new sibling directory under protected local storage. The commands use read-only Sheets and Drive access.

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath $approvedPng
(Get-Item -LiteralPath $approvedPng).Length
npm.cmd run worker -- production-artwork-approval-status --report "$originalReport" --config "$artworkConfig"
npm.cmd run worker -- production-artwork-optimize --report "$originalReport" --config "$artworkConfig" --output "$newDirectory"
Get-FileHash -Algorithm SHA256 -LiteralPath $approvedPng
```

For Product SKU `5232723433-202`, verify Artwork SKU `5232723433`, filename `5232723433-Adult.png`, size 18,620,600 bytes, 3300 × 3300 px at 300 DPI, and the supplied SHA-256 `d45e2e29f01b010a2be79c4ce2a0219d723f901e9f5016404935ca888e732561`. Confirm the original digest after the run. Reaching 1,500,000 bytes would require a reduction of about 91.9%. Measure the actual file before deciding whether a lossless copy is viable.

The optimizer tries maximum-level DEFLATE on the existing scanlines and on adaptively filtered scanlines. It selects a strictly smaller PNG and verifies equality of the decoded samples and every non-IDAT byte, which includes dimensions, `pHYs` (300 DPI), transparency information and color metadata. It preserves the original file, review report and approval receipt. The operation reports `no_smaller_lossless_png` when neither method produces a smaller file. A candidate gets a distinct `.mockupify-lossless.png` name, SHA-256 and `local-artwork-optimization.json` report. The report records both hashes, byte counts and exact assignment SKUs. `exceeds_worker_ceiling` holds an oversized candidate even after visual approval.

Review the derived image itself, including the transparent background, edge detail, dimensions and DPI. After the owner's actual visual review, record the derivative’s exact SHA-256 and the generating worker commit. This creates a separate, create-only visual receipt. Status rechecks the original approval, both files and their lossless equivalence.

```powershell
$optimizedReport = Join-Path $newDirectory 'local-artwork-optimization.json'
npm.cmd run worker -- production-artwork-optimization-approve --report "$optimizedReport" --config "$artworkConfig" --approved-by "$owner" --approved-on "$approvalDate" --worker-commit "$generatingCommit" --sha256 "$derivedSha256"
npm.cmd run worker -- production-artwork-optimization-status --report "$optimizedReport" --config "$artworkConfig"
```

The local review package supplies no Phase C manifest or upload approval. Any future integration requires an explicit selection of the derived file and its own current approval and digest. The simulated artwork and service fixtures can exercise this workflow before the real Windows comparison.

[OxiPNG](https://github.com/oxipng/oxipng/blob/master/MANUAL.txt) is an optional offline experiment for a fresh output file. Use Windows `oxipng -o 4 --nx --out "$candidate" "$approvedPng"` with an unused output path and preserve the original. Omit `--strip` and `--alpha`. Treat the result as a separate candidate and verify decoded samples, color and DPI metadata and both hashes before visual review. Use the dedicated lossy workflow below for palette quantization.

## Review a lossy palette PNG

Use the approved production PNG and its existing `local-artwork-review.json` as the parent. Supply an externally compressed candidate. The worker copies its exact bytes to a new local directory as `{ArtworkSKU}-{Variation}.mockupify-lossy.png`. Staging requires a current parent visual receipt, the pinned Drive source and current Master Input attribution. It rejects animated PNGs, changed dimensions, missing or changed 300 DPI metadata, images without indexed color and transparent pixels, and files over 1,500,000 bytes. The report records both PNG hashes, the exact assignment, the Drive revision and source checksum, and the reviewed attribution.

From the built Windows checkout, set `$originalReport`, `$candidate`, and `$newDirectory` to the protected local paths. Use the existing artwork config and read-only credentials. Choose an unused sibling directory for the lossy package.

```powershell
$artworkConfig = $env:TEES4_PRODUCTION_ARTWORK_CONFIG
npm.cmd run worker -- production-artwork-lossy-stage --report "$originalReport" --candidate "$candidate" --output "$newDirectory" --config "$artworkConfig"
if ($LASTEXITCODE -ne 0) { throw 'Lossy artwork staging failed.' }
$lossyReport = Join-Path $newDirectory 'local-artwork-lossy-review.json'
```

Review the staged PNG against the approved production PNG, including small text, edges, color and transparency. The separate recording step requires the owner's name, date and evidence reference, plus both SHA-256 values independently confirmed against the reviewed files. Keep the report and receipt under the same local access controls as the parent. Run the following only when explicitly recording the owner's approval for that exact candidate.

```powershell
npm.cmd run worker -- production-artwork-lossy-approve --report "$lossyReport" --approved-by "$owner" --approved-on "$approvalDate" --evidence "$ownerApprovalReference" --original-sha256 "$approvedProductionSha256" --sha256 "$candidateSha256" --config "$artworkConfig"
if ($LASTEXITCODE -ne 0) { throw 'Lossy artwork approval recording failed.' }
npm.cmd run worker -- production-artwork-lossy-status --report "$lossyReport" --config "$artworkConfig"
```

The create-only receipt has a distinct `lossy_palette_visual_review_only` scope. Status revalidates the receipt, parent approval, both files, source pin and attribution. Changes require a fresh package and owner review. For a [read-only Phase C review](production-preparation.md), connect the report and PNG explicitly in the local preparation manifest and pass the report to `production-queue-plan --review`. The existing live Mockupify writer still admits only its previously authorized pilot. The lossy receipt grants no upload, export, or customer-facing credit approval.

## Preparation implementation audit

| Step | Implementation | Outstanding evidence or work |
| --- | --- | --- |
| Master Input assignments | Phase E uses the current completed Phase B snapshot, exact row, Product SKU and Artwork SKU, and the reviewed garment map. Company-owned attribution rechecks live sibling rows. The one-design review rereads the live row before publishing its local report. | A future writer must independently recheck the relevant live rows immediately before a create. |
| Retrieve and verify the original | Read-only Drive discovery requires a unique approved pin and compares metadata before and after download, then checks SHA-256. Folder, file, shared-drive and attribution evidence stay bound to the report. | Resolve missing, conflicting or ambiguous pins individually. |
| Validate image and size | The resize path validates a bounded static PNG, preserves aspect ratio and alpha where present, and verifies output width, height, bit depth where applicable, and 300 DPI. | Source dimensions and alpha checks do not establish print quality. Enlargement requires a revision-specific approval. |
| Generate assigned variants | Adult 3300 px (11 in), Youth 2700 px (9 in), Toddler 1800 px (6 in), Infant 1200 px (4 in). Generates one local result for each eligible Artwork SKU and assigned variation. | Exercise the assigned-variation behavior on a reviewed Windows design. |
| Preserve appearance | The original remains byte-for-byte pinned. The single-design path produces a separately reviewable PNG and an exact-hash visual approval receipt. | Visually inspect resized output and any derivatives. A bulk scan's read-only Phase C draft does not record per-image visual approval. |
| Name outputs | The approved pattern is `{ArtworkSKU}-{Variation}.png`. Content-addressed staging preserves the exact output hash. | A reviewed naming approval is required for the upload plan. |
| Detect duplicates | The gates hold duplicate Shopify candidates, ambiguous Drive sources, normalized name collisions and existing finished files or production pins. | Global visual duplicate matching is unimplemented. Drive names are not unique. A future writer needs exclusive claim and reconciliation logic. |
| Review before upload | Local PNGs, reports and disabled create-only request previews are available. | Fresh exact-operation authorization and an independently verified create flow are outstanding. |
| Recover after interruption | A unique scan directory and atomic report publication isolate each attempt. Repeating verified inputs yields stable output hashes and operation IDs. An incomplete newer scan withholds managed handoff. | Rerun a failed local scan. Dedicated cross-run checkpoint recovery and reconciliation of a possible remote create are still unimplemented. |

## Supervised one-design pilot

1. Confirm a single current, incomplete Master Input design and exact Product SKU, its column K Artwork SKU and garment, and a complete Phase B discovery snapshot less than 24 hours old. Confirm independent attribution, one approved original file ID and revision, and the original SHA-256. Resolve competing source versions and finished artwork names.
2. Use a local pilot config with just that design's approved source link and attribution. Set the verified folder and shared-drive IDs, garment map, owner-approved filename template, and the local naming approval record. Use read-only credentials and supply the existing Phase C supplier color evidence for the selected Product SKU. Keep the linked queue and a dedicated local evidence directory separate from execution journals and backups.
3. Run `npm run worker -- production-artwork-discover --config <pilot-config> --evidence <supplier-evidence> --output <evidence-directory>`. Check `report.json`, open the staged variants, and compare the artwork, full design bounds, transparency, dimensions, printed size and checksum. Confirm no destination conflict and no outstanding approval issue for the selected variation.
4. Run `npm run worker -- production-prepare <product-sku> --evidence <current-phase-c-evidence>`. Review the assigned garment, attribution, selected colors, Drive provenance, generated hash, and plan digest. This produces an `AWAITING_OWNER_REVIEW` packet. The read-only pilot ends there.
5. For a later live pilot, obtain separate owner authorization for the exact upload and any subsequent export. Use a separately authorized, destination-scoped writer identity with only the necessary create access to Finished Production Artwork, and retain the existing read-only credentials for discovery. Before enabling a writer, implement and test an exclusive destination claim, fresh source and destination rechecks, a durable create identity for retries, and read-back verification of the created file ID and digest. Drive permits duplicate names, so a listing alone cannot reserve one. Reconcile uncertain outcomes before any retry. The Phase E adapter prepares a multipart create request for the shared-drive destination and its execution method is disabled. No credential change or upload is part of the read-only pilot.
6. Before any separately authorized future Mockupify dispatch, refresh the catalog and journal checks, confirm shop linkage, exact product metadata and publication behavior, and obtain approval for the exact registered operation and digest. Keep the existing dispatch claim and preserve the **4:15 PM inclusive to 10:00 PM exclusive America/Chicago** protected window and required export safety margin. Phase E does not authorize Shopify writes.
