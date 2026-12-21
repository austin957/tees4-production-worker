$ErrorActionPreference = 'Stop'
$script = Join-Path (Split-Path -Parent $PSScriptRoot) 'scripts/Invoke-Pr35ReleasePreflight.ps1'
$tokens = $null
$parseErrors = $null
$null = [Management.Automation.Language.Parser]::ParseFile($script, [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count) { throw ($parseErrors -join '; ') }

# The false authorization switch exits before the dispatcher reads production or creates reports.
$output = Join-Path ([IO.Path]::GetTempPath()) ('tees4-preflight-no-access-' + [guid]::NewGuid().ToString('N'))
$quotedScript = $script.Replace("'", "''")
$quotedOutput = $output.Replace("'", "''")
$command = "& '$quotedScript' -RunAuthorizedPreflight:`$false -AuthorizationReference 'fixture' -CandidateRoot '$quotedOutput' -ProviderEvidence '$quotedOutput' -ProviderEvidenceSha256 $('0' * 64) -ReportDirectory '$quotedOutput' -CreateBackups"
$encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command))
$result = & (Join-Path $PSHOME 'powershell.exe') -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand $encoded
if ($LASTEXITCODE -eq 0 -or (Test-Path -LiteralPath $output)) { throw 'Authorization rejection did not fail closed.' }
$report = ($result | Out-String) | ConvertFrom-Json
if ($report.preflightPassed -or $report.backupsVerified -or $report.checks.preflightSetup.error -cne 'ELEVATED_PRINTHOST_AUSTI_AUTHORIZATION_REQUIRED') {
    throw 'Authorization rejection produced an unexpected readiness report.'
}
'PR #35 elevated preflight rejected an unauthorized backup request without opening production.'
