# Pre-launch: incoming artwork and Master Input completion

This work is isolated on a draft branch. It does not alter production SQLite,
overwrite existing artwork approvals, run a Mockupify export, or write to live
Google Sheets during development.

## Incoming artwork

The confirmed incoming folder is `Imported Artwork`:
- folder ID `1Dy_xUy5Q5Q9RZnqJyf2hCdG02bcXv8j_`
- shared-drive ID `0ANRupME4E-UlUk9PVA`

`listIncomingArtwork()` reads this folder using Google Drive read-only ADC.
**Do not** mass-replace `approvedLinks` or historical `sourceFolderId` on
in-flight jobs: their original file IDs, content hashes and review receipts
must remain verifiable. The new inbox should be used during new-artwork
discovery and pinned only after actual per-file identity verification.

## Master Input completion

Live spreadsheet: `1UxdIY03ICu5t2G0fEo0nor6-giAEF4xdMuNEvYN_JMM`
Tab: `Master Input`, exact existing header `I1 = Tees-4 Completed`.

`completeMasterInputRow()` provides the controlled, idempotent per-product
write path. It verifies the exact existing Product SKU (H), Artwork SKU (K),
physical source row, previously empty column I, a nonempty verified Shopify
product identity, at least one validated variant, explicit unpublished state,
and a verification reference. It then writes `Yes` to I of that row and
checks H, I and K again. Existing `Yes` values are left unchanged; other
existing values are not overwritten. No rows are marked at admission or
when the Mockupify export request is merely accepted.

**Pending integration before going live:**
1. Wire `listIncomingArtwork` to the new-assignment importer with
   deterministic matching to Master Input, and keep the pinned-source
   verification for existing assignments.
2. Wire `completeMasterInputRow` to the post-export Shopify verification
   checkpoint, producing the proof only from independently verified
   unpublished product, complete variant/price matrix, and durable
   reconciliation (not from operator-supplied assertions).
3. Confirm the dedicated service account can list the shared-drive
   folder and can write the exact Master Input row using scoped Google
   Sheets credentials. A successful read-only Sheets test is not sufficient
   to prove write permission.
4. Run `npm run typecheck && npm test` in CI and a dry-run on both
   previously successful products and the four Stars assignments.
   Confirm no duplicate exports and no premature completion marks.
5. Merge/deploy only after these checkpoints are fulfilled.

Existing approved visual receipts, active queues, Hextom hold requirements
and the protected 4:20 PM–9:10 PM Central window remain unchanged.
