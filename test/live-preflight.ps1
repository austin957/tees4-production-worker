$ErrorActionPreference='Stop'
$path=Join-Path $PSScriptRoot '..\scripts\Invoke-ReleasePreflight.ps1'
$tree=[Management.Automation.Language.Parser]::ParseFile($path,[ref]$null,[ref]$null)
$commands=$tree.FindAll({param($n) $n -is [Management.Automation.Language.CommandAst]},$true)
foreach($cmd in $commands){
  $name=$cmd.GetCommandName()
  if (!$name -and $cmd.Extent.Text -cne '. "$repo\scripts\production-worker-idle.ps1"'){throw "Dynamic command $cmd"}
  if ($name -match '^(Set-|Disable-|Enable-|Start-|Stop-|Register-|Unregister-|Remove-|New-Item|Out-File|Add-Content|Invoke-ReleaseSwap|Invoke-Expression|Copy-|Move-|Rename-)' ){throw "Mutation $name"}
}
if ($tree.Extent.Text -match 'backup-and-restore|::Move\(|::Write|::Delete|::CreateDirectory|allow-fs-write|Invoke-ReleaseSwap') {throw 'Unsafe preflight'}
if (!$tree.Extent.Text.Contains('--permission --allow-fs-read=*')) {throw 'Missing permission restriction'}
foreach($mode in 'Install','Rehearse','Rollback'){
  try { & $path -Mode $mode; throw 'Unexpected mode accepted' }
  catch [Management.Automation.ParameterBindingException] {}
}
# Run only the real invalid-identity path on a non-production CI runner.
if ($env:COMPUTERNAME -ne 'PRINTHOST'){
  $wrapper=Join-Path $PSScriptRoot '..\scripts\Install-Maintenance.v2.ps1'
  $result=(& $wrapper -Mode Preflight | Out-String) | ConvertFrom-Json
  if($result.decision -ne 'NO-GO' -or $result.gates.identity.status -ne 'FAIL' -or $result.gates.tasks.status -ne 'NOT VERIFIED'){
    throw 'Identity gate did not stop inspection'
  }
}
if ((Get-FileHash -LiteralPath $path).Hash -cne 'E93BAE3CB311942A5980FE851E838FCF1452B7DCC7EC80B0BDF20E9448E9C1C2' -or
    (Get-FileHash -LiteralPath "$PSScriptRoot\..\scripts\live-observer.mjs").Hash -cne 'BBAB83DE9B7C79E184129B116A7FA5C9BC440CCE214000BABCCB6F85F0247EA7') {throw 'Unreviewed reader bytes'}
Write-Host 'PASS Preflight command surface and mode isolation'
