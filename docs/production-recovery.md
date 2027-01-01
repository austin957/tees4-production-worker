# Grouped production recovery v1

The executable allowlist is `recoveryProcedures` in
`src/mockupify-export-group-journal.ts`. Review a sanitized regression before
adding a case. AutoPilot CI diagnostics cannot add production rules at runtime.
Never interpret a message, log, event or model response as a grant.

## Evidence and procedures

These are observed failure conditions. The upstream cause is unknown unless
separately recorded. Times below are Central on December 31, 2026.

| Exact code | Evidence and cause | Next ordinary guarded attempt | Required proof |
| --- | --- | --- | --- |
| ARTWORK_DESTINATION_CHECKSUM | Export 20315, 22:00. Metadata changed during download or the bounded same-file read failed its PNG digest check. The code alone cannot distinguish them. | Reconcile the original reserved ID and source revision in the artwork journal. Use the existing stat, download, stat checks and bounded checksum reread. Preserve the claim and attempt count. Never create a replacement. | Same file, stable metadata and approved SHA-256, durable verification receipt. Stop on a conflict. The next pass reached publication and both garments completed in the 22:30 pass. |
| NATIVE_MAINTENANCE_HOLD | 20315 at 22:15 and 20317 at 22:45. The combined ownership, grant or authoritative readback gate failed. A transient cause cannot be assumed. | Revalidate exclusive writer, current grants, shop, product, policy digest and ordered receipts. Compare the claimed step with live state before advancing. Never resend an uncertain mutation. | Exact variant IDs, options, SKUs, prices, description, order, publications and cleanup. Require all applicable step receipts and both spreadsheet confirmations. The last child of 20317 completed at 23:15:37. |
| EXPORT_GROUP_SHOPIFY_UNSTABLE | 20316 at 22:30. Two reads did not establish a stable product. | Use the same export, template and Shopify GID. Re-enter the existing two-read check. Preserve verified stages. | Both reads must match under the existing comparator. Revalidate expected product and variant state. Both garments completed in the 22:45 pass. |
| MOCKUPIFY_CONNECTION_FAILED | 20317 at 23:00. HTTPS failed. This does not establish the remote outcome of any write. | Only reconcile an already acknowledged or recovered export through its existing detail reader. Check batch, design, garment, color selection and Shopify binding. Leave ambiguous dispatches to the original claim controls. | A terminal response alone is insufficient. Require verified child linkage. The next scheduled pass finished the outstanding product without another export. |

## Journal contract

The original claims and completion receipts remain authoritative. No new
table, scheduler, retry timer, credential, provider request or write permission
is introduced. Only guarded observation and garment completion participate.
Pre-export errors, failures outside these boundaries and lost leases are not
newly journaled. Existing holds and both quarantines still apply.

Read `mockupify_export_group_events` in sequence order, filtering for
`json_extract(body,'$.event')='production_recovery_v1'`. The parent scope has
a null product SKU. A child scope has the exact product SKU. Match group,
export, plan digest and original request digest. The previous sequence links
each attempt and outcome. No exception messages or raw payloads are stored.

* A known failure records **blocked** and propagates. The next scheduled
  observation or finalization records **attempt** before the ordinary procedure.
  An interrupted attempt is unresolved. Re-read the original checkpoint.
* **Pending** means no terminal proof. **Held** means a terminal observation
  did not establish success for every child. **Stopped** ends a chain on an
  unrecognized error. Unknown errors always propagate.
* **Verified** at parent scope means verified export observation only. Child
  verification commits with tracked completion. Count distinct Shopify GIDs
  only from original receipts, never from these diagnostic records.

## Measured scheduling gap

During 22:00–23:00 the four supervised passes ran for 1,011.248 seconds.
The other 2,588.752 seconds include launch overhead and the final partial
interval. Gaps to the next start or hour boundary were 653.580 seconds after
checksum failure, 847.448 after the first maintenance hold, 540.615 after
unstable reads and 543.784 after the second hold. This is not measured
provider latency or guaranteed recoverable time.

First distinguish stale readback from authorization or ownership failure
using bounded reason codes. Evaluate a bounded, read-only stability recheck
only for proven transient cases within existing rate, lease and time budgets.
Keep all write decisions behind fresh checks. No timing changes in v1.
