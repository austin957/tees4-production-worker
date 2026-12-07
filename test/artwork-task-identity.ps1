$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$installer = Join-Path $root 'scripts\install-production-artwork-task.ps1'
$tokens = $null
$parseErrors = $null
$syntax = [System.Management.Automation.Language.Parser]::ParseFile($installer, [ref]$tokens, [ref]$parseErrors)
if ($parseErrors) { throw ($parseErrors | Out-String) }

# Load just the validation functions. The installer itself must never run in this test.
foreach ($name in @('Get-RunnerArguments', 'Resolve-ArtworkTaskSid', 'Assert-ArtworkTask')) {
    $definition = $syntax.Find({ param($node)
        $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $name
    }, $false)
    if ($definition) { . ([scriptblock]::Create($definition.Extent.Text)) }
}

$runner = Join-Path $root 'scripts\invoke-production-artwork.ps1'
$powershell = Join-Path $PSHOME 'powershell.exe'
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
foreach ($actionField in @('Execute', 'Arguments', 'WorkingDirectory')) {
    $original = $task.Actions[0][$actionField]
    $task.Actions[0][$actionField] = 'unexpected'
    Assert-RejectedTask $task
    $task.Actions[0][$actionField] = $original
}
$task.Actions += $task.Actions[0]
Assert-RejectedTask $task
Assert-RejectedTask $null
Write-Output 'Artwork task SID and action checks passed.'
