# Stars, Stripes & Sparks supervised exports

For the current provider-read and one-time attestation commands, see the [Windows production pipeline runbook](production-pipeline.md#stars-row-15-first).

The Stars writer allows the four exact Master Input assignments below. It uses a separate Product SKU correlation, isolated Mockupify batch, uploaded design, export claim, and Shopify reconciliation for each product. Group batching and automatic Shopify SKU processing are outside this workflow.

| Physical row | Product SKU | Garment | Approved template |
| --- | --- | --- | --- |
| 15 | `9412568726-202` | Adult Shirt | 10679 |
| 16 | `9412568726-320` | Adult Sweatshirt | 10681 |
| 17 | `9412568726-213` | Women's Shirt | 10684 |
| 18 | `9412568726-202LS` | Adult LongSleeve Shirt | 10683 |

## Issue #14 pilot scope

The first pilot covers physical row 15 and Product SKU `9412568726-202`. Stage the reviewed PR commit, use the existing approved Phase C manifest and its 20 independently reviewed name-to-ID mappings, and keep the sibling assignments out of the pilot. The full-quality Adult PNG and the indexed Mockupify derivative each have their own approval and digest.

| Row 15 artwork | SHA-256 |
| --- | --- |
| Approved full-quality Adult PNG | `9a2fc3a64800175ab8130fe1de919e579c509764ffa9e69b63d4e3c12e45a9a9` |
| Approved 749,561-byte indexed Mockupify PNG | `6c776ac128cea6cf2042084ef82c0f01b60cb81dba58c5f42d7f51039bd293aa` |

Both files are 3300 × 4781 at 300 DPI. The existing lossy receipt must link the exact derivative to the approved full-quality parent and the pinned Drive source revision. Keep these files, receipts, copied reports and provider evidence in the operator's private evidence directory.

## Stage the reviewed worker on Windows

Run from the Windows session with the supervised setup credentials and absolute paths to the authoritative worker database and the separate production discovery queue. Stage the pinned PR revision in a new directory, preserving the existing checkouts, SQLite files, and receipts.

```powershell
git clone https://github.com/austin957/tees4-production-worker.git .\Worker-Stars-Supervised-Live
Set-Location -LiteralPath .\Worker-Stars-Supervised-Live
$ReviewedCommit = '<full reviewed PR head SHA>'
git checkout --detach $ReviewedCommit
if ($LASTEXITCODE -ne 0) { throw 'Reviewed checkout failed' }
$env:TEES4_DATABASE = 'C:\path\to\authoritative-worker.sqlite'
$env:TEES4_PRODUCTION_QUEUE_DATABASE = 'C:\path\to\separate-production-queue.sqlite'
npm.cmd ci
if ($LASTEXITCODE -ne 0) { throw 'Dependency install failed' }
npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw 'Build failed' }
Remove-Item Env:TEES4_AUTOMATIC_SKU_POLICY_FILE, Env:TEES4_AUTOMATIC_SKU_HEXTOM_FILE -ErrorAction SilentlyContinue
$env:TEES4_MOCKUPIFY_EXPORT_MARGIN_MINUTES = '60'
npm.cmd run --silent worker -- mockupify-durability-status
```

Check that the clone's `git rev-parse HEAD` matches the reviewed PR head before using its commands. Confirm `TEES4_DATABASE` points to the authoritative journal, with no parallel writer using a snapshot. If durability is not admitted, follow the [SQLite durability rehearsal](mockupify-writer.md) using the authoritative database and a separate backup location. Use the verified dedicated service account for Sheets and Drive, the installed Mockupify credential, and Shopify publication-read access.

## Run the read-only Row 15 preview

Use an existing complete and current [production discovery scan](production-discovery.md) and a durable worker journal. In the review packet, set `artworkKind` to `lossy`, point `manifest` to the existing `stars-phase-c-evidence-current.json`, and set `config`, `artworkReport` and `png` to the reviewed config, current lossy report and exact indexed file. The paths resolve relative to the packet. The local manifest's `lossyReview` must point to that same report. This preview can run before `metadataReview` and `exportEvidence` are available.

```powershell
$Sku = '9412568726-202'
$Packet = 'C:\path\to\row15\stars-admission-input.json'
node.exe .\scripts\stars-supervised-writer.mjs $Sku preview $Packet
if ($LASTEXITCODE -ne 0) { throw 'Row 15 preview blocked' }
```

Review `AWAITING_OWNER_REVIEW` and `executionAuthorized: false`. Confirm the single-product isolated batch, template `10679`, all 20 named colors with IDs and sizes from the approved manifest and current catalog, 156 Color/Size pairs, the artwork digests, and complete Shopify scan coverage. Expected Shopify output is “Stars, Stripes & Sparks” from Column B, vendor “Tees 4”, Active, and zero live or staged channel publications. Verify initial retail prices independently or record them for owner review after export. The preview reports the expected output and a fresh Phase C review digest. An operator must still obtain independent evidence of the installed export behavior. Stop at this step for a review-only session.

## Review and register the Row 15 plan

Add `metadataReview` and `exportEvidence` using the [admission packet fields](stars-stripes-sparks-review.md#verify-the-transferred-visually-approved-png). Use the installed Mockupify account to independently verify the linked store and capture a dated evidence reference. Separately verify Shopify shop GID `gid://shopify/Shop/76973965603` and domain `64c645.myshopify.com` using the Shopify Admin connection. The worker checks Shopify identity via the API. The operator supplies the independent Mockupify account-link evidence from the installed account.

Supply the exact account-specific initial Shopify output for the intended template and selections. It must include the independently verified title, visible description and credit, Vendor, combined tags including `adjust`, full Color/Size and final retail-price matrix, status, and zero live and staged sales-channel publications through owner review. Base prices from the Mockupify catalog alone cannot establish Shopify retail prices. The worker compares the reviewed outputs and evidence references, then requires actual runtime provider observations. Shopify publication-read access alone cannot establish Mockupify's pre-export behavior.

Review the packet before registering the exact Row 15 plan in the local journal.

```powershell
node.exe .\scripts\stars-supervised-writer.mjs $Sku admit $Packet
# After owner review of ADMISSION_REVIEW, use its exact planDigest.
$ReviewedPlanDigest = '<planDigest from ADMISSION_REVIEW>'
node.exe .\scripts\stars-supervised-writer.mjs $Sku admit $Packet --register --plan-digest $ReviewedPlanDigest
if ($LASTEXITCODE -ne 0) { throw 'Row 15 registration blocked' }
```

Record the returned correlation ID. Registration writes only to the authoritative local SQLite journal. It repeats Phase C and artwork verification. It preserves any existing conflicting registration or claim for reconciliation. A previously read-only Phase C packet or artwork approval alone authorizes no operation.

## Preview one operation and dispatch after exact approval

For each operation create a local `observation.json` using current checked account state. Supply `correlationId`, `shopId` (Shopify Shop GID), `shopDomain`, `observedAt` (Unix milliseconds), `connectionEvidence`, `exclusiveBatchControlEvidence`, and the journal's exact `batchId` and `designId` (use JSON null before those IDs exist). Confirm the Mockupify shop association and batch exclusivity in the installed account. The preflight rechecks actual batch, design and export state. The observation expires after 30 minutes.

For Row 15 `start_export`, add `publication` with `verifiedAt` (Unix milliseconds), `evidence` (a current independent reference to the installed route's publication settings), `livePublications: 0` and `stagedPublications: 0`. Verify that the export leaves the product unpublished through review and inspect any other publication automations for this account. Stop if the account behavior is unknown or any channel can publish the product during the hold.

For `start_export`, the observation also requires `hextom` with `verifiedBy`, `verifiedAt`, `holdUntil` (milliseconds), `evidence`, `paused: true`, `noPendingWork: true` and `noInFlightWork: true`. Verify the current pause, pending queue and in-flight work in Hextom before recording those values. Keep the hold through owner review and base-SKU verification. The worker enforces at least 60 minutes of verification time before both the 4:15 PM Central cutoff and the end of the actual hold. The daily protected interval ends at 10:00 PM Central. If freshness expires during provider reads, refresh the actual observation and get approval for the new digest.

```powershell
$Observation = 'C:\path\to\that-SKU\observation.json'
$Approval = 'C:\path\to\that-SKU\operation-approval.json'
$Operation = 'create_batch' # Then upload_design, then start_export, using fresh observations and approvals.
node.exe .\scripts\stars-supervised-writer.mjs $Sku $Operation $Packet --observation $Observation

# Run after the owner approves this exact preview.
node.exe .\scripts\stars-supervised-writer.mjs $Sku $Operation $Packet --observation $Observation --execute --approval $Approval
```

Inspect the local journal after each execution. Advance only after the preceding claim and provider readback settle. The approval file contains `operation`, `digest` (the displayed `approvalDigest`), `by`, `evidence` and `expiresAt` (future Unix milliseconds). The digest binds the exact request, prior IDs, journal revision, immutable plan and fresh observation. For the Row 15 export it also binds the configured safety margin. Use one approval per operation and product. The worker rereads the pinned Drive receipt and PNG evidence, catalog, source row and Shopify duplicate evidence before writing, durably claims the exact POST, and stops on an unknown result. A verified sibling can narrow a duplicate signal only with its settled export provenance and current exact unpublished Shopify snapshot.

## Read back each result

```powershell
$CorrelationId = '<correlation-id from local admission>'
npm.cmd run --silent worker -- mockupify-writer-inspect $CorrelationId
npm.cmd run --silent worker -- mockupify-writer-reconcile $CorrelationId
```

After an export, wait for `validated_for_binding_review` with the unique provider-returned Shopify Product GID and stable independent Shopify readback. Check every variant's expected initial SKU, Color/Size and price, expected metadata and zero live and staged publications. The writer holds any unknown, partial or published result and blocks further Stars exports until the preceding export verifies. Reconciliation may update the local journal. It does not update Shopify, start Hextom, or mark Master Input complete. Keep a settled export under the verified hold until separate supervised SKU processing and owner review.

If a response is uncertain, preserve the claimed journal and use the [existing provider reconciliation procedure](mockupify-writer.md). Never create a replacement batch, remove an existing claim, or resend an unknown request. A held export remains a blocker even if a later screen shows no visible product.

## Handle Drive and Master Input separately

The full-quality Adult PNG is the file for the Production Artwork Drive folder `1DaNdRijssBa00cCh0CA77F9_5EVItTFQ` on shared drive `0ANRupME4E-UlUk9PVA`. Obtain separate, scoped owner approval before any upload. Verify the exact full-quality SHA-256, search the destination for the target filename and any existing file for this artwork and variation, and stop on a conflict. After a separately approved create, read the new file back by ID and check its folder, revision and SHA-256 against the approved bytes. Record that evidence in the separate Drive workflow. The Mockupify-only preview and export use the indexed derivative and never upload to Drive.

For Column I, follow [garment completion](garment-completion.md) only after the separately authorized Shopify SKU workflow verifies completion for this physical row and both SKUs. The Stars export and reconciliation commands leave Shopify SKUs, Master Input and sales-channel publication settings untouched.
