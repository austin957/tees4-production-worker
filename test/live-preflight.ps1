$ErrorActionPreference='Stop'
$path=Join-Path $PSScriptRoot '..\scripts\Invoke-ReleasePreflight.ps1'
$tree=[Management.Automation.Language.Parser]::ParseFile($path,[ref]$null,[ref]$null)
$commands=$tree.FindAll({param($n) $n -is [Management.Automation.Language.CommandAst]},$true)
foreach($cmd in $commands){
  $name=$cmd.GetCommandName()
  if (!$name -and $cmd.Extent.Text -cnotin '. "$repo\scripts\production-worker-idle.ps1"','. "$PSScriptRoot\portal-owner.ps1"','& "$PSScriptRoot\..\..\scripts\Read-PortalAncestry.ps1"'){throw "Dynamic command $cmd"}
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
  if($result.decision -ne 'NO-GO' -or $result.gates.identity.status -ne 'FAIL' -or $result.gates.registrations.status -ne 'BLOCKED BY DEPENDENCY' -or $result.gates.installer.status -eq 'PASS'){
    throw 'Identity gate did not stop inspection'
  }
}
if ((Get-FileHash -LiteralPath $path).Hash -cne '1B6C2C3A85B7A7D3B83C57D19A8FCFD7ECD8596D4AB931B9628926119351CB55' -or
    (Get-FileHash -LiteralPath "$PSScriptRoot\..\scripts\live-observer.mjs").Hash -cne 'B6CA9C6DBC4C0D7F6AD6C13C3077437CB94830C83DEF7FFE52828259030730EB') {throw 'Unreviewed reader bytes'}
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
foreach($name in 'Get-SafeProcessEvidence','Test-ReviewedEdge'){
  $fn=$tree.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name},$true)
  . ([scriptblock]::Create($fn.Extent.Text))
}
$reader=$tree.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Read-Processes'},$true)
if ($reader.Extent.Text -match '\bGet-WorkerProcessIdentity\b' -or $reader.Extent.Text -notmatch 'Get-WorkerCallerIdentity -ProcessId \$proc.Id'){throw 'Missing caller evidence'}
$fixture=@{ProcessId=22;ParentProcessId=11;CreatedUtc=[datetime]::UtcNow;OwnerSid='fixture-owner';SessionId=1
  ExecutablePath='C:\fixture\node.exe';CommandLine='node.exe --secret=private-test-canary'}
$child=Get-SafeProcessEvidence $fixture
if (($child|ConvertTo-Json) -match 'CommandLine|private-test-canary'){throw 'Process data leaked'}
$approved=@{11=@{createdUtc=$fixture.CreatedUtc.AddMinutes(-1).ToString('o')};22=$child}
if (!(Test-ReviewedEdge $approved $child 11)){throw 'Exact reviewed child rejected'}
foreach($field in 'parent','pid','ownerSid','session','identitySha256'){
  $bad=$child.Clone()
  $bad[$field]=0
  if(Test-ReviewedEdge $approved $bad 11){throw "Accepted invalid child $field"}
}
$fixture.CommandLine='different'
if(Test-ReviewedEdge $approved (Get-SafeProcessEvidence $fixture) 11){throw 'Changed command accepted'}
$fixture.ProcessId=33
$fixture.ExecutablePath='C:\Windows\System32\conhost.exe'
if(Test-ReviewedEdge $approved (Get-SafeProcessEvidence $fixture) 11){throw 'Unknown console accepted'}
if(Test-ReviewedEdge $approved $child 99){throw 'Unknown parent accepted'}
$approved[11].createdUtc=$fixture.CreatedUtc.AddMinutes(1).ToString('o')
if(Test-ReviewedEdge $approved $child 11){throw 'Reused parent PID accepted'}
Write-Host 'PASS exact parent-child evidence, redaction and fail-closed identity changes'

# Exercise the live orchestration functions with disposable, in-memory results only.
foreach($fn in 'Record-Gate','Measure-Gate','Record-Tasks','Get-Decision'){
  $rule=$tree.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $fn},$true)
  . ([scriptblock]::Create($rule.Extent.Text))
}
$gates=[ordered]@{}
$ctx=@{}
Measure-Gate ancestry 'Collect Security evidence' {throw 'OWNER_ANCESTRY_AUDIT_UNAVAILABLE'}
Measure-Gate processes 'Review exact identities' {$ctx.unsafe=$true} @('ancestry')
Measure-Gate inventory 'Read counters' { $ctx.inventory=1; 42 }
Measure-Gate provider 'Supply evidence' {throw 'credential=never-print-this'}
Measure-Gate workbook 'Read workbook' {'clear'}
Measure-Gate backups 'Verify proof' {5}
Measure-Gate leases 'Wait for drain' {throw 'Cycle changed'}
Record-Tasks @(@{checks=@{ok=$true};failed=@()},@{failed=@('TASK_READ_UNAVAILABLE')},@{checks=@{ok=$false};failed=@('state')}) ''
$decision=Get-Decision $gates
if($ctx.unsafe -or !$ctx.inventory -or $decision.ready -or $gates.backups.detail -ne 5 -or $gates.workbook.detail -ne 'clear' -or
   $gates.ancestry.blocker -cne 'OWNER_ANCESTRY_AUDIT_UNAVAILABLE' -or
   $decision.totals.PASS -ne 4 -or $decision.totals.FAIL -ne 2 -or $decision.totals.'NOT VERIFIED' -ne 3 -or
   $decision.totals.'BLOCKED BY DEPENDENCY' -ne 1 -or ($gates|ConvertTo-Json -Depth 8) -match 'never-print-this'){
  throw ($decision|ConvertTo-Json)
}
foreach($row in $gates.Values){
  if(!$row.at -or ($row.status -ne 'PASS' -and (!$row.blocker -or !$row.action))){throw 'Incomplete gate'}
}
if((Get-Decision @{}).ready -or (Get-Decision @{x=@{status='unknown'}}).ready){throw 'Incomplete summary accepted'}
Write-Host 'PASS independent collection, blocked dependencies, redaction, timestamps and totals'
