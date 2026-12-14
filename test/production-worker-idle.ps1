$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../scripts/production-worker-idle.ps1')

function Expect-Blocked([scriptblock]$Check, [string]$Message) {
    try { & $Check | Out-Null }
    catch {
        if ($_.Exception.Message -notlike $Message) { throw }
        return
    }
    throw "Expected a blocking error matching $Message."
}

# Use real Windows process identities while keeping the GitHub runner's
# unrelated host processes out of this fixture's inventory.
$ShellProcess = Microsoft.PowerShell.Management\Get-Process -Id $PID
$FixtureProcesses = @()
function Get-Process {
    param([string]$ErrorAction)
    $ShellProcess
    $FixtureProcesses
}

Assert-WorkerIdle | Out-Null
$Portal = Start-Process -FilePath (Get-Command node.exe).Source -ArgumentList @('-e', 'setInterval(()=>{},1000)', 'employee-server.js') -PassThru
try {
    $FixtureProcesses = @($Portal)
    $Evidence = Get-WorkerProcessIdentity -ProcessId $Portal.Id
    if ($Evidence.CreatedUtc -ne $Portal.StartTime.ToUniversalTime() -or !$Evidence.ExecutablePath.EndsWith('node.exe') -or
        $Evidence.CommandLine -notmatch 'employee-server\.js') {
        throw 'The native inspection did not return the expected Node process identity.'
    }
    Expect-Blocked { Assert-WorkerIdle } 'Worker idle check blocked*'
    Confirm-UnrelatedWorkerProcess -ReviewedIdentity $Evidence -Reason 'Fixture portal server' | Out-Null
    Assert-WorkerIdle | Out-Null
    $script:ConfirmedUnrelatedWorkerProcesses[$Portal.Id].Identity = [pscustomobject]@{
        ProcessId = $Evidence.ProcessId; CreatedUtc = $Evidence.CreatedUtc.AddSeconds(-1)
        ExecutablePath = $Evidence.ExecutablePath; CommandLine = $Evidence.CommandLine
    }
    Expect-Blocked { Assert-WorkerIdle } 'Worker idle check blocked*'

    $Worker = Start-Process -FilePath (Get-Command node.exe).Source -ArgumentList @('-e', 'setInterval(()=>{},1000)', 'production-worker-cycle.mjs') -PassThru
    try {
        $FixtureProcesses = @($Worker)
        $Evidence = Get-WorkerProcessIdentity -ProcessId $Worker.Id
        Expect-Blocked { Confirm-UnrelatedWorkerProcess -ReviewedIdentity $Evidence -Reason 'Fixture incorrect exemption' } 'A production-worker process cannot*'
        Expect-Blocked { Assert-WorkerIdle } 'Worker idle check blocked*'
    }
    finally { Stop-Process -Id $Worker.Id }
}
finally { Stop-Process -Id $Portal.Id }

$FixtureProcesses = @([pscustomobject]@{ Id = 2147483647; ProcessName = 'node'; StartTime = Get-Date })
Expect-Blocked { Assert-WorkerIdle } 'Worker idle check blocked*'
'Windows rollout identity checks passed.'
