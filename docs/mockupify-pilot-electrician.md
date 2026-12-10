# Electrician Mockupify pilot review

This is a read-only authorization preview for Master Input row 11, Product SKU `7392638536-202`, Artwork SKU `7392638536`, and Adult Shirt template `10679` (`Tee`, `Unisex T-Shirt`). The owner-approved title is `American Experience Electrician`, the Vendor is `Tees 4`, and the exact current Master Input wording must be preserved. Sizes come from the accepted catalog evidence for each of the 18 named colors. The approved final Shopify prices are Black `$19.98` and every other selected color `$19.99`.

The accepted Phase C digest is `3b4d1b9a3ac8cca8f48bd871f43c97fa10fb526b01b578e5875f95468f454c0c`. The approved lossy PNG digest is `da9324437950b2353763486e30a6ff814a07428d40d80b194075c75f72d78d51`. The preview can verify those local files, including the recomputed Phase C digest, named color order, pinned Drive source reference and checksum, and indexed Adult PNG dimensions, 300 DPI and the 1,500,000-byte ceiling. A successful local comparison does not refresh the live evidence. The preview opens no journal and performs zero HTTP requests. Keep the existing review files and receipts in place.

## Windows review

From the reviewed checkout, run the offline preview. It displays owner-approved settings even when the private evidence is unavailable.

```powershell
npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw 'Build failed.' }
npm.cmd run --silent worker -- mockupify-writer-electrician-preview
if ($LASTEXITCODE -ne 0) { throw 'Pilot preview failed.' }
```

For local file verification, set `$phaseC` to the saved JSON emitted by the accepted `production-prepare` run. Use the existing Step 127 named-color manifest to resolve the exact approved staged PNG. Adjust the scratch directory and saved packet filename to their actual local paths.

```powershell
$dir = (Resolve-Path -LiteralPath 'step-127-electrician-preparation').Path
$phaseC = (Resolve-Path -LiteralPath (Join-Path $dir 'electrician-phase-c-accepted.json')).Path
$manifest = Join-Path $dir 'electrician-preparation-named-colors.json'
$items = @((Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json).assignments |
    Where-Object { $_.productSku -ceq '7392638536-202' })
if ($items.Count -ne 1 -or -not $items[0].artwork.preparedPath) { throw 'Expected one electrician assignment with an approved PNG.' }
$png = $items[0].artwork.preparedPath
if (-not [IO.Path]::IsPathRooted($png)) { $png = Join-Path $dir $png }
$report = npm.cmd run --silent worker -- mockupify-writer-electrician-preview "$phaseC" "$png"
if ($LASTEXITCODE -ne 0) { throw 'Pilot evidence did not verify.' }
$packet = ($report -join "`n") | ConvertFrom-Json
if ($packet.executionAuthorized -ne $false -or $packet.phaseC.state -cne 'local_packet_and_png_verified') { throw 'Unexpected pilot preview state.' }
$packet | ConvertTo-Json -Depth 40
```

Using the same `$phaseC` and `$png`, run the optional read-only checks with the installed-account credentials and the Shopify publication read scopes. Set `$env:NODE_USE_ENV_PROXY = '1'` if the worker uses an HTTPS proxy. The command verifies the current template, selected color IDs, names, sizes and exact catalog price strings, and probes publication read access in the shop identified by the packet. It performs no writes and retains the electrician admission block.

```powershell
$json = npm.cmd run --silent worker -- mockupify-writer-electrician-preview "$phaseC" "$png" --inspect-live
if ($LASTEXITCODE -ne 0) { throw 'Pilot evidence did not verify.' }
$result = ($json -join "`n") | ConvertFrom-Json
$result | Select-Object executionAuthorized, metadata, live, resolved, blockers, missingEvidence | ConvertTo-Json -Depth 15
```

If the original accepted JSON is unavailable, retain the prior digest and bring the new packet to the owner for review. The electrician assignment stays blocked on the generic writer route. The dedicated workflow below can admit only an independently authorized empty batch. Upload and export remain blocked by the electrician journal scope. The existing row 9 pilot keeps its own admission rules.

## Review the isolated batch only

Use the same `$phaseC` and `$png` files from the electrician verification. Create a local `$batchEvidence` JSON file with these fields. Supply real references from an independent read-only Mockupify dashboard check of the connected Shopify shop and exclusive control of the proposed batch. Use `observedAt` as the observation time in Unix epoch milliseconds. The worker requires the observation to be less than 30 minutes old through the claim. The JSON provides evidence for review and does not record an approval.

```json
{
  "shopId": "gid://shopify/Shop/76973965603",
  "shopDomain": "64c645.myshopify.com",
  "observedAt": 0,
  "connectionEvidence": "Reference to the current Mockupify connection observation",
  "exclusiveBatchControlEvidence": "Reference to the verified exclusive operator control"
}
```

Replace the example `observedAt` with the actual observation time. Run the read-only preview from the updated Windows checkout.

```powershell
npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw 'Build failed.' }
npm.cmd run --silent worker -- mockupify-writer-electrician-batch "$phaseC" "$png" "$batchEvidence"
if ($LASTEXITCODE -ne 0) { throw 'Batch-only preview failed.' }
```

Expect `executionAuthorized: false`, the empty batch `tees4-2bc2130b15f534bdaa8f7bbc78399bb3`, and request digest `d0ecf3f772f17edaa435decb703cf63577fc0967777ce8db0677517c5cf87c54`. The separate `approvalDigest` binds the full reviewed plan, the request, the shop and batch evidence, and the expected side effect. A changed observation requires a new preview and new approval. The eventual owner approval must specify `operation: create_batch`, the `approvalDigest`, approving owner (`by`), explicit approval reference (`evidence`), and future `expiresAt` in Unix epoch milliseconds. Stop at owner review.

A separately permitted supervised dispatch uses the same three evidence files, the reviewed preparation manifest and artwork configuration, the existing isolated production queue and verified durable worker database, and the distinct owner approval file. It reruns Phase C against live Sheets, Drive, Shopify and Mockupify, including the artwork approval and fresh Shopify duplicate scan. It compares the current pilot-specific evidence to the accepted packet and checks the catalog, source and batch collisions again before recording the one-time claim. The general catalog digest may change as unrelated products change. No other pilot evidence can change. The only possible remote write in this scope is creation of the exact empty batch.

**Recovery.** Inspect the journal first. If the claim is in flight or uncertain, retain it and reconcile using the existing read-only Mockupify recovery procedure. Recovery requires the exact request digest, a unique matching batch name and independently verified remote ID, verified empty membership, and an attestation that the original dispatcher stopped. A missing or ambiguous candidate stays held. There is no automatic rollback, remote deletion, or retry. [Writer reconciliation procedure](mockupify-writer.md#recovery-and-binding-review)

### Diagnose an interrupted batch attempt

For a separately authorized attempt, capture stderr in a new attempt log and stdout in the separate result file. The worker writes `electrician_batch_stage` JSON to stderr with the stage name, state, timing and any failure code. Shopify detail progress adds aggregate counts only. Keep both files, the attempt marker and the approval. A wrapper's pre-launch message is not evidence of a sent POST. `JOURNAL_CLAIM` completes only after SQLite commits the one-time claim. The `POST` stage starts after that commit and a final durability and approval check.

The trace covers local multipart verification, journal opening and durability, Phase C Sheets and Drive verification, Shopify identity and both catalog indexes and product details, Mockupify batch, design, export and template reads, and the final writer source, shop, template and collision checks. Each stage has a deadline. Most stages have 90 seconds, full artwork checks have 3 minutes each, Shopify product details have 15 minutes, and the entire Phase C preflight has a 24-minute limit. The POST and its response body have a 15-second limit. The batch and its empty membership are read back under separate deadlines.

The Shopify detail stage reads indexed products in groups of up to 24 and follows each product’s variant cursor until its inventory is complete. It still requires the verification index and bounded reconciliation. Progress events report targeted products, completed detail reads, verified variants, HTTP attempts, retries, throttle responses, and cumulative scheduled wait in milliseconds. Requests and response bodies have a 15-second deadline per attempt, with bounded read retries. A detail stage timeout cancels pending Shopify reads and prevents the journal claim.

A stage timeout exits with an explicit `MOCKUPIFY_BATCH_<STAGE>_TIMEOUT` code. Before the durable claim, a timeout prevents dispatch. A POST or readback timeout after the claim records `uncertain` before exiting, with the result written to stdout. If the process was interrupted before it could write an outcome, a surviving `dispatching` claim still blocks retries. Use the same worker database and Mockupify account when checking the journal and remote batches. A missing result file alone cannot establish whether the request was sent.

## Review the upload for existing Batch 6139

Run from the updated Windows checkout with `TEES4_DATABASE` pointing at the existing worker database that acknowledged Batch 6139. Use the unchanged accepted Phase C packet as `$phaseC` and the approved compressed Adult PNG as `$png`. Obtain fresh independent evidence for the connected shop and exclusive control of Batch 6139. Save it as `$uploadEvidence` in a new JSON file using the schema above, with the actual observation time and evidence references. Preserve the original batch evidence.

```powershell
npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw 'Build failed.' }
node.exe .\dist\src\observed-worker.js mockupify-writer-electrician-upload "$phaseC" "$png" "$uploadEvidence"
if ($LASTEXITCODE -ne 0) { throw 'Upload preview failed.' }
```

The preview uses a read-only SQLite connection. It encodes and decodes the exact `POST /api/designs/` multipart request locally and returns every field, the file metadata and checksum, `requestDigest`, and the upload-specific `approvalDigest`. It compares the journal to the accepted packet, including the original Drive revision, source artwork name and copy. It returns `executionAuthorized: false`. To perform the fresh read-only Phase C checks as part of the preview, add `--manifest "$manifest" --config "$artworkConfig"` using the reviewed files. The preview without those options validates the saved evidence and reports that current Phase C has yet to be verified.

Review the exact title, description, credit, Vendor, tags, Batch 6139 and design reference. Any eventual approval must explicitly specify `operation: upload_design`, the displayed `approvalDigest`, the owner and approval evidence, and a future expiry. The earlier batch approval cannot be reused. The dispatch reruns live source, artwork, duplicate, shop and catalog verification, checks exclusive control evidence is still fresh, confirms empty membership immediately before the durable claim and independently verifies a single matching design after the response. The provider's design listing verifies identity and metadata. The worker verifies the transmitted PNG checksum locally. An ambiguous upload is held for reconciliation with independent evidence of the design ID and artwork digest. Start a new supervisor log and preserve all existing records. The upload workflow cannot create a batch or trigger Shopify export, publication or Hextom processing.

## Metadata and publication observations

Master Input row 11 has a 148-character description without the required `Tees-4` attribution, so `descriptionFitsWriter` is false. The separately labeled upload candidate preserves the full source description and appends a blank line and `Designed by Tees-4`. The candidate is 168 characters, within the 255-character design description limit. The preview uses the writer's multipart encoder and decodes the result locally to verify exact title, description, tags, Vendor, pricing field and PNG bytes. No field is shortened or normalized. The writer keeps its existing NUL, malformed text, length and `adjust` tag checks. The local result verifies serialization only. [Authenticated Mockupify OpenAPI](https://mockupify.io/api/schema/)

Authenticated Mockupify reads returned the non-library template `10679` with all 18 approved base prices. The OpenAPI design schema says that the design description follows the template description, `search_tags` are added to template tags, and `extra_price` is added to every variant price. The upload candidate uses `extra_price: "0.00"`. The design title is followed by the template title and optional `extra_title`, so an exact Shopify title of `American Experience Electrician` needs independent evidence of an applicable account setting or supported behavior. Catalog detail omitted template tags and description. Review the installed template settings and obtain evidence of exact initial Shopify copy, title projection and exported variant prices. [Authenticated Mockupify OpenAPI](https://mockupify.io/api/schema/)

The configured Shopify read client identified the expected shop and passed its publication-access probe. In a bounded read of 48 finished Mockupify exports, 47 exposed no product records and none established a template `10679` export. That read did not establish an initial Shopify product state or exported variant price for this template. Supply a traceable same-template export with its design, export ID, exact Shopify Product GID and timestamped initial readback, or obtain equivalent account-specific confirmation from Mockupify. Current Shopify state alone cannot establish initial publication. Review the exact template tags and the current Hextom rules, eligibility, schedules and queued runs separately.

## One-time, risk-accepted Electrician export pilot

The ordinary export-readiness report still requires independent proof of prices and publication behavior. The dedicated pilot below is limited to Batch `6139`, Design `70279`, Template `10679`, and the exact approved 18-color request. Mockupify may publish the product immediately, and the initial Shopify retail prices are unverified. The worker has no automatic publish, edit, unpublish, or delete action. Review the Hextom queue and schedule and arrange a monitored interval. The worker checks a fresh complete Shopify catalog, the exact acknowledged design, the template, the source row, the durable journal, the protected interval, and the verification margin before claiming the single request.

Create a local `electrician-pilot-observation.json` from current evidence. Use the Shopify `shopId` and `shopDomain` from the acknowledged journal. The other root fields are `connectionObservedAt` in Unix milliseconds, `connectionEvidence` and `exclusiveBatchControlEvidence` as evidence references, `expectedTags` as an array of the expected Shopify tags, and `observationWindow` with `startsAt` and `endsAt` in Unix milliseconds, `minimumMinutes` as a positive integer, and `evidence` referencing the current Hextom schedule and queue review. The Mockupify connection observation must be less than 30 minutes old at dispatch. Set `TEES4_MOCKUPIFY_EXPORT_MARGIN_MINUTES` to the reviewed positive whole-minute margin, allowing time for the live catalog preflight before the required export and verification margin.

```powershell
$env:TEES4_MOCKUPIFY_EXPORT_MARGIN_MINUTES = Read-Host 'Reviewed export and verification margin in whole minutes'
node.exe .\dist\src\observed-worker.js mockupify-writer-electrician-export-pilot .\electrician-pilot-observation.json
```

Review the preview with the owner. Proceed only after a separate final owner approval of the exact `approvalDigest` and `riskAcceptance` displayed. In `electrician-final-owner-approval.json`, record `operation` as `start_export`, `digest` as that `approvalDigest`, `riskAcceptance` verbatim, `by` as the approving owner, `evidence` as the explicit final approval reference, and `expiresAt` as future Unix milliseconds. Preserve both JSON files. The owner approves the operation, and the worker performs it with the following invocation only after that approval.

```powershell
node.exe .\dist\src\observed-worker.js mockupify-writer-electrician-export-pilot .\electrician-pilot-observation.json --execute --approval .\electrician-final-owner-approval.json
```

The worker follows an acknowledged export with bounded readback. The journal records the authoritative export-to-product association, actual Shopify metadata, prices, options, SKUs, live or staged publication and the associated design and Shopify featured media. The approved upload checksum establishes design provenance. The Shopify read does not verify rendered image bytes or visual appearance. All results remain held for owner review regardless of matching metadata. If readback is pending, interrupted, or uncertain, preserve the claim and use `mockupify-writer-reconcile <correlation-id>` followed by `mockupify-writer-inspect <correlation-id>` with the ID returned by the preview. Never repeat the export because of an empty result or a transport error.

## Review export readiness for Design 70279

Use the existing Windows worker database that acknowledged Batch 6139 and Design 70279. The command opens the database read-only. With `--inspect-live`, it compares the 18 selected color IDs, exact per-color sizes and catalog base prices with template 10679, checks that the batch has exactly the acknowledged design and no existing export, and probes Shopify sales-channel publication reads. The checkout must use a credential that can read the connected Mockupify account. Omit `--inspect-live` to review the recorded evidence locally.

```powershell
node.exe .\dist\src\observed-worker.js mockupify-writer-electrician-export-readiness --inspect-live --check-shopify-duplicates
```

The duplicate option runs the complete Shopify catalog check using both indexes and full variant reads. It flags candidate titles, handles, Product and Artwork SKUs, and the exact design ID's SKU prefix. It also compares the current physical Master Input row with the acknowledged plan. A clean result has complete catalog coverage, zero candidates, and `sourceVerified: true`. The supervised export writer runs its own full scan before claiming an operation and refreshes the Mockupify batch and export inventory and physical Master Input row after the scan. A failed scan or any candidate holds the dispatch before it can claim or send the request. The electrician-specific dispatch gate remains closed.

The documented API payload for `POST /api/exports/` contains only `batch` and `colors`. The selected colors identify the template through its globally unique color IDs, and the current template supplies the size matrix. The readiness report holds if the reviewed matrix does not contain 140 variants. The documented payload has no size overrides or publication controls. The installed account must be independently shown to produce the reviewed size matrix, final retail prices, and zero live or staged Shopify sales-channel publications.

The owner visually confirmed that the Mockupify export dialog selects products and colors and offers no separate retail-price or publication control. `--inspect-live` now reports the field names actually returned by `/api/products/` for Template 10679, plus its description and tags when the catalog exposes them. A missing value does not establish an empty template setting. The title projection applies the documented design-title, template-title and extra-title order to the recorded design and current template title. Compare it to the required title. Catalog prices and the reviewed `extra_price` describe inputs. They do not authenticate the exact final retail price for every Shopify variant.

The report displays the candidate export request and its request digest. It leaves the approval digest unset and reports the electrician export gate as blocked. Successful catalog, design and Shopify scope checks establish those observations only. Completing the remaining review requires account- and template-specific evidence for the exact initial Shopify title, rendered description, Vendor, combined tags, full option matrix and final per-variant retail prices. The uploaded `extra_price` is one design-level value. The catalog's base prices and that value do not establish the initial Shopify retail prices.

To search without already knowing an export ID, check up to 50 finished export details per run, newest first. The result reports inspected, uninspected, empty, numeric-only and failed records, so a bounded search with no candidate does not establish absence. It traces an eligible candidate by batch, design, template and explicit provider-returned Shopify Product GID and performs a stable read of the most recent candidate. Pass `--history-offset <nextOffset>` to inspect older records in the current ordering. New exports can shift that ordering. Use `--reference-export <existing-export-id>` to examine a specific candidate or retry a failed read.

```powershell
node.exe .\dist\src\observed-worker.js mockupify-writer-electrician-export-readiness --inspect-live --discover-history 50
```

After the first 100 finished records, the targeted read-only sample below excludes inventory rows with a null batch because they cannot satisfy the existing historical trace requirement. It spreads the reads across the remaining linked records and reports the inspected IDs, representative empty records, image counts and product-row ID coverage. It never advances the sequential offset. A sampled result cannot establish that the remaining history contains no match.

```powershell
node.exe .\dist\src\observed-worker.js mockupify-writer-electrician-export-readiness --inspect-live --discover-history 25 --history-offset 100 --history-linked-sample
```

In Steps 300–301, 99 of 100 finished export details returned no product rows. The parser requires an actual `products` array and preserves its entries. Missing or null arrays and malformed rows fail validation. The job's `finished` status and its image counts are separate from item-level `created` status and Shopify identity. In a product row, the Mockupify `product.id` identifies the template. The optional decimal-string `shopify_product_id` is a lookup hint. Historical tracing requires `shopify_product_gid` and rejects conflicting identifiers. Legacy records have returned null batches and empty arrays, whose cause requires provider confirmation. No equivalent reverse mapping is established by the supported batch, design, or template reads. [Mockupify API contract](https://mockupify.io/api/schema/)

The historical result reports the **current** Shopify metadata, prices, status and channel publication state. If this worker database holds a reconciliation for the same shop, export, batch, design and product, it compares the earliest retained readback with the current result. An earliest retained readback is an observation at its recorded time. Initial behavior still requires a contemporaneous creation record, independently captured initial Shopify state, or account-specific Mockupify confirmation. If an existing `products/create` webhook was retained, it contains full details for at most 100 variants. The 140-variant pilot therefore also needs initial price evidence for the remaining variants and separate evidence of live and staged channel publications. [Shopify webhook contract](https://shopify.dev/docs/api/webhooks/latest) Shopify `ACTIVE` and zero sales-channel publications are separate conditions. Review any staged publication as well.

In Hextom, use **Scheduled Tasks** to inspect each relevant job, especially Channel Availability. Record its exact eligibility filters, actions, enabled status, schedule and timezone. Use **Bulk Edit Tasks** to inspect queued or running work, including its filters and whether it could pick up products added after the task was queued. The archived row 9 evidence records Active + `adjust` + unpublished and a configured 7:00 PM America/Chicago run, with history displayed near 6:00 PM. Its display timezone and current queue are unverified. Shopify product and publication reads cannot reveal Hextom task configuration. A dated dashboard read or provider confirmation can record the evidence without a screenshot. [Archived Hextom observations](mockupify-pilot-row-9.md#hextom-publication-timing) [Scheduled tasks](https://bpe-help-center.hextom.com/article/732-tutorials-on-using-scheduled-tasks-bpe) [Queued tasks](https://bpe-help-center.hextom.com/article/680-why-is-my-task-queued-bpe)

The owner observed that the SKU task processes `adjust` products and appends color and size, that cleanup removes `adjust`, and that scheduled runs occur. These observations do not establish the current publication rule, timezone, queue contents or the electrician's exclusion. Readiness flags an `adjust` tag found on the template as well as on the reviewed design or expected product.

Independently verify that the final product cannot trigger Hextom processing or automatic publication before owner review. Record a safe interval and a minimum time for export and verification. Set `TEES4_MOCKUPIFY_EXPORT_MARGIN_MINUTES` in the PowerShell session to the reviewed positive whole-minute budget. The writer requires strictly more time than the larger of that value and the reviewed minimum before both the safe interval's end and the daily 4:15 PM America/Chicago cutoff. Exports remain blocked from 4:15 PM inclusive to 10:00 PM exclusive.

### Validate the export evidence packet

Ask Mockupify support for the initial Shopify payload or equivalent account-specific evidence for Batch 6139, Design 70279, Template 10679 and the request digest reported by readiness. Ask for the exact title including any suffix rule, rendered description and credit, Vendor, combined tags, option names, all 140 initial retail prices, product status, and immediate or staged channel publications. The exact checked settings or traceable initial payload should explain why the product will stay unpublished until review. Obtain Hextom evidence separately from its dashboard or support. Record both sources locally as JSON:

| Location | Fields |
| --- | --- |
| Root | the report’s `requestDigest` for `proposedRequest`, `shopId` from `shopifyExpectation`, `templateId` as the number `10679`, and the `mockupify` and `hextom` objects |
| `mockupify` | `reference` to the account-specific evidence, `title`, `descriptionHtml`, `vendor`, `tags` array, `status`, `optionNames` array, `variants` array of `{ "color": "…", "size": "…", "price": "…" }`, `livePublications` and `scheduledOrStagedPublications` counts, and `remainsUnpublishedUntilReview` boolean |
| `hextom` | `rulesReference`, `scheduleReference` and `queueReference` to the dated observations, `checkedAt`, `startsAt` and `endsAt` in Unix milliseconds, `minimumMinutes` as a positive integer, plus `eligibleForAutomation` and `queuedWorkAffectsPilot` booleans |

Use observed values for the Mockupify fields and compare them with `shopifyExpectation`. The evidence validator checks the rendered design wording and credit, title, Vendor, reviewed tags, option order, all 140 variant prices, unpublished status, and the Hextom interval. The queue check must be performed within the reviewed interval. The file is a record for review. A match does not independently authenticate the cited sources or issue approval.

```powershell
node.exe .\dist\src\observed-worker.js mockupify-writer-electrician-export-readiness --review-evidence .\electrician-export-evidence.json
```

For a fresh read-only service check with the same packet, add `--inspect-live --check-shopify-duplicates`. The report includes the evidence packet digest and leaves the export approval digest unset.

## Authorization gates

Each future operation requires a fresh preview of the complete request, its exact request digest, and a separate expiring owner approval bound to the plan, request digest, verified IDs and expected side effects. The supervised writer must durably claim the operation once before sending it. Retain acknowledgments and reconcile uncertain results through reads before considering any other operation. The initial overview contains the exact batch request digest. Use the Batch 6139 upload preview above to compute its request and approval digests from the acknowledged journal and accepted files. The Electrician export requires the dedicated one-time pilot command and separate risk acceptance above.

1. **Isolated batch.** Verify the worker and backup database durability, exclusive control of the batch, current physical row and both SKUs, and the exact shop connection. Run a fresh complete Shopify duplicate check and confirm there is no conflicting binding, journal claim, batch or design correlation. Review the exact empty batch request and obtain its own approval. The electrician upload requires the acknowledged Batch 6139 journal and verified empty membership.
2. **Artwork upload.** Revalidate the exact pinned Drive source, parent and derivative approvals, PNG bytes and size, named colors, and current row. Verify the batch is uniquely identified and empty. Review all multipart fields, including the exact description, attribution, Vendor, tags, title composition and any supported pricing fields. Confirm that the current writer can send the text and credit intact. Obtain a fresh upload approval tied to the verified batch ID and approved PNG. Before reviewing export, confirm the batch contains exactly the one acknowledged or reconciled design with its exact metadata and artwork evidence.
3. **Shopify export.** Independently verify the final title, description, Vendor, tags, option labels, all color and size combinations, prices, and publication behavior for the configured Mockupify account and template `10679`. The documented export payload has only `batch` and `colors`, and the design upload exposes a single `extra_price` field. Verify how the catalog and template produce the approved final prices. Keep export blocked if they cannot be produced exactly. Refresh the full Shopify duplicate and shop checks, verify publication read access and that the exact batch has one reviewed design and no existing export. Confirm export budget, quota, and a verified Hextom-safe interval including observation time. The protected window runs from **4:15 PM inclusive to 10:00 PM exclusive America/Chicago**. Configure and observe `TEES4_MOCKUPIFY_EXPORT_MARGIN_MINUTES`. Obtain a fresh export approval only after these checks and the exact request digest are available.

## Publication and reconciliation

Historical row 9 evidence describes Mockupify producing Shopify `ACTIVE` with zero channel publications. Shopify `ACTIVE` is a product status separate from publication. The documented export request has no `DRAFT` or channel selector. The exact initial behavior for the electrician template and installed account still needs independent confirmation. Keep export on hold if the initial state, current or staged channel publication behavior, or Hextom eligibility and observation interval are unverified. [Mockupify OpenAPI](https://mockupify.io/api/schema/) · [Row 9 publication evidence](mockupify-pilot-row-9.md#hextom-publication-timing) · [Shopify Product publication fields](https://shopify.dev/docs/api/admin-graphql/latest/objects/product#field-Product.fields.resourcePublicationsV2)

Before export, verify that the resulting tags and product state will keep the electrician product out of automatic Hextom processing and publication. A temporary observation window alone cannot establish that the product will stay unpublished. If template `10679` contributes an eligible tag such as `adjust`, hold for owner review of the disposition. This pilot does not change Hextom settings or tags to avoid the rule.

After any separately authorized export, verify the exact batch, design, template and colors in the export record. Use the export-returned Shopify Product GID to verify the target shop, `ACTIVE` status, zero current and staged publications across channels, and expected metadata, prices and variants. Repeat publication reads during the verified interval. Verify each unique initial SKU uses the exact Mockupify design ID, color and size; leave binding and later SKU work to separate reviews. Hold and preserve the journal on missing or conflicting evidence. Publication, Hextom processing, Shopify SKU writes and Master Input Column I completion are outside this pilot.

### Verify catalog memory and process exit on Windows

Use a new diagnostic directory. This check reads and verifies both Shopify indexes and every variant. It opens no queue database and requires only the existing Shopify read configuration.

```powershell
npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw 'Build failed.' }
$audit = Join-Path $PWD ("catalog-read-only-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $audit -ErrorAction Stop | Out-Null
$node = (Get-Command node.exe -ErrorAction Stop).Source
$worker = (Resolve-Path -LiteralPath '.\dist\src\observed-worker.js').Path
$process = Start-Process -FilePath $node -ArgumentList ('"{0}" shopify-catalog-check' -f $worker) `
    -NoNewWindow -Wait -PassThru -RedirectStandardOutput (Join-Path $audit 'result.json') `
    -RedirectStandardError (Join-Path $audit 'diagnostic.log') -ErrorAction Stop
$workerExit = $process.ExitCode
Set-Content -LiteralPath (Join-Path $audit 'exit-code.txt') -Value $workerExit
if ($workerExit -ne 0) { throw "Catalog check exited with $workerExit. Inspect $audit." }
Get-Content -Raw -LiteralPath (Join-Path $audit 'result.json')
```

A complete result reports the product and variant counts. Stage events include RSS, heap usage and limit, peak RSS, the worker PID and the last completed stage. The separate Node supervisor inherits the streams and records the child exit code or signal, including the raw hexadecimal Windows exit status. It never retries. For a separately authorized launch, the same supervisor can wrap the existing worker invocation with the same arguments and a fresh attempt directory. For abnormal shutdown, preserve the original streams, approval, and marker and reconcile the journal independently.

A fatal runtime error or forced OS termination can skip the worker's exit handler. A console or process-tree termination can also stop the supervisor. An empty result and a truncated trace do not identify the cause. On the original Windows host, review the Application log around the incident for **Application Error** and **Windows Error Reporting** events, and the System log for **Resource-Exhaustion-Detector** event 2004. If process-exit auditing was already enabled, inspect Security event 4689 for the worker's PID and exit status. Compare these with any existing PowerShell transcript or wrapper log. Review the records locally because they can contain private paths or command lines.
