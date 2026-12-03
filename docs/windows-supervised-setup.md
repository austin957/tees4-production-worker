# Windows supervised setup

This script pins the merged worker at `bcd5106b2b0562b01b8bb2be81adbef2c3d8d35c` on `phase-1-production-worker`. It creates a new checkout and verified SQLite snapshot beneath `%LOCALAPPDATA%\Tees4-Supervised-Setup\`. Both original Windows worker folders are left in place. The setup reads the original database through file streams, copies any WAL into the staging directory, and opens SQLite only on the staged copy. It verifies the copied ledgers and the exact Electrician journal and event history. The original files, credentials and database path setting stay in place. The new snapshot is for read-only preparation until the owner separately reviews which database will be authoritative for live work.

Before running, stop the old worker and any scheduler or PowerShell command that could write its database. Keep the existing credentials available in the launching Windows PowerShell session. The script accepts `-DatabasePath` for the existing database containing the Electrician journal. If `TEES4_DATABASE` is set, it uses that path. If it is unset, it checks the two known worker folders for `.tees4\worker.sqlite` and asks for an exact path if the choice is ambiguous. It requires Git, Node.js 24, npm, and access to GitHub and the npm registry.

```powershell
& .\setup-supervised-windows.ps1 -DatabasePath $env:TEES4_DATABASE
```

With an unset environment variable, supply the actual absolute database path or omit the argument to use the unambiguous default. Add `-PreferredRow <physical-row>` to screen a single proposed row, `-RunTests` to rerun the full automated suite, or `-SkipServiceChecks` to prepare the checkout and snapshot without cloud API reads. Without a preferred row, it suggests the first eligible row in spreadsheet order.

The script prints the new checkout, the verified snapshot on success, and the path to `read-only-preflight.json`. Automatic SKU variables are cleared in the calling session and inherited child processes. It does not open the original SQLite database, change the spreadsheet, dispatch an export, reconcile an existing operation, upload artwork, or write to Shopify.

## Connectivity

- **Google Sheets** requires Application Default Credentials with read-only sharing and API access for Design Input Master. The probe reads the current production headers and exact displayed SKU values. An existing `GOOGLE_APPLICATION_CREDENTIALS` file can be reused. Its contents are never copied into the new checkout.
- **Mockupify** uses the existing `TEES4_MOCKUPIFY_API_KEY`. The probe runs authenticated GETs for batches, designs, templates and exports. One successful endpoint alone does not verify the full inventory.
- **Shopify** uses the existing shop domain, shop ID, app client ID and client secret. The probe verifies the configured shop and the app's `read_products` and `read_publications` access through the worker's read-only client. Shopify writer credentials are unused during setup.

## Candidate result

`CANDIDATE_FOR_OWNER_REVIEW` reports one physical row, its exact Product and Artwork SKUs, the current template and selected color IDs, and the catalog variant count. The row must have a blank completion cell, a unique Product SKU, recognized garment and exact named colors, no local reservation, no matching current Mockupify batch or design, and no candidate in a complete Shopify scan. The script rereads the chosen row after the scan. A missing, changed or incomplete source or catalog leaves selection blocked. This is screening evidence. Unlinked historical exports or renamed products may be invisible to these matches.

For the final pilot, review the proposed row and approved artwork. Independently verify the Mockupify connection to the exact Shopify shop and the selected template's initial pricing, metadata and unpublished behavior. Verify the real Hextom hold and protected-window margin. The merged writer still scopes live export to the historical pilots, so the proposed row requires exact new supervised admission and separate operation approval before dispatch. Keep automatic processing off until the live pass report and final owner approval. See the [supervised rollout runbook](supervised-rollout.md).
