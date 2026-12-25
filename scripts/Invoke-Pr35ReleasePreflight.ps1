[CmdletBinding()]
param(
    [Parameter(Mandatory)][switch]$RunAuthorizedPreflight,
    [Parameter(Mandatory)][ValidateNotNullOrEmpty()][string]$AuthorizationReference,
    [Parameter(Mandatory)][ValidateNotNullOrEmpty()][string]$CandidateRoot,
    [Parameter(Mandatory)][ValidateNotNullOrEmpty()][string]$ProviderEvidence,
    [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$ProviderEvidenceSha256,
    [Parameter(Mandatory)][ValidateNotNullOrEmpty()][string]$ReportDirectory,
    [ValidateNotNullOrEmpty()][string]$RollbackRoot,
    [string]$ReviewedUnrelatedProcesses,
    [ValidateRange(1, 2147483647)][int]$InvokingShellId,
    [switch]$CreateBackups
)

$ErrorActionPreference = 'Stop'
$release = '87b4f1a337d9bb74b9b5905eb5bdb36c80dfe800'
$rollback = 'fd36bc787430ac356de261b524ac390668c1505a'
$artworkRevision = '1d37c66c18774bdb58e640281462abbaf40eec1b'
$repo = Split-Path -Parent $PSScriptRoot
$base = 'C:\Users\austi\AppData\Local\Tees4-Production-Worker'
$worker = Join-Path $base 'shopify-pilot-50d6363'
$artwork = 'C:\Users\austi\tees4-production-pr19-staging'
$activation = Join-Path $base 'phase-c-isolated-discovery\continuous-phase-c-activation.json'
$profilePath = Join-Path $base 'artwork-scheduler\profile.clixml'
$manifest = Join-Path $repo 'config/pr35-release/runtime-dist-win-node24.json'
$rollbackManifest = Join-Path $repo 'config/pr35-release/pr29-rollback-dist.json'
$artworkManifest = Join-Path $repo 'config/pr35-release/pr30-installed-artwork-dist.json'
$releaseNodeProbe = Join-Path $PSScriptRoot 'pr35-release-preflight.mjs'
$taskPins = Get-Content -LiteralPath (Join-Path $repo 'config/pr35-release/task-registration-sha256.json') -Raw | ConvertFrom-Json
$taskNames = @('Tees4 Production Worker', 'Tees4 Production Artwork', 'Tees4 Production Artwork - Dry Run')
$launchers = @('invoke-production-cycle.ps1', 'production-worker-cycle.mjs')
$report = [ordered]@{
    schema=1; target=$release; rollback=$rollback; startedUtc=[DateTime]::UtcNow.ToString('o')
    authorizationReference=$AuthorizationReference; backupRequested=[bool]$CreateBackups
    operation='read-only preflight and optionally authorized SQLite backup'; checks=[ordered]@{}
}
$files = $null
$backupDirectory = $null
$reportPath = $null
$temp = $null

function Assert-ReleaseGate([bool]$Passed, [string]$Code) {
    if (!$Passed) { throw $Code }
}

function Invoke-ReleaseCheck([string]$Name, [scriptblock]$Check) {
    try {
        $result = & $Check
        $passed = $true
        if ($result -is [System.Collections.IDictionary] -and $result.Contains('ok')) { $passed = $result['ok'] -eq $true }
        elseif ($null -ne $result -and $null -ne $result.PSObject.Properties['ok']) { $passed = $result.ok -eq $true }
        $report.checks[$Name] = [ordered]@{ok=$passed; result=$result}
    } catch {
        $report.checks[$Name] = [ordered]@{ok=$false; error=$_.Exception.Message}
    }
}

function Assert-IsolatedDirectory([string]$Path) {
    Assert-ReleaseGate ([IO.Path]::IsPathRooted($Path)) 'ABSOLUTE_ISOLATED_DIRECTORY_REQUIRED'
    $item = Get-Item -LiteralPath $Path -Force
    Assert-ReleaseGate ($item.PSIsContainer -and !($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) 'ISOLATED_DIRECTORY_REQUIRED'
    $resolved = $item.FullName.TrimEnd('\')
    foreach ($protected in @($base, $artwork)) {
        Assert-ReleaseGate ($resolved -ine $protected -and !$resolved.StartsWith($protected + '\', [StringComparison]::OrdinalIgnoreCase)) 'OUTPUT_OR_BUILD_INSIDE_PRODUCTION'
    }
    $resolved
}

function Get-ReleaseHash([string]$Value) {
    $hash = [Security.Cryptography.SHA256]::Create()
    try { ([BitConverter]::ToString($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($Value)))).Replace('-', '').ToLowerInvariant() }
    finally { $hash.Dispose() }
}

function Invoke-ReleaseGit([string]$Tree, [string[]]$GitArguments) {
    $gitTree = $Tree.Replace('\', '/')
    $result = & git.exe --no-optional-locks -c "safe.directory=$gitTree" -C $Tree @GitArguments
    Assert-ReleaseGate ($LASTEXITCODE -eq 0) ('GIT_EVIDENCE_UNAVAILABLE: ' + $GitArguments[0])
    $result
}

function Invoke-ReleaseNode([string[]]$ArgumentsList) {
    $raw = & $script:node --disable-warning=ExperimentalWarning $script:releaseNodeProbe @ArgumentsList
    $exitCode = $LASTEXITCODE
    $value = ($raw | Out-String) | ConvertFrom-Json
    if ($exitCode -ne 0) { throw ('RELEASE_PROBE_FAILED: ' + $value.error) }
    $value
}

function Invoke-ReleaseBackupAndRestore([string]$DatabaseInputs, [string]$Destination, [string]$ArtworkWorker, [scriptblock]$AfterRestore) {
    Assert-ReleaseGate (!(Test-Path -LiteralPath $Destination)) 'NEW_BACKUP_DIRECTORY_REQUIRED'
    $nodeArguments = @('backup-and-restore', $DatabaseInputs, $Destination)
    if ($ArtworkWorker) { $nodeArguments += $ArtworkWorker }
    $nodeArguments += '--require-6240'
    try {
        # Run both stages in one Node process so SQLite data_version is comparable.
        $result = Invoke-ReleaseNode $nodeArguments
        Assert-ReleaseGate ($result.ok -and @($result.receipts).Count -eq 5) 'FIVE_CONSISTENT_BACKUPS_REQUIRED'
        Assert-ReleaseGate ($result.operation -ceq 'backup-and-restore' -and
            $result.restore.ok -and $result.restore.restoredFiles -eq 5) 'DISPOSABLE_RESTORE_FAILED'
        $null = & $AfterRestore
        Assert-ReleaseGate (!(Test-Path -LiteralPath (Join-Path $Destination 'NOT-VERIFIED.txt'))) 'BACKUP_SET_NOT_VERIFIED'
        $receipt = [ordered]@{schema=1; revision=$release; verifiedUtc=[DateTime]::UtcNow.ToString('o'); receipts=@($result.receipts); restore=$result.restore}
        $receipt | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $Destination 'backup-receipts.json') -Encoding UTF8
        [ordered]@{ok=$true; destination=$Destination; verified=$receipt}
    } catch {
        if (Test-Path -LiteralPath $Destination -PathType Container) {
            'Preflight did not verify this backup set. Do not use.' | Set-Content -LiteralPath (Join-Path $Destination 'NOT-VERIFIED.txt') -Encoding UTF8
        }
        throw
    }
}

function Read-ReleaseTasks {
    foreach ($name in $taskNames) {
        $task = Get-ScheduledTask -TaskName $name -TaskPath '\'
        $info = Get-ScheduledTaskInfo -TaskName $name -TaskPath '\'
        [xml]$xml = Export-ScheduledTask -TaskName $name -TaskPath '\'
        $hash = Get-ReleaseHash $xml.DocumentElement.OuterXml
        $expectation = $taskPins.PSObject.Properties[$name].Value
        $intervals = @($task.Triggers | ForEach-Object { $_.Repetition.Interval } | Where-Object { $_ })
        $live = $name -notlike '*Dry Run'
        $principal = $task.Principal.UserId
        $lastRun = if ($info.LastRunTime -is [datetime]) { $info.LastRunTime.ToString('o') } else { $null }
        # A registered manual-only task has no NextRunTime. Live tasks still
        # require the scheduler to return a real next run.
        $nextRun = if ($info.NextRunTime -is [datetime]) { $info.NextRunTime.ToString('o') } else { $null }
        $validNextRun = if ($live) {
            $null -ne $nextRun -and $info.NextRunTime.Year -gt 2000
        } else {
            $null -eq $info.NextRunTime -or $null -ne $nextRun
        }
        [ordered]@{
            name=$name; state=[string]$task.State; enabled=$task.Settings.Enabled
            registrationSha256=$hash; registrationMatches=$hash -ceq $expectation
            principal=$principal; executable=$task.Actions[0].Execute
            workingDirectory=$task.Actions[0].WorkingDirectory; interval=@($intervals)
            lastRun=$lastRun; nextRun=$nextRun; exitCode=$info.LastTaskResult
            ok=$hash -ceq $expectation -and $task.Settings.Enabled -eq $true -and $task.State -eq 'Ready' -and
                ![string]::IsNullOrWhiteSpace($principal) -and $null -ne $lastRun -and $validNextRun -and
                @($task.Actions).Count -eq 1 -and (!$live -or ($intervals.Count -eq 1 -and $intervals[0] -eq 'PT15M' -and
                $task.Settings.MultipleInstances -eq 'IgnoreNew'))
        }
    }
}

function Test-ReleaseInvokingShell($Caller, $Preflight, [int]$ExpectedId) {
    $windowsPowerShell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    if ($null -eq $Caller -or $null -eq $Preflight -or $Caller.ProcessId -ne $ExpectedId -or
        $Preflight.ParentProcessId -ne $ExpectedId -or $Caller.CreatedUtc -ge $Preflight.CreatedUtc -or
        !$Caller.OwnerSid -or $Caller.OwnerSid -cne $Preflight.OwnerSid -or $Caller.SessionId -le 0 -or
        $Caller.SessionId -ne $Preflight.SessionId -or !$Caller.Elevated -or !$Preflight.Elevated -or
        $Caller.IntegrityLevel -ne 12288 -or $Preflight.IntegrityLevel -ne 12288 -or
        $Caller.ExecutablePath -ine $windowsPowerShell -or (Test-ProductionWorkerIdentity $Caller)) { return $false }
    # Only a directly invoked interactive Windows PowerShell is exempt. Script,
    # command and encoded-command hosts still require the ordinary review.
    if ($Caller.CommandLine -notmatch '^(?:"(?<image>[^"]+)"|(?<image>[^\s"]+))(?:[ \t]+-(?:NoLogo|NoProfile))*[ \t]*$') { return $false }
    $image = $Matches['image']
    $image -in @('powershell', 'powershell.exe', $windowsPowerShell)
}

function Read-ReleaseProcesses {
    $reviewed = if ($ReviewedUnrelatedProcesses) { @(Get-Content -Raw -LiteralPath $ReviewedUnrelatedProcesses | ConvertFrom-Json) } else { @() }
    $caller = $null
    $preflight = $null
    $callerSeen = $false
    if ($InvokingShellId) {
        try {
            $preflight = Get-WorkerCallerIdentity -ProcessId $PID
            $candidateCaller = Get-WorkerCallerIdentity -ProcessId $InvokingShellId
            Assert-ReleaseGate (Test-ReleaseInvokingShell $candidateCaller $preflight $InvokingShellId) 'PREFLIGHT_CALLER_IDENTITY_UNVERIFIED'
            $caller = $candidateCaller
        } catch {
            [ordered]@{pid=$InvokingShellId; disposition='invoking shell identity unverified'; ok=$false}
        }
    }
    foreach ($process in @(Get-Process -Name node, powershell, pwsh, powershell_ise -ErrorAction SilentlyContinue)) {
        if ($process.Id -eq $PID) { continue }
        try {
            $identity = Get-WorkerProcessIdentity -ProcessId $process.Id
            Assert-ReleaseGate ($process.StartTime.ToUniversalTime() -eq $identity.CreatedUtc) 'PROCESS_IDENTITY_CHANGED'
            $created = $identity.CreatedUtc.ToString('o')
            $digest = Get-ReleaseHash ([string]$identity.ProcessId + '|' + $created + '|' + $identity.ExecutablePath + '|' + $identity.CommandLine)
            $production = (Test-ProductionWorkerIdentity $identity) -or
                $identity.CommandLine.IndexOf($worker, [StringComparison]::OrdinalIgnoreCase) -ge 0 -or
                $identity.CommandLine.IndexOf($artwork, [StringComparison]::OrdinalIgnoreCase) -ge 0
            $invokingShell = $false
            if ($caller -and $identity.ProcessId -eq $caller.ProcessId) {
                $callerSeen = $true
                $currentCaller = Get-WorkerCallerIdentity -ProcessId $identity.ProcessId
                Assert-ReleaseGate ((Test-SameWorkerProcess $caller $identity) -and
                    (Test-SameWorkerProcess $caller $currentCaller) -and
                    (Test-ReleaseInvokingShell $currentCaller $preflight $InvokingShellId)) 'PREFLIGHT_CALLER_IDENTITY_CHANGED'
                $invokingShell = $true
            }
            $match = @($reviewed | Where-Object { $_.pid -eq $identity.ProcessId -and $_.identitySha256 -ceq $digest -and $_.reason })
            [ordered]@{pid=$identity.ProcessId; createdUtc=$created; executable=$identity.ExecutablePath; identitySha256=$digest
                disposition=$(if ($production) {'production'} elseif ($invokingShell) {'verified invoking shell'} elseif ($match.Count -eq 1) {'reviewed unrelated'} else {'unreviewed'})
                ok=!$production -and ($invokingShell -or $match.Count -eq 1)}
        } catch {
            [ordered]@{pid=$process.Id; executable=$process.ProcessName; disposition='identity unavailable'; ok=$false}
        }
    }
    if ($caller -and !$callerSeen) {
        [ordered]@{pid=$caller.ProcessId; disposition='invoking shell disappeared during inspection'; ok=$false}
    }
}

function Assert-UnchangedTasks($Before, $After) {
    $past = $Before | ConvertTo-Json -Depth 6 -Compress
    $current = $After | ConvertTo-Json -Depth 6 -Compress
    Assert-ReleaseGate ($past -ceq $current -and @($After | Where-Object { !$_.ok }).Count -eq 0) 'TASK_STATE_OR_EXECUTION_CHANGED'
}

function Write-ReleaseReport {
    $blockers = @($report.checks.Keys | Where-Object { !$report.checks[$_].ok })
    $report.blockers = $blockers
    $report.preflightPassed = $blockers.Count -eq 0
    $report.backupsVerified = $report.checks.Contains('backupsAndRestore') -and $report.checks.backupsAndRestore.ok
    $report.canaryPreflightPassed = $report.preflightPassed -and $report.backupsVerified
    $report.finishedUtc = [DateTime]::UtcNow.ToString('o')
    $json = $report | ConvertTo-Json -Depth 14
    if ($reportPath) {
        $json | Set-Content -LiteralPath (Join-Path $reportPath 'readiness.json') -Encoding UTF8
        @(
            '# PR #35 release preflight'
            ''
            '- Target ' + $release
            '- Preflight passed ' + $report.preflightPassed
            '- Five online backups and disposable restore verified ' + $report.backupsVerified
            '- Canary preflight passed ' + $report.canaryPreflightPassed
            '- Blockers ' + ($(if ($blockers.Count) { $blockers -join ', ' } else { 'None' }))
            ''
            '| Check | Passed | Evidence or error |'
            '| --- | --- | --- |'
            foreach ($name in $report.checks.Keys) {
                $check = $report.checks[$name]
                $detail = if ($check.error) { $check.error } else { ($check.result | ConvertTo-Json -Depth 8 -Compress) }
                '| ' + $name + ' | ' + $check.ok + ' | ' + $detail.Replace('|', '\|').Replace("`r", '').Replace("`n", ' ') + ' |'
            }
        ) | Set-Content -LiteralPath (Join-Path $reportPath 'readiness.md') -Encoding UTF8
    }
    $json
}

try {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $admin = ([Security.Principal.WindowsPrincipal]::new($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    $tokenGroups = & whoami.exe /groups /fo csv /nh
    $high = $LASTEXITCODE -eq 0 -and [bool]($tokenGroups -match '"S-1-16-12288"')
    Assert-ReleaseGate ($RunAuthorizedPreflight -and $AuthorizationReference.Trim() -and $identity.Name -ieq 'PRINTHOST\austi' -and $admin -and $high) 'ELEVATED_PRINTHOST_AUSTI_AUTHORIZATION_REQUIRED'
    $report.checks.elevation = [ordered]@{ok=$true; result=[ordered]@{account=$identity.Name; administrator=$admin; integrity='S-1-16-12288'}}
    $output = Assert-IsolatedDirectory $ReportDirectory
    $reportPath = Join-Path $output ('pr35-preflight-' + [guid]::NewGuid().ToString('N'))
    [void](New-Item -ItemType Directory -Path $reportPath)
    Assert-ReleaseGate (![string]::IsNullOrWhiteSpace($RollbackRoot)) 'PR29_ROLLBACK_ROOT_REQUIRED'
    $candidate = Assert-IsolatedDirectory $CandidateRoot
    $rollbackCopy = Assert-IsolatedDirectory $RollbackRoot
    . (Join-Path $PSScriptRoot 'production-task-triggers.ps1')
    Assert-ReleaseGate (Test-Tees4UnattendedWindow) 'PROTECTED_OPERATING_WINDOW'
    . (Join-Path $PSScriptRoot 'production-worker-idle.ps1')
    Invoke-ReleaseCheck 'tasks' {
        $tasks = @(Read-ReleaseTasks)
        [ordered]@{ok=@($tasks | Where-Object { !$_.ok }).Count -eq 0; items=$tasks}
    }
    Invoke-ReleaseCheck 'processes' {
        $processes = @(Read-ReleaseProcesses)
        [ordered]@{ok=@($processes | Where-Object { !$_.ok }).Count -eq 0; items=$processes}
    }
    Invoke-ReleaseCheck 'config' {
        $script:cfg = Get-Content -LiteralPath $activation -Raw | ConvertFrom-Json
        $profile = Import-Clixml -LiteralPath $profilePath
        Assert-ReleaseGate ($profile.UserSid -eq $identity.User.Value -and $profile.Environment['TEES4_ARTWORK_AUTH_MODE'] -ceq 'workload') 'SCHEDULED_WORKLOAD_PROFILE_CHANGED'
        $script:node = (Get-Item -LiteralPath $profile.Node).FullName
        $version = & $script:node --version
        Assert-ReleaseGate ($LASTEXITCODE -eq 0 -and $version -match '^v24\.') 'NODE24_REQUIRED'
        $script:credentials = $profile.Environment['GOOGLE_APPLICATION_CREDENTIALS']
        $script:shopId = (Get-Content -Raw -LiteralPath $script:cfg.policyFile | ConvertFrom-Json).shopId
        Assert-ReleaseGate ($script:shopId -match '^gid://shopify/Shop/[1-9][0-9]*$') 'APPROVED_SHOP_ID_REQUIRED'
        Assert-ReleaseGate ($script:cfg.exportMarginMinutes -eq 60 -and $script:cfg.masterInputCompletionWriteEnabled -eq $true) 'APPROVED_MARGIN_OR_COMPLETION_CHANGED'
        Assert-ReleaseGate (Test-Tees4UnattendedWindow) 'PROTECTED_OPERATING_WINDOW'
        foreach ($scope in @('Process','User','Machine')) {
            foreach ($flag in @('TEES4_SPREADSHEET_FIRST_QUEUE','TEES4_PHASE_C_BOUNDED_PROGRESSION','TEES4_SHARED_ARTWORK_EXPORT')) {
                $setting = [Environment]::GetEnvironmentVariable($flag, $scope)
                Assert-ReleaseGate ((!$setting -or $setting -ceq 'false') -and
                    (!$profile.Environment.Contains($flag) -or $profile.Environment[$flag] -ceq 'false')) ('FEATURE_FLAG_NOT_OFF: ' + $flag)
            }
        }
        Assert-ReleaseGate ($script:cfg.artworkJournal -ieq $profile.Environment['TEES4_ARTWORK_UPLOAD_JOURNAL']) 'ARTWORK_JOURNAL_PATH_CHANGED'
        $script:files = [ordered]@{
            worker=$script:cfg.database; workerQueue=$script:cfg.queueDatabase; artworkJournal=$script:cfg.artworkJournal
            sheetCheckpoint=$script:cfg.queueDatabase + '.sheet-checkpoint.sqlite'
            shopifyIdentity=$script:cfg.queueDatabase + '.shopify-identity.sqlite'
        }
        foreach ($pair in @(@('artworkWorker','TEES4_DATABASE','worker'), @('artworkQueue','TEES4_PRODUCTION_QUEUE_DATABASE','workerQueue'))) {
            $path = $profile.Environment[$pair[1]]
            Assert-ReleaseGate (![string]::IsNullOrWhiteSpace($path)) ('ARTWORK_DATABASE_NOT_CONFIGURED: ' + $pair[0])
            if ([IO.Path]::GetFullPath($path) -ine [IO.Path]::GetFullPath($script:files[$pair[2]])) { $script:files[$pair[0]] = $path }
        }
        $script:temp = Join-Path ([IO.Path]::GetTempPath()) ('tees4-pr35-inputs-' + [guid]::NewGuid().ToString('N'))
        [void](New-Item -ItemType Directory -Path $script:temp)
        $script:databaseInputs = Join-Path $script:temp 'inputs.json'
        $script:files | ConvertTo-Json | Set-Content -LiteralPath $script:databaseInputs -Encoding UTF8
        [ordered]@{nodeVersion=$version; exportMarginMinutes=60; boundedProgression=$false; spreadsheetFirst=$false}
    }
    Invoke-ReleaseCheck 'installedAndRollback' {
        Assert-ReleaseGate ((Invoke-ReleaseGit $worker @('rev-parse','HEAD')) -ceq $rollback) 'PR29_INSTALLED_WORKER_REVISION_CHANGED'
        Assert-ReleaseGate ((Invoke-ReleaseGit $artwork @('rev-parse','HEAD')) -ceq $artworkRevision) 'PR30_INSTALLED_ARTWORK_REVISION_CHANGED'
        Assert-ReleaseGate (@(Invoke-ReleaseGit $worker @('status','--porcelain','--untracked-files=no')).Count -eq 0 -and
            @(Invoke-ReleaseGit $artwork @('status','--porcelain','--untracked-files=no')).Count -eq 0) 'INSTALLED_TRACKED_SOURCE_CHANGED'
        $images = @((Invoke-ReleaseNode @('manifest',(Join-Path $worker 'dist'),$rollbackManifest,$rollback)),
            (Invoke-ReleaseNode @('manifest',(Join-Path $rollbackCopy 'dist'),$rollbackManifest,$rollback)))
        $hashes = foreach ($name in $launchers) {
            $relative = 'scripts/' + $name
            $installed = Join-Path $worker $relative
            $expected = Invoke-ReleaseGit $worker @('rev-parse',($rollback + ':' + $relative))
            $blob = Invoke-ReleaseGit $worker @('hash-object','--path',$relative,$installed)
            $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $installed).Hash
            Assert-ReleaseGate ($blob -ceq $expected -and $hash -ceq (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $rollbackCopy ('launchers/' + $name))).Hash) ('PR29_LAUNCHER_MISMATCH: ' + $name)
            [ordered]@{name=$name; sha256=$hash}
        }
        [ordered]@{ok=@($images | Where-Object { !$_.ok }).Count -eq 0; worker=$rollback; artwork=$artworkRevision; builds=$images; launcherHashes=@($hashes)}
    }
    Invoke-ReleaseCheck 'candidateBuild' {
        Assert-ReleaseGate ((Invoke-ReleaseGit $candidate @('rev-parse','HEAD')) -ceq $release -and
            @(Invoke-ReleaseGit $candidate @('status','--porcelain','--untracked-files=all')).Count -eq 0) 'EXACT_CANDIDATE_CHECKOUT_REQUIRED'
        Invoke-ReleaseNode @('manifest',(Join-Path $candidate 'dist'),$manifest,$release)
    }
    Invoke-ReleaseCheck 'installedArtworkBuild' {
        Assert-ReleaseGate ((Invoke-ReleaseGit $artwork @('rev-parse','HEAD')) -ceq $artworkRevision) 'PR30_INSTALLED_ARTWORK_REVISION_CHANGED'
        Invoke-ReleaseNode @('manifest',(Join-Path $artwork 'dist'),$artworkManifest,$artworkRevision)
    }
    Invoke-ReleaseCheck 'workbookLock' {
        $lock = Invoke-ReleaseNode @('workbook',$script:credentials)
        [ordered]@{ok=$lock.state -eq 'clear'; state=$lock.state; owner=$lock.owner; metadataId=$lock.metadataId; workbookId=$lock.workbookId}
    }
    Invoke-ReleaseCheck 'providerEvidence' {
        Invoke-ReleaseNode @('provider',$ProviderEvidence,$script:shopId,$ProviderEvidenceSha256,'--require-6240')
    }
    Invoke-ReleaseCheck 'databases' { Invoke-ReleaseNode @('databases',$script:databaseInputs,'--require-6240') }

    if ($CreateBackups -and @($report.checks.Keys | Where-Object { !$report.checks[$_].ok }).Count -eq 0) {
        Invoke-ReleaseCheck 'backupsAndRestore' {
            Assert-ReleaseGate (Test-Tees4UnattendedWindow) 'PROTECTED_OPERATING_WINDOW'
            $before = @(Read-ReleaseTasks)
            Assert-UnchangedTasks $report.checks.tasks.result.items $before
            Assert-ReleaseGate (@($before | Where-Object { $_.name -notlike '*Dry Run' -and [DateTime]$_.nextRun -lt (Get-Date).AddSeconds(90) }).Count -eq 0) 'ORDINARY_TASK_IMMINENT'
            Assert-ReleaseGate (@(Read-ReleaseProcesses | Where-Object { !$_.ok }).Count -eq 0) 'PRODUCTION_PROCESS_OR_UNREVIEWED_IDENTITY'
            Assert-ReleaseGate ((Invoke-ReleaseNode @('workbook',$script:credentials)).state -ceq 'clear') 'WORKBOOK_LOCK_ACQUIRED_BY_OTHER_OWNER'
            $parent = (Get-Item -LiteralPath $script:cfg.durabilityBackupDirectory).FullName
            $bytes = ($script:files.Values | ForEach-Object { (Get-Item -LiteralPath $_).Length }) | Measure-Object -Sum
            Assert-ReleaseGate (([IO.DriveInfo]::new([IO.Path]::GetPathRoot($parent))).AvailableFreeSpace -ge (2 * $bytes.Sum)) 'BACKUP_DISK_SPACE_INSUFFICIENT'
            $script:backupDirectory = Join-Path $parent ('pr35-preflight-' + [guid]::NewGuid().ToString('N'))
            Invoke-ReleaseBackupAndRestore -DatabaseInputs $script:databaseInputs -Destination $script:backupDirectory `
                -ArtworkWorker $script:files['artworkWorker'] -AfterRestore {
                    Assert-UnchangedTasks $before @(Read-ReleaseTasks)
                    Assert-ReleaseGate (@(Read-ReleaseProcesses | Where-Object { !$_.ok }).Count -eq 0) 'PRODUCTION_PROCESS_OR_UNREVIEWED_IDENTITY'
                    Assert-ReleaseGate ((Invoke-ReleaseNode @('workbook',$script:credentials)).state -ceq 'clear' -and (Test-Tees4UnattendedWindow)) 'BACKUP_FENCE_OR_WINDOW_CHANGED'
                    $null = Invoke-ReleaseNode @('provider',$ProviderEvidence,$script:shopId,$ProviderEvidenceSha256,'--require-6240')
                }
        }
    }
} catch {
    $report.checks.preflightSetup = [ordered]@{ok=$false; error=$_.Exception.Message}
} finally {
    if ($script:temp -and (Test-Path -LiteralPath $script:temp -PathType Container)) {
        $file = Join-Path $script:temp 'inputs.json'
        if (Test-Path -LiteralPath $file -PathType Leaf) { Remove-Item -LiteralPath $file -ErrorAction SilentlyContinue }
        Remove-Item -LiteralPath $script:temp -ErrorAction SilentlyContinue
    }
    Write-ReleaseReport
}
if (!$report.preflightPassed -or ($CreateBackups -and !$report.backupsVerified)) { exit 1 }
