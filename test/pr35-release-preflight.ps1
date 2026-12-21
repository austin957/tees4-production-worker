$ErrorActionPreference = 'Stop'
$script = Join-Path (Split-Path -Parent $PSScriptRoot) 'scripts/Invoke-Pr35ReleasePreflight.ps1'
$tokens = $null
$parseErrors = $null
$syntax = [Management.Automation.Language.Parser]::ParseFile($script, [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count) { throw ($parseErrors -join '; ') }

# The false authorization switch exits before the dispatcher reads production or creates reports.
$output = Join-Path ([IO.Path]::GetTempPath()) ('tees4-preflight-no-access-' + [guid]::NewGuid().ToString('N'))
$quotedScript = $script.Replace("'", "''")
$quotedOutput = $output.Replace("'", "''")
$command = "`$ProgressPreference = 'SilentlyContinue'; & '$quotedScript' -RunAuthorizedPreflight:`$false -AuthorizationReference 'fixture' -CandidateRoot '$quotedOutput' -ProviderEvidence '$quotedOutput' -ProviderEvidenceSha256 $('0' * 64) -ReportDirectory '$quotedOutput' -CreateBackups"
$encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command))
$result = & (Join-Path $PSHOME 'powershell.exe') -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand $encoded
if ($LASTEXITCODE -eq 0 -or (Test-Path -LiteralPath $output)) { throw 'Authorization rejection did not fail closed.' }
$report = ($result | Out-String) | ConvertFrom-Json
if ($report.preflightPassed -or $report.backupsVerified -or $report.checks.preflightSetup.error -cne 'ELEVATED_PRINTHOST_AUSTI_AUTHORIZATION_REQUIRED') {
    throw 'Authorization rejection produced an unexpected readiness report.'
}
'PR #35 elevated preflight rejected an unauthorized backup request without opening production.'

# Exercise the same JSON and Markdown writer with a synthetic report.
$writer = $syntax.Find({ param($ast)
    $ast -is [Management.Automation.Language.FunctionDefinitionAst] -and $ast.Name -eq 'Write-ReleaseReport'
}, $true)
if (!$writer) { throw 'The readiness report writer is missing.' }
. ([scriptblock]::Create($writer.Extent.Text))
$release = 'fixture'
$reportPath = $output
[void](New-Item -ItemType Directory -Path $output)
try {
    $report = [ordered]@{checks=[ordered]@{tasks=[ordered]@{ok=$true; result='fixture'}}}
    $null = Write-ReleaseReport
    $json = Get-Content -LiteralPath (Join-Path $output 'readiness.json') -Raw | ConvertFrom-Json
    $markdown = Get-Content -LiteralPath (Join-Path $output 'readiness.md') -Raw
    if (!$json.preflightPassed -or $json.canaryPreflightPassed -or $markdown -notmatch '\| tasks \| True \|') {
        throw 'Readiness report does not distinguish inspection from the completed backup gate.'
    }
} finally {
    Remove-Item -LiteralPath (Join-Path $output 'readiness.json'), (Join-Path $output 'readiness.md') -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $output
}
'PR #35 readiness report rendered from disposable evidence.'

& {
    foreach ($name in @('Get-ReleaseHash','Read-ReleaseTasks')) {
        $definition = $syntax.Find({ param($ast)
            $ast -is [Management.Automation.Language.FunctionDefinitionAst] -and $ast.Name -eq $name
        }, $true)
        if (!$definition) { throw ('Missing production task-reader function ' + $name) }
        . ([scriptblock]::Create($definition.Extent.Text))
    }
    $taskNames = @('Tees4 Production Worker','Tees4 Production Artwork','Tees4 Production Artwork - Dry Run')
    $taskXml = '<Task><Principals><Principal id="Worker" /></Principals></Task>'
    $taskPins = [pscustomobject]@{}
    $tasks = @{}
    $runs = @{}
    foreach ($name in $taskNames) {
        $null = Add-Member -InputObject $taskPins -NotePropertyName $name -NotePropertyValue (Get-ReleaseHash $taskXml)
        $tasks[$name] = @{
            State='Ready'; Settings=@{Enabled=$true;MultipleInstances='IgnoreNew'}
            Principal=@{UserId='PRINTHOST\austi'}; Actions=@(@{Execute='powershell.exe';WorkingDirectory='C:\fixture'})
            Triggers=@(@{Repetition=@{Interval='PT15M'}})
        }
        $runs[$name] = @{LastRunTime=[datetime]'2026-12-21T13:00:00';NextRunTime=[datetime]'2026-12-21T13:15:00';LastTaskResult=0}
    }
    $runs[$taskNames[2]].NextRunTime = $null
    $tasks[$taskNames[2]].Triggers = @()
    function Get-ScheduledTask($TaskName,$TaskPath) { $tasks[$TaskName] }
    function Get-ScheduledTaskInfo($TaskName,$TaskPath) { $runs[$TaskName] }
    function Export-ScheduledTask($TaskName,$TaskPath) { $taskXml }
    $results = @(Read-ReleaseTasks)
    if (@($results | Where-Object { !$_.ok }).Count -or $null -ne $results[2].nextRun) {
        throw 'The registered manual-only Artwork task must accept a null next run.'
    }
    $runs[$taskNames[0]].NextRunTime = $null
    $runs[$taskNames[1]].NextRunTime = 'unverified'
    $results = @(Read-ReleaseTasks)
    if ($results[0].ok -or $results[1].ok -or !$results[2].ok) {
        throw 'Both live tasks must have valid next execution times.'
    }
    $runs[$taskNames[0]].NextRunTime = [datetime]'2026-12-21T13:15:00'
    $runs[$taskNames[1]].NextRunTime = [datetime]'2026-12-21T13:17:21'
    $tasks[$taskNames[0]].Principal.UserId = $null
    $tasks[$taskNames[1]].Triggers[0].Repetition.Interval = 'PT5M'
    $taskPins.PSObject.Properties[$taskNames[2]].Value = 'wrong-hash'
    if (@(Read-ReleaseTasks | Where-Object { $_.ok }).Count) {
        throw 'An invalid principal, cadence, or registration hash passed.'
    }
    $tasks[$taskNames[0]].Principal.UserId = 'PRINTHOST\austi'
    $tasks[$taskNames[0]].Settings.Enabled = $false
    if (@(Read-ReleaseTasks)[0].ok) { throw 'A disabled production task passed.' }
}
'PR #35 verifies the manual-only task with a null next run and fails closed for live task drift.'

$helper = Join-Path (Split-Path -Parent $script) 'production-worker-idle.ps1'
. $helper
$classifier = $syntax.Find({ param($ast)
    $ast -is [Management.Automation.Language.FunctionDefinitionAst] -and $ast.Name -eq 'Test-ReleaseInvokingShell'
}, $true)
if (!$classifier) { throw 'The invoking shell classifier is missing.' }
. ([scriptblock]::Create($classifier.Extent.Text))

$image = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$caller = @{
    ProcessId=200; CreatedUtc=[DateTime]::UtcNow.AddMinutes(-1); ExecutablePath=$image
    CommandLine=('"'+$image+'" -NoLogo -NoProfile'); OwnerSid='S-1-5-21-1-2-3-456'
    Elevated=$true; SessionId=2; IntegrityLevel=12288
}
$child = @{
    ProcessId=201; ParentProcessId=200; CreatedUtc=[DateTime]::UtcNow; OwnerSid=$caller.OwnerSid
    Elevated=$true; SessionId=2; IntegrityLevel=12288
}
if (!(Test-ReleaseInvokingShell $caller $child 200)) { throw 'An authenticated interactive parent was rejected.' }
if (Test-ReleaseInvokingShell $caller $child 203) { throw 'A different supplied PID was accepted.' }
foreach ($change in @(
    @{CommandLine='powershell.exe -File invoke-production-artwork.ps1'},
    @{CommandLine='powershell.exe -File unrelated.ps1'},
    @{CommandLine='powershell.exe -EncodedCommand abc'},
    @{CommandLine='powershell.exe -Command whoami'},
    @{CommandLine='powershell.exe -NoProfile -ExecutionPolicy Bypass -File Run-AuthorizedPr35FinalBackups.ps1'},
    @{CreatedUtc=$child.CreatedUtc.AddSeconds(1)},
    @{ExecutablePath='C:\fixture\powershell.exe'},
    @{SessionId=3},
    @{OwnerSid='S-1-5-21-1-2-3-457'},
    @{Elevated=$false},
    @{IntegrityLevel=8192}
)) {
    $invalid = $caller.Clone()
    foreach ($key in $change.Keys) { $invalid[$key] = $change[$key] }
    if (Test-ReleaseInvokingShell $invalid $child 200) { throw ('An unverified parent was accepted for ' + ($change.Keys -join ',')) }
}
$interactiveWithoutOptions = $caller.Clone()
$interactiveWithoutOptions.CommandLine = '"' + $image + '" '
if (!(Test-ReleaseInvokingShell $interactiveWithoutOptions $child 200)) {
    throw 'An elevated interactive PowerShell with a trailing space was rejected.'
}
$unrelatedChild = $child.Clone()
$unrelatedChild.ParentProcessId = 203
if (Test-ReleaseInvokingShell $caller $unrelatedChild 200) { throw 'A process without an OS parent relationship was accepted.' }

# A real child reads its own inherited parent PID and both process tokens. The
# assertions work for ordinary CI accounts, including hosts without elevation.
$quotedHelper = $helper.Replace("'", "''")
$command = "`$ProgressPreference = 'SilentlyContinue'; . '$quotedHelper'; `$self = Get-WorkerCallerIdentity -ProcessId `$PID; `$parent = Get-WorkerCallerIdentity -ProcessId `$self.ParentProcessId; if (`$parent.ProcessId -ne $PID -or `$parent.CreatedUtc -ge `$self.CreatedUtc -or `$parent.OwnerSid -cne `$self.OwnerSid -or `$parent.SessionId -ne `$self.SessionId -or `$parent.IntegrityLevel -ne `$self.IntegrityLevel) { exit 27 }; exit 0"
$encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command))
& (Join-Path $PSHOME 'powershell.exe') -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand $encoded
if ($LASTEXITCODE -ne 0) { throw 'The native parent or token relationship did not match the launched process.' }
'PR #35 invoking shell checks matched a real Windows parent and rejected unsafe substitutes.'

& {
    foreach ($name in @('Assert-ReleaseGate','Get-ReleaseHash','Read-ReleaseProcesses')) {
        $definition = $syntax.Find({param($ast)
            $ast -is [Management.Automation.Language.FunctionDefinitionAst] -and $ast.Name -eq $name
        }, $true)
        if (!$definition) { throw ('Missing process review function ' + $name) }
        . ([scriptblock]::Create($definition.Extent.Text))
    }
    $worker = 'C:\fixture\installed-worker'
    $artwork = 'C:\fixture\installed-artwork'
    $InvokingShellId = 0
    $id = 7891
    $identity = @{ProcessId=$id;CreatedUtc=[datetime]::UtcNow;ExecutablePath='C:\fixture\node.exe';CommandLine='node.exe other-service.mjs'}
    function Get-Process($Name,$ErrorAction) { @{Id=$id;StartTime=$identity.CreatedUtc;ProcessName='node'} }
    function Get-WorkerProcessIdentity($ProcessId) { $identity }
    $ReviewedUnrelatedProcesses = Join-Path ([IO.Path]::GetTempPath()) ('pr35-reviewed-' + [guid]::NewGuid().ToString('N') + '.json')
    function Write-FixtureProcessReceipt {
        $hash = Get-ReleaseHash ([string]$id + '|' + $identity.CreatedUtc.ToString('o') + '|' + $identity.ExecutablePath + '|' + $identity.CommandLine)
        @(@{pid=$id;identitySha256=$hash;reason='reviewed fixture'}) | ConvertTo-Json | Set-Content -LiteralPath $ReviewedUnrelatedProcesses
    }
    try {
        Write-FixtureProcessReceipt
        if (!(Read-ReleaseProcesses).ok) { throw 'The exact reviewed identity did not pass.' }
        $identity.CreatedUtc = $identity.CreatedUtc.AddSeconds(1)
        if ((Read-ReleaseProcesses).ok) { throw 'A reused PID matched an old receipt.' }
        $identity.CommandLine = 'node.exe production-worker-cycle.mjs'
        Write-FixtureProcessReceipt
        if ((Read-ReleaseProcesses).ok) { throw 'A production process was allowed by a receipt.' }
    } finally {
        Remove-Item -LiteralPath $ReviewedUnrelatedProcesses -ErrorAction SilentlyContinue
    }
}
'PR #35 reviewed process receipts reject PID reuse and production commands.'

# Run the production backup gate with real Node and SQLite. Stub only the
# external task, process, window, workbook and provider checks.
foreach ($name in @('Assert-ReleaseGate','Invoke-ReleaseCheck','Invoke-ReleaseNode','Invoke-ReleaseBackupAndRestore')) {
    $definition = $syntax.Find({ param($ast)
        $ast -is [Management.Automation.Language.FunctionDefinitionAst] -and $ast.Name -eq $name
    }, $true)
    if (!$definition) { throw ('Missing production function ' + $name) }
    . ([scriptblock]::Create($definition.Extent.Text))
}
$backupGate = $syntax.Find({ param($ast)
    $ast -is [Management.Automation.Language.CommandAst] -and $ast.GetCommandName() -eq 'Invoke-ReleaseCheck' -and
        $ast.CommandElements[1].Value -ceq 'backupsAndRestore'
}, $true)
if (!$backupGate) { throw 'The production backup gate is missing.' }
$nativeProbe = (Get-Item Function:Invoke-ReleaseNode).ScriptBlock
function Invoke-ReleaseNode([string[]]$ArgumentsList) {
    if ($ArgumentsList[0] -ceq 'workbook') { return @{state='clear'} }
    if ($ArgumentsList[0] -ceq 'provider') { return @{ok=$true} }
    & $nativeProbe $ArgumentsList
}
function Read-ReleaseTasks { @{name='fixture'; nextRun=(Get-Date).AddMinutes(10)} }
function Assert-UnchangedTasks($Before, $After) {}
function Read-ReleaseProcesses { @{ok=$true} }
function Test-Tees4UnattendedWindow { $true }

$sqliteFixture = Join-Path $PSScriptRoot 'pr35-preflight-fixture.mjs'
$script:node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$script:releaseNodeProbe = Join-Path (Split-Path -Parent $script) 'pr35-release-preflight.mjs'
$temp = Join-Path ([IO.Path]::GetTempPath()) ('tees4-pr35 Windows fixture ' + [guid]::NewGuid().ToString('N'))
$originalOptions = $env:NODE_OPTIONS
[void](New-Item -ItemType Directory -Path $temp)
try {
    $fixture = Join-Path $temp 'create-fixtures.mjs'
    @'
import { copyFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
const [modulePath, directory] = process.argv.slice(2);
const { createDatabaseFixtures } = await import(pathToFileURL(modulePath));
const files = createDatabaseFixtures(directory);
files.artworkWorker = join(directory, 'Artwork Worker.sqlite');
copyFileSync(files.worker, files.artworkWorker);
writeFileSync(join(directory, 'inputs.json'), JSON.stringify(files));
'@ | Set-Content -LiteralPath $fixture -Encoding UTF8
    & $script:node --disable-warning=ExperimentalWarning $fixture $sqliteFixture $temp
    if ($LASTEXITCODE -ne 0) { throw 'Fixture database creation failed.' }
    $script:databaseInputs = Join-Path $temp 'inputs.json'
    $script:files = @{}
    (Get-Content -LiteralPath $script:databaseInputs -Raw | ConvertFrom-Json).PSObject.Properties |
        ForEach-Object { $script:files[$_.Name] = $_.Value }
    $script:cfg = @{durabilityBackupDirectory=$temp}
    $script:credentials = 'fixture'
    $script:shopId = 'fixture'
    $release = 'fixture'
    $report = @{checks=@{tasks=@{result=@{items=@()}}}}

    $gate = $backupGate.CommandElements[2].ScriptBlock.GetScriptBlock()
    Invoke-ReleaseCheck 'backupsAndRestore' $gate
    $check = $report.checks.backupsAndRestore
    if (!$check.ok) { throw ('Production backup gate failed on valid fixtures: ' + $check.error) }
    $receiptPath = Join-Path $check.result.destination 'backup-receipts.json'
    $receipt = Get-Content -LiteralPath $receiptPath -Raw | ConvertFrom-Json
    if (!$receipt.restore.ok -or $receipt.restore.restoredFiles -ne 5 -or @($receipt.receipts).Count -ne 5) {
        throw 'Production backup gate did not publish five verified restore receipts.'
    }
    foreach ($entry in $receipt.receipts) {
        $hash = (Get-FileHash -LiteralPath (Join-Path $check.result.destination $entry.file) -Algorithm SHA256).Hash
        if ($hash -ine $entry.sha256) { throw 'Published backup receipt hash differs.' }
    }

    $companion = $script:files.artworkWorker
    $script:files.artworkWorker = $script:files.worker
    Invoke-ReleaseCheck 'backupsAndRestore' $gate
    $check = $report.checks.backupsAndRestore
    if ($check.ok -or $check.error -notmatch 'ARTWORK_WORKER_RESTORE_PATH_CHANGED' -or
        (Test-Path -LiteralPath $script:backupDirectory)) {
        throw 'Production backup gate accepted a different Artwork Worker companion.'
    }
    $script:files.artworkWorker = $companion

    $fault = Join-Path $temp 'damage-restore.mjs'
    @'
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const copy = fs.copyFileSync;
fs.copyFileSync = (source, destination) => {
  copy(source, destination);
  if (source.endsWith('shopifyIdentity.sqlite')) fs.writeFileSync(destination, 'damaged disposable restore');
};
syncBuiltinESMExports();
'@ | Set-Content -LiteralPath $fault -Encoding UTF8
    $env:NODE_OPTIONS = '--import=' + ([uri]::new($fault)).AbsoluteUri
    Invoke-ReleaseCheck 'backupsAndRestore' $gate
    $check = $report.checks.backupsAndRestore
    if ($check.ok -or $check.error -notmatch 'RESTORE_HASH_MISMATCH' -or
        !(Test-Path -LiteralPath (Join-Path $script:backupDirectory 'NOT-VERIFIED.txt') -PathType Leaf) -or
        (Test-Path -LiteralPath (Join-Path $script:backupDirectory 'backup-receipts.json'))) {
        throw ('Failed production restore published usable receipts or lacked an invalidation marker: ' + $check.error)
    }
    'PR #35 PowerShell backup gate restored five databases and rejected a different companion and a damaged restore.'
} finally {
    $env:NODE_OPTIONS = $originalOptions
    $resolved = (Get-Item -LiteralPath $temp).FullName
    if ($resolved -ne $temp) { throw 'Unexpected fixture cleanup path.' }
    Remove-Item -LiteralPath $resolved -Recurse -Force
}
exit 0
