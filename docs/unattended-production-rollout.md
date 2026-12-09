# Unattended product rollout

The December 9 supervised Christmas Kittens Adult Hoodie pilot reached
`AWAITING_HEXTOM`. Shopify product `10504471642403`, Mockupify batch
`6156`, design `70333`, and export `20216` already exist. The supervised
SKU dispatch independently read back all 18 variants at base SKU
`7216454957-320`. Final Hextom completion is still unverified. Preserve the existing journal and product.

## Capability and rollout status

| Stage | Current status | Required before unattended activation |
|---|---|---|
| Master Input discovery | Existing read-only queue for eligible rows and blockers | Apply the live identity, source, and duplicate checks to every new candidate |
| Drive discovery, print PNG, and verified receipt | Existing independent artwork workflow with approval, pinned source version and create-only recovery | Reuse verified receipts; automate intake only for eligible, unambiguous sources under separately authorized artwork rules |
| Mockupify admission | Standing Phase C can prepare and register newly eligible rows under an approved template policy | Verify one new live target with current independent provider evidence |
| Batch, design, export, and Shopify readback | Live pilot verified; both policy versions advance finalized journals | Verify a new supervised target and fresh provider observations; reconcile uncertain claims before any further operation |
| Binding and SKU update | Pilot used the supervised binding and SKU path. The exact-target cycle can now reuse the verified export handoff and existing automatic SKU claim and writer | Configure the dedicated writer's approved installation and a continuous independently verified shop hold before export |
| Hextom | Read-only verification with exact final SKUs, preserved handoff metadata and zero publications | Verify the pilot and establish operational hold and release evidence; the scheduled time and local JSON alone are insufficient |
| Pending Integrations and Master Input | After final Shopify and Hextom readback, the worker verifies the tracking record before updating the configured completion headers | Authorize the Sheets writer separately. TeeInBlue and Flash Transfers remain pending in the tracker |
| Windows runner | Existing task installer has a disabled Phase C mode with overlap protection and an execution ceiling | Verify the actual account, renewable credentials, local ACLs, builds, SQLite backup and restart behavior on PRINTHOST |

## Read-only pilot and policy checks

Use the existing PRINTHOST pilot checkout and its already authenticated
settings. Build the reviewed revision with Node.js 24, `npm.cmd ci`,
and `npm.cmd run build`. Use the authoritative journal and existing queue.
Keep the unattended and Column I write flags disabled.

```powershell
$Root = Join-Path $env:LOCALAPPDATA 'Tees4-Production-Worker'
$Review = Join-Path $Root 'phase-c-isolated-discovery'
Set-Location -LiteralPath (Join-Path $Root 'shopify-pilot-50d6363')
$env:TEES4_DATABASE = Join-Path $Review 'registration-worker.sqlite'
$env:TEES4_PRODUCTION_QUEUE_DATABASE = Join-Path $Review 'christmas-kittens-queue.sqlite'
$env:TEES4_ARTWORK_UPLOAD_JOURNAL = Join-Path $Review 'artwork-upload-handoff-copy.sqlite'
$env:TEES4_PIPELINE_UNATTENDED_ENABLED = 'false'
$env:TEES4_MASTER_INPUT_COMPLETION_WRITE_ENABLED = 'false'
node.exe .\scripts\production-pipeline.mjs verify-completion 7216454957-320
node.exe .\scripts\production-pipeline.mjs status
```

The first command reads the pinned source, exact Mockupify export and
Shopify Product GID, and durable SKU evidence. Its `VERIFIED_COMPLETE`
status is scoped to Shopify SKUs. It does not update the sheet, release
Hextom or publish. `AWAITING_HEXTOM` remains a safe waiting state.
If the hold expired before an ambiguous write was reconciled, use the
existing supervised evidence and recovery path.

## Standing authorization for the bounded Phase C cycle

Use the existing [exact-target Phase C policy schema](production-mockupify-dispatch.md#policy-gated-follow-up-cycles).
Bind the policy to the existing shop GID `gid://shopify/Shop/76973965603`
and pilot export `20216` and Shopify Product GID
`gid://shopify/Product/10504471642403`. Start with one target, an exact
finalized plan digest and a fresh independent observation file. Record
the owner's authorization reference, approval time and expiry. The worker
limits policy validity to seven days. Presence in the Master Input is
business approval and remains distinct from the technical checks and
bounded authority for each provider operation.

Automatic SKU assignment uses the separate existing
[Shopify writer authorization and Hextom format](sku-processing.md).
On the product worker set both `TEES4_AUTOMATIC_SKU_POLICY_FILE` and
`TEES4_AUTOMATIC_SKU_HEXTOM_FILE` to absolute paths in the protected local
configuration. The SKU policy must be valid when export starts and through
the verification margin. The hold must be continuous from before export
through independent Shopify readback. The worker cannot verify or establish
a pause merely from the absence of scheduled exports. After readback, use
the authorized Hextom release process and verify the final variants via
the read-only command above.

```powershell
$env:TEES4_PHASE_C_POLICY_FILE = Read-Host 'Full path to the reviewed owner policy'
node.exe .\scripts\production-worker-cycle.mjs --phase-c --dry-run
node.exe .\scripts\production-worker-cycle.mjs --phase-c
```

The first command prints arguments offline. The second performs the existing
read-only policy assessment. Execution reports print the current target
and blocker or result to the scheduler log. Inspect final Hextom state with
`verify-completion`, and inspect an ambiguous provider claim with the
existing journal inspector. A later cycle routes an automatic SKU claim
through readback reconciliation without resending it. A manually claimed
SKU write stays on its existing supervised reconciliation path.

## Deployment checklist

1. Verify the prior pilot's final Shopify/Hextom result. Install the reviewed code only in the authorized product runner, using the single authoritative journal and verified backups.
2. Prepare one new supported design under supervision. Verify source, Drive receipt, exact planned template/matrix, duplicate coverage, authorized publication state and separate Shopify writer scope before approving writes.
3. Verify one bounded automatic target and two repeat cycles against the same journals. Confirm no duplicate operations and reconcile any uncertain attempt.
4. Only after owner approval, configure the existing product task with `install-production-worker-task.ps1 -PhaseC -Execute` and the established task name. The installer registers it disabled, with a 15-minute interval by default and overlapping launches ignored. Verify the task identity, stored environment, and dry-run. Keep it disabled until the controlled live automation test passes and the owner authorizes activation. Keep the artwork scheduler separate.
5. To stop new writes, disable the existing product task and disable or remove the owner policy. Do not clear journals. Check that the original dispatcher has exited before using the existing stopped-worker recovery procedure.
6. Monitor `%LOCALAPPDATA%\Tees4-Production-Worker\logs\cycle-YYYY-MM-DD.log`, Task Scheduler's last result and next run, and the journal. A start without completion requires inspection of the current stage and SQLite claim, followed by reconciliation when a write may have reached its provider.

The scheduler and standing policies were not activated as part of this code
change. No new live product or downstream receipt was observed.

## Standing admission for new rows

Policy schema version 2 is the opt-in route for new Master Input rows. Use
the existing isolated product journal, artwork handoff journal, and discovery
queue. A fresh successful complete Shopify scan is required for each new
admission. The cycle prioritizes its existing journal and advances one
product at a time. Protected rows and the Christmas Kittens pilot are
excluded. A row with an existing or ambiguous operation remains held.

The owner policy file uses this schema. Replace the placeholders with
approved values from the same shop. Keep it outside Git.

```json
{
  "schemaVersion": 2,
  "enabled": false,
  "owner": "<approving owner>",
  "evidence": "<standing grant reference>",
  "shopId": "<authorized Shopify Shop GID>",
  "shopDomain": "<authorized myshopify.com domain>",
  "spreadsheetId": "<Master Input spreadsheet ID>",
  "observation": "<absolute path to the independent shop observation>",
  "approvedAt": 0,
  "expiresAt": 0,
  "maxProducts": 1,
  "templates": [
    { "id": 10681, "garment": "Adult Sweatshirt", "price": "<approved retail>", "metadataDigest": "<reviewed SHA-256>" }
  ]
}
```

Times are Unix milliseconds and the grant lasts no more than seven days.
The 1–3 product limit counts journaled admissions across restarts and
renewals of an otherwise unchanged grant. Use
`npm.cmd run worker -- mockupify-template-review 10681` and review
`standingMetadata` before approving an exact template digest. A template
needs a provider-returned empty description and unique verified tags
including `adjust`. Unknown provider metadata, price mismatches, or an
ambiguous source are holds, including when catalog prices happen to match a
different product.

The standing observation uses the supervised evidence fields `shopId`,
`shopDomain`, `observedAt`, `connectionEvidence`,
`exclusiveBatchControlEvidence`, `publication`, and `hextom`. Confirm the
reserved batch namespace is under exclusive control. The worker derives
the batch and design IDs from the journal and verifies membership through
the provider. The underlying independent observation supplies the account,
zero-publication behavior, and Hextom hold. A local policy never fabricates
those facts. Keep the existing SKU-writer authorization and shop hold files
configured separately.

Before activation, use the following in the existing authenticated product
worker session after a read-only discovery scan.

```powershell
$env:TEES4_PIPELINE_UNATTENDED_ENABLED = 'false'
$env:TEES4_MASTER_INPUT_COMPLETION_WRITE_ENABLED = 'false'
$env:TEES4_PHASE_C_GENERAL_ADMISSION = 'true'
node.exe .\scripts\production-worker-cycle.mjs --phase-c
```

For the later authorized execution, use the configured artwork scope and
supplier-color crosswalk and leave the per-row manifests unset. Artwork
delivery uses the existing source authorization, protected create-only
Drive credential and upload flag. A verified existing PNG can be reused.
The generated indexed mockup pins its source revision, source version,
production receipt, and candidate checksum in the journal.

After preparation and registration, runs continue from the durable journal
through batch, design, export, disputed-write reconciliation, SKU handoff,
and Hextom readback. The existing status command shows attempted rows and
their latest issue. With the separate completion-write flag enabled under
an approved cycle, the worker records Pending Integrations and then updates
the recognized completion cells. TeeInBlue and Flash Transfers remain pending.
Publication requires separate authorization.


## Complete a source row and preserve the backlog

The Pending Integrations worksheet uses one row per Artwork SKU and Product
SKU pair. It keeps the verified source and Shopify identities, artwork
Drive file and checksum where recorded, designer credit, completion date,
and independent downstream statuses. After Hextom verification, the worker
writes Shopify `Yes` and initializes each deferred service to `Pending`.
An existing service status, date, or note is preserved. The worker writes
and reads back the tracking row, records that evidence in SQLite, then
writes and reads back Master Input completion fields. Existing explicitly
named Shopify completion headers are supported. On the current Master Input
the only completion header for this workflow is `Tees-4 Completed`.
Keep the Master Input row and tracking tab stable during writeback.
Filter or archive the source only after verified writeback. The journal
and tracking record remain available after archival.

For supervised completion, run the verifier below. When it reports final
Shopify SKU completion, use its exact `digest` in an owner approval file
with `owner`, `evidence`, `digest`, and `expiresAt` in Unix milliseconds.
For exact-target and standing cycles, use the existing reviewed policy
and separate completion-write flag instead of a per-row approval.

```powershell
node.exe .\scripts\production-pipeline.mjs verify-completion 7216454957-320
# Only after final Hextom verification and exact owner approval
$env:TEES4_MASTER_INPUT_COMPLETION_WRITE_ENABLED = 'true'
node.exe .\scripts\production-pipeline.mjs complete 7216454957-320 --completion-approval $CompletionApproval
Remove-Item Env:TEES4_MASTER_INPUT_COMPLETION_WRITE_ENABLED
```

An uncertain write is checked by readback. A later authorized run resumes
from the journal and the existing tracking relationship. If identity,
headers, or the tracking record conflict, review the blocker before
archiving. The worker never removes source rows or contacts the deferred
services.

## Review one exact standing candidate

The non-executing v2 cycle can be scoped to one SKU. From the existing
authenticated PRINTHOST checkout and its isolated SQLite paths, use a
reviewed v2 policy file and the existing approved artwork configuration
and supplier crosswalk. Set the same candidate for every monitored cycle.
If another journal owns the cycle, the exact selector holds instead of
advancing that product.

```powershell
$env:TEES4_PIPELINE_UNATTENDED_ENABLED = 'false'
$env:TEES4_PHASE_C_GENERAL_ADMISSION = 'true'
$env:TEES4_PHASE_C_CANDIDATE = '7447331645-320'
node.exe .\scripts\production-pipeline.mjs verify-completion 7216454957-320
node.exe .\dist\src\cli.js mockupify-template-review 10681
node.exe .\dist\src\cli.js production-discover --summary
node.exe .\scripts\production-worker-cycle.mjs --phase-c
```

The discovery command refreshes the existing local queue using provider
reads. The last command reads that queue and the current provider
catalog. It reports the exact source digest, template digest, mapped
color IDs, prices, size matrix, and stable Mockupify batch and design
identities. With a current verified production-artwork receipt and its
exact original source pin, it also runs the full Phase C plan and
duplicate checks and reports the plan digest. The preview keeps the
mockup bytes in memory. A missing receipt or source pin returns
`PHASE_C_ARTWORK_RECEIPT_REQUIRED`; a planning digest is never issued
for an unverified production image.

For an approved monitored write, retain the exact candidate and use the
single bounded invocation `production-worker-cycle.mjs --phase-c --execute`.
Use a grant with `maxProducts: 1`, current independent shop and Hextom
evidence, verified SQLite durability, and the approved provider
credentials. Confirm approved artwork delivery or a verified existing
receipt, the exact supplier crosswalk, authorized retail, complete fresh
Shopify duplicate coverage, and the current publication policy. Enable
only the write switches expressly approved for that session. The daily
4:15–10:00 PM America/Chicago window blocks artwork generation and uploads,
Mockupify batch creation, design uploads and exports, and Shopify SKU writes.
Exports also require the configured safety margin before cutoff. If the batch, design or export
outcome is ambiguous, inspect the same journal and reconcile instead of
restarting the operation. When the Shopify handoff and final SKU readback
succeed, use the tracked completion procedure, then make two observed
repeat cycles and confirm all provider IDs and the tracking key are stable.
