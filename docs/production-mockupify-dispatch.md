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
