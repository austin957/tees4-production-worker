# Phase E automatic artwork production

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

Column K of Design Input Master's Master Input tab supplies Artwork SKU. Column H identifies the Product SKU. The exact displayed garment from the verified row maps through `garmentVariations`. Keep independent source approval in `approvedLinks` with the exact SKU, source folder and file IDs, current version or head revision, SHA-256, approver and evidence. Provide a separate `attributions` record that agrees with the Master Input description. Filename and Drive metadata matches help locate candidates. Only a verified, unambiguous link establishes source provenance. The worker compares Drive metadata across download and rechecks the staged source hash before resizing. Completed assignments, existing verified Shopify products and known dispatch claims remain fenced.

One original can support multiple Artwork SKUs. Record a separate `original` link for each reviewed SKU and let its evidence identify the approved Master Input assignment. Links to the same file must agree on SHA-256 and on any overlapping version, revision, and owner claims. Each SKU needs its own matching source link and attribution record. Conflicting attribution or Drive SKU metadata holds the affected artwork for review. The worker downloads the original once per scan, verifies each link, and names generated files using the corresponding SKU. The audit record retains each SKU's approval evidence and distinct upload plan. Phase C uses each assignment's own garment and supplier color evidence.

For each eligible Artwork SKU, the worker generates its missing production variations. The staged static PNGs preserve transparency and aspect ratio to the nearest whole pixel. They carry 300 DPI metadata in both axes. The Adult, Youth, Toddler, and Infant widths are 3300, 2700, 1800, and 1200 px respectively. A variation requiring enlargement is held unless the pin for that exact source revision has an `upscaleApproval` object containing `approvedBy`, `evidence` and a `variations` array with the expressly approved sizes. This records the owner’s decision to accept lower native resolution. Other variations continue independently. Malformed and animated PNGs and files above the bounded processing limits are held for review. The original is retained byte-for-byte.

Each completed `report.json` lists Phase E results under `automaticProduction.results`. Review the source pin, attribution, proposed name, dimensions, DPI, byte count, SHA-256, and any blocking issue. Open the PNG named in `generated.stagedPath` relative to the report directory. The local filename is the verified SHA-256, and `name` is the intended destination filename. Repeating a scan against the same inputs produces the same PNG hashes and operation IDs for the same worker build. Each attempt records separate local evidence and only the latest completed scan can supply Phase C evidence. A partially written or superseded scan cannot authorize a handoff.

The worker holds case-folded and normalized name collisions across queued output names and destination entries, including shortcuts and folders. Existing candidates or pinned production evidence prevent an automatic replacement. A single independently approved existing file can still follow the Phase D route if its evidence verifies. A generated PNG above the existing 1,500,000-byte Mockupify limit stays available for local inspection and is held from the assignment draft. Unsupported garment templates and supplier colors remain subject to Phase C review.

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

For read-only readiness on the Windows queue, run `production-coverage`, `production-candidates --sku <product-sku>`, and `production-preparation-status --sku <product-sku>`. Use the existing Phase C evidence and mapping configuration for preparation status. A failed or stale scan continues to block preparation. Resolve product candidates and existing journal claims, verify the exact supplier template and color mappings, and review the independently approved artwork destination and evidence before any further handoff.

## Supervised one-design pilot

1. Confirm a single current, incomplete Master Input design and exact Product SKU, its column K Artwork SKU and garment, and a complete Phase B discovery snapshot less than 24 hours old. Confirm independent attribution, one approved original file ID and revision, and the original SHA-256. Resolve competing source versions and finished artwork names.
2. Use a local pilot config with just that design's approved source link and attribution. Set the verified folder and shared-drive IDs, garment map, owner-approved filename template, and the local naming approval record. Use read-only credentials and supply the existing Phase C supplier color evidence for the selected Product SKU. Keep the linked queue and a dedicated local evidence directory separate from execution journals and backups.
3. Run `npm run worker -- production-artwork-discover --config <pilot-config> --evidence <supplier-evidence> --output <evidence-directory>`. Check `report.json`, open the staged variants, and compare the artwork, full design bounds, transparency, dimensions, printed size and checksum. Confirm no destination conflict and no outstanding approval issue for the selected variation.
4. Run `npm run worker -- production-prepare <product-sku> --evidence <current-phase-c-evidence>`. Review the assigned garment, attribution, selected colors, Drive provenance, generated hash, and plan digest. This produces an `AWAITING_OWNER_REVIEW` packet. The read-only pilot ends there.
5. For a later live pilot, obtain separate owner authorization for the exact upload and any subsequent export. Use a separately authorized, destination-scoped writer identity with only the necessary create access to Finished Production Artwork, and retain the existing read-only credentials for discovery. Before enabling a writer, implement and test an exclusive destination claim, fresh source and destination rechecks, a durable create identity for retries, and read-back verification of the created file ID and digest. Drive permits duplicate names, so a listing alone cannot reserve one. Reconcile uncertain outcomes before any retry. The Phase E adapter prepares a multipart create request for the shared-drive destination and its execution method is disabled. No credential change or upload is part of the read-only pilot.
6. Before any separately authorized future Mockupify dispatch, refresh the catalog and journal checks, confirm shop linkage, exact product metadata and publication behavior, and obtain approval for the exact registered operation and digest. Keep the existing dispatch claim and preserve the **4:20 PM inclusive to 9:10 PM exclusive America/Chicago** protected window and required export safety margin. Phase E does not authorize Shopify writes.
