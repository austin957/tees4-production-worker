# Stars, Stripes & Sparks supervised admission review

This review is scoped to Master Input physical row 15, Product SKU `9412568726-202`, Artwork SKU `9412568726`, Adult Shirt template `10679`, and 156 variants. Run from the built Windows checkout prepared by the supervised setup script. Keep automatic SKU processing disabled.

```powershell
node.exe .\scripts\review-stars-stripes-sparks.mjs | Set-Content -LiteralPath .\stars-stripes-sparks-review.json -Encoding utf8
```

The report checks the current row and exact 20 color names in Master Input order, the unique color IDs and live size matrix, catalog base prices, and current Mockupify batch, design and export conflicts. It includes the exact empty-batch request and separate upload/export previews. Approval digests are unavailable. Named-color selection is confined to template 10679. A catalog price does not establish the exported retail price.

Use the verified Windows setup with `-PreferredRow 15` if a complete Shopify duplicate scan and local journal check are still outstanding. Require fresh checks against the authoritative database before any approved write. Confirm the original folder, exact revision, byte hash, and designer credit before recording source approval. Use the existing Adult artwork review and approval workflow, with explicit revision-bound enlargement approval if needed. The prepared PNG needs its own visual approval and must fit the 1,500,000-byte upload limit. Assemble the named-color evidence in the [Phase C manifest](production-preparation.md#named-colors-in-column-f) and run `production-prepare 9412568726-202` with the approved manifest and reviewed artwork config.

Before binding an exact live writer admission to the accepted plan, verify the initial title, rendered description and credit, Vendor, combined tags, Color/Size options, 156 final retail prices, product status, and zero live or staged Shopify publications for the installed Mockupify account and template. Confirm that the product remains unpublished through owner review and establish the actual Hextom hold, queued work clearance, and export margin. Use the [supervised rollout runbook](supervised-rollout.md) for the separate approval and one-time claim for each operation. This review does not extend the existing live writer scope.
