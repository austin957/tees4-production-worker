# Settle acknowledged legacy SKU dispatches

This recovery tool appends a `legacy_dispatch_terminal_acknowledged` receipt for one exact original dispatch. It does not run the original SKU operation. The installed recovery command for base SKUs expects an unpublished product in its original `adjust` state. The final-SKU verifier reports an observation without appending an event. Neither is a terminal acknowledgement for the three reviewed, already-transformed products.

| Product SKU | Mockupify export | Shopify Product GID | Original dispatch ID |
| --- | --- | --- | --- |
| `7941046079-320` | `20220` | `gid://shopify/Product/10521617400099` | `f4c69e96-934e-4e4e-a5af-ef199123bb1e` |
| `7216454957-320` | `20216` | `gid://shopify/Product/10504471642403` | `48abbddd-6160-42e6-8adc-c2cb7869dd6b` |
| `7392638536-202` | `20212` | `gid://shopify/Product/10484926873891` | `44639b35-a225-4ae6-bc61-b55c3231ae7c` |

## Preview and approval

Use the reviewed recovery build and the existing `TEES4_DATABASE` path. Configure the normal read-only Shopify identity and product and publication read scopes. Start with a read-only preview for each exact dispatch. Replace the example with the applicable dispatch ID above.

```powershell
node.exe .\dist\src\cli.js mockupify-sku-replacement-legacy-settlement 'f4c69e96-934e-4e4e-a5af-ef199123bb1e'
```

The preview checks the exact immutable SKU plan, original live approval and claim, full Shopify mutation acknowledgement, durable base-SKU readback, approved binding, and archived finished-export product association. It makes independent stable Shopify reads and compares every original variant GID and exact Color, Size, and final SKU. A published product can pass this narrowly scoped readback while its publication policy remains held. Current Mockupify provenance and current Master Input binding are independent requirements for product completion. The Electrician's archived association can prove dispatch identity while its live provider and source-row holds remain in force.

Have the owner review the resulting `digest`, `durableHashes`, `shopifyDigest`, exact variants, and existing holds. Save a separate approval JSON for each dispatch with `dispatchId`, `digest`, `by`, `source`, `approvedAt`, and `expiresAt`. Use epoch milliseconds for the two timestamps. The approval interval can be at most 15 minutes. The source is the owner's nonsecret approval reference for the exact dispatch and digest.

## Record an approved terminal acknowledgement

Use a separately authorized idle recovery window. Follow the documented process and scheduler checks, and confirm the existing durability receipt. Pass a new absolute backup path in the authorized backup directory. The backup must not already exist.

```powershell
node.exe .\dist\src\cli.js mockupify-sku-replacement-legacy-settlement '<exact-dispatch-id>' `
  --execute --approval '<owner-approval.json>' --backup '<new-absolute-backup-path.sqlite>'
```

Execution compares the current readback and durable evidence to the approved digest. It takes a SQLite backup, checks its integrity and the affected evidence, rereads Shopify, and rechecks the journal and approval in the same SQLite transaction that appends the receipt. The receipt records the approving owner and reference, the durable and Shopify evidence digests, and the backup SHA-256. The command has no Shopify writer, export sender, Hextom writer, or Sheets adapter. It leaves price, publication, source bindings, product completion and existing claims untouched.

If the process stops after backup and before the append, retain the backup, verify the dispatcher has stopped, and obtain a fresh preview before using a new backup path for a permitted retry. If the append committed and the response was lost, a repeat with matching evidence reports `already_acknowledged` and appends nothing. Conflicting, expired, unknown, or stale evidence stops the operation. Do not resend the original SKU write or delete an old claim.

## Check deployment readiness separately from product completion

```powershell
node.exe .\dist\src\cli.js mockupify-sku-replacement-settlement-status
```

Use the reviewed recovery build for this registry check, including when the installed Worker is still on an older build. The command exits unsuccessfully for unresolved SKU dispatches, active or paused dispatch ownership, missing durability, and nonterminal or uncertain provider work. A new terminal dispatch receipt sets `terminalAcknowledged` for the original operation. The existing `settled` signal used by product classification retains its original behavior. Product completion, publication and provenance holds, and spreadsheet writeback remain subject to their existing independent gates. A passing registry check is only one part of the [deployment runbook](pr19-windows-recovery-rollout.md).

There is no migration. The receipt lives in the existing append-only JSON event table and changes no DDL or existing row. An older Worker can reopen the database and preserve the original fences and product holds. Its legacy registry does not recognize the additive receipt and can still report the dispatch as unsettled. For rollback retain the current journal, receipts, and verified backup. Keep using the reviewed recovery build for the deployment registry check. Restoring an older database over live journals requires separate authorization.
