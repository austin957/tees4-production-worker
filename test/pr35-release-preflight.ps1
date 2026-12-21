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

$helper = Join-Path (Split-Path -Parent $script) 'production-worker-idle.ps1'
. $helper
$classifier = $syntax.Find({ param($ast)
    $ast -is [Management.Automation.Language.FunctionDefinitionAst] -and $ast.Name -eq 'Test-ReleaseInvokingShell'
}, $true)
if (!$classifier) { throw 'The invoking shell classifier is missing.' }
. ([scriptblock]::Create($classifier.Extent.Text))

$image = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$caller = @{
    ProcessId=200; CreatedUtc=[DateTime]::UtcNow.AddMinutes(-1); ExecutablePath=$image
    CommandLine=('"'+$image+'" -NoLogo -NoProfile'); OwnerSid='S-1-5-21-1-2-3-456'
    Elevated=$true; SessionId=2; IntegrityLevel=12288
}
$child = @{
    ProcessId=201; ParentProcessId=200; CreatedUtc=[DateTime]::UtcNow; OwnerSid=$caller.OwnerSid
    Elevated=$true; SessionId=2; IntegrityLevel=12288
}
if (!(Test-ReleaseInvokingShell $caller $child 200)) { throw 'An authenticated interactive parent was rejected.' }
if (Test-ReleaseInvokingShell $caller $child 203) { throw 'A different supplied PID was accepted.' }
foreach ($change in @(
    @{CommandLine='powershell.exe -File invoke-production-artwork.ps1'},
    @{CommandLine='powershell.exe -File unrelated.ps1'},
    @{CommandLine='powershell.exe -EncodedCommand abc'},
    @{CommandLine='powershell.exe -Command whoami'},
    @{CreatedUtc=$child.CreatedUtc.AddSeconds(1)},
    @{ExecutablePath='C:\fixture\powershell.exe'},
    @{SessionId=3},
    @{OwnerSid='S-1-5-21-1-2-3-457'},
    @{Elevated=$false},
    @{IntegrityLevel=8192}
)) {
    $invalid = $caller.Clone()
    foreach ($key in $change.Keys) { $invalid[$key] = $change[$key] }
    if (Test-ReleaseInvokingShell $invalid $child 200) { throw ('An unverified parent was accepted for ' + ($change.Keys -join ',')) }
}
$unrelatedChild = $child.Clone()
$unrelatedChild.ParentProcessId = 203
if (Test-ReleaseInvokingShell $caller $unrelatedChild 200) { throw 'A process without an OS parent relationship was accepted.' }

# A real child reads its own inherited parent PID and both process tokens. The
# assertions work for ordinary CI accounts, including hosts without elevation.
$quotedHelper = $helper.Replace("'", "''")
$command = "`$ProgressPreference = 'SilentlyContinue'; . '$quotedHelper'; `$self = Get-WorkerCallerIdentity -ProcessId `$PID; `$parent = Get-WorkerCallerIdentity -ProcessId `$self.ParentProcessId; if (`$parent.ProcessId -ne $PID -or `$parent.CreatedUtc -ge `$self.CreatedUtc -or `$parent.OwnerSid -cne `$self.OwnerSid -or `$parent.SessionId -ne `$self.SessionId -or `$parent.IntegrityLevel -ne `$self.IntegrityLevel) { exit 27 }; exit 0"
$encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command))
& (Join-Path $PSHOME 'powershell.exe') -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand $encoded
if ($LASTEXITCODE -ne 0) { throw 'The native parent or token relationship did not match the launched process.' }
'PR #35 invoking shell checks matched a real Windows parent and rejected unsafe substitutes.'
exit 0
