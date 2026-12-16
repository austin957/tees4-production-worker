# Final supervised production test

## Release order

Review PR #2 against `phase-1-production-worker` and approve its merge separately. PR #5 is stacked on PR #2. After PR #2 lands, retarget PR #5 to the resulting integration branch and review that the diff contains only the SKU handoff, rollout controls and reporting work. If PR #2 is squash-merged, rebase only the PR #5 commits onto the new base. Rerun typecheck, build and tests on the resulting stack. Keep both deployments and automatic SKU processing off during this review.

## Select one new assignment

Use one owner-reviewed physical Design Input Master row with exact column H Product SKU and column K Artwork SKU. Review the pinned source and approved PNG together with the exact Mockupify template, colors, sizes, expected prices, initial tags and Shopify metadata. The target must be a new product. Require a fresh complete duplicate scan and independently established zero live or scheduled Shopify publications for the selected shop and template. Confirm there is no conflicting Mockupify batch, export claim, or Shopify binding.

The existing writer scopes are the historical Bold Arrow and Electrician pilots. Those products already exist. Prepare a candidate-specific reviewed admission before dispatching a different assignment. The historical Electrician risk-accepted export route does not meet this unpublished-pilot acceptance test. Leave it outside this rollout.

## Supervised run and acceptance

- Start only in the verified Hextom-safe interval with enough time for export, base-SKU correction and independent readback. Use the greater of the configured export margin and reviewed verification budget. No new exports or initial SKU writes from 4:15 PM inclusive through 10:00 PM exclusive America/Chicago. Confirm Hextom has no eligible queued or running work and hold its access to the pilot until base-SKU verification. Keep the automatic policy path unset.
- Use the existing operation previews and separately approved live steps with the reviewed candidate's exact request digests. Preserve the existing durable export and SKU journals. Verify the returned Shopify GID and every variant ID against the finished Mockupify export. Approve the exact binding and SKU plan under the supervised workflow. Never resend an ambiguous request.
- Run the following from the built Windows checkout once the worker has performed the supervised update. The command opens the journal read-only and independently rereads Mockupify, the physical spreadsheet row, and Shopify. It returns a nonzero exit status on FAIL.

```powershell
node.exe .\dist\src\observed-worker.js mockupify-sku-replacement-pilot-report $skuPlanId | Set-Content -LiteralPath .\supervised-sku-report.json -Encoding utf8
```

The report lists every observed variant GID, Color, Size, expected column H SKU, observed SKU and match status. It also records missing, duplicate or unexpected variants. PASS requires exact export provenance, durable supervised approval and acknowledgment, an independently verified Hextom pause during the write, unchanged product data, zero Shopify sales-channel publications, and exact column H SKU on every variant. A failed source or publication read is a failed check. Preserve the report and claims for review. Do not release the pilot to Hextom or activate automatic SKU processing on FAIL.

## First automatic operating window

A PASS includes `automaticPolicyDraft` with the verified shop ID, writer installation and supervised plan ID, and `enabled: false`. Save it outside the repository. Stop for the owner's final approval before filling in the owner, approval reference, approval time and expiry and setting `enabled: true`. Approve only the first monitored Hextom-safe interval. Set the expiry no later than the independently verified end of that interval and before the 4:15 PM cutoff. Obtain fresh approval to extend the rollout. Keep current provider-side Hextom hold evidence, including no queued or in-flight work, through independent readback.

During that interval, run the existing reconciler for each separately authorized export correlation as its status becomes available. Monitor `automaticSku` in worker output and retain the export journal. Treat `RECONCILIATION_REQUIRED`, a stale or unavailable hold, publication drift, or any unexplained `HELD_FOR_REVIEW` as a stop for human review. Compare `verifiedCount` on `AWAITING_HEXTOM` with the expected variant count. Verify later Hextom processing separately. The worker does not schedule Hextom or publish the product.

For an immediate stop, atomically rename or remove the configured automatic policy file. Unset the policy variable for future launches. The worker rereads the policy at the last send gate. If a request has already been sent, retain its durable claim and reconcile by readback. See the [automatic mode configuration](sku-processing.md#enable-automatic-sku-processing-after-the-supervised-pilot) for the two file paths and writer requirements.
