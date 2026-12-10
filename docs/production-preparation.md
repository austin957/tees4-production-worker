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

### Named colors in column F

For rows containing comma-separated color names, add `namedColors` to the assignment. Leave `supplierColors` empty or omit it. Each mapping needs the exact name, a numeric Mockupify color ID, and an independent catalog evidence reference. For example, the following is the assignment fragment for an Adult Shirt row that requests only `Black`.

```json
{
  "namedColors": {
    "templateId": 10679,
    "colors": [
      { "name": "Black", "mockupifyColorId": 20083, "evidence": "Reference to the reviewed Mockupify catalog record" }
    ]
  }
}
```

Include exactly the requested colors. The worker matches case-sensitive names, strips padding around the comma-separated tokens, and uses column F order in the plan and export preview. It rejects duplicate or ambiguous matches and verifies each ID against the current catalog for the approved garment template. Named packets carry `correlation.namedColors`; numeric packets retain `supplierStyle` and `supplierColorCodes`. The supervised writer still accepts its existing numeric evidence format only.

#### Combine the electrician scratch evidence on Windows

From a built worker checkout, set `$dir` to the existing scratch directory. The following local-only migration reads both files and creates a sibling manifest so relative artwork paths still resolve. The color file may be an array of mapping records or an object with a `colors` array. Each record needs `name` and a numeric `mockupifyColorId` or `id`. If your export uses different keys, inspect it and make an explicit projection to the documented shape in a separate copy before proceeding. The migration uses the original color file’s SHA-256 as the evidence reference when a record supplies no reference.

```powershell
$dir = (Resolve-Path -LiteralPath 'step-127-electrician-preparation').Path
@'
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readJson } from './dist/src/config.js';
import { parseNamedColorEvidence } from './dist/src/mockupify-preparation.js';
import { readPreparationEvidence } from './dist/src/production-preparation-input.js';

const directory = process.argv[2];
const source = join(directory, 'electrician-preparation-source-connected.json');
const catalog = join(directory, 'electrician-verified-colors.json');
const output = join(directory, 'electrician-preparation-named-colors.json');
const sku = '7392638536-202';
const manifest = readJson(source, 'source-connected manifest');
const validated = readPreparationEvidence(source).get(sku);
const target = manifest.assignments.find(row => row.productSku === sku);
if (!target || validated?.artworkSku !== '7392638536' || validated.designerAttribution !== 'Tees-4' ||
    !validated.artwork?.lossyReview || validated.supplierColors.length || target.namedColors !== undefined) {
  throw new Error('Expected the electrician source-connected assignment with its lossy review and no color evidence.');
}
const bytes = readFileSync(catalog);
const recorded = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
const colors = Array.isArray(recorded) ? recorded : recorded?.colors;
if (!Array.isArray(colors) || colors.length !== 18 || (recorded.templateId !== undefined && recorded.templateId !== 10679)) {
  throw new Error('Expected 18 reviewed mapping records for template 10679.');
}
const evidence = `electrician-verified-colors.json SHA-256 ${createHash('sha256').update(bytes).digest('hex')}`;
target.namedColors = parseNamedColorEvidence({ templateId: 10679, colors: colors.map(color => {
  if (color.mockupifyColorId !== undefined && color.id !== undefined && color.mockupifyColorId !== color.id) {
    throw new Error('Conflicting ID fields in reviewed color evidence.');
  }
  return { name: color.name, mockupifyColorId: color.mockupifyColorId ?? color.id, evidence: color.evidence ?? evidence };
}) });
writeFileSync(output, JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
console.log(output);
'@ | node --input-type=module - "$dir"
if ($LASTEXITCODE -ne 0) { throw 'Named-color manifest migration failed.' }
$manifest = Join-Path $dir 'electrician-preparation-named-colors.json'
npm.cmd run --silent worker -- production-preparation-status --evidence "$manifest" --sku 7392638536-202 --limit 1
```

The offline result only evaluates the scratch snapshot. After authorization for read-only preparation, use `npm.cmd run --silent worker -- production-prepare 7392638536-202 --evidence "$manifest" --config "$env:TEES4_PRODUCTION_ARTWORK_CONFIG"`. Confirm the current row, ordered 18 mappings, pinned artwork and lossy receipt, and `executionAuthorized: false` in the returned packet. Stop at owner review.

### Artwork selection

To select a [lossy palette PNG](production-artwork-automatic.md#review-a-lossy-palette-png), set `artwork.lossyReview` in the local manifest to `local-artwork-lossy-review.json` and set `preparedPath` and `preparedSha256` to its exact staged PNG and hash. Keep `originalPath`, `originalSha256` and `originalRef` tied to the pinned Drive original, using `drive:<fileId>@revision:<revisionId>` for the reference. The lossy receipt separately binds the approved production PNG between that Drive source and the candidate. Phase C revalidates this chain before and after catalog checks. An indexed PNG supplied without this connection is blocked. Include the same report with `production-queue-plan --review` to verify this connection in the planner.

The evidence manifest supplies inputs for review. An artwork hash, attribution string, color mapping, or printed digest grants no owner approval. The execution journal requires a separate, fresh approval for the exact registered operation and request digest.

`expectedShopifyTitle` is optional for a review packet. If supplied, it is included in the duplicate check and tied to its evidence. If absent, the Shopify title stays unresolved. The packet keeps the exact Master Input design title, description, vendor, and tags, and projects the catalog sizes and prices for each selected color. Exact Shopify option labels, title, tags, description, publication behavior, and the final variant matrix still require review. No Shopify Product GID is assigned during preparation.

## Evidence gates

- The queue must contain one live assignment from a complete Phase B discovery less than 24 hours old. The current physical row, both SKU values, garment, artwork name, blank completion cell and source evidence digest must match. An archived row alone cannot be prepared.
- The command runs a new, in-memory Phase B Shopify catalog check for the assignment, including both catalog passes and all visible product details. It uses the existing SKU and metadata matching rules, including an operator-supplied expected title where available. Any plausible match, incomplete coverage, changed catalog, or inaccessible product blocks the packet. Coverage still depends on the installation's visibility and Shopify's pagination limits. This check can be lengthy on large stores.
- The command reads the existing binding, Mockupify journal and draft, and Shopify dispatch evidence. Existing claims, including completed recovery claims, retain their fences. Matching Mockupify batch names, design references, design titles, and export records require reconciliation. Any active export blocks preparation until its outcome is known.
- The command rechecks both artwork files, then rereads the source, execution evidence, and queue before returning a plan. The digest covers the exact plan and Shopify evidence fingerprint. The current protected-window deferral and scan timing sit outside the plan digest, so unchanged evidence produces the same plan across repeated runs.

A future supervised dispatch requires a fresh authoritative duplicate and journal check immediately before dispatch, independent shop linkage and publication evidence, confirmed title and attribution, an exclusive isolated batch, a durable one-time claim, and separate fresh owner approval. Apply the **4:15 PM inclusive to 10:00 PM exclusive America/Chicago** export protection and the configured export safety margin. Existing write commands and their admission controls remain separate from Phase C.

Phase C reads the existing queue schema version 2 and the existing execution tables. The preparation commands neither initialize nor migrate either file.

## Google Drive source verification

The [Phase D artwork workflow](production-artwork.md) verifies reviewed Drive file links and produces a managed draft compatible with this schema. Use it in place. Preparation checks the latest published artwork report, draft integrity, and current queue before using the staged files. The [Phase E workflow](production-artwork-automatic.md) can also stage a generated PNG and include its derivation and upload plan in the managed draft. The following requirements govern the source verification.

- Establish an owner-approved link from the exact Artwork SKU and Master Input assignment to an immutable Drive file ID and an approved revision. Resolve duplicate names, shortcuts, and ownership discrepancies before import. A name match alone is candidate evidence.
- Use an approved Google identity with read-only access limited to the authorized files or shared drives. Verify the file ID, revision or version, owner or shared-drive location, expected file type, and authorized download before accepting bytes.
- Verify the downloaded original against an independently recorded checksum, verify the prepared PNG against its own checksum and size limit, and check the file version again after transfer. Hold files pending review when access changes or the version, digest, or authorship cannot be confirmed.
- Record the source file ID, revision, hashes, attribution evidence, and owner verification in the review packet. Keep import provenance separate from product binding and dispatch approval.

## Recover an interrupted discovery on PRINTHOST

Run recovery from the original Windows worker host with the existing Phase C
`TEES4_PRODUCTION_QUEUE_DATABASE` and `TEES4_DATABASE` values. Verify these
point to the queue reporting the interrupted run and the existing worker
registry. Keep the artwork scheduler registration and settings as they are.
Use the updated checkout with `npm.cmd ci` and `npm.cmd run build` completed.
Writable opens upgrade the queue schema in place. Older worker builds cannot
open the upgraded queue. If another installation, including the artwork
scheduler, uses that exact queue file, coordinate its code update before
migrating the shared queue.

Inspect the discovery first. For legacy run 41, confirm the original
discovery and any custom discovery worker on the same queue have exited.
The recovery command checks live Windows Node command lines and refuses
recovery if it detects a discovery-capable worker or cannot verify process state.

```powershell
node.exe .\dist\src\cli.js production-coverage
node.exe .\dist\src\cli.js production-recover-discovery --run 41 --legacy
if ($LASTEXITCODE -ne 0) { throw 'Discovery recovery was refused. Review the reported blocker.' }
node.exe .\dist\src\cli.js production-discover --summary
if ($LASTEXITCODE -ne 0) { throw 'Fresh read-only Shopify discovery failed.' }
$Coverage = node.exe .\dist\src\cli.js production-coverage | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or $Coverage.scan.run -le 41 -or $Coverage.scan.status -ne 'complete' -or $Coverage.coverage.complete -ne $true) {
  throw 'A new complete discovery with verified Shopify coverage is required.'
}
```

Recovery records the abandoned run as `failed` with
`PRODUCTION_SCAN_INTERRUPTED`. Its catalog coverage is unavailable. Prior
complete catalog evidence, observed source rows, and stored assignments
remain in the queue. A fresh scan must read and reconcile the current catalog
before normal duplicate and coverage checks can pass.

For newer runs, supply the exact run number and omit `--legacy`. Recovery
requires an expired heartbeat lease and verified absence of the recorded PID
on its owner host. A reused PID still blocks recovery. If recovery reports an
active worker, wait for it to exit and recheck. If its state cannot be
verified, inspect it on the owner host before retrying.

## Christmas Kittens with existing staged mockups

The four December 8 pilot Product SKUs can use their existing approved
Adult and Youth mockup staging manifests directly. Keep the exact PNGs,
reviewed artwork configuration, and verified supplier-color crosswalk where
they are. Use the existing worker and discovery databases and a complete
Shopify discovery snapshot less than 24 hours old. The commands below open
those databases read-only. The artwork scheduler can continue using its
existing configuration and upload journal.

```powershell
$Evidence = @(
  '--config', 'C:\path\reviewed-artwork-config.json',
  '--manifest', 'C:\path\adult\mockupify-artwork-staging.json',
  '--manifest', 'C:\path\youth\mockupify-artwork-staging.json',
  '--color-mappings', 'C:\path\verified-supplier-colors.json'
)
node.exe .\dist\src\cli.js production-queue-plan --details @Evidence
$Pilot = '7216454957-202LS', '2874528761-235', '2874528761-320Y', '7216454957-320'
foreach ($Sku in $Pilot) {
  node.exe .\dist\src\cli.js production-prepare $Sku @Evidence
  if ($LASTEXITCODE -ne 0) { Write-Warning "Phase C is held for $Sku. See the blocker above." }
}
```

To prepare only the final product after recovering run 41 and verifying fresh
coverage, run `node.exe .\dist\src\cli.js production-prepare 7216454957-320 @Evidence`
with the same `$Evidence` above.

The default retail evidence is the [existing four-SKU approval](../config/production-retail-approved-2026-12-08.json).
Every selected supplier color must still resolve through the verified crosswalk
to a unique exact color in the approved live template, with its sizes and
approved price. An unavailable color holds the complete product. The two
remaining pilot products are outside the retail approval and remain held.

The bridge matches current Master Input rows to the shared original and
checks both Artwork SKU groups for conflicting Notes and designer records.
Keep the current Drive ID references in Notes and the reviewed attribution in
the artwork ledger, existing config, or exact designer credit in the sheet.
The Drive adapter rereads the approved original's head revision and bytes.
The local candidate must match the reviewed derivative hash, exact variation,
indexed palette, dimensions and DPI. Phase C reports this proof as
`artwork.mockupOnlyApproval`. General indexed artwork still requires its
normal lossy approval receipt. This path records neither an upload receipt
nor an export approval.

A successful preparation is `AWAITING_OWNER_REVIEW` with
`executionAuthorized: false` and the independently checked variant matrix.
Four successful preparations should total 72 variants. Report held SKUs
individually with their actual blocker. Stale discovery, duplicates, a
changed Drive revision, an unverified attribution, and missing local files
each remain actionable holds. Shopify title and other output metadata still
need independent review before any separately authorized dispatch.
