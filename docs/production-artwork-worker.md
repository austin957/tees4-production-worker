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
