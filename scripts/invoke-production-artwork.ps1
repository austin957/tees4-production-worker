[CmdletBinding()]
param([switch]$Upload)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$state = Join-Path $env:LOCALAPPDATA 'Tees4-Production-Worker\artwork-scheduler'
$log = Join-Path $state ('artwork-{0:yyyy-MM-dd}.log' -f (Get-Date))
$mode = if ($Upload) { 'upload' } else { 'dry-run' }
$exitCode = 1
$held = $false
$mutex = $null

function Write-ArtworkLog([string]$Message) {
    '[{0:o}] {1} {2}' -f (Get-Date), $mode, $Message | Out-File -LiteralPath $log -Encoding utf8 -Append
}

try {
    $failure = 'ARTWORK_SCHEDULE_LOG_UNAVAILABLE'
    Write-ArtworkLog 'RUNNER_START'
    # The task trigger intentionally wakes throughout the day. Refuse all unattended
    # artwork work outside the owner-approved America/Chicago operating window
    # before credentials, remote reads, or uploads can begin.
    $failure = 'ARTWORK_SCHEDULE_WINDOW'
    . (Join-Path $PSScriptRoot 'production-task-triggers.ps1')
    if (!(Test-Tees4UnattendedWindow)) {
        Write-ArtworkLog 'SKIPPED_OUTSIDE_PRODUCTION_WINDOW'
        exit 0
    }
    $failure = 'ARTWORK_SCHEDULE_LOCK'
    $mutex = [System.Threading.Mutex]::new($false, 'Global\Tees4ProductionArtworkWorker')
    try {
        $held = $mutex.WaitOne(0)
    } catch [System.Threading.AbandonedMutexException] {
        $held = $true
    }
    if (!$held) {
        Write-ArtworkLog 'SKIPPED_OVERLAPPING_RUN'
        exit 2
    }

    $failure = 'ARTWORK_SCHEDULE_PROFILE'
    $artworkProfile = Import-Clixml -LiteralPath (Join-Path $state 'profile.clixml')
    if ($artworkProfile.UserSid -ne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) {
        $failure = 'ARTWORK_SCHEDULE_IDENTITY'
        throw $failure
    }
    $cli = Join-Path $root 'dist\src\cli.js'
    $failure = 'ARTWORK_SCHEDULE_INPUT_MISSING'
    $fileSettings = @('TEES4_DATABASE', 'TEES4_PRODUCTION_QUEUE_DATABASE', 'TEES4_PRODUCTION_ARTWORK_CONFIG',
        'TEES4_ARTWORK_UPLOAD_JOURNAL', 'GOOGLE_APPLICATION_CREDENTIALS', 'TEES4_ARTWORK_DRIVE_WRITER_CREDENTIALS')
    foreach ($file in @($cli, $artworkProfile.Node) + @($fileSettings | ForEach-Object { $artworkProfile.Environment[$_] })) {
        if (!$file -or ![IO.Path]::IsPathRooted($file) -or !(Test-Path -LiteralPath $file -PathType Leaf)) { throw $failure }
    }

    $failure = 'ARTWORK_SCHEDULE_ENVIRONMENT'
    Get-ChildItem Env: | Where-Object { $_.Name -like 'TEES4_*' -or $_.Name -eq 'NODE_OPTIONS' } |
        ForEach-Object { Remove-Item -LiteralPath ('Env:' + $_.Name) }
    foreach ($key in $fileSettings + @('TEES4_SHOPIFY_DOMAIN', 'TEES4_SHOPIFY_SHOP_ID', 'TEES4_SHOPIFY_CLIENT_ID', 'TEES4_SHOPIFY_API_VERSION')) {
        [Environment]::SetEnvironmentVariable($key, $artworkProfile.Environment[$key], 'Process')
    }
    $failure = 'ARTWORK_SCHEDULE_SECRET'
    $secret = [PSCredential]::new('shopify-read', $artworkProfile.ShopifySecret)
    $env:TEES4_SHOPIFY_CLIENT_SECRET = $secret.GetNetworkCredential().Password
    $env:TEES4_ARTWORK_AUTH_MODE = [string]$artworkProfile.Environment['TEES4_ARTWORK_AUTH_MODE']
    $env:TEES4_PIPELINE_UNATTENDED_ENABLED = 'false'
    $env:TEES4_ARTWORK_DRIVE_UPLOAD_ENABLED = 'false'

    $arguments = @('--disable-warning=ExperimentalWarning', $cli, 'production-artwork-run', '--scheduled')
    if ($Upload) {
        $env:TEES4_ARTWORK_DRIVE_UPLOAD_ENABLED = 'true'
        $arguments += '--upload'
    }
    Set-Location -LiteralPath $root
    $failure = 'ARTWORK_SCHEDULE_WORKER_LAUNCH'
    Write-ArtworkLog 'WORKER_LAUNCH'
    # Windows PowerShell can wrap native stderr in ErrorRecord objects. The CLI emits sanitized diagnostics.
    $ErrorActionPreference = 'Continue'
    $global:LASTEXITCODE = $null
    & $artworkProfile.Node @arguments 2>&1 | ForEach-Object {
        # Close the file after each record so a running task is visible even while Node is waiting on an API.
        $_.ToString() | Out-File -LiteralPath $log -Encoding utf8 -Append -ErrorAction Stop
    }
    $ErrorActionPreference = 'Stop'
    if ($null -eq $global:LASTEXITCODE) { throw $failure }
    $exitCode = $global:LASTEXITCODE
    Write-ArtworkLog "FINISH exit=$exitCode"
} catch {
    $exitCode = 1
    try { Write-ArtworkLog $failure } catch { Write-Error 'ARTWORK_SCHEDULE_LOG_UNAVAILABLE' -ErrorAction Continue }
} finally {
    $env:TEES4_ARTWORK_DRIVE_UPLOAD_ENABLED = 'false'
    Remove-Item Env:TEES4_SHOPIFY_CLIENT_SECRET -ErrorAction SilentlyContinue
    if ($held) { $mutex.ReleaseMutex() }
    if ($mutex) { $mutex.Dispose() }
}
exit $exitCode
