## December 25 throughput evidence for the existing store

Candidate runtime a681c4d622346199ee4ad755c9a6d7a529610b9d. Production remains NO-GO. No development-store work or new product test. The following fixed cohort supersedes the earlier rolling nine for this comparison. Source is the nine archived exports, ordered by ID. Join mockupify_writer_events.production_local_registration_approved.at to journal.trackedCompletion.completedAt by correlation. Intersect paired worker_process started/exit intervals in logs/cycle-*.stderr.log with that interval. Worker time includes provider calls and any other work in those processes. Export observation is acknowledgment to first recorded read, including time the Worker was idle. Other idle excludes that overlap. All durations below are ms.

Export | Admission to receipts | Worker | Other idle | Export observation | Pre-export details
---|---:|---:|---:|---:|---:
20290 | 3446620 | 419388 | 2397562 | 632676 | 222192
20291 | 3308144 | 422410 | 2250668 | 637493 | 217988
20292 | 26808752 | 619474 | 25565924 | 626082 | 211592
20293 | 3333902 | 427055 | 2271002 | 638946 | 208797
20294 | 3301213 | 418914 | 2237863 | 648407 | 206742
20295 | 3391301 | 433142 | 2324577 | 636818 | 217487
20298 | 3329752 | 425222 | 2250970 | 657434 | 192820
20299 | 3332001 | 402469 | 2278614 | 654935 | 204899
20300 | 3298644 | 448961 | 2221169 | 631399 | 211664

Nearest rank p50/p90 in seconds, including 20292 across blackout. With n=9 p90 is the maximum.

- Admission to receipts 3332.001 / 26808.752. Excluding the one crossing the window, 3329.752 / 3446.620.
- Worker 425.222 / 619.474. Other idle 2271.002 / 25565.924. Observation lag 637.493 / 657.434. The actual instant of provider readiness is unknown.
- Pre-export SHOPIFY_PRODUCT_DETAILS 211.592 / 222.192, 373 requests each from last progress counts. Two additional nine-request detail stages in the 20292 interval. Historical end-to-end GraphQL totals were not recorded. Candidate metrics now include scoped request, retry, throttle and wait totals and separate detail counts.
- Nine completions over 70,947.723 seconds from first admission to last receipt, 0.457/hour wall time or 0.645/hour excluding the 345-minute protected window. This includes gaps between products. No live improvement claim.

### Priorities

1. Remove redundant details. Same verified shop, complete initial and final index, changed-variant owners with two-second overlap, live SKU-prefix owners, two independent detail reads of all relevant, journal and changed IDs. Multiple hits now use two batched passes including continuations. One one-page candidate uses two detail requests instead of the historical full 373. Two 44-page indexes and independent owner reads remain. Above 60 candidates, missing/expired/incomplete projection or unsupported prefix falls back to full uncached verification. Contradictions, throttling and incomplete provider coverage stop work. Never certify absence on partial data.
2. Existing bounded creation follows durable batch and upload acknowledgments in the same pass when authorized. Historical median claim gaps were 911.956 s batch to upload and 1097.344 s upload to export, including work. These are opportunity bounds, not additive savings. No extra ticks or expanded authorization. Poll 15/30/60 then five 90 and two 60 second intervals, subject to the existing 12-minute invocation cap and reserve. Zero-overhead final probe shifts from 645 to 675 s. Real overhead can truncate it. Final SKU verification and both independent readbacks remain in the ready pass.
3. Saved production_queue contained 1192 items. 59 awaiting binding, five manual (two unresolved dispatch, one source conflict, one product not found, one export reconciliation). Of 1128 discovery candidates, nine protected, three reserved, 35 unsupported garment, 180 held for 10681. The other 901 split 188/175/158/181/199 across 10679/10680/10682/10683/10684. Authorization evidence is the largest common gate. Zero currently cleared for dispatch. These are saved classifications before per-row artwork and provider rechecks. No evidence for a separate transient provider error count. Queue logs now count hold reasons and avoid a second artwork priority sort unless retries were recovered. Retain verified preview reuse and source revalidation.

### Projection and offline benchmark

A full publication stores exact variant ID/SKU pairs including missing or unexpected values, metadata lookup keys and full detail digest. Per-product checksums bind all keys to shop, version and snapshot times. Older sidecars rebuild with no schema change. Within a connection invalidate integrity memo on any external SQLite commit or local replacement. Maintenance reuses only matching digests outside known and changed IDs, brackets with variant changes and retains the original 24h expiry anchor. New and changed products are read through immediately, persisted on complete discovery. Scheduled spreadsheet-first only. Legacy final export still requires complete details. No cached approval or modification to the 6240 quarantine.

After npm run build in a fresh PowerShell, run

```powershell
$env:TEES4_SYNTHETIC_BENCHMARK='1'
node --disable-warning=ExperimentalWarning --test --test-name-pattern='sealed incremental' dist/test/production-preparation.test.js
Remove-Item Env:TEES4_SYNTHETIC_BENCHMARK
```

Synthetic Windows Node 24, 4354 products, 423418 variants, real SQLite and in-memory provider. Cold discovery 4354 product reads / 4553 ms, unchanged maintenance 0 / 6687 ms, one variant-only edit plus one creation 2 / 9104 ms. Local validation increases CPU and disk work. Targeted first and repeat checks each made two product reads in 1739 and 54 ms respectively. No Shopify latency included. New test data has no continuation pages. Do not subtract simulated times from historical wall time.

Before release reconcile installed state, registration and recovery evidence, current grant and publication protection, fresh idle host checks and authorized restore verification. Measure real sub-30 and then sub-20 minute medians only on separately authorized live production. No changes to switches, cutoff, margin or locks.
