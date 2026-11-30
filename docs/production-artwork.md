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
