# PR #35 historical export quarantine

December 24 owner direction supersedes the request to seek provider support. Status is **QUARANTINED_UNSETTLED**. No retry, reconciliation, release, settlement, migration or cleanup of this operation is permitted.

The original Master Input row 509 for 3596288524-320 is associated with batch 6240 and design 70493. Event 804 claimed start_export. Event 805 recorded uncertainty. Export 20275 is an unavailable number in external readback 818. The provider export ID remains null and terminal remains false. Product 10537620439331 has 18 recorded final variant SKUs. Events 819 and 820 retain the Pending Integrations and Master Input receipts.

## Enforcement

- src/quarantine-6240.mjs pins the exact request, journal, variant map and ordered event history including sequence numbers. The verifier checks indexed columns independently. Any overlapping identity with different evidence stops verification. A collision alone can only deny work.
- The registry retains the record for duplicates. Admission and standing discovery require the pinned shop and policy. The store repeats verification inside the claim transaction and excludes just this correlation from prior and active export checks for distinct continuous work. Existing approval, source, publication, duplicate, outstanding export, clock and margin checks still apply. The store rejects amendments and the writer rejects dispatch and reconciliation.
- The PRINTHOST PowerShell route requires the proof at both the provider and database gates, including the backup snapshot if separately authorized. The main Worker raw unsettled count must be one. Companion unresolved and all other blocker counts must be zero. A zero with no proof fails this route. Matching absence from the complete Mockupify list never establishes settlement.
- Use the reviewed scripts/read-pr35-provider-evidence.mjs collector only after release pins are updated. It verifies page counts and uniqueness, absence of both 20275 and batch 6240, stable Shopify variant IDs and SKUs, existing legacy evidence, workbook identity and unchanged databases. It writes an exclusive local evidence file. The old ignored collector cannot authorize this exception. The reviewed provider file hash, five-minute age and all host gates remain required.
- Test isolation uses a Node test child with synthetic hashes, shop and standing policy substituted in memory only. The production module has no override input. The test exercises direct retry denial, changed identifiers, history drift, a second uncertainty, interrupted responses, final SKU ownership and both sheet readbacks. The separate preflight tests cover counter and evidence changes.

## Routing and Windows restore regression checks

Every continuous standing cycle checks unresolved claims and Shopify dispatches before selecting a completion, existing assignment or fresh candidate. The same check runs when reading a completion scope and before advancing a target. Only the verified journal is excluded from actionable work. The full registry still reserves the historical SKU, row and product. Explicit selection of 3596288524-320 stops with QUARANTINED_UNSETTLED. The one outstanding export must belong to the selected assignment and policy. It takes priority over new candidates through completion. After a successful admission, deferred rows are reported without trying to claim the occupied slot.

The Windows fixture uses the Worker journal and event DDL from workerSchema and a separate empty companion. The test copies the validator into its temporary directory, substituting only synthetic data digests. The production probe has no alternate pins. Missing, malformed, mismatched and modified evidence must fail before any disposable restore. The fixture checks exact journal and ordered event bytes in the saved database. The existing production restore verifier independently checks restored file hashes and SQLite evidence.

## Installed Worker disposition

The December 24 inventory below records the exact prior installed hashes. Preserve the original installation, grants, task evidence and recovery files in place. These hashes describe provenance only. They confer no installation or rollback authority.

| Installed change | Candidate treatment |
|---|---|
| Writer model and authorized cycle | Replace the obsolete temporary null-product hold with the permanent journal and history check and remove the operation from actionable backlog. |
| Writer and CLI | Read the four pinned snapshots for completed duplicate checks only. Verify correlation, product, batch, export and completion digest. Keep live identity checks and conservative title conflicts. No archive authorizes a new binding, handoff or completion. |
| Store | Replace the local capacity workaround with one scoped exception. No two-slot expansion. |
| Template evidence | Preserve the local grant as evidence. Require valid reviewed template evidence before admission. No expiry bypass. |
| Launcher | Keep the candidate's completion-only route with dispatch denied and the one-outstanding limit. Preserve installed no-export and recovery helpers in place. Retain confirmed 20280, 20283, 20284 and 20285 snapshots. No automatic deletion, column Q sync, task changes or added writer authority. |
| 18 extras | Retain the intermediate compiled copies, records, XML and grant in the installed tree. Exclude all of them from candidate execution. The historical batch 6245 override, timing changes and local Artwork coordination require separate operational review before adoption. |

## File inventory

Paths are relative to dist/src except scripts/production-worker-cycle.mjs. The original comparison was against PR #29 and 778b7fd. Entries describe the observed installed versions.

| File | Installed SHA-256 | Evidence |
|---|---|---|
| mockupify-writer-model.js | d8da4e97025e50d2de8e30b3369cd294bbcec465359a1c4275ae6b84159d462e | Temporary heldBatch6240 predicate. Its original null product and empty observed GID conditions no longer match the completed journal. The pre-hold copy matches PR #29. |
| mockupify-writer.js | edea67b9528132b28371381d23e9f161a6996ff9eaf2b62b12e3e2b958b883ea | Routes completed duplicate lookup through scripts/export-retention/archive.mjs. Four confirmed cleanup records exist. The pre-change copy matches PR #29. |
| production-cli.js | 9e27da630c72543460e85f40f34f8a5d3763f77800836da1674f4caa17b08bb2 | Combines the snapshot sequence below. The current oneworker.json after hash matches. Adds scheduled syncShopifyBlockers using Master Input column Q. Do not transfer this write scope implicitly. |
| production-mockupify-authorized-cycle.js | cd5fb2029f543fcf83b4ab0ad3472cbfad280538ea34efc0cb3dfe7966022a59 | Removes heldBatch6240 matches from unfinished ordering. Same timestamp as the model patch. The pre-hold copy matches PR #29. |
| production-template-evidence.js | 7fa4eb839c700007ddbc0c084b117e544af77960d5abe567cd36273acd069adb | Adds standingFive to accept expired dashboard evidence only for the exact local grant scope. Five original review periods have expired. Candidate lacks this override. |
| store.js | eb11989f7fc70f8e073ddc272ed084566d9d5e9535ea14d56b2c2f90b4cb4b1c | Excludes one exact completed journal digest from a conflict test for distinct same-policy work. Earlier version used heldBatch6240. Does not settle the original claim. |
| mockupify-writer.js.1798001098185.bak | 0bb738de6ed40ad8aac0a1867a2252c35c9d857d6db190d11da345624496642a | Exact PR #29 writer before archive support. |
| production-cli.js.1797974085690.js.bak | 414523745f78f1c6ea34ec14e7abc0c98cd19cb3017fd52fc4915897ad7362c6 | Exact PR #29 CLI before external completion handling. |
| production-cli.js.1798001098185.bak | 41af60f581ac3bf4824072f9a0813b25729efd777d54e5e739a139c37bde3bf4 | CLI after external-shopify-readback-v1 completion exclusion. Same second as event 818. Before archive lookup. |
| production-cli.js.1798002140396.mjs.bak | d9a8229c4faf65b21914c623e69126ed8248de72c43b1bd7ab38f8f570278cbf | CLI after sanitized INVALID_INPUT frame diagnostics, before template isolation. |
| production-cli.js.1798062421443.mjs.bak | 2ef05a352493259ac6122fbf53a14ae7c5a19d9bbfabec31510e3bbebb07bdee | CLI after the six-minute scheduled scan, artwork hints and bounded selection. Before Drive recovery. |
| production-cli.js.1dcb2976d3da49d4966ec1033729d817.bak | ccf7606baf898d7725dd7c6dd33804b9b35e14e5bb0ef73db9b2a2cccf3dafa1 | CLI after bounded workbook contention waits and protected-window checks. |
| production-cli.js.5bd258de7bfe4a05ba87138d90586dcc.bak | f7dd86867b322378eba9e3e1000eb2978b3537a8806561b12469e0ad8bc9e4ee | CLI after a narrowly constrained batch 6245 scheduling exception for SKU 1432920866-235. |
| production-cli.js.6c4de655-85b9-4ccc-83f9-117d83a4989b.mjs.xml | 46b70ae65ec508c5c32fe683085b5d44ccc71964da44a65d0cade4310f3ad4e6 | Saved original Artwork registration. Canonical XML matches the task pin. Referenced in both one-worker records. |
| production-cli.js.717167d06ec54d029fe01284e9d1e9e9.bak | 22993cdb097324222c8c98ed9b612d5e4caa74b593698c1b518371e47951d522 | CLI after retention archive lookup for completed historical duplicate checks. |
| production-cli.js.a778ed56c4754c5eb96e1a5a6c006e1d.bak | 1fcf909b9182373806721db4e51085c1de6a2eda9f02eab6864d0a5e7999864c | CLI after prioritizing fresh candidates over recent holds and completed titles. |
| production-cli.js.f57904c3-61d4-4f9c-bc54-7da7ab5e761b.mjs.bak | 38bde1dfa5bf86a5228c1ac4ffca989b3f5973ad1976ebf20f768335e8ee17f8 | CLI with independent hold handling and same-artwork/title isolation. Before column Q blocker sync. Matches saved one-worker after hash. |
| production-cli.js.f57904c3-61d4-4f9c-bc54-7da7ab5e761b.mjs.record.bak | 987eac5c5790f3c39022ca33da79549126f5c4cb2198761ff42b322489d8a8a6 | Saved one-worker record linking the pre-change CLI, original Artwork XML and previous after hash. |
| production-cli.js.f5fb16609c214e539baf01f98f3cf141.bak | a83ea8b0041ff1a6ed53dd61fc193460e20d66542d81537562a6429dc5af657e | CLI after per-template hold handling and candidate filtering. |
| production-cli.js.oneworker.bak | 350407ee65862623316b9414fc5453f0c615ff9b6d1931cf7f25c6922eb8e8e8 | CLI after guarded stale Artwork owner and Drive receipt reconciliation. Matches both recorded before hashes. |
| production-cli.js.oneworker.json | 86ce4040534bae044c73e9dea7686225004832d2c8f39690cbb5a9a829a07599 | Current one-worker record. Before, XML and after references match. Its enabled field describes prior state, not authorization to enable Artwork. |
| production-template-evidence.js.1798002639554.bak | b9961e3e895a97525d91e03ef985ae45aa7022308ea90b0bdfdff17be372c697 | Exact PR #29 template reader before the five-template exception. |
| store.js.1798042442590.mjs.bak | eda2dea06bf87db5f58486a8251f475c9cc90defe2113c31e2c1e81fdde25360 | Intermediate store with a reserved slot for heldBatch6240. The subsequent change replaced the predicate with the exact journal and correlation digest check. |
| tees4-five-grant.json | cc544ed7756318dd11426bcd720613ca6b6f702e4856c2fde1e093293c673fa6 | Local until-revoked grant. Authority text attributes five unchanged templates to the owner. Matches embedded scope, configured policy digest and historical normalized template digests. |
| production-worker-cycle.mjs | 3124eccc81b4acb0c87421fa71c291779dada6460e23fca395b54f912acf7ee0 | Tracked launcher changed by 19 insertions and one deletion from PR #29. Invokes export-recovery.mjs and no-export.mjs for existing work, plus scheduled retention/run.mjs. Candidate has its own completion-only route. No retention cleanup should be inferred from release approval. |
