# Stars, Stripes & Sparks supervised admission review

This review is scoped to Master Input physical row 15, Product SKU `9412568726-202`, Artwork SKU `9412568726`, Adult Shirt template `10679`, and 156 variants. Run from the built Windows checkout prepared by the supervised setup script. Keep automatic SKU processing disabled.

```powershell
node.exe .\scripts\review-stars-stripes-sparks.mjs | Set-Content -LiteralPath .\stars-stripes-sparks-review.json -Encoding utf8
```

The report checks the current row and exact 20 color names in Master Input order, the unique color IDs and live size matrix, catalog base prices, and current Mockupify batch, design and export conflicts. It includes the exact empty-batch request and separate upload/export previews. Approval digests are unavailable. Named-color selection is confined to template 10679. A catalog price does not establish the exported retail price.

Use the verified Windows setup with `-PreferredRow 15` if a complete Shopify duplicate scan and local journal check are still outstanding. Require fresh checks against the authoritative database before any approved write. Confirm the original folder, exact revision, byte hash, and designer credit before recording source approval. Use the existing Adult artwork review and approval workflow, with explicit revision-bound enlargement approval if needed. The prepared PNG needs its own visual approval and must fit the 1,500,000-byte upload limit. Assemble the named-color evidence in the [Phase C manifest](production-preparation.md#named-colors-in-column-f) and run `production-prepare 9412568726-202` with the approved manifest and reviewed artwork config.

Before binding an exact live writer admission to the accepted plan, verify the initial title, rendered description and credit, Vendor, combined tags, Color/Size options, 156 final retail prices, product status, and zero live or staged Shopify publications for the installed Mockupify account and template. Confirm that the product remains unpublished through owner review and establish the actual Hextom hold, queued work clearance, and export margin. Use the [supervised rollout runbook](supervised-rollout.md) for the separate approval and one-time claim for each operation. This review does not extend the existing live writer scope.

## Verify the transferred, visually approved PNG

After transferring the exact optimized PNG into the Windows worker setup, leave its existing worker receipt and approved parent review in place. In a protected local directory, save one input file referencing them and the existing reviewed config and Phase C manifest. Use relative paths from the input file or absolute paths. Choose `lossy` for an indexed-color derivative with a lossy review receipt or `lossless` for the worker's lossless optimization receipt. File size or the word “optimized” cannot determine which receipt applies.

```json
{
  "png": "9412568726-Adult-optimized.png",
  "artworkKind": "lossy",
  "artworkReport": "review/local-artwork-lossy-review.json",
  "config": "reviewed-artwork-config.json",
  "manifest": "phase-c-evidence.json",
  "metadataReview": "reviewed-metadata.json",
  "exportEvidence": "verified-mockupify-output.json"
}
```

The artwork report and its receipt must come from the worker's existing artwork review flow. The reviewed artwork config must name the approved source file and revision, source folder, exact SHA-256, and reviewed attribution. The worker independently repeats the receipt, Drive, spreadsheet and Phase C checks. It compares the transferred bytes directly against the approval SHA-256, verifies the exact Adult dimensions and 300 DPI, and enforces the upload ceiling. The duplicate scan and read-only durable-journal checks run through existing worker components. The authoritative database and separate production queue must be configured as in the supervised rollout runbook.

Use the writer's existing metadata review format, including the exact expected Shopify product and all 156 independently reviewed retail prices. Include verified shop linkage, batch control, and the Hextom hold in that review. The separate provider evidence file must record `reference`, `shopId`, `templateId`, the exact ordered `colorIds`, `livePublications: 0`, `stagedPublications: 0`, `remainsUnpublishedUntilReview: true`, and the observed or independently established initial `product` with `title`, `descriptionHtml`, `vendor`, `tags`, `status`, and `variants`. Record real provider evidence instead of copying the expected values into both files. The checker compares the two sources and preserves the Central protected window. It cannot authenticate the referenced records on its own.

```powershell
node.exe .\scripts\prepare-stars-stripes-sparks-admission.mjs .\stars-admission-input.json | Set-Content -LiteralPath .\stars-admission-review.json -Encoding utf8
```

The command writes only its report through the shell. A successful packet binds row 15, both SKUs, the exact source revision and file hashes, current Phase C digest, the export review, and the reviewed upload fields. It leaves all operation approval digests unset. Review the packet and bind that exact scope before any future dispatch. The writer's production allowlist remains in force.

## Record the already-approved optimized file on Windows

Use the checkout that contains `scripts/record-stars-stripes-sparks-artwork.mjs` and build it once with `npm.cmd run build`. Copy [the receipt input template](../examples/stars-receipt-input.json) into a new Row 15 evidence directory as `stars-receipt-input.json`. Set the paths to the transferred PNG and reviewed artwork config. Keep the Row 2 and Electrician records in their original locations.

```powershell
node.exe .\scripts\record-stars-stripes-sparks-artwork.mjs .\stars-receipt-input.json
```

The helper enforces the confirmed SHA-256 `c26788ae32ba768bafd766f13471ad45e0c87d2f4af824e518fe715a539f979b`, 3,300-pixel Adult width, 300 DPI and the upload size ceiling. It detects indexed PNGs from the bytes. The indexed path uses the existing lossy review. The lossless path checks exact decoded pixels and PNG metadata against the approved resized parent. Both stage a copy of the transferred bytes. Existing receipts are verified and reused.

- With `parentReport` omitted, the helper creates the parent review in `stars-row-15-parent-review` using the worker's read-only Sheets and Drive checks. The config must contain the independently approved Row 15 source pin and credit. The pin needs the exact current Drive revision and SHA-256 `f2e5c54c9af76be54aa5e63617bd6435c8297218551881a1c7f619dd54dcf2a7`. If the pin lacks Adult enlargement approval, supply `enlargementApproval` with the recorded `approvedBy` and `evidence` reference. The helper writes that approval into a separate local config copy for the run.
- If the result is `PARENT_VISUAL_RECEIPT_REQUIRED`, open `parentPng` and use the returned `parentSha256`. If an existing owner approval already identifies that exact resized hash, use it. Otherwise obtain a visual approval of that PNG before recording the parent receipt. Approval to enlarge and approval of the optimized PNG are separate from visual approval of the exact resized parent.
- If a derivative report already exists, supply its path as `artworkReport`. If only the derivative receipt is missing, add `ownerApproval` with the actual `approvedBy` and, for the lossy receipt, `evidence` from the confirmed visual review. It uses the confirmed derivative approval date `2026-12-03`. The lossless receipt additionally needs the actual `workerCommit` used for the approved output under the existing receipt format. Omit fields that are already in a usable receipt.
- If the resized parent receipt is missing, use its existing approval details under `parentApproval`. It requires `approvedBy`, `approvedOn`, `workerCommit` and the exact approved **resized parent** `sha256`. The transferred derivative hash cannot stand in for the parent hash. An existing parent receipt needs no new owner review.
- Optionally supply the already reviewed Phase C `manifest` or the Windows `catalogReport`. The helper reuses applicable named colors and expected title or reads the live Mockupify catalog if needed. It uses the verified Drive original bytes and links the derivative approval without replacing the existing manifest.
- A verified receipt produces `stars-admission-input.json` and points to the new Phase C manifest. The helper reports outstanding files and writes a draft manifest when the independently reviewed title is still missing. Use the existing `metadataReview` and `exportEvidence` paths if those records are already available. Otherwise supply actual account-specific initial metadata, all 156 retail prices, publication evidence, and the current Hextom hold before running the admission checker. Re-run the same helper after the missing evidence is supplied.

Local receipts record the owner's existing visual approval. They grant no upload, export, Shopify write, or automatic-mode authorization.
