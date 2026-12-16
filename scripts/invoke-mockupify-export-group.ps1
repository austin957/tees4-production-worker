param(
    [switch]$Execute,
    [string]$Manifest,
    [string]$ManifestSha256,
    [string]$ApprovedWindowsSid
)

$ErrorActionPreference = 'Stop'
if (-not $Execute -or $env:TEES4_MOCKUPIFY_GROUP_EXECUTION_ENABLED -cne 'true' -or
    $env:TEES4_MASTER_INPUT_COMPLETION_WRITE_ENABLED -cne 'true') {
    Write-Output 'EXPORT_GROUP_DISABLED'
    exit 0
}
if ($Manifest -notmatch '^(?:[A-Za-z]:[\\/]|\\\\)' -or $ManifestSha256 -notmatch '^[a-fA-F0-9]{64}$' -or
    $ApprovedWindowsSid -cne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) {
    throw 'EXPORT_GROUP_LAUNCH_APPROVAL'
}
if ((Get-FileHash -Algorithm SHA256 -LiteralPath $Manifest).Hash -ine $ManifestSha256) {
    throw 'EXPORT_GROUP_LAUNCH_MANIFEST_CHANGED'
}
. (Join-Path $PSScriptRoot 'production-task-triggers.ps1')
if (-not (Test-Tees4UnattendedWindow)) { throw 'EXPORT_GROUP_LAUNCH_WINDOW' }
$entrypoint = Join-Path $PSScriptRoot '../dist/src/mockupify-export-group-launcher.js'
$node = (Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$mutex = [System.Threading.Mutex]::new($false, 'Global\Tees4ProductionArtworkWorker')
$held = $false
try {
    try { $held = $mutex.WaitOne(0) }
    catch [System.Threading.AbandonedMutexException] {
        $held = $true
        throw 'EXPORT_GROUP_ABANDONED_HOST_LOCK'
    }
    if (-not $held) { throw 'EXPORT_GROUP_LAUNCH_BUSY' }
    & $node --disable-warning=ExperimentalWarning $entrypoint $Manifest $ManifestSha256 $PID
    $code = $LASTEXITCODE
} finally {
    if ($held) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
exit $code
