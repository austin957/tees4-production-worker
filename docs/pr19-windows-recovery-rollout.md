# PR #19 recovery rollout on PRINTHOST

Use the existing Windows checkout and scheduled-task account. Keep **Tees4 Production Worker** disabled throughout. Use the existing activation file, provider credentials, worker database, discovery queue, artwork journal, template evidence, and export margin.

## Verify the installed task, process state, and configuration

Run in one standalone Windows PowerShell session as the existing task principal. Keep this session for the following sections and copy each whole PowerShell block, including its opening `. {` and closing `}` where shown. The Windows process check uses the local process table and a read-only Windows process handle without WMI. Each exception is bound to the reviewed PID, UTC creation time, executable path, and complete command line. A match to a production-worker command, an unknown identity, or an identity change blocks rollout. Confirmations last only for this PowerShell session.

Review command lines locally because they can contain credentials. Share task settings, file hashes, PIDs, UTC creation times, process dispositions, and status codes.

```powershell
. {
$ErrorActionPreference = 'Stop'
$PreDeploymentDatabaseVerified = $false
$Install = 'C:\Users\austi\AppData\Local\Tees4-Production-Worker\shopify-pilot-50d6363'
Set-Location -LiteralPath $Install
if ($env:COMPUTERNAME -ine 'PRINTHOST') { throw 'Check the production host.' }
$Task = @(Get-ScheduledTask -TaskName 'Tees4 Production Worker')
if ($Task.Count -ne 1 -or $Task[0].State -ne 'Disabled' -or $Task[0].Settings.Enabled) {
    throw 'Confirm that the existing product task is disabled.'
}
$Task = $Task[0]
$TaskInfo = Get-ScheduledTaskInfo -InputObject $Task
$Account = [Security.Principal.WindowsIdentity]::GetCurrent()
$PrincipalSid = if ($Task.Principal.UserId -like 'S-1-*') { $Task.Principal.UserId } else {
    ([Security.Principal.NTAccount]::new($Task.Principal.UserId)).Translate([Security.Principal.SecurityIdentifier]).Value
}
if ($PrincipalSid -ne $Account.User.Value) { throw 'Use the existing scheduled-task account.' }
$Action = @($Task.Actions)
if ($Action.Count -ne 1 -or
    $Action[0].Arguments -notmatch '(?i)invoke-production-cycle\.ps1"?(?:\s|$)' -or
    $Action[0].Arguments -notmatch '(?i)(?:^|\s)-PhaseC(?:\s|$)' -or
    $Action[0].Arguments -notmatch '(?i)(?:^|\s)-ActivationFile\s+(?:"([^"]+)"|(\S+))') {
    throw 'Identify the existing Phase C action and activation file.'
}
$Activation = if ($Matches[1]) { $Matches[1] } else { $Matches[2] }
$Config = Get-Content -LiteralPath $Activation -Raw | ConvertFrom-Json
$Policy = Get-Content -LiteralPath $Config.policyFile -Raw | ConvertFrom-Json
$Task | Select-Object TaskName, TaskPath, State
$Task.Principal | Select-Object UserId, LogonType, RunLevel
$Task.Settings | Select-Object Enabled, MultipleInstances, ExecutionTimeLimit, StartWhenAvailable
$Task.Triggers | Select-Object Enabled, StartBoundary, @{Name='Repeat';Expression={$_.Repetition.Interval}}
$TaskInfo | Select-Object LastRunTime, LastTaskResult, NextRunTime
$Action | Select-Object Execute, WorkingDirectory, Arguments
$Policy | Select-Object schemaVersion, creationMode, enabled, shopId, shopDomain
$Policy.templates | Sort-Object id | Select-Object id, garment, price
$Config | Select-Object exportMarginMinutes
Get-FileHash -Algorithm SHA256 -LiteralPath $Activation, $Config.policyFile, $Config.artworkConfig, $Config.colorMappings
$KnownBackup = 'src/production-cli.ts.backup-20261214-085329'
function Assert-RolloutWorktree {
    $IndexFlags = @(git ls-files -v)
    if ($LASTEXITCODE -ne 0) { throw 'Could not verify the Git index.' }
    if ($IndexFlags -cmatch '^[Sa-z] ') { throw 'Git index flags hide tracked files from normal change detection.' }

    $Changes = @(git status --porcelain=v1 --untracked-files=all --ignore-submodules=none)
    if ($LASTEXITCODE -ne 0) { throw 'Could not verify checkout status.' }
    $Unexpected = @($Changes | Where-Object { $_ -cne "?? $KnownBackup" })
    if ($Unexpected.Count -gt 0) {
        $Unexpected
        throw 'Review tracked changes or unexpected untracked files before updating.'
    }
    if ($Changes.Count -gt 0) { $Changes }
}

$ReviewedPreflightCommit = Read-Host 'Full reviewed PR #19 commit SHA'
if ($ReviewedPreflightCommit -notmatch '^[0-9a-f]{40}$') { throw 'Expected a full Git commit SHA.' }
git fetch --no-tags origin refs/heads/fix-18-accepted-shopify-output
if ($LASTEXITCODE -ne 0 -or (git rev-parse FETCH_HEAD).Trim() -ne $ReviewedPreflightCommit) {
    throw 'Verify the reviewed PR head before loading its idle-check helper.'
}
$IdleCheckSource = @(git show "${ReviewedPreflightCommit}:scripts/production-worker-idle.ps1")
if ($LASTEXITCODE -ne 0 -or $IdleCheckSource.Count -eq 0) { throw 'Could not read the reviewed idle-check helper.' }
. ([scriptblock]::Create(($IdleCheckSource -join "`n")))

git rev-parse HEAD
Assert-RolloutWorktree
node.exe --version
if ($LASTEXITCODE -ne 0) { throw 'Could not verify the installed Node executable.' }
Assert-WorkerIdle
}
```

Confirm the task action points to this checkout, the trigger repeats every 15 minutes, and `MultipleInstances` is `IgnoreNew`. Confirm the six template IDs are 10679 through 10684, the owner window authorization is enabled in the existing policy, the configured export margin is at least 60 minutes, and the tracked checkout is unchanged at the reported incident revision `0c3dbab`. The known untracked backup is allowed at its exact path. Fetching the reviewed helper leaves the installed checkout at the incident revision.

### Review the unrelated processes and rerun the idle check

The initial idle check lists every unreviewed candidate. On PRINTHOST, inspect the four previously identified processes in the same PowerShell session. Use the current listed PID if a process has restarted. A previously reported PID alone cannot clear a process.

```powershell
$PortalServer = Get-WorkerProcessIdentity -ProcessId 1072
$PortalRelease = Get-WorkerProcessIdentity -ProcessId 9456
$AdobeNode = Get-WorkerProcessIdentity -ProcessId 26072
$InteractiveShell = Get-WorkerProcessIdentity -ProcessId 15744
$PortalServer, $PortalRelease, $AdobeNode, $InteractiveShell |
    Format-List ProcessId, CreatedUtc, ExecutablePath, CommandLine
```

Review these identities locally before confirming any of them.

- Confirm that the Employee Portal server command points to `dist\employee-server.js` under its established `C:\ProgramData\Tees4\EmployeePortal\releases\` tree. Verify that both Portal processes belong to the `Tees4Portal` account and that the second command is the Portal's release script. The **User name** column on the Task Manager **Details** tab can corroborate the account without WMI.
- Confirm the Adobe Node process against the installed Adobe Creative Cloud executable path and its Adobe command line.
- Confirm the other PowerShell session with its operator at the console. Verify its command line and that it is an interactive session with no production-worker command running or queued. Keep the session open. An empty or generic invocation by itself is insufficient to establish its role.
- If access to a process is denied, use an elevated Windows PowerShell session under the same scheduled-task account, where available, and rerun Section 1. If the process remains unverified, return its PID and disposition for review. Leave the listed services and sessions running.

Run the corresponding confirmation lines only for identities you independently verified, then rerun the idle check. A marked production-worker command cannot be confirmed as unrelated, and a replacement or changed identity requires a new review.

```powershell
Confirm-UnrelatedWorkerProcess -ReviewedIdentity $PortalServer -Reason 'Employee Portal server under Tees4Portal'
Confirm-UnrelatedWorkerProcess -ReviewedIdentity $PortalRelease -Reason 'Employee Portal release script under Tees4Portal'
Confirm-UnrelatedWorkerProcess -ReviewedIdentity $AdobeNode -Reason 'Adobe Creative Cloud Node runtime'
Confirm-UnrelatedWorkerProcess -ReviewedIdentity $InteractiveShell -Reason 'Interactive shell checked with its operator'
Assert-WorkerIdle
```

Continue only after `Worker idle check passed`. If it reports a blocker, send the PID, UTC start time, and disposition without the raw command line.

## Verify the databases and backup before updating

Use the path to the already verified incident backup when prompted. The checks open the existing files read-only and print counts and status without exposing journal contents or operator evidence. Run this block before deployment and again after the readiness check. The second check should show the same journal counts and task state.

```powershell
. {
$PreDeploymentDatabaseVerified = $false
Assert-WorkerIdle
$env:TEES4_DATABASE = $Config.database
$env:TEES4_PRODUCTION_QUEUE_DATABASE = $Config.queueDatabase
$env:TEES4_ARTWORK_UPLOAD_JOURNAL = $Config.artworkJournal
$env:TEES4_INCIDENT_BACKUP = Read-Host 'Path to the verified incident backup SQLite file'
@'
import { statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { isAbsolute } from 'node:path';

function open(path) {
  if (!path || !isAbsolute(path) || !statSync(path).isFile()) throw Error('Expected an existing absolute SQLite file');
  const url = pathToFileURL(path);
  url.searchParams.set('mode', 'ro');
  return new DatabaseSync(url, { readOnly: true, timeout: 5000 });
}

function check(db) {
  const result = db.prepare('PRAGMA quick_check').all();
  if (result.length !== 1 || result[0].quick_check !== 'ok') throw Error('SQLite quick_check failed');
}

function hasTable(db, name) {
  return !!db.prepare('SELECT 1 FROM sqlite_schema WHERE type = ? AND name = ?').get('table', name);
}

const paths = [process.env.TEES4_DATABASE, process.env.TEES4_PRODUCTION_QUEUE_DATABASE,
  process.env.TEES4_ARTWORK_UPLOAD_JOURNAL, process.env.TEES4_INCIDENT_BACKUP];
const identities = paths.map(path => {
  const stat = statSync(path, { bigint: true });
  return `${stat.dev}:${stat.ino}`;
});
if (new Set(identities).size !== paths.length) throw Error('Database and backup files must be distinct');
using worker = open(paths[0]);
using queue = open(paths[1]);
using artwork = open(paths[2]);
using backup = open(paths[3]);
for (const db of [worker, queue, artwork, backup]) check(db);
if (!hasTable(backup, 'mockupify_writer_journal')) throw Error('Incident backup must contain the worker journal');
const control = worker.prepare('SELECT paused, token IS NOT NULL AS running, operator_evidence IS NOT NULL AS recoveryEvidenceRecorded FROM production_pipeline_control WHERE id = 1').get();
const scan = queue.prepare('SELECT run, status, last_error AS issue, last_complete_at AS lastCompleteAt FROM production_scan').get();
const counts = Object.fromEntries(['mockupify_writer_journal', 'mockupify_writer_events', 'production_pipeline_events']
  .map(name => [name, worker.prepare(`SELECT count(*) AS count FROM ${name}`).get().count]));
console.log(JSON.stringify({ control, scan, counts,
  artworkRuns: artwork.prepare('SELECT count(*) AS count FROM artwork_runs').get().count,
  incidentBackup: 'quick_check ok' }, null, 2));
if (control.paused || control.running || scan?.status === 'running') throw Error('Inspect the recorded owner before proceeding');
'@ | node.exe --disable-warning=ExperimentalWarning --input-type=module -
if ($LASTEXITCODE -ne 0) { throw 'Production database or recovery verification failed.' }
$PreDeploymentDatabaseVerified = $true
}
```

An identity-bearing lock can be recovered automatically only on the recorded host after the original process has exited or the OS shows its PID has been reassigned. Discovery also waits for the recorded heartbeat lease to expire. If a legacy scan is still running or any process identity is uncertain, return its status for review before clearing a lock.

## Deploy the reviewed PR head with the task disabled

Proceed after the idle and pre-deployment database checks have passed, the pre-update evidence has been reviewed, and Windows Actions verification has passed. Enter the full reviewed SHA supplied for PR #19. This switches the installed checkout to that exact commit without changing the task or its activation files.

```powershell
. {
if ($PreDeploymentDatabaseVerified -ne $true) { throw 'Pass the database verification in this PowerShell session before deployment.' }
$ReviewedCommit = Read-Host 'Full reviewed PR #19 commit SHA'
if ($ReviewedCommit -notmatch '^[0-9a-f]{40}$' -or $ReviewedCommit -ne $ReviewedPreflightCommit) {
    throw 'Use the same reviewed commit as the preflight checks.'
}
if ((Get-ScheduledTask -TaskName $Task.TaskName -TaskPath $Task.TaskPath).State -ne 'Disabled') { throw 'Task must be disabled.' }
Assert-RolloutWorktree
$BackupHash = if (Test-Path -LiteralPath $KnownBackup) {
    $BackupItem = Get-Item -LiteralPath $KnownBackup -Force
    if ($BackupItem.PSIsContainer -or ($BackupItem.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'The allowed backup must be an ordinary file.'
    }
    (Get-FileHash -Algorithm SHA256 -LiteralPath $KnownBackup).Hash
}
$BeforeCommit = (git rev-parse HEAD).Trim()
if ($LASTEXITCODE -ne 0 -or $BeforeCommit -ne '0c3dbabf836fd595e8eccfa2cc08bde1312daf33') { throw 'Verify the installed revision.' }
$BeforeTaskXml = Export-ScheduledTask -TaskName $Task.TaskName -TaskPath $Task.TaskPath
git fetch origin refs/heads/fix-18-accepted-shopify-output
if ($LASTEXITCODE -ne 0 -or (git rev-parse FETCH_HEAD).Trim() -ne $ReviewedCommit) { throw 'Verify the reviewed PR revision.' }
git merge-base --is-ancestor $BeforeCommit $ReviewedCommit
if ($LASTEXITCODE -ne 0) { throw 'The reviewed commit must descend from the installed revision.' }
$BackupCollision = @(git ls-tree $ReviewedCommit -- $KnownBackup)
if ($LASTEXITCODE -ne 0 -or $BackupCollision.Count -gt 0) { throw 'The reviewed revision conflicts with the local backup path.' }
if ((Get-ScheduledTask -TaskName $Task.TaskName -TaskPath $Task.TaskPath).State -ne 'Disabled') { throw 'Task must be disabled.' }
Assert-WorkerIdle
git switch --detach --no-overwrite-ignore $ReviewedCommit
if ($LASTEXITCODE -ne 0) { throw 'Checkout failed.' }
Assert-RolloutWorktree
if ($BackupHash -and (Get-FileHash -Algorithm SHA256 -LiteralPath $KnownBackup).Hash -cne $BackupHash) {
    throw 'The original backup hash must match before continuing.'
}
npm.cmd ci
if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed.' }
npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw 'Build failed.' }
node.exe --disable-warning=ExperimentalWarning --input-type=module -e "import { processLockToken, lockOwnerStatus } from './dist/src/process-identity.js'; const owner = lockOwnerStatus(processLockToken()); console.log(JSON.stringify({pid:process.pid,owner})); if (owner !== 'active') process.exitCode=1;"
if ($LASTEXITCODE -ne 0) { throw 'Windows worker process identity could not be verified.' }

$Readiness = & powershell.exe -NoProfile -File .\scripts\invoke-production-cycle.ps1 -PhaseC -ActivationFile $Activation -VerifyReadiness
if ($LASTEXITCODE -ne 0) { throw 'Production readiness failed. Inspect the cycle log and review the durability migration section below if applicable.' }
$Report = $Readiness | Out-String | ConvertFrom-Json
$Report | Select-Object ready, mode, executionAuthorized, policyIssue, blockers
$Report.templates | Select-Object templateId, garment, approvedRetail, blockers
if (!$Report.ready -or @($Report.templates).Count -ne 6) { throw 'All six approved templates must be ready.' }
if ((Export-ScheduledTask -TaskName $Task.TaskName -TaskPath $Task.TaskPath) -cne $BeforeTaskXml) { throw 'Task configuration changed.' }
git rev-parse HEAD
Get-ScheduledTask -TaskName $Task.TaskName -TaskPath $Task.TaskPath | Select-Object TaskName, State
}
```

Repeat the database checks and return the deployed SHA, readiness and template results, process identity check, and task state for review. Keep a copy of the now-verified deployment time.

## Migrate the legacy pipeline schema and reestablish durability

Use this procedure if readiness reports `MOCKUPIFY_DURABLE_STORAGE_REQUIRED` and durability status reports an unsupported schema on the legacy pipeline ledger. The additive change is the STRICT `production_pipeline_recovery` table with `token TEXT PRIMARY KEY`, `recovered_at INTEGER NOT NULL`, `reason TEXT NOT NULL`, and nullable `operator_evidence TEXT`. The validator expects `user_version=0` and `application_id=0`. SQLite updates its internal `schema_version` when the table is created, so the old durability receipt can no longer admit the database.

Build the reviewed PR #19 revision that includes `mockupify-durability-migrate` in the existing checkout. Keep the task disabled and use the same Windows PowerShell session and task principal as the rollout. The command requires the exact legacy schema and an unowned pipeline. It holds a SQLite write reservation while it creates a new pre-migration backup including committed WAL data. It reopens that backup and checks its schema, integrity and foreign keys before adding the missing table in place. It reports the backup path and SHA-256. Retain the backup and hash with the rollout evidence. An already migrated database returns `migrated: false` after schema and integrity validation.

```powershell
. {
Assert-WorkerIdle
$CurrentTask = Get-ScheduledTask -TaskName $Task.TaskName -TaskPath $Task.TaskPath
if ($CurrentTask.State -ne 'Disabled' -or $CurrentTask.Settings.Enabled) {
    throw 'The production task must be disabled.'
}
$Settings = Get-Content -LiteralPath $Activation -Raw | ConvertFrom-Json
if (-not $Settings.database -or -not $Settings.durabilityBackupDirectory) {
    throw 'The existing worker database and authorized backup directory must be configured.'
}
$env:TEES4_DATABASE = $Settings.database
$BackupDirectory = $Settings.durabilityBackupDirectory
node.exe .\dist\src\cli.js mockupify-durability-migrate $BackupDirectory
if ($LASTEXITCODE -ne 0) { throw 'Migration refused. Review the reported blocker.' }

node.exe .\dist\src\cli.js mockupify-durability-verify $BackupDirectory
if ($LASTEXITCODE -ne 0) { throw 'Durability verification failed.' }
$DurabilityJson = node.exe .\dist\src\cli.js mockupify-durability-status
if ($LASTEXITCODE -ne 0) { throw 'Durability status could not be read.' }
$Durability = ($DurabilityJson | Out-String) | ConvertFrom-Json
if ($Durability.admitted -ne $true) { throw "Durability admission blocked. $($Durability.reason)" }
$Durability | Select-Object admitted, expiresAt, backupPath, recoveryPath

$Readiness = & powershell.exe -NoProfile -File .\scripts\invoke-production-cycle.ps1 -PhaseC -ActivationFile $Activation -VerifyReadiness
if ($LASTEXITCODE -ne 0) { throw 'Production readiness failed. Inspect the cycle log.' }
$Report = $Readiness | Out-String | ConvertFrom-Json
$Report | Select-Object ready, mode, executionAuthorized, policyIssue, blockers
$Report.templates | Select-Object templateId, garment, approvedRetail, blockers
if ($Report.ready -ne $true -or @($Report.templates).Count -ne 6) {
    throw 'All six approved templates must be ready.'
}
Get-ScheduledTask -TaskName $Task.TaskName -TaskPath $Task.TaskPath | Select-Object TaskName, State
}
```

The durability rehearsal uses the same authorized backup directory and creates its own backup and crash-recovery artifacts. If rehearsal fails after migration, fix the reported blocker and retry verification against the same directory. Keep the migration backup for review. Once readiness passes, rerun Section 2 and compare the existing journal, event and artwork counts with the pre-migration results.

## Verify one eligible Shopify creation

After reviewing the deployed state and confirming the owner has authorized a supervised production cycle, run one invocation as the existing task principal inside the 10:00 PM–4:15 PM America/Chicago operating window. The two-minute request reserve and configured export margin still apply. Keep the scheduled task disabled. Use the same command for each supervised invocation while the same product moves through its durable stages.

```powershell
. {
if ($PreDeploymentDatabaseVerified -ne $true) { throw 'Pass the database verification before a supervised cycle.' }
Assert-WorkerIdle
if ((Get-ScheduledTask -TaskName $Task.TaskName -TaskPath $Task.TaskPath).State -ne 'Disabled') { throw 'Task must be disabled.' }
. .\scripts\production-task-triggers.ps1
if (!(Test-Tees4UnattendedWindow)) { throw 'Wait for the production window.' }

$Log = Join-Path $env:LOCALAPPDATA ('Tees4-Production-Worker\logs\cycle-' + (Get-Date -Format 'yyyy-MM-dd') + '.log')
$PreviousLines = if (Test-Path -LiteralPath $Log) { @(Get-Content -LiteralPath $Log).Count } else { 0 }
& powershell.exe -NoProfile -File .\scripts\invoke-production-cycle.ps1 -PhaseC -ActivationFile $Activation -Execute
$CycleExit = $LASTEXITCODE
$CycleLines = @(Get-Content -LiteralPath $Log | Select-Object -Skip $PreviousLines)
$CycleLines | Select-Object -Last 15
if ($CycleExit -ne 0) { throw "Cycle exited with code $CycleExit. Review the log before another invocation." }
$First = [Array]::IndexOf($CycleLines, '{')
$Last = [Array]::LastIndexOf($CycleLines, '}')
if ($First -ge 0 -and $Last -gt $First) {
    $CycleReport = ($CycleLines[$First..$Last] -join "`n") | ConvertFrom-Json
    $CycleReport | Select-Object outcome, summary
    $CycleReport.metrics | ConvertTo-Json -Depth 6
    $CycleReport.results | Where-Object { $_.exportId } | Select-Object sku, state, issue, exportId, productGid, productUrl
} else {
    $CycleLines | Select-String 'CYCLE_SKIPPED|CYCLE_DEFERRED|PRODUCTION_WINDOW'
}
}
```

Stop the supervised sequence when the current cycle reports a product in `metrics.shopifyVerifiedProducts` whose export ID was first acknowledged during this supervised sequence. Return its Product SKU, Mockupify export ID, Shopify Product GID and admin URL from the current report. Show the same ID in a fresh read from the authenticated Shopify API.

```powershell
$ProductGid = Read-Host 'Shopify Product GID from the current verified cycle'
if ($ProductGid -notmatch '^gid://shopify/Product/[1-9][0-9]*$') { throw 'Expected an exact Shopify Product GID.' }
$ShopJson = & node.exe --disable-warning=ExperimentalWarning .\dist\src\cli.js shopify-auth
if ($LASTEXITCODE -ne 0) { throw 'Shopify shop verification failed.' }
$Shop = $ShopJson | Out-String | ConvertFrom-Json
if ($Shop.domain -ne $Policy.shopDomain -or $Shop.id -ne $Policy.shopId) { throw 'Shopify shop identity differs from the approved policy.' }
$ProductJson = & node.exe --disable-warning=ExperimentalWarning .\dist\src\cli.js shopify-product $ProductGid
if ($LASTEXITCODE -ne 0) { throw 'Shopify Product readback failed.' }
$Product = $ProductJson | Out-String | ConvertFrom-Json
if ($Product.id -ne $ProductGid) { throw 'Shopify Product ID mismatch.' }
$Product | Select-Object id, title, handle, status, createdAt
"https://$($Shop.domain)/admin/products/$(($Product.id -split '/')[-1])"
Get-ScheduledTask -TaskName $Task.TaskName -TaskPath $Task.TaskPath | Select-Object TaskName, State
```

An acknowledged export has an export ID while Shopify readback may still be pending. `SHOPIFY_PRODUCT_VERIFIED` confirms the actual Shopify product, and `SHOPIFY_COMPLETION_VERIFIED` also confirms the final SKU stage. Retain holds and existing journals for review. In particular, treat uncertain dispatches as reconciliation work, and use the existing approved evidence path for uncertain batch creation or artwork uploads.
