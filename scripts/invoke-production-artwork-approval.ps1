[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$cli = Join-Path $root 'dist\src\cli.js'
$path = Join-Path $env:LOCALAPPDATA 'Tees4-Production-Worker\artwork-scheduler\profile.clixml'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$reviewProfile = Import-Clixml -LiteralPath $path
if ($reviewProfile.UserSid -ne $identity.User.Value) { throw 'Use the Windows account that installed the artwork task.' }

$config = $reviewProfile.Environment['TEES4_PRODUCTION_ARTWORK_CONFIG']
$journal = $reviewProfile.Environment['TEES4_ARTWORK_UPLOAD_JOURNAL']
$adc = $reviewProfile.Environment['GOOGLE_APPLICATION_CREDENTIALS']
foreach ($file in @($cli, $reviewProfile.Node, $config, $journal, $adc)) {
    if (!$file -or ![IO.Path]::IsPathRooted($file) -or !(Test-Path -LiteralPath $file -PathType Leaf)) {
        throw 'Build the review checkout and check the existing artwork profile paths.'
    }
}

$originalAdc = $env:GOOGLE_APPLICATION_CREDENTIALS
$originalNodeOptions = $env:NODE_OPTIONS
$exitCode = 1
try {
    $env:GOOGLE_APPLICATION_CREDENTIALS = $adc
    Remove-Item Env:NODE_OPTIONS -ErrorAction SilentlyContinue
    & $reviewProfile.Node --disable-warning=ExperimentalWarning $cli production-artwork-approval-ui --operator $identity.Name --config $config --journal $journal
    $exitCode = $LASTEXITCODE
} finally {
    $env:GOOGLE_APPLICATION_CREDENTIALS = $originalAdc
    $env:NODE_OPTIONS = $originalNodeOptions
}
exit $exitCode
