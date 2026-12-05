# Windows installation and supervised production rollout

## Install the reviewed revision

Use the existing Windows service account, approved Google ADC, and existing Mockupify and Shopify credentials. Preserve your existing checkout, artwork files, receipts and SQLite databases. Use Node.js 24.

```powershell
git clone https://github.com/austin957/tees4-production-worker.git .\tees4-pipeline
Set-Location -LiteralPath .\tees4-pipeline
$ReviewedCommit = '<full draft PR head SHA reviewed by the operator>'
git checkout --detach $ReviewedCommit
if ($LASTEXITCODE -ne 0) { throw 'Could not check out the reviewed revision' }
npm.cmd ci
if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed' }
npm.cmd run typecheck
if ($LASTEXITCODE -ne 0) { throw 'Type check failed' }
npm.cmd test
if ($LASTEXITCODE -ne 0) { throw 'Tests failed' }
npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw 'Build failed' }

$env:TEES4_DATABASE = 'C:\path\to\authoritative-worker.sqlite'
$env:TEES4_PRODUCTION_QUEUE_DATABASE = 'C:\path\to\existing-discovery-queue.sqlite'
$env:TEES4_MOCKUPIFY_EXPORT_MARGIN_MINUTES = '60'
Remove-Item Env:TEES4_PIPELINE_ROLLOUT_FILE, Env:TEES4_AUTOMATIC_SKU_POLICY_FILE, Env:TEES4_AUTOMATIC_SKU_HEXTOM_FILE, Env:TEES4_MASTER_INPUT_COMPLETION_WRITE_ENABLED -ErrorAction SilentlyContinue
```

If you will use the pipeline commands, initialize the local ledger once with `node.exe .\scripts\production-pipeline.mjs resume` while the worker is stopped. The additive SQLite schema change invalidates the previous durability rehearsal. Repeat the [SQLite durability rehearsal](mockupify-writer.md) and confirm `mockupify-durability-status` before registration or execution. Carry the authoritative databases forward rather than starting a second dispatcher against a copy. Install the same reviewed version for all journal users after rollout.

## Stars Row 15 first

For the existing Windows packet, follow the [one-command attestation and first-export checklist](stars-row15-first-export.md).

Use the existing Phase C packet and current approved artwork. The new provider read does not scan the Shopify catalog or modify either provider.

```powershell
$Sku = '9412568726-202'
$Packet = 'C:\path\to\row15\stars-admission-input.json'
node.exe .\scripts\stars-supervised-writer.mjs $Sku provider-read $Packet
if ($LASTEXITCODE -ne 0) { throw 'Provider reads blocked' }
node.exe .\scripts\stars-supervised-writer.mjs $Sku preview $Packet
if ($LASTEXITCODE -ne 0) { throw 'Phase C preview blocked' }
```

The first command verifies the Shopify Shop GID and domain, probes publication read access and reads template 10679 and its approved color IDs and sizes. It reports the prices currently visible in the Mockupify catalog. The preview omits retail prices and includes the expected 156 option pairs and approved artwork digests. The documented Mockupify API does not expose the destination shop, initial Shopify publication defaults or Hextom state. Record those facts from the already verified installed account settings or a traceable provider record. A screenshot is unnecessary.

In the local packet, use `providerAttestation` in place of the pair `metadataReview` and `exportEvidence`. Its JSON object contains:

| Field | What to record |
| --- | --- |
| `verifiedBy`, `verifiedAt` | The operator who verified the installed account and the observation time in Unix milliseconds |
| `review` | The existing [metadata review format](mockupify-writer.md), including the connected Shopify shop and its independent reference, exact design fields with credit, batch control, and attested Shopify title, rendered description HTML, vendor, tags, status and every Color/Size pair |
| `output` | `reference` to the independent initial-output evidence, `shopId`, `templateId`, the exact ordered `colorIds`, `livePublications: 0`, `stagedPublications: 0`, and `remainsUnpublishedUntilReview: true` |
| `ownerRetailReview` | Optional `true` for Row 15. Record `price: null` for any variant whose initial retail price the provider cannot establish. Review its observed Shopify price after export. |

Keep the attestation private. Enter only facts established by the installed account or traceable records. Copying the preview into it cannot verify the account behavior. The operator still supplies fresh operation observations, an independent current publication observation and a real Hextom pause with empty pending and in-flight queues for the export. Stop when the output title, actual account linkage, or zero-publication behavior cannot be established.

Follow [review, registration, and one-operation dispatch](stars-supervised-export.md#review-and-register-the-row-15-plan). Use the reviewed plan digest at registration and an unexpired owner approval for each operation. Reconcile on the provider-returned Shopify Product GID. Use the dedicated price read after reconciliation. It reads the exact product and all variants without a full catalog scan or price update.

```powershell
node.exe .\scripts\production-pipeline.mjs prices $Sku
```

For the Row 15 base-SKU pilot, use the [approved binding and supervised SKU replacement procedure](sku-processing.md). Review its exact SKU-only request for every variant, approve that plan for live execution, keep the independently confirmed product hold, and independently read back the base SKU before allowing Hextom to run. Do not rerun Mockupify reconciliation after SKUs have legitimately changed. Use the pipeline's SKU reconciliation or status commands instead. Hextom release remains an operator action.

## Discover and review other rows

```powershell
npm.cmd run --silent worker -- production-discover
npm.cmd run --silent worker -- production-queue-plan
node.exe .\scripts\production-pipeline.mjs queue-preview
node.exe .\scripts\production-pipeline.mjs run-eligible --limit 10
node.exe .\scripts\production-pipeline.mjs status
node.exe .\scripts\production-pipeline.mjs fail-report
```

`run-eligible` without `--execute` saves local progress and errors and performs provider reads. It skips completed, ineligible, stale or ambiguous candidates. It verifies the physical row and source version, both SKUs, current approval, exact bytes and 300 DPI garment variation through the existing Phase C and artwork review commands. A shared original may serve multiple garment rows. Each row needs its matching Adult, Youth, Toddler or Infant approval and one isolated Mockupify batch. The approved catalog config currently omits Toddler and Infant Mockupify templates. Their existing artwork reviews remain usable once an owner-approved mapping is available. Use the existing [production artwork planning](production-artwork-automatic.md) for a configured shared-drive destination and create-only upload plan. Upload the full-quality derivative only under separate authorization with duplicate search and exact readback. Keep the size-limited derivative for Mockupify and preserve its separate receipt. An unsupported garment or an absent approved export packet stays in the failure report. TeeInBlue and Flash Transfers remain separate.

Review one ticket per row. For example, a private ticket file with one approved operation has the structure below. Use paths relative to the ticket manifest or absolute paths.

```json
{
  "rows": [
    {
      "productSku": "<exact Column H SKU>",
      "packet": "row-folder/admission.json",
      "operation": "create_batch",
      "observation": "row-folder/observation.json",
      "approval": "row-folder/owner-operation-approval.json"
    }
  ]
}
```

For first admission, supply `productSku` and `packet`. Add the returned `planDigest` only after owner review to register it in an explicit execution run. For a registered row, supply the next exact `operation` and fresh `observation`, run without `--execute` to obtain its approval digest, then add `approval` and execute within the verified window. One invocation attempts one step per selected row. A subsequent run reads back an acknowledged export and records a verified Shopify handoff when available. Bring an uncertain export to the explicit reconciliation command. Use a limit of 1 for the first supervised rollout after Row 15. Repeating a ticket cannot repeat the operation after the durable claim. `start_export` requires the current zero-publication and Hextom hold evidence and more than the configured margin before both the hold expiry and protected cutoff. The daily protected interval is 4:20 PM inclusive to 9:10 PM exclusive America/Chicago for new exports and initial Shopify SKU writes.

Before non-pilot production writes, point `TEES4_PIPELINE_ROLLOUT_FILE` at a reviewed JSON file containing `enabled: true`, `owner`, `evidence`, `shopId`, `pilotExportId`, `pilotProductGid`, `approvedAt` and `expiresAt` (Unix milliseconds). The journal and pipeline must first independently verify Row 15's export, exact base SKUs and final Hextom output. Review the rollout approval with the owner after that pilot. With no policy, continue read-only assessment.

```powershell
$Tickets = 'C:\path\to\private-reviewed-tickets.json'
node.exe .\scripts\production-pipeline.mjs run-eligible $Sku --tickets $Tickets --limit 1
# Only during a separately approved operator session.
node.exe .\scripts\production-pipeline.mjs run-eligible $Sku --tickets $Tickets --limit 1 --execute
node.exe .\scripts\production-pipeline.mjs reconcile $Sku
```

For Issue #4 automatic base-SKU processing, enable the separately [authorized Shopify writer policy](sku-processing.md) only after a successful supervised live SKU update for that shop and installation. Keep the shop-wide Hextom hold verified continuously from export through the base-SKU readback. Each SKU request updates all variants together with `allowPartialUpdates: false` and changes only the SKU field. A missing response takes the reconciliation path. A later read of partial, unexpected or published state stays held. The worker issues no second mutation for an existing claim.

## Finish, pause and recover

After Hextom completes, the worker checks the exact approved variant IDs, Shopify option positions, `ColumnH-Color-Size`, removal of `adjust`, and zero live or staged publications. Run the read-only-provider command to obtain the `completionDigest`. If the owner authorizes Column I, add `completionApproval` to the row ticket with `owner`, `evidence`, the exact `digest` and `expiresAt` in Unix milliseconds. Set `TEES4_MASTER_INPUT_COMPLETION_WRITE_ENABLED=true` only for that separately authorized operator session. A completion claim is durable. If the readback is uncertain, inspect H:K and rerun a read-only-provider verification. The worker will only record completion when it sees the matching row and `Yes`, and preserves the existing claim when it cannot establish the outcome.

```powershell
node.exe .\scripts\production-pipeline.mjs pause
node.exe .\scripts\production-pipeline.mjs status
node.exe .\scripts\production-pipeline.mjs resume
node.exe .\scripts\production-pipeline.mjs reconcile $Sku
node.exe .\scripts\production-pipeline.mjs fail-report
```

Pause blocks new sends by this runner and preserves checkpoints. Wait for an in-flight request and inspect its journal. After an interrupted process, use `resume --stopped-evidence '<reference>'` only after confirming the previous dispatcher is stopped. This clears the runner lock and preserves provider claims. An uncertain batch or upload requires the existing recovery proof via `reconcile <sku> --proof <file>`. Never remove a claim or create a replacement batch to work around an unknown outcome. Independent held rows appear in the failure report while other rows continue. Use ordinary manual controls to keep other dashboard users from editing the batch, releasing Hextom, or moving the physical sheet row while an authorized dispatch is in progress.
