# Phase 2 SKU processing

The read-only Sheets adapter targets the **Master Input** tab of **Design Input Master** (spreadsheet ID `1UxdIY03ICu5t2G0fEo0nor6-giAEF4xdMuNEvYN_JMM`). The Phase 2 workflow uses local fixtures. Phase 3 adds an authenticated [read-only intake](google-sheets.md) for the same sheet.

| Column | Field |
| --- | --- |
| A | Artwork name |
| B | Product title |
| C | Product description |
| D | Vendor |
| E | Product or garment selection |
| F | Colors |
| G | Tags |
| H | Assigned Product SKU |
| K | Assigned Artwork SKU |

The adapter supplies positional A–K data rows with physical row numbers. It leaves out headers and empty rows. The fixture format requires nonempty strings for A, B, D, E, F, H, and K, with C and G represented as strings that may be empty. Columns I and J are ignored. The parser preserves SKU text byte-for-byte, including leading zeros and case. It rejects repeated row numbers, repeated Product SKUs across the supplied rows, and conflicting artwork names for one Artwork SKU. Colors and tags remain raw text. The artwork reference and designer attribution are supplied separately because they have no mapped columns.

## Product binding and variant updates

An artwork job can contain multiple garment assignments. The simulator imports exported Shopify fixture products with explicit bindings between their Shopify product ID, Artwork SKU, and Product SKU. Each variant has its own Shopify ID and size/color options. The SKU assignment stage requires exactly one binding per assigned Product SKU before beginning writes. Missing, conflicting, or ambiguous bindings stop the job. The stage uses the imported variants and does not infer a size/color matrix from the sheet.

Every blank variant of an unambiguously matched product receives the exact value from column H. A variant that already has that value is considered assigned. Any other nonempty SKU is preserved and flagged for review. The worker does not parse or reverse a Hextom SKU.

The simulator checks the binding and current variant SKU inside a SQLite transaction before updating any blank variant. If a job stops partway through, the next attempt reads current values and continues with blank variants. The fixture importer is idempotent and preserves simulated updates when the original fixture is imported again.

The initial write window is protected daily from **4:20 PM inclusive to 9:10 PM exclusive America/Chicago**, including Central daylight time. A blocked job becomes eligible at 9:10 PM Central without using its retry budget. Run the worker again after the reported retry time. Dry-run reports planned and preserved variants without mutating them.

## Plan post-Hextom SKU recovery for Bold Arrow Emblem

Run from the repository root with Node.js 24. Set `TEES4_DATABASE` to an existing database containing the approved pilot binding. A consistent SQLite backup containing that binding works for testing. Configure the standard Shopify read credentials for `64c645.myshopify.com` and Google Application Default Credentials with read-only Master Input access.

```powershell
npm.cmd run build
npm.cmd run --silent worker -- shopify-post-hextom-recovery-plan '3e66387c-df11-4d88-ba05-cd498def29cb'
```

The command opens SQLite read-only and returns JSON. It rechecks the approved binding against the exact Shopify shop GID and domain, Product GID `gid://shopify/Product/10467506880803`, and physical Master Input row 9, including column H `8419620257-S105` and column K `8419620257`. It takes two independent complete Shopify product reads and stops on any difference, including a SKU change with the same Shopify timestamp. It also checks the binding and live Master Input evidence again before returning.

The pilot must be Active with the lowercase `adjust` tag absent. Each of the 14 variant GIDs must still have its bound Color and Size pair. The only accepted current SKU shape is the exact observed pilot pattern `70253-Color-Size-Color-Size`, using that variant’s actual values. The proposed final SKU uses the verified column H value and the exact Color and Size strings once. For example, `70253-Black-Small-Black-Small` maps to `8419620257-S105-Black-Small`. The observed SKU shape and tag state are insufficient to establish Hextom completion, provenance, or a pause. The planner stops for missing or ambiguous variants or source evidence, replaced GIDs, mixed SKU states, or any other current SKU shape.

The output sorts entries by variant GID. Its `operationId` is reserved for post-Hextom recovery, and its `digest` identifies the reviewed evidence and proposed values. The read-only report allows review during protected hours and reports when future writes would be blocked. It creates no approvals, execution claims, alerts, or mutations.

### Future supervised recovery execution

This design has no write command in the current implementation.

1. Present the entire plan for fresh, short-lived owner approval. Bind approval to the recovery operation ID, exact digest, shop and product, all 14 old and new SKUs, and the authorized writer installation. Preserve the original initial-SKU plan, approval, and dispatch history.
2. Before any mutation, independently verify a current, product-specific Hextom hold in the exact shop, with enough time for dispatch and readback. Require evidence that no queued or running job can touch the product and keep the hold in place through readback. Reload the binding and live Sheets evidence and repeat the complete Shopify reads. Stop if the approved mapping, current SKUs, or other protected product state changes. Check the daily **4:20 PM inclusive to 9:10 PM exclusive America/Chicago** protected window immediately before sending.
3. In a separate durable recovery journal, atomically claim the stable operation ID and fence concurrent writes to this shop/product. Use a single supervised operation scoped to the exact 14 variant GIDs and their SKU fields. A changed digest or regenerated plan cannot bypass an existing dispatch claim. An ambiguous or interrupted dispatch requires read-only reconciliation before any further decision.
4. Re-read Shopify for the exact shop, Product GID and all 14 variant GIDs. Verify all final SKU strings and confirm the tag and other product state were preserved. Hold for manual review on partial, unexpected or unreadable results. Preserve the original claim and results. Recovery leaves the `adjust` tag and Hextom tasks untouched.

## Simulate a sheet-backed job

Run from the repository root after `npm ci` and `npm run build`.

```sh
export TEES4_CONFIG=examples/sku-workflow.json
export TEES4_DATABASE=.tees4/phase-2.sqlite
npm run --silent worker -- load-shopify-fixture examples/shopify-products.json
npm run --silent worker -- submit-sheet examples/sheet-input.json
npm run --silent worker -- run
npm run --silent worker -- list
```

Add `--mode simulate` to the submission command to exercise local variant updates. The default is dry-run. The Phase 2 workflow handles initial SKU assignment on already-exported fixture products. The Phase 1 fixture workflow continues to handle its original product draft and approval example.

## Decisions needed before live integration

- Confirm how to locate headers and identify eligible Master Input rows, including whether any mapped fields can be blank. Confirm how the read adapter should retrieve text-formatted SKUs when the displayed value differs from the underlying sheet value.
- Define where the export supplies and persists the authoritative association with Shopify product and variant IDs, and how operators correct missing or ambiguous associations.
- Confirm the relationship between column F and the actual Shopify option names, sizes, and colors.
- Define how operators review preserved nonblank SKUs and reconcile legitimate catalog or sheet edits after a job has been submitted.
- Verify that a future Shopify adapter can prevent a concurrent external change between checking a blank SKU and updating it, including any Shopify or Hextom work that spans the protected boundary.
