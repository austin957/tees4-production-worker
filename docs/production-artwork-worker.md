# Schedule production artwork on Windows

The artwork task runs `production-artwork-run --scheduled --upload` against Master Input every 15 minutes by default. It uses Shopify for catalog reads, reads both authorized Drive artwork folders, and creates missing PNGs only in Generated Production Artwork. It uses the existing registry, production queue, and upload journal. The runner sets `TEES4_PIPELINE_UNATTENDED_ENABLED=false` in its own process and passes no SKU filter.

## Prepare the Windows host

Use Windows PowerShell 5.1 and Node.js 24 from the existing production account. In the reviewed checkout, run `npm.cmd ci`, `npm.cmd run typecheck`, `npm.cmd run build`, and `npm.cmd test`.

Load the settings from the successful artwork run in the same PowerShell session before installing. Use the existing absolute local file paths. If changing checkouts, keep these files in a stable location and use SQLite-aware backups for any database migration. Keep the registry, queue, and journal separate.

| Setting | Existing value to use |
| --- | --- |
| `TEES4_DATABASE` | Worker registry SQLite file |
| `TEES4_PRODUCTION_QUEUE_DATABASE` | Production queue SQLite file |
| `TEES4_ARTWORK_UPLOAD_JOURNAL` | Artwork upload journal from the first successful create |
| `TEES4_PRODUCTION_ARTWORK_CONFIG` | Reviewed artwork approvals, attribution, garment mappings, and [approved folder and filename policy](production-artwork-automatic.md#configuration) |
| `GOOGLE_APPLICATION_CREDENTIALS` | Existing ADC for Master Input and both Drive folders |
| `TEES4_ARTWORK_DRIVE_WRITER_CREDENTIALS` | Separate existing Google OAuth refresh credential or user-backed service account impersonation credential for the finished folder |
| `TEES4_SHOPIFY_DOMAIN`, `TEES4_SHOPIFY_SHOP_ID`, `TEES4_SHOPIFY_CLIENT_ID`, `TEES4_SHOPIFY_CLIENT_SECRET` | Existing Shopify catalog-read connection, using an app with `read_products` and optionally `read_publications` |
| `TEES4_SHOPIFY_API_VERSION` | Optional existing Shopify API version |

Keep both credential files private and readable by the task's Windows account. The installer stores their paths, the other settings, and the current Node path under `%LOCALAPPDATA%\Tees4-Production-Worker\artwork-scheduler`. Windows DPAPI protects the captured Shopify secret for that account on that machine. The Google reader needs read access, and the separate uploader needs permission to add children in Generated Production Artwork. Keep Original Artwork read-only. Reuse the existing Google identities.

## Update existing task actions

With the live task disabled and both registrations idle, update the existing Windows checkout and run these commands from its root under the same Windows account. `Migrate` validates both registrations and updates their actions in place. It can be rerun and preserves the saved profile, principals, triggers, task settings, and disabled live state.

```powershell
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File .\scripts\install-production-artwork-task.ps1 -Action Migrate
if ($LASTEXITCODE -ne 0) { throw 'Artwork task migration failed.' }
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File .\scripts\install-production-artwork-task.ps1 -Action Verify
```

Both task actions now request process-scoped `-ExecutionPolicy Bypass`. Group Policy still takes precedence. [Windows PowerShell execution policies](https://learn.microsoft.com/powershell/module/microsoft.powershell.core/about/about_execution_policies?view=powershell-5.1)

Use `Status` to compare the dry-run task's `LastRun` with `LatestLogWrite` and confirm its registered `Arguments`. In the daily log, `RUNNER_START` confirms the script reached logging. `WORKER_LAUNCH` records the attempt to start Node. `FINISH exit=...` records the exit code returned by Node. A runner error code before `WORKER_LAUNCH` points to startup checks such as profile or input access. If there is no new `RUNNER_START`, check whether the task account can write to the log directory and inspect recent Task Scheduler events:

```powershell
$name = 'Tees4 Production Artwork - Dry Run'
$info = Get-ScheduledTaskInfo -TaskName $name -TaskPath '\'
Get-WinEvent -FilterHashtable @{
    LogName = 'Microsoft-Windows-TaskScheduler/Operational'
    StartTime = $info.LastRunTime.AddSeconds(-5)
} -ErrorAction SilentlyContinue |
    Where-Object { $_.Message -like "*$name*" } |
    Select-Object -First 10 TimeCreated, Id, Message
Get-ExecutionPolicy -List
```

## Apply the production schedule to an existing task

From the updated, built checkout that owns the existing task, use the same Windows account while the recurring task is disabled and idle. This updates its triggers in place and preserves the profile and separate dry-run task. Pass the current interval explicitly if it differs from 15 minutes.

```powershell
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File .\scripts\install-production-artwork-task.ps1 -Action UpdateSchedule -EveryMinutes 15
if ($LASTEXITCODE -ne 0) { throw 'Artwork schedule update failed.' }
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File .\scripts\install-production-artwork-task.ps1 -Action Status
```

Artwork generation and uploads pause at 4:15 PM America/Chicago and become eligible again at 10:00 PM. A protected-window dry run can report `DEFERRED` with a UTC `retryAt` while still verifying credentials, reading source evidence and checking the pinned existing upload. Run the dry run during production hours to verify that an eligible PNG can be generated. Keep the recurring task disabled until the controlled live automation test passes and the owner authorizes activation.

## Owner activation checklist

1. Install the disabled repeating task from the reviewed checkout.

   ```powershell
   .\scripts\install-production-artwork-task.ps1 -Action Install
   .\scripts\install-production-artwork-task.ps1 -Action Status
   ```

   Pass `-EveryMinutes 30` at installation to change the interval, within 1–60 minutes. The default task uses the existing logged-in Windows session and can run with the screen locked. If it must run after sign-out, install with `-RunWhenLoggedOff`. Windows Task Scheduler will ask for the existing account's password and may require its batch logon permission. Never put the password in a script. [Windows Task Scheduler logon types](https://learn.microsoft.com/windows/win32/taskschd/taskschedulerschema-logontype-principaltype-element)

2. Start the separate, on-demand-only dry run through Task Scheduler under the same account and logon mode. Keep the repeating task disabled. Password mode prompts for the account password when the dry-run task is first registered.

   ```powershell
   .\scripts\install-production-artwork-task.ps1 -Action Verify
   .\scripts\install-production-artwork-task.ps1 -Action Status
   ```

3. Confirm that `Tees4 Production Artwork - Dry Run` has finished with `LastResult = 0`. Open the latest daily log shown by `Status` and look for:
   - `mode: dry_run` and `selectedArtworkSku: null`
   - `uploaderRefresh: VERIFIED` from a fresh process using a read-only Drive capability request
   - `priorUpload.status: REUSED` for `7392638536-Adult.png`, file ID `1oCD-SmZtFmFxWHzMmFylQ1zcc2yBxYRt` and SHA-256 `5a7e38f0e695e20cd4a7de81e613d4e3ab70158020ce385ef3ded580bdbe8b80`
   - Expected eligible artwork and blockers, including fenced sheet rows 2–11, physical row 15 and the pilot SKU if moved, completed rows, and existing Shopify or prior dispatch evidence.

4. Leave the repeating task disabled until the owner approves live creates. After approval, use:

   ```powershell
   .\scripts\install-production-artwork-task.ps1 -Action Resume -ApproveUploads
   .\scripts\install-production-artwork-task.ps1 -Action Status
   ```

5. After the first recurring run, check the task result and daily log. `UPLOADED` records a newly confirmed create or recovery of a previously unconfirmed create. `REUSED` records a verified existing file. `READY` is a dry-run candidate. Review row blockers, `RETRY_WAIT`, and per-artwork error codes, including missing approval, source revision mismatch, attribution mismatch and destination conflict. A successful task exit can include row-level blockers.

## Pause, resume, or remove

```powershell
.\scripts\install-production-artwork-task.ps1 -Action Status
.\scripts\install-production-artwork-task.ps1 -Action Pause
.\scripts\install-production-artwork-task.ps1 -Action Resume -ApproveUploads
# For removal, pause first and wait for the current run to finish.
.\scripts\install-production-artwork-task.ps1 -Action Uninstall
```

Pause prevents future starts. A current run may finish. Uninstall removes both task registrations and preserves the profile, credentials, approved configuration, SQLite files, and logs. To change settings or move the checkout, pause, wait for completion, uninstall from the original checkout, reinstall, and rerun the dry-run verification.

Run one artwork writer per destination and keep the same journal. Task Scheduler skips overlapping starts and the runner also holds a Windows mutex across dry and live runs. The journal records reserved Drive IDs before file creation. If a create is interrupted, the worker checks Drive before retrying with that same ID. Conflicting, changed, or missing verified files are held for review. The previously uploaded Adult PNG is pinned to its known ID and checksum for this schedule.

## Master Input authorizes production (owner policy)

Owner instruction: a design entered in the Design Input Master is already approved for production. The worker must not require a second visual approval for an original it can independently verify. This policy is **not** a blanket permission to accept an arbitrary Drive file.

Configure the existing private `TEES4_PRODUCTION_ARTWORK_CONFIG` JSON with the following value under `automaticProduction` **only after deploying and testing the new code**:

```json
"standingSourceApproval": {
  "policy": "master-input-authorized-v1",
  "effectiveAt": "2026-12-07T00:00:00.000Z",
  "approvedBy": "Tees-4 owner",
  "evidence": "Owner authorized production by Design Input Master inclusion in ChatGPT, December 7, 2026"
}
```

This records the owner's approval policy for sheet-included designs; the timestamp is an audit marker, **not** a restriction on existing originals. The older `new-exact-originals-v1` policy remains available and unchanged.

The production worker still requires an eligible, uncompleted Master Input assignment, complete Shopify read-only evidence, a unique source match in the authorized Original Artwork folder, agreement with sheet references, independently verified designer attribution, a stable Drive revision, and a valid PNG with adequate pixels for the relevant size. Ambiguous files, changed sources, mismatched designer credits, unsupported formats, missing originals, and enlargement requirements stay blocked. It preserves the permanent naming convention, journal claims, the exact existing file IDs and checksums, and protected rows. Shopify and Mockupify writes remain disabled.

Existing manual and visual approvals continue to take precedence. The new policy will not be active on PRINTHOST merely because this code is merged; activation requires updating the **existing private config**, a fresh dry run, and re-enabling the live task after verification. Do not paste credentials or the full private config into a chat.

## Review discovered sources

When the scheduled worker encounters an eligible assignment without a verified source, it matches files in Original Artwork using the Artwork SKU, the column A artwork name, and exact Drive references in column P Notes. Exact Drive IDs, filenames, SKU metadata, and SKU tokens in filenames are evidence. Competing matches stay in review, even when one has stronger evidence. Missing files, changed revisions and bytes, unsupported PNGs, and insufficient pixels are recorded for review.

Use the same `TEES4_ARTWORK_UPLOAD_JOURNAL` path as the scheduled worker. These commands read the local SQLite journal directly and can run while the task is active.

```powershell
npm.cmd run --silent worker -- production-artwork-source-queue
npm.cmd run --silent worker -- production-artwork-source-queue --artwork-sku EXAMPLE-SKU
```

Each pending record shows the affected rows and variation, matching candidates, the recommended file when one can be identified, and the latest blocking reason. The recommendation includes its Drive file ID, exact filename, version, head revision, verified SHA-256, and PNG dimensions when inspection could complete. Embedded DPI is shown when available. Effective DPI is calculated from pixel width at the intended print size. The queue keeps the latest observation and its timestamps. A record can remain pending if the assignment stops appearing in eligible work, so check `lastSeen` before reviewing an older entry.

For manual approval, inspect the exact original and its designer attribution. Add the verified file ID, folder ID, version, head revision, and digest to the existing `approvedLinks` configuration with the reviewer's name and evidence. The source must still agree with Master Input. If column A describes the design and differs from the Drive filename, record the exact Drive ID and filename in Notes before re-verification. Maintain the separate reviewed attribution. Enlargement still requires separate variation-specific approval. The next eligible run verifies the pin, clears the source issue from the pending queue, and uses the existing create-only upload journal.

### Proposed standing source approval

Standing approval is off when `automaticProduction.standingSourceApproval` is absent. Keep it absent until the owner explicitly approves policy `new-exact-originals-v1`, the effective UTC time, and the use of this intake process. The owner authorization record consists of the policy identifier, the effective time in ISO 8601 UTC with milliseconds, the approver name, and a reference to their authorization.

The proposed policy would allow a live artwork-only run to pin a source when all these conditions hold:

- It is the sole match in the authorized Original Artwork folder, and Drive reports it was created on or after the authorization's effective time.
- Master Input Notes identify the same Drive ID and exact filename together. All rows for that artwork agree with the source, and no other SKU explicitly references or has an approved pin to that original.
- Drive metadata identifies the exact Artwork SKU and original role. Designer credit agrees with Drive, the current eligible rows, and the independently reviewed attribution already in the worker config.
- The exact Drive version, head revision, and downloaded SHA-256 verify. The source is a valid static PNG with enough pixels for at least 300 effective DPI at the requested print width. Source density tags aid review, and the generated PNG must still independently verify at 300 DPI.
- There is no conflicting manual pin, earlier observed source identity, or prior standing approval. All existing protected-row, product, filename, and destination checks still apply.

Dry runs can report candidates that meet the rule. A live grant is recorded locally for that exact file, version, head revision, and checksum. A changed revision, file, or policy authorization requires manual review. The worker detects changes to sources it has observed or pinned. It cannot determine the revision history of a newly encountered file from its current identity alone. Only use the policy if the owner trusts the people and systems that populate the intake folder and its identity metadata. Removing the policy setting stops use of standing approvals and retains their records.

## Local visual artwork review

Stage the reviewed commit in a side-by-side checkout on PRINTHOST. The browser interface uses the artwork scheduler profile's existing artwork config, SQLite upload journal, and read-only Google credentials. The launcher passes only the artwork config, journal path, and read-only credentials to the interface. The launcher records the signed-in Windows account as the approver. Run it in that account's interactive session.

From Windows PowerShell, set `$reviewCommit` to the full reviewed PR #19 commit:

```powershell
Set-Location 'C:\Users\austi\tees4-stars-pr17-reviewed'
git fetch origin fix-18-accepted-shopify-output
if ($LASTEXITCODE -ne 0) { throw 'Git fetch failed.' }
$reviewPath = Join-Path $env:USERPROFILE 'tees4-artwork-review'
git worktree add --detach $reviewPath $reviewCommit
if ($LASTEXITCODE -ne 0) { throw 'Review checkout could not be created.' }
Set-Location $reviewPath
npm.cmd ci
if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed.' }
npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw 'Review build failed.' }
```

After the owner approves deployment, launch the interface from that checkout:

```powershell
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File .\scripts\invoke-production-artwork-approval.ps1
```

Keep the PowerShell window open and use [http://127.0.0.1:4179](http://127.0.0.1:4179) from a browser on PRINTHOST. Press Ctrl+C in that window to stop the interface. It has an IPv4 loopback listener and enforces the exact local origin for browser actions. Use it on the trusted local machine, without a port forward or public proxy.

1. Select **Pending approvals**, open an original preview, and inspect the full artwork and associated rows. **Missing originals** and **Errors** show items needing source or data corrections. **Approved artwork** shows saved or existing approvals. The interface reads the Artwork Production Ledger designer for the exact Artwork SKU and checks it against Master Input and any Drive credit. Existing reviewed configuration remains available for legacy artwork. A company Vendor value alone does not establish designer credit.
2. Choose **Approve original**, **Reject**, or **Needs Correction**. A source approval covers every eligible size for the reviewed Artwork SKUs. When multiple Artwork SKUs share one file, each must independently reference its exact Drive ID and have the same reviewed designer. The interface re-downloads and verifies the file on approval and checks the current sheet, source identity, and assigned variants.
3. For bulk approval, open each original individually and choose **Add to bulk selection**. Select up to 20 originals and confirm **Approve selected**. Every source is verified again. If one fails, the entire batch remains unapproved.
4. For a print size below 300 effective DPI, approve the original separately. From **Approved artwork**, reopen its preview, choose the named size, and record **Approve upscaling** with a reason. Each enlargement approval binds the source revision and checksum to the named Artwork SKU and variation.

Decisions are recorded in additive tables in the existing upload journal. Existing manual source approvals remain authoritative. The upgraded artwork-only worker uses these exact receipts automatically and still re-verifies the source, protected rows, and duplicate checks. The side-by-side interface installation neither switches the scheduler to the new worker nor starts uploads. Keep the existing scheduled release in place until the owner separately approves its upgrade.

When earlier rows are missing, check the new findings for a recorded Drive ID or filename absent from the approved inventory versus the absence of any exact sheet name or Artwork SKU match. The worker accepts filename case, Unicode composition, and whitespace differences only when the normalized name is unambiguous. Add the verified file to Original Artwork and record its exact Drive ID in Notes if no exact match exists. Similar titles or numbered files alone are insufficient evidence.

### Dashboard loading and diagnostics

The four review views render immediately. The dashboard displays its last local snapshot while it refreshes Master Input and the Artwork Production Ledger in the background. If no snapshot has been saved, it displays provisional items from the local journal. The status line shows refresh progress, the last successful check, and an option to retry. Tabs, search, and item selection use local data. Opening the original preview reads from Drive, and approving or authorizing enlargement independently rereads the live sheet and verifies the exact Drive source.

The dashboard saves a display-only snapshot in an additive journal table. The worker's saved reviews, approved pins, upload claims, and receipts remain authoritative. If the sheet is unavailable or a selection changes, the browser can still show the last available view and an approval cannot proceed on that display data.

On PRINTHOST, use this check while the loopback review interface is running to measure application timing and the last background refresh:

```powershell
$queue = Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:4179/api/queue'
$queue.Headers['Server-Timing']
$state = $queue.Content | ConvertFrom-Json
$state | Select-Object state, refreshedAt, refreshError
$state.refreshTimings
```

The response header measures the local queue lookup. Refresh timings break out the combined Sheets reads, SQLite reads, attribution resolution, and total local snapshot build. Repeat after the status line shows the refresh has completed.

The owner-confirmed Gingerbread Meltdown correction is scoped to `And then i just snapped.png`, its exact Drive ID and submission, and Artwork SKUs `7742861266` and `7958681710`. It reconciles the historical test submission with the current Tees-4 credit. Both SKUs can share a single visual source approval. Other conflicting vendor, designer, contributor, configured credit, or Drive records stay in review.

## Recover a stalled scheduled artwork run

The Google Impersonated constructor warning is not a request result. Older releases emitted their report only at the end and a credential refresh could precede the Drive request deadline. Those logs alone cannot identify what PID 10580 was waiting on.

Keep the live task disabled while recovering. On PRINTHOST, inspect only the artwork registrations and workers:

```powershell
Get-ScheduledTask -TaskName 'Tees4 Production Artwork','Tees4 Production Artwork - Dry Run' |
    Select-Object TaskName, State, @{Name='Enabled';Expression={$_.Settings.Enabled}}
Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" |
    Where-Object { $_.CommandLine -match '(?:^|\s)production-artwork-run(?:\s|$)' } |
    Select-Object ProcessId, CreationDate, ExecutablePath
Get-ChildItem (Join-Path $env:LOCALAPPDATA 'Tees4-Production-Worker\artwork-scheduler') -Filter 'artwork-*.log' |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1 |
    ForEach-Object { Get-Content -LiteralPath $_.FullName -Tail 60 }
```

Wait for the prior run and its worker to exit before updating or starting a dry run. If the owner determines the old run must stop, stop the verified **Tees4 Production Artwork** instance in Task Scheduler and recheck that the worker has exited. A stopped task can still have created a file before losing its response. Preserve the profile, databases, upload journal, approvals, and any files already in Drive. Keep the existing task registrations and update their checkout in place after all artwork workers are idle:

```powershell
Set-Location 'C:\Users\austi\tees4-stars-pr17-reviewed'
$live = Get-ScheduledTask -TaskName 'Tees4 Production Artwork' -TaskPath '\'
$dry = Get-ScheduledTask -TaskName 'Tees4 Production Artwork - Dry Run' -TaskPath '\'
$artworkWorkers = @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" |
    Where-Object { $_.CommandLine -match '(?:^|\s)production-artwork-run(?:\s|$)' })
if ($live.Settings.Enabled -or $live.State -in @('Running','Queued') -or
    $dry.State -in @('Running','Queued') -or $artworkWorkers.Count) {
    throw 'Wait for both artwork tasks to be idle and keep the live task disabled.'
}
git fetch origin fix-18-accepted-shopify-output
if ($LASTEXITCODE -ne 0) { throw 'Git fetch failed.' }
git merge --ff-only $reviewedCommit
if ($LASTEXITCODE -ne 0) { throw 'Checkout update failed.' }
npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw 'Worker build failed.' }
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File .\scripts\install-production-artwork-task.ps1 -Action Verify
if ($LASTEXITCODE -ne 0) { throw 'Dry-run task did not start.' }
```

Set `$reviewedCommit` to the full reviewed PR commit before running the block. Follow the daily log and confirm that the dry run finishes, the known Adult reference remains `REUSED`, and Gingerbread Meltdown outputs are either ready or already found and checksum-verified. In dry-run mode, an already-present reserved file may be reported as `UPLOADED` when an earlier attempt left its journal receipt pending. The dry run does not send a create or mark the claim verified.

After owner approval, use the existing `Resume -ApproveUploads` action. Watch the next single scheduled execution first. A `DRIVE_UPLOAD` timeout can mean Drive accepted the create. The worker commits the reserved ID and attempt before sending bytes, checks the destination and matching bytes, and retries only under the same ID after the journal backoff. It starts a new upload session for large files without allocating a replacement ID. An existing match is journaled without a second create. If a same-name file has different bytes or the reserved ID conflicts with destination evidence, keep the claim and investigate. [Drive pre-generated file IDs](https://developers.google.com/workspace/drive/api/guides/create-file#generate_ids_to_use_with_your_files)

The log now emits timestamped `artwork_stage` records for discovery, Sheets, Drive listings and transfers, PNG generation, readback, and journal commits. Check the last started stage and its matching completion or failure. Google read failures have bounded retries. Writer credential refresh and each request, including its response, have deadlines. Scheduled Node runs also have a 13-minute deadline so a stalled cycle can release the mutex before a later 15-minute interval. A task exit code and the cycle report should both be checked because a successful cycle may contain individual blocked or deferred outputs.

## Scheduled workbook lock recovery

The upload task records the exact Master Input owner and the local process identity in the existing Artwork SQLite journal before asking Sheets for the lock. It links each Drive create attempt to that owner in the same SQLite transaction as the reserved-ID attempt. Dry runs, the Production Worker, and the affiliate importer keep their existing coordination behavior.

A later ordinary scheduled Artwork cycle can recover an Artwork-owned lock when the existing process-identity check confirms exit or PID reuse on the same machine. A failed source download or Shopify read leaves no provider write to reconcile. If a Drive create was dispatched, the cycle uses the existing destination readback to verify the reserved ID, filename, metadata stability, and PNG checksum, then commits the existing upload verification receipt before releasing the exact Sheets owner. Missing files, read timeouts, conflicting evidence, unknown process identity, and legacy locks without an owner receipt retain the fence. The scheduled Artwork path currently makes no workbook data writes. If that changes, a durable workbook-write marker retains the lock until a reviewed reconciliation procedure can prove the outcome. All recovery uses the existing protected-window guard.

### Activation

- Obtain separate approval for the exact Artwork build. Verify the current task identity, approved folders, reader and writer credentials, workbook fencing, and existing production journal path. Confirm both SQLite journals are healthy, the Master Input lock is clear, and prior upload and workbook writes are reconciled.
- Back up the installed Artwork build and take a consistent SQLite backup for evidence. Rehearse interruption and recovery with a disposable workbook and synthetic Drive files, including a competing owner, an unresolved Drive read, and the protected window.
- Install only the reviewed Artwork build through the existing rollout procedure. Keep the same Windows task identity and cadence, Worker installation, importer, production journal, and operating window. Observe a natural scheduled Artwork cycle and its durable receipts. Any supervised production interruption requires separate approval.

### Rollback

- With separate approval, wait for the scheduled Artwork task to be idle and verify the exact lock and pending provider state. If the current owner or any write outcome remains unresolved, retain the fence and use the documented exact-owner maintenance procedure.
- Restore the previous reviewed Artwork build after reconciliation. Reuse the live SQLite journal and preserve the additive recovery tables, existing IDs, and receipts. The previous build ignores the additive tables. Verify the next ordinary scheduled cycle under the original task registration.
