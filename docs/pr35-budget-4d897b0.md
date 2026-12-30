# PR 35 cumulative request-budget candidate

Staged only. The 2026-12-30 07:45 Central natural cycle failed at CANDIDATE_CATALOG_VARIANT_CHANGES after INITIAL_INDEX. SHOPIFY_PAGINATION reported incomplete changed variant-owner coverage after 4,610 ms, well inside the 180,000 ms limit. The original log lacks cursor telemetry. A read-only replay using the installed reader and same snapshot boundary returned 25 successful pages, 2,500 distinct variants and hasNextPage true. This reproduces cap exhaustion without proving the original cursor sequence.

The installed runtime propagates that failure. The existing bed69d0 correction in 4d897b0399e1ba1a0fdcc9664330ecb0fbcdb6a1 discards incomplete candidate deltas and requires fresh uncached full verification. Discovery cannot reuse details after an incomplete initial delta. Verification drift and incomplete full reads still stop progress. Preserve duplicate identity checks and the owner's SKU-only policy. Never accept a partial catalog. Full reads may consume more time.

Independent review cleared staging. Both grouped description normalization (1dd0c768) and Sheets render forwarding (4d897b0) are included. Only the group module and its test differ from the bed69d0 kit. All 206 files matched the build allowing seven unchanged line-ending differences. All 205 rollback files matched the installed runtime byte for byte. Windows Node 24.16.0 typecheck and build passed, 722 tests passed and two skipped. Extracted candidate passed 38 grouped, catalog and pagination tests. No live candidate run.

## Local kit and SHA-256

Use coverage/release-budget-4d897b0 and the Windows CRLF manifest in config/pr35-release. Preserve earlier kits.

```text
5A5EAFEA67698E06CB374D0BDFEE0A5ED15899D89995395EA2A11886144A775E  candidate.zip
C3FC3275BAFFF9505132C521F02413DD9B0F0DD645FDD7FD6F6C859F144F3BE7  runtime-budget-4d897b0-win-node24.json
836BF06E7341CA2B296F3E32159823424E6003427529B002AACFA5EEF79F6666  rollback.zip
27CD192E854993DD56424D332D140E1A9AACC80B3DB0B16AC5CC07F42A4CD429  rollback.json
E9F2F5CC1C1D60463A11DDB45B25EDA19937375A8B17C211286457BFBF2E606A  Swap.ps1
```

## Release gate

Separate owner authorization required. Apply every fresh maintenance and reversal requirement in [the budget runbook](pr35-request-budget.md) and its referenced runbook, substituting only this kit, pins and suffix. Never run the earlier installer. Verify live inventory again. Require more than 180 seconds before the next trigger and exclude 15:15 through 21:59 Central. Preserve grouping, spreadsheet-first, bounded progression, affiliate off, Artwork disabled, Worker enabled and batch 6240 quarantine. Resolve [Hextom exposure](pr35-hextom-eligibility.md) before unattended rollout.

In the verified elevated interactive Windows PowerShell 5.1 console use only the authorized mode of .\coverage\release-budget-4d897b0\Swap.ps1 with -Mode Install and Install-4d897b0, or separately approved -Mode Rollback and Rollback-4d897b0. Preserve dist.pre-4d897b0 for reversal. Immediately restore CurrentUser Undefined in finally and verify all five scopes Undefined and effective Restricted. Verify inventories and unchanged production state. Never rewind journals or the budget ledger.

Observe natural triggers only. For each cycle record distinct newly completed product GIDs from first durable child completions, verified against all Shopify variants and both spreadsheet receipts. Confirm artwork reuse, distinct products per group and progression to later groups. Include zero and failed runs. Report per-cycle counts and total distinct completions divided by elapsed wall hours across consecutive scheduled intervals, separately identifying protected time, holds and uncertain claims. No throughput estimate from fixtures.

## 08:15 Central pagination evidence — 2026-12-30

Cycle 99540f2e251f499d9b211625fbdadba7 completed MOCKUP_ONLY_ARTWORK_INITIAL in 5,091 ms, verified the shop and completed CANDIDATE_CATALOG_INITIAL_INDEX in 8,573 ms. The first CANDIDATE_CATALOG_VARIANT_CHANGES failed in 4,776 ms against a 180,000 ms deadline. The installed reader propagated SHOPIFY_PAGINATION ("Changed Shopify variant-owner coverage is incomplete.") before any fallback. The process exited 1.

The saved identity snapshot started at 1798578319703 and finished at 1798578578101. The reader subtracts 2,000 ms from the start, giving an inclusive lower bound of 2026-12-29T21:05:17.703Z. The 08:15 logs do not record per-page counts, cursors or hasNextPage. A separate earlier read with this watermark returned 25 linked HTTP 200 pages of 100 unique variants each with hasNextPage true on page 25. It demonstrates the cap condition. The specific 08:15 termination branch remains unknown.

Run `node --test scripts/pr35-pagination-0815.test.mjs` against built output. The offline regression uses synthetic cursor chains at the observed watermark, actual stage error propagation and the duplicate preflight. Both archives were separately extracted and the same tests run with only the import root redirected. The 205-file rollback reproduced six pagination failures. The 206-file candidate passed all six, including cap exhaustion on either delta, repeated or missing cursor, missing continuation flag and incomplete full-read rejection. A separate offline prepareProduction check used the packaged preparation fixture. Rollback stopped at the initial delta. The candidate discarded partial results, verified shop identity, read a new index, inspected 4,358 synthetic details, verified the index again and held the last product as PREPARATION_SHOPIFY_DUPLICATE. No provider traffic.

A failed variant stage can still appear in the candidate logs. Look for the subsequent full-scan stages and final command outcome. Partial coverage never clears a write. No live throughput or execution-time guarantee follows from these tests. Use the unchanged pins and release gates above.
