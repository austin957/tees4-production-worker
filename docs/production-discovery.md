# Phase A production discovery

Phase A inventories production work and records its latest evidence in a dedicated local SQLite queue. Discovery reads the authoritative **Master Input** tab of Design Input Master with the existing read-only Google ADC adapter. It uses the existing Shopify credentials and validates the Shopify shop GID and domain through the read client. It opens the existing worker database in read-only mode to inspect explicit product bindings, supervised Mockupify export records, and original and recovery SKU dispatch claims. Mockupify evidence comes from the journal. No additional provider connection is required.

## Commands

```sh
npm run build
export TEES4_DATABASE=/secure/path/worker.sqlite
export TEES4_PRODUCTION_QUEUE_DATABASE=/secure/path/production-queue.sqlite
npm run worker -- production-discover
npm run worker -- production-status
npm run worker -- production-next
```

- `production-discover` reads source rows and stores their evidence before querying Shopify. It then pages the `tag:adjust` search at up to 100 products per request and rechecks the tag with exact case. It also reads eligible GIDs already known through bindings, export records, claims or a prior scan, even when the tag has disappeared. Each product gets two complete paginated reads. The existing Shopify client's throttle handling applies. Each connection allows up to 250 pages, with failure if another page is still required. A pagination failure stops the scan without publishing incomplete results. Use `--header-row` or `--garment-header` for a verified alternate sheet layout. Defaults are row 1 and `Product` for column E.
- `production-status` reports mutually exclusive counts and detailed work items from the last published scan, including source references, binding and claim IDs, candidate evidence, and exact Shopify variant SKU findings where verified. It reports the latest scan state separately from the published snapshot.
- `production-next` reports one operator action per item. It checks the current America/Chicago clock. Future Mockupify exports and SKU writes are deferred during the protected window from **4:20 PM inclusive to 9:10 PM exclusive**, with daylight saving handled by the existing schedule. Export planning also checks `TEES4_MOCKUPIFY_EXPORT_MARGIN_MINUTES` against the next cutoff. Read-only review remains available during the window. A failed or interrupted scan makes rediscovery the next action for the prior snapshot.

`TEES4_DATABASE` identifies the existing worker database, which is required for discovery. All three commands require an explicit `TEES4_PRODUCTION_QUEUE_DATABASE` path. Use a new destination or an existing Phase A queue. The command rejects aliases of the worker database and its SQLite sidecars. The queue belongs to one Shopify shop. Status and next actions only read the queue and return an empty report before it exists. Every command reports `executionAuthorized: false`. Adding a binding, creating a production approval, or dispatching a live operation remains outside these commands.

## Evidence and states

A valid Product SKU is an exact, nonblank column H string. Each garment assignment has its own Product SKU. Several garments can share Artwork SKU K. A duplicate Product SKU, a conflicting Artwork SKU recorded for the same Product SKU, a changed physical binding row, or competing candidate products requires review. The queue keeps original strings and physical row numbers. A missing row uses the last captured group of rows for that SKU, or the recorded owner-approved binding if no row was captured. A live conflicting row takes precedence. A binding alone does not provide a column I value. A new export plan or binding review requires a live row.

Only an approved binding with recorded owner confirmation, the correct shop and sheet, and the matching assignment establishes a Shopify product identity. Exact SKU clues, an exact title and vendor pair, proposed bindings, and journaled export observations can surface candidates for review. A title, vendor, handle, or tag alone cannot link a candidate to a garment. Untagged products outside the known GIDs are outside the inventory. `AWAITING_EXPORT` means the scan found no relevant export evidence in that scope. Independent export and artwork checks are still required before dispatch.

For bound products, Shopify must return the complete approved set of variant GIDs and their exact Color and Size pairs. Color must be option 1 and Size option 2. A final SKU is exactly `ProductSKU-Color-Size` with all three values used verbatim. A candidate whose read changes, a missing product, or a tag that disappears between search and detail reads requires review. Pending classification uses the exact column I value `Yes`. Phase A observes Shopify outcomes without asserting how Hextom matched its rule or what caused the observed changes.

| State | Required evidence | Operator action |
| --- | --- | --- |
| `AWAITING_SOURCE` | A missing or invalid SKU, missing artwork or garment inputs, an unbound Shopify candidate with no authoritative assignment, or a deleted unbound row. The row-based identity of an incomplete record is provisional. | Resolve the listed source evidence. |
| `AWAITING_EXPORT` | Unique live assignment with both SKUs, artwork name, title, garment and colors. Column I is blank. No Shopify candidate or active binding is known, and no unresolved Mockupify operation or recorded export requires reconciliation. | Prepare a read-only Mockupify plan or review the existing preparation. |
| `AWAITING_BINDING` | Unique live assignment and one Shopify candidate or proposed binding. Shopify evidence is stable and there are no unresolved claims or source conflicts. | Verify independent export provenance and review the exact assignment for owner confirmation. |
| `PRE_HEXTOM` | Approved active product, unchanged variant identities, exact `adjust`, live source with blank I, and no unsettled or prior SKU dispatch. All SKUs are the exact base or blank, or all match the exact initial SKUs from an independently validated Mockupify journal. | Review variant preparation and any required operator approval. |
| `HEXTOM_PENDING` | Approved active product with intact variant identities, exact `adjust`, and I marked `Yes` in live or retained evidence. All variants are either exact base or exact final SKUs, and at least one still has the base. | Wait for Hextom and run discovery again. |
| `POST_HEXTOM_REVIEW` | Approved active product with intact variants and uncertain progress. Examples include final SKUs with `adjust` still present, mixed base/final SKUs without the expected readiness or tag, and an `I = Yes` product whose tag or SKU evidence needs review. | Reconcile column I, the tag, and variant exceptions with the operator. |
| `SKU_RECOVERY_REQUIRED` | Approved active product, exact `adjust` absent, and blank, unexpected, or repeated SKUs. Processing evidence comes from column I `Yes`, exact or repeated final SKUs, or the exact repeated supplier suffix against a validated Mockupify export. A claimed recovery requires journal review. | Review exact per-variant differences and existing dispatch history. |
| `COMPLETED` | Approved binding, intact variant GIDs and pairs, every exact final SKU present and unique, exact `adjust` absent, and no unresolved dispatch or evidence conflict. The SKU result can be verified even if column I is unavailable. | Rediscover for independent Shopify verification as needed. |
| `MANUAL_REVIEW` | Conflicts or evidence insufficient to assign a lifecycle stage, such as multiple candidates, an invalid confirmation or source row, active claims without a settled outcome, variant changes, or an unexpected product state. | Resolve the listed evidence conflicts and reconcile any known dispatch. |

Precedence is conservative. Source, binding, and claim conflicts are evaluated before advancing a bound item's status. An unresolved original or recovery claim blocks a completion finding until independently reconciled in the existing journal. A settled original claim still fences a new initial attempt. Any existing recovery claim fences another recovery. Phase A does not alter the Bold Arrow Emblem pilot's operation identities, installation checks, approvals, Hextom holds, operating hours, durability checks, or readback requirements.

## Queue schema and recovery

| Table | Data |
| --- | --- |
| `production_scan` | One row for the pinned shop, monotonic run number, latest scan status and error, and last successful publication time. |
| `production_source_evidence` | Deduplicated source row groups keyed by SHA-256, with exact observed cells, physical rows, and first-seen time. |
| `production_source_latest` | Most recent observed group for each exact Product SKU. Missing rows do not erase the reference or its history. |
| `production_queue` | One item per assignment or unresolved row/candidate. The JSON body contains the verified Shopify product and variant GIDs when available, source and product digests, stage, next action, last verified timestamp, error, and operator approval flag. |

Work IDs use the spreadsheet and exact Product SKU, the physical row for an unresolved row, or the shop and Product GID for a product-only candidate. When evidence connects a product-only candidate to an assignment, its observation is represented under that assignment. Source captures are durable before Shopify reads start. Discovery rechecks Sheets and the worker registry before publishing the queue atomically at SQLite `synchronous=FULL`. A newer scan fences older scans. A restart leaves the last published snapshot intact and the next scan resumes from the immutable source observations. Repeated scans reuse work and source identities while refreshing verification and scan timestamps. Keep the queue and other production data in access-controlled storage outside the checkout or in the ignored `.tees4/` directory. Keep credentials, SQLite files and backups, and Hextom attestations there even when they use custom filenames. The recovery fence depends on retaining the original execution journal and its claims across restarts and restores.

## Evidence needed for later phases

- **Phase B, supervised export.** Verify artwork file identity, designer attribution, garment/template/color mappings, the exact request and owner approval, and a safe publication window. Use a supported Mockupify export response or corroborating record that explicitly links the finished export to the Shopify Product GID. Record it before considering binding review or another export.
- **Phase C, supervised initial SKU preparation.** Require a live authoritative row, independently verified export provenance, an owner-approved binding, exact Shopify shop and app installation identity, an immutable variant-level plan, fresh owner approval, a product-specific Hextom hold, a durable one-time claim, and independent Shopify readback. A change to column I would need separate authorization and a live Sheets writer with exact-row and concurrency protections.
- **Phase D, Hextom reconciliation and any unattended operation.** Verify the actual Hextom rule, tag matching, operational controls or run evidence, the full post-run Shopify variant matrix, and a supervised recovery procedure. Any unattended scheduling or dispatch needs separate approval, with explicit handling for stale evidence, ambiguous outcomes, alerts and recovery. Preserve current pilot restrictions until separately authorized.
