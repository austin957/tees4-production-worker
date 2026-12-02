# Electrician Mockupify pilot review

This is a read-only authorization preview for Master Input row 11, Product SKU `7392638536-202`, Artwork SKU `7392638536`, and Adult Shirt template `10679` (`Tee`, `Unisex T-Shirt`). The owner-approved title is `American Experience Electrician`, the Vendor is `Tees 4`, and the exact current Master Input description must be preserved. Sizes come from the accepted catalog evidence for each of the 18 named colors. The approved final Shopify prices are Black `$19.98` and every other selected color `$19.99`.

The accepted Phase C digest is `3b4d1b9a3ac8cca8f48bd871f43c97fa10fb526b01b578e5875f95468f454c0c`. The approved lossy PNG digest is `da9324437950b2353763486e30a6ff814a07428d40d80b194075c75f72d78d51`. The preview can verify those local files, including the recomputed Phase C digest, named color order, pinned Drive source reference and checksum, and indexed Adult PNG dimensions, 300 DPI and the 1,500,000-byte ceiling. A successful local comparison does not refresh the live evidence. The preview opens no journal and performs zero HTTP requests. Keep the existing review files and receipts in place.

## Windows review

From the reviewed checkout, run the offline preview. It displays owner-approved settings even when the private evidence is unavailable.

```powershell
npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw 'Build failed.' }
npm.cmd run --silent worker -- mockupify-writer-electrician-preview
if ($LASTEXITCODE -ne 0) { throw 'Pilot preview failed.' }
```

For local file verification, set `$phaseC` to the saved JSON emitted by the accepted `production-prepare` run. Use the existing Step 127 named-color manifest to resolve the exact approved staged PNG. Adjust the scratch directory and saved packet filename to their actual local paths.

```powershell
$dir = (Resolve-Path -LiteralPath 'step-127-electrician-preparation').Path
$phaseC = (Resolve-Path -LiteralPath (Join-Path $dir 'electrician-phase-c-accepted.json')).Path
$manifest = Join-Path $dir 'electrician-preparation-named-colors.json'
$items = @((Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json).assignments |
    Where-Object { $_.productSku -ceq '7392638536-202' })
if ($items.Count -ne 1 -or -not $items[0].artwork.preparedPath) { throw 'Expected one electrician assignment with an approved PNG.' }
$png = $items[0].artwork.preparedPath
if (-not [IO.Path]::IsPathRooted($png)) { $png = Join-Path $dir $png }
$report = npm.cmd run --silent worker -- mockupify-writer-electrician-preview "$phaseC" "$png"
if ($LASTEXITCODE -ne 0) { throw 'Pilot evidence did not verify.' }
$packet = ($report -join "`n") | ConvertFrom-Json
if ($packet.executionAuthorized -ne $false -or $packet.phaseC.state -cne 'local_packet_and_png_verified') { throw 'Unexpected pilot preview state.' }
$packet | ConvertTo-Json -Depth 40
```

If the original accepted JSON is unavailable or a fresh read-only Phase C run returns a different digest, retain the prior digest and bring the new packet to the owner for review. A Phase C plan is business and source evidence. The supervised writer requires a separate operation approval for its own request and side effects. The electrician assignment is explicitly held at the writer, including when entered through the numeric preparation route or loaded from a journal. The existing row 9 pilot keeps its own admission rules.

## Authorization gates

Each future operation requires a fresh preview of the complete request, its exact request digest, and a separate expiring owner approval bound to the plan, request digest, verified IDs and expected side effects. The supervised writer must durably claim the operation once before sending it. Retain acknowledgments and reconcile uncertain results through reads before considering any other operation. This preview contains the exact batch request digest. The approval digests and the upload and export request digests stay unset until the live admission and prerequisite evidence are available.

1. **Isolated batch.** Verify the worker and backup database durability, exclusive control of the batch, current physical row and both SKUs, and the exact shop connection. Run a fresh complete Shopify duplicate check and confirm there is no conflicting binding, journal claim, batch or design correlation. Review the exact empty batch request and obtain its own approval. Verify the acknowledged or independently recovered new batch ID, name and empty membership before reviewing an upload.
2. **Artwork upload.** Revalidate the exact pinned Drive source, parent and derivative approvals, PNG bytes and size, named colors, and current row. Verify the batch is uniquely identified and empty. Review all multipart fields, including the exact description, attribution, Vendor, tags, title composition and any supported pricing fields. Confirm that the current writer can send the text and credit intact. Obtain a fresh upload approval tied to the verified batch ID and approved PNG. Before reviewing export, confirm the batch contains exactly the one acknowledged or reconciled design with its exact metadata and artwork evidence.
3. **Shopify export.** Independently verify the final title, description, Vendor, tags, option labels, all color and size combinations, prices, and publication behavior for the configured Mockupify account and template `10679`. The documented export payload has only `batch` and `colors`, and the design upload exposes a single `extra_price` field. Verify how the catalog and template produce the approved final prices. Keep export blocked if they cannot be produced exactly. Refresh the full Shopify duplicate and shop checks, verify publication read access and that the exact batch has one reviewed design and no existing export. Confirm export budget, quota, and a verified Hextom-safe interval including observation time. The protected window runs from **4:20 PM inclusive to 9:10 PM exclusive America/Chicago**. Configure and observe `TEES4_MOCKUPIFY_EXPORT_MARGIN_MINUTES`. Obtain a fresh export approval only after these checks and the exact request digest are available.

## Publication and reconciliation

Historical row 9 evidence describes Mockupify producing Shopify `ACTIVE` with zero channel publications. Shopify `ACTIVE` is a product status separate from publication. The documented export request has no `DRAFT` or channel selector. The exact initial behavior for the electrician template and installed account still needs independent confirmation. Keep export on hold if the initial state, current or staged channel publication behavior, or Hextom eligibility and observation interval are unverified. [Mockupify OpenAPI](https://mockupify.io/api/schema/) · [Row 9 publication evidence](mockupify-pilot-row-9.md#hextom-publication-timing) · [Shopify Product publication fields](https://shopify.dev/docs/api/admin-graphql/latest/objects/product#field-Product.fields.resourcePublicationsV2)

Before export, verify that the resulting tags and product state will keep the electrician product out of automatic Hextom processing and publication. A temporary observation window alone cannot establish that the product will stay unpublished. If template `10679` contributes an eligible tag such as `adjust`, hold for owner review of the disposition. This pilot does not change Hextom settings or tags to avoid the rule.

After any separately authorized export, verify the exact batch, design, template and colors in the export record. Use the export-returned Shopify Product GID to verify the target shop, `ACTIVE` status, zero current and staged publications across channels, and expected metadata, prices and variants. Repeat publication reads during the verified interval. Verify each unique initial SKU uses the exact Mockupify design ID, color and size; leave binding and later SKU work to separate reviews. Hold and preserve the journal on missing or conflicting evidence. Publication, Hextom processing, Shopify SKU writes and Master Input Column I completion are outside this pilot.
