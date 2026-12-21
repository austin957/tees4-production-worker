# Spreadsheet-first Worker queue

This draft applies only to ordinary scheduled Worker invocations on the standing continuous creation policy when `TEES4_SPREADSHEET_FIRST_QUEUE=true`. Bounded progression has its own switch and remains independently controlled. The default uses the existing Worker path.

## Queue, source and recovery

- Master Input supplies the current Product SKU, Artwork SKU, garment, colors and completion state. The standing grant supplies the reviewed garment template and price. Preparation verifies template metadata, live colors and sizes, supplier mapping, artwork receipt and retail price.
- Existing artwork-ready and last-attempt priorities precede physical sheet order. The queue sidecar recovers prior attempt timing if the main ledger has no attempt. The current source fingerprint must confirm the sidecar entry. Duplicate Product SKUs, completion, changed source, existing claims and unreconciled provider writes cannot be treated as new work.
- The first sheet read occurs before workbook acquisition. Selection and the source binding are checked again under the existing workbook fence and Worker SQLite lease. A new row can advance from live source and fresh identity verification. It does not inherit a negative result from a historical discovery scan.
- Before registration, stable identity permits rebinding a moved row after checking its full source fields. Once registered, a move before export holds dispatch. For an exact acknowledged export, the Worker can resolve a unique moved row without rewriting the original handoff, journal correlation or approved plan. The original source fingerprint is reconstructed using the original row number. The current row number is used for completion only after fresh readbacks. A duplicate SKU, a second move or an edited source stops completion.
- One acknowledged export has priority through direct SKU finalization and verified Pending Integrations and Master Input writes. The existing PR #31 completion-only dispatcher rejects every Mockupify mutation on this path. A lost Shopify response can settle from exact readback. The existing workbook fence remains held when a Sheets mutation response is uncertain. Its established recovery safeguards still apply.

## Shopify identity coverage

The maintenance command `npm run worker -- production-discover --summary --identity-projection` builds a complete catalog projection in a separate SQLite database. It uses fresh product detail reads for the projection. The scheduled path initializes or refreshes the projection and queue together when absent, expired, or missing a complete discovery snapshot. The projection expires 24 hours from the start of its full scan. Keep maintenance outside the protected operating window. An incomplete or failed scan cannot publish a fresh projection.

The projection indexes product GID and version, normalized title and handle, exact artwork tags, garment and color combined with vendor or shared tags, and exact SKU and hyphen-delimited SKU prefixes. These cover the legacy candidate matcher even for blank SKUs, provider temporary SKUs and unexpected suffixes. The existing metadata matcher still makes the decision on authoritative product reads.

Preparation, local registration, operation review and export gates use a fresh product version index, a paginated Shopify variant-update search from the projection's start with timestamp overlap, and fresh literal SKU-prefix searches. The Worker reads related and changed products directly and independently verifies their variant identities. It repeats the index and variant/prefix searches before accepting coverage. Changed, missing or contradictory responses hold. Missing or expired projection, disappeared relevant records, and more than 60 relevant or changed products use the existing fresh full-catalog path. The Worker also searches the exact reviewed base and expected final SKU set before new admission and adds the acknowledged design's temporary SKU set before export.

The isolated tests verify that candidate results match the broad matcher on the exercised identity cases. Shopify's documented search filters and response warnings are validated in fixtures. Real indexing delay, installed-shop scope and latency still require evidence under a separately approved canary. [Shopify variant filters](https://shopify.dev/docs/api/admin-graphql/latest/queries/productVariants) · [Shopify search diagnostics](https://shopify.dev/docs/api/usage/search-syntax)

## Checkpoint, backup and rollback

The spreadsheet checkpoint at `<queue>.sheet-checkpoint.sqlite` stores workbook and stable product identity, source fingerprint, row location, template, journal association, attempt time, holds, and previously verified SKU evidence. The selector only reuses a matching attempt timestamp. No saved Shopify result authorizes a mutation. The identity projection lives at `<queue>.shopify-identity.sqlite` and publishes complete snapshots in a single transaction. Both sidecars have independent SQLite application IDs. Existing Worker and queue schemas retain their previous versions.

Before any activation, take consistent SQLite backups of the Worker, queue, Artwork journal and both sidecars. Use the SQLite online backup API or copy a quiescent database with its required files. Check backups with `PRAGMA quick_check`. Roll back by disabling the queue switch and returning to the verified current installation. Preserve all newer journal claims and receipts. Never restore an old database over a newer provider claim. Both sidecars can be retained on rollback. Tests exercise process exit after checkpoint commit, reopen, backup, row movement, source invalidation, and acknowledged-export restart.

## Workflow rehearsal and benchmark

Build with `npm run build`. Run `./scripts/benchmark-sheet-workflow.ps1 -Runs 3` on Windows. It compares a warm-cache legacy path and a completed spreadsheet projection with 403 Master Input rows, 4,267 existing Shopify products, 415,973 catalog variants and one product with five exact final SKUs. Both fixture paths use bounded creation and actual registered-writer, journal, SKU finalization and tracked spreadsheet writeback code. Competing-lock behavior is tested separately through the scheduled command. The fixture uses disposable transports and opens the Worker database again after export acknowledgment.

The output reports selection and maintenance separately, time from selection to export acknowledgment, time through both completion readbacks, catalog index pages, detail batches, variant searches and variants inspected. The workbook measurements cover the bounded dispatch and completion callbacks using the real coordination helper and a synthetic workbook. Native Windows mutex timing covers each isolated benchmark child, including its maintenance, startup and shutdown. The replica does not include the ordinary scheduling delay, external provider latency, importer traffic, or real provider clock behavior. It does not establish Shopify completions per eligible hour.

| Three-run median or per-run count | Legacy warm-cache route | Spreadsheet-first route |
| --- | ---: | ---: |
| Maintenance elapsed | 1,874 ms | 3,738 ms |
| Selection elapsed | 1,099 ms | 30 ms |
| Selection to acknowledged export | 8,404 ms | 578 ms |
| Selection to fully verified completion | 8,483 ms | 663 ms |
| Creation workbook fence interval | 2,979 ms | 170 ms |
| Completion workbook fence interval | 68 ms | 74 ms |
| Native mutex ownership, whole fixture process | 11,073 ms | 5,403 ms |
| Catalog index pages | 688 | 602 |
| Catalog detail batches | 427 | 0 |
| Variant-change, prefix and exact-SKU requests | 0 | 32 |
| Catalog variants returned in detail reads | 415,973 | 0 |

The fault rehearsal covers moved and duplicated source rows, source changes before export, provider drift, lost final-SKU acknowledgment, Sheets acknowledgment loss, and exact recovery of the journal. An uncertain Sheets response retains the workbook fence even when readback is complete. Treat that as a protected recovery case rather than a safe release.

## Activation requirements

Keep the PR in draft through independent review and exact-commit Linux and Windows CI. A later canary requires separate authorization of the exact commit and a named ordinary invocation outside 4:15–10:00 PM Central with more than 60 minutes to the export cutoff. Verify task identity, idle state, shared lock, leases, consistent backups, current journal and provider evidence, required permissions, and the verified rollback build. Observe one product and one outstanding export at most. If any provider result becomes uncertain, stop new creation and preserve its claim. Count a completion only after all final variant SKUs and both spreadsheet readbacks verify. Production installation, schedules, other draft PRs and provider records are outside this development change.
