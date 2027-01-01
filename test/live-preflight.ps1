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
if ((Get-FileHash -LiteralPath $path).Hash -cne '40C72A57291504EC1C25DE726C67E2508A66ED68225E4275E25375F3C4C594FC' -or
    (Get-FileHash -LiteralPath "$PSScriptRoot\..\scripts\live-observer.mjs").Hash -cne 'BBAB83DE9B7C79E184129B116A7FA5C9BC440CCE214000BABCCB6F85F0247EA7') {throw 'Unreviewed reader bytes'}
Write-Host 'PASS Preflight command surface and mode isolation'
# Load only the pure decision function. No Task Scheduler or live installer calls.
$rule=$tree.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Get-TaskChecks'},$true)
. ([scriptblock]::Create($rule.Extent.Text))
$workerPin='94D1E35678E82FA9A3D7C7ACBF97AAB2703F420572AD2031F75ECC50C65D723F'
$now=[datetime]'2027-01-01T16:29:00Z'
$worker=@{name='Tees4 Production Worker';xmlSha256=$workerPin;state='Ready';settingsEnabled=$true;schedulerEnabled=$true
  xmlEnabled='omitted';instances=0;triggerCount=1;xmlTriggerCount=1;next=$now.AddMinutes(1)}
$art=@{name='Tees4 Production Artwork';xmlSha256='74A2F5621AC2485160FA905DAA9C1CB45ACAADB2DB04149A216143062A0A56BD'
  state='Disabled';settingsEnabled=$false;schedulerEnabled=$false;xmlEnabled='false';instances=0;triggerCount=1;xmlTriggerCount=1;next=$now.AddMinutes(3)}
$dry=@{name='Tees4 Production Artwork - Dry Run';xmlSha256='14706325BC33184C881F2A1E522154ED8AAC881C1DB9E2D4DFC8A810B613EB23'
  state='Ready';settingsEnabled=$true;schedulerEnabled=$true;xmlEnabled='omitted';instances=0;triggerCount=0;xmlTriggerCount=0;next=$null}
$count=0
foreach($valid in $worker,$art,$dry){
  if((Get-TaskChecks $valid $now).Values -contains $false){throw "Approved registration rejected $($valid.name)"}
  $bad=@{instances=1;xmlSha256=('0'*64);state='Running';settingsEnabled=(!$valid.settingsEnabled)
    schedulerEnabled=(!$valid.schedulerEnabled);xmlEnabled='true';triggerCount=2;xmlTriggerCount=2}
  foreach($key in $bad.Keys){
    $row=$valid.Clone()
    $row[$key]=$bad[$key]
    if((Get-TaskChecks $row $now).Values -notcontains $false){throw "Accepted drift $key"}
    $count++
  }
}
foreach($change in @(@{triggerCount=1;xmlTriggerCount=1},@{next=$now.AddMinutes(5)},@{state='Disabled';settingsEnabled=$false},@{settingsEnabled=$null})){
  $row=$dry.Clone()
  foreach($key in $change.Keys){$row[$key]=$change[$key]}
  if((Get-TaskChecks $row $now).Values -notcontains $false){throw 'Accepted dry-run drift'}
  $count++
}
$worker.next=$now
if((Get-TaskChecks $worker $now).next){throw 'Expired trigger accepted'}
Write-Host "PASS three approved task states and $($count+1) rejected drifts"
