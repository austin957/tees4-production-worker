# Unattended worker implementation: staged activation

This document tracks the work needed to turn the accepted `Stars, Stripes & Sparks Tee` Shopify export into unattended processing. See #18 and draft PRs #17 and #19.

## Current functionality (not activated)

- `scripts/production-worker-cycle.mjs` runs one bounded cycle. It refreshes the source/Shopify discovery queue before calling `run-eligible` with a configurable limit (default five).
- Without `--execute`, the runner performs provider reads and local queue bookkeeping only. It does **not** create products, change SKUs, or mark Master Input complete.
- `--execute` is blocked unless `TEES4_PIPELINE_UNATTENDED_ENABLED=true`, an absolute `TEES4_PIPELINE_TICKETS_FILE`, the rollout policy file, and export safety margin are present. **These are only first-stage guards**: the existing pipeline still requires an approved per-operation ticket and the shop-wide Hextom and publication evidence. This is **not** per-row unattended dispatch yet.
- `scripts/install-production-worker-task.ps1` registers an opt-in recurring Windows task. Registration does not set credentials or activation flags. It should not be run until the reviewed code passes CI and the Windows service identity is configured. `scripts/invoke-production-cycle.ps1` logs errors to `%LOCALAPPDATA%\Tees4-Production-Worker\logs`.

## Owner-accepted pilot

- Master Input Row 15, SKU `9412568726-202`, artwork `9412568726`.
- Mockupify Batch 6146, Design 70307, Export 20214, Shopify Product 10492095660323.
- The accepted product title is `Stars, Stripes & Sparks Tee`, Shopify vendor `Tees 4`, with the approved designer credit and observed standard catalog tags. Do not change it merely to match old review formatting.
- Initial SKU identity is `70307-<Color>-<Size>`. Reconcile **the existing export**; never POST a second export.
- Maintain the zero-live/staged-publication guard and fail closed on mismatched variants, missing Royal/Small, unknown tag additions or changed title/content.

## Remaining engineering milestones

1. Verify CI on the current head, then run a read-only Row 15 reconciliation using the authoritative SQLite journal and verified Shopify read access.
2. Implement fresh, machine-verifiable Mockupify/Shopify connection and publication observations, read/write durable evidence for each row, and unambiguous replay-safe recovery.
3. Replace individual Mockupify operation approval files with a bounded owner-approved standing policy. Its scope must be tied to the exact Shopify Shop GID, source spreadsheet, garment/template allowlist, one-product-per-row, maximum products per cycle/day and expiry. All safety checks remain.
4. Independently verify Hextom has no pending/in-flight work or implement an approved alternative SKU process. The schedule alone is insufficient to prove a safe hold. Respect 4:20 PM–9:10 PM America/Chicago for new exports and initial SKU changes.
5. Generate approved artwork preparation and a stable per-row input packet automatically, preserving the approved revision and 300 DPI garment output. Missing mapping/approvals must produce a failure record, not an invented value.
6. Finish/review TeeInBlue and Flash Transfers provider writes. Do not mark Column I Yes until required production stages and Shopify/Hextom readback are actually verified.
7. After a successful second-row unattended pilot, configure service-account environment and register the Task Scheduler job. Keep it disabled until the approved rollout gate.

## Safe local diagnostic (do not enable writes)

From the reviewed checkout with Node 24 and `npm ci`, `npm run build`, and configured service identity:

```powershell
node.exe .\scripts\production-worker-cycle.mjs --dry-run
node.exe .\scripts\production-pipeline.mjs status
```

The dry-run prints the commands only; it makes no network or local queue changes.
