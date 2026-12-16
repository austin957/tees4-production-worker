$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$installer = Join-Path $root 'scripts\install-production-artwork-task.ps1'
$tokens = $null
$parseErrors = $null
$syntax = [System.Management.Automation.Language.Parser]::ParseFile($installer, [ref]$tokens, [ref]$parseErrors)
if ($parseErrors) { throw ($parseErrors | Out-String) }

# Load just the functions under test. The installer itself must never run.
foreach ($name in @('Get-ArtworkTask', 'Get-RunnerArguments', 'Resolve-ArtworkTaskSid', 'Assert-ArtworkTask', 'Update-ArtworkTaskLaunch')) {
    $definition = $syntax.Find({ param($node)
        $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $name
    }, $false)
    if (!$definition) { throw "Missing installer function $name" }
    . ([scriptblock]::Create($definition.Extent.Text))
}

$runner = Join-Path $root 'fixture with spaces\invoke-production-artwork.ps1'
$powershell = Join-Path $PSHOME 'powershell.exe'
$oldDryArguments = '-NoProfile -NonInteractive -File "' + $runner + '"'
$newDryArguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $runner + '"'
if ((Get-RunnerArguments $false) -cne $newDryArguments -or (Get-RunnerArguments $true) -cne ($newDryArguments + ' -Upload')) {
    throw 'The action must request process-scoped Bypass before the quoted runner path and pass -Upload only for the live task.'
}
$localUser = Get-LocalUser | Where-Object { $_.SID.Value -like '*-500' } | Select-Object -First 1
if (!$localUser) { throw 'The Windows test host has no built-in local administrator account.' }
$identity = @{ Name = [Environment]::MachineName + '\' + $localUser.Name; User = $localUser.SID }
$task = @{
    Principal = @{ UserId = $localUser.Name }
    Actions = @(@{ Execute = $powershell; Arguments = (Get-RunnerArguments $true); WorkingDirectory = $root })
}

foreach ($userId in @($localUser.Name, $identity.Name, ('.\' + $localUser.Name), $localUser.SID.Value)) {
    $task.Principal.UserId = $userId
    Assert-ArtworkTask $task $true
}

function Assert-RejectedTask($Task) {
    try { Assert-ArtworkTask $Task $true }
    catch {
        if ($_.Exception.Message -ne 'The task is missing or belongs to another checkout or Windows identity.') { throw }
        return
    }
    throw 'Accepted an unexpected task account or action.'
}

foreach ($userId in @(('unknown-fixture.invalid\' + $localUser.Name), 'S-1-5-18', '', $null)) {
    $task.Principal.UserId = $userId
    Assert-RejectedTask $task
}

$task.Principal.UserId = $identity.Name
$task.Actions[0].Arguments = $oldDryArguments + ' -Upload'
Assert-RejectedTask $task
Assert-ArtworkTask $task $true -AllowLegacyArguments
$task.Actions[0].Arguments = Get-RunnerArguments $true
foreach ($actionField in @('Execute', 'Arguments', 'WorkingDirectory')) {
    $original = $task.Actions[0][$actionField]
    $task.Actions[0][$actionField] = 'unexpected'
    Assert-RejectedTask $task
    $task.Actions[0][$actionField] = $original
}
$task.Actions += $task.Actions[0]
Assert-RejectedTask $task
Assert-RejectedTask $null

& (Join-Path $PSScriptRoot 'production-task-triggers.ps1')
. (Join-Path $root 'scripts/production-task-triggers.ps1')

# Migrate two isolated, disabled fixtures through the real Windows scheduler without starting either.
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$suffix = [guid]::NewGuid().ToString('N')
$liveName = 'Tees4 Artwork CI Live ' + $suffix
$dryName = 'Tees4 Artwork CI Dry ' + $suffix
$principal = New-ScheduledTaskPrincipal -UserId $identity.Name -RunLevel Limited -LogonType Interactive
$settings = New-ScheduledTaskSettingsSet -Disable
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddDays(1)
try {
    $oldLive = New-ScheduledTaskAction -Execute $powershell -Argument ($oldDryArguments + ' -Upload') -WorkingDirectory $root
    $oldDry = New-ScheduledTaskAction -Execute $powershell -Argument $oldDryArguments -WorkingDirectory $root
    Register-ScheduledTask -TaskName $liveName -Action $oldLive -Settings $settings -Principal $principal -Trigger $trigger | Out-Null
    Register-ScheduledTask -TaskName $dryName -Action $oldDry -Settings $settings -Principal $principal | Out-Null
    $beforeLive = Get-ArtworkTask $liveName
    $beforeDry = Get-ArtworkTask $dryName
    Update-ArtworkTaskLaunch $beforeLive $beforeDry
    $live = Get-ArtworkTask $liveName
    $dry = Get-ArtworkTask $dryName
    Assert-ArtworkTask $live $true
    Assert-ArtworkTask $dry $false
    if ($live.Settings.Enabled -or $dry.Settings.Enabled) { throw 'Migration enabled a disabled fixture.' }
    if ($live.Triggers.Count -ne $beforeLive.Triggers.Count -or $live.Triggers[0].StartBoundary -ne $beforeLive.Triggers[0].StartBoundary -or
        $dry.Triggers.Count -ne $beforeDry.Triggers.Count) { throw 'Migration changed the registered triggers.' }
    if ($live.Principal.LogonType -ne $beforeLive.Principal.LogonType -or $dry.Principal.LogonType -ne $beforeDry.Principal.LogonType) {
        throw 'Migration changed the registered logon type.'
    }
    Update-ArtworkTaskLaunch $live $dry
    $triggers = @(New-Tees4ProductionTriggers 17)
    Set-ScheduledTask -TaskName $liveName -Trigger $triggers | Out-Null
    $scheduled = Get-ArtworkTask $liveName
    Assert-ArtworkTask $scheduled $true
    if ($scheduled.Settings.Enabled -or @($scheduled.Triggers).Count -ne 3) {
        throw 'Expected the updated periodic and daily triggers on the disabled fixture.'
    }
    $utcHours = @($scheduled.Triggers | Where-Object { $_.CimClass.CimClassName -eq 'MSFT_TaskDailyTrigger' } |
        ForEach-Object { [DateTimeOffset]::Parse($_.StartBoundary).UtcDateTime.Hour } | Sort-Object)
    if (($utcHours -join ',') -ne '3,4') { throw 'Task Scheduler did not preserve the UTC resume boundaries.' }
} finally {
    foreach ($name in @($liveName, $dryName)) {
        if (Get-ArtworkTask $name) { Unregister-ScheduledTask -TaskName $name -Confirm:$false }
    }
}
Write-Output 'Artwork task SID, action, and migration checks passed.'
