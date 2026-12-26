# PRINTHOST release decisions | December 25, 2026

**NO-GO.** This is read-only evidence for the [template packet](pr35-owner-evidence.md). Candidate runtime 5922fcceed1abc02dd6a3c17aa32dc25e86ac460. Engineering review applies to dbb02e841bc1708e5e4b73cbb490c6b8869f1c41. No permission to execute a change follows from this record. Times below are Central.

## Artwork disposition

**Keep paused pending Austin's scheduling decision.** The installed Worker can perform its own guarded artwork handoff during admission. Its invoke-production-cycle.ps1 sets the Drive upload switch for that path, and production-cli.js calls runArtworkOnly when an eligible original needs preparation. Disabling standalone Artwork removes periodic replenishment. The candidate's spreadsheet-first queued path requires an existing verified receipt (src/production-cli.ts around 801–820 and src/production-admission-artwork.ts standingArtwork). Missing receipts can therefore stop new queued products even when the original exists. Already prepared products still need all other checks.

Last task start December 23 16:02:02, worker launch 16:02:22, finish 16:13:07.813 exit 1. Source under %LOCALAPPDATA%/Tees4-Production-Worker/artwork-scheduler/artwork-2026-12-23.log, SHA-256 `aff6393979da767f944624a7e1aa1fbe2c510612036d3a03c19fac925ca4bb72`. Issue occurrences in the last report, not unique product counts, follow.

| Installed artwork-cycle-status.js classification | Issue counts |
|---|---|
| Outside expected holds when BLOCKED | 181 PRODUCTION_WINDOW, 35 ARTWORK_GARMENT_MAPPING_REQUIRED, 44 ARTWORK_ORIGINAL_AMBIGUOUS, 4 ARTWORK_UPLOAD_SIZE_LIMIT |
| Expected scheduled holds | 78 originals missing, 6 revision mismatches, 1 existing product or dispatch, 8 upscale approvals, 52 completed products, 10 protected rows, 14 protected test SKUs |

The window reserve explains the late deferrals. The other blocking categories independently require attention. Earlier executions also ended with 1. Exit 1 is not an installer pause command. In scripts/install-production-artwork-task.ps1 Pause validates the live action, directory and SID, then disables future runs without stopping an active upload. A saved enabled XML was written at 16:13:13, about five seconds after the finish. The one-worker record references that XML and its before and after hashes both match. Consistent with consolidation under the Worker. The retained Task Scheduler Operational log starts December 24 07:59:31. No retained change event established the actor, command or reason.

The configured user SID matched. Node 24.16.0, compiled CLI, worker and queue databases, artwork config, journal, Google reader and Drive writer credential files existed. Existence does not prove current access. Installed checkout tees4-production-pr19-staging, profile last modified December 8 10:52:11, manual verification last ran December 15 14:03:03, result 0. That passes the installer's profile timestamp comparison but predates the failure.

Austin must choose between maintaining one worker (requires separate scheduling design review for replenishment and release checks) and restoring independent scheduled uploads. Current preflight requires enabled and Ready. For restoration, first review the holds and garment mappings, resolve ambiguous originals and size limits under existing artwork rules, verify workload reader/writer access and naming approval, prove no concurrent owner, review a fresh successful scheduled dry run for the exact installation and verify both actions, directory and SID. Resume requires explicit upload approval, a non-running/non-queued successful verification at least as recent as the profile within one second, then separate task-change authority. Recheck registration, coordination and ordinary results. Never clear locks or claims manually.

## Installed files and rollback

All 25 current SHA-256 values matched the [historical inventory](pr35-quarantine-6240.md) byte for byte. Paths are relative to installed dist/src except the launcher under scripts. Decisions concern behavior. Preserve every original in place. Port means behavior must be demonstrated under candidate safeguards before release. Retire means only with verified owner authorization. Neither author nor permission follows from timestamps or a matching hash.

| File | Decision | Evidence and limit |
|---|---|---|
| `mockupify-writer-model.js` | Port | Use the reviewed exact 6240 quarantine in place of the old null-product predicate. Never replay or settle the claim. |
| `mockupify-writer.js` | Port | Preserve completed-only historical duplicate reads. Nine missing archive pins remain unresolved below. |
| `production-cli.js` | Port | Preserve duplicate exclusion, bounded selection and guarded stale Drive receipt recovery. Require proof of parity before switching. Separate owner approval needed to retire column Q blocker sync or authorize an equivalent write. |
| `production-mockupify-authorized-cycle.js` | Port | Retain quarantine-aware ordering and exact single-slot enforcement. Do not copy the obsolete broad filter. |
| `production-template-evidence.js` | Preserve | The local standingFive override depends on the pinned owner grant. No automatic import. See the five decisions. |
| `store.js` | Port | Use exact quarantine and same-policy conflict protection. Do not lift the installed digest exception into general logic. |
| `mockupify-writer.js.1798001098185.bak` | Preserve | Exact PR #29 writer before archive support. |
| `production-cli.js.1797974085690.js.bak` | Preserve | Exact PR #29 CLI before external completion handling. |
| `production-cli.js.1798001098185.bak` | Preserve | CLI after external-shopify-readback-v1 completion exclusion. Same second as event 818. Before archive lookup. |
| `production-cli.js.1798002140396.mjs.bak` | Preserve | CLI after sanitized INVALID_INPUT frame diagnostics, before template isolation. |
| `production-cli.js.1798062421443.mjs.bak` | Preserve | CLI after the six-minute scheduled scan, artwork hints and bounded selection. Before Drive recovery. |
| `production-cli.js.1dcb2976d3da49d4966ec1033729d817.bak` | Preserve | CLI after bounded workbook contention waits and protected-window checks. |
| `production-cli.js.5bd258de7bfe4a05ba87138d90586dcc.bak` | Preserve | CLI after a narrowly constrained batch 6245 scheduling exception for SKU 1432920866-235. |
| `production-cli.js.6c4de655-85b9-4ccc-83f9-117d83a4989b.mjs.xml` | Preserve | Saved original Artwork registration. Canonical XML matches the task pin. Referenced in both one-worker records. |
| `production-cli.js.717167d06ec54d029fe01284e9d1e9e9.bak` | Preserve | CLI after retention archive lookup for completed historical duplicate checks. |
| `production-cli.js.a778ed56c4754c5eb96e1a5a6c006e1d.bak` | Preserve | CLI after prioritizing fresh candidates over recent holds and completed titles. |
| `production-cli.js.f57904c3-61d4-4f9c-bc54-7da7ab5e761b.mjs.bak` | Preserve | CLI with independent hold handling and same-artwork/title isolation. Before column Q blocker sync. Matches saved one-worker after hash. |
| `production-cli.js.f57904c3-61d4-4f9c-bc54-7da7ab5e761b.mjs.record.bak` | Preserve | Saved one-worker record linking the pre-change CLI, original Artwork XML and previous after hash. |
| `production-cli.js.f5fb16609c214e539baf01f98f3cf141.bak` | Preserve | CLI after per-template hold handling and candidate filtering. |
| `production-cli.js.oneworker.bak` | Preserve | CLI after guarded stale Artwork owner and Drive receipt reconciliation. Matches both recorded before hashes. |
| `production-cli.js.oneworker.json` | Preserve | Current one-worker record. Before, XML and after references match. Its enabled field describes prior state, not authorization to enable Artwork. |
| `production-template-evidence.js.1798002639554.bak` | Preserve | Exact PR #29 template reader before the five-template exception. |
| `store.js.1798042442590.mjs.bak` | Preserve | Intermediate store with a reserved slot for heldBatch6240. The subsequent change replaced the predicate with the exact journal and correlation digest check. |
| `tees4-five-grant.json` | Preserve | Local until-revoked grant. Authority text attributes five unchanged templates to the owner. Matches embedded scope, configured policy digest and historical normalized template digests. |
| `production-worker-cycle.mjs` | Port | Preserve exact completion-only recovery and no-export protection. The installed retention child is absent from the candidate. Require independent parity review or explicit retirement approval before cutover. |

### Newly demonstrated retention incompatibility

Read-only comparison of worker mockupify_writer_journal against candidate src/completed-export-archive.ts found 13 confirmed snapshots. All 13 passed the snapshot digest, batch, export, correlation, Shopify product, completed receipt and verification digest comparisons. The candidate recognizes only 20280, 20283, 20284 and 20285. It returns undefined for the nine below. This can block duplicate checks when historical detail is unavailable. These hashes document the evidence for independent review only.

| Export | Snapshot SHA-256 |
|---|---|
| 20290 | `74aefda7a1641ed5bf5648c4fb7b39f7a5155e6b0d630a33c5311088242d17fd` |
| 20291 | `22519107d42bcf4e9ce4bfe5cec3e68ea5d6011866336616647f34953db56816` |
| 20292 | `9ed79f96a8931a21bec032003415f488fc8c687bed46704184ba18b61bee9799` |
| 20293 | `210d335617b3b0c4ca582ad18b5894cfb4c2361eb4003e172232400bb0c7a787` |
| 20294 | `c66e150c69b3cdff8ca15e1f2abe773df2d2d1fb796db33ba28a089f820c3342` |
| 20295 | `6c4db202ab98fcdc52e5f1eec1777787722b87bd28c64030e3a31415849213ea` |
| 20298 | `d31592e919f732c7fef5bb16760e2f8e409eaf82bc1d0224e4e4af01305359a5` |
| 20299 | `1addf37999fc8853540c4d7fe1ae3a1957e09dc35019df48d6bf6624307955d7` |
| 20300 | `ab6403796a6cd709c98679b20601a69bdcbf75e2b365f7eabafaacbe8f9f5013` |

For each new pin require independent review and adversarial tests, with a final rescan for subsequent cleanups. No archive can establish a new binding, template reference, dispatch or completion. Keep batch 6240 / 70493 / 20275 permanently quarantined. Batch 6251 / 70526 / 20292 already completed. Never recreate it.

**Rollback proof is limited to the pinned baseline.** Verified ../pr31-install/verified-pr29-rollback/dist 186/186 against fd36bc787430ac356de261b524ac390668c1505a and normalized launcher blobs invoke-production-cycle.ps1 9cfbd2712337b8a920fa8df8ac726b26791f0e2b and production-worker-cycle.mjs 38191ce15a843ddbab3f4076fb337d84f6af9ae4. Installed PowerShell launcher matches. Installed JS launcher differs. Installed Worker has 204 files, 180 matching, six changed, 18 extra. Installed Artwork matches 188/188 at 1d37c66c18774bdb58e640281462abbaf40eec1b.

The original rollback cannot reproduce today's modified Worker. Do not overlay it or discard local history. Require separate approval for a complete as-installed rollback image including launcher helpers, export-recovery.mjs, no-export.mjs, export-retention dependencies, grant and evidence files. Verify against the inventory and rehearse offline recovery, journal compatibility, no replay and no provider writes before cutover. If a later authorized cutover fails, fence execution, reconcile any new claims first, restore only the independently verified compatible image under authorization, recheck file and task pins and current leases before resumption. Never rewind live journals over newer claims. No rollback rehearsal on live data or backup execution occurred.

## Registration decisions

At 08:04:17 both registrations used austi and PT15M. Worker Ready, next 08:15:15. Artwork disabled, scheduler-reported next 08:17:17 is not an execution promise. These times are historical. Compared UTF-8 SHA-256 of DocumentElement.OuterXml to config/pr35-release/task-registration-sha256.json. Each listed difference alone reproduced the expected pin in memory.

| Task | Observed | Expected | Exact difference and owner disposition |
|---|---|---|---|
| Worker | 94d1e35678e82fa9a3d7c7acbf97aab2703f420572ad2031f75ecc50c65d723f | a027f11c96fab7d7e0d743ad9cb2fd705842da765e81e08e56b2865a6433d049 | Actions/Exec/Arguments includes the additional prefix `-WindowStyle Hidden `. Decide whether to preserve hidden launch under a separately reviewed exact pin or authorize restoring the pinned arguments. |
| Artwork | 74a2f5621ac2485160fa905daa9c1cb45acaadb2db04149a216143062a0a56bd | b63b018b6f92612c0b0c788b6df4d784d23465eb8b00743584719da05cb459ec | Settings has an additional `<Enabled>false</Enabled>`. Removing the element in memory matches both the original saved XML and pin. Do not edit XML to resume. Follow the Artwork decision above. |
| Artwork dry run | 14706325bc33184c881f2a1e522154ed8aac881c1db9e2d4dfc8a810b613eb23 | 14706325bc33184c881f2a1e522154ed8aac881c1db9e2d4dfc8a810b613eb23 | Preserve. |

## Ordered PRINTHOST gate

1. Resolve the six template decisions, archive coverage, rollback compatibility, launcher and task dispositions above. Keep existing approvals, locks, one outstanding export, exact quarantine, 16:15 cutoff, 16:15–22:00 protected window and strictly more than 60 minutes before cutoff for export.
2. Use the reviewed release package and verify the exact isolated runtime checkout separately. scripts/Invoke-Pr35ReleasePreflight.ps1, scripts/pr35-release-preflight.mjs, config/pr35-release/runtime-dist-win-node24.json and the CI workflow agree on 5922fcceed1abc02dd6a3c17aa32dc25e86ac460. Both coverage/poll35a/dist and poll35b/dist reverified 199/199. Neither archive directory qualifies as a clean Git checkout. Existing detached release directories are stale. Local working dist fails byte verification on seven line-ending differences (mockupify-export-group-journal, pr35-legacy-artwork-settlement, production-registry, production-sheet-checkpoint, shopify-candidate-catalog, store and production-sheet-queue.test). Never normalize at validation or repin from that tree. A clean isolated runtime checkout at the pinned SHA is still required. No extra checkout was created.
3. Refresh authoritative, paginated evidence for the exact shop, workbook and runtime immediately before the gate. Bind file SHA-256, reference and timestamp within five minutes. Require zero active exports, one raw unresolved Mockupify claim solely under the exact 6240 exception, zero unsettled Shopify writes and zero unsettled Drive uploads. Verify historical export absence, 18 variants and paired settlement. Today's export list alone cannot attest all four counters.
4. From the authorized interactive elevated PRINTHOST account use the [official preflight](pr35-printhost-preflight.md) with RunAuthorizedPreflight, authorization reference, exact CandidateRoot, RollbackRoot, isolated ReportDirectory, ProviderEvidence and ProviderEvidenceSha256. Verify invoking shell identity and separately reviewed unrelated processes where required. Omit CreateBackups. Require exact task hashes, enabled Ready tasks, live PT15M IgnoreNew and fresh next runs, no production processes, Node 24, workload SID, margin 60, approved completion setting, both rollout flags off, clean tracked files, exact installed/rollback/candidate manifests and launchers.
5. Require clear workbook metadata lock and read-only SQLite integrity, foreign keys, identities, owners, job and pipeline leases, settlement, sidecars and quarantine. The 07:49 affiliate lock, earlier clear leases, process state, provider counters, flags and last run times are stale. Never release another owner's lock. Any failed check stops the gate.
6. Only after all checks pass and separate execution approval is confirmed may the official wrapper repeat preflight with CreateBackups. It requires unchanged tasks, no ordinary live run within 90 seconds, fresh process and lock checks, safe time and free space at least twice the input size. The five online copies are worker, workerQueue, artworkJournal, sheetCheckpoint and shopifyIdentity. artworkWorker and artworkQueue are auxiliary checks. Require all five hashed readbacks and disposable restores, paired settlement, unchanged source versions, final task/process/workbook/window/provider rechecks and verified receipts. Reject any NOT-VERIFIED set. This is a procedure only. Installation and canary remain separate decisions.

## Supplemental rollback proof | December 25, 08:54 Central

Compared the PR #29 rollback inventory to the current installed runtime by exact relative path and SHA-256. In memory, replacing the six changed entries and adding the 18 extra entries to the verified 186-entry map reproduced all 204 installed entries in both directions with no unexplained path or hash. All 24 differences matched the inventory in [the quarantine report](pr35-quarantine-6240.md). None of those 24 path/hash pairs occurs in the candidate manifest. This is evidence of the changes a rollback would have to preserve. A baseline-only rollback would lose behavior. It cannot establish a bootable restore or compatibility with later journal writes. No production bytes were copied, restored or modified.

For reproducibility, compute SHA-256 of UTF-8 JSON.stringify of the sorted file records returned by inventory in scripts/pr35-release-preflight.mjs for each root, without trailing newline.

- Worker dist (204 files) `d5579d90f2f8def308797bfd8f38d0216eef1448960f2448b150b72c9c25545e`
- scripts/export-retention/node_modules (344 files) `a232802826444a4c0c9b590d8f3d663d73fdceef665810ffeb42018b53d08d42`

| Installed scripts path | Current SHA-256 | PR #29 launcher copy SHA-256 where applicable |
|---|---|---|
| invoke-production-cycle.ps1 | d6b3b38ee02df47758c758a128e1ba82a02953672de349840c4f4dea78cc098b | d6b3b38ee02df47758c758a128e1ba82a02953672de349840c4f4dea78cc098b |
| production-worker-cycle.mjs | 3124eccc81b4acb0c87421fa71c291779dada6460e23fca395b54f912acf7ee0 | 36a2475d030fc90492758b2e2b94334e2c197199966f4339e622bc13c8c55748 |
| production-worker-cycle.mjs.1797973116734.mjs.bak | 36a2475d030fc90492758b2e2b94334e2c197199966f4339e622bc13c8c55748 | - |
| production-worker-cycle.mjs.1798001098185.bak | 2d118012f30271463b69e40957a6fe83de6b297da1256fbc8352d8f9aa894488 | - |
| export-recovery.mjs | de90ea6c5aa2a60be9244f9db80f9e38a8082063aff54579a26bdc694e6efce6 | - |
| no-export.mjs | 89ab09df40f4d82da34ddae2e577d82433e8a3b1b7619f8de911c050df2c8b9e | - |
| export-retention/archive.mjs | 1549f4f19f704baf754342f9bdf66b5238ded0e90f7f080ae0bb4b06b2a00838 | - |
| export-retention/dashboard.mjs | ab017091e04932ba8db602a3a72f497c4ed470326a455ddb6a60c2264c73af90 | - |
| export-retention/media.mjs | 36f27913276774586fe5d25a99582d7621a448539dde832e7e8f4b25fcb0490f | - |
| export-retention/retention.mjs | c6adbf4e5388f847ec337a0b3f82c4e6dee23534d9c3ae6cedcd5c3fff281689 | - |
| export-retention/run.mjs | bd39b3a1801e7379d8c91f33571b1116946a79396a140d58e8f286522e69c771 | - |
| export-retention/setup.mjs | f0abd4b07f43c914dc3547862cec0b809b1a57844caa480b072941de64ed97ca | - |
| export-retention/package.json | a1c5aa83194c4234c70b679b088bbee511906b02b2166a29237570879b252392 | - |
| export-retention/package-lock.json | 7b98884b183033c08fa6e5b9294aca0c9337e0d85e66f2adfe0863a722c3e8ed | - |

Preserve these dependencies and intermediate launcher versions. The first launcher .bak is byte-identical to the rollback launcher. The intermediate launcher is distinct. The recovery preload rejects non-GET Mockupify calls in the recovery child. An isolated parity test must prove this protection before replacing the launcher. No installed helper was executed.

All 92 media records across 13 confirmed cleanup snapshots matched SHA-256 of their existing export-retention/archive/{exportId}/{digest}.image bytes. This includes recovered export 20280. Matching media is supporting retention evidence only. The nine unrecognized snapshots above still need separate review.

Additional attribution check for December 23 16:12:30–16:20:00 Central found no matching PowerShell Operational script-block events and no matching classic PowerShell host-start record. Security event log access was unavailable. No disablement actor can be assigned. Preserve the disabled registration pending the owner decision above.
