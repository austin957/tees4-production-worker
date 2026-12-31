# TEES-4 native replacement for Hextom Bulk Product Edit

The Worker now supports offline pricing and ordering comparisons with `npm run worker -- shopify-maintenance-shadow <snapshot.json>`. The command reads one local file and returns current and expected prices and variant ID order. It opens no journal or provider connection. All maintenance writes remain disabled.

Supply independently verified shopId and productId GIDs, garment, currency (USD), sizeOptionName, spangle (boolean), and a complete variants array in original order. Each entry contains id, sku, price, compareAtPrice (nullable), and selectedOptions with name/value pairs. Use decimal strings. The report checks syntax and unique IDs. The caller supplies provenance and completeness.

Policy `tees4-usd-v3` uses exact long-form size values for fixed pricing. Short size labels participate in sorting only. Equal ranks and unknowns retain their relative order. The 202ls conjunction cannot be satisfied by a single size value. The November 28 receipt explicitly requires both values on one variant. Separate 2X and 3X variants retain their individual prices. Hold a variant presenting both labels on different axes. For eligible Spangle variants add USD 3.00 exactly once after fixed pricing. Without a fixed rule supply the independently approved immutable variant approvedBasePrice or hold both targets. For all resolved variants compare-at is recomputed from the final price, rounding once to the nearest nonnegative .99.

## Objective

Move the audited Hextom product-maintenance behavior into the existing TEES-4 Production Worker so that one coordinated system owns product descriptions, size pricing, compare-at pricing, variant ordering, publication, and lifecycle tags. Do not create a second worker or a parallel scheduler. Integrate these capabilities into the existing product lifecycle, identity checks, durable journals, retry policy, and completion verification.

The current 26 active Hextom rules are the behavior inventory. The separate paused SKU-modification task is explicitly excluded: TEES-4 already owns final variant SKU assignment and Hextom must not compete with it.

## Audited Hextom behavior

The current task inventory in `docs/pr35-hextom-eligibility.md` identifies 26 active daily rules:

| Capability | Rule count | Existing behavior |
|---|---:|---|
| Product-specific description append | 7 | Append the existing approved HTML for the matching garment family; preserve spacing/HTML semantics exactly |
| Size-specific fixed variant prices | 14 | Set price for selected size options by garment family |
| Spangle surcharge | 1 | Add USD 3.00 once after fixed pricing |
| Compare-at pricing | 1 | Set compare-at price to 120% of actual price, rounded to nearest .99 |
| Variant ordering | 1 | XS, S, M, L, XL, 2XL, 3XL, 4XL, 5XL |
| Publication | 1 | Publish to six intended channels, subject to existing product/channel availability filters |
| Lifecycle tag cleanup | 1 | Remove `adjust` when the matching workflow is complete |
| **Total active rules** | **26** | |
 
### Description rules (7)

The seven description tasks correspond to garment tags S105, 320Y, 320, 202ls, 235, 202 and 213. The existing task definitions append HTML, not replace the entire description. S105 runs at the earlier schedule; the other six run later. Some definitions explicitly specify no added spaces. Preserve exact approved HTML bytes, append/prepend semantics, whitespace, and designer/product-specific content.

The native replacement must not hard-code one generic description for all products. Resolve the correct approved description fragment from the product's authoritative design/garment plan, keyed by stable product/design identity and garment profile. Preserve any product-specific copy already approved for that design. Apply idempotently: a repeated run must detect the exact fragment/receipt and never append duplicate HTML. If source copy is missing, ambiguous, or conflicts with current Shopify content, hold for review; never invent text.

### Size-specific prices (14)

The audited rules set these exact variant prices. Option matching must be exact and case-safe; do not use substring matching.

| Garment family | Variant option | Price (USD) |
|---|---|---:|
| S105 | 3X-Large | 23.99 |
| S105 | 2X-Large | 21.99 |
| 202ls | 4X-Large | 27.99 |
| 202ls | 2X-Large AND 3X-Large in one original all-conditions rule | 24.99 |
| 320 | 5X-Large | 45.99 |
| 320 | 4X-Large | 41.99 |
| 320 | 3X-Large | 39.99 |
| 320 | 2X-Large | 38.99 |
| 213 | 3X-Large | 23.99 |
| 213 | 2X-Large | 21.99 |
| 202 | 5X-Large | 27.99 |
| 202 | 4X-Large | 26.99 |
| 202 | 3X-Large | 23.99 |
| 202 | 2X-Large | 21.99 |

These are observed fixed-price rules, not a universal formula. Keep them as an explicit versioned policy table with product-family identity, exact option values, currency, and effective policy version. Do not infer prices for unlisted families or sizes. Preserve the unusual 202ls 2X/3X combined condition exactly until its intent is confirmed.

Austin approved the sequence in PR #35 comment 8236284475 for offline use. Compute from the matrix or independently verified immutable input. Never derive a surcharge basis from the current readback. USD 21.99 becomes USD 24.99 actual and USD 29.99 compare-at. The optional CLI argument `--shadow-receipt <new.shadow.json>` persists one immutable offline report with policy, identity, basis, current and target prices per variant. Identical retries verify the same file. Use a fresh filename for each changed readback. These reports cannot authorize a provider mutation or mark a journal operation complete.

### Compare-at price

The current rule sets compare-at to 120% of actual price, rounded to nearest .99. Define and test one deterministic decimal/currency rounding function (no binary floating-point drift). Decide and encode behavior when compare-at is already greater than or equal to actual, or when actual price changes. Preserve Shopify currency precision. Store the computed value and policy version in the durable operation receipt.

### Variant sorting

The current desired order is XS, S, M, L, XL, 2XL, 3XL, 4XL, 5XL. Implement as a deterministic option-order policy. Preserve variant IDs and SKUs; change only position/order. Unknown option values must be retained after known values in stable original order or held according to an explicitly approved rule. Never delete/recreate variants.

### Publication

The active task intends six destinations: Online Store, Facebook & Instagram, Shop, Faire: Sell Wholesale, Inbox, and Google & YouTube. Its original selection predicates include active status, `adjust`, and channel-availability exclusions. The saved schedule 299534 has four distinct publication filter identities and six distinct destination identities, but Hextom's editor rendered repeated generic “Shopify GraphiQL App” labels. Do not infer channel IDs from names or save the lossy editor state.

For the native Worker, resolve each destination from Shopify's authoritative publication/channel records by stable GID, verify channel is connected and eligible, and publish only to the exact approved destination set. Fail closed on missing/unknown channel, changed channel identity, unpublished product guard, or incomplete publication readback. Publication is an external write and needs its own durable claim, idempotency/reconciliation, and read-after-write verification. Do not publish the two products from Export 20304; they are explicitly Active and unpublished by design.

### Lifecycle tag cleanup

The current cleanup rule removes `adjust` when present. In the native system, treat `adjust` as a temporary request marker, not as proof of ownership or permission. Consume it only after all applicable description, pricing, variant order, and publication operations have completed and their receipts/readbacks are durable. Preserve all unrelated tags. Never restore `adjust` on completed products. Do not use the proposed Hextom legacy marker for Worker-owned products.

## Required native architecture

1. **Single owner and lifecycle:** extend the existing Production Worker; no parallel scheduler and no second writer. Integrate after Shopify product creation/identity verification and before the final completion receipt, while respecting the existing spreadsheet-first and completion-only fences.
2. **Authoritative policy inputs:** product-specific description fragments, garment family, price matrix, surcharge eligibility, compare-at formula, variant order, and publication destination IDs must come from versioned approved configuration / immutable design plan. Do not infer from product title or arbitrary tags.
3. **Durable per-product/per-variant operations:** add append-only operation intents and receipts keyed by shop GID, product GID, variant GID (where relevant), operation type, and policy version. Claim before external writes; recover uncertain outcomes by readback; never blindly replay an uncertain write.
4. **Idempotency:** calculate target state from immutable approved inputs, compare with authoritative Shopify state, and write only when different. Repeated runs must not duplicate description fragments, compound surcharges, reorder unpredictably, or toggle publication.
5. **Shared coordination:** use the existing workbook lock/leases and worker journals. Do not add a competing lock or bypass Artwork/affiliate coordination.
6. **Read-after-write:** verify description content, every affected variant price/compare-at, full variant ordering, exact publication destination set, and tag state before declaring maintenance complete.
7. **Failure handling:** bounded retries only for safe transient reads; uncertain mutations go to reconciliation. Missing policy, ambiguous identity, rate limits, incomplete pagination, channel drift, or source conflicts hold the product without marking completion.
8. **Observability:** record per-product operation IDs, policy version, before/after hashes, affected variant IDs, publication IDs, attempt count, timestamps, result, and recovery state. Never log credentials or customer data.
9. **Feature flags:** each native behavior must initially be disabled independently (description, price, compare-at, sort, publication, tag cleanup). Do not arm them or retire Hextom schedules until each capability is proven and separately authorized.
10. **Cutover:** run read-only shadow comparisons first; then synthetic/disposable tests; then a separately authorized narrowly scoped canary on an explicitly selected eligible product; verify all readbacks; only then request authorization to disable the matching Hextom rule. Do not disable Hextom or change products as part of this specification.

## Test matrix required before cutover

- Description: all seven garment fragments; exact whitespace; product-specific copy; repeated invocation; missing fragment; existing duplicate fragment; designer attribution; HTML normalization; concurrent retry.
- Pricing: all 14 exact rows; every unlisted size/family; exact option matching; currency rounding; Spangle composition/order; retries do not compound; actual price changed between attempts; compare-at recomputation.
- Variant ordering: all nine known sizes; unknown sizes; duplicate option labels; stable order; variant IDs/SKUs unchanged.
- Publication: six exact channel GIDs; disconnected channel; missing channel; partial publish; already-published destination; existing publication on a non-target channel; no publication for Export 20304 products; full readback and pagination.
- Tags: remove only `adjust` after all receipts; preserve every other tag; uppercase `Adjust` case semantics; missing tag; incomplete operation prevents removal.
- Recovery: process interruption before/after each provider write; timeout with uncertain result; repeated task invocation; concurrent Worker/Artwork/affiliate lock contention; Shopify throttling; incomplete catalog.
- Safety: completed Worker product never receives legacy marker; Hextom cannot match Worker products during coexistence; no duplicate export/product/variant; no journal rewrite.

## Evidence and unresolved decisions

- The 26 active rule inventory and details are documented in `docs/pr35-hextom-eligibility.md`.
- Hextom task notification emails confirm representative price, compare-at, variant sort, publication and tag-cleanup actions. These emails are historical evidence, not a complete immutable provider export.
- Hextom's read-only support request for schedule 299534 was sent to `help@hextom.com` on 2026-12-30. Await authoritative channel/filter IDs and a supported lossless editing/readback method. No response has been verified yet.
- The product-specific description HTML fragments and exact source of truth still need to be extracted and mapped from the original approved task definitions / design plan. Do not reconstruct them from truncated email snippets.
- Spangle policy is approved for offline comparisons only.
- Exact six Shopify publication destination GIDs and the four saved schedule filter identities require authoritative read-only verification.
- The paused Hextom SKU task stays paused and excluded. TEES-4 final SKU assignment remains sole owner.

## Change-control boundaries

This document is an implementation specification only. It does not authorize code deployment, Shopify writes, Hextom changes, marker assignment, schedule disablement, production flag changes, journal edits, or Hextom retirement. Keep PR #35 draft. Preserve Export 20304 and all its 60 final SKU assignments, both spreadsheet receipts and durable handoffs. Preserve existing artwork workers, Adult 11-inch / Youth 9-inch rules, grouping, spreadsheet-first, bounded progression, Artwork disabled, affiliate false, and batch 6240 quarantine.

Build and review this as incremental additions to the existing repository. Do not change the cumulative production release pins or install package while the existing Hextom safety gate remains unresolved.


## Owner clarification: Mockupify description is the base description

Austin clarified the content ownership model:

- The design description is entered in Mockupify as part of the artwork/design preparation flow. That Mockupify-provided description is the canonical base description and must be preserved.
- Hextom does not create the core design description. Its description tasks append additional repetitive/regurgitated product-specific text relative to the particular garment/product.
- The native TEES-4 replacement must therefore preserve the exact Mockupify-originated description and reproduce only the additional approved Hextom product-specific append content.
- Do not regenerate, rewrite, summarize, replace, or “improve” the Mockupify description. Do not derive a new description from the product title.
- Determine the exact Hextom append fragment and its product/garment selection mapping from authoritative saved task definitions or complete task receipts. The seven description rules identify garment families, but email snippets alone do not contain the full reliable HTML payload.
- Compose the final description deterministically as: original Mockupify description + the exact approved Hextom append fragment for that product/garment, preserving the Hextom spacing and HTML behavior. Apply idempotently so retries never append the same fragment twice.
- Store provenance separately for the base description (Mockupify source identity/hash) and appended fragment (Hextom rule/policy version/hash). Verify the final Shopify description by readback against that exact composition.
- If the Mockupify base description is missing, changed unexpectedly, or cannot be matched to its source receipt, hold the product rather than reconstructing it.

## Offline description comparison

The optional `description` field in the maintenance snapshot accepts `source` (shopId, productId, garment, designId string, baseHtml and baseSha256), currentHtml and `fragment` (html and spacing). Supply a verified original Shopify HTML snapshot bound to the Mockupify design. The existing grouped exporter checks the design text and designer credit against the initial Shopify rendering. Use those original bytes, including any leading space, instead of rebuilding HTML from design text. The offline input requires independent source authentication. A matching digest alone cannot establish provenance.

The Worker pins the seven decoded Hextom HTML payloads from the December 27–29 receipts. Preserve MIME CRLF and decode the HTML action once. The plain-text alternative collapses whitespace. S105, 320Y, 320 and 213 specify `none`. For 202, 202ls and 235 the receipt reports the default mode. For those three supply an independently verified prior HTML readback for the same design and garment in description.verifiedPriorHtml to establish an exact empty or single-space join. Plain text with no markup or trailing whitespace uses one ASCII space. Other bare bases remain held for default spacing. An exact existing composition is recognized without another append. Reports expose digests and state only. Source conflicts, altered fragments and duplicate copies stop comparison.

October 21 task receipts place the Spangle increase and multiple fixed-price tasks in the same minute. Aggregate counts cannot establish the sequence on a shared variant. The confirmed owner rule above governs offline calculations.

## Offline publication and lifecycle checks

Optional lifecycle evidence includes shopId, productId, exportId string, status, tags, scopes, complete, destinations, filters, connected, published and staged. Use publication GID arrays from independent Shopify reads. The shadow checks six distinct destinations, four distinct filters, connection coverage, absence of partial or staged publication, exact adjust, and product and publication read/write scopes. Export 20304 is protected. Supplied arrays cannot establish an authoritative mapping or ownership. Publication and tag removal stay disabled even when structural checks pass. Require actual verified app grants, exclusive ownership and durable operation readbacks before considering cutover.

## Grouped integration and cutover gate

The existing grouped cycle can exercise the maintenance sequence with a simulated journal, simulated providers and the rehearsal adapter. It rejects rehearsal adapters in production. Each child checkpoints an original snapshot, immutable plan digest, claim and verified readback per stage. Claims without a matching readback hold. SKU verification precedes content, six-destination publication and final adjust removal. Only a fully verified child reaches Pending Integrations and Master Input. The scheduled grouped production branch uses the separate Shopify adapter described below. The previous cumulative package contains no native maintenance.

Read-only evidence on December 30 identified nine publications and three Worker grants. The Worker lacks write_publications. Its current exact read-scope allowlist also rejects an unexpected fourth grant. Coordinate a reviewed scope transition before adding any permission. Observed text-ended HTML joins for 202, 202ls and 235 were 31, 25 and 30 single spaces respectively. Two markup-ended 202ls samples had newlines. Keep ambiguous joins held. The 202ls combined-size rule reported both conditions with zero changes. Historical 2X and 3X prices were unchanged on four products with corrected 4X pricing. Isolate any ambiguous option layout to that child.

### Reversible handoff

1. Before authorization, archive exact provider task IDs, enabled states, criteria, channel mappings, action payloads, trigger times and queued work. Preserve the separate paused SKU task. Require a current ownership inventory including pending exports and every outstanding adjust product. Refuse incomplete evidence.
2. At an authorized quiet boundary, fence admissions and drain or reconcile existing claims. Pause only the 26 reviewed maintenance tasks, retain their definitions, and prove absent queued, running and throttled jobs. Verify exclusion of every competing publisher and writer. Never edit the lossy publication rule.
3. Verify the reviewed candidate and installed rollback bytes, independent database backups and disposable restores, current workbook owner and leases, next-task margin, protected hours and provider evidence under the existing release runbook. Enable only the reviewed native scope after exclusive ownership is independently verified. Observe consecutive natural groups and both spreadsheet readbacks per product.
4. On drift or uncertainty stop new admissions and reconcile each exact claimed operation by readback. Fence native writes before rollback. Restore only reviewed binaries and configuration. Never rewind journals. Restore prior Hextom enabled states only after independent proof that no pending or completed Worker product can match, including adjust-tagged products. Otherwise remain fenced for reconciliation.

### Scheduled native path and cutover conditions

The existing scheduled grouped Worker dispatches SKU, description, prices, order, publication and cleanup individually. Uncertain claims require exact readback before further advancement. Existing completed exports are outside the cutover. Do not admit work while changing owners.

First install a reviewed scope-compatible reader under separate authorization. Preserve the existing app, installation, client identity and previous grants. Approve only the additive write_publications scope and read back all four scopes before enabling native work. Do not downgrade to a three-scope-only reader while four are granted.

TEES4_NATIVE_CUTOVER_FILE and TEES4_NATIVE_CUTOVER_SHA256 are absent by default. Both are required for the native path. The digest is mockupifyDigest of the parsed record. Version 1 binds shopId, installation, owner TEES4, approval, startsAt and endsAt in epoch milliseconds, the exact ordered destinations and the private fragments directory. Set hextomPaused true and outstandingJobs zero only after independent confirmation. The record attests ownership, it cannot detect an external operator reactivating Hextom. Keep the Hextom controls exclusive for the entire interval. Revoke the grant immediately on drift. Refresh before expiry without moving startsAt past an open export.

On rollback fence admissions first, reconcile outstanding claims and preserve all journals. Keep Hextom paused until every affected product is accounted for and excluded from repeat processing. Remove both cutover inputs together while idle and restore the scope-compatible fallback. Restore only approved archived non-SKU tasks after checking ownership and pending products. Never replay Shopify calls from a database snapshot.
