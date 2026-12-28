# PR #35 conditional Mockupify preparation

Candidate runtime source `0c7e0cee151b5875622e2070f4f9ab32f490678f` includes the five installed fixes from `d3e55fb4a4d89b36d4ade083a610bae12acfd040`. This document does not authorize a deployment.

## Execution order

The existing generator owns the approved original (Adult 11 inches, Youth 9 inches). Scheduled Phase C calls one on-demand Mockupify Preparation Worker during admission for groups and ordinary standing rows. There is no new task, independent queue, polling daemon or database migration.

1. Resolve the live row, approved original, attribution, source version, revision, hash and garment variation. Check known print approval requirements without running a resize. A missing print upscale approval is a hold even when the original would fit Mockupify.
2. Check the repository's upload contract in `mockupify-preparation.ts`. A valid authorized static PNG up to and including 1,500,000 bytes receives `SKIPPED_NOT_REQUIRED`. Pass those exact source bytes. No derivative is written. There is no independent provider width or DPI constraint in this contract. Preserve the original dimensions and resolution.
3. An oversized PNG must pass the existing approved preview method, including its input and output validation. Store a verified separate indexed PNG and `PREPARED_AND_VERIFIED` receipt. The method's 1,800-pixel cap applies only to derivatives. Unsupported formats, invalid PNGs, unauthorized transformations, changed identities and failed encodes stop processing. Never reinterpret a failure as a skip.
4. The local cache under `<worker database directory>/mockupify-preparation-v1/<inputKey>/` is separate from Drive. The input key binds artwork SKU, folder, file ID, version, revision, SHA-256, requirements and method parameters. The receipt digest covers these and the disposition, byte counts, dimensions, palette and output SHA-256. Derivatives bind the canonical garment profile set, pixel widths, density and output hash. Admission rechecks approval and bytes on reuse. Existing plan receipts are immutable. Preserve the cache during recovery. An invalid or missing registered receipt requires reconciliation.
5. The existing parent and child journals carry the preparation evidence. Compatible garments share one design and export. Resume the same durable claim after interruption. Hold uncertain writes. Verify terminal export detail and each child's exact template, colors, design, product and variant identity before final delivery. A failed child cannot borrow a sibling's success.
6. Only the coordinated completion path calls the existing Production Artwork Worker, with the pinned original. Its existing handoff journal and current Drive readback supply the finished file ID and hash. A matching finished file can be reused. For a single garment only, its exact reconciled journal is distinguished from competing dispatches in the in-memory artwork readiness view. This does not change stored journals or duplicate checks. Final SKUs and both spreadsheet readbacks require each product's own verified handoff. Standalone `production-artwork-run` is held by the CLI to prevent out-of-order delivery. Keep the separate task disabled.

## Review corrections

A new row waits for a real, current discovery record. Resolve a moved assignment by unique SKU and the entire pinned source with only its location normalized. Preserve the original journal and recheck the physical row before completion. New conditional deliveries use the existing `{ArtworkSKU}-{Variation}.png` option under #8164495726. Preserve pinned legacy files. Invalid images and damaged caches consume a bounded admission turn before registration. Exclude held siblings from the same pass and retain all unresolved claims.

## Release and rollback

Local kit `coverage/release-conditional-0c7e0ce/` contains these SHA-256 pins.

- candidate.zip `6fde39773b410dfcd71567d4b0a7a34ae223e49e8ae337e441470da85c999d1a`
- rollback.zip `b53a2120a9db421634d6002aea54312d6f9185d60d7b1b732a2093eec5b92c49`
- rollback.json `bc7a3d47bc02630c72d2703edad620d90bcfc8cd6150ce6732743aa229e559e5`

Use the verified ZIP inventories. The following build instructions are for reproducing the package only.

1. Require review and separate deployment authorization. Use a clean Windows Node 24 checkout with the committed lockfile and normal Windows CRLF checkout. Run `npm ci`, `npm run typecheck`, `npm test` and `npm run build`. From the repository root verify the complete candidate before staging.

```powershell
$manifest = (Resolve-Path 'config/pr35-release/runtime-conditional-win-node24.json').Path
if ((Get-FileHash -LiteralPath $manifest -Algorithm SHA256).Hash -ne '970BC9A0EC8364F53F4654CD01C12A51A2814F88D954B16CB00E56867BFEAD31') { throw 'Unexpected Windows manifest' }
$check = node --disable-warning=ExperimentalWarning scripts/pr35-release-preflight.mjs manifest (Resolve-Path 'dist').Path $manifest 0c7e0cee151b5875622e2070f4f9ab32f490678f | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or $check.ok -ne $true -or $check.actualCount -ne 205) { throw 'Stop before staging' }
```

2. Use the current maintenance controls outside the protected window. Require more than 180 seconds before the next trigger, the shared mutex, an idle verified Worker, clear workbook lock and leases, no pending export or unresolved dispatch outside the recorded 6240 quarantine, and fresh backup and restore evidence. Preserve the 4:15 PM Central cutoff and 60-minute export margin. Stop on drift.
3. Inventory and preserve the **actual** 203-file installed distribution with the five deployed fixes, grouped launcher, ACLs, config, registrations and earlier rollback artifacts. The historical baseline manifest alone cannot reconstruct this installation. Preserve all databases, journals, sidecars, cache and claims. Keep Artwork disabled and affiliate processing paused.
4. Stage the complete verified 205-file distribution in a private sibling directory on the same volume. Use a separately reviewed full-directory swap under the maintenance controls. The prior single-module swaps and old 203-file operator cannot install this candidate. Retain the original directory intact. Verify the installed inventory against the same manifest and confirm unchanged task XML, launcher, flags and held identities. No provisioning or forced execution.
5. Observe the next natural run. Match original, preparation digest, parent batch/design/export, child GIDs, variants, finished Drive receipts, final color-inclusive SKUs and both spreadsheet readbacks. A missing or ambiguous acknowledgement requires reconciliation before any further dispatch.
6. For rollback, quiesce under the same controls. If any new-format operation is pending, uncertain or partly completed, stop and reconcile on the compatible runtime. Never let an older runtime resume it. If safe and separately authorized, preserve the withdrawn candidate and restore the exact pre-swap directory on the same volume. Recheck every saved hash, ACL, launcher and task registration. Do not roll databases back, replay claims, remove receipts or re-enable other tasks.
