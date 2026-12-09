# General Master Input product admission

This path enrolls approved garments from the Design Input Master under a
separate, expiring owner policy. It uses the existing discovery queue, Phase C,
artwork upload journal, Mockupify writer, Shopify readback, SKU handoff, and
production ledger. It ships disabled. The existing supervised Christmas Kittens
commands and pilot approvals retain their scope.

## Dependency map

| Stage | Evidence and behavior |
|---|---|
| Discover | The existing complete Shopify discovery snapshot and current Master Input read must identify the exact physical row, Product SKU, and Artwork SKU. The cycle holds collisions, drift, and protected rows. Rows already marked complete are skipped, and a journal is reused on repeated cycles. |
| Artwork ready | Read-only validation of a configured original pin and designer credit, plus the latest successful production upload receipt for the exact variation and source checksum. Adult, Youth, Toddler, and Infant are accepted when both local configuration and the owner policy map the garment. |
| Phase C ready | The approved catalog fingerprint and reviewed supplier crosswalk select template, named colors and size matrix. Every selected color must equal the exact standing retail rule. The existing mockup-only method derives an indexed PNG from verified production bytes in memory. |
| Registered | The shared writer performs fresh duplicate and identity checks and persists one plan and owner-policy reference per assignment. A cycle never sends a provider request for a newly registered row. |
| Provider reviewed | A short-lived observation binds the allowed account, shop, approved templates, unpublished output, exclusive new batches, and independent Hextom hold. The reviewed template title suffix and tags combine with authoritative row metadata and attributed artwork copy. |
| Batch, design, export | Each subsequent cycle advances at most one operation per product. The existing writer revalidates source, bytes, catalog, observation, policy, safety window, and durable claims. The runner checks that its lock and evidence remain current before a claim and send. |
| Shopify verified | Use the established export linkage and independent Shopify readback. Reconcile lost responses against the original claim. Hold ambiguous batch/design outcomes for operator recovery rather than repeat them. |
| SKU handoff and completion | Use the existing SKU handoff and its separate approval. The general cycle confirms Hextom processing and recognizes an already-completed sheet row. The separate completion command verifies the exact assignment, all variant IDs, Hextom, and the owner digest before writing only column I. |

## Owner policy and evidence

Use a version 1 JSON file outside Git with the owner evidence and the exact
scope below. Keep the file writable only by authorized operators. A numeric
price inferred from the provider catalog does not authorize retail. The
connected [Pricing Master](https://docs.google.com/spreadsheets/d/1IoBqPhZK8DaZBKWrPay3P8MqFgogRtHxIxwjALX4f-w/edit)
has a **Suggested Retail Price** calculator. Its style 235 suggestion differs
from the existing pilot approval. Treat it as pricing input until the owner
explicitly approves the standing amount and scope for each garment.

| Policy field | Required content |
|---|---|
| `schemaVersion`, `enabled`, `owner`, `evidence` | Version 1, explicit enabled approval, owner identity and authorization reference |
| `approvedAt`, `expiresAt` | Unix milliseconds, lifetime at most seven days |
| `spreadsheetId`, `tab`, `shopId`, `shopDomain`, `mockupifyAccount` | Exact Design Input Master spreadsheet, `Master Input` tab, Shopify shop GID and domain, approved Mockupify account reference |
| `artworkScope` | `configured-original-pins`. Standing or visual approvals held only in the artwork approval journal require an additional explicit authorized source path. |
| `colorMappingDigest`, `templateMappingDigest` | Run the digest command below on the existing verified mappings |
| `limits` | `admit` from 1–10, `operations` from 1–10, `outstanding` from 1–30. Start at one each after the prior rollout succeeds. |
| `products` | Exact `garment`, `templateId`, `variation`, cents-formatted `retail`, independently verified `titleSuffix` and `templateTags` (including exact `adjust`), `descriptionMode: "uploaded_design_only"`, and `evidence` |
| `verifiedFollowUps` | Three records with `sku`, numeric Mockupify `exportId`, and exact Shopify `productGid` for `7216454957-202LS`, `2874528761-235`, and `2874528761-320Y` |

Use one existing authoritative worker registry for all launch paths. The cycle
requires all three rollout rows to remain independently verifiable, including
their unpublished Shopify states and completed Hextom SKU processing. An
expiration-only or operational limit renewal preserves already authorized
plan scope. Changes to the approved garment rule, mappings, or shop hold
existing plans for review. The policy digest is stored in local registration
and each provider operation's evidence.

The existing adapters can read the store identity, template/color/size/price
catalog, batches, designs, exports, sales-channel publication of an existing
Shopify product, and stable variant readback. They do not establish the
installed Mockupify account's Shopify connection settings, unpublished
defaults for future exports, or the Hextom task/queue status. Hextom documents
task management and separate queue state in its
[scheduled-task instructions](https://hextom.com/tutorials/bulk-product-edit/732-tutorials-on-using-scheduled-tasks-bpe/)
and [queue help](https://bpe-help-center.hextom.com/article/680-why-is-my-task-queued-bpe).

Until an authoritative read-only source exists for these settings, supply a
file under the same operator control as the policy. Bind it to the displayed
`policyDigest`, exact `account`, `shopId`, `shopDomain`, and `observedAt`.
Set `unpublishedUntilReview` and `exclusiveNewBatchControl` only after
independent verification. Supply the exact `verifiedTemplateIds` and
evidence references in `connectionEvidence` and `exclusiveBatchControlEvidence`.
Include a `publication` record with `verifiedAt`, `evidence`,
`livePublications: 0`, and `stagedPublications: 0`. Include a `hextom`
record with `verifiedAt`, `holdUntil`, `evidence`, `verifiedBy`,
`paused: true`, `noPendingWork: true`, and `noInFlightWork: true`.
Observations must be no older than 15 minutes and cover the configured
margin of at least 60 minutes. These records document independent findings.
They never pause a Hextom task or change provider settings.

## Read-only preflight and activation

Use the separate reviewed branch checkout with the existing named
`TEES4_PRODUCTION_QUEUE_DATABASE`, `TEES4_DATABASE`, and absolute
`TEES4_ARTWORK_UPLOAD_JOURNAL` paths. Preserve SQLite journals and backups.
The artwork scheduler continues to manage artwork separately.

```powershell
$Cli = '.\dist\src\cli.js'
$Colors = Read-Host 'Absolute verified supplier-color mapping file'
$Policy = Read-Host 'Absolute reviewed general admission policy file'
$Art = Read-Host 'Absolute existing artwork configuration'
node.exe $Cli production-general-mapping-digests --color-mappings $Colors
if ($LASTEXITCODE -ne 0) { throw 'Mapping verification failed.' }
node.exe $Cli production-general-cycle --policy $Policy --color-mappings $Colors --config $Art
if ($LASTEXITCODE -ne 0) { throw 'General admission preflight failed.' }
```

For a future approved 15-minute task, use
`node.exe .\scripts\production-worker-cycle.mjs --general-admission --dry-run`
to inspect arguments before enabling anything. Set the approved paths in
`TEES4_GENERAL_POLICY_FILE`, `TEES4_GENERAL_COLOR_MAPPINGS`,
`TEES4_GENERAL_OBSERVATION_FILE`, and
`TEES4_PRODUCTION_ARTWORK_CONFIG`. Keep the existing
`TEES4_MOCKUPIFY_EXPORT_MARGIN_MINUTES` of at least 60. The command requires
explicit `--execute`, `TEES4_GENERAL_ADMISSION_ENABLED=true`, and
`TEES4_PIPELINE_UNATTENDED_ENABLED=true` for dispatch. Configure the product
task to ignore overlapping runs. Never point it at the currently running
supervised pilot checkout or registry.

For a verified SKU handoff, keep the [existing SKU approval and reconciliation
procedure](sku-processing.md#supervised-handoff-from-a-verified-mockupify-export).
After Hextom is finished, preview the exact completion decision with
`production-general-complete <product-sku> --policy <absolute-policy>`.
Its digest binds the verified assignment and full Shopify snapshot. If
authorized separately, supply `--execute --approval <file>` with the
explicit `TEES4_MASTER_INPUT_COMPLETION_WRITE_ENABLED=true` switch. The
approval JSON has `owner`, `evidence`, `digest`, and `expiresAt` in Unix
milliseconds. Inspect and reconcile an ambiguous completion claim before any
retry. This command is separate from scheduled product dispatch.

| Rollout | Advance only when |
|---|---|
| 1 · One supervised Adult Hoodie | Exact Shopify GID, unpublished readback, 18 variants at $33.99, verified SKU handoff and operator approval |
| 2 · Three reviewed Christmas Kittens follow-ups | Existing time-limited follow-up approval, live provider/Hextom evidence, independently verified SKU result for each product |
| 3 · Small general cohort | Separately approved general policy, pinned artwork and prices, tested current provider observation, single outstanding product, and reviewed operation summaries |
| 4 · General enrollment | Owner approval of wider garment, pricing and capacity scope, repeatable live evidence and recovery from the initial cohort, plus monitored Shopify/Sheets verification |

Pause future writes by withdrawing the policy or disabling the general runner.
In-flight claims must still be reconciled using the same journals and existing
provider-read recovery commands. Rolling code back or changing policy never
authorizes replay, deletion, publication, or restoration over those journals.
