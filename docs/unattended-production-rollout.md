# Unattended product rollout

For current PRINTHOST activation, use [continuous creation from Master Input](#continuous-creation-from-master-input).
The supervised and replacement-pilot procedures below remain available for their own journals.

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

## Set up the disabled Festive standing policy on PRINTHOST

From the reviewed checkout, as the existing worker account, confirm that
`%LOCALAPPDATA%\Tees4-Production-Worker\phase-c-isolated-discovery` is the
existing access-controlled review directory. Use the prepared Node 24
build and the existing reader credentials. Create the two local JSON
files without overwriting any existing evidence:

```powershell
.\scripts\setup-festive-phase-c-policy.ps1 -Mode Draft
node.exe .\dist\src\cli.js mockupify-template-review 10681
```

The script creates `festive-phase-c-admission-v2.json` with `enabled: false`
and `festive-phase-c-shop-observation.json` in that directory. It fills the
verified shop GID `gid://shopify/Shop/76973965603`, domain
`64c645.myshopify.com`, and Design Input Master spreadsheet ID
`1UxdIY03ICu5t2G0fEo0nor6-giAEF4xdMuNEvYN_JMM`. It scopes the draft to
one admission and template `10681` for `Adult Sweatshirt`. The
`production-mockupify-standing-policy.ts` module covers the separately
approved image-preparation method. The admission parser is
`src/production-admission-policy.ts`.

Fill the null values only from the following actual records. Keep
`enabled: false` in the stored policy and save both files as UTF-8 without
a BOM.

| File | Evidence to enter |
| --- | --- |
| Admission policy | Owner's name and documented standing authorization reference. Enter its actual `approvedAt` and `expiresAt` as Unix milliseconds. Approval must be at or before now and expiry in the future, at most seven days from approval. |
| Policy template entry | The Festive standing retail approved by the owner as a decimal string and the owner-reviewed `standingMetadata.digest` from a current authenticated template review. `33.99` was observed for the candidate colors. Prior pilot pricing approval does not authorize Festive. All selected live colors must match the approved price. |
| Shop observation | Exact shop identity, actual `observedAt` in Unix milliseconds, and independent evidence references for the Mockupify account connection and exclusive control of the batch namespace. |
| Observation `publication` | Actual `verifiedAt` and independent evidence for zero live and zero staged publications on the export route. Enter both publication counts as numeric zero only when verified. |
| Observation `hextom` | Actual `verifiedAt` and `holdUntil`, reviewer and evidence reference. Set `paused`, `noPendingWork`, and `noInFlightWork` to true only after independently verifying each fact. Observations must be current within 30 minutes, with more than 60 minutes left in the hold for this preflight. |

The live Mockupify review must return exactly one installed, non-library
`10681` Hoodie / Unisex Hoodie. The authenticated list and detail endpoints
both use the OpenAPI `Product` schema, which exposes `id`, `title`, `type`,
`library` and `colors`. The verified detail response for `10681` contained
those five fields. The direct `standingMetadata` digest requires an
explicitly empty description and unique declared tags including `adjust`.
When those fields are absent, the command reports the gaps and the
independent `catalogDigest` for use in the reusable evidence record below.
Leave the saved draft disabled.
[Authenticated API schema](https://mockupify.io/api/schema/) ·
[Template detail](https://mockupify.io/api/products/10681/)

### Install reusable standing evidence for Hoodie 10681

The owner approved the following template evidence for shop
`gid://shopify/Shop/76973965603` and the `Adult Sweatshirt` mapping.
The authenticated Mockupify edit page showed an empty description and
the exact tags `readytobuy`, `Adult`, `hoodie`, `320`, and `adjust`.
Finished export `20216` links batch `6156`, design `70333`, and template
`10681` to Shopify product `gid://shopify/Product/10504471642403`.
The worker verifies that linkage again and uses the original independent
Shopify snapshot in the existing journal. It checks the exact union of
template and uploaded design tags, the design title followed by
`Hoodie`, the design description including the designer credit, and zero
live or staged channel publications.
[Template settings](https://mockupify.io/dashboard/products/10681/edit/) ·
[Verified pilot output](christmas-kittens-pilot-execution.md#reconcile-the-existing-adult-hoodie-export)

On PRINTHOST fast-forward the existing PR #19 checkout to the reviewed
commit and run `npm.cmd run build` with Node 24. Keep the existing disabled
Festive draft, observation and SQLite journal. The following creates only
the new evidence file and prints the current installed catalog fingerprint:

```powershell
.\scripts\setup-festive-phase-c-policy.ps1 -Mode Evidence
$Review = Join-Path $env:LOCALAPPDATA 'Tees4-Production-Worker\phase-c-isolated-discovery'
$Evidence = Join-Path $Review 'hoodie-10681-template-evidence-v1.json'
$env:TEES4_DATABASE = Join-Path $Review 'registration-worker.sqlite'
node.exe .\dist\src\cli.js mockupify-template-review 10681
```

The version 1 file contains the approved template facts and reference
IDs. Enter the authenticated output's `catalogDigest`, the actual
standing grant's `approvedAt` as `grantApprovedAt`, and the actual
dashboard observation time and owner review identity, authorization
reference, review time and expiry. Times are Unix milliseconds. Capture
the dashboard settings at or after the grant approval time, with review
at or after that observation. Set the evidence expiry within seven days
of the observation and at or before grant expiry. The owner must review
the exact live catalog fingerprint along with the dashboard settings.
No approval, timestamp or digest is filled by the draft command.

Validate the completed file with the authenticated readers and existing
journal:

```powershell
node.exe .\dist\src\cli.js production-mockupify-template-evidence $Evidence
```

In the existing disabled Festive v2 policy, set template `10681`'s
`metadataEvidence` to the absolute `$Evidence` path and
`metadataDigest` to the verified command's output. Retain the separately
approved Festive retail and the independent shop observation. Keep
`enabled: false`. Run the existing `-Mode Assess` command below.

A provider response with missing description or tags can use the reviewed
record. Explicit contradictory or malformed values, a changed catalog
fingerprint, invalid reference, unapproved mapping, or expired record
blocks the cycle. If dashboard-only settings change, withdraw and refresh
the record since the API cannot independently detect omitted fields.
Refresh and reapprove the record on standing grant renewal. A refresh
under the same otherwise unchanged grant preserves its journal ownership
and admission count. A changed projection cannot rewrite a finalized
journal plan. The worker records the evidence digest and source when it
records provider review. Color, price, size, artwork, duplicate, SKU,
Hextom and publication checks remain in force. The helper uses a temporary
enabled copy exclusively for non-executing assessment.

Use the existing reviewed `TEES4_PRODUCTION_ARTWORK_CONFIG` with the
authorized original and finished folders, `Adult Sweatshirt` mapped to
`Adult`, and an approved original source. Use the existing
`TEES4_PHASE_C_COLOR_MAPPINGS` v1 crosswalk with independent, approved entries
for template `10681` and exact string codes `11` and `00`. The existing
artwork handoff SQLite file must contain the verified Adult production
receipt and original file ID, Drive version, revision and SHA-256 for
`7447331645`. The three isolated SQLite paths are the same as in
[the pilot checks](#read-only-pilot-and-policy-checks).

### Finish the Festive artwork handoff

The historical fingerprint for Artwork SKU `7447331645` corresponds to Drive
version 2. The current fingerprint corresponds to version 4 with the same
file ID, head revision and SHA-256. The Artwork Production Ledger confirms
`test test` for both the Adult and Youth artwork identities. The standing
artwork worker may reconcile an unpinned historical observation when it can
reproduce its hash with the same freshly verified file, revision and PNG
bytes at an earlier Drive version. It rechecks the explicit Master Input
references and matching designer credit for all linked rows, then records
the fingerprint change and the exact standing pin in one journal transaction.
Changed bytes, changed revisions and existing version-bound approvals still
require their existing review paths.

With the artwork scheduler paused and idle, use the built checkout, current
read and Drive writer credentials, and the isolated registry and discovery
paths above. Point `TEES4_ARTWORK_UPLOAD_JOURNAL` at the authoritative journal
used by the existing artwork worker. The first command previews the exact SKU.
Expect `READY` or `REUSED` for the Adult PNG and a version-only rebaseline
in the report if that journal still has the old fingerprint.

```powershell
$profile = Import-Clixml -LiteralPath (Join-Path $Root 'artwork-scheduler/profile.clixml')
$env:TEES4_ARTWORK_UPLOAD_JOURNAL = $profile.Environment['TEES4_ARTWORK_UPLOAD_JOURNAL']
$env:TEES4_ARTWORK_DRIVE_UPLOAD_ENABLED = 'false'
node.exe .\dist\src\cli.js production-artwork-run --artwork-sku 7447331645
```

After confirming the result, run the same SKU once with the create-only Drive
writer during the production window. Require an `UPLOADED` or `REUSED` result
with the verified file ID. If the create outcome is uncertain, reconcile on
the authoritative journal before taking another snapshot.

```powershell
try {
    $env:TEES4_ARTWORK_DRIVE_UPLOAD_ENABLED = 'true'
    node.exe .\dist\src\cli.js production-artwork-run --artwork-sku 7447331645 --upload
    if ($LASTEXITCODE -ne 0) { throw 'Artwork run failed. Inspect its journal before retrying.' }
} finally {
    $env:TEES4_ARTWORK_DRIVE_UPLOAD_ENABLED = 'false'
}
```

After a verified receipt, use SQLite's backup API to make a new standalone
snapshot for Phase C. Keep the previous evidence copy in place.

```powershell
$snapshot = Join-Path $Review ("festive-artwork-handoff-{0}.sqlite" -f [guid]::NewGuid())
@'
import { backup, DatabaseSync } from 'node:sqlite';
const source = new DatabaseSync(process.argv[2], { readOnly: true });
try { await backup(source, process.argv[3]); } finally { source.close(); }
'@ | node.exe --input-type=module - $env:TEES4_ARTWORK_UPLOAD_JOURNAL $snapshot
if ($LASTEXITCODE -ne 0) { throw 'Artwork journal snapshot failed.' }
$env:TEES4_ARTWORK_UPLOAD_JOURNAL = $snapshot
```

Use this snapshot with the built worker and existing artwork and color
mapping environment settings. The direct preview can verify the candidate
while the live observation is on hold. Require `executionAuthorized: false`,
`variantCount: 18`, and a non-null `planDigest`.

```powershell
$policy = Get-Content -LiteralPath (Join-Path $Review 'festive-phase-c-admission-v2.json') -Raw | ConvertFrom-Json
$temp = Join-Path $Review ("festive-preview-{0}.json" -f [guid]::NewGuid())
try {
    $policy.enabled = $true
    [IO.File]::WriteAllText($temp, ($policy | ConvertTo-Json -Depth 12), [Text.UTF8Encoding]::new($false))
    node.exe .\dist\src\cli.js production-mockupify-authorized-cycle --admit `
        --policy $temp --candidate 7447331645-320 `
        --config $env:TEES4_PRODUCTION_ARTWORK_CONFIG `
        --color-mappings $env:TEES4_PHASE_C_COLOR_MAPPINGS
} finally {
    Remove-Item -LiteralPath $temp -ErrorAction SilentlyContinue
}
```

If the isolated discovery scan is stale, refresh that queue using provider
reads. This refresh writes only the local discovery SQLite file.

```powershell
$Review = Join-Path $env:LOCALAPPDATA 'Tees4-Production-Worker\phase-c-isolated-discovery'
$env:TEES4_DATABASE = Join-Path $Review 'registration-worker.sqlite'
$env:TEES4_PRODUCTION_QUEUE_DATABASE = Join-Path $Review 'christmas-kittens-queue.sqlite'
node.exe .\dist\src\cli.js production-discover --summary
```

After the actual grant and independent evidence are in place, run:

```powershell
.\scripts\setup-festive-phase-c-policy.ps1 -Mode Assess `
    -ArtworkConfig $env:TEES4_PRODUCTION_ARTWORK_CONFIG `
    -ColorMappings $env:TEES4_PHASE_C_COLOR_MAPPINGS
```

The helper checks the deployed parser, observation, artwork configuration
and color crosswalk, then validates the approved reusable evidence against fresh provider reads
and the reference journal, or compares the direct authenticated metadata digest. The runner requires `enabled: true` even for reading.
The helper therefore sets it only in a temporary copy, sets
`TEES4_PHASE_C_POLICY_FILE` for that call, and runs the argument preview and
candidate assessment without `--execute`. It scopes the assessment to
`7447331645-320` and removes the copy and setting afterward. The stored
policy stays disabled. The helper leaves unattended, completion, and
artwork upload flags false and never touches the scheduler. If PowerShell
is forcibly stopped, remove any leftover `festive-phase-c-preview-*.json`
from the protected directory before another session.

Read the resulting candidate `issue`, `variantCount`, and `planDigest`.
Require 18 exact verified variants and a non-null plan digest before
reviewing any activation. A successful assessment itself authorizes no
production writes.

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

## Festive single-product pilot and Hextom hold

For Festive dispatch, use the [one-time replacement pilot procedure](#one-time-festive-replacement-pilot).
The prior-pilot check and standing-cycle example below describe the original
route. The Hextom pause and restoration steps still apply to the replacement.

The Festive preview reported SKU `7447331645-320`, template `10681`,
18 variants, Drive original `11QE5HiFd_Jtw_01gpO-BF6sP7jpf_OeM`, and
plan digest `3a6d7c098352889d4274361c7b0e4d193c67a3fdebe8fd324d5b281eeb6bc019`.
Keep the scheduled task disabled and use the existing authoritative SQLite
files. From the reviewed PR #19 checkout on PRINTHOST, build and check the
prior pilot using authenticated read credentials:

```powershell
npm.cmd run build
$Review = Join-Path $env:LOCALAPPDATA 'Tees4-Production-Worker\phase-c-isolated-discovery'
$env:TEES4_DATABASE = Join-Path $Review 'registration-worker.sqlite'
$env:TEES4_PRODUCTION_QUEUE_DATABASE = Join-Path $Review 'christmas-kittens-queue.sqlite'
$env:TEES4_ARTWORK_UPLOAD_JOURNAL = Join-Path $Review 'artwork-upload-handoff-copy.sqlite'
$env:TEES4_PIPELINE_UNATTENDED_ENABLED = 'false'
$env:TEES4_ARTWORK_DRIVE_UPLOAD_ENABLED = 'false'
$env:TEES4_MASTER_INPUT_COMPLETION_WRITE_ENABLED = 'false'
node.exe .\scripts\production-pipeline.mjs verify-prior-pilot
```

Require `VERIFIED_HISTORICAL_COMPLETION` and `verifiedVariants: 18`.
This check is confined to Christmas Kittens, export `20216`, batch `6156`,
design `70333` and Shopify product `10504471642403`. It checks the settled
export claims and the authenticated Mockupify result, the separate supervised
SKU write journal, and an independent stable read of all 18 final SKUs.
It also requires the original `pending_integrations_readback` event and its
matching `trackedCompletion.verificationDigest`. That digest was written
only after the strict completion verifier checked the final Hextom matrix
and zero live or staged publications. If Shopify gives a publication
timestamp, it must follow that verification. The earlier export snapshot,
base-SKU readback, today's publication state, a current Pending Integrations
row or a manually recorded completion are insufficient on their own.
If the check holds, inspect the original isolated SQLite and verified backups
read-only for the actual event and receipt. Preserve the originals. If they
are absent or the digest no longer agrees, stop for evidence review. Never
backfill the event, synthesize a digest, or change Christmas Kittens.

### Pause and verify Hextom before any live cycle

1. Obtain owner authorization for the exact Festive pilot and the Hextom changes.
   In the installed Hextom account for `64c645.myshopify.com`, capture the task
   IDs, exact filters, schedules, configured timezone, status and next runs
   for the publication task (`Active` plus exact tag `adjust`), the SKU
   transformation and any separate `adjust` removal task. Check for other
   tasks or integrations that can publish or mutate this product. Save the
   original settings and history privately. A schedule is insufficient evidence.
2. Use Hextom's supported pause or disable action on the publication rule and
   applicable SKU/tag tasks. Confirm the task state again after reloading, then
   check activity and queue views for scheduled or queued runs and running jobs.
   Verify no pending or in-flight work can affect the pilot. If the installed
   UI cannot verify this, obtain confirmation from Hextom support before
   proceeding. Keep the hold continuous from before export through the complete
   Shopify base-SKU readback. Keep the publication rule paused through final
   Hextom verification. Stop if any relevant rule or queue status is uncertain.
3. Record the independent Hextom observation with the actual verifier, evidence
   reference and Unix-millisecond timestamps in the protected standing
   observation file and the automatic SKU shop-hold file. The standing
   observation needs fresh account connection, exclusive batch control, and
   zero live/staged **output settings for the new export**, plus `hextom` fields
   `verifiedAt`, `holdUntil`, `evidence`, `verifiedBy`, `paused: true`,
   `noPendingWork: true` and `noInFlightWork: true`. Its hold must cover more
   than the configured export margin at dispatch. The separate shop-hold file
   uses `shopId`, `heldSince`, `verifiedAt`, `holdUntil`, `source`, `verifiedBy`
   and the same three booleans. Its observation interval is at most 15 minutes.
   Refresh it from the provider while continuously held and retain the original
   `heldSince`. If the hold breaks, withdraw the evidence and stop. Reconcile
   any claimed operation before considering another send.
4. After the history check and independent safety checks pass, rerun the
   `setup-festive-phase-c-policy.ps1 -Mode Assess` preview. Confirm the exact
   SKU, matrix, digest, artwork and complete duplicate scan. Use the reviewed
   enabled v2 grant capped at one product and the separately authorized
   Shopify writer. Set the protected absolute file paths for
   `TEES4_PHASE_C_POLICY_FILE`, `TEES4_AUTOMATIC_SKU_POLICY_FILE`,
   `TEES4_AUTOMATIC_SKU_HEXTOM_FILE`, `TEES4_PRODUCTION_ARTWORK_CONFIG` and
   `TEES4_PHASE_C_COLOR_MAPPINGS` in the monitored shell. Keep artwork uploads
   and sheet writes disabled for the pilot. Set the reviewed export margin
   (at least 60 minutes) and operate outside 4:15 PM–10:00 PM Central.

```powershell
$env:TEES4_PHASE_C_GENERAL_ADMISSION = 'true'
$env:TEES4_PHASE_C_CANDIDATE = '7447331645-320'
# Owner-authorized monitored session only. Leave the Windows task disabled.
$env:TEES4_PIPELINE_UNATTENDED_ENABLED = 'true'
try {
    node.exe .\scripts\production-worker-cycle.mjs --phase-c --execute
} finally {
    $env:TEES4_PIPELINE_UNATTENDED_ENABLED = 'false'
}
```

Review the result after each bounded invocation. Repeat only against the
same journal as each stage is independently confirmed. An uncertain write
requires reconciliation, and an unexpected publication requires a hold.

### Release SKU processing and restore Hextom

1. After the exact Festive product GID shows `AWAITING_HEXTOM` with 18 base
   SKU confirmations and zero live or staged publications, stop live cycles.
   With owner authorization, release only SKU processing for that product while
   the publication rule stays paused. Use a supported product-specific scope
   that demonstrably excludes Christmas Kittens and other products. If the
   installed task cannot be restricted safely, leave it paused and obtain
   an owner-reviewed scoped route from Hextom. Verify the intended transform
   and its output before permitting a separately scoped `adjust` removal task.
2. Verify the final 18 `ProductSKU-Color-Size` values, exact original variant
   GIDs, absence of lowercase `adjust`, and zero live or staged publications:

```powershell
node.exe .\scripts\production-pipeline.mjs verify-completion 7447331645-320
```

3. Before restoring any rule, compare its exact settings and scope with the
   saved configuration. Check for catch-up, pending or running work and confirm
   neither pilot can be affected by restoration. Restore only under owner
   authorization, verify the resulting settings and next run, and repeat the
   Festive read-only publication and SKU check. If you cannot establish those
   conditions, leave the affected rule paused. Publication of Festive remains
   separate. Use the existing tracked Pending Integrations and Master Input
   completion route only with its separate authorization.

## One-time Festive replacement pilot

PRINTHOST's inspected worker databases and registration backups lack the
Christmas Kittens `pending_integrations_readback` event. Preserve that
product and its existing journals. The procedure below requires separate
owner authorization and uses only Festive SKU `7447331645-320`, template
`10681`, retail `$33.99`, and the existing 18-variant plan and Drive receipt.
Keep the Windows task disabled. Use a manual PRINTHOST shell on the reviewed
PR #19 checkout and retain the same isolated worker, artwork and queue files.

### Prepare and authorize

1. Build with Node 24 and `npm.cmd run build`. Use the existing approved
   artwork configuration, color mappings, shop observation and v2 policy
   (one slot, one template). Set the absolute paths to the independently
   approved Shopify SKU policy and current Hextom shop-hold file. The SKU
   policy still requires the existing supervised live SKU write/readback
   for the authorized writer installation. It does not require the missing
   Christmas Kittens final Hextom receipt.
2. With authenticated read credentials, refresh discovery if needed, then
   run the isolated preview. Capture `planDigest` and `recoveryDatabase` from
   the result for `7447331645-320`, along with `variantCount: 18` and
   `executionAuthorized: false`. The approved digest includes the discovery
   run. If discovery changes or expires before registration, refresh, rerun
   the preview and get approval for that new digest. Never copy a SQLite
   backup over the authorized worker file to re-run this pilot.

```powershell
.\scripts\setup-festive-phase-c-policy.ps1 -Mode Assess `
    -ArtworkConfig $env:TEES4_PRODUCTION_ARTWORK_CONFIG `
    -ColorMappings $env:TEES4_PHASE_C_COLOR_MAPPINGS
```

3. Independently verify the installed Mockupify connection, exclusive batch
   control, current approved catalog and retail, complete Shopify duplicate
   coverage, and zero live or staged publications for **new exports**.
   Follow [the Hextom pause instructions](#pause-and-verify-hextom-before-any-live-cycle)
   for the actual hold, empty pending and running queues, and both protected
   observation files. Use a continuous hold beginning before local
   registration, and retain the actual `heldSince` during refreshes.
   Recheck the shop hold between invocations and retain the publication pause
   through final SKU verification. Choose a hold and approval expiry with
   enough time for all steps and the configured export margin. If evidence
   expires or the hold breaks, stop and inspect any existing claims.
4. Under explicit owner approval, save the following in the protected review
   directory as `festive-replacement-authorization.json`, substituting only
   exact observed or approved values. `approvedAt` and `expiresAt` are Unix
   milliseconds inside the existing v2 policy interval. Save as UTF-8.

```json
{
  "schemaVersion": 1,
  "scope": "festive_replacement_pilot",
  "productSku": "7447331645-320",
  "planDigest": "<exact planDigest from assessment>",
  "database": "<exact recoveryDatabase from the same assessment>",
  "approvedBy": "<owner as named in the v2 policy>",
  "evidence": "<record of the owner's separate exact-SKU approval>",
  "approvedAt": 0,
  "expiresAt": 0
}
```

### Run and resume the exact SKU

Make an owner-approved enabled copy of the existing v2 policy in the protected
review directory named `festive-replacement-policy-v2.json`. Retain its
reviewed grant, template, retail and observation settings. Keep the original
draft disabled. Configure `TEES4_AUTOMATIC_SKU_POLICY_FILE` and
`TEES4_AUTOMATIC_SKU_HEXTOM_FILE` to the absolute protected paths from the
verification above, and set `TEES4_MOCKUPIFY_EXPORT_MARGIN_MINUTES` to the
reviewed value of at least 60. Run outside 4:15 PM–10:00 PM Central, with more
than the export margin remaining before cutoff:

```powershell
$Review = Join-Path $env:LOCALAPPDATA 'Tees4-Production-Worker\phase-c-isolated-discovery'
$env:TEES4_DATABASE = Join-Path $Review 'registration-worker.sqlite'
$env:TEES4_PRODUCTION_QUEUE_DATABASE = Join-Path $Review 'christmas-kittens-queue.sqlite'
$env:TEES4_ARTWORK_UPLOAD_JOURNAL = Join-Path $Review 'artwork-upload-handoff-copy.sqlite'
$env:TEES4_PIPELINE_UNATTENDED_ENABLED = 'false'
$env:TEES4_ARTWORK_DRIVE_UPLOAD_ENABLED = 'false'
$env:TEES4_MASTER_INPUT_COMPLETION_WRITE_ENABLED = 'false'
$Policy = Join-Path $Review 'festive-replacement-policy-v2.json'
$Approval = Join-Path $Review 'festive-replacement-authorization.json'
node.exe .\dist\src\cli.js production-mockupify-authorized-cycle `
    --admit --candidate 7447331645-320 --execute --policy $Policy `
    --festive-recovery $Approval --config $env:TEES4_PRODUCTION_ARTWORK_CONFIG `
    --color-mappings $env:TEES4_PHASE_C_COLOR_MAPPINGS
```

Review each result before repeating the same command. SQLite consumes the
approval atomically at first registration. Later calls with the original
approval advance only that registration. An interrupted or ambiguous send
routes the existing claim to reconciliation. Never replace the authorization,
register again, or retry a claimed POST manually. To stop future advances,
withdraw the approval file and inspect the current journal. A request already
sent must be reconciled. A withdrawn or expired approval cannot authorize
further writes. Retain the journal, approval archive and provider readbacks.

### Verify and finish

Stop the manual write cycles at `AWAITING_HEXTOM`. After separately authorized
and product-scoped Hextom processing, verify the exact final Festive product
readback and keep it unpublished:

```powershell
node.exe .\scripts\production-pipeline.mjs verify-completion 7447331645-320
```

Require `VERIFIED_COMPLETE`, 18 verified variants, and `hextomVerified: true`.
With distinct owner approval of that verification digest, enable only the
completion flag in the monitored shell and run the existing tracked completion
command. It records Pending Integrations and verifies Master Input, creating
new durable proof while Festive remains unpublished. Keep provider publication,
TeeInBlue, Flash Transfers and the scheduler out of this step.

```powershell
$Completion = Join-Path $Review 'festive-completion-approval.json'
$env:TEES4_MASTER_INPUT_COMPLETION_WRITE_ENABLED = 'true'
try {
    node.exe .\scripts\production-pipeline.mjs complete 7447331645-320 --completion-approval $Completion
} finally {
    $env:TEES4_MASTER_INPUT_COMPLETION_WRITE_ENABLED = 'false'
}
```

The completion approval uses `owner`, `evidence`, the independently verified
completion `digest`, and an owner-authorized Unix-millisecond `expiresAt`.
Restore Hextom only under [the reviewed restoration procedure](#release-sku-processing-and-restore-hextom).
Later standing-policy products still require full prior-pilot verification.
Once Festive is tracked as complete, that check may use Festive's own settled
export, supervised journal and independent unpublished final SKU verification.

## Continuous creation from Master Input

Use schema version 3 with `"creationMode": "owner-authorized-window-v1"` to
authorize continuous creation for the existing shop, Master Input, and
approved template and retail rules. The worker advances one bounded cycle at
a time with no lifetime product quota or per-product approval. It also resumes
verified Shopify handoffs and checks final Hextom SKUs. Automatic base SKU
assignment uses the separately authorized Shopify writer and independent
Hextom evidence described below.

### One-time standing authorization

1. On PRINTHOST, use the existing worker checkout, task account, protected
   files and verified SQLite durability receipt. Keep the same registry,
   discovery queue and provider credentials.
2. Review the existing `continuous-phase-c-policy-v3.json`. Set
   `creationMode` to `owner-authorized-window-v1`, record the actual owner
   approval and its Unix-millisecond `approvedAt`, and set `enabled: true`.
   Remove `expiresAt` for a grant that lasts until revoked, or retain an
   explicit future expiry if the owner chose one. Keep the approved shop,
   spreadsheet, garment, template ID, price and metadata digest. The grant's
   identity remains stable for existing v3 journals.
3. Keep the independent Mockupify connection and exclusive batch-control
   evidence. Verify the export route starts with zero live and staged channel
   publications. Save only those observations in the existing observation
   file and remove any legacy `creationIsolation` field. Include `hextom`
   only when the separately authorized base SKU writer has current,
   independently verified provider-side hold evidence. Preserve any historical observations in the existing journal.
   The worker continues to verify Shopify publications on the actual newly
   exported product, including staged publications.
4. The standing grant pins each reviewed template evidence file by digest.
   Template `10681` keeps its verified-export proof and existing pilot-review
   semantics. For the other five templates, use the dashboard authorization
   below. Review new evidence for any changed catalog, metadata, retail, or
   supplier mapping.

The worker starts no unattended provider request or child cycle during the
4:15 PM–10:00 PM America/Chicago window. It stops admitting requests two
minutes before cutoff to leave time for bounded I/O and journal commits.
The configured export margin applies separately. An already-sent export
may finish asynchronously after the worker stops. Its existing claim
must be read back before any retry. The Windows trigger may wake during the
protected window to log a local skip without launching Node.

Hextom stays configured as it is. Its scheduled rules may later select and
publish an otherwise verified product. The time window is scheduling policy,
and does not establish exclusion from these rules. Unexpected live or staged
publication detected during initial readback is recorded in SQLite and
blocks more continuous creation for the shop. Inspect the exact product and
journal before considering any corrective change.

The observation uses this shape. Fill values from actual independent
evidence and use UTC Unix milliseconds for timestamps.

```json
{
  "shopId": "gid://shopify/Shop/76973965603",
  "shopDomain": "64c645.myshopify.com",
  "observedAt": 0,
  "connectionEvidence": "<installed Mockupify account and Shopify connection>",
  "exclusiveBatchControlEvidence": "<exclusive account and batch namespace control>",
  "publication": {
    "verifiedAt": 0,
    "evidence": "<observed zero-channel export route>",
    "livePublications": 0,
    "stagedPublications": 0
  }
}
```

Create `continuous-phase-c-activation.json` in the same protected directory,
using the existing absolute paths. Update the existing file in place after saving its prior settings if it is already present. This file contains settings only. Retain
the credentials already provided to the task's account.

```powershell
$Review = Join-Path $env:LOCALAPPDATA 'Tees4-Production-Worker\phase-c-isolated-discovery'
$Activation = Join-Path $Review 'continuous-phase-c-activation.json'
$ArtworkTaskProfile = Import-Clixml -LiteralPath (Join-Path (Split-Path $Review) 'artwork-scheduler/profile.clixml')
$Settings = [ordered]@{
    policyFile = Join-Path $Review 'continuous-phase-c-policy-v3.json'
    database = Join-Path $Review 'registration-worker.sqlite'
    queueDatabase = Join-Path $Review 'christmas-kittens-queue.sqlite'
    artworkJournal = $ArtworkTaskProfile.Environment['TEES4_ARTWORK_UPLOAD_JOURNAL']
    artworkConfig = $env:TEES4_PRODUCTION_ARTWORK_CONFIG
    colorMappings = $env:TEES4_PHASE_C_COLOR_MAPPINGS
    durabilityBackupDirectory = Read-Host 'Existing directory used for successful SQLite durability verification'
    exportMarginMinutes = 60
}
if (Test-Path -LiteralPath $Activation) {
    $PriorSettings = Get-Content -LiteralPath $Activation -Raw | ConvertFrom-Json
    $PriorSettings.artworkJournal = $Settings.artworkJournal
    $PriorSettings | Add-Member -NotePropertyName durabilityBackupDirectory -NotePropertyValue $Settings.durabilityBackupDirectory -Force
    $Settings = $PriorSettings
}
[IO.File]::WriteAllText($Activation, ($Settings | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
```

Continuous creation reuses the latest verified production receipt and exact
original pin. If the receipt is missing, it checks the full authorized source
folder and uses the existing destination-only artwork writer from the
same-user artwork scheduler profile. The product cycle and artwork task
share the existing artwork mutex. The worker verifies source identity,
revision, checksum, dimensions, attribution, and SKU assignment. It uses the
existing create claim, then records the source pin and verifies the generated
PNG from Drive before registration. `ARTWORK_ORIGINAL_NOT_FOUND` identifies
an absent original. Ambiguous source, version, quality, attribution, uploader
access, and destination conflicts each retain their own hold codes. The cycle
can check up to five candidates and advances at most one new product.
Historical product identity is protected by its exact SKU after rows move.

For normal continuous production, point `automaticSkuPolicyFile` to the
separately authorized Shopify SKU writer policy. Omit the optional
`automaticSkuHextomFile` and the provider observation's `hextom` record.
The export and independently verified base-SKU write must fit within the
same allowed Central time interval. The worker claims the exact SKU request,
rechecks the unchanged unpublished product immediately before sending, and
holds an interrupted or changed handoff for reconciliation. Hextom runs on
its existing schedule. The worker checks the original product and variant
identities, every final SKU, and removal of `adjust`. The initial readback
continues to verify approved template prices and design copy. Final
verification allows the normal downstream price, description, and size
order changes. Legacy supervised routes still use their separate pause
evidence.

Set `"masterInputCompletionWriteEnabled": true` in the protected activation
file only with standing owner approval for completion tracking. The live
launcher uses the same Windows user's existing artwork workload profile for
Google credentials. The workload identity needs Editor access on Design
Input Master. Preview and readiness runs leave writes off. A live cycle
independently verifies final Shopify SKUs, reads back the Pending Integrations
record, then marks and reads back the Master Input completion fields. A
prior Shopify verification without a durable Sheets receipt remains eligible
for writeback when this setting is enabled.

### Verify all six installed templates

Keep the task disabled. The scheduled v3 path requires the following exact
pairs carried by the existing approved mapping. The Master Input spelling for
the long-sleeve garment is `Adult LongSleeve Shirt`.

| Master Input garment | Tultex style | Mockupify template |
|---|---|---|
| Adult Shirt | 202 | `10679` |
| Adult Sweatshirt | 320 | `10681` |
| Women's Shirt | 213 | `10684` |
| Adult LongSleeve Shirt | 202LS | `10683` |
| Youth Shirt | 235 | `10680` |
| Youth Sweatshirt | 320Y | `10682` |

Run the launcher under the existing task account using its installed
credentials and proxy. Use the existing `tees4-verified-tultex-colors-v1.json`
as `colorMappings` in `continuous-phase-c-activation.json`. Point the Hoodie
rule's `metadataEvidence` to the existing `hoodie-10681-template-evidence-v1.json`
and keep its verified metadata digest. The other template rules require their
own verified metadata and owner-approved standing retail. The four recorded
pilot price approvals in the repository apply to those exact product SKUs.

```powershell
$Review = Join-Path $env:LOCALAPPDATA 'Tees4-Production-Worker\phase-c-isolated-discovery'
$Activation = Join-Path $Review 'continuous-phase-c-activation.json'
& powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass `
    -File .\scripts\invoke-production-cycle.ps1 -PhaseC -ActivationFile $Activation -VerifyReadiness
if ($LASTEXITCODE -ne 0) { throw 'Six-template readiness is blocked. Leave the task disabled.' }
```

This read-only verification lists the six catalog identities, live retail
and color names, the supplier codes from the verified crosswalk, and any
evidence blockers. It tries the authenticated detail endpoint when the list
omits description or tags and stops on contradictions. A catalog price or
metadata digest in the report is an observation. Use only prices authorized
for standing production and pin only the independently verified metadata
digest. For the five templates without a verified export, prepare a separate
version 2 dashboard authorization file for each. Capture the installed
Mockupify dashboard's exact title, type, empty description, tag set (including
`adjust`), and zero live and staged publication settings. An independently
named verifier records the observation and its evidence reference. Use the
`catalogDigest` and `supplierColorMappingsDigest` reported for that template.
The standing policy owner approves the exact metadata, retail and crosswalk
before adding the resulting `metadataDigest` to their standing grant. Use
this shape, filling all example values from actual evidence:

```json
{
  "schemaVersion": 2,
  "shopId": "<exact Shopify Shop GID>",
  "shopDomain": "<exact Shopify domain>",
  "templateId": 10679,
  "garment": "Adult Shirt",
  "title": "<installed dashboard title>",
  "type": "<installed dashboard type>",
  "description": "",
  "tags": ["<exact observed tags including adjust>"],
  "titleProjection": "design_title_then_template_title",
  "catalogDigest": "<authenticated catalog SHA-256>",
  "retailPrice": "<owner-approved standing retail>",
  "supplierColorMappingsDigest": "<verified supplier entries SHA-256>",
  "dashboard": {
    "observedAt": 0, "verifiedBy": "<independent verifier>", "reference": "<captured dashboard evidence>",
    "livePublications": 0, "stagedPublications": 0
  },
  "review": {
    "by": "<standing policy owner>", "evidence": "<owner's exact-template approval>", "reviewedAt": 0, "expiresAt": 0
  }
}
```

Dates are Unix milliseconds. The dashboard review must be current and its
expiry must be within seven days of observation and within the standing
grant. The grant's `approvedAt` must be at or after the template review.
Run the following for each completed dashboard file to get the verified
`metadataDigest`. Pin it together with the absolute `metadataEvidence` path
and the exact approved `price` in the existing policy. Keep the Hoodie
version 1 proof in place. Refresh expired dashboard reviews and pin the
new digests before resuming. Leave a rule blocked if evidence is missing.

```powershell
$Settings = Get-Content -LiteralPath $Activation -Raw | ConvertFrom-Json
$env:TEES4_DATABASE = $Settings.database
node.exe .\dist\src\cli.js production-mockupify-template-evidence `
    (Join-Path $Review 'tee-10679-template-evidence-v2.json') --color-mappings $Settings.colorMappings
```

The checker requires at least one currently available verified supplier code
at the approved retail for each template. The worker still checks every
selected code, exact price, and size on each product. An unavailable or
unmapped code blocks that product.

Require `ready: true`, six rows with empty `blockers`, and a verified export
margin of at least 60 minutes. Readiness uses provider GETs and the existing
read-only journal. It does not create products or change task state. A
`MOCKUPIFY_AUTH_FAILED` or other provider error keeps activation blocked.

### Verify SQLite backup and renewal

Set `durabilityBackupDirectory` in the activation file to the existing
directory used by `mockupify-durability-verify`. If readiness reports a
missing or expired receipt, verify it locally with the task disabled before
rerunning readiness:

```powershell
$Settings = Get-Content -LiteralPath $Activation -Raw | ConvertFrom-Json
$env:TEES4_DATABASE = $Settings.database
node.exe .\dist\src\cli.js mockupify-durability-verify $Settings.durabilityBackupDirectory
```

The scheduled cycle uses the same backup, restoration and crash-recovery
checks to renew an intact receipt within two hours of expiry or after expiry.
It uses the existing directory and retains old artifacts. Renewal requires
at least five minutes before cutoff and runs under the existing dispatcher
lock. A failed artifact check or failed renewal blocks provider work and
requires investigation before re-verification. Read-only readiness leaves
the database unchanged and requires a current admitted receipt.

### Update and start the existing task

From the current worker checkout, disable the existing task and confirm the
current run has exited. If needed, identify the exact current `TaskPath` with
`Get-ScheduledTask -TaskName 'Tees4 Production Worker'`. Keep its principal,
trigger and `IgnoreNew` settings. Fast-forward to the reviewed PR #19 commit
and build with Node 24 using `npm.cmd ci` and `npm.cmd run build`.

```powershell
$TaskName = 'Tees4 Production Worker'
$Task = Get-ScheduledTask -TaskName $TaskName
if (@($Task).Count -ne 1 -or $Task.Settings.MultipleInstances -ne 'IgnoreNew') { throw 'Verify the single existing worker task and its overlap protection.' }
$TaskPath = $Task.TaskPath
$PriorAction = $Task.Actions
Disable-ScheduledTask -TaskName $TaskName -TaskPath $TaskPath
if ((Get-ScheduledTask -TaskName $TaskName -TaskPath $TaskPath).State -in @('Running','Queued')) {
    throw 'Wait for the scheduled process to checkpoint and exit.'
}
git fetch origin fix-18-accepted-shopify-output
git merge --ff-only origin/fix-18-accepted-shopify-output
if ($LASTEXITCODE -ne 0) { throw 'Checkout did not fast-forward.' }
npm.cmd ci
if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed.' }
npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw 'Build failed.' }
```

After reviewing the grant and independent publication evidence, run the following as the
task identity. The first invocation reads the providers and writes a log.
Review it before changing the task action. Use the task's existing approved
credential mechanism if Task Scheduler requires it when saving the action.

```powershell
$Settings = Get-Content -LiteralPath $Activation -Raw | ConvertFrom-Json
$env:TEES4_DATABASE = $Settings.database
node.exe .\dist\src\cli.js mockupify-durability-status
& powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass `
    -File .\scripts\invoke-production-cycle.ps1 -PhaseC -ActivationFile $Activation -VerifyReadiness
if ($LASTEXITCODE -ne 0) { throw 'Six-template readiness is blocked. Leave the task disabled.' }
.\scripts\invoke-production-cycle.ps1 -PhaseC -ActivationFile $Activation
$Invoke = (Resolve-Path .\scripts\invoke-production-cycle.ps1).Path
$Arguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $Invoke +
    '" -PhaseC -Execute -ActivationFile "' + $Activation + '"'
$Action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $Arguments -WorkingDirectory (Get-Location).Path
Set-ScheduledTask -TaskName $TaskName -TaskPath $TaskPath -Action $Action
Enable-ScheduledTask -TaskName $TaskName -TaskPath $TaskPath
Get-ScheduledTask -TaskName $TaskName -TaskPath $TaskPath
Get-ScheduledTaskInfo -TaskName $TaskName -TaskPath $TaskPath
```

The `-Execute` action enables unattended creation for that process using the
activation file. Keep `TEES4_DATABASE` set to `$Settings.database` in the
monitoring shell for the status and pause commands. If the pipeline is paused,
check that the previous dispatcher is stopped before running `resume`. Verify at least one scheduled cycle in production hours for
`CYCLE_START` and `CYCLE_PROCESS_FINISHED`. Read the JSON `outcome` and
`metrics` fields to verify the production result. They report products
evaluated, created in Mockupify, exported, verified complete in Shopify,
held by exact reason, and awaiting dependencies. `SHOPIFY_COMPLETION_VERIFIED`
includes the exact Shopify Product GID and admin URL. A process exit code of
zero can accompany `ZERO_SHOPIFY_COMPLETIONS`. At the first
scheduled wake in the protected window, require
`CYCLE_SKIPPED PRODUCTION_WINDOW workerStarted=false` and no worker or
provider-stage start. Both checks use the existing task history and log.

```powershell
$env:TEES4_DATABASE = $Settings.database
Get-Content (Join-Path (Split-Path $Review) ('logs\cycle-' + (Get-Date -Format yyyy-MM-dd) + '.log')) -Tail 100
node.exe .\scripts\production-pipeline.mjs status
node.exe .\scripts\production-pipeline.mjs fail-report
node.exe .\dist\src\cli.js production-mockupify-workflow-status --product-sku '<exact Product SKU>'
```

Expect `continuous_creation` and, over successive invocations, a stable
batch, design, export and Shopify GID for each product. `created_needs_review`
records that exact GID and the recoverable presentation or retail issues in
SQLite. Keep that product on the downstream review list. Correct it through
the authorized downstream workflow. The worker continues to another eligible
row. Ambiguous export or product identity, an incomplete variant matrix,
unexpected initial SKUs and any observed publication remain holds. Reconcile
the existing claim before any retry. A row with a pre-export blocker is
retried behind less recently attempted work.

### Stop or roll back

```powershell
Disable-ScheduledTask -TaskName $TaskName -TaskPath $TaskPath
$env:TEES4_DATABASE = $Settings.database
node.exe .\scripts\production-pipeline.mjs pause
Get-ScheduledTaskInfo -TaskName $TaskName -TaskPath $TaskPath
node.exe .\scripts\production-pipeline.mjs status
```

Pause fences new dispatches. Keep the task disabled and wait for the dispatcher
to checkpoint and exit. Use the existing journal and the exact SKU for manual
read-based reconciliation. The task must remain disabled while the local
pipeline lock is reopened for this operation. Supply `--stopped-evidence`
to `resume` only when a stale lock remains and the original dispatcher
is confirmed stopped.

```powershell
node.exe .\scripts\production-pipeline.mjs resume
node.exe .\scripts\production-pipeline.mjs reconcile '<exact Product SKU>'
# If a batch or design claim is uncertain, use the reviewed proof for the existing claim.
node.exe .\scripts\production-pipeline.mjs reconcile '<exact Product SKU>' --proof '<approved proof JSON>'
```
After reconciliation, restore the previous task action
with `Set-ScheduledTask -TaskName $TaskName -TaskPath $TaskPath -Action $PriorAction`
while the task is disabled. Retain the same database and all claims. Restore the
reviewed policy, then use `node.exe .\scripts\production-pipeline.mjs resume`
and enable the task only after re-verifying the grant and publication route. A recorded initial publication incident remains a durable hold and requires reviewed resolution before new creation.
