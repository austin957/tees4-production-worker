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
exit 0
