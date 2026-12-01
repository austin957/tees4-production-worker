# Phase C Mockupify preparation

`production-prepare` builds a review packet for one exact Product SKU. It reads the separate production queue and execution journal in SQLite read-only mode, verifies Master Input with the existing Google Sheets read-only integration, and checks Shopify and Mockupify through their read-only clients. It prints a plan and SHA-256 digest to stdout. The resulting state is `AWAITING_OWNER_REVIEW` and `executionAuthorized` is always false.

## Run the commands

From the repository root, configure the usual read credentials, the existing `TEES4_DATABASE` and separate `TEES4_PRODUCTION_QUEUE_DATABASE`, and the path to the preparation evidence manifest. The manifest can also be supplied as `--evidence <file>` on either command.

```sh
export TEES4_PRODUCTION_PREPARATION_EVIDENCE=/secure/path/preparation-evidence.json
npm run worker -- production-preparation-status
npm run worker -- production-preparation-status --limit 10
npm run worker -- production-prepare 000123-S105
```

`production-preparation-status` is an offline preflight. It summarizes ready assignments, missing artwork, missing garment or supplier mappings, existing drafts awaiting owner review, and blocks from source, Shopify, or Mockupify evidence. The summary reports stale or incomplete discovery separately from missing inputs. It includes assignments saved before a failed catalog scan. Details are optional and capped at 50 assignments. Ready means eligible to start preparation. Live reads and file hash checks occur when the operator prepares the assignment. An existing dry-run draft or undispatched registered plan surfaces as awaiting owner review. Phase C prints new plans without persisting them, so this offline status does not track previously printed plans.

Use `--header-row` or `--garment-header` on `production-prepare` if discovery used a different verified Master Input layout.

## Supply the local evidence

Column A identifies artwork by name. Keep the manifest and referenced assets in protected local storage. Paths in the manifest are relative to the manifest's directory unless absolute. This example uses synthetic values and placeholder hashes.

```json
{
  "schemaVersion": 1,
  "assignments": [
    {
      "productSku": "000123-S105",
      "artworkSku": "000123",
      "sheetArtworkName": "Fixture artwork",
      "designerAttribution": "Designed by Fixture Designer",
      "artwork": {
        "originalRef": "Owner-verified original artwork reference",
        "originalPath": "art/fixture-original.png",
        "preparedPath": "art/fixture-review.png",
        "originalSha256": "1111111111111111111111111111111111111111111111111111111111111111",
        "preparedSha256": "2222222222222222222222222222222222222222222222222222222222222222"
      },
      "supplierColors": [
        {
          "brand": "Tultex",
          "style": "S105",
          "code": "50",
          "name": "Black",
          "mockupifyColorId": 11,
          "evidence": "Owner-reviewed supplier lookup reference"
        }
      ],
      "expectedShopifyTitle": {
        "value": "Fixture title Adult Tank Top",
        "evidence": "Owner-reviewed product title reference"
      }
    }
  ]
}
```

Provide one entry per Product SKU and supplier color evidence in the exact order shown in column F. The existing Mockupify preparation adapter validates the approved garment/template set, exact Tultex style and two-digit color codes, and the live template and catalog color IDs. Unresolved styles or colors require independent mapping evidence. Local PNG bytes must match the recorded hashes, and the prepared PNG must meet the [1,500,000-byte Mockupify design-file ceiling](mockupify.md#design-file-size). The worker checks the hashes against both local files. The operator supplies the original reference and the trusted association between the files and the artwork record. The exact supplied designer attribution must appear in the current Master Input description for affiliate artwork. For a reviewed company-owned SKU with `sheetVendor`, use the reviewed artwork config via `--config` or `TEES4_PRODUCTION_ARTWORK_CONFIG`. Phase C checks the canonical credit and the exact Vendor on every current sibling row. The owner must independently verify the attribution against the original artwork record and review how it appears on the product.

To select a [lossy palette PNG](production-artwork-automatic.md#review-a-lossy-palette-png), set `artwork.lossyReview` in the local manifest to `local-artwork-lossy-review.json` and set `preparedPath` and `preparedSha256` to its exact staged PNG and hash. Keep `originalPath`, `originalSha256` and `originalRef` tied to the pinned Drive original, using `drive:<fileId>@revision:<revisionId>` for the reference. The lossy receipt separately binds the approved production PNG between that Drive source and the candidate. Phase C revalidates this chain before and after catalog checks. An indexed PNG supplied without this connection is blocked. Include the same report with `production-queue-plan --review` to verify this connection in the planner.

The evidence manifest supplies inputs for review. An artwork hash, attribution string, color mapping, or printed digest grants no owner approval. The execution journal requires a separate, fresh approval for the exact registered operation and request digest.

`expectedShopifyTitle` is optional for a review packet. If supplied, it is included in the duplicate check and tied to its evidence. If absent, the Shopify title stays unresolved. The packet keeps the exact Master Input design title, description, vendor, and tags, and projects the catalog sizes and prices for each selected color. Exact Shopify option labels, title, tags, description, publication behavior, and the final variant matrix still require review. No Shopify Product GID is assigned during preparation.

## Evidence gates

- The queue must contain one live assignment from a complete Phase B discovery less than 24 hours old. The current physical row, both SKU values, garment, artwork name, blank completion cell and source evidence digest must match. An archived row alone cannot be prepared.
- The command runs a new, in-memory Phase B Shopify catalog check for the assignment, including both catalog passes and all visible product details. It uses the existing SKU and metadata matching rules, including an operator-supplied expected title where available. Any plausible match, incomplete coverage, changed catalog, or inaccessible product blocks the packet. Coverage still depends on the installation's visibility and Shopify's pagination limits. This check can be lengthy on large stores.
- The command reads the existing binding, Mockupify journal and draft, and Shopify dispatch evidence. Existing claims, including completed recovery claims, retain their fences. Matching Mockupify batch names, design references, design titles, and export records require reconciliation. Any active export blocks preparation until its outcome is known.
- The command rechecks both artwork files, then rereads the source, execution evidence, and queue before returning a plan. The digest covers the exact plan and Shopify evidence fingerprint. The current protected-window deferral and scan timing sit outside the plan digest, so unchanged evidence produces the same plan across repeated runs.

A future supervised dispatch requires a fresh authoritative duplicate and journal check immediately before dispatch, independent shop linkage and publication evidence, confirmed title and attribution, an exclusive isolated batch, a durable one-time claim, and separate fresh owner approval. Apply the **4:20 PM inclusive to 9:10 PM exclusive America/Chicago** export protection and the configured export safety margin. Existing write commands and their admission controls remain separate from Phase C.

Phase C reads the existing queue schema version 2 and the existing execution tables. The preparation commands neither initialize nor migrate either file.

## Google Drive source verification

The [Phase D artwork workflow](production-artwork.md) verifies reviewed Drive file links and produces a managed draft compatible with this schema. Use it in place. Preparation checks the latest published artwork report, draft integrity, and current queue before using the staged files. The [Phase E workflow](production-artwork-automatic.md) can also stage a generated PNG and include its derivation and upload plan in the managed draft. The following requirements govern the source verification.

- Establish an owner-approved link from the exact Artwork SKU and Master Input assignment to an immutable Drive file ID and an approved revision. Resolve duplicate names, shortcuts, and ownership discrepancies before import. A name match alone is candidate evidence.
- Use an approved Google identity with read-only access limited to the authorized files or shared drives. Verify the file ID, revision or version, owner or shared-drive location, expected file type, and authorized download before accepting bytes.
- Verify the downloaded original against an independently recorded checksum, verify the prepared PNG against its own checksum and size limit, and check the file version again after transfer. Hold files pending review when access changes or the version, digest, or authorship cannot be confirmed.
- Record the source file ID, revision, hashes, attribution evidence, and owner verification in the review packet. Keep import provenance separate from product binding and dispatch approval.
