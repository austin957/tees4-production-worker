# Mockupify product dispatcher handoff (read-only development stage)

The approved mockup-only resize/palette method is permanently recorded in
`src/production-mockupify-standing-policy.ts`. The new
`production-mockupify-dispatch-plan` command takes the resulting local staged
manifests and binds them to exact Product SKUs from a current verified queue.

Example (use *exact* newly generated manifest paths on PRINTHOST):

```powershell
node dist/src/cli.js production-mockupify-dispatch-plan `
  --manifest "C:\path\7216454957\mockupify-artwork-staging.json" `
  --manifest "C:\path\2874528761\mockupify-artwork-staging.json"
```

The dispatcher planner:
- recomputes SHA-256 of every purported approved mockup PNG and enforces the
  1,500,000-byte limit, its standing method policy and expected transparent PNG format;
- matches each Artwork SKU **and** Adult/Youth/Toddler/Infant variation to the
  exact verified production output Drive ID and SHA-256 in the upload journal;
- reuses one approved image per variation across multiple garment Product SKUs;
- rejects duplicate manifest variation identities and any Shopify existing-product
  claim, unverified Shopify scan or unexpected queue state;
- derives the same deterministic batch name, design reference and correlation ID
  used by the existing Mockupify writer (so interrupted work can be reconciled);
- returns the proposed steps: `create_batch`, `upload_design`,
  `start_export`, `verify_shopify_readback`.

**This command does not make POST requests, authorize publication, or change the
existing live artwork scheduler.** For an otherwise eligible product it reports
`MOCKUP_ASSET_READY_FOR_WRITER_INTEGRATION` with
`FRESH_PHASE_C_AND_UNATTENDED_WRITER_REQUIRED`: current version of the production
writer is still restricted to supervised/pilot registration. The next implementation
must generalize its registration without loosening duplicate verification,
durable claims, publication/Hextom window safety, independent variant/price
verification or Shopify readback. The standing approval authorizes a method of
making mockup images only; it does not grant Mockupify or Shopify write access.

## Step 3: generalized batch journal registration (not remote creation)

The new `production-mockupify-batch-register` command accepts a complete
reviewed `SupervisedMockupifyPlan` (including `productionRow.mockupAsset`
source/size/checksum evidence) and the verified staging PNG.

```powershell
node dist/src/cli.js production-mockupify-batch-register --plan "C:\path\reviewed-production-row-plan.json" --png "C:\path\approved-mockup.png"
```

Without `--register`, the command performs local **read-only** plan, image,
identity, and policy checks and shows its deterministic `create_batch` request.
It does not reserve a journal or perform remote operations.

With the explicit `--register` option, it additionally requires verified
SQLite durability, rechecks the physical Master Input row, correct Shopify
shop, Mockupify catalog/mapping and empty batch, complete Shopify duplicate
scan and no matching designs or active exports. It writes an **unclaimed local
journal only**; zero Mockupify POSTs and zero Shopify mutations. This is not
a live batch or export command.

The required reviewed production-row plan is **not** automatically generated
by the six-image handoff planner yet. Its Phase C source/variant/pricing and
provider evidence must be assembled and independently verified. Do not run the
local `--register` option using invented plan details or until a corresponding
Phase C packet has been produced. The existing production writer still gates
remote writes behind separate operation approvals and provider-specific
readback, as well as safety intervals and duplicate checks.

Both local registration and the eventual design upload must re-read the latest
successful receipt from the protected `TEES4_ARTWORK_UPLOAD_JOURNAL` to
verify the exact finished Drive file ID and production SHA-256. A superseded,
failed or altered handoff is held instead of uploading an old mockup.
The design upload operation also revalidates the exact standing-approved
palette source proof at the moment of upload (not only at registration).
The export stage remains disabled for unattended use until its supervised
readback and Hextom constraints have been connected and tested.

## Step 4–5 state sequencing and recovery

Once a product has its local durable journal, this read-only command reports
the next intended stage without sending a provider request:

```powershell
node dist/src/cli.js production-mockupify-workflow-status --product-sku 7216454957-202
```

Possible stages:
- `REGISTER_BATCH_PLAN`: complete the source-pinned Phase C plan and register it
- `CREATE_ISOLATED_BATCH`: ready for separately approved Mockupify batch dispatch
- `UPLOAD_APPROVED_MOCKUP`: verified batch is present and no design claim exists
- `EXPORT_WINDOW_PREFLIGHT`: check Shopify duplicates, variants/prices, Hextom window and publication before any export
- `VERIFY_SHOPIFY_EXPORT`: observe the export and independently read back the product
- `RECONCILE_REMOTE_OPERATION`: uncertain or running durable claim; never resend
- `HOLD`: incomplete or inconsistent recorded operation evidence

The sequencer is **read-only** and never treats a standing image approval as
permission to export. A first controlled live product still requires separate
approval and the remaining general-production write preflight.

## Fast path: reuse Mockupify catalog instead of manually entering product options

`production-mockupify-catalog-plan` accepts the same local `--manifest`
arguments as the dispatch planner. It reads the current Master Input assignments
once and the authenticated Mockupify `/api/products/` catalog once. For each
otherwise eligible Product SKU it resolves the approved garment template,
exactly matching named colors, Mockupify color IDs, available sizes and catalog
prices. It reports the variant count and source-pinned approved mockup.

```powershell
node dist/src/cli.js production-mockupify-catalog-plan `
  --manifest "C:\path\adult\mockupify-artwork-staging.json" `
  --manifest "C:\path\youth\mockupify-artwork-staging.json"
```

This is strictly **read-only**. It does not create a product or silently
treat Mockupify catalog prices as Tees-4 retail prices.
If Master Input uses supplier two-digit numeric color codes rather than the
exact Mockupify color names, the planner holds
`SUPPLIER_COLOR_CODE_MAPPING_REQUIRED` rather than guessing a color ID.
The current retail-pricing policy and fresh Phase C verification remain the
next prerequisites before production export.

## Reusable supplier-code mapping (read-only catalog prerequisite)

Numeric codes such as `01` and `50` in Master Input are supplier
codes, **not** Mockupify color IDs. The source must be independently
verified by exact Tultex style/template. Do not auto-convert codes using
list order, guessed color names, or codes from another garment.

After verifying the supplier's authoritative style-to-color crosswalk,
create a local `verified-supplier-colors.json`:

```json
{
  "schemaVersion": 1,
  "entries": [
    {
      "templateId": 10679,
      "code": "00",
      "mockupifyColorName": "EXAMPLE - REPLACE WITH VERIFIED NAME",
      "approvedBy": "EXAMPLE - REPLACE",
      "evidence": "EXAMPLE - independently reviewed supplier crosswalk"
    }
  ]
}
```

The sample above is **not** an approved mapping and must not be used
as-is. Each entry must name the actual two-digit supplier code,
a unique exact live color name in its approved Mockupify template,
and its reviewer and independent source evidence. The planner requires
unique `templateId:code` pairs and preserves leading zeroes.

Run `production-mockupify-catalog-plan` with the same `--manifest` paths
and add `--color-mappings "C:\path\verified-supplier-colors.json"`.
Successfully verified pairs resolve the actual live color ID, sizes
and catalog price, while unresolved pairs appear in a consolidated
`supplierColorMappingRequired` array. The resulting plan is still
read-only and does not authorize retail pricing, batch creation or export.

## December 8 owner-approved retail prices — Phase C prerequisite

The following exact SKUs and prices were explicitly approved by the owner
on December 8, 2026: `7216454957-202LS` $21.99, `2874528761-235`
$17.99, `2874528761-320Y` $29.99, and `7216454957-320` $33.99.
The scope is **price approval only**, not approval to create batches or
publish/export Shopify products. The canonical approval record is
`config/production-retail-approved-2026-12-08.json`.

Add `--retail-approvals config/production-retail-approved-2026-12-08.json`
to `production-mockupify-catalog-plan` together with the existing
`--color-mappings` and `--manifest` options. The planner compares every
selected live Mockupify catalog color price against the exact SKU price
and marks fully reconciled products `RETAIL_APPROVED_AWAITING_PHASE_C`.
Unapproved SKUs or changed prices remain blocked from Phase C advancement.

The next step is **not** to export. Phase C still requires the complete
current source and designer-attribution evidence, original artwork identity
and approved compact PNG evidence, independently verified Shopify duplicate
scan, unique Mockupify batch/design/export observations, and its preparation
record. Existing `production-prepare` cannot be substituted by the
catalog plan. The two unresolved colors remain held for their complete
product assignments.
