## Grouped production candidate 87b4f1a337d9bb74b9b5905eb5bdb36c80dfe800 (OFF)

This supersedes the simulator-only notes below. The sole production destination is the existing verified TEES-4 shop. No alternate store, grant renewal or test dispatch is authorized. The scheduled branch in production-cli calls production-export-group only for explicit live spreadsheet-first execution. TEES4_SHARED_ARTWORK_EXPORT remains OFF. Enabling would additionally require the absolute TEES4_SHARED_ARTWORK_GRANT path and TEES4_SHARED_ARTWORK_GRANT_SHA256 (canonical mockupifyDigest), exact Grant fields in src/production-export-group.ts, reviewed placement digests, current schema-2 template evidence, standing and writer authority and all ordinary locks, eligibility, timing, duplicate and publication checks. One grant pins one leading group of 2-4 plans. Do not synthesize a grant from the configuration approvals.

Authenticated GET /api/schema/ SHA-256 5ab6fafc4c0a5402e99f978ff6c95d324b12b74fba1c0c9d8d37f7d939b0b9b7. ExportCreateRequest requires batch and colors (1-500). No per-product metadata array. Keep existing status behavior (default active), require independent publication evidence. Only a common design payload with individually verified template-derived product titles is representable. Hold incompatible source metadata. The contract allows the union of IDs but does not establish collision handling or separate successful products. Never infer a child from order, title or SKU. Inspect exact returned IDs and variant options before assigning each row's final family. Hold uncertain dispatch without replay, keep every sibling receipt and reserve pending IDs.

Read-only recheck of 1,191 Master rows found 6624625722-235 at 304 and 6624625722-320Y at 306, neither completed or in Pending Integrations. Original Drive v4 SHA-256 39966d78ae34fa184007ff19bf1bd5ceb457f4dcb6a43202e7f8b8be754dea43. Both Youth derivatives df2bcaa26b063cb530858e3bc88fcf94592a7ed3f38b79928b17111934ec791f and upload previews d3ead40d0b9d948677753c2fa4ff13719e0febf6d750558bf006b6ffa85e54f6 matched. Catalog and supplier mappings matched. Dashboard print areas matched docs/pr35-owner-evidence.md for 10680 ($17.99, 25 variants, 20151/20161/20160/20179/20180) and 10682 ($29.99, five variants, 20213). Five possible overlapping initial values. Both installed reviews expired December 20. No eligible substitute with current evidence. Recheck before admission.

### Offline comparison

Nine historical single-product traces had median registration to completion 3332.001 seconds and nearest-rank p90 26808.752 seconds including waits. No live grouped timing exists. The synthetic 30-variant restart test took 93 ms initially and 549 ms after the receipt recovery correction on Windows with fake providers. For the model below S sums batch and upload claim-to-ack plus export claim to first observation. T is first observation through completion. All values in ms. Compare 2(S+T) with S+2T. This assumes identical provider latency, excludes scheduler gaps, artwork time and admission costs, and cannot predict live throughput. Median pair time falls from 1343298 to 696272 ms (1.93x theoretical throughput). Preparations fall from two to one and creation POSTs from six to three.

| Export | S | T | Separate | Shared | Historical total |
|---|---:|---:|---:|---:|---:|
| 20290 | 642601 | 24061 | 1333324 | 690723 | 3446620 |
| 20291 | 645375 | 23657 | 1338064 | 692689 | 3308144 |
| 20292 | 638674 | 25247 | 1327842 | 689168 | 26808752 |
| 20293 | 648020 | 24126 | 1344292 | 696272 | 3333902 |
| 20294 | 655344 | 27155 | 1364998 | 709654 | 3301213 |
| 20295 | 646309 | 25340 | 1343298 | 696989 | 3391301 |
| 20298 | 668853 | 24893 | 1387492 | 718639 | 3329752 |
| 20299 | 662802 | 25785 | 1377174 | 714372 | 3332001 |
| 20300 | 642060 | 25596 | 1335312 | 693252 | 3298644 |

## Earlier engineering record

# One artwork, multiple garment products

## Contract and evidence

On December 24, 2026 a GET of the authenticated [Mockupify OpenAPI 1.0 schema](https://mockupify.io/api/schema/) returned SHA-256 93646463e9d20f541afd741a62e01c26a9c7793d5d3dd6f0e7d584a63fc59023. The create-export operation creates a separate Shopify product for each design and selected template. ExportCreateRequest accepts batch, 1–500 catalog color IDs and optional product_status (active by default, or draft). There is no template array, per-target metadata or per-row size selector. The existing request omits product_status. There is no change to publication policy.

Keep exactly one design in the batch. One multipart upload has one title, description, extra title, vendor, tag set, price adjustment and design reference. Reject incompatible fields. Project each approved template's metadata separately. The shared adjustment must be zero. Require the exact catalog sizes and retail matrix for each color. The read-only catalog showed 67 Adult Shirt colors (10679) and 32 Youth Shirt colors (10680). No selected template color ID was owned by multiple templates across the catalog check of the six configured mappings.

Poll GET /api/exports/{id}/. Match products by design ID, design reference, product.id (template) and each exact color set. Check product status, numeric Shopify ID, GID and scoped errors. A failed product may already have a Shopify ID and missing variants. Reserve that identity and hold the garment. Never correlate by response order, title or a temporary SKU alone.

The December 24 read-only sample returned 1,191 Master Input rows. Applying spreadsheet-first candidate selection to the current registry with unreconciled rows permitted for screening gave 1,088 candidates and 353 artwork keys with distinct garments. All 353 matched on source artwork name, title, description, vendor and tags. None included both an Adult and a Youth garment under one artwork key. These are candidate counts only. Distinct artwork keys cannot be paired just because a title or image appears similar. Sixty-six stored export-read events across 56 export IDs contained zero multi-product details.

## Implementation and boundaries

The simulated adapter adapts the parent and child journal, SQLite conflict guards and reconciliation checks from [PR #23](https://github.com/austin957/tees4-production-worker/pull/23) and [PR #34](https://github.com/austin957/tees4-production-worker/pull/34). It uses the existing standing policy, spreadsheet-first selection, pipeline lease, workbook coordination and normal request budget. No separate pilot approval, live launcher, production schema migration or transport was introduced.

1. sharedArtworkCandidates groups two to four eligible queued rows by artwork SKU. The normal CLI reports a diagnostic count only. runSharedArtworkCycle accepts isolated adapters and a provisioned rehearsal Store. It acquires the shared workbook fence before the SQLite lease. The original registry, other claims, outstanding exports and historical quarantine still apply.
2. Prepare once for the leading group, build one reviewed plan per row, and reject moved or incompatible assignments. Verify a common original and identical approved PNG, designer and upload fields. Keep each variation independently attested. Adult and Youth can share only if their actual approved mockup bytes and provenance agree. Reopening a pending group skips preparation. If needed, reload the prepared image by its recorded hash.
3. Commit one claim before each provider operation. Check exclusive batch membership, current sources, reviewed placements, publication interval, protected hours and 60-minute margin. Uncertain or dispatching claims can only take the readback path. A partial or ambiguous response cannot recover an uncertain export. Batch 6240 remains permanently reserved.
4. Preserve a child per SKU, row, template and product. Reuse checkProduct, postExportSkuHandoff, directSkuTargets, the SKU request builder and the Pending Integrations and Master Input writers/readbacks. A successful child keeps its own final variant IDs and completion receipts. Partial success never reopens a completed child. No new group can claim the slot while a child remains incomplete. There is no grouped cleanup operation.
5. Synthetic Adult Shirt and Youth Shirt fixtures use separate -202 and -235 families and fixture prices only. The larger fixture exercises 76 variants with 32 overlapping temporary values. A simulator cannot establish real provider collision handling. See test/mockupify-export-group.test.ts.

## Release status

Simulation only. Do not provision these tables in an installed Worker. Before considering live integration, require independently approved common derivative and placement evidence, current per-template authorization, evidence for overlapping temporary SKU behavior, coordinated live journal migration, registry/preflight awareness of parents and children, and a schema-compatible rollback rehearsal. PR #34 showed why reverting only binaries after schema change is unsafe. Keep the last reviewed production baseline and rollback artifacts isolated. No live test, installation, cleanup or deployment is authorized.
