# Verified artwork to Mockupify staging

The production artwork scheduler remains **artwork-only**. The command below prepares an
independent, local PNG candidate for Mockupify from an existing verified Google Drive
production upload. It performs **no** Mockupify POST, Shopify mutation, publication,
or Master Input completion.

Run from an up-to-date build using the same read-only environment/profile used by
production discovery, including `TEES4_DATABASE`, `TEES4_PRODUCTION_QUEUE_DATABASE`,
`TEES4_PRODUCTION_ARTWORK_CONFIG`, `TEES4_ARTWORK_UPLOAD_JOURNAL`, and existing
Google Drive read credentials:

```powershell
node dist/src/cli.js production-mockupify-artwork-stage --artwork-sku 7216454957 --output "$env:LOCALAPPDATA\Tees4-Production-Worker\mockupify-staging\7216454957-first"
```

The output directory must not already exist. One command stages all verified variations
of the requested artwork SKU, so multiple garments reuse a single candidate per variation.

Safeguards:

- Local artwork staging does **not** require a current Shopify catalog scan. A scan
  gates product writes, not the safe act of creating a local, checksum-verified
  Mockupify image candidate. The existing verified upload receipt is required.
- Reads the latest success for an artwork variation from the upload journal; a later
  blocked run invalidates an older successful handoff.
- Lists the explicitly configured finished Drive folder; checks the original file
  identity, expected name, byte size, and current metadata both before and after
  download; recomputes the SHA-256 recorded by the artwork worker.
- Validates static 300 DPI PNG structure and applies the existing *lossless* optimizer.
  An optimized candidate is checked for exact decoded sample identity and must
  be at most 1,500,000 bytes.
- Writes any accepted candidate in a new private local staging directory with a
  digest-bearing manifest. Does not overwrite production artwork.
- If lossless optimization cannot reach the ceiling, generate a separate transparent
  palette PNG preview, trying dimensions from 1800px through 800px with 256,
  128, then 64 colors; preserve aspect ratio and never upscale. It must
  fit below 1,500,000 bytes, retain alpha transparency, and pass PNG integrity
  and checksum checks. Only the temporary mockup asset is resized/quantized.
- A successful palette preview is `AWAITING_MOCKUP_VISUAL_REVIEW`, with
  `pixelSamplesPreserved: false`, a local PNG path, and review metadata;
  `executionAuthorized` remains false. The preview requires a visual check
  for typography, fine lines, gradients and alpha edges before any use in
  Mockupify. Do not treat it as print artwork or a blanket export approval.
- If even the bounded palette preview cannot fit the ceiling, record
  `MOCKUPIFY_PREVIEW_TOO_LARGE` and leave provider writes disabled.
- The staging manifest has `executionAuthorized: false`. Product metadata,
  template/color selections, fresh source pin, Shopify duplicate checks, Mockupify
  isolated batch and export authorization remain downstream requirements.

The next phase is a generalized unattended Mockupify dispatcher that consumes
these approved handoffs, uses existing durable operation claims, and readback-verifies
the resulting Shopify product. Do **not** add this staging command to the live
artwork scheduler or enable a product writer before that phase is complete.
