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

## Phase 2 — bounded reads and queue coverage

Only acknowledged or recovered grouped exports can spend one extra read
budget **for the lifetime of the group**, across both providers, all children
and process restarts. An atomic `bounded_read_v1` attempt in the existing
group journal consumes that budget even if the process dies. A subsequent
`read_confirmed` records a read only. It never establishes product completion.
A stopped read or an attempt without an outcome requires ordinary guarded
reconciliation. Diagnostics do not store provider payloads or credentials.

* Mockupify requires ECONNRESET from the first GET of the exact export path.
  One GET may confirm the complete batch, design, template, color and product
  binding. Generic connection errors, mixed failures, 429 and ambiguous
  dispatches do not authorize an extra call.
* Shopify requires two successful reads of the exact product differing only
  by a forward updatedAt. A third independent read must equal the second in
  full. No failed POST is retried. GraphQL read queries use the existing
  authenticated transport with a single attempt and no new token grant.
  Missing products, authorization failures, changed prices, variants or
  publication, generic native holds and checksum failures stay blocked.
* Wait 300 ms, check the original lease, policy, group and exclusive ownership,
  GET the exact workbook metadata owner and validate the installed Shopify
  app and scopes before and after the confirmation. Propagate cancellation.
  The five-second acceptance deadline includes backoff. Synchronous SQLite
  contention may delay rejection. No mutation or export dispatcher runs
  inside this procedure. All downstream checks remain mandatory.
* Pre-registration failures lack an acknowledged group or stable export
  binding. Existing pipeline holds and checkpoints retain their turns.
  No new pre-export retry authority or incident schema was added.

### Master Input order

Scheduled shared mode orders untouched assignments by physical source row.
An unregistered family takes the turn of its first row and rotates by the
latest member attempt, including a matching checkpoint after interruption.
Historical attempts affect order only. No SKU suffix receives priority.
A solo cannot overtake an available family. When an existing single journal
precludes grouping, independent solos retain the existing capacity checks.
Three family preparation turns are permitted per pass. A newly proven
template-specific supplier color hold removes only that assignment before
registration. All partial plans are discarded and the remaining membership
and preparation profile are recomputed. Other local holds defer the family.
Title-only ambiguity and possible Shopify duplicates record a turn then stop
the pass. Global uncertainty, active exports and existing reservations still
block. Registered groups are never split.

### Read-only snapshot — January 1, 2027, 08:15:35 Central

Production baseline 1769d6f. The read-only selector joined Master Input,
periodic discovery and source observations, original registration and group
inventory, matching pipeline issues and sheet checkpoints. Applied the
verified supplier crosswalk to candidates without an existing hold.
Complete means Column I Yes, not a fresh historical provider audit.
Eligible means eligible for **fresh screening**, not permission to dispatch.
Held includes historical errors requiring fresh evidence, not a claim that
the same remote failure persists today.

| Garment | Rows | Complete | Eligible | Held | Unsupported |
|---|---:|---:|---:|---:|---:|
| Adult Shirt | 224 | 33 | 0 | 191 | 0 |
| Adult Sweatshirt | 196 | 12 | 18 | 166 | 0 |
| Women's Shirt | 202 | 1 | 0 | 201 | 0 |
| Adult LongSleeve Shirt | 185 | 1 | 18 | 166 | 0 |
| Youth Shirt | 189 | 31 | 0 | 158 | 0 |
| Youth Sweatshirt | 160 | 20 | 6 | 134 | 0 |
| Adult Tank Top | 35 | 0 | 0 | 0 | 35 |
| Total | 1191 | 98 | 42 | 1016 | 35 |

The selector produced 1,042 candidates before prior issues and additional
color checks. All 42 without individual blockers belonged to 24 mixed
families. No entire family was proven ready. The 35 tank rows have no
standing template mapping. Blank completion alone never implies unsupported.
Two historical sheet holds were identified by the registry (rows 2 and 192).

| Primary reason | Adult shirt | Adult sweatshirt | Women's | Adult long sleeve | Youth shirt | Youth sweatshirt | Tank |
|---|---:|---:|---:|---:|---:|---:|---:|
| ARTWORK_APPROVED_REVISION_MISMATCH | 3 | 2 | 3 | 2 | 5 | 2 | – |
| ARTWORK_ORIGINAL_AMBIGUOUS | 8 | 14 | 3 | 15 | 15 | 16 | – |
| ARTWORK_ORIGINAL_NOT_FOUND | 16 | 26 | 33 | 16 | 25 | 6 | – |
| ARTWORK_PNG_INVALID | 1 | 1 | – | 1 | 2 | 1 | – |
| ARTWORK_SHEET_REFERENCE_CONFLICT | 28 | – | – | – | 6 | – | – |
| ARTWORK_SOURCE_APPROVAL_REQUIRED | 56 | 109 | 19 | 113 | 86 | 86 | – |
| ARTWORK_UPLOAD_SIZE_LIMIT | 2 | – | – | 1 | – | – | – |
| ARTWORK_UPSCALE_APPROVAL_REQUIRED | 5 | 1 | – | 3 | – | – | – |
| AUTOMATIC_SKU_DISABLED | 1 | 1 | 1 | 1 | – | 1 | – |
| INVALID_INPUT | 8 | – | 8 | 8 | 9 | 10 | – |
| MOCKUPIFY_HTTP_ERROR | – | 4 | – | – | – | – | – |
| MOCKUPIFY_RATE_LIMITED | 1 | 1 | 1 | 1 | 2 | 1 | – |
| PHASE_C_PROTECTED_SOURCE_ROW | 2 | 3 | 2 | 2 | – | – | – |
| PHASE_C_RESERVED_REGISTRATION_SKU | – | – | – | 1 | 1 | 1 | – |
| PHASE_C_UNSUPPORTED_GARMENT | – | – | – | – | – | – | 35 |
| PREPARATION_COMPLETED_TITLE_MATCH | – | – | – | – | – | 1 | – |
| PREPARATION_MOCKUPIFY_RECONCILIATION_REQUIRED | – | – | – | – | 1 | 8 | – |
| QUARANTINED_UNSETTLED | – | – | – | – | 1 | 1 | – |
| SHOPIFY_PAGINATION | – | 1 | – | 1 | – | – | – |
| SUPPLIER_COLOR_CODE_MAPPING_REQUIRED | 59 | 2 | 131 | 1 | 5 | – | – |
| HISTORICAL_SHEET_COMPLETION_REQUIRED | 1 | 1 | – | – | – | – | – |

This snapshot is evidence only. Never use these counts as admission input.

## Phase 3 queue unlocking — January 1, 2027

The following evidence describes a read-only screen against PR #35. Production remains on 1769d6f. Revalidate before each admission. Never import these observations as approvals or receipts.

| Master Input rows | Artwork SKU | Screening outcome |
|---|---|---|
| 1130 / 1133 | 1860341276 | Adult 320 / 202LS, defer 1129 and 1134 |
| 1179 / 1180 | 7266042326 | Adult 320 / 202LS, defer 1176 and 1181 |
| 1184 / 1185 | 5412199015 | Adult 320 / 202LS, defer 1183 and 1186 |
| 1189 / 1190 | 2901009900 | Adult 320 / 202LS, defer 1188 and 1191 |
| 1131 / 1132 | 9793397586 | Youth 235 / 320Y, 1131 passed fresh source checks despite an earlier journal hold |
| 1166 / 1168 | 6952027854 | Historical title match, keep held |

The first five pairs passed read-only original and preview checks, template evidence, live supplier selections, price and size checks, Shopify matching and Mockupify inventory checks. The in-memory group selector returned the stated rows after excluding missing supplier codes on siblings. This does not attest to a registered group, writer availability or a future admission. Recheck provider state, spreadsheet identity, claims, leases and native maintenance controls at execution. Preserve both quarantines.

### Same-name originals

Standing Master Input preparation may resolve an exact filename collision only when every competing file has its own explicit sheet references, every sibling agrees on ID and filename, the identities have distinct SHA-256 values and every stable revision download matches Drive's digest. Keep SKU conflicts, missing references, repeated bytes and ambiguous metadata blocked. Recheck the separate files before delivery. The ordinary standalone Artwork discovery path retains its original ambiguity guard.

Rows 1089–1090, 1095–1097, 1101–1102, 1106–1107, 1111–1112, 1116, 1119–1121, 1125–1126 and 1138–1140 passed read-only artwork preparation. Thirteen different files were checked across five filename sets. Repeat full provider and sibling screening before counting these as cleared groups.

### Remaining holds

- The preview path for originals above 1,500,000 bytes requires a valid 300 DPI metric PNG density record. Rows 1144–1145 and 1149–1150 lacked usable density, 1155–1157 reported 72.009 DPI and 1161–1162 reported 96.012 DPI. Valid static originals that fail density verification report `MOCKUPIFY_PREVIEW_DENSITY_REQUIRED`. Corrupt images remain blocked. Obtain approved compliant sources or separately review a derivative policy. Never rewrite originals automatically.
- Rows 1172–1173 share artwork 3686931490. An Adult variation grant must cover the exact current original, version, revision and digest for 3000 to 3300 pixels. Its 96.012 DPI and size also trigger preview review. Upscale approval alone cannot clear that gate.
- Design 70575, batch 6267 and finished export 20304 belong to rows 1165 and 1167, artwork 1728276674. Both tracked completions exist. The 35 and 25 Shopify variants matched journal IDs and the respective youth SKU prefixes. The adult pair shares the original revision and hash but has distinct artwork SKU and template IDs. The existing single-product title verifier cannot attest to a grouped parent. Retain the hold until a reviewed grouped verifier checks all children and excludes any conflicting references. Never reuse or replay the youth export.
- Keep all 35 Adult Tank Tops held. Template 10779 pilot evidence does not grant standing authorization.

### Four-row isolated recovery rehearsal

The first pair at ad49246 used the original 34-variant synthetic plan. The same guarded launcher now runs the remaining families as separate tests with independent disposable journals. Require all three FOUR ROW PASS markers and all twelve negative cases. Never use a fixture ID as a live reservation.

| Artwork | Eligible rows | Supplier-held rows | Sweatshirt / long sleeve variants |
|---|---|---|---|
| 7266042326 | 1179 / 1180 | 1176 / 1181 | 41 / 32 |
| 5412199015 | 1184 / 1185 | 1183 / 1186 | 32 / 24 |
| 2901009900 | 1189 / 1190 | 1188 / 1191 | 48 / 40 |

Hosted run 53158931352 passed the isolated step for these three pairs. The first pair (1860341276, rows 1130/1133, holds 1129/1134) passed in run 53157052845 with 18 and 16 fixture variants. Across four independent simulations that is eight products and 251 variant checks. These counts include synthetic sizes for the first pair and do not measure production throughput. The launcher now requires the exact set of positive markers and 15 named test successes with no skips.

The sanitized catalog uses seven or nine sizes per sweatshirt color and eight per long sleeve color. Verify source IDs, versions, revisions and SHA-256 separately before deployment. Only synthetic file references and bytes enter CI. Changed revision, missing supplier evidence, duplicate Shopify identity and an uncertain spreadsheet write must each block progress. An uncertain write retains its simulated workbook owner. Only the acknowledged no-op path can continue automatically after readback reconciliation.

After a clean build on hosted Linux x64, run `node scripts/run-group-sandbox.mjs`. Windows is unsupported for this rehearsal. The ordinary test runner alone does not exercise the isolated case.

The launcher inspects a disposable Docker container before starting it. It uses the pinned Node image, no network or IPC namespace sharing, read-only mounts for the compiled fixtures, dependency tree, package metadata and approved template mapping, no capabilities, no new privileges and a disposable tmpfs. The native guard requires Landlock ABI 3 or newer for write confinement, installs inherited seccomp socket and io_uring restrictions, probes denial in parent and child, closes extra descriptors and executes Node with only HOME, TMPDIR and PATH. The preflight checks mounts, credentials, routes and rejected connections to test, metadata, DNS and loopback addresses before loading tests. An unsupported platform or failed check must stop the rehearsal. Require both isolation and completion markers plus a zero container exit. Remove the container and disposable files on exit.

Each synthetic case feeds four ordered rows to queue selection and supplier resolution. Only the two eligible rows may survive. The scheduled simulation uses prepared plan fixtures, synthetic PNG identity and bytes, a disposable SQLite journal and in-memory providers. It exercises overlapping temporary SKUs, reversed export results, lost publication acknowledgement, an unconfirmed Master Input write after Pending Integrations readback and reopening the journal. Assert one export, two distinct products, all planned variant identities with product-color SKUs, maintenance, six destinations each, both readbacks and no outstanding group. This does not verify live catalog sizes, actual artwork, authorization, real provider timing or power-loss recovery. No result permits production dispatch.

### Controlled cumulative preflight (preparation only)

1. Pin the reviewed PR head and its clean Windows build, runtime-only manifest, both launcher hashes and an independently reviewed single-use installer. Rollback is 1769d6f2414689cd1a37c7d78278b15190c2e874 with its original launchers. Compare the entire installed inventory to the saved manifest and rehearse both directions on disposable copies. Never invoke the previous install wrapper for a different release.
2. Obtain explicit authorization for the exact candidate, temporary Worker-only pause, backups, swap and rollback. Wait for natural drain. Preserve task XML, identity, action, next trigger and enabled state. Recheck elevated identity and exclusive ownership, including Hextom, Artwork and affiliate activity. Require idle writers, clear Master Input metadata and leases, no unresolved work outside the two verified quarantines, no partial children, uncertain writes, pending maintenance or spreadsheet receipts. Require complete provider pagination, zero active exports, sufficient capacity, exact shop, workbook and permissions, and fresh evidence within five minutes.
3. Check all seven SQLite databases. With sufficient disk space, take five WAL-consistent online backups (Worker, Worker queue, Artwork journal, sheet checkpoint, Shopify identity). Bind paired Artwork Worker evidence and check unchanged identity and data_version. Restore all five into disposable storage. Require integrity, foreign keys, schema, legacy receipts, quarantine and SHA-256 readbacks before marking the set verified.
4. Recheck drain and hashes. Stage on the same volume, preserve the current distribution by rename, place the staged distribution, verify every file and both launchers and the saved distribution. Restore original task registration and verify next run. Observe a natural cycle and durable completion receipts.
5. If placement fails, retain failed files separately and restore the hash-verified saved distribution and launchers before resuming. For a later rollback first drain and reconcile new operations and confirm old-reader compatibility. Never overwrite newer receipts with snapshots. Keep the Worker fenced if safe restoration cannot be proven.

### d447e96 Windows release package

Runtime candidate `d447e96397f29651e9f788e84af9cd4c1c10d72e`. The release tooling commit does not replace this build. Private package `coverage/native-release-d447e96` contains the operator checklist, preflight template, original launchers, archives and `Install-Maintenance.ps1` (SHA-256 `1E4014341547F66184F4FCA7566E60AFE58C7AE4927AF4395D0D68443C1F641B`). Keep host process evidence private. Recheck this pin before either mode.

Windows PowerShell 5.1 `-Mode Rehearse` exits before task or production access. It uses both archived inventories in a fresh temporary directory with the same swap helper as installation. The Windows CI fixture runs `test/release-swap.ps1` with generated distributions. Cases cover abort, missing file, wrong digest, interrupted placement between renames, failed installed verification, successful placement and full reverse swap. A process kill or power loss requires manual reconciliation of the preserved directories and task state before resumption.

Only after separate owner authorization, follow the local checklist. The live receipt must be fresh and accompanied by five verified restore receipts and post-swap evidence. A pre-swap receipt alone cannot establish deployment. Require the exact app installation and all four product and publication scopes. Preserve 6240 and 6268 separately. A changed process, permission, writer, lease, partial group or unexplained provider claim stops installation.

### Read-only decision before the d447e96 maintenance window

Use Windows PowerShell 5.1 from the interactive elevated operator console. The private package now includes `Install-Maintenance.v2.ps1` (97910879B19B3F01F88169C716FF4E584194CCF81DB395B2ED9E594DF17CA228), `Invoke-ReleasePreflight.ps1` and `live-observer.mjs`. Preserve LF bytes. Verify the v2 digest before invoking `-Mode Preflight`. This path returns before the original installer loads. Capture the JSON success stream to a unique operator report file. Human-readable gate states appear on the console. Missing output, an exception or any result other than PASS blocks clearance.

### Owner review of the three Portal processes

The optional `-Mode Preflight -OwnerAttestation` path requires the exact pinned operator SID and an interactive high-integrity Windows PowerShell 5.1 administrator console. The independent administrator packet remains separate. No approval file is accepted as input. Use the private release folder's OWNER-REVIEW.md. Inspect all fields and type each displayed PID and 64-character digest approval only after verifying the role. No command lines are displayed.

The complete live ancestry must match its pinned process counters and signed images. The session manager that started wininit exited. Missing Windows Security 4688 records for either historical edge block owner review. Never infer an ancestor from a process name. Each answer is followed by a fresh whole-chain check. Only all three confirmations produce an OWNER_ATTESTED receipt, recording the exact evidence hash, reason, SID and UTC for each approval. Approvals expire individually after 300 seconds and are rechecked within the same invocation. The console edge alone is added to the existing reviewed pair for this inspection. Other console children, changed identities, incomplete samples, all production gates and installer restrictions remain enforced. Neither owner nor independent evidence authorizes deployment.

For a process hold, inspect the JSON gate detail for the operator, parent identities and all child edges. The full caller reader supplies parent PID, owner SID and session. The lightweight reader leaves parent PID at zero. Compare both endpoints, creation times, exact process digests and counter relationships. The digest includes the command line in memory only. Keep PID evidence local. A console host, signed Windows image, familiar name or reviewed parent alone cannot clear a child. Unreadable or changed identities remain blocked. Obtain a fresh elevated Preflight receipt before reviewing exclusions. Never stop a process to obtain clearance.

Production Artwork must be disabled. Its pinned on-demand Dry Run registration must be Ready and enabled with zero triggers, no next execution and zero instances. Check the Settings and scheduler enabled flags and XML separately. The approved enabled tasks omit the XML Enabled element. All three original XML hashes remain mandatory. Never change a task to satisfy a failed check.

The reader compares task XML, reviewed process identities and child relationships before and after inspection. Only attest QUIET on current external writer evidence. The observer has filesystem read permission only, no child-process grant and no Mockupify credentials. It queries Shopify identity and scopes, Drive access and Sheets lock metadata. It checks the seven databases with no backup destination. The shared Mockupify client writes a request reservation even for GET. Use existing provider.json plus its paired live-preflight.json or original provider-readback.json diagnostic stdout receipt from the same private set. Require the pinned revision, complete coverage, digest and five-minute freshness. Missing proof stays unverified. Do not make unaccounted requests.

The five archived files must have matching SHA-256, integrity, foreign keys, paired restore proof and unchanged sources. Missing or stale sets require a later authorized backup operation. More than 180 seconds to the next trigger is a screening margin only. Recheck all live gates under the installer before any swap. The JSON receipt never authorizes changes. The original Install command and conditional failure rollback are unchanged. There is no standalone Rollback mode.

## Consolidated readiness assessment

Use the pinned v2 wrapper with `-Mode Preflight -OwnerAttestation` in Austin's elevated interactive Windows PowerShell 5.1 session. Keep the private release directory under coverage/native-release-d447e96. Retain the timestamped JSON locally. Never post raw command lines or credentials. A report is diagnostic evidence only. Every gate must pass again before separate owner installation approval and a fresh drained installation check.

| Observation | Resolution and verification |
| --- | --- |
| Identity fails | Only inspect packaged artifacts. Live gates require the pinned account, High token, session and shell. Confirm the operator identity gate first. |
| Registration drift or Artwork reported active | Inspect each task's XML hash, enabled fields, trigger count, instances and next execution independently. Keep Disabled Artwork distinct from Ready on-demand Dry Run. |
| Child process or time discrepancy | Compare UTC creation ticks and parent edges from full identities, reviewed digests and counters. Retain the hold on unknown or replaced processes. |
| OWNER_ANCESTRY_AUDIT_UNAVAILABLE | Read auditDiagnostic.detail for log coverage, exact query or parsing failure. Preserve the original audit event hashes. Missing 640 to 784 to 992 links require authenticated historical evidence. Current PIDs cannot replace it. OWNER_ATTESTED approvals remain distinct from independent verification. |
| One failed gate hid unrelated evidence | Collect registrations, inventory, external quiet evidence, provider reads and backup proof independently. Only final process clearance requires all selected approvals. Regression fixtures combine ancestry, missing evidence, registration and lease failures. |
| Missing primary database appeared current | Require all seven source paths and modification times, including each existing WAL. Check all five archived files against the same restore proof. An optional missing WAL never excuses a missing primary. |

The observer needs its pinned code, verified candidate distribution and the reviewed Node profile. It cannot make raw Mockupify calls because the ordinary client reserves capacity on GET. Supply a hash-bound provider receipt with complete pagination less than five minutes old. Verify both quarantines and the approved claim exception. Independent file integrity results cannot replace the joint seven-database checks. Lease and unsettled operation counts depend on successful journal interpretation. A stale backup set cannot authorize installation.

Read totals and each gate's blocker, action and operatorRerun field together. BLOCKED BY DEPENDENCY identifies missing prerequisites. NOT VERIFIED covers unreadable or absent evidence. FAIL indicates a rejected condition. Choose QUIET only from current independent observations. Otherwise press Enter to record missing evidence and continue. A changed cycle, expired clearance or at most 180 seconds to the next trigger prevents readiness. Preserve production and repeat the read-only assessment after remediation.

### January 2 evidence and release holds

The elevated receipt consolidated-preflight-20270102-001145-1714041.json (SHA-256 B47A33A5F15C83306D2B7BECBCA7C9A1BC64F60B86BA2BC4414823532BD1167A) establishes three independent holds.

* Security 4688. The oldest circular record, 15372718 at 2026-12-31T02:14:36.7206306Z, postdates the boot. Require authenticated historical records for both 640 to 784 and 784 to 992 from 2026-12-17T21:30:50.0087248Z through 21:30:55.7336880Z. Preserve original EVTX hash and provenance, process and parent paths, timestamps, SYSTEM SID and ordered record IDs. Review archived evidence before implementing any alternative input. Owner approval alone cannot replace history.
* Provider. The latest provider.json predates the candidate and lacks a paired receipt. Do not redate, synthesize stdout or use an unmetered network client. The approved reader calls accountFetch, which reserves local quota even for GET. Under a no-accounting-write instruction it cannot run. Require separate authority for metered collection or an existing equivalent authorized evidence producer.
* Archived Worker. The primary matched its recorded length and digest. A zero-byte WAL and 32768-byte SHM blocked clearance. A synthetic WAL-mode copy reproduced these siblings during ordinary read-only verification. Only new detached private outputs may be opened immutable after rejecting siblings. Never hide or remove existing siblings or mark a previously rejected set verified. Recheck fingerprints and siblings after inspection. Keep full WAL visibility on live sources. The prior installer required five successful restores before publishing verified-receipts.json but did not persist the current paired proof.

For a separately permitted provider collection, use the exact pinned candidate reader scripts/read-pr35-provider-diagnostic.mjs through the reviewed environment with all seven approved source paths and the shared budget. Require active gates zero and at most 880 requests in the previous hour, plus sufficient remaining capacity for full traversal. Preserve its exclusive provider.json output and original successful stdout as adjacent provider-readback.json in the same fresh run directory. Require written and coverageComplete true, exact path, matching observedAt and independently recomputed SHA-256. Reject a wrong revision, shop, workbook, grant or any missing page. Require a terminal page, consistent total and unique IDs. Counters must be 0 active exports, exactly 1 pinned 6240 exception, 0 unsettled Shopify writes and 0 pending Drive uploads. Keep 6268 separately isolated. Use the proof within 300 seconds of observation and recheck freshness before decision. A missing or expired proof never authorizes new requests by itself.

No historical restore proof can substitute for a new drained set. Before any new backup, rebind and review the corrected helper in the exact release package. The frozen candidate still pins the older reader. Require process clearance, exclusive writer and provider evidence, all live pre-backup gates and rollback readiness. Then use only the authorized online procedure, verify all five disposable restores, and retain the paired live-preflight.json. Keep installation separately gated.

### d447e96 R2 offline package and approval boundary

The original private package and its receipts stay intact. The reproducible binder scripts/bind-d447-release.mjs writes a new sibling coverage/native-release-d447e96-r2 only if absent. Use `node scripts/bind-d447-release.mjs --check` to rehash it. It retains the candidate-specific grant and quarantine checks, imports the detached SQLite verification correction, caps the exports reader at two reservation attempts per invocation, and recomputes the nested pins. No production access is needed. The cap does not authorize a second invocation.

| Artifact | SHA-256 |
| --- | --- |
| Install-Maintenance.ps1 | C8C8EF88648508DFADCB1494F0C9E034FC7C6012C5C34C35BF2ADB16A10A91FC |
| Install-Maintenance.v2.ps1 | 344FC5B5F2FF45F153CA551B83B1567CE91E49C96A386D5B9D81F009C5ABFB61 |
| candidate-src/scripts/pr35-release-preflight.mjs | 651A9202A42FCC376822821ADE5994E711DEB4659F097116BC2D7A8B5CD65728 |
| candidate-src/scripts/read-pr35-provider-diagnostic.mjs | A8CD8E809B86E37F35FE19BB31612CBD4BC80D4B27ABF22A2CFECC9143B86BC5 |
| package-sha256.json | F55E64DD66D0B667EAC95E245257D8B2E6C92421360F16290B30E751FFFC7FF6 |

The packaged helper passed test/d447-package-rehearsal.mjs with seven synthetic sources, five verified copies and disposable restores. It rejected WAL, SHM and rollback-journal siblings. The Windows rehearsal restored all 215 original files after the disposable swap and verified both launchers. These are offline results only.

**Ancestry.** No exception exists in the reviewed policy. Require the original two historical edges or an authenticated equivalent retained record with provenance and independent verification. The local circular log cannot provide them. An owner signature alone cannot pass. If no evidence survives, Austin can commission a policy amendment. Proposed minimum terms would require independent security/engineering review of the exact change and explicit Austin approval as owner. Record both identities, UTC, evidence and policy hashes, reason, missing edges, three individually approved process digests, exact host, session, live parent chain and build pins. Bind one assessment to 300 seconds at most, require two fresh identity samples, signatures, SIDs, command digests, zero competing writers and all other gates. Reject any drift. Record the residual risk separately, never as independent historical evidence. This proposal grants no exception and changes no process check.

**One collection only, pending explicit permission.** Restrict the credential to the existing PRINTHOST TEES-4 Mockupify production account associated with mockupify-account-v1.sqlite. Compare the credential source with the approved profile without displaying secrets, refuse a conflicting override. No separate numeric Mockupify account ID was established. Allow only GET https://mockupify.io/api/exports/?page_size=500 and the same endpoint with &page=2. Two reservation attempts total including retries. Reject incomplete traversal, duplicate IDs, total drift, missing terminal page or any need for another request. Normal shared-budget reservation transactions include pruning expired request timestamps and persisting mandatory cooldown on 429. Stop if either effect is outside the owner's grant. No capacity changes, unrelated journal writes or other Mockupify operations.

Use only Shopify POST https://64c645.myshopify.com/admin/oauth/access_token for authentication and POST https://64c645.myshopify.com/admin/api/2026-10/graphql.json for queries. Require shop gid://shopify/Shop/76973965603, installation gid://shopify/AppInstallation/983817847075 and all four reviewed scopes. Require the approved 2026-10 version before collection. Use Google read-only authentication and GET https://sheets.googleapis.com/v4/spreadsheets/1UxdIY03ICu5t2G0fEo0nor6-giAEF4xdMuNEvYN_JMM. No Drive or Sheets writes. Only the local proof pair and explicitly approved budget effects may be recorded.

Resolve ancestry first. Capture provider.json and the original successful stdout as provider-readback.json in a fresh private run directory, verify path and observation time and independently SHA-256 both files. Require the embedded provider hash to match and the observation to be less than 300 seconds old at preflight start and decision. The preflight consumes retained evidence only. Recheck live and drift-sensitive conditions. Existing conditional authorization covers only drained online backups and restores. The Install mode also collects provider evidence and can swap files. It must never serve as a backup-only or diagnostic command. Do not replay a one-use accounting grant. Require separate installation authorization and fresh checks before any swap.

### January 2 | Ancestry amendment approved for implementation only

This supersedes the pending policy decision above. The independent reviewer approved implementation and separately confirmed the exact review packet DD8AEB392EEC24B67787F7F7EFC4324C412B28CCCA45E2BC9B714070C27E8FAD. The system owner approved implementation separately. The local approval summary hashes to 51FF5C7DCFF83854949FFF7B0EE3DBADF113269AE85F6CFEC8FFF0716EB0D07C. Retain the authenticated messages and owner's directive separately. These approvals do not confer operational authority or establish historical ancestry.

The offline module scripts/portal-ancestry-policy.mjs applies only to the two missing 640 to 784 and 784 to 992 creation records for the pinned boot and R2 assessment. Its only classification is OWNER_ACCEPTED_RESIDUAL_RISK with historicalAncestry UNVERIFIED. It cannot issue an OWNER_ATTESTED process receipt or authorize installation. The packaged R2 preflight retains its original full ancestry check. No automatic fallback from access denial, partial history, conflicting evidence or a process mismatch is permitted.

A future live host must be independently reviewed and bind the actual enforcement commit and module bytes, immutable trusted keys, reviewer-signed surviving identity pins and fresh full process and writer observations. Do not source trust keys, observations or audit acknowledgments from operator-supplied JSON. Both signers must approve each nonce and exact target digests within a single 300-second maximum elapsed from the start of the assessment. Read again after each signature and consumption. Record OPEN, CONSUMED and CHECKED, or ABORTED on failure. An incomplete nonce is permanently unusable.

The independent audit authority must provide atomic create-only storage, permanent replicated retention outside production journals and signed confirmation of the exact record digest after both copies are durable. No local-file fallback. No live trust host or retention adapter is provisioned by this change. Until these bindings are independently verified, the process gate remains closed. Do not use fixture keys or issue an operational grant from the implementation messages.
