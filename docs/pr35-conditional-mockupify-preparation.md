# PR #35 conditional Mockupify preparation

Candidate runtime source `135e20848b051c2f5d60dc411d53be9f132aff8d` includes the five installed fixes from `d3e55fb4a4d89b36d4ade083a610bae12acfd040`. This document does not authorize a deployment.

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

Local kit `coverage/release-conditional-135e208/` contains these SHA-256 pins.

- candidate.zip `4a320a3eec2111612fa8d75e9f5e608b5274abf44146cb0e702ce9ef138dc37c`
- rollback.zip `b53a2120a9db421634d6002aea54312d6f9185d60d7b1b732a2093eec5b92c49`
- rollback.json `bc7a3d47bc02630c72d2703edad620d90bcfc8cd6150ce6732743aa229e559e5`

Use the verified ZIP inventories. The following build instructions are for reproducing the package only.

1. Require review and separate deployment authorization. Use a clean Windows Node 24 checkout with the committed lockfile and normal Windows CRLF checkout. Run `npm ci`, `npm run typecheck`, `npm test` and `npm run build`. From the repository root verify the complete candidate before staging.

```powershell
$manifest = (Resolve-Path 'config/pr35-release/runtime-conditional-win-node24.json').Path
if ((Get-FileHash -LiteralPath $manifest -Algorithm SHA256).Hash -ne '640E65F9730213ECCCC6B6F298551C808A899B1CE4379C03ED4E6B7234DC54C7') { throw 'Unexpected Windows manifest' }
$check = node --disable-warning=ExperimentalWarning scripts/pr35-release-preflight.mjs manifest (Resolve-Path 'dist').Path $manifest 135e20848b051c2f5d60dc411d53be9f132aff8d | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or $check.ok -ne $true -or $check.actualCount -ne 205) { throw 'Stop before staging' }
```

2. Use the current maintenance controls outside the protected window. Require more than 180 seconds before the next trigger, the shared mutex, an idle verified Worker, clear workbook lock and leases, no pending export or unresolved dispatch outside the recorded 6240 quarantine, and fresh backup and restore evidence. Preserve the 4:15 PM Central cutoff and 60-minute export margin. Stop on drift.
3. Inventory and preserve the **actual** 203-file installed distribution with the five deployed fixes, grouped launcher, ACLs, config, registrations and earlier rollback artifacts. The historical baseline manifest alone cannot reconstruct this installation. Preserve all databases, journals, sidecars, cache and claims. Keep Artwork disabled and affiliate processing paused.
4. Stage the complete verified 205-file distribution in a private sibling directory on the same volume. Use a separately reviewed full-directory swap under the maintenance controls. The prior single-module swaps and old 203-file operator cannot install this candidate. Retain the original directory intact. Verify the installed inventory against the same manifest and confirm unchanged task XML, launcher, flags and held identities. No provisioning or forced execution.
5. Observe the next natural run. Match original, preparation digest, parent batch/design/export, child GIDs, variants, finished Drive receipts, final color-inclusive SKUs and both spreadsheet readbacks. A missing or ambiguous acknowledgement requires reconciliation before any further dispatch.
6. For rollback, quiesce under the same controls. If any new-format operation is pending, uncertain or partly completed, stop and reconcile on the compatible runtime. Never let an older runtime resume it. If safe and separately authorized, preserve the withdrawn candidate and restore the exact pre-swap directory on the same volume. Recheck every saved hash, ACL, launcher and task registration. Do not roll databases back, replay claims, remove receipts or re-enable other tasks.

## Operator commands for 135e208

Only after the manual gates above, use elevated interactive Windows PowerShell 5.1 as PRINTHOST\austi in session 1 at the existing checkout. Confirm the launcher, task XML, affiliate pause, settings, private staging ACL, original inventory, no active writers or workbook lock and no outstanding or ambiguous operation outside the exact 6240 quarantine. Require more than 180 seconds before the next Worker trigger and local Central time before 15:15 or at/after 22:00. If Restricted, require a separately authorized temporary CurrentUser RemoteSigned interval with Undefined restored in finally and effective Restricted verified. Never bypass policy. The local script requires these external checks and does not perform them all.

```powershell
$swap = (Resolve-Path 'coverage/release-conditional-135e208/Swap.ps1').Path
if ((Get-FileHash -LiteralPath $swap).Hash -ne 'DCE65D80D2A48B66E303E9006A50D0FA5338C9B0F231146C27C0F94F0A1675EA') { throw 'Operator drift' }
& $swap -Mode Install
```

Confirm with `Install-135e208`. Preserve `shopify-pilot-50d6363\dist.pre-135e208`. After approval for reversal and the rollback compatibility checks above, repeat both pin lines and use `& $swap -Mode Rollback` instead, confirming `Rollback-135e208`. Keep withdrawn files intact. Never retry on ambiguous directory state. Recheck all task XML, flags, launcher and inventories before releasing maintenance. No provider calls or scheduled task mutations are part of this swap.

## Shared-source correction following #8175556831

```text
Runtime 2ab9c6dfbf3a240d0d18ecff2f50e1288c910e20
Local coverage/release-shared-2ab9c6d/ SHA-256
candidate.zip 9D5C2B6A22F097B85874C4C4869E21E3F85852A074D7A3D457AC617BEE0780F2
rollback.zip 4A320A3EEC2111612FA8D75E9F5E608B5274ABF44146CB0E702CE9EF138DC37C
Swap.ps1 5FE518FD479FCA6E176E5E72ADC90717E2D7DB755AFFF835B68DD36DAB6AB941
changes.json 24BDB746F4216346FE04F30154794A0D57C60BD9CAEC31CB509F0C53269CDA00
rollback.json 1758AA963D54623E94AEE51934253A75E0FCAC491CFBE510157CC5ADD4720258
config/pr35-release/runtime-shared-win-node24.json 6A7352092496E724156EBC6BD8C8A02E5B0B9B34F3572ABDE62A3673FB2A21BB
```

The separate replacement kit uses installed 135e208 as the 205-file predecessor. Only three application modules and their two test modules change. Conditional admission requires exact file ID and filename on every linked row, matching verified designer credit and compatible original pins. Sharing a file does not merge artwork SKUs. A pre-registration local hold discards partial plans. Up to three FIFO group turns may be screened per invocation, stopping at a singleton or provider deferral. Solo fallback excludes compatible groups and stops starting new candidates at the existing ten-minute budget. Uncertain writes and existing claims remain fenced.

Use the same external maintenance gates above including fresh consistent backups, provider coverage, clear workbook, leases, private permissions, idle verified processes, affiliate hold and more than 180 seconds before the trigger. Keep both artwork workers unchanged. Require separate approval for this release and any temporary policy interval. Check the pins above in elevated interactive Windows PowerShell 5.1. Use only this kit for the correction.

```powershell
$swap = (Resolve-Path 'coverage/release-shared-2ab9c6d/Swap.ps1').Path
if ((Get-FileHash -LiteralPath $swap).Hash -ne '5FE518FD479FCA6E176E5E72ADC90717E2D7DB755AFFF835B68DD36DAB6AB941') { throw 'Operator drift' }
& $swap -Mode Install
```

Confirm with `Install-2ab9c6d`. Verify both 205-file inventories, unchanged launcher and tasks, continuity and restored policy. Preserve `dist.pre-2ab9c6d`. Only after separate rollback authorization, the same gates and reconciliation of any in-flight work, use the two pin lines above and `& $swap -Mode Rollback`, confirming `Rollback-2ab9c6d`. Preserve all journals and prior rollback directories. Observe natural execution only.
