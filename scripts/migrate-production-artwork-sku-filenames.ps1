[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$state = Join-Path $env:LOCALAPPDATA 'Tees4-Production-Worker\artwork-scheduler'
$profilePath = Join-Path $state 'profile.clixml'
$live = Get-ScheduledTask -TaskName 'Tees4 Production Artwork' -ErrorAction Stop
$dry = Get-ScheduledTask -TaskName 'Tees4 Production Artwork - Dry Run' -ErrorAction Stop
if ($live.State -ne 'Disabled' -or $dry.State -in @('Running', 'Queued')) {
    throw 'Leave live uploads disabled and the dry-run task idle for a filename migration.'
}
$profile = Import-Clixml -LiteralPath $profilePath
if ($profile.UserSid -ne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) {
    throw 'Run with the configured artwork scheduler Windows identity.'
}
$configPath = [string]$profile.Environment['TEES4_PRODUCTION_ARTWORK_CONFIG']
if (![IO.Path]::IsPathRooted($configPath) -or !(Test-Path -LiteralPath $configPath -PathType Leaf)) {
    throw 'Existing artwork configuration path is unavailable.'
}
$old = '{ArtworkSKU}-{Variation}.png'
$new = '{ArtworkSKU}.png'
$raw = [IO.File]::ReadAllText($configPath)
$config = $raw | ConvertFrom-Json
if ($config.automaticProduction.filenameTemplate -ne $old -or
    $config.automaticProduction.namingApproval.filenameTemplate -ne $old) {
    throw 'Expected an exactly approved legacy filename convention; refusing implicit migration.'
}
# Replace only the two previously checked template values; preserve all other JSON bytes.
if ([regex]::Matches($raw, [regex]::Escape($old)).Count -ne 2) {
    throw 'Unexpected legacy-template references in configuration; inspect manually.'
}
$updated = $raw.Replace($old, $new)
$parsed = $updated | ConvertFrom-Json
if ($parsed.automaticProduction.filenameTemplate -ne $new -or
    $parsed.automaticProduction.namingApproval.filenameTemplate -ne $new) {
    throw 'SKU-only filename update did not validate.'
}
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backup = "$configPath.pre-sku-only-$stamp.bak"
$temp = "$configPath.sku-only-$stamp.tmp"
if ((Test-Path -LiteralPath $backup) -or (Test-Path -LiteralPath $temp)) {
    throw 'Migration backup or temporary path already exists.'
}
Copy-Item -LiteralPath $configPath -Destination $backup -ErrorAction Stop
try {
    [IO.File]::WriteAllText($temp, $updated, [Text.UTF8Encoding]::new($false))
    Move-Item -LiteralPath $temp -Destination $configPath -Force
} finally {
    Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue
}
Write-Host 'ARTWORK_SKU_ONLY_NAMING_CONFIGURED'
Write-Host ('BACKUP_CREATED: ' + $backup)
