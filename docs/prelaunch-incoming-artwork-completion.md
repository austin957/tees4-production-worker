# Tees-4 pre-launch incoming artwork and completion writeback

> The pre-launch SKU readback writeback described here is historical. The
> current [tracked completion procedure](unattended-production-rollout.md#complete-a-source-row-and-preserve-the-backlog)
> requires verified post-Hextom SKUs and a read-back Pending Integrations
> row before any Master Input completion update.


## Implemented on PR #13

- Incoming shared-drive folder: `Imported Artwork` ID `1Dy_xUy5Q5Q9RZnqJyf2hCdG02bcXv8j_` on drive `0ANRupME4E-UlUk9PVA`.
- A read-only worker command `production-incoming-artwork-preview` lists the new inbox and links Master Input rows only through their exact noted `Drive file <id>`. Unlinked, missing, and ambiguous sources remain unresolved and cannot be silently selected by filename.
- Existing approved artwork pins, SHA-256 receipts, and previously queued source records are intentionally unchanged.
- Master Input column I writeback is attached to the automatic Shopify SKU writer's **post-mutation independent product readback**, only when every variant has the final target SKU. The earlier handoff-only hook was removed after a verification review; handoff does not itself prove final SKU completion. The explicit pre-launch switch `TEES4_MASTER_INPUT_COMPLETION_WRITE_ENABLED=true` is required; the default is off.
- The completion writer verifies the exact physical row (H = Product SKU, K = Artwork SKU), preserves existing nonempty cells, writes `Yes` to I only when blank, and rereads the row.
- New focused tests cover incoming folder mapping, file ID matching and completion readback/failures.

## Important state boundary

**The new inbox preview is live code, but the preexisting approved-source selection is not automatically repointed.** Only newly approved artwork/source configurations should select the incoming folder ID and shared drive. Changing the folder for already-approved records would invalidate their original file/revision approvals and is prohibited.

**A completed export POST or handoff is not completion.** The opt-in writeback occurs only after verified Shopify variant SKU replacement readback in the automatic SKU path. It does not represent completion of TeeInBlue (retired from this flow) or Flash Transfers (separate publishing flow). The supervised/manual SKU execution path now also checks final Shopify SKU readback and can opt into the same completion writeback; independent Hextom/post-Hextom handling remains distinct from this Shopify checkpoint.

## Must verify before merging or enabling

1. GitHub CI (Node 24): `npm ci`, `npm run typecheck`, `npm test`, and review any failed tests. No CI success has been independently observed yet.
2. Test the read-only inbox preview with the dedicated production service account. Verify drive access on the shared-drive ID and exact file matches. For new assignments, configure the source folder only after reviewed file-ID and SHA pinning.
3. Confirm the service account has Sheets write permission and the required `https://www.googleapis.com/auth/spreadsheets` OAuth scope. Existing read-only success does not prove this.
4. Dry-run against the two previously completed products and the four Stars assignments, proving no duplicate exports, no premature `Yes` marks, no reapproval of unchanged artwork, and no writes while the opt-in flag is disabled.
5. Business rule confirmed by owner: Tees-4 Completed means Shopify product fully verified after SKU replacement; TeeInBlue is excluded and Flash Transfers is separately tracked. Review both automatic and manually supervised Shopify SKU readback paths in regression tests before activation.

Until these are confirmed, keep the feature flag off, PR in draft, and live exports disabled. No production writes or merges are authorized by this PR.

## Live access read-only findings (2026-12-04)

- Current connected Google Drive account can list the specified Imported Artwork shared-drive folder and its PNG entries; this **does not** prove the worker service account can list it.
- Design Input Master permission metadata explicitly lists `tees-4-production-worker@tees-4-design-engine.iam.gserviceaccount.com` with role **reader**. It must have editor/writer privileges to update column I. No permission was changed during review.
- Live Master Input currently contains the expected H, I, K and P columns; Stars rows 15–18 have blank I. No rows were edited.
