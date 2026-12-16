# Workflow and recovery

The checked-in [workflow](../examples/workflow.json) validates the [sample job](../examples/artwork.json), checks simulated Drive, Sheets, and Affiliate Portal records, generates a mockup, creates a product draft, pauses for approval, and then simulates publication. The submitted fixture supplies the artwork ID, original artwork reference, designer ID, assigned SKU, and product title. Missing fields or conflicting simulated source responses stop processing. There is no artwork modification stage.

## Configure a workflow

A workflow contains an ID, a list of stages, `maxAttempts` per stage, a fixed delay `retryDelayMs`, and a lease duration `leaseMs`. Give each stage a unique ID. Stage kinds are `validate`, `action`, and `approval`. Use a single validation stage first. An action stage requires an action from the following list.

| Action | Behavior in Phase 1 |
| --- | --- |
| `drive.readArtwork` | Verifies the original artwork reference |
| `sheets.readAssignment` | Verifies the assigned SKU and product title |
| `affiliatePortal.readSubmission` | Verifies designer attribution |
| `teeinblue.readDesign` | Returns a simulated design lookup |
| `flashTransfers.readProduct` | Returns a simulated transfer product lookup |
| `designEngine.readDesign` | Returns a simulated design lookup |
| `mockupify.generate` | Simulates starting a Mockupify export and records a reusable reference |
| `shopify.create` | Records a reusable product draft and attribution |
| `shopify.publish` | Records publication after a recorded approval |

A publish stage requires a preceding product creation stage and an approval stage between creation and publication. Approval applies to a particular job and stage. Multiple gates can be configured. Repeating approval for an already approved stage preserves its original recorded approver.

## Protected production window

The daily protected window starts at **4:15 PM America/Chicago**. Production resumes at **10:00 PM America/Chicago**, including across daylight saving transitions. Both the artwork-only and full production workers defer artwork generation and Drive uploads, Mockupify batch creation, design upload and export, and Shopify SKU writes. Read-only discovery, verification, reporting and reconciliation may continue. A dry run that would generate a PNG defers that step as well.

The worker reserves time before cutoff for bounded production operations and their journal checkpoints. A request already sent to a provider can still settle after cutoff. The worker records and verifies its result with reads and reconciles uncertain outcomes through the existing journal before any retry. A schedule deferral preserves earlier verified artwork receipts. Reopening the window makes pending work eligible again under the same approvals, duplicate checks, Hextom safeguards and publication rules.

Set `TEES4_MOCKUPIFY_EXPORT_MARGIN_MINUTES` to a positive whole number based on the time your exports need to complete safely. A new export needs more than that margin before the next 4:15 PM cutoff, and the reviewed verification interval can require a larger margin. Without the setting, a queued export waits for another check.

The Windows installers keep the recurring tasks disabled. Once separately approved and enabled, their default quarter-hour cadence includes 10:00 PM Central in both seasons. Custom intervals that drift off the hour include a daily wake-up at 10:00 PM Central. Overlapping launches are skipped. An already-running cycle can proceed when its next write check finds the window open. Otherwise the next scheduled cycle picks up pending work.

## Exercise simulated recovery

Use a fresh database path if you already ran this example in simulate mode. The commands below expect the repository root and the default example configuration. Set the export margin for this simulated run before invoking the worker. For example, `export TEES4_MOCKUPIFY_EXPORT_MARGIN_MINUTES=1` exercises the simulator with a one-minute threshold. Run the example outside the protected window and before the margin boundary.

```sh
export TEES4_DATABASE=.tees4/recovery-demo.sqlite
npm run --silent worker -- submit examples/artwork.json --mode simulate
npm run --silent worker -- run --fail-after-create
npm run --silent worker -- inspect JOB_ID
npm run --silent worker -- effects
```

Replace `JOB_ID` with the submitted ID. The job reports `retry_wait`, a `retryAt` time in epoch milliseconds, and a `SIMULATED_TIMEOUT` in its history. The effect ledger shows one mockup generation and one product creation. The injection happens after recording product creation, so the retry can reuse the receipt.

```sh
sleep 1
npm run --silent worker -- run
npm run --silent worker -- inspect JOB_ID
npm run --silent worker -- approve JOB_ID approve-publication --by local-operator
npm run --silent worker -- run
npm run --silent worker -- inspect JOB_ID
npm run --silent worker -- effects
```

Before approval, the report shows `awaiting_approval`, the draft stage reports `reused`, and the ledger has no publication. After approval, the completion report shows the designer, stage outcomes, approval details, and job history. The ledger shows one creation and one publication. To exercise recovery from an interrupted process, run the worker again once the interrupted stage's lease expires. The automated suite verifies that the recovered stage reuses the existing receipt.
