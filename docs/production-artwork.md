# Phase D Google Drive artwork discovery

For automatic sizing of approved originals, see [Phase E automatic artwork production](production-artwork-automatic.md).

`production-artwork-discover` reads the existing production queue and inspects Google Drive artwork for pending assignments. It skips completed assignments, verified Shopify products and assignments with known SKU dispatch claims. It can inspect artwork for an incomplete queue, while the Phase C handoff requires a complete, current discovery snapshot. The command writes a local review report, content-addressed copies of eligible existing PNGs, and a draft Phase C evidence manifest. `production-artwork-status` reads the latest report locally.

## Configure access and run

Enable the Drive API for the Google project used by an approved Application Default Credentials principal. The worker requests `https://www.googleapis.com/auth/drive.readonly` for Drive. Use an identity with read access to the authorized production artwork folders and downloads, including any relevant shared drives. Google Sheets access stays on its existing separate read-only scope. Keep credentials and operational configuration outside the checkout or under the ignored `.tees4/` directory.

```sh
export TEES4_PRODUCTION_QUEUE_DATABASE=/secure/path/production-queue.sqlite
export TEES4_PRODUCTION_ARTWORK_CONFIG=/secure/path/artwork-config.json
export TEES4_PRODUCTION_ARTWORK_OUTPUT_DIRECTORY=/secure/path/artwork-evidence
export TEES4_PRODUCTION_ARTWORK_BACKUP_DIRECTORIES='["/secure/path/sqlite-backups"]'
npm run worker -- production-artwork-discover
npm run worker -- production-artwork-status
npm run worker -- production-artwork-status --limit 10
```

Use `--config` and `--output` to select explicit local paths. Choose a dedicated empty directory or an existing scan directory root, with no symlink or junction components. The filesystem must support exclusive file creation and hard links for report publication. Keep this root separate from the queue, execution database, and their SQLite sidecars. Declare the actual backup locations as a JSON array in `TEES4_PRODUCTION_ARTWORK_BACKUP_DIRECTORIES` when backups exist. Discovery checks the configured paths for overlap. Restrict the directory to trusted operators and keep it outside the checkout or inside the ignored `.tees4/` directory. Output defaults to counts with optional detail capped at 50. Each attempt has its own local directory. A completed report lists the applicable manifest path. A failed or interrupted attempt cannot make an older report appear current. Status withholds drafts when the queue has changed, its Shopify scan has expired, or a newer artwork scan is incomplete. Phase C also checks that the generated draft is in the latest completed scan directory and matches its published report and current queue. Files staged for a managed draft must remain regular files in that directory. Treat saved report contents as operational evidence because they include artwork names, owner information, and local paths.

## Read-only artwork inventory for the Smart Production Queue

`production-artwork-inventory` checks the files for active assignments in the current, complete Shopify scratch snapshot. It uses the cached, exact Master Input rows, the reviewed garment-to-variation mapping, and the authorized Drive folders. It reads Drive with the existing read-only ADC identity. Completed assignments and records held for manual source, Shopify, or dispatch review stay in the planner with their existing evidence.

The inventory checks the configured folder role, approved link, filename convention, Drive metadata, dimensions, and exact Artwork SKU or source-name signals. A matching filename identifies a candidate. An independently approved link still requires matching identity and byte evidence. A production candidate’s verified width is checked against its required Adult, Youth, Toddler, or Infant variation. Mixed folders need reviewed classification evidence to distinguish originals from production artwork. The inventory reports unresolved classification, duplicate candidates, metadata and dimension mismatches, and revision changes. It includes file and folder IDs, version, head revision, SHA-256 and designer attribution where available. Files over 1,500,000 bytes remain subject to the separate Mockupify ceiling.

### Verify reviewed company-owned attribution on Windows

The reviewed artwork config can opt in an individual company-owned Artwork SKU with `sheetVendor: "Tees 4"` and canonical `value: "Tees-4"` on its existing `attributions` record. Keep the owner’s evidence reference and the independently reviewed original link. Column D of Master Input must be exactly `Tees 4` on every current row for that SKU. A blank or different Vendor holds the SKU, including when the conflicting row is outside the selected Product SKU. Affiliate attribution continues to use the recorded credit and existing description checks. Conflicting Drive credit and duplicate attribution records still require review.

In the built Windows checkout, use the reviewed version 3 config through `TEES4_PRODUCTION_ARTWORK_CONFIG` and keep the existing isolated scratch queue. On the already reviewed attribution entry for the internal test artwork, set the optional `sheetVendor` field. Use a separate local inventory output directory alongside the scratch queue. The targeted inventory reads live Master Input for the Vendor check and compares the selected rows with the current scratch snapshot.

```powershell
$cfg = $env:TEES4_PRODUCTION_ARTWORK_CONFIG
$sku = '7392638536'
$folder = '1Dy_xUy5Q5Q9RZnqJyf2hCdG02bcXv8j_'
npm.cmd run --silent worker -- production-artwork-source-reconcile --config $cfg --folder-id $folder --artwork-sku $sku
if ($LASTEXITCODE -ne 0) { throw 'Source reconciliation failed.' }
$out = Join-Path (Get-Item -LiteralPath $env:TEES4_PRODUCTION_QUEUE_DATABASE).DirectoryName 'step-79-attribution-inventory'
$json = npm.cmd run --silent worker -- production-artwork-inventory --config $cfg --output $out --artwork-sku $sku
if ($LASTEXITCODE -ne 0) { throw 'Targeted inventory failed.' }
$inventory = ($json -join "`n") | ConvertFrom-Json
(Get-Content -Raw -LiteralPath $inventory.reportPath | ConvertFrom-Json).report.assignments |
  Select-Object productSku, variation, @{n='Credit';e={$_.attribution.value}}, issues
```

Expect four Adult rows with canonical credit `Tees-4` and neither missing nor conflicting attribution. Other readiness blockers still apply. Stop after inventory. Final customer-facing product credit retains its own review checkpoint.

### Reconcile current Master Input original references

`production-artwork-source-reconcile` reads the current Master Input rows and lists the designated original folder using the existing read-only Google ADC. Master Input appearance records business approval. Exact source identity, pinned revisions, SHA-256, designer attribution and visual approvals remain separate evidence. The command prints JSON to stdout and leaves the scratch databases, configuration and receipts intact.

Use the built Windows checkout with `TEES4_PRODUCTION_ARTWORK_CONFIG` pointing to the existing reviewed configuration. Keep the existing isolated scratch database environment. This command consults the live Sheets and Drive records directly.

```powershell
npm.cmd run --silent worker -- production-artwork-source-reconcile --folder-id 1Dy_xUy5Q5Q9RZnqJyf2hCdG02bcXv8j_ --artwork-sku 5232723433 --artwork-sku 2129764064 --artwork-sku 7392638536 --artwork-sku 1872146404 --artwork-sku 2029697947
```

Repeat `--artwork-sku` to display selected groups. The command checks the full Master Input snapshot for other SKUs referencing each selected file. After reviewing the targeted results, omit the SKU options to display all groups. The same command accepts `--config <file>` and `--header-row <number>` for a reviewed alternate configuration or header position.

The report groups physical rows and Product SKUs under the exact Artwork SKU. It parses labeled Notes fields such as `Affiliate submission … · contributor … · Drive file … · original file …`. It accepts explicit Drive file URLs as candidate references. It reports whether contributor and submission fields exist, and keeps their values and raw Notes out of the output.

`SHARED_SOURCE_POSSIBLE` identifies a same-file reference supported by consistent submission, contributor, artwork name, and filename evidence. `SHARED_SOURCE_CONFLICT` holds references that lack that corroboration or contradict other source evidence. An original candidate in a mixed folder may still need classification. Existing pins appear with their recorded SHA-256 and observed revision or version differences. This command does not read image bytes. Use the existing source and visual-review workflows to verify each assignment separately.

A recently entered record can precede the Drive original by one or two minutes. Recheck missing files after that window when the spreadsheet entry time is known. The report describes files visible in the designated folder and does not infer an entry timestamp from row order.

### Diagnose missing originals on Windows

From the built checkout, keep `TEES4_PRODUCTION_QUEUE_DATABASE` pointed at the existing scratch queue and `TEES4_PRODUCTION_ARTWORK_CONFIG` at the reviewed configuration. Use the same read-only Drive ADC identity as inventory.

```powershell
npm.cmd run --silent worker -- production-artwork-diagnose --folder-id 1Dy_xUy5Q5Q9RZnqJyf2hCdG02bcXv8j_ --sample-limit 5
```

The folder must already be configured for originals or mixed artwork. The command lists its non-trashed direct files, excluding shortcuts and subfolders. It counts PNGs by Drive MIME type and compares the listing with the exact cached Master Input artwork names from the last complete scratch snapshot. `exactFilenameFiles` counts literal name equality. `exactStemFiles` counts equality after removing recognized artwork extensions, as inventory does. `unmatchedFiles` counts files with no inventory match signal for any active Artwork SKU. Other exact signals include reviewed file links, Drive SKU metadata, filename SKU tokens, and configured suffix rules. Add `--list-files` to include the full folder listing with sanitized names and each file's match status.

Read `byDiagnosis` as counts of distinct active Artwork SKUs.

| Diagnosis | Meaning |
| --- | --- |
| `original_candidate` | An exact inventory signal found a file whose metadata supports the original slot. Separate revision, byte and attribution checks still apply. |
| `found_unclassified` | An exact signal found a file whose slot was ambiguous, conflicting, or depends on inspecting image bytes. |
| `other_slot_only` | Exact signals found files assigned to other artwork variations. |
| `likely_filename_mismatch` | Only a case, Unicode, spacing, punctuation, or common copy/export suffix comparison suggests a file. Review the sample before changing evidence. |
| `missing_source_name` | The cached row group lacks usable artwork names and has no exact match signal. |
| `no_file_evidence_in_folder` | A cached name exists, but the folder listing yielded neither an exact match nor one of the naming hints. This finding applies to this folder's visible direct children. |

`sourceHeldAssignmentsMissingNames` separately counts cached live rows that discovery already held for missing details and whose artwork name is blank. Small samples scrub links, email addresses, control characters and long identifiers, and omit Drive file IDs and Product SKUs. The command prints JSON to stdout and uses Drive metadata only. It creates no artwork or approvals. Continue to use the existing inventory and review commands for revision, SHA-256 and attribution verification.

### Validate one Artwork SKU on Windows

Use the existing isolated scratch queue and worker registry paths in `TEES4_PRODUCTION_QUEUE_DATABASE` and `TEES4_DATABASE`. Set `TEES4_PRODUCTION_ARTWORK_CONFIG` to the reviewed configuration that includes the five garment mappings. The queue's complete discovery must still be current. Choose a dedicated output directory alongside the scratch queue and keep it separate from scan evidence, local visual approvals, and backups.

```powershell
function Invoke-WorkerJson {
    $json = npm.cmd run --silent worker -- @args
    if ($LASTEXITCODE -ne 0) { throw "Worker command failed." }
    ($json -join "`n") | ConvertFrom-Json
}
$cfg = $env:TEES4_PRODUCTION_ARTWORK_CONFIG
$out = Join-Path (Get-Item -LiteralPath $env:TEES4_PRODUCTION_QUEUE_DATABASE).DirectoryName 'bulk-artwork-inventory'
$pending = Invoke-WorkerJson production-queue-plan --config $cfg --status ARTWORK_DISCOVERY_REQUIRED --limit 1
$sku = $pending.results[0].artworkSku
if (-not $sku) { throw "Select an active Artwork SKU for the targeted check." }
$target = Invoke-WorkerJson production-artwork-inventory --config $cfg --output $out --artwork-sku $sku
$target.summary | ConvertTo-Json -Depth 8
(Invoke-WorkerJson production-queue-plan --config $cfg --artwork-inventory $target.reportPath --artwork-sku $sku).results
```

Check the exact Artwork SKU, each corresponding Product SKU and garment variation, candidate file IDs and revisions, dimensions, checksums, and attribution. Confirm that candidate-only matches still need review and that the planner lists the expected next actions. The targeted inventory lists authorized folders and downloads matching files for that Artwork SKU only.

### Run the full inventory after the targeted check

```powershell
$full = Invoke-WorkerJson production-artwork-inventory --config $cfg --output $out
$full.summary | ConvertTo-Json -Depth 8
$plan = Invoke-WorkerJson production-queue-plan --config $cfg --artwork-inventory $full.reportPath
$plan.summary | ConvertTo-Json -Depth 8
(Invoke-WorkerJson production-queue-plan --config $cfg --artwork-inventory $full.reportPath --artwork-sku 9632629052).results
```

Check that the queue still has 191 assignments, including the completed record and the historical hold. If the original Row 2 review was supplied to the planner before inventory, pass the same `--review` report when comparing its approval and size status. The summary counts assignments and distinct Artwork SKUs by variation and reports blocker counts. The inventory creates only a new local `inventory.json`. Phase C continues to use its existing evidence workflow.

Each scan inventories the authorized direct children again. It inspects a physical file once across matching assignments. Repeated runs in the same output root reuse successful byte inspection from the latest report when a fresh Drive metadata read verifies the same identity, revision, and other metadata. Changed revisions are reinspected. Drive reads are sequential with bounded retries for throttling, and an exhausted throttle publishes no new inventory. The planner accepts inventory for the exact queue snapshot and reviewed configuration within the freshness window. A targeted report leaves other Artwork SKUs at their existing readiness states.

## Authorize folders and supply provenance

This synthetic example illustrates the version 1 configuration. Configure each permitted folder ID explicitly. Use `driveId` for shared-drive folders and an exact reviewed owner email on each approved My Drive link. The garment map uses exact displayed Master Input garment names.

```json
{
  "schemaVersion": 1,
  "folders": [
    {"id": "fixture-original-folder", "role": "original"},
    {"id": "fixture-adult-folder", "role": "production", "variation": "Adult", "driveId": "fixture-shared-drive"},
    {"id": "fixture-youth-folder", "role": "production", "variation": "Youth", "driveId": "fixture-shared-drive"},
    {"id": "fixture-toddler-folder", "role": "production", "variation": "Toddler", "driveId": "fixture-shared-drive"},
    {"id": "fixture-infant-folder", "role": "production", "variation": "Infant", "driveId": "fixture-shared-drive"}
  ],
  "garmentVariations": {"Adult Tank Top": "Adult", "Youth Shirt": "Youth"},
  "approvedLinks": [
    {
      "artworkSku": "000123",
      "folderId": "fixture-original-folder",
      "fileId": "fixture-original-file",
      "version": "7",
      "revisionId": "fixture-head-revision",
      "sha256": "1111111111111111111111111111111111111111111111111111111111111111",
      "ownerEmail": "fixture@example.invalid",
      "approvedBy": "Recorded reviewer",
      "evidence": "Existing owner-approved source link"
    }
  ],
  "attributions": [
    {"artworkSku": "000123", "value": "Designed by Fixture Designer", "evidence": "Existing reviewed attribution record"}
  ]
}
```

`approvedLinks` and `attributions` can be empty for candidate-only discovery. Examples use placeholder identities and checksums. A source link must name its exact Artwork SKU, file and folder IDs, at least one pinned current Drive version or head revision, and the independently recorded SHA-256. If both version and revision are configured, both must match. Matching links are read from operator-maintained trusted evidence. The worker does not authenticate the approval itself or create source approvals.

Each configured folder is verified against its expected ID and shared-drive scope. Discovery walks paginated direct children only. It excludes subfolders, shortcuts, and trash. Configure each intended nested folder explicitly. It searches for exact Artwork SKU metadata in `properties` or `appProperties`, bounded filename SKU tokens, and exact Master Input artwork names, along with already reviewed file IDs. These observations are candidate evidence. An original can serve several garments and different Artwork SKUs when each SKU has its own compatible, independently reviewed original link. Each garment uses its configured production variation. Duplicate candidates for the same role or variation and conflicting links block automatic selection and the Phase C handoff.

When a candidate can be downloaded, discovery compares its metadata before and after download, checks its byte count, and records the SHA-256 and observation time. The report carries file and parent IDs, name, MIME type, size, version and head revision when available, owner or shared-drive evidence, Drive attribution properties, and dimensions. PNG dimensions come from the inspected bytes. The inspection checks structure, chunk checksums, bounded decompression, and scanline layout. Other file types may have Drive-reported dimensions for review and require an independently prepared PNG for Phase C. Downloads are limited to 25,000,000 bytes per file and inspected PNG data to 128,000,000 decoded bytes. The worker compares the current accessible revision across the download and holds drift. It does not retrieve historical revisions or resize, crop, or modify source artwork.

## Use one folder for all artwork

A folder can hold originals and several production variations. Configure its ID once with `role: "mixed"`. The `variations` array lists the permitted production slots. The original slot is included automatically. The version 1 config and existing `original` or `production` folder entries remain supported.

```json
{
  "id": "fixture-unified-folder",
  "role": "mixed",
  "variations": ["Adult", "Youth", "Toddler", "Infant"]
}
```

Add this object to `folders` and retain the exact Master Input garment-to-variation map. Add `driveId` when the folder belongs to a shared drive. For a mixed-folder entry in `approvedLinks`, specify `slot: "original"` or its exact production variation. The existing file ID, version or revision, SHA-256, ownership, reviewer and evidence requirements still apply.

Mixed-folder classification uses these signals for an existing SKU or artwork-name candidate:

- An explicit slot on an independently reviewed link.
- Exact `artworkRole` metadata of `original` or `production`, and `artworkVariation` metadata of an allowed production variation. The worker reads these values from Drive `properties` and `appProperties`.
- Optional `classificationRules` on the folder. Each rule specifies a `slot` and an exact `nameSuffix`, an exact `dimensions` object with `width` and `height` in pixels, or both. Each match supplies a signal. Filename suffix rules apply to the stem without its extension and can also help match that stem to the Master Input artwork name. Dimension rules use inspected PNG bytes.

Supply filename and pixel rules only for documented conventions. Files with missing or conflicting classification evidence appear in the report for review. Any unresolved candidate that could compete for the original or requested production slot blocks the Phase C handoff. A file with uncertain bytes, revision, or link integrity can still compete for any slot allowed in that mixed folder. One repeated Drive ID with unchanged metadata is inspected once. Contradictory metadata for a repeated ID invalidates the scan.

## Use the draft with Phase C

The local `report.json` distinguishes verified artwork, candidate matches, missing original or production variations, revision conflicts, missing provenance, conflicting or missing attribution, and missing supplier mappings. Missing-evidence counts can overlap. A downloaded checksum establishes byte identity. Independent source-to-SKU and attribution evidence establishes provenance.

To include an assignment in `phase-c-evidence.json`, supply reviewed links for its original and required production variation, plus attribution that agrees with the cached Master Input description. Supply supplier colors through `--evidence <file>` or `TEES4_PRODUCTION_PREPARATION_EVIDENCE` using the Phase C schema. The input may omit artwork paths when Phase D supplies them. Phase D validates the exact assignment, approved garment mapping and supplier inputs accepted by Phase C. Artwork discovery covers Adult, Youth, Toddler and Infant. Any garment without a currently approved Mockupify mapping still requires that mapping before it can be included in the draft.

Review the completed report and pass its draft explicitly with `production-prepare <product-sku> --evidence <manifest-path>`. Phase C rechecks Master Input, local bytes, Shopify and Mockupify before printing a preparation plan. The draft carries both Drive file IDs, revision or version, hashes, owner or shared-drive evidence, and reviewed source-link and attribution references. Separate approval is required for binding, export and dispatch. No production queue or execution database migration is required.
