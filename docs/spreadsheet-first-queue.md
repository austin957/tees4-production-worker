# Spreadsheet-first Worker queue

The draft stages spreadsheet-first selection behind `TEES4_SPREADSHEET_FIRST_QUEUE=true`. It applies only to the ordinary scheduled Worker on the standing continuous creation policy. Leave the switch and bounded progression off during review.

## Queue and authority

- Master Input provides the current Product SKU, Artwork SKU, garment, colors and completion state. The standing grant supplies independently approved template and price. Preparation checks template metadata, live color availability, supplier mappings, and the reviewed retail price.
- The selector preserves the existing reviewed artwork-ready and last-attempt priorities with physical sheet order as the tie-breaker. Exact Product SKU determines queue identity, with artwork, garment and template included in its durable key. Source evidence excludes the physical row number for comparison across movement. Registration and workbook writes still bind the exact current physical row, with the existing row-specific source digest.
- The independent periodic `production-discover` command refreshes the existing catalog and source reconciliation snapshot. The draft accepts only its complete, unexpired evidence. Unseen or changed source records wait for this maintenance scan. Historical Shopify identity evidence remains a hold. Preparation rejects a changed periodic assignment before trusting the rebound row.
- The first Master Input read happens before workbook acquisition. The Worker reruns selection with a fresh sheet read while holding the existing workbook fence and Worker SQLite lease. It uses verified Artwork handoffs and leaves missing receipts for ordinary Artwork processing. It preserves the existing workbook write tracking and exact-owner recovery.
- Exact Shopify search covers the base SKU and each reviewed final variant SKU. The export gate additionally covers the current design's expected temporary SKUs. The adapter reads every search page, compares SKU strings exactly, rejects search warnings, checks returned owners directly, and repeats the search and shop identity verification. A verified conflicting SKU is a row-local admission hold. Unfinished pagination, uncertain writes, and conflicting or incomplete provider evidence stop advancement.
- Existing acknowledged exports take priority. The scheduled mode routes one exact journal-bound export through the inherited PR #31 completion-only dispatcher. It requires exact claim and acknowledgment receipts. The cap covers Shopify finalization through verified Pending Integrations and Master Input writes. Additional or uncertain operations stop new creation. PR #28 progression remains separately controlled and does not run for completion-only operations.

## Checkpoint and rollback

The sidecar at `<production queue path>.sheet-checkpoint.sqlite` has its own SQLite application ID and schema. It stores workbook identity, candidate identity, row location, source fingerprint, state, template, journal association when known, the last successful exact SKU verification, and hold and retry information. Current checks supersede saved observations. The sidecar never authorizes provider mutations.

Back up the production journals and sidecar through SQLite's consistent online backup API or while quiescent. Check each backup with `PRAGMA quick_check`. Existing queue and Worker schemas retain their previous versions. Keep the sidecar on rollback. With the flag off, the existing route resumes and current journals continue to govern settlement. Any binary rollback after provider activity must preserve the current journals and reconcile outstanding claims before resuming dispatch. Restoring an older database over a journal with a newer provider claim would discard its dispatch evidence.

## Benchmark

Run `npm run build` followed by `node --disable-warning=ExperimentalWarning scripts/benchmark-sheet-queue.mjs`. Three Windows replica comparisons used 403 Master Input rows, 4,267 products and 415,973 variants. The harness ran actual full discovery on a cold catalog and the new selector plus exact-owner verification using a previously completed reconciliation. Provider transports were simulated.

| Median or count per run | Cold full discovery | Spreadsheet selection plus exact verification |
| --- | ---: | ---: |
| Elapsed | 7,517.6 ms | 105.3 ms |
| Selection alone | — | 25.6 ms |
| Simulated Shopify calls | 514 | 6 |
| Index requests | 86 | 0 |
| SKU search requests | 0 | 4 |
| Catalog variants inspected | 415,973 | 0 |

The cold comparison measures the selection path. It excludes registration, provider writes, export acknowledgment, final-SKU work, workbook lock hold, and Windows mutex hold. It also excludes the warmed production catalog-cache path, so it cannot predict clock-hour throughput. The draft still uses the existing broader Shopify metadata and SKU coverage at preparation, registration, and export. Shopify search pagination does not independently prove that a fresh blank-SKU or mismatched-SKU record is absent. The dedicated checks therefore supplement these existing safeguards.

## Canary review gates

Resolve the remaining design and evidence before asking for a live activation. Demonstrate parity for catalog-title, handle, artwork-tag and unexpected-SKU evidence with a complete offline maintenance projection and authoritative reads of relevant changes. Rehearse the integrated scheduled path from admission through both spreadsheet readbacks, including loss of acknowledgments, provider drift, competing locks and rollback. Measure end-to-end lock and mutex ownership separately using disposable coordination and scheduled launchers. Obtain independent review and green Linux and Windows CI for the exact release commit.

Any later production canary requires a separate approval for an exact commit and a named ordinary invocation outside the 4:15–10:00 PM Central protected window, with more than 60 minutes to the cutoff before export. Verify task identity, idle and lock state, lease, journal integrity and consistent backup, pending provider evidence, and rollback build before activation. Observe one new product and one outstanding export at most. Retain the claim and allow only exact completion after export acknowledgment. Stop on uncertainty, source drift, or any unexpected claim. Restore the feature flags and launcher at the first safe idle boundary. Count only fully verified Shopify products with both spreadsheet readbacks.
