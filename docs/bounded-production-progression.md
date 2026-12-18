# Bounded Worker progression canary

The code is based on Worker PR #26, commit `38daac000fd38ee0143829c740be03f5e5c01d3a`.
The scheduled continuous creation path opts in only when the approved Worker process
environment sets `TEES4_PHASE_C_BOUNDED_PROGRESSION=true`. Use the existing production
grant and the ordinary scheduled entry point. The default keeps the one-step cadence.
Exact-SKU selection, owner-policy runs and read-only modes keep their existing behavior.

## Scope and safeguards

One invocation may finalize one candidate's admission and dispatch at most one
batch creation, design upload and export for that candidate. Each stage calls
the existing writer. A subsequent stage requires a fresh SQLite read showing
the prior acknowledged claim and its exact remote ID. The writer confirms the
exclusive batch and exact design membership by provider readback, and performs
its existing fresh source, collision and approval checks before dispatch.

An uncertain, pending or blocked result ends creation for that invocation.
An existing export or claim needing reconciliation follows the ordinary
single-step path. After one export acknowledgment, a later scheduled invocation
observes the provider and handles Shopify, final SKU verification and Sheets.
Existing completion work can still run as usual for previously created products.

The ten-minute budget prevents beginning or dispatching another creation stage
after its deadline. In-flight requests and durable checkpoint work retain their
existing deadlines and may finish after this progression budget. The runner
does not kill a process to enforce the budget. Keep the 60-minute minimum
export margin, the 4:15–10:00 PM Central blackout, and all existing fences.

## First canary and rollback

1. Obtain separate approval for the exact reviewed commit, one ordinary
   scheduled invocation with the option enabled, and a maintenance window with
   sufficient export margin. Preserve the 15-minute schedule and current
   locks. Check the existing journal, backup and provider state using the normal
   readiness procedure. Limit the canary by invocation, with the option off
   for subsequent activations unless separately approved.
2. Let the canary select its own next eligible SKU. Record the cycle ID,
   admission and stage timings, durable acknowledgments, and at most one
   export claim. If it encounters contention or a hold, let it defer. Never
   retry or force an uncertain export.
3. Use ordinary cycles to verify the export, final Shopify SKUs, Pending
   Integrations and Master Input. Check no duplicate product, claim or
   completion was created. Assess the target of two verified completions per
   eligible hour on a longer separately approved sample.
4. Turn the option off to restore single-step progression on the reviewed
   build. The change has no schema migration. If a binary rollback is
   required, use the separately approved PR #26 rollback procedure and
   leave the current journal and workbook records intact. Reconcile any
   unsettled claim through normal readback before another dispatch. Never
   restore an older journal over an accepted remote operation.

Each invocation logs per-step elapsed time and acknowledgment status, workbook
lock deferrals, and newly verified durable Shopify completion receipts. Existing
stage trace events continue to show provider and source timings. Run
`node scripts/report-production-throughput.mjs <log-directory> <ISO-start> <ISO-end>`
after building the reviewed Worker. Use offset-qualified timestamps, a range
covered by this build's telemetry, and allow the final invocation to report
before aggregating. Eligible clock hours exclude the protected window and
include lock contention and provider waits. The workbook deferral count
excludes Windows mutex skips, which remain in the launcher log.
