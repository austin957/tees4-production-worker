# Production discovery and duplicate prevention

Production discovery inventories work and records its latest evidence in a dedicated local SQLite queue. Discovery reads the authoritative **Master Input** tab of Design Input Master with the existing read-only Google ADC adapter. It uses the existing Shopify credentials and validates the Shopify shop GID and domain through the read client. It opens the existing worker database in read-only mode to inspect explicit product bindings, supervised Mockupify export records, and original and recovery SKU dispatch claims. Mockupify evidence comes from the journal. No additional provider connection is required.

## Standing verification of an existing export

Only the executing spreadsheet-first creation window supplies the standing policy, pipeline lock, and registry writer to maintenance discovery. The commands below stay read-only against the worker registry. A recorded final-SKU candidate can show `STANDING_VERIFICATION_PENDING` without a request for individual approval. The queue report cannot create a binding.

The normal export route still persists a claim before dispatch. One outstanding export takes precedence and uses completion-only reconciliation. Its final Shopify SKUs and independent Pending Integrations and Master Input readbacks must already be journaled before maintenance can bind it. Never send another export to establish identity.

A maintenance scan can commit one binding. A pending or legacy owner hold with a single recorded export and complete final SKU clues requests fresh discovery on the next eligible cycle, without waiting for the daily catalog refresh. A completed unbound journal under the current policy also triggers discovery if the queue still shows the pre-admission row or has no entry. Outstanding exports keep priority. A changed shop, publication, scope, owner set or catalog, or a missing historical product, stops the scan before queue or identity catalog publication. Reconcile persistent gaps before retrying.

The binding requires a complete stable catalog, one live physical row matching the registered digest and both SKUs, and one product in both directions. The grant, settled claims, original export detail and fresh Mockupify read must all identify that assignment. The verifier compares the reviewed Color and Size pairs, handoff variant IDs, exact final SKU owners, unpublished product snapshots, shop and scopes, and both ordered sheet receipts. A changed source or registry aborts publication. Missing provenance, ambiguous owners, stale or proposed records, quality holds and existing manual review block approval.

The worker checks the registry again under a SQLite write transaction and records proposal and approval together. The actor is `standing-export-verification`. Confirmation evidence includes the policy and source digests, export identifiers, product digest and finalization digest. A retry uses the durable binding. These records grant no authority to publish, change SKUs or mark sheets complete.

## Commands

```sh
npm run build
export TEES4_DATABASE=/secure/path/worker.sqlite
export TEES4_PRODUCTION_QUEUE_DATABASE=/secure/path/production-queue.sqlite
npm run worker -- production-discover --summary
npm run worker -- production-status --summary
npm run worker -- production-coverage
npm run worker -- production-candidates
npm run worker -- production-candidates --duplicates --limit 20
npm run worker -- production-candidates --assessment NO_MATCH_IN_COMPLETE_SCAN --limit 20
npm run worker -- production-candidates --assessment SCAN_INCOMPLETE --limit 20
npm run worker -- production-candidates --assessment INSUFFICIENT_EVIDENCE --limit 20
npm run worker -- production-next
```

- `production-discover` saves Master Input evidence before making Shopify requests. Use `--summary` for counts and coverage without work-item detail. Use `--header-row` or `--garment-header` for a verified alternate sheet layout. Defaults are row 1 and `Product` for column E.
- `production-status` reports the nine workflow states and the last published work items. Use `--summary` for counts alone. `production-coverage` reports the latest attempt, including initial and verification pages, indexed and inspected products, known GIDs outside the index, and the failure reason if applicable.
- `production-candidates` returns counts by export assessment and a count of potential duplicates by default. Filter details with `--sku <exact-product-sku>`, `--assessment <assessment>`, or `--duplicates`. Details default to 25 assignments with a filter. Use `--limit` from 1 to 250 for bounded details, including details without a filter.
- `production-next` reports an operator action and any write deferral. It uses **4:15 PM inclusive to 10:00 PM exclusive America/Chicago**, including daylight saving. It also applies `TEES4_MOCKUPIFY_EXPORT_MARGIN_MINUTES` to future export planning. Reviews remain available throughout the window.

`TEES4_DATABASE` identifies the existing execution database for read-only discovery evidence. All Phase A and B commands require `TEES4_PRODUCTION_QUEUE_DATABASE` to identify a separate queue file. The queue belongs to one Shopify shop and rejects aliases of the execution database and its SQLite sidecars. Only discovery contacts providers. Every command reports `executionAuthorized: false`. Product creation and export are unavailable through these commands. The separately gated supervised pilot commands retain their existing controls.

## Smart Production Queue

`production-queue-plan` assesses the saved queue and current local production registry. By default it prints a JSON summary. Add `--details` for all rows or filter by exact Product SKU, Artwork SKU, planner status, or blocker code. Filters combine with AND. `--limit` caps matching detail rows while the summary still covers the whole queue. `--json` explicitly selects the default JSON output. Save operational results in protected local storage because details include artwork revision and approval evidence.

```powershell
npm.cmd run --silent worker -- production-queue-plan --json
npm.cmd run --silent worker -- production-queue-plan --sku 5232723433-202 --config "$artworkConfig" --review "$originalReport"
npm.cmd run --silent worker -- production-queue-plan --artwork-sku 5232723433 --blocker MOCKUPIFY_ARTWORK_TOO_LARGE
npm.cmd run --silent worker -- production-queue-plan --status MISSING_ARTWORK --details --limit 25
```

The planner uses the same queue and worker database paths as discovery and preparation. It can use the exact garment mapping from `--config` or `TEES4_PRODUCTION_ARTWORK_CONFIG`, and the latest saved artwork scan from `--artwork-output` or `TEES4_PRODUCTION_ARTWORK_OUTPUT_DIRECTORY`. It reads Phase C evidence from `--evidence`, then `TEES4_PRODUCTION_PREPARATION_EVIDENCE`, then the current managed artwork manifest. A stale or unavailable scan leaves artwork presence unverified. Missing counts are assignment counts by required Adult, Youth, Toddler, or Infant variation. Product-only observations are included in the full queue total. The `assignments` count identifies queue rows with source or Product SKU evidence.

Pass one `--review` per existing local original or optimization report to include independently reviewed production PNGs. A supplied report with a receipt uses the existing read-only Sheets and Drive approval checks. The result must match the saved assignment and required variation to count as current for this snapshot. Without supplied reviews the planner uses local evidence only. A current artwork scan can establish independently pinned and verified Drive links. A generated preview, matching filename, matching SKU, or Phase C file reference alone supplies no visual approval. The planner distinguishes known missing artwork, existing artwork with outstanding approval, PNGs over the 1,500,000-byte Mockupify ceiling, and approved files that still need an explicit Phase C connection. Separate derivative approvals and digests are preserved. When using a local review to verify a Phase C entry, use its original Drive file ID and pinned revision in the `originalRef` format `drive:<fileId>@revision:<revisionId>`, together with both recorded SHA-256 digests.

The planner reuses discovery’s Shopify, duplicate, and Hextom findings and checks the existing registry for relevant claims. Completed rows remain visible. A result of `READY_FOR_PHASE_C` directs the operator to the existing read-only preflight for fresh live checks and owner review. The planner creates no jobs, artwork, manifests, uploads, bindings, or export claims and makes no queue schema changes.

The versioned JSON includes `summary.byStatus`, `summary.byBlocker`, `summary.missingArtworkByVariation`, scan coverage, and evidence diagnostics. Detailed rows contain `status`, `nextAction`, `blockers`, `ownerApprovals`, and the supporting source, artwork, Shopify, and claim evidence. `matchingAssignments` counts matches before the detail cap. `executionAuthorized` is always false.

Use [read-only bulk artwork inventory](production-artwork.md#read-only-artwork-inventory-for-the-smart-production-queue) to discover Drive candidates and supply their observations with `--artwork-inventory <inventory.json>`. The planner still uses its existing Phase C and visual approval checks.

### Validate the reviewed garment variations on Windows

The [reviewed mapping update](../config/production-artwork-variations.json) adds three Adult garment names and two Youth garment names to the existing `garmentVariations` configuration. Keys match Master Input exactly. `Adult Shirt` retains its `Adult` mapping.

From the repository root in PowerShell, use the existing isolated `TEES4_PRODUCTION_QUEUE_DATABASE`, the existing `TEES4_DATABASE` registry, and the current approved Row 2 `TEES4_PRODUCTION_ARTWORK_CONFIG`. Run this after building the checkout.

```powershell
$resultJson = node .\scripts\validate-production-artwork-variations.mjs
if ($LASTEXITCODE -ne 0) { throw "Scratch queue mapping validation failed." }
$result = ($resultJson -join "`n") | ConvertFrom-Json
$result | Select-Object scan, verifiedShopifyProducts, updatedConfig
$result.assignments
$result.counts | Format-Table status, before, after -AutoSize
```

The script runs the read-only planner twice against the same scratch queue and writes a create-only configuration copy alongside that queue. It preserves folder settings, attribution, original pins and existing mappings, and requires a review if any existing mapping conflicts. The original configuration and visual approval files stay in place. The output field `updatedConfig` identifies the scratch copy for subsequent planner runs.

For the reported scan 7 baseline with 4,149 verified products and the same local evidence, expect 191 assignments before and after.

| Status | Before | Expected after |
| --- | ---: | ---: |
| `GARMENT_MAPPING_REQUIRED` | 130 | 0 |
| `ARTWORK_DISCOVERY_REQUIRED` | 59 | 189 |
| `COMPLETED` | 1 | 1 |
| `MANUAL_REVIEW` | 1 | 1 |

The historical Artwork SKU `9632629052` remains blocked in `MANUAL_REVIEW` with its archived source evidence. Check it explicitly with the copied configuration.

```powershell
npm.cmd run --silent worker -- production-queue-plan --json --artwork-sku 9632629052 --config $result.updatedConfig
```

The planner’s existing 24-hour discovery freshness check applies. An expired scan returns its actual baseline statuses and stops validation. Mapping a garment supplies only the required artwork variation. Exact source evidence, visual approvals, Phase C checks and the 1,500,000-byte Mockupify ceiling still apply.

## Shopify catalog coverage

1. Verify the configured Shopify shop GID and domain with the existing authenticated client. Walk the unfiltered product connection in numeric Product GID order. This includes active, draft, archived, and other returned statuses, regardless of tag or creation source.
2. Read complete variant pages for each product. Up to three product details can queue work, and the Shopify client sends one GraphQL request at a time for the scan. Collect title, handle, vendor, tags, status, product type, option definitions, and variant GIDs, SKUs, and option values. Reuse the existing two sequential complete reads for each approved binding as that product's catalog detail. Other products use one detail read. Check known same-shop GIDs missing from the index separately, including existing journal references and prior observations.
3. Compare each listed product's detail timestamp with the index. Repeat the full index. For a small difference, reread only added and changed GIDs with full variant coverage and check disappeared GIDs directly. A disappeared GID must also be absent on direct lookup. Repeat the full index after each reconciliation round. Publish only when it matches the index used for the latest details and every listed GID has matching verified detail. Check Master Input and the execution registry again before committing a queue snapshot.

The product index and each variant connection use pages of up to 100, with at most 250 pages per connection. The index fails closed at the Shopify 25,000-object boundary even if the API reports a terminal page there. Repeated cursors, unordered or duplicate index IDs, request failures, unresolved drift, and incomplete listed product details block publication. Failed scans report their coverage separately and preserve the last published queue and last-complete timestamp. An interrupted run also leaves the last published queue intact.

Shopify reports the requested query cost, available capacity, and restore rate. The client uses these values across index and detail queries to pace each known query shape before dispatch. HTTP 429 and GraphQL throttle responses pause the same queue and honor `Retry-After` within the retry budget. A GraphQL read has up to eight attempts total, at most four transient failures, and a wait budget of 30 seconds for any single wait and 90 seconds across the request. The pacing is local to the Shopify client. Run one discovery at a time against the same Shopify app installation.

Reconciliation allows up to two rounds and 50 changed-product inspections total, including disappearance checks and repeat visits to a changed GID. `production-coverage` shows the first observed difference in `coverage.drift`, with counts and up to ten GIDs per category. `coverage.reconciliation` reports attempted rounds, detail inspections scheduled, and the number verified against the closing index. `inspectedProducts` counts successful initial detail reads. Membership changes describe what the installation saw. For example, establishing that an appeared GID was newly created requires corroborating creation evidence.

## Coexistence with manual production

Manual Mockupify, Shopify, and Hextom work can continue during discovery. The unfiltered catalog includes manually created products, and the worker evaluates their SKU, variant, and metadata signals with the same candidate rules. Unknown provenance stays a review finding. A binding still requires independent evidence. If activity exceeds the reconciliation budget, the latest attempt stays incomplete and older negative findings stay unavailable for export.

Each discovery starts with a fresh full catalog. The SQLite queue retains assignment evidence and coverage, and it does not store a complete product-and-variant baseline. A cross-run baseline would require a separately verified snapshot, reliable continuity for all relevant updates and deletions, and a full rescan on a gap or loss of shop visibility. An `updatedAt` filter or webhook stream alone cannot prove complete negative coverage.

Coverage describes the catalog visible to that Shopify installation during the scan. The closing comparison detects observed changes. Shopify reads remain non-atomic and may miss an edit that leaves the indexed timestamp unchanged. The comparison also provides no reservation against a manual creation after the scan. Keep any later automation read-only until existing dispatch safeguards pass and the assignment can be coordinated with manual production. The exact lowercase `adjust` tag still matters for Hextom classification.

## Candidate evidence

Candidate reasons are ordered deterministically. Several assignments can share one Artwork SKU. The same product can therefore be a candidate for several assignments, and each assignment can have several products. A duplicate flag covers either case. An independently verified binding keeps its product identity and can retain its completed state while a competing candidate is flagged.

| Confidence | Evidence |
| --- | --- |
| `STANDING_APPROVED` | A durable binding verified under the recorded standing grant. |
| `OWNER_APPROVED` | An owner-approved binding in the correct registry and shop. Product and variant verification is reported separately. |
| `RECORDED_LINK` | A proposed or stale binding or a same-shop Mockupify journal that names the GID. Its status and provenance still need review. |
| `SKU_SIGNAL` | An exact Product or Artwork SKU on a variant, including a base recovered by removing one exact suffix from verified Color and Size option positions. Matched variants and their option values are included. |
| `METADATA_SIGNAL` | Normalized title or title-derived handle equality, an exact Artwork SKU tag, or matching garment type and color set with shared vendor or tags. Vendor, garment, color, and tag overlap can support another clue. |
| `PRIOR_OBSERVATION` | A candidate previously observed for this assignment and retained for review when the current evidence no longer supplies a clue. |

Product SKU clues and explicit same-shop registry links take priority over weaker shared metadata and Artwork SKU clues for that product. Historical source evidence is used when a row is deleted. Missing vendor information never dismisses a title or SKU candidate. Metadata comparisons normalize case and whitespace while SKU comparisons preserve the exact strings. Unrelated untagged products count toward coverage without becoming queue items. A new binding requires independent provenance and either the narrow standing verification above or explicit owner confirmation. Candidate scores, metadata, SKU patterns, and tags cannot establish provenance.

## Export assessments

| Assessment | Meaning |
| --- | --- |
| `EXISTING_PRODUCT_VERIFIED` | A current Shopify product and its variant identities were independently verified against an approved binding. |
| `POSSIBLE_EXISTING_PRODUCT` | Current catalog evidence points to one or more products and requires operator review. |
| `NO_MATCH_IN_COMPLETE_SCAN` | A complete catalog scan found no candidate for a sufficient live assignment with no other export evidence blocking review. |
| `INSUFFICIENT_EVIDENCE` | Source, binding, or journal evidence prevents a negative finding despite complete catalog coverage. |
| `SCAN_INCOMPLETE` | The latest scan is missing, failed, interrupted, or incomplete and cannot support an absence finding. Previously verified workflow states are retained after a failed run. Prior export findings are shown as manual review until coverage is restored. |

A `NO_MATCH_IN_COMPLETE_SCAN` result is an input to operator review. No assessment authorizes a dispatch.

## Evidence and states

A valid Product SKU is an exact, nonblank column H string. Each garment assignment has its own Product SKU. Several garments can share Artwork SKU K. A duplicate Product SKU, a conflicting Artwork SKU recorded for the same Product SKU, a changed physical binding row, or competing candidate products requires review. The queue keeps original strings and physical row numbers. A missing row uses the last captured group of rows for that SKU, or the recorded owner-approved binding if no row was captured. A live conflicting row takes precedence. A binding alone does not provide a column I value. A new export plan or binding review requires a live row.

For bound products, Shopify must return the complete approved set of variant GIDs and their exact Color and Size pairs. Color must be option 1 and Size option 2. A final SKU is exactly `ProductSKU-Color-Size` with all three values used verbatim. A candidate whose read changes, or a missing known product requires review. Tag absence is determined from the product detail. Pending classification uses the exact column I value `Yes`. Discovery observes Shopify outcomes without asserting how Hextom matched its rule or what caused the observed changes.

| State | Required evidence | Operator action |
| --- | --- | --- |
| `AWAITING_SOURCE` | A missing or invalid SKU, missing artwork or garment inputs, an unbound Shopify candidate with no authoritative assignment, or a deleted unbound row. The row-based identity of an incomplete record is provisional. | Resolve the listed source evidence. |
| `AWAITING_EXPORT` | Unique live assignment with both SKUs, artwork name, title, vendor, garment and colors. Column I is blank. A complete scan found no Shopify candidate, no active binding is known, and no unresolved Mockupify operation or recorded export requires reconciliation. | Prepare a read-only Mockupify plan or review the existing preparation. |
| `AWAITING_BINDING` | Unique live assignment and one Shopify candidate or proposed binding. Shopify evidence is stable and there are no unresolved claims or source conflicts. | Allow standing verification for eligible recorded exports. Otherwise review the exact assignment for owner confirmation. |
| `PRE_HEXTOM` | Approved active product, unchanged variant identities, exact `adjust`, live source with blank I, and no unsettled or prior SKU dispatch. All SKUs are the exact base or blank, or all match the exact initial SKUs from an independently validated Mockupify journal. | Review variant preparation and any required operator approval. |
| `HEXTOM_PENDING` | Approved active product with intact variant identities, exact `adjust`, and I marked `Yes` in live or retained evidence. All variants are either exact base or exact final SKUs, and at least one still has the base. | Wait for Hextom and run discovery again. |
| `POST_HEXTOM_REVIEW` | Approved active product with intact variants and uncertain progress. Examples include final SKUs with `adjust` still present, mixed base/final SKUs without the expected readiness or tag, and an `I = Yes` product whose tag or SKU evidence needs review. | Reconcile column I, the tag, and variant exceptions with the operator. |
| `SKU_RECOVERY_REQUIRED` | Approved active product, exact `adjust` absent, and blank, unexpected, or repeated SKUs. Processing evidence comes from column I `Yes`, exact or repeated final SKUs, or the exact repeated supplier suffix against a validated Mockupify export. A claimed recovery requires journal review. | Review exact per-variant differences and existing dispatch history. |
| `COMPLETED` | Approved binding, intact variant GIDs and pairs, every exact final SKU present and unique, exact `adjust` absent, and no unresolved dispatch or evidence conflict. The SKU result can be verified even if column I is unavailable. | Rediscover for independent Shopify verification as needed. |
| `MANUAL_REVIEW` | Conflicts or evidence insufficient to assign a lifecycle stage, such as multiple candidates, an invalid confirmation or source row, active claims without a settled outcome, variant changes, or an unexpected product state. | Resolve the listed evidence conflicts and reconcile any known dispatch. |

Precedence is conservative. Source, binding, and claim conflicts are evaluated before advancing a bound item's status. An unresolved original or recovery claim blocks a completion finding until independently reconciled in the existing journal. A settled original claim still fences a new initial attempt. Any existing recovery claim fences another recovery. Discovery does not alter the Bold Arrow Emblem pilot's operation identities, installation checks, approvals, Hextom holds, operating hours, durability checks, or readback requirements.

## Queue schema and recovery

| Table | Data |
| --- | --- |
| `production_scan` | One row for the pinned shop, monotonic run number, latest scan status and error, and last successful publication time. |
| `production_source_evidence` | Deduplicated source row groups keyed by SHA-256, with exact observed cells, physical rows, and first-seen time. |
| `production_source_latest` | Most recent observed group for each exact Product SKU. Missing rows do not erase the reference or its history. |
| `production_catalog_scan` | Coverage per attempt and the durable reference for rows missing a valid Product SKU. |
| `production_queue_history` | Prior item versions when their evidence changes or the item is retired, deduplicated by work ID and evidence digest. |
| `production_queue` | One item per assignment or unresolved row/candidate. The JSON body contains the verified Shopify product and variant GIDs when available, source and product digests, stage, next action, last verified timestamp, error, and operator approval flag. |

Work IDs use the spreadsheet and exact Product SKU, the physical row for an unresolved row, or the shop and Product GID for a product-only candidate. When evidence connects a product-only candidate to an assignment, its observation is represented under that assignment. Source captures are durable before Shopify reads start. Discovery rechecks Sheets and the worker registry before publishing the queue atomically at SQLite `synchronous=FULL`. A newer scan fences older scans. A restart leaves the last published snapshot intact and the next scan resumes from the immutable source observations. Repeated scans reuse work and source identities while refreshing verification and scan timestamps. Keep the queue and other production data in access-controlled storage outside the checkout or in the ignored `.tees4/` directory. Keep credentials, SQLite files and backups, and Hextom attestations there even when they use custom filenames. The recovery fence depends on retaining the original execution journal and its claims across restarts and restores.

An existing Phase A queue is upgraded from schema version 1 to 2 automatically on the first writable discovery open. It retains its source observations, work IDs, and published snapshot. Offline review reads version 1 without upgrading it and treats its export assessments as `SCAN_INCOMPLETE` until Phase B discovery runs. The upgrade applies only to the queue. It validates the application ID, schema, SQLite integrity, source references, and stored evidence formats before installing the new schema in a single transaction. An interrupted upgrade rolls back. For rollback after a failed validation or a completed upgrade, stop queue users and restore a verified pre-upgrade SQLite backup to a separate path. Point `TEES4_PRODUCTION_QUEUE_DATABASE` at that copy and reopen it with the Phase A version. Keep the original queue and its sidecars together for diagnosis. Leave the execution database at its existing `TEES4_DATABASE` path.

## Preparing subsequent Mockupify work

Use [Phase C preparation](production-preparation.md) to review an exact `NO_MATCH_IN_COMPLETE_SCAN` assignment. Recheck the live source and recent catalog evidence, inspect previous export claims, and resolve possible matches, duplicates, and incomplete coverage before preparing a plan. Verify artwork file identity and designer attribution, garment/template/color mappings, the proposed request, and a safe publication window. Obtain separate fresh owner approval before any supervised dispatch. Record the finished export's verified Shopify GID before considering a binding or another export. Independent product and variant verification, the product-specific Hextom hold, the one-time claim, and Shopify readback remain prerequisites for existing SKU writers.
