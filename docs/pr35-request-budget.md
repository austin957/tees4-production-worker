# PR 35 — Mockupify account traffic and Shopify pagination

Runtime `bed69d09485acc3361d3e267ebf93519c9070da7`. Supersedes `2ab9c6dfbf3a240d0d18ecff2f50e1288c910e20` only after separate deployment approval. Source of API guidance is [owner comment 8188241032](https://github.com/austin957/tees4-production-worker/pull/35#issuecomment-8188241032).

## Request audit

- Single and grouped journal acknowledgments already commit validated export IDs before subsequent reads. A known ID uses one detail GET. After new grouped acceptance, return the persisted parent to the scheduler before polling. For grouped exports wait 15 seconds, then 30 seconds, then 60 seconds between passes. Single exports retain 60 seconds. Respect longer account cooldowns. Allow at most ten waits within the existing twelve-minute and production-window guards. Restart uses the existing journal. A failed acknowledgment stays subject to uncertain-claim reconciliation.
- Removed the duplicate single-export listing before the Shopify scan. The mandatory final full listing remains just before claim. Registration, preparation, group dispatch, unknown-ID recovery and release clearance require absence, uniqueness or active-export evidence across all pages. No partial page can certify these. Use sequential page_size=500, stable counts and unique IDs. No cross-pass inventory cache. Coalesce simultaneous requests on one reader and defer overlapping live listings on other readers.
- A rolling-hour SQLite ledger in the PRINTHOST operator profile at Tees4-Production-Worker/mockupify-account-v1.sqlite reserves up to 900 attempts across endpoints, keys and clients. Existing stricter writer guards remain. A shared 429 cooldown takes the longest deadline, with a minimum minute and an hour if unparseable. Scheduled loops and listings hold independent crash-expiring leases. The ledger is separate from the production journals. Preserve it through rollback. Never run a second profile as a way to evade a limit. External integrations and legacy processes cannot be metered here. Reserve 300 calls/hour for them and respect any longer server cooldown.
- Shopify changed-variant reads can stop at a page cap or an unusable cursor. The 07:45 log does not distinguish them. Discard incomplete deltas and use uncached full verification for candidate selection. Discovery disables detail reuse on an incomplete initial delta and stops on verification drift. No incomplete full scan can authorize a write. Full fallback costs more time. Preserve the verified 2507845988-320Y derivative and receipt.

## Evidence and operation

Windows Node 24.16.0 typecheck and build passed. 721 tests passed and two skipped. Simulated 954-record two-page inventory, two simultaneous callers on one reader, 4 GETs before and 2 after. Known-ID detail 1 before and 1 after. The previous real preflight needed two GETs for 954 exports. No candidate live traffic or throughput measured.

The local kit is coverage/release-budget-bed69d0. Original ZIP reused verbatim for rollback. Seven unchanged compiler outputs with line-ending differences retain original bytes. The manifest includes 206 files. Rollback has 205. SHA-256 pins follow.

```text
cb98220a6c04df089f6a25ef30b9278359549a5fd304badac98c4d998043ae69  candidate.zip
9d5c2b6a22f097b85874c4c4869e21e3f85852a074d7a3d457ac617bee0780f2  rollback.zip
75ca33f8a24102825eb3e96d17711019a83ffa4d3e247f6e97f5a9b2b18c52e5  rollback.json
0d1526e9581b2516284f36ed27da80a7e4ba9757244c87a01e3834d617d3f008  runtime-budget-win-node24.json
3f8c9643dfae5740adb4439abda4ace1ac4ad0be7ffcf7c343e6d95d65fb9fdb  Swap.ps1
```

Before either mode require fresh release gates per the prior shared-source runbook. Verify hashes, elevated interactive Windows PowerShell 5.1, correct account, task registrations, known processes, Worker idle, Artwork disabled, affiliate paused, workbook clear, no leases or new uncertain writes, quarantine 6240, complete provider evidence after cooldown and verified current online backups and isolated restores with unchanged source identity. Do not reuse prior receipts as current proof. Preserve the safety margin and protected window. Stop on any failure. Check any existing account cooldown before rollback because the prior runtime cannot read this ledger. Use only an authorized policy interval and restore in finally. Run one mode only from the worktree.

```powershell
.\coverage\release-budget-bed69d0\Swap.ps1 -Mode Install
```

Enter `Install-bed69d0`. Verify both manifests, unchanged journals, task states and restored policy. Observe the next natural cycle. No forced run.

For a separately authorized reversal before any incompatible journal changes, preserve all new receipts and reconcile pending operations first. The operator moves the verified preserved dist.pre-bed69d0 back into place and retains the withdrawn candidate. Never restore production data as part of a binary swap.

```powershell
.\coverage\release-budget-bed69d0\Swap.ps1 -Mode Rollback
```

Enter `Rollback-bed69d0`. Verify 205 original files, 206 withdrawn files and unchanged production state.
