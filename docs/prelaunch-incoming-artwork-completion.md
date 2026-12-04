# Tees-4 pre-launch incoming artwork and completion writeback

## Implemented on PR #13

- Incoming shared-drive folder: `Imported Artwork` ID `1Dy_xUy5Q5Q9RZnqJyf2hCdG02bcXv8j_` on drive `0ANRupME4E-UlUk9PVA`.
- A read-only worker command `production-incoming-artwork-preview` lists the new inbox and links Master Input rows only through their exact noted `Drive file <id>`. Unlinked, missing, and ambiguous sources remain unresolved and cannot be silently selected by filename.
- Existing approved artwork pins, SHA-256 receipts, and previously queued source records are intentionally unchanged.
- In the normal production writer, Master Input column I is updated only after Mockupify export reconciliation has *independently* verified the Shopify product and the durable post-export SKU handoff has been recorded. The explicit pre-launch switch `TEES4_MASTER_INPUT_COMPLETION_WRITE_ENABLED=true` is required; the default is off.
- The completion writer verifies the exact physical row (H = Product SKU, K = Artwork SKU), preserves existing nonempty cells, writes `Yes` to I only when blank, and rereads the row.
- New focused tests cover incoming folder mapping, file ID matching and completion readback/failures.

## Important state boundary

**The new inbox preview is live code, but the preexisting approved-source selection is not automatically repointed.** Only newly approved artwork/source configurations should select the incoming folder ID and shared drive. Changing the folder for already-approved records would invalidate their original file/revision approvals and is prohibited.

**A completed export POST is not completion.** The opt-in writeback occurs after verified Shopify reconciliation and durable handoff, not during the initial export. It does not represent completion of TeeInBlue, Flash Transfers, or every downstream production task.

## Must verify before merging or enabling

1. GitHub CI (Node 24): `npm ci`, `npm run typecheck`, `npm test`, and review any failed tests. No CI success has been independently observed yet.
2. Test the read-only inbox preview with the dedicated production service account. Verify drive access on the shared-drive ID and exact file matches. For new assignments, configure the source folder only after reviewed file-ID and SHA pinning.
3. Confirm the service account has Sheets write permission and the required `https://www.googleapis.com/auth/spreadsheets` OAuth scope. Existing read-only success does not prove this.
4. Dry-run against the two previously completed products and the four Stars assignments, proving no duplicate exports, no premature `Yes` marks, no reapproval of unchanged artwork, and no writes while the opt-in flag is disabled.
5. Confirm the post-export verification condition matches the business definition of `Tees-4 Completed` before enabling the feature. If this means all later TeeInBlue/Flash Transfers stages, move the hook to that later verified checkpoint.

Until these are confirmed, keep the feature flag off, PR in draft, and live exports disabled. No production writes or merges are authorized by this PR.
