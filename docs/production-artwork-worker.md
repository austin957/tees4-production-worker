# Run production artwork automatically

Use the artwork-only command with the existing worker configuration on the production host. It reads Master Input and the Shopify catalog, prepares the needed static PNGs, and can create files in Generated Production Artwork. It has no Mockupify, Shopify, Sheets, or original-artwork write path.

## Dry run

Use the existing worker registry, production queue, read-only Shopify settings and Google ADC. In the ignored local artwork config, keep the existing garment-to-variation mappings, exact source approvals and designer attributions. Enable the automatic production block with the authorized Original Artwork folder, Generated Production Artwork folder, shared drive, and the reviewed filename convention described in [artwork configuration](production-artwork-automatic.md#configuration). Every automatic original needs both the approved Drive version and head revision ID, alongside the exact file ID and SHA-256. A sheet filename can identify the pinned original when there is no explicit Drive reference. Any recorded Drive link or original filename must agree with that pin. An explicit enlargement approval must name the exact source revision and variation.

From the repository root on the production host, with the existing environment loaded, run:

\`\`\`powershell
npm run --silent worker -- production-artwork-run --artwork-sku 7392638536
\`\`\`

Inspect the JSON result. \`READY\` means the PNG passed checks and there is no conflicting destination match. \`REUSED\` means a byte-identical file is already present. A missing or stale Shopify scan, unsupported garment, unknown source or revision, credit mismatch, or destination conflict produces a blocker. Physical rows 2–11, the prior pilot SKU 9412568726-202, nonblank Tees-4 completion cells, and products with existing Shopify or prior dispatch evidence are fenced. The reference SKU should produce one 3300 × 3410 PNG at 300 DPI when at least one eligible Adult assignment remains after the catalog check. The worker does not need another visual review for the same approved artwork.

## Enable Drive creates

1. After the credentialed dry run passes, configure a separate Google service identity with Contributor access to the finished folder only. Keep the existing Google ADC and Shopify catalog settings for reads, and make sure the read identity can list and download from both artwork folders. Set \`TEES4_ARTWORK_DRIVE_WRITER_CREDENTIALS\` to the protected absolute path of the separate writer credential file.
2. Set \`TEES4_ARTWORK_UPLOAD_JOURNAL\` to a persistent local SQLite path separate from the worker registry and production queue. Keep one journal and one scheduled artwork writer for this destination. Drive allows multiple files with the same name, so coordinate other writers to the same finished folder.
3. Set \`TEES4_ARTWORK_DRIVE_UPLOAD_ENABLED=true\` for the artwork task. Run \`npm run --silent worker -- production-artwork-run --upload --artwork-sku 7392638536\` for the first artwork-only create and verify that the result records a Drive file ID and the PNG SHA-256. Schedule the same command without the SKU filter for routine processing. Leave the separate export workflow disabled.

Remove \`--upload\` or unset \`TEES4_ARTWORK_DRIVE_UPLOAD_ENABLED\` to return to dry-run mode. Keep the journal when changing schedules, upgrading, or pausing. It preserves reserved Drive IDs, attempt timing, verified outputs and run reports. The worker reconciles the destination before retrying with the same ID. After an interrupted large transfer, it starts a fresh upload session with the same file ID. Removed, renamed or changed verified files and conflicting duplicates are held for review. The worker does not use Drive delete or update operations.

The existing protected period for downstream exports and initial Shopify SKU writes remains 4:20 PM through 9:10 PM America/Chicago, with work eligible to resume at 9:10 PM. The artwork-only command has no downstream dispatch.
