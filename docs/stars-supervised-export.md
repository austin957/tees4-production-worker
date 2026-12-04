# Stars, Stripes & Sparks supervised exports

The Stars writer allows the four exact Master Input assignments below. It uses a separate Product SKU correlation, isolated Mockupify batch, uploaded design, export claim, and Shopify reconciliation for each product. Group batching and automatic Shopify SKU processing are outside this workflow.

| Physical row | Product SKU | Garment | Approved template |
| --- | --- | --- | --- |
| 15 | `9412568726-202` | Adult Shirt | 10679 |
| 16 | `9412568726-320` | Adult Sweatshirt | 10681 |
| 17 | `9412568726-213` | Women's Shirt | 10684 |
| 18 | `9412568726-202LS` | Adult LongSleeve Shirt | 10683 |

## Stage the reviewed worker on Windows

Run from the Windows session with the supervised setup credentials and absolute paths to the authoritative worker database and the separate production discovery queue. Stage the pinned PR revision in a new directory, preserving the existing checkouts, SQLite files, and receipts.

```powershell
git clone --single-branch --branch stars-supervised-live https://github.com/austin957/tees4-production-worker.git .\Worker-Stars-Supervised-Live
Set-Location -LiteralPath .\Worker-Stars-Supervised-Live
npm.cmd ci
if ($LASTEXITCODE -ne 0) { throw 'Dependency install failed' }
npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw 'Build failed' }
Remove-Item Env:TEES4_AUTOMATIC_SKU_POLICY_FILE, Env:TEES4_AUTOMATIC_SKU_HEXTOM_FILE -ErrorAction SilentlyContinue
$env:TEES4_MOCKUPIFY_EXPORT_MARGIN_MINUTES = '60'
npm.cmd run --silent worker -- mockupify-durability-status
```

Check that the clone's `git rev-parse HEAD` matches the reviewed PR head before using its commands. Confirm `TEES4_DATABASE` points to the authoritative journal, with no parallel writer using a snapshot. If durability is not admitted, follow the [SQLite durability rehearsal](mockupify-writer.md) using the authoritative database and a separate backup location. Use the verified dedicated service account for Sheets and Drive, the installed Mockupify credential, and Shopify publication-read access.

## Review and register each eligible assignment

Each SKU needs its own [admission input](stars-stripes-sparks-review.md#verify-the-transferred-visually-approved-png). Keep the Row 15 input and approved PNG, its current receipt, and its local Phase C manifest. For each sibling, supply the existing worker-reviewed local PNG and a receipt that independently verifies that exact SKU, physical row, and reviewed variation. A receipt from Row 15 does not cover another row. The worker checks the pinned original revision and hashes, 300 DPI, expected mapped width, the upload ceiling and current attribution.

Supply the exact account-specific initial Shopify output for the intended template and selections. It must include the independently verified title, visible description and credit, Vendor, combined tags including `adjust`, full Color/Size and final retail-price matrix, status, and zero live and staged sales-channel publications through owner review. Base prices from the Mockupify catalog alone cannot establish Shopify retail prices. The worker compares the reviewed outputs and evidence references, then requires actual runtime provider observations. Shopify publication-read access alone cannot establish Mockupify's pre-export behavior.

Prepare and register all currently eligible assignments before the first remote write. Keep independently held siblings out of the run.

```powershell
$Sku = '9412568726-202'
$Packet = 'C:\path\to\that-SKU\stars-admission-input.json'
node.exe .\scripts\stars-supervised-writer.mjs $Sku admit $Packet
# After the admission review passes, record the local journal plan only.
node.exe .\scripts\stars-supervised-writer.mjs $Sku admit $Packet --register
```

Record the returned correlation ID. Registration writes only to the authoritative local SQLite journal. It repeats Phase C and artwork verification. It preserves any existing conflicting registration or claim for reconciliation. A previously read-only Phase C packet or artwork approval alone authorizes no operation.

## Preview one operation and dispatch after exact approval

For each operation create a local `observation.json` using current checked account state. Supply `correlationId`, `shopId` (Shopify Shop GID), `shopDomain`, `observedAt` (Unix milliseconds), `connectionEvidence`, `exclusiveBatchControlEvidence`, and the journal's exact `batchId` and `designId` (use JSON null before those IDs exist). Confirm the Mockupify shop association and batch exclusivity in the installed account. The preflight rechecks actual batch, design and export state. The observation expires after 30 minutes.

For `start_export`, the observation also requires `hextom` with `verifiedBy`, `verifiedAt`, `holdUntil` (milliseconds), `evidence`, `paused: true`, `noPendingWork: true` and `noInFlightWork: true`. Verify the current pause, pending queue and in-flight work in Hextom before recording those values. Keep the hold through owner review and base-SKU verification. The worker enforces at least 60 minutes of verification time before both the 4:20 PM Central cutoff and the end of the actual hold. The daily protected interval ends at 9:10 PM Central. If freshness expires during provider reads, refresh the actual observation and get approval for the new digest.

```powershell
$Observation = 'C:\path\to\that-SKU\observation.json'
$Approval = 'C:\path\to\that-SKU\operation-approval.json'
$Operation = 'create_batch' # Then upload_design, then start_export, using fresh observations and approvals.
node.exe .\scripts\stars-supervised-writer.mjs $Sku $Operation $Packet --observation $Observation

# Run after the owner approves this exact preview.
node.exe .\scripts\stars-supervised-writer.mjs $Sku $Operation $Packet --observation $Observation --execute --approval $Approval
```

The approval file contains `operation`, `digest` (the displayed `approvalDigest`), `by`, `evidence` and `expiresAt` (future Unix milliseconds). The digest binds the exact request, prior IDs, journal revision, immutable plan and fresh observation. Use one approval per operation and product. The worker rereads the pinned Drive receipt and PNG evidence, catalog, source row and Shopify duplicate evidence before writing, durably claims the exact POST, and stops on an unknown result. A verified sibling can narrow a duplicate signal only with its settled export provenance and current exact unpublished Shopify snapshot.

## Read back each result

```powershell
$CorrelationId = '<correlation-id from local admission>'
npm.cmd run --silent worker -- mockupify-writer-inspect $CorrelationId
npm.cmd run --silent worker -- mockupify-writer-reconcile $CorrelationId
```

After an export, wait for `validated_for_binding_review` with the unique provider-returned Shopify Product GID and stable independent Shopify readback. Check every variant's expected initial SKU, Color/Size and price, expected metadata and zero live and staged publications. The writer holds any unknown, partial or published result and blocks further Stars exports until the preceding export verifies. Reconciliation may update the local journal. It does not update Shopify, start Hextom, or mark Master Input complete. Keep a settled export under the verified hold until separate supervised SKU processing and owner review.

If a response is uncertain, preserve the claimed journal and use the [existing provider reconciliation procedure](mockupify-writer.md). Never create a replacement batch, remove an existing claim, or resend an unknown request. A held export remains a blocker even if a later screen shows no visible product.
