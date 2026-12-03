#requires -Version 5.1
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Worker,
    [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{40}$')][string]$Commit,
    [string]$FolderId,
    [string]$FileId,
    [string]$RevisionId,
    [string]$DriveOwnerName,
    [string]$PngPath
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
Remove-Item Env:TEES4_AUTOMATIC_SKU_POLICY_FILE, Env:TEES4_AUTOMATIC_SKU_HEXTOM_FILE -ErrorAction SilentlyContinue

function Invoke-StarsStep {
    param([string]$Command, [string[]]$Arguments, [string]$Label)
    & $Command @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Label failed with exit code $LASTEXITCODE." }
}

$original = (Get-Item -LiteralPath $Worker).FullName
if (-not (Test-Path -LiteralPath (Join-Path $original '.git'))) { throw 'Worker must be the existing supervised checkout.' }
$repo = 'https://github.com/austin957/tees4-production-worker.git'
$root = Join-Path (Split-Path -Parent $original) 'stars-row-15'
$checkout = Join-Path $root ('code-' + $Commit.Substring(0, 12))
$inputPath = Join-Path $root 'stars-receipt-input.json'
$git = (Get-Command git -CommandType Application | Select-Object -First 1).Source
$node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$npm = (Get-Command npm.cmd -CommandType Application | Select-Object -First 1).Source
$version = & $node --version
if ($LASTEXITCODE -ne 0 -or $version -notmatch '^v24\.') { throw 'Node.js 24 is required.' }

if (-not (Test-Path -LiteralPath $inputPath -PathType Leaf)) {
    if (-not $FolderId -or -not $FileId -or -not $RevisionId -or -not $DriveOwnerName) {
        throw 'Supply the independently verified Drive folder ID, file ID, revision ID and owner name.'
    }
    if (-not $PngPath) {
        $name = '9412568726-Adult-Mockupify-REVIEW.png'
        $PngPath = Join-Path $original $name
        if (-not (Test-Path -LiteralPath $PngPath -PathType Leaf)) {
            $candidates = @(Get-ChildItem -LiteralPath $original -Recurse -File -Filter $name)
            if ($candidates.Count -ne 1) { throw "Specify -PngPath with the exact transferred $name." }
            $PngPath = $candidates[0].FullName
        }
    }
    if (-not (Test-Path -LiteralPath $PngPath -PathType Leaf)) { throw 'The transferred candidate PNG was not found.' }
    $PngPath = (Get-Item -LiteralPath $PngPath).FullName
    $inputData = [ordered]@{
        png = $PngPath
        bootstrapSource = [ordered]@{
            folderId = $FolderId
            fileId = $FileId
            revisionId = $RevisionId
            driveOwnerName = $DriveOwnerName
        }
    }
    [void][IO.Directory]::CreateDirectory($root)
    $stream = [IO.File]::Open($inputPath, 'CreateNew', 'Write', 'None')
    try {
        $json = $inputData | ConvertTo-Json -Depth 6
        $bytes = [Text.Encoding]::UTF8.GetBytes($json + [Environment]::NewLine)
        $stream.Write($bytes, 0, $bytes.Length)
    } finally { $stream.Dispose() }
}

if (-not (Test-Path -LiteralPath $checkout)) {
    Invoke-StarsStep $git @('init', '--quiet', $checkout) 'Isolated checkout'
}
if (-not (Test-Path -LiteralPath (Join-Path $checkout '.git') -PathType Container)) {
    throw 'The staging directory is not an isolated Git checkout.'
}
$head = & $git -C $checkout rev-parse --verify --quiet HEAD
if ($LASTEXITCODE -ne 0) {
    Invoke-StarsStep $git @('-C', $checkout, 'fetch', '--quiet', '--depth', '1', $repo, $Commit) 'Fetch reviewed code'
    Invoke-StarsStep $git @('-C', $checkout, 'checkout', '--quiet', '--detach', 'FETCH_HEAD') 'Stage reviewed code'
    $head = & $git -C $checkout rev-parse HEAD
}
if ($LASTEXITCODE -ne 0 -or $head -cne $Commit) { throw "The staged checkout does not match $Commit." }
$changes = & $git -C $checkout status --porcelain --untracked-files=no
if ($LASTEXITCODE -ne 0 -or $changes) { throw 'The staged checkout has tracked changes.' }

Write-Host "Row 15 input: $inputPath"
$adc = $env:GOOGLE_APPLICATION_CREDENTIALS
if ($adc -and -not [IO.Path]::IsPathRooted($adc)) {
    $candidate = Join-Path $original $adc
    if (Test-Path -LiteralPath $candidate -PathType Leaf) {
        $env:GOOGLE_APPLICATION_CREDENTIALS = (Get-Item -LiteralPath $candidate).FullName
    } else {
        $env:GOOGLE_APPLICATION_CREDENTIALS = (Get-Item -LiteralPath $adc).FullName
    }
}
$priorSetupCommit = $env:TEES4_STARS_SETUP_COMMIT
$env:TEES4_STARS_SETUP_COMMIT = $Commit
Push-Location -LiteralPath $checkout
try {
    Invoke-StarsStep $npm @('ci') 'Dependency install'
    Invoke-StarsStep $npm @('run', 'build') 'Build'
    Invoke-StarsStep $node @('scripts/record-stars-stripes-sparks-artwork.mjs', $inputPath) 'Row 15 artwork receipt workflow'
} finally {
    Pop-Location
    $env:TEES4_STARS_SETUP_COMMIT = $priorSetupCommit
    $env:GOOGLE_APPLICATION_CREDENTIALS = $adc
}
