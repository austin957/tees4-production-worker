[CmdletBinding()]
param([Parameter(Mandatory)][ValidateSet('Preflight')][string]$Mode,[switch]$OwnerAttestation)
$portalReceipt=$null
$ErrorActionPreference='Stop'
$started=[datetime]::UtcNow
$gates=[ordered]@{}
function Passed($name,$detail) {
  $gates[$name]=@{status='PASS';at=[datetime]::UtcNow.ToString('o');detail=$detail}
}
function Require-PilotCondition($ok,$reason) { if (!$ok) { throw $reason } }
function Test-PilotPin($file,$hash) {
  $item=Get-Item -LiteralPath $file -Force
  Require-PilotCondition (!$item.PSIsContainer -and !($item.Attributes -band 1024) -and (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -eq $hash) "Pin mismatch $file"
}
function Confirm-Distribution($dir,$pins) {
  $parents=if($dir -eq $dist){@($base,$root,$dir)}else{@($PSScriptRoot,(Split-Path -Parent $dir),$dir)}
  foreach ($path in $parents) { Require-PilotCondition (!((Get-Item -LiteralPath $path -Force).Attributes -band 1024)) 'Reparse directory' }
  $files=@(Get-ChildItem -LiteralPath $dir -Recurse -Force)
  Require-PilotCondition (@($files | Where-Object { $_.Attributes -band 1024 }).Count -eq 0 -and @($files | Where-Object { !$_.PSIsContainer }).Count -eq $pins.Count) 'Inventory drift'
  foreach ($key in $pins.Keys) { Test-PilotPin (Join-Path $dir $key) $pins[$key] }
}
function Confirm-StandingOwnership {
 $binding=@{TEES4_NATIVE_CUTOVER_FILE="$base\native-b159fe9-standing.json";TEES4_NATIVE_CUTOVER_SHA256='8a311408a17bc94471e74ec5b09a46075ad5049aee477d69e96a2161ea968e33'}
 foreach($key in $binding.Keys){
  Require-PilotCondition ([Environment]::GetEnvironmentVariable($key,'User') -ceq $binding[$key]) 'Standing grant drift'
  Require-PilotCondition ($null -eq [Environment]::GetEnvironmentVariable($key,'Machine')) 'Machine override'
  $localValue=[Environment]::GetEnvironmentVariable($key,'Process')
  Require-PilotCondition ($null -eq $localValue -or $localValue -ceq $binding[$key]) 'Stale process override'
 }
 Test-PilotPin $binding.TEES4_NATIVE_CUTOVER_FILE 'FB7E7AB7A9488D90534993FBFB705E574A0FA8150BE6E8D394DB17E95448A0F5'
 Test-PilotPin "$base\native-b159fe9-fragments\description-202.json" 'B277B8A64E648EB460D0F151580726CF2D808A6B5517F84703225B0ED95920E9'
 Test-PilotPin "$base\native-b159fe9-fragments\description-202ls.json" 'D32296C5465B4D09CF9786156DFFD4671C4D835557E13BF0D7F6EA34ECAF8C0A'
 Test-PilotPin "$base\native-b159fe9-fragments\description-213.json" 'C7D240912A0C2D43888603E4DC591534B9CE4F564D3CEBD5FED1487650DA8363'
 Test-PilotPin "$base\native-b159fe9-fragments\description-235.json" '5490F5D7E01DE6DE8F21E22C2B00B7235E02488CEB5D9EEBF7696A5BED000766'
 Test-PilotPin "$base\native-b159fe9-fragments\description-320.json" '6CF85E0525109AE8EFD88358BC5ED9F052CED7565527B61B29DA06FDA4B6117E'
 Test-PilotPin "$base\native-b159fe9-fragments\description-320Y.json" '2668132B511412457B15320F377DC186C635C19C1A90BAF126EB4E04D2F5FD35'
 Test-PilotPin "$base\native-b159fe9-fragments\description-S105.json" '6201B204F42717E21F2242168737569E4A6BF837D02BB500149EEAC3E87B0525'
}
function Confirm-InstalledLaunchers {
 Test-PilotPin "$root\scripts\production-worker-cycle.mjs" '8388F61986763FDC53FFFEAB4F2F2EC63A3E4020AD051093BE60D9D4D213B5B5'
 Test-PilotPin "$root\scripts\invoke-production-cycle.ps1" '19D465383A7AA5D8D744947EECA880396FEB3A51318D7720653611DE7F853248'
}
$workerName='Tees4 Production Worker'
$workerPin='94D1E35678E82FA9A3D7C7ACBF97AAB2703F420572AD2031F75ECC50C65D723F'
function Get-TaskChecks($row,$now) {
  $expected=switch -CaseSensitive ($row.name) {
    'Tees4 Production Worker' { $workerPin }
    'Tees4 Production Artwork' { '74A2F5621AC2485160FA905DAA9C1CB45ACAADB2DB04149A216143062A0A56BD' }
    'Tees4 Production Artwork - Dry Run' { '14706325BC33184C881F2A1E522154ED8AAC881C1DB9E2D4DFC8A810B613EB23' }
    default { throw 'Unknown task' }
  }
  $dry=$row.name -ceq 'Tees4 Production Artwork - Dry Run'
  $enabled=$row.name -cne 'Tees4 Production Artwork'
  # The pinned enabled registrations omit Settings/Enabled. Never infer it from state alone.
  $xmlMatches=if($enabled){$row.xmlEnabled -ceq 'omitted'}else{$row.xmlEnabled -ceq 'false'}
  $expectedState=if($enabled){'Ready'}else{'Disabled'}
  $count=if($dry){0}else{1}
  $nextOK=if($dry){$null -eq $row.next}elseif($enabled){$row.next -is [datetime] -and $row.next -gt $now}else{$true}
  return [ordered]@{
    registration=($expected -cmatch '^[0-9A-F]{64}$' -and $row.xmlSha256 -ceq $expected)
    state=($row.state -ceq $expectedState)
    settingsEnabled=($row.settingsEnabled -is [bool] -and $row.settingsEnabled -eq $enabled)
    schedulerEnabled=($row.schedulerEnabled -is [bool] -and $row.schedulerEnabled -eq $enabled)
    xmlEnabled=$xmlMatches
    instances=($null -ne $row.instances -and $row.instances -eq 0)
    triggers=($null -ne $row.triggerCount -and $row.triggerCount -eq $count -and $row.xmlTriggerCount -eq $count)
    next=$nextOK
  }
}
function Read-Registrations {
  $state=@()
  $scheduler=New-Object -ComObject Schedule.Service
  $scheduler.Connect()
  foreach ($taskName in $workerName,'Tees4 Production Artwork','Tees4 Production Artwork - Dry Run') {
    try {
    $task=Get-ScheduledTask -TaskPath '\' -TaskName $taskName
    $info=$task|Get-ScheduledTaskInfo
    [xml]$xml=Export-ScheduledTask -TaskPath '\' -TaskName $taskName
    $pin=([BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($xml.DocumentElement.OuterXml)))).Replace('-','')
    $flag=$xml.SelectSingleNode("/*[local-name()='Task']/*[local-name()='Settings']/*[local-name()='Enabled']")
    $registration=$scheduler.GetFolder('\').GetTask($taskName)
    $row=@{name=$taskName;state=[string]$task.State;principal=$task.Principal.UserId;xmlSha256=$pin
      settingsEnabled=$task.Settings.Enabled;schedulerEnabled=$registration.Enabled
      xmlEnabled=$(if($null -eq $flag){'omitted'}else{$flag.InnerText})
      triggerCount=@($task.Triggers | Where-Object { $null -ne $_ }).Count
      xmlTriggerCount=$xml.SelectNodes("/*[local-name()='Task']/*[local-name()='Triggers']/*").Count
      executables=@($task.Actions | ForEach-Object { $_.Execute })
      cadence=@($task.Triggers | ForEach-Object { $_.Repetition.Interval })
      instances=$registration.GetInstances(0).Count;next=$info.NextRunTime;last=$info.LastRunTime}
    $row.checks=Get-TaskChecks $row (Get-Date)
    $row.failed=@($row.checks.Keys | Where-Object { $row.checks[$_] -ne $true })
    $state+=$row
    } catch { $state+=@{name=$taskName;failed=@('TASK_READ_UNAVAILABLE');line=$_.InvocationInfo.ScriptLineNumber} }
  }
  return $state
}
function Get-SafeProcessEvidence($identity) {
  $str=[string]$identity.ProcessId+'|'+$identity.CreatedUtc.ToString('o')+'|'+$identity.ExecutablePath+'|'+$identity.CommandLine
  $hash=([BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($str)))).Replace('-','').ToLowerInvariant()
  return @{pid=$identity.ProcessId;parent=$identity.ParentProcessId;createdUtc=$identity.CreatedUtc.ToString('o')
    executable=$identity.ExecutablePath;ownerSid=$identity.OwnerSid;session=$identity.SessionId;identitySha256=$hash}
}
function Test-ReviewedEdge($reviewed,$evidence,[int]$parentId) {
  if (!$evidence -or $parentId -le 0 -or $parentId -eq $evidence.pid -or
      !$reviewed.ContainsKey([int]$evidence.pid) -or !$reviewed.ContainsKey($parentId)) { return $false }
  $prior=$reviewed[[int]$evidence.pid]
  return ($evidence.parent -eq $parentId -and $prior.parent -eq $parentId -and
    $prior.identitySha256 -cmatch '^[a-f0-9]{64}$' -and $prior.identitySha256 -ceq $evidence.identitySha256 -and
    $prior.ownerSid -and $prior.ownerSid -ceq $evidence.ownerSid -and $prior.session -eq $evidence.session -and
    $reviewed[$parentId].createdUtc -cle $evidence.createdUtc)
}
function Read-Processes {
  $reviewed=@{}
  $detail=@{parents=@();children=@();operator=(Get-SafeProcessEvidence (Get-WorkerCallerIdentity -ProcessId $PID))}
  $gates[$current]=@{status='FAIL';detail=$detail}
  foreach($proc in @(Get-Process -Name node,powershell,pwsh,powershell_ise -ErrorAction SilentlyContinue)){
    if($proc.Id -eq $PID){continue}
    # The lightweight identity reader never populates ParentProcessId or OwnerSid.
    $ident=Get-WorkerCallerIdentity -ProcessId $proc.Id
    $record=Get-SafeProcessEvidence $ident
    $detail.parents+=$record
    Require-PilotCondition ($proc.StartTime.ToUniversalTime() -eq $ident.CreatedUtc -and @($known | Where-Object {$_.pid -eq $proc.Id -and $_.identitySha256 -ceq $record.identitySha256 -and $_.reason}).Count -eq 1) "Unreviewed process PID $($proc.Id)"
    Confirm-UnrelatedWorkerProcess -ReviewedIdentity $ident -Reason 'Reviewed exact process digest' | Out-Null
    $reviewed[[int]$ident.ProcessId]=$record
  }
  Assert-WorkerIdle | Out-Null
  if($OwnerAttestation){
    Assert-OwnerReceipt $portalReceipt (Read-OwnerEvidence $portalPins) $portalPins ([datetime]::UtcNow)
    # The two existing approvals still require their reviewed inventory matches.
    Require-PilotCondition ($reviewed.ContainsKey(19120) -and $reviewed.ContainsKey(20764)) 'OWNER_ROOT_MISSING'
    $console=@($portalReceipt.evidence.targets|Where-Object {$_.pid -eq 2696})
    Require-PilotCondition ($console.Count -eq 1 -and $console[0].parent -eq 19120) 'OWNER_CONSOLE_MISMATCH'
    $reviewed[2696]=$console[0]
  }
  $snapshot=@((Get-Counter -Counter '\Process(*)\Creating Process ID','\Process(*)\ID Process' -ErrorAction Stop).CounterSamples)
  Require-PilotCondition ($snapshot.Count -gt 0) 'No child process coverage'
  $ids=@($reviewed.Keys)+$PID
  $children=@($snapshot | Where-Object { $_.Path.EndsWith('\creating process id',[StringComparison]::OrdinalIgnoreCase) -and $_.RawValue -in $ids })
  foreach($item in $children){
    $peer=$item.Path.Substring(0,$item.Path.LastIndexOf('\'))+'\ID Process'
    $match=@($snapshot | Where-Object { $_.Path -ieq $peer })
    $edge=@{parent=[int]$item.RawValue;matches=$match.Count;reviewed=$false;reason='COUNTER_AMBIGUOUS'}
    $detail.children+=$edge
    if($match.Count -ne 1){continue}
    $edge.pid=[int]$match[0].RawValue
    try {
      $actual=Get-WorkerCallerIdentity -ProcessId $edge.pid
      $edge.identity=Get-SafeProcessEvidence $actual
      $edge.reviewed=Test-ReviewedEdge $reviewed $edge.identity $edge.parent
      $edge.reason=if($edge.reviewed){'EXACT_REVIEWED_PAIR'}else{'REVIEW_REQUIRED'}
      if($OwnerAttestation -and $edge.reviewed -and $edge.pid -eq 2696){$edge.reason='OWNER_ATTESTED'}
    } catch { $edge.reason='IDENTITY_UNAVAILABLE' }
  }
  Require-PilotCondition (@($detail.children | Where-Object { !$_.reviewed }).Count -eq 0) 'Child process requires review'
  foreach($id in $ids){
    $fresh=Get-SafeProcessEvidence (Get-WorkerCallerIdentity -ProcessId $id)
    $prior=if($id -eq $PID){$detail.operator}else{$reviewed[$id]}
    Require-PilotCondition ($fresh.identitySha256 -ceq $prior.identitySha256 -and $fresh.parent -eq $prior.parent -and
      $fresh.ownerSid -ceq $prior.ownerSid -and $fresh.session -eq $prior.session) 'Process list changed'
    $samples=@($snapshot|Where-Object {$_.Path.EndsWith('\id process',[StringComparison]::OrdinalIgnoreCase) -and $_.RawValue -eq $id})
    Require-PilotCondition ($samples.Count -eq 1) 'Incomplete process counters'
    $parentPath=$samples[0].Path.Substring(0,$samples[0].Path.LastIndexOf('\'))+'\Creating Process ID'
    Require-PilotCondition (@($snapshot|Where-Object {$_.Path -ieq $parentPath -and $_.RawValue -eq $fresh.parent}).Count -eq 1) 'Parent counter changed'
  }
  Assert-WorkerIdle | Out-Null
  if($OwnerAttestation){Assert-OwnerReceipt $portalReceipt (Read-OwnerEvidence $portalPins) $portalPins ([datetime]::UtcNow)}
  return $detail
}
function Read-Observer {
  $start=[Diagnostics.ProcessStartInfo]::new()
  $start.UseShellExecute=$false
  $start.RedirectStandardOutput=$true
  $start.RedirectStandardError=$true
  $start.FileName=$node
  $start.Arguments='--permission --allow-fs-read=* --disable-warning=ExperimentalWarning "'+$PSScriptRoot+'\live-observer.mjs"'
  $start.EnvironmentVariables.Clear()
  foreach($key in 'SystemRoot','LOCALAPPDATA','TEMP','TMP','USERPROFILE'){
    $start.EnvironmentVariables[$key]=[Environment]::GetEnvironmentVariable($key)
  }
  Require-PilotCondition ($env:LOCALAPPDATA -ieq 'C:\Users\austi\AppData\Local') 'Unexpected local data'
  foreach($key in 'GOOGLE_APPLICATION_CREDENTIALS','TEES4_SHOPIFY_CLIENT_ID','TEES4_SHOPIFY_CLIENT_SECRET','TEES4_SHOPIFY_DOMAIN','TEES4_SHOPIFY_SHOP_ID','TEES4_SHOPIFY_API_VERSION'){
    $value=$p.Environment[$key]
    if(!$value){$value=[Environment]::GetEnvironmentVariable($key)}
    if($value){$start.EnvironmentVariables[$key]=$value}
  }
  $start.EnvironmentVariables['artworkWorker']=$p.Environment['TEES4_DATABASE']
  $start.EnvironmentVariables['artworkQueue']=$p.Environment['TEES4_PRODUCTION_QUEUE_DATABASE']
  $child=[Diagnostics.Process]::Start($start)
  $output=$child.StandardOutput.ReadToEndAsync()
  $errors=$child.StandardError.ReadToEndAsync()
  Require-PilotCondition ($child.WaitForExit(150000) -and $child.ExitCode -eq 0) 'Observer incomplete'
  return ($output.Result | ConvertFrom-Json)
}
function Record-Gate($key,$status,$reason,$detail,$action) {
  if($status -cnotin 'PASS','FAIL','NOT VERIFIED','BLOCKED BY DEPENDENCY'){throw 'Invalid status'}
  $gates[$key]=[ordered]@{status=$status;at=[datetime]::UtcNow.ToString('o');detail=$detail
    blocker=$(if($status -cne 'PASS'){$reason}else{''})
    action=$(if($status -cne 'PASS'){$action}else{''})}
}
function Measure-Gate($current,$action,[scriptblock]$check,$needs=@()){
  $missing=@($needs | Where-Object { $gates[$_].status -cne 'PASS' })
  if($missing.Count){
    Record-Gate $current 'BLOCKED BY DEPENDENCY' ($missing -join ', ') $null "Resolve $($missing -join ', ') then repeat assessment"
    return
  }
  try {
    $value=$check.InvokeReturnAsIs()
    Record-Gate $current 'PASS' '' $value ''
  }catch{
    $err=$_.Exception
    while($err.InnerException){$err=$err.InnerException}
    $code=$err.Message
    $status='FAIL'
    if($code -cnotmatch '^(OWNER_[A-Z_0-9]+|Unreviewed process PID [0-9,]+|Child process requires review|Cycle changed|No child process coverage|Process list changed|Incomplete process counters|Parent counter changed|Already consumed|Invalid manifests|Standing grant drift|Machine override|Profile cutover input|Unexpected Node|Stale process override|Reparse directory|Inventory drift|Operator rejected|Observer incomplete|Unexpected local data|External clearance expired)$'){
      if($code.StartsWith('Pin mismatch ')){$code='PIN_MISMATCH '+[IO.Path]::GetFileName($code)}
      else{$status='NOT VERIFIED';$code=$err.GetType().Name+' '+$_.InvocationInfo.ScriptLineNumber}
    }
    if($code -match 'UNAVAILABLE|INCOMPLETE|Observer incomplete'){$status='NOT VERIFIED'}
    if($current -eq 'external'){$code='External QUIET attestation not supplied';$status='NOT VERIFIED'}
    Record-Gate $current $status $code $gates[$current].detail $action
  }
}
function Record-Tasks($rows,$suffix){
  $i=0
  foreach($key in 'workerTask','artworkTask','dryRunTask'){
    $row=$rows[$i++]
    if(!$row -or !$row.checks){$state='NOT VERIFIED'}
    elseif(@($row.failed).Count){$state='FAIL'}else{$state='PASS'}
    Record-Gate ($key+$suffix) $state $(if(!$row.checks){'TASK_READ_UNAVAILABLE'}else{$row.failed -join ', '}) $row 'Operator: compare pinned registration and wait for idle state'
  }
}
function Read-Inventory {
  $snapshot=@((Get-Counter -Counter '\Process(*)\Creating Process ID','\Process(*)\ID Process' -ErrorAction Stop).CounterSamples)
  $map=@{}
  foreach($item in $snapshot){
    if($item.Status -notin 0,1){throw 'Incomplete process counters'}
    $prefix=$item.Path.Substring(0,$item.Path.LastIndexOf('\'))
    if(!$map.ContainsKey($prefix)){$map[$prefix]=@{}}
    $key=if($item.Path.EndsWith('\ID Process',[StringComparison]::OrdinalIgnoreCase)){'pid'}else{'parent'}
    if($map[$prefix].ContainsKey($key)){throw 'Incomplete process counters'}
    $map[$prefix][$key]=[int]$item.RawValue
  }
  Require-PilotCondition ($map.Count -gt 0 -and !@($map.Values|Where-Object {$_.Count -ne 2}).Count) 'Incomplete process counters'
  return @($map.Values|Where-Object {$_.pid -gt 0})
}
function Get-Decision($items){
  $totals=[ordered]@{}
  foreach($status in 'PASS','FAIL','NOT VERIFIED','BLOCKED BY DEPENDENCY'){
    $totals[$status]=@($items.Values|Where-Object {$_.status -ceq $status}).Count
  }
  return @{totals=$totals;ready=($items.Count -gt 0 -and $totals.PASS -eq $items.Count)}
}

try {
  $gates.identity=@{status='FAIL';computer=$env:COMPUTERNAME;powerShell=$PSVersionTable.PSVersion.ToString();pid=$PID}
$me=[Security.Principal.WindowsIdentity]::GetCurrent()
Require-PilotCondition ($PSVersionTable.PSVersion.Major -eq 5 -and $PSVersionTable.PSVersion.Minor -eq 1 -and $env:COMPUTERNAME -eq 'PRINTHOST' -and $me.Name -eq 'PRINTHOST\austi') 'Expected PRINTHOST Windows PowerShell 5.1'
Require-PilotCondition ($env:COMPUTERNAME -eq 'PRINTHOST' -and $me.Name -eq 'PRINTHOST\austi' -and ([Security.Principal.WindowsPrincipal]::new($me)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) 'Wrong identity'
Require-PilotCondition ($PSVersionTable.PSVersion.Major -eq 5 -and $PSVersionTable.PSVersion.Minor -eq 1 -and [Environment]::UserInteractive -and (Get-Process -Id $PID).SessionId -eq 1 -and $Host.Name -eq 'ConsoleHost') 'Interactive PS 5.1 required'
Require-PilotCondition ((whoami.exe /groups /fo csv /nh | Select-String 'S-1-16-12288') -and (Get-Process -Id $PID).ProcessName -eq 'powershell') 'High-integrity Windows PowerShell required'
  Record-Gate identity 'PASS' '' @{user=$me.Name;computer=$env:COMPUTERNAME;pid=$PID;version=$PSVersionTable.PSVersion.ToString();session=1;high=$true} ''
} catch {
  Record-Gate identity 'FAIL' 'Operator is not the pinned elevated interactive session' $null 'Use PRINTHOST\austi Administrator Windows PowerShell 5.1 console session 1'
}
$base='C:\Users\austi\AppData\Local\Tees4-Production-Worker'
$root="$base\shopify-pilot-50d6363"
$dist="$root\dist"
$used=Join-Path -Path $root -ChildPath 'install-once-d447e96.used'
$manifest=Join-Path $PSScriptRoot 'candidate.json'

$repo="$PSScriptRoot\candidate-src"
$ctx=@{}
$old=@{}
$new=@{}
$fix='Codex: compare the release against its reviewed hash pins. Do not replace pins to match drift.'
$live='Operator: inspect live evidence and rerun after the writer drains naturally.'
$processAction='Operator: review exact process identities and restore authoritative ancestry evidence. No PID exemptions.'
Measure-Gate installer $fix {
  Test-PilotPin "$PSScriptRoot\Install-Maintenance.ps1" '1E4014341547F66184F4FCA7566E60AFE58C7AE4927AF4395D0D68443C1F641B'

  (Get-FileHash -LiteralPath "$PSScriptRoot\Install-Maintenance.ps1").Hash
}
Measure-Gate unusedInstaller $fix { Require-PilotCondition (!(Test-Path -LiteralPath $used)) 'Already consumed' } @('identity')
Measure-Gate candidateManifest $fix {
Test-PilotPin $manifest '582A97C82A49739C71A6DD3A0C3D905181A1EC7EE50D3C986EF781A8DB9DE1E4'
(Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json).files | ForEach-Object { $new[$_.file]=$_.sha256 }
  Require-PilotCondition ($new.Count -eq 215) 'Invalid manifests'
  (Get-FileHash -LiteralPath $manifest).Hash
}
Measure-Gate rollbackManifest $fix {
Test-PilotPin "$PSScriptRoot\rollback.json" '0B8E4E557BC6067F4324C8930F8B088AE5237E444BFC56DF2F6262E268C5FBB5'
(Get-Content -LiteralPath "$PSScriptRoot\rollback.json" -Raw | ConvertFrom-Json).files | ForEach-Object { $old[$_.file]=$_.sha256 }
  Require-PilotCondition ($old.Count -eq 215) 'Invalid manifests'
  (Get-FileHash -LiteralPath "$PSScriptRoot\rollback.json").Hash
}
Measure-Gate rollbackArchive $fix {
Test-PilotPin "$PSScriptRoot\rollback.zip" '6F9451E813F1BD060CEACD5E2C067DF20DA3C8B0909486D56432D082106774B6'
 }
Measure-Gate candidateArchive $fix {
Test-PilotPin "$PSScriptRoot\candidate.zip" '3F133E25CAA1504398A9BB5D7715FCB7A58694703B01B1F5E4AB79675A79A9BC'
}
Measure-Gate candidate $fix { Confirm-Distribution "$repo\dist" $new; $new.Count } @('candidateManifest')
Measure-Gate rollback $fix { Confirm-Distribution "$PSScriptRoot\rollback-check" $old; $old.Count } @('rollbackManifest')
Measure-Gate runtime $fix { Confirm-Distribution $dist $old; $old.Count } @('identity','rollbackManifest')
Measure-Gate launchers $fix { Confirm-InstalledLaunchers; 2 } @('identity')
Measure-Gate standingOwnership $fix { Confirm-StandingOwnership } @('identity')
Measure-Gate observerPins $fix {
  Test-PilotPin "$PSScriptRoot\live-observer.mjs" '41B8F3CCACC1816F9B6F01B6C8F72712FD56FE6400CCECA1A7F99916D7CB7D70'
Test-PilotPin "$repo/scripts/pr35-release-preflight.mjs" 'E54822D797A1691334AD84A800E4E64C34DD23F181545C0F34B71BC1EF732A8A'
Test-PilotPin "$repo/scripts/read-pr35-provider-diagnostic.mjs" 'D32B64E8F312BA10E22F12129B11B1442D99B0736147CFCD18B41D688BE2BB51'
Test-PilotPin "$repo/scripts/pr35-legacy-artwork-settlement.mjs" 'EBF1AAE9D43C423C3DE53797EAB7BF0C05C7D1E10013AB754019802CD364969E'
Test-PilotPin "$repo/src/export-group-inventory.mjs" '726801AF0948FDC54ECE3256B3D5B92622804E27B0BE568AE5D93C0D6E20ED8C'
Test-PilotPin "$repo/src/quarantine-6240.mjs" 'E1068FE6C6F183B481BAA6F913AE353BA4B3B46B1AE6903BADBEB5132E3DC9C6'
Test-PilotPin "$repo/src/pr35-legacy-artwork-settlement.mjs" '99704A128605C1EB542251EC8D25662C690542E26208B87DA04A76FA95EC0CF0'
}
Measure-Gate processPins $fix {
Test-PilotPin "$repo/scripts/production-worker-idle.ps1" '6CBF7397C5E36BC21760B7206C1024B4391C96CA4662A19058E97FFF7EE8CADC'
Test-PilotPin "$repo/reviewed.json" '0D81DFA89B6213F42D3C75B593F0F8A6CA2389F1751BF47DEE9F0DA02CC059A3'
}
$keys='configuration','reader','databases','integrity_worker','integrity_workerQueue','integrity_artworkJournal','integrity_sheetCheckpoint','integrity_shopifyIdentity','integrity_artworkWorker','integrity_artworkQueue','leases','spreadsheetWrites','shopifyWrites','driveUploads','quarantine6240','quarantine6268','capacity','workbook','drive','shopify','provider','backups'
if($gates.identity.status -ceq 'PASS'){
  Measure-Gate registrations $live { $ctx.first=@(Read-Registrations); $ctx.first.Count }
  Record-Tasks @($ctx.first) ''
  Measure-Gate inventory $processAction { Read-Inventory }
  Measure-Gate profile $fix {
    $ctx.profile=Import-Clixml -LiteralPath "$base\artwork-scheduler\profile.clixml"
    Require-PilotCondition ($ctx.profile.Node -ieq 'C:\Program Files\nodejs\node.exe') 'Unexpected Node'
  }
  $p=$ctx.profile
  $node=$p.Node
  Measure-Gate profileOwnership $fix {
    foreach($key in 'TEES4_NATIVE_CUTOVER_FILE','TEES4_NATIVE_CUTOVER_SHA256'){
      Require-PilotCondition (!$p.Environment[$key]) 'Profile cutover input'
    }
  } @('profile')
  Measure-Gate identityReader $fix {
    $ctx.known=Get-Content "$repo\reviewed.json" -Raw | ConvertFrom-Json
  } @('processPins')
  $known=$ctx.known
  if($gates.identityReader.status -ceq 'PASS'){
    try{. "$repo\scripts\production-worker-idle.ps1"}
    catch{Record-Gate identityReader 'NOT VERIFIED' 'Identity reader unavailable' $null $fix}
  }
  Measure-Gate processIdentities $processAction {
    $rows=@(foreach($proc in @(Get-Process -Name node,powershell,pwsh,powershell_ise -ErrorAction SilentlyContinue)){
      try {
        $idn=Get-WorkerCallerIdentity -ProcessId $proc.Id
        $safe=Get-SafeProcessEvidence $idn
        $safe.stable=($proc.StartTime.ToUniversalTime() -eq $idn.CreatedUtc)
        $safe.review=if($proc.Id -eq $PID){'OPERATOR'}elseif(@($known | Where-Object {$_.pid -eq $proc.Id -and $_.identitySha256 -ceq $safe.identitySha256 -and $_.reason}).Count -eq 1){'EXACT_DIGEST_FOUND'}else{'REVIEW_REQUIRED'}
        $safe
      }catch{@{pid=$proc.Id;stable=$false}}
    })
    $gates[$current]=@{detail=$rows}
    Require-PilotCondition ($rows.Count -gt 0 -and !@($rows|Where-Object {!$_.stable}).Count) 'Process list changed'
    $unknown=@($rows|Where-Object {$_.review -eq 'REVIEW_REQUIRED'}|ForEach-Object {$_.pid})
    if($unknown.Count){throw ('Unreviewed process PID '+($unknown -join ','))}
    $rows
  } @('identityReader')
  if($OwnerAttestation){
    Measure-Gate ownerPins $fix {
    Test-PilotPin "$PSScriptRoot\portal-owner.ps1" '85ED5FE0396F3CF856231032363B6ABBDE4478950DB30B8CF915E794AD734BDB'
    Test-PilotPin "$PSScriptRoot\owner-pins.json" '1624A948BB2715F71E3BD0BB09BBAB55682E747DC920376C140BB41950C86C2A'
    }
    if($gates.ownerPins.status -ceq 'PASS'){
      try {
        . "$PSScriptRoot\portal-owner.ps1"
        $portalPins=Get-Content "$PSScriptRoot\owner-pins.json" -Raw | ConvertFrom-Json
      }catch{Record-Gate ownerPins 'NOT VERIFIED' 'Portal helper unavailable' $null $fix}
    }
    Measure-Gate ancestry $processAction { Read-BootEvidence } @('ownerPins')
    if($gates.ancestry.status -cne 'PASS'){
      Measure-Gate auditDiagnostic $processAction {
        $diagnostic="$PSScriptRoot\..\..\scripts\Read-PortalAncestry.ps1"
        Test-PilotPin $diagnostic 'C24560379864F4D9D9FA111A0C8F435193E1499C5B0185CDF96755FB91EF2104'
        $audit= & "$PSScriptRoot\..\..\scripts\Read-PortalAncestry.ps1" | ConvertFrom-Json
        Require-PilotCondition ($audit.clearance -ceq 'HOLD') 'Operator rejected'
        $audit
      } @('ownerPins')
    }
    Measure-Gate ownerReview $processAction {
      $ctx.receipt=Request-PortalOwnerEvidence $portalPins
      $ctx.receipt
    } @('identityReader','ancestry')
    $portalReceipt=$ctx.receipt
  }
  $requirements=@('identityReader')
  if($OwnerAttestation){$requirements+='ownerReview'}
  Measure-Gate processes $processAction { Read-Processes } $requirements
  Measure-Gate external 'Operator: independently verify 26 inactive overlaps, zero jobs, affiliate and SKU paused, and no competing writers before QUIET' {
    $quiet=Read-Host 'Only if 26 Hextom overlaps inactive, queued/running/throttled zero, affiliate and SKU paused and no other writers, enter QUIET. Otherwise press Enter'
    if($quiet -cne 'QUIET'){throw 'No attestation'}
    $ctx.quiet=[datetime]::UtcNow
    $ctx.quiet.ToString('o')
  }
  Measure-Gate observer $fix {
    $ctx.data=Read-Observer
    Require-PilotCondition ($null -ne $ctx.data) 'Observer incomplete'
  } @('observerPins','candidate','profile')
  foreach($key in $keys){
    $entry=$ctx.data.$key
    $action=switch -Regex ($key){
      '^backups$' {'Operator: supply five matching verified receipts and paired restore proof. No backup creation during diagnostics.';break}
      '^provider$' {'Operator: supply current hash-bound complete provider readback and pagination evidence within five minutes.';break}
      '^quarantine' {'Codex: compare both pinned quarantine identities against retained journal evidence.';break}
      '^(drive|workbook|shopify)$' {'Operator: verify read access, pinned identity and active locks. Codex: inspect reader error if access is valid.';break}
      '^integrity|^configuration|^reader' {'Codex: inspect exact database path, schema and integrity failure without writing.';break}
      default {$live}
    }
    if($gates.observer.status -cne 'PASS'){
      Record-Gate $key 'BLOCKED BY DEPENDENCY' 'observer' $null $fix
    }elseif($entry.status -cnotin 'PASS','FAIL','NOT VERIFIED','BLOCKED BY DEPENDENCY' -or !$entry.at){
      Record-Gate $key 'NOT VERIFIED' 'Missing observer result' $null $fix
    }else{
      $reason=if($entry.reason){$entry.reason}
      elseif($key -eq 'capacity'){"active gates=$($entry.active), used=$($entry.used), max=880"}
      elseif($key -eq 'workbook'){"metadata=$($entry.metadataId), state=$($entry.state)"}
      elseif($key -eq 'databases'){@($entry.checks.PSObject.Properties|Where-Object {!$_.Value.ok}|ForEach-Object {$_.Name+' '+($_.Value.blockers|ConvertTo-Json -Compress)}) -join ', '}
      else{"Inspect $key detail for blockers, activity or drift"}
      if(!$reason){$reason="Review $key evidence and quarantine details"}
      Record-Gate $key $entry.status $reason $entry $action
      $gates[$key].at=$entry.at
    }
  }
  Measure-Gate recheck $processAction { Read-Processes } @('processes')
  Measure-Gate finalRegistrations $live { $ctx.last=@(Read-Registrations); $ctx.last.Count }
  Record-Tasks @($ctx.last) 'Final'
  Measure-Gate cycle $live {
    Require-PilotCondition ($ctx.first[0].last -eq $ctx.last[0].last -and $ctx.first[0].next -eq $ctx.last[0].next) 'Cycle changed'
  } @('workerTask','workerTaskFinal')
  if($ctx.last -and $ctx.last[0].next -is [datetime]){
    $seconds=[math]::Floor(($ctx.last[0].next-(Get-Date)).TotalSeconds)
    Record-Gate margin $(if($seconds -gt 180){'PASS'}else{'FAIL'}) "$seconds seconds remaining" @{next=$ctx.last[0].next.ToUniversalTime().ToString('o');seconds=$seconds} 'Operator: rerun with more than 180 seconds before trigger'
  }else{Record-Gate margin 'BLOCKED BY DEPENDENCY' 'Worker next execution unavailable' $null $live}
  if($ctx.quiet -and ([datetime]::UtcNow-$ctx.quiet).TotalSeconds -ge 180){
    Record-Gate external 'NOT VERIFIED' 'External clearance expired' $null $live
  }
}else{
  $restricted=@('registrations','workerTask','artworkTask','dryRunTask','inventory','processIdentities','profile','profileOwnership','identityReader','processes','external','observer','recheck','finalRegistrations','workerTaskFinal','artworkTaskFinal','dryRunTaskFinal','cycle','margin')
  if($OwnerAttestation){$restricted+=@('ownerPins','ancestry','ownerReview')}
  foreach($k in $restricted+$keys){
    Record-Gate $k 'BLOCKED BY DEPENDENCY' 'identity' $null 'Repeat in the verified operator console'
  }
}
if($gates.provider.status -ceq 'PASS'){
  try{
    $age=([datetimeoffset]::UtcNow-[datetimeoffset]::Parse($gates.provider.detail.observedAt)).TotalSeconds
    if($age -lt 0 -or $age -ge 300){throw 'expired'}
  }catch{Record-Gate provider 'NOT VERIFIED' 'Provider evidence expired or invalid' $gates.provider.detail $gates.provider.action
    $gates.provider.action='Operator: supply fresh verified provider evidence'}
}
$summary=Get-Decision $gates
$ready=$summary.ready
$reviewState=if(!$OwnerAttestation){'STANDARD'}elseif($null -ne $portalReceipt -and $gates.ownerReview.status -ceq 'PASS'){'OWNER_ATTESTED'}else{'OWNER_REVIEW_INCOMPLETE'}
$report=[ordered]@{mode='Preflight';processReview=$reviewState;started=$started.ToString('o');finished=[datetime]::UtcNow.ToString('o')
  decision=$(if($ready){'READY FOR OWNER REVIEW'}else{'NO-GO'});installationAuthorized=$false;gates=$gates;totals=$summary.totals;requiredApproval='Separate owner installation authorization after fresh safety checks'}

Write-Host 'Gate | Status | Evidence UTC | Blocker | Required action'
foreach($key in $gates.Keys){
  $g=$gates[$key]
  $g['operatorRerun']=($key -notin 'installer','candidateManifest','rollbackManifest','rollbackArchive','candidateArchive','candidate','rollback','observerPins','processPins')
  Write-Host "$key | $($g.status) | $($g.at) | $($g.blocker) | $($g.action)"
}
Write-Host ($summary.totals|ConvertTo-Json -Compress)
Write-Host $report.decision
$report|ConvertTo-Json -Depth 16
