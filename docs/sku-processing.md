# Phase 2 SKU processing

The read-only Sheets adapter targets the **Master Input** tab of **Design Input Master** (spreadsheet ID `1UxdIY03ICu5t2G0fEo0nor6-giAEF4xdMuNEvYN_JMM`). The Phase 2 workflow uses local fixtures. Phase 3 adds an authenticated [read-only intake](google-sheets.md) for the same sheet.

| Column | Field |
| --- | --- |
| A | Artwork name |
| B | Product title |
| C | Product description |
| D | Vendor |
| E | Product or garment selection |
| F | Colors |
| G | Tags |
| H | Assigned Product SKU |
| K | Assigned Artwork SKU |

The adapter supplies positional A–K data rows with physical row numbers. It leaves out headers and empty rows. The fixture format requires nonempty strings for A, B, D, E, F, H, and K, with C and G represented as strings that may be empty. Columns I and J are ignored. The parser preserves SKU text byte-for-byte, including leading zeros and case. It rejects repeated row numbers, repeated Product SKUs across the supplied rows, and conflicting artwork names for one Artwork SKU. Colors and tags remain raw text. The artwork reference and designer attribution are supplied separately because they have no mapped columns.

## Product binding and variant updates

An artwork job can contain multiple garment assignments. The simulator imports exported Shopify fixture products with explicit bindings between their Shopify product ID, Artwork SKU, and Product SKU. Each variant has its own Shopify ID and size/color options. The SKU assignment stage requires exactly one binding per assigned Product SKU before beginning writes. Missing, conflicting, or ambiguous bindings stop the job. The stage uses the imported variants and does not infer a size/color matrix from the sheet.

Every blank variant of an unambiguously matched product receives the exact value from column H. A variant that already has that value is considered assigned. Any other nonempty SKU is preserved and flagged for review. The worker does not parse or reverse a Hextom SKU.

The simulator checks the binding and current variant SKU inside a SQLite transaction before updating any blank variant. If a job stops partway through, the next attempt reads current values and continues with blank variants. The fixture importer is idempotent and preserves simulated updates when the original fixture is imported again.

The initial write window is protected daily from **4:15 PM inclusive to 10:00 PM exclusive America/Chicago**, including Central daylight time. A blocked job becomes eligible at 10:00 PM Central without using its retry budget. Run the worker again after the reported retry time. Dry-run reports planned and preserved variants without mutating them.

## Plan post-Hextom SKU recovery for Bold Arrow Emblem

Run from the repository root with Node.js 24. Set `TEES4_DATABASE` to an existing database containing the approved pilot binding. A consistent SQLite backup containing that binding works for testing. Configure the standard Shopify read credentials for `64c645.myshopify.com` and Google Application Default Credentials with read-only Master Input access.

```powershell
npm.cmd run build
npm.cmd run --silent worker -- shopify-post-hextom-recovery-plan '3e66387c-df11-4d88-ba05-cd498def29cb'
```

The command opens SQLite read-only and returns JSON. It rechecks the approved binding against the exact Shopify shop GID and domain, Product GID `gid://shopify/Product/10467506880803`, and physical Master Input row 9, including column H `8419620257-S105` and column K `8419620257`. It takes two independent complete Shopify product reads and stops on any difference, including a SKU change with the same Shopify timestamp. It also checks the binding and live Master Input evidence again before returning.

The pilot must be Active with the lowercase `adjust` tag absent. Each of the 14 variant GIDs must still have its bound Color and Size pair. The only accepted current SKU shape is the exact observed pilot pattern `70253-Color-Size-Color-Size`, using that variant’s actual values. The proposed final SKU uses the verified column H value and the exact Color and Size strings once. For example, `70253-Black-Small-Black-Small` maps to `8419620257-S105-Black-Small`. The observed SKU shape and tag state are insufficient to establish Hextom completion, provenance, or a pause. The planner stops for missing or ambiguous variants or source evidence, replaced GIDs, mixed SKU states, or any other current SKU shape.

The output sorts entries by variant GID. Its `operationId` is reserved for post-Hextom recovery, and its `digest` identifies the reviewed evidence and proposed values. The read-only report allows review during protected hours and reports when future writes would be blocked. It creates no approvals, execution claims, alerts, or mutations.

### Supervised pilot recovery

The read-only planner remains the default. The execution command requires both `--execute` and `TEES4_SHOPIFY_SKU_RECOVERY_ENABLE=true`. Only the exact pilot operation and digest below are admitted. If the live digest differs, stop for an independent review of the changed evidence. The command cannot substitute a new digest.

```powershell
$binding = '3e66387c-df11-4d88-ba05-cd498def29cb'
$operation = 'post_hextom_sku_recovery:v1:e000931a1c28243198e6a3a976863370af285b9658225e826df9ceecc83c0e3a'
$digest = '22c24f0e7843ba913d6fc8f6a24de11563601fc245ef7031aadc6f44a968764a'
npm.cmd run --silent worker -- shopify-post-hextom-recovery-plan $binding
npm.cmd run --silent worker -- shopify-post-hextom-recovery-inspect $operation
```

Use the existing [explicit single-app SKU writer configuration](mockupify-writer.md#configure-the-sku-writer-installation) with the same credential pair for read and write, the exact independently verified AppInstallation GID, and `read_products`, `read_publications`, and `write_products`. Before dispatch, the writer uses a separate authentication exchange to verify the shop GID, domain, installation, and write scope. The owner must separately approve all 14 old and new SKU strings for this exact operation. The approval stores two matching Shopify reads as its baseline and expires after 15 minutes.

```powershell
npm.cmd run --silent worker -- shopify-post-hextom-recovery-approve $operation --plan-digest $digest --by $owner --source $approvalEvidence --installation-id $env:TEES4_SHOPIFY_SKU_WRITE_INSTALLATION_ID
npm.cmd run --silent worker -- shopify-post-hextom-recovery-inspect $operation
```

Set `$owner` and `$approvalEvidence` to the approving owner and the actual evidence reference. Approval initializes the separate recovery tables and does not authorize another operation. The first initialization changes the SQLite schema. Reverify durability on the exact owner-controlled database after that initialization. If needed, record a fresh owner approval after verification and use its returned `approvalSequence`. The original pre-Hextom plan and journal remain intact. An unresolved original dispatch blocks recovery, and a recovery claim fences further original SKU dispatches for the same shop/product.

```powershell
npm.cmd run --silent worker -- mockupify-durability-verify $backupDirectory
npm.cmd run --silent worker -- mockupify-durability-status
```

An independent verifier must confirm a current product-specific Hextom hold, including no pending or in-flight work for this product. Point `TEES4_HEXTOM_SKU_PAUSE_FILE` to the access-controlled JSON record. Supply `shopId`, `productId`, `paused: true`, `noPendingWork: true`, `noInFlightWork: true`, `verifiedBy`, `source`, `verifiedAt`, and `holdUntil`. Use Unix epoch milliseconds and an interval of at most 15 minutes. The hold must have enough time for the mutation and readback and remain in force through both. The worker checks the recorded evidence and interval. It relies on the verifier for the actual Hextom state.

After separate live authorization, use the current approval sequence. Dispatch is blocked daily **4:15 PM inclusive to 10:00 PM exclusive America/Chicago**.

```powershell
$env:TEES4_HEXTOM_SKU_PAUSE_FILE = $recoveryHoldEvidenceFile
$env:TEES4_SHOPIFY_SKU_RECOVERY_ENABLE = 'true'
try {
  npm.cmd run --silent worker -- shopify-post-hextom-recovery-execute $operation --execute --plan-digest $digest --approval-sequence $approvalSequence
} finally {
  Remove-Item Env:TEES4_SHOPIFY_SKU_RECOVERY_ENABLE
}
```

The worker rechecks the binding, live Master Input evidence and complete Shopify snapshot, then commits an exclusive dispatch claim before one `productVariantsBulkUpdate` request with `allowPartialUpdates: false`. The request sets only each variant’s SKU. Verified completion requires an acknowledgment for all 14 exact values, two matching readback snapshots, preserved non-SKU fields in the product read, and an unchanged valid hold.

On any error, inspect the journal. If a claim exists, preserve it and keep the hold active while reviewing the outcome. A timeout, incomplete response, failed readback, or failure after the claim prevents a second dispatch. Reconciliation only reads Shopify and SQLite. It reports the current values and original claim evidence. Seeing all target SKUs without recorded completion leaves the result unverified. No recovery command restores `adjust` or triggers Hextom.

```powershell
npm.cmd run --silent worker -- shopify-post-hextom-recovery-inspect $operation
npm.cmd run --silent worker -- shopify-post-hextom-recovery-reconcile $operation --plan-digest $digest
```

## Simulate a sheet-backed job

Run from the repository root after `npm ci` and `npm run build`.

```sh
export TEES4_CONFIG=examples/sku-workflow.json
export TEES4_DATABASE=.tees4/phase-2.sqlite
npm run --silent worker -- load-shopify-fixture examples/shopify-products.json
npm run --silent worker -- submit-sheet examples/sheet-input.json
npm run --silent worker -- run
npm run --silent worker -- list
```

Add `--mode simulate` to the submission command to exercise local variant updates. The default is dry-run. The Phase 2 workflow handles initial SKU assignment on already-exported fixture products. The Phase 1 fixture workflow continues to handle its original product draft and approval example.

## Decisions needed before live integration

- Confirm how to locate headers and identify eligible Master Input rows, including whether any mapped fields can be blank. Confirm how the read adapter should retrieve text-formatted SKUs when the displayed value differs from the underlying sheet value.
- Define where the export supplies and persists the authoritative association with Shopify product and variant IDs, and how operators correct missing or ambiguous associations.
- Confirm the relationship between column F and the actual Shopify option names, sizes, and colors.
- Define how operators review preserved nonblank SKUs and reconcile legitimate catalog or sheet edits after a job has been submitted.
- Verify that a future Shopify adapter can prevent a concurrent external change between checking a blank SKU and updating it, including any Shopify or Hextom work that spans the protected boundary.

## Supervised handoff from a verified Mockupify export

When the worker reconciles a finished supervised export, it records the provider export ID, Shopify shop and Product GIDs, exact variant IDs and initial SKUs, and the current physical Design Input Master row with its exact column H and K values. Reconciliation holds published, ambiguous or already changed products for review. It compares the full exported product snapshot during SKU preflight, allowing a timestamp-only change. This path uses the existing SQLite export and SKU journals.

Before approving an export expected to carry `adjust`, independently verify in Hextom that the hold will cover export through base-SKU verification and that no queued or running work can reach the product. Record the real dashboard or support evidence under `publicationSafety.hextomHold` in the export review. Supply `source` (evidence reference), `verifiedAt` (Unix milliseconds, inside the reviewed interval), `noPendingWork: true` and `noInFlightWork: true`. Neither a schedule alone nor an unsigned local file proves the provider-side hold. The worker does not pause or resume Hextom.

After the existing export reconciliation verifies the product, inspect the handoff from a built checkout:

```powershell
node.exe .\dist\src\observed-worker.js mockupify-sku-replacement-handoff $correlationId
```

The result supplies the exact binding assignment for owner review. Use the normal binding proposal and approval controls. With the binding approved, run the same read-only command to obtain the exact SKU plan and request. A separate expiring approval of that plan and explicit execution are still required. Before execution, refresh the verified product-specific Hextom pause evidence, including `noPendingWork: true` and `noInFlightWork: true`. Keep Hextom held until the SKU readback reports `AWAITING_HEXTOM`. The protected 4:15 PM–10:00 PM America/Chicago interval still applies.

The worker sends one SKU-only update with partial updates disabled. It requires the full set to fit in Shopify's 250-variant request limit and verifies every variant against a separate Shopify read. A durable claim is preserved on a timeout, interrupted request or ambiguous result. Follow the existing SKU reconciliation and exception-review procedure before taking any further action. The post-Hextom verifier is a separate read-only check of every `ProductSKU-Color-Size` and removal of the exact `adjust` tag.

Roll out in order through offline fixtures, sandbox validation, one separately approved supervised export, and a reviewed monitored mode. Unattended production dispatch is disabled by default.

### Enable automatic SKU processing after the supervised pilot

Automatic mode is off when `TEES4_AUTOMATIC_SKU_POLICY_FILE` is unset. It applies only to newly authorized, independently verified exports in the selected shop. It does not create or approve exports, run a polling service, publish products, change tags, or start Hextom. The existing worker reconciliation invocation advances legacy handoffs when the configuration below is active. For the supervised production pipeline, use an explicit, owner-enabled [pipeline run](production-pipeline.md#discover-and-review-other-rows). The Row 15 pilot uses its separate supervised SKU approval.

1. Complete one separately approved, supervised live SKU update on the target shop and writer installation. Retain the SKU plan ID and its journal, including the live approval, provider acknowledgment, and `AWAITING_HEXTOM` readback with a verified Hextom pause. Keep the verified SQLite and backup configuration.
2. The owner records a time-limited authorization in a JSON file with `enabled: true`, `shopId`, `installationId`, `owner`, `approvalReference`, `pilotPlanId`, `approvedAt`, and `expiresAt`. All timestamps are Unix milliseconds. Exports dispatched before approval are excluded. Restrict the file and its directory to owner-approved administrative writers and give the service read access. Keep approval references and files outside the repository.
3. Obtain the actual shop-wide Hextom hold before the export. Review it against queued and running work and record the corresponding export review evidence. Maintain a separate JSON file with `shopId`, `paused: true`, `verifiedBy`, `source`, `heldSince`, `verifiedAt`, `holdUntil`, `noPendingWork: true`, and `noInFlightWork: true`. The hold must have been continuous since before the export. Refresh the dated provider observation as needed. The latest observation and its expiry must be within a 15-minute interval. These files record external verification. They cannot pause jobs or establish safety on their own.
4. After owner authorization, configure the reconciler process with both file paths and the existing authorized Shopify writer credentials. Run the normal supervised export workflow. The reconciler uses header row 1 for the authoritative H/K lookup, applies the 4:15 PM–10:00 PM Central block, and checks approval and Hextom again immediately before sending.

```powershell
$env:TEES4_AUTOMATIC_SKU_POLICY_FILE = $ownerApprovedPolicyPath
$env:TEES4_AUTOMATIC_SKU_HEXTOM_FILE = $verifiedHextomHoldPath
node.exe .\dist\src\observed-worker.js mockupify-writer-reconcile $correlationId
```

Disable immediately by atomically renaming or removing the policy file at its configured path. The worker rereads the file at the last write gate. Unset the environment variable for future launches. A request already sent remains subject to independent readback and journal reconciliation. If the worker committed a claim and stopped, inspect the export journal with `mockupify-writer-inspect`. The automatic mode never resends a claimed mutation. Only a verified `automatic_sku_readback` with `AWAITING_HEXTOM` records readiness for human handoff.
