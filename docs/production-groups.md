# Artwork SKU group planning

`production-group-plan` reads the authoritative Master Input and the existing queue and worker registry. It produces a review packet for one Artwork SKU or a summary of all groups. The command has no write mode. Existing Product SKU correlations, plans, receipts, journals, SKU operations, and completion states retain their existing meaning.

## One-run review on Windows

Run from the built worker checkout and the Windows session that already has read access and the existing SQLite paths configured. A complete, current `production-discover` scan is required before member preparation. Keep the worker's automatic SKU policy disabled.

```powershell
$env:TEES4_MOCKUPIFY_EXPORT_MARGIN_MINUTES = '60'
npm.cmd run --silent worker -- production-group-plan --artwork-sku 9412568726
```

Use `production-group-plan` without the filter for the concise queue summary. Add `--details` to show all groups and ungrouped records. Inspect each member's hold and the group export and timing blockers. Exact duplicates anywhere in Master Input, shifted or archived records, completed or bound assignments, partial catalog coverage, conflicting Shopify candidates, and existing write claims require review. A discovered sibling is a candidate for independent preparation.

To run the same check with member evidence, add `--member-reviews <json> --config <reviewed-artwork-config> --evidence <phase-c-manifest>`. The file has a `members` object keyed by exact Product SKU. Each member has these fields:

| Field | Required evidence |
| --- | --- |
| `artworkReport` | Existing worker visual-review report for this Product SKU, master row, and exact variation. Path is relative to this input file or absolute. A separately approved lossy or lossless derivative is supported. |
| `metadata` | The [existing Mockupify metadata review](mockupify-writer.md), with exact initial HTML, vendor, tags including `adjust`, ordered Color/Size pairs and retail prices, linked shop, batch control and a verified Hextom hold. |
| `provider` | Independent account-specific evidence in the same format as the [Stars review](stars-stripes-sparks-review.md#verify-the-transferred-visually-approved-png), including exact selected color IDs, exact initial product output, and zero live and staged sales-channel publications through review. |

The checker validates the existing receipt against current Drive and the source row, enforces 300 DPI, garment-specific width, the approved PNG hash and 1,500,000-byte ceiling, and runs the existing Phase C preparation for each supplied candidate. Each such check performs a fresh complete Shopify catalog scan for that assignment. Review several siblings only when the individual evidence is available. Catalog base prices establish availability and the variant matrix. Retail prices come from the independent output record. Evidence references must name genuine existing provider records. A matching pair of JSON documents does not authenticate their provenance or authorize a write.

The frozen plan digest covers live and historical membership, individual holds, exact prepared member evidence, and the export partition proposal. The report exposes separate group batch, member upload and partition export scopes. Null remote IDs remain placeholders. Any change in the group or prepared evidence calls for a new review. A legacy registered plan or write history is held for reconciliation before transfer to a group.

## Batch and export semantics

The worker's previously authenticated [Mockupify OpenAPI contract](https://mockupify.io/api/schema/) documents `POST /api/batches/` with `name`, `POST /api/designs/` with the batch and design identity, and `POST /api/exports/` with exactly one `batch` and one `colors` list. Colors belong to templates. The export request provides no per-design color, template, or size selection. A combined list can therefore request unwanted products or variants for designs in the batch. The existing [single-design writer runbook](mockupify.md#prepare-a-supervised-export) documents the request and evidence requirements.

- Identical template, ordered color IDs and size matrices form one candidate partition. Owners can review one isolated batch and one candidate export for the partition, including the intended design-to-Product-SKU mapping.
- Multiple partitions have no safe one-batch export sequence in the verified interface. The report counts the partitions that would need isolation if separate batches are later authorized. It produces no batch-wide request for incompatible members. Empty or historical Design Input batches cannot prove ownership or isolation.
- Live group dispatch is disabled. The installed account still needs authoritative multi-design evidence that each selected design produces exactly one intended Shopify product, plus export-detail provenance that uniquely maps the batch, design, template, colors, and Shopify Product GID. Initial output and publication evidence and Hextom holds must also cover each member. The cloud schema recheck received HTTP 401. Simulation evidence cannot satisfy any live gate.

The four current Master Input rows for Artwork SKU `9412568726` are 15–18, Product SKUs `9412568726-202`, `9412568726-320`, `9412568726-213`, and `9412568726-202LS`. The reviewed garment mapping assigns different templates to these rows. Row 15 retains its existing template 10679, 156 variants and approved artwork and Phase C artifacts. Its approval and plan do not qualify the other three products.

## Journal migration, recovery and rollback

The additive group journal migration is exercised on local SQLite files by the simulation tests. The read-only CLI never applies it. There is no production migration or dispatcher in this release. Run the tests on isolated files with `npm test`. For the migration exercise, use SQLite's backup API on a disposable copy before instantiating the group journal. The test checks that the backup is readable and legacy journal/events and `user_version` remain intact. The migration is transactional. Roll back an offline exercise by closing the test connection and returning to the pre-migration copy. Retain the exercised copy for inspection. Never restore an older database to clear a live dispatch claim or use a stale snapshot to retry a provider write.

The simulation uses a unique group batch claim, one claim per upload scope, and one per export partition. Each claim binds the current plan, exact request, acknowledged previous operations, expected designs, and a separate expiring owner approval. Membership is rechecked before dispatch. A timeout, interruption or missing acknowledgement leaves the claim held with no second send. Recovery requires a matching independent observation of the exact operation. Partial export results stay product-specific. Each verified product requires an authoritative Shopify Product GID, stable independent Shopify readback, no live or staged publications, exact initial metadata, ordered variants/prices and expected initial SKUs. Verification records an observation only. Binding, base-SKU assignment, Hextom completion and Master Input completion remain independent per product.

Before any future live pilot, recheck the exact group plan and Shopify catalog, confirm exclusive control and exact batch membership, review the provider's account-specific response and publication evidence, and verify a Hextom hold with no eligible queued or in-flight work through base-SKU verification. Keep the 4:20 PM inclusive to 9:10 PM exclusive America/Chicago protection and a configured verification margin. Obtain separate operation-specific owner approval only after those gates and a reviewed live adapter exist.
