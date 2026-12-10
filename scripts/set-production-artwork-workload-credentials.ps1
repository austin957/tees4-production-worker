[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$ReaderCredentials,
    [Parameter(Mandatory = $true)][string]$WriterCredentials
)

$ErrorActionPreference = 'Stop'
$state = Join-Path $env:LOCALAPPDATA 'Tees4-Production-Worker\artwork-scheduler'
$profilePath = Join-Path $state 'profile.clixml'
$readerPath = (Resolve-Path -LiteralPath $ReaderCredentials -ErrorAction Stop).ProviderPath
$writerPath = (Resolve-Path -LiteralPath $WriterCredentials -ErrorAction Stop).ProviderPath

if ($readerPath -eq $writerPath) {
    throw 'The reader and uploader must use separate credential files.'
}
foreach ($path in @($readerPath, $writerPath)) {
    if (!(Test-Path -LiteralPath $path -PathType Leaf)) {
        throw 'A workload credential file is missing.'
    }
    $credential = Get-Content -LiteralPath $path -Raw | ConvertFrom-Json
    if ($credential.type -notin @('service_account', 'external_account')) {
        throw 'Use a service-account or external workload credential, not a human OAuth refresh token.'
    }
}
$reader = Get-Content -LiteralPath $readerPath -Raw | ConvertFrom-Json
$writer = Get-Content -LiteralPath $writerPath -Raw | ConvertFrom-Json
if ($reader.type -eq 'service_account' -and $writer.type -eq 'service_account' -and
    $reader.client_email -eq $writer.client_email) {
    throw 'Reader and uploader must not be the same service account.'
}

$live = Get-ScheduledTask -TaskName 'Tees4 Production Artwork' -ErrorAction Stop
$dry = Get-ScheduledTask -TaskName 'Tees4 Production Artwork - Dry Run' -ErrorAction Stop
if ($live.State -ne 'Disabled' -or $dry.State -in @('Running', 'Queued')) {
    throw 'Keep live uploads disabled and both artwork tasks idle during migration.'
}
$profile = Import-Clixml -LiteralPath $profilePath
$identity = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if ($profile.UserSid -ne $identity) {
    throw 'Run the migration with the existing artwork scheduler Windows identity.'
}
if ($profile.Environment['GOOGLE_APPLICATION_CREDENTIALS'] -eq $writerPath) {
    throw 'The current reader and new writer credential paths must differ.'
}
$profile.Environment['GOOGLE_APPLICATION_CREDENTIALS'] = $readerPath
$profile.Environment['TEES4_ARTWORK_DRIVE_WRITER_CREDENTIALS'] = $writerPath
$profile.Environment['TEES4_ARTWORK_AUTH_MODE'] = 'workload'

# Only replace the profile after both credential files and task states validate.
$temp = Join-Path $state ('profile-workload-' + [guid]::NewGuid().ToString('N') + '.clixml')
try {
    $profile | Export-Clixml -LiteralPath $temp
    Move-Item -LiteralPath $temp -Destination $profilePath -Force
} finally {
    Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue
}
Write-Output 'ARTWORK_WORKLOAD_PROFILE_CONFIGURED. Test a scheduled dry run before any live uploads.'
