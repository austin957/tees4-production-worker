# Single-product cycle evidence, December 24, 2026

PR #35 remains a candidate only. No deployment or activation. The production journals and installed runtime differ from this branch.

## Scheduled recovery

Master Input row 543, SKU 2896513942-202, template 10679. On PRINTHOST (America/Chicago, UTC−6) the admission target ran from 14:46:36.433 to 14:49:11.436. Batch 6251 was claimed at 15:00:50.065 and acknowledged at 15:00:51.206. Upload was claimed at 15:15:58.688 and design 70526 acknowledged at 15:16:00.252. No export claim or ID. The pipeline ledger retained batch_created and design_uploaded with EXPORT_SAFETY_MARGIN at 15:30:04.006 (21:30:04.006Z).

The recorded publicationSafety interval starts at 1797343088462 (December 15 07:58:08.462 Central) and ends at Number.MAX_SAFE_INTEGER, the open-ended policy sentinel. Its minimum and the configured export margin are 60 minutes. At 15:30 only 44:55.994 remained before 16:15. The publication interval did not waive the separate daily cutoff. The prior guards allowed non-export preparation right up to their shorter checkpoint reserve. Single-step scheduling then consumed a separate 15-minute tick per operation.

The scheduled guard now forecasts three remaining ticks at admission, two at batch creation and one at upload. With a 60-minute margin the respective strict boundaries are 14:30, 14:45, 15:00 and 15:15 for export. The opt-in bounded path does not reserve future invocations. Normal dispatch checks remain authoritative. The forecast cannot guarantee latency. A cycle with no existing work can skip admission-only discovery when fenced. Reconciliation, existing claims, SKU and completion work keep their own guards.

At 22:00 Central (December 25 04:00Z) the clock permits reconsideration. Next operation is start_export only, after all normal independent checks including owner grant, current template, source, artwork, Shopify, publication, durable claims and exclusive batch membership. Never recreate batch or design. Candidate schema-2 evidence for 10679 expired December 20 14:19:54.185Z. The installed template reader handles standing expiry differently. Do not copy that relaxation or infer release authority. Keep 6240/20275 uncertain and quarantined.

## Read-only evidence

Run the following local report against scheduler files. Outcomes are counted by throughput.observedAt and stage events by at. The upper bound is exclusive. These are different populations. Malformed outcome files are counted across the directory because their date is unknown. Raw diagnostics, SKUs and provider bodies are omitted.

```powershell
node scripts/production-cycle-summary.mjs "$env:LOCALAPPDATA/Tees4-Production-Worker/logs" 2026-12-24T00:00:00-06:00 2026-12-24T15:46:00-06:00
```

63 native zero exits, one nonzero. Of 63 cycle reports, 61 had zero completions and two verified completion. Of 238 actual target results, 96 required Mockupify reconciliation, 33 lacked originals, 33 failed HTTP reads, 31 lacked supplier mappings, 14 had artwork revision mismatch and 11 lacked acceptable descriptions. No observed lock issue in sampled structured events. No inference of zero lock latency. Queue snapshot had 1,135 awaiting export (1,134 without a registered SKU), 52 awaiting binding and five manual review. These counts do not establish production eligibility.

The 33 HTTP failures all affected -320 with no matching registered SKU. Thirty ended in MOCKUP_ONLY_ARTWORK_INITIAL and three in STANDING_ARTWORK_PRODUCTION. The path is standingCatalogReader → catalog list/detail → standingTemplateMetadata → schema-1 verifyTemplateReference → GET /api/exports/20216/. The prior authenticated read returned 404 for this retained reference. This explains a reproducible failure path. Historical status and body were discarded, so the exact response for each failed run cannot be certified. Do not treat product-detail fallback (404/405) as permission to ignore a missing export. New phase_c_provider_read_failed events include phase, typed GET failure, route, status and SHA-256 of method plus path/query. They omit headers, raw query, response text and credentials. Dispatch claims remain separate. No retry was added.

Artwork last ran December 23 at 16:02:02 and exited 1 at 16:13:07.813. Its final report included 181 PRODUCTION_WINDOW issues and separate source and size holds. The 120-second reserve starts at 16:13. Task history retained only from December 24 07:59:31, so no actor or cause of disabling can be established. The installer Pause action disables future runs. Exit 1 alone does not establish a disable action. No independent scheduled replenishment while disabled. Existing 278 verified upload claims remain available subject to revalidation. Legacy inline admission can still use its authorized artwork path. Spreadsheet-first requires an existing receipt.

## Measurements

Nine completed exports 20268, 20269, 20270, 20280, 20283, 20284, 20285, 20290 and 20291 had median batch-claim to completion 2,685 seconds. Median batch to upload claim 910 s, upload to export claim 1,106 s, export claim to first verification 660 s. These include waiting. Batch and upload claim-to-ack medians were 1.299 and 1.909 s. Eight recorded export acknowledgments took 4.465–13.291 s. Tracking to final receipt took a median four seconds. The main elapsed delay is between scheduled invocations.

Observed completed stage medians were 39.792 s registration (3), 10.143 s initial mockup (113), 6.960 s final mockup (17), and 6.654/6.597 s initial/verification Shopify indexes (179 each). Nested stages are not additive. Keep both fresh Shopify reads on actionable admissions.

On Windows Node 24.16.0 the offline 1,191-row fixture returned identical ordered digests before and after indexing. Alternating 11 measured selections after two warmups gave medians 63.21 and 49.83 ms. Four calls with identical synthetic 750-square RGBA input took 18.844 s uncached and 4.710 s with the admission-local encoding cache, with identical output hashes. These are offline measurements only. Each pass still checks fresh evidence and source bytes. No concurrency, cadence, flags or approval changes.

Before release, resolve template evidence and missing schema-1 reference, reconcile installed drift, verify the independent Artwork scheduling decision and rerun release gates. No automatic restart or deployment.
