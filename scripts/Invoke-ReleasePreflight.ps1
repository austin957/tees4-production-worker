[CmdletBinding()]
param([Parameter(Mandatory)][ValidateSet('Preflight')][string]$Mode)
$ErrorActionPreference='Stop'
$started=[datetime]::UtcNow
$gates=[ordered]@{}
foreach ($name in 'identity','package','runtime','tasks','processes','databases','capacity','workbook','drive','shopify','provider','backups','external','margin','recheck') {
  $gates[$name]=@{status='NOT VERIFIED'}
}
$current='identity'
function Passed($name,$detail) {
  $gates[$name]=@{status='PASS';at=[datetime]::UtcNow.ToString('o');detail=$detail}
}
function Require-PilotCondition($ok,$reason) { if (!$ok) { throw $reason } }
function Test-PilotPin($file,$hash) {
  $item=Get-Item -LiteralPath $file -Force
  Require-PilotCondition (!$item.PSIsContainer -and !($item.Attributes -band 1024) -and (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -eq $hash) "Pin mismatch $file"
}
function Confirm-Distribution($dir,$pins) {
  foreach ($path in @($base,$root,$dir)) { Require-PilotCondition (!((Get-Item -LiteralPath $path -Force).Attributes -band 1024)) 'Reparse directory' }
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
 Confirm-StandingOwnership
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
    $gates.tasks=@{status='FAIL';detail=$state}
    Require-PilotCondition ($row.failed.Count -eq 0) "Registration mismatch $taskName"
  }
  return $state
}
function Read-Processes {
 $parents=@{}
 foreach($proc in @(Get-Process -Name node,powershell,pwsh,powershell_ise -ErrorAction SilentlyContinue)){
  if($proc.Id -eq $PID){continue}
  $ident=Get-WorkerProcessIdentity -ProcessId $proc.Id
  $str=[string]$ident.ProcessId+'|'+$ident.CreatedUtc.ToString('o')+'|'+$ident.ExecutablePath+'|'+$ident.CommandLine
  $hash=([BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($str)))).Replace('-','').ToLowerInvariant()
  Require-PilotCondition ($proc.StartTime.ToUniversalTime() -eq $ident.CreatedUtc -and @($known | Where-Object {$_.pid -eq $proc.Id -and $_.identitySha256 -ceq $hash -and $_.reason}).Count -eq 1) "Unreviewed process PID $($proc.Id)"
  Confirm-UnrelatedWorkerProcess -ReviewedIdentity $ident -Reason 'Reviewed exact process digest'
  $parents[[int]$ident.ProcessId]=[int]$ident.ParentProcessId
 }
 Assert-WorkerIdle | Out-Null
  $snapshot=@((Get-Counter -Counter '\Process(*)\Creating Process ID','\Process(*)\ID Process' -ErrorAction Stop).CounterSamples)
  Require-PilotCondition ($snapshot.Count -gt 0) 'No child process coverage'
  $ids=@(Get-Process -Name node,powershell,pwsh,powershell_ise -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
  Require-PilotCondition ($ids.Count -eq ($parents.Count+1) -and $PID -in $ids) 'Process list changed'
  $children=@($snapshot | Where-Object { $_.Path.EndsWith('\creating process id',[StringComparison]::OrdinalIgnoreCase) -and $_.RawValue -in $ids })
  foreach($item in $children){
    $peer=$item.Path.Substring(0,$item.Path.LastIndexOf('\'))+'\ID Process'
    $match=@($snapshot | Where-Object { $_.Path -ieq $peer })
    Require-PilotCondition ($match.Count -eq 1 -and $parents.ContainsKey([int]$match[0].RawValue) -and
      $parents[[int]$match[0].RawValue] -eq $item.RawValue -and $parents.ContainsKey([int]$item.RawValue)) 'Child process requires review'
  }
  Assert-WorkerIdle | Out-Null
  return @{reviewedPids=$ids;childCount=$children.Count}
}
try {
  $gates.identity=@{status='FAIL';computer=$env:COMPUTERNAME;powerShell=$PSVersionTable.PSVersion.ToString();pid=$PID}
$me=[Security.Principal.WindowsIdentity]::GetCurrent()
Require-PilotCondition ($PSVersionTable.PSVersion.Major -eq 5 -and $PSVersionTable.PSVersion.Minor -eq 1 -and $env:COMPUTERNAME -eq 'PRINTHOST' -and $me.Name -eq 'PRINTHOST\austi') 'Expected PRINTHOST Windows PowerShell 5.1'
Require-PilotCondition ($env:COMPUTERNAME -eq 'PRINTHOST' -and $me.Name -eq 'PRINTHOST\austi' -and ([Security.Principal.WindowsPrincipal]::new($me)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) 'Wrong identity'
Require-PilotCondition ($PSVersionTable.PSVersion.Major -eq 5 -and $PSVersionTable.PSVersion.Minor -eq 1 -and [Environment]::UserInteractive -and (Get-Process -Id $PID).SessionId -eq 1 -and $Host.Name -eq 'ConsoleHost') 'Interactive PS 5.1 required'
Require-PilotCondition ((whoami.exe /groups /fo csv /nh | Select-String 'S-1-16-12288') -and (Get-Process -Id $PID).ProcessName -eq 'powershell') 'High-integrity Windows PowerShell required'
  Passed identity @{user=$me.Name;computer=$env:COMPUTERNAME;pid=$PID;version=$PSVersionTable.PSVersion.ToString();session=1;high=$true}
  $current='package'
  Require-PilotCondition ($Mode -ceq 'Preflight') 'Invalid mode'
  Test-PilotPin "$PSScriptRoot\Install-Maintenance.ps1" '1E4014341547F66184F4FCA7566E60AFE58C7AE4927AF4395D0D68443C1F641B'
  Test-PilotPin "$PSScriptRoot\live-observer.mjs" 'BBAB83DE9B7C79E184129B116A7FA5C9BC440CCE214000BABCCB6F85F0247EA7'
$base='C:\Users\austi\AppData\Local\Tees4-Production-Worker'
$root="$base\shopify-pilot-50d6363"
$dist="$root\dist"
$used=Join-Path -Path $root -ChildPath 'install-once-d447e96.used'
$manifest=Join-Path $PSScriptRoot 'candidate.json'
Test-PilotPin $manifest '582A97C82A49739C71A6DD3A0C3D905181A1EC7EE50D3C986EF781A8DB9DE1E4'
Test-PilotPin "$PSScriptRoot\rollback.json" '0B8E4E557BC6067F4324C8930F8B088AE5237E444BFC56DF2F6262E268C5FBB5'
Test-PilotPin "$PSScriptRoot\rollback.zip" '6F9451E813F1BD060CEACD5E2C067DF20DA3C8B0909486D56432D082106774B6'
Test-PilotPin "$PSScriptRoot\candidate.zip" '3F133E25CAA1504398A9BB5D7715FCB7A58694703B01B1F5E4AB79675A79A9BC'
$old=@{}
(Get-Content -LiteralPath "$PSScriptRoot\rollback.json" -Raw | ConvertFrom-Json).files | ForEach-Object { $old[$_.file]=$_.sha256 }
$new=@{}
(Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json).files | ForEach-Object { $new[$_.file]=$_.sha256 }
Require-PilotCondition ($old.Count -eq 215 -and $new.Count -eq 215) 'Invalid manifests'
$repo=(Resolve-Path "$PSScriptRoot\candidate-src").Path
Require-PilotCondition (!(Test-Path -LiteralPath $used)) 'Already consumed'
Test-PilotPin "$repo/scripts/production-worker-idle.ps1" '6CBF7397C5E36BC21760B7206C1024B4391C96CA4662A19058E97FFF7EE8CADC'
Test-PilotPin "$repo/scripts/pr35-release-preflight.mjs" 'E54822D797A1691334AD84A800E4E64C34DD23F181545C0F34B71BC1EF732A8A'
Test-PilotPin "$repo/scripts/read-pr35-provider-diagnostic.mjs" 'D32B64E8F312BA10E22F12129B11B1442D99B0736147CFCD18B41D688BE2BB51'
Test-PilotPin "$repo/scripts/pr35-legacy-artwork-settlement.mjs" 'EBF1AAE9D43C423C3DE53797EAB7BF0C05C7D1E10013AB754019802CD364969E'
Test-PilotPin "$repo/src/export-group-inventory.mjs" '726801AF0948FDC54ECE3256B3D5B92622804E27B0BE568AE5D93C0D6E20ED8C'
Test-PilotPin "$repo/src/quarantine-6240.mjs" 'E1068FE6C6F183B481BAA6F913AE353BA4B3B46B1AE6903BADBEB5132E3DC9C6'
Test-PilotPin "$repo/src/pr35-legacy-artwork-settlement.mjs" '99704A128605C1EB542251EC8D25662C690542E26208B87DA04A76FA95EC0CF0'
Test-PilotPin "$repo/reviewed.json" '0D81DFA89B6213F42D3C75B593F0F8A6CA2389F1751BF47DEE9F0DA02CC059A3'
Confirm-Distribution "$repo\dist" $new
  Confirm-Distribution "$PSScriptRoot\rollback-check" $old
  Passed package @{candidate=$new.Count;rollback=$old.Count;installer=(Get-FileHash "$PSScriptRoot\Install-Maintenance.ps1").Hash}
  $current='runtime'
  Confirm-Distribution $dist $old
  Confirm-InstalledLaunchers
  Passed runtime @{installed=$old.Count;launchers=2}
  $current='tasks'
  $initial=@(Read-Registrations)
  Passed tasks $initial
  $current='processes'
$known=Get-Content "$repo\reviewed.json" -Raw | ConvertFrom-Json
. "$repo\scripts\production-worker-idle.ps1"
$p=Import-Clixml -LiteralPath "$base\artwork-scheduler\profile.clixml"
$node=$p.Node
Require-PilotCondition ($node -ieq 'C:\Program Files\nodejs\node.exe') 'Unexpected Node'
 foreach($key in 'TEES4_NATIVE_CUTOVER_FILE','TEES4_NATIVE_CUTOVER_SHA256'){
  Confirm-StandingOwnership
  Require-PilotCondition (!$p.Environment[$key]) 'Profile cutover input'
 }
  Passed processes (Read-Processes)
  $current='external'
  $quiet=(Read-Host 'Only if 26 Hextom overlaps inactive, queue/running/throttled zero, affiliate and SKU paused, no other writers, enter QUIET. Otherwise press Enter')
  $observed=[datetime]::UtcNow
  $current='databases'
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
  $data=$output.Result | ConvertFrom-Json
  foreach($key in 'databases','capacity','workbook','drive','shopify','provider','backups'){
    Require-PilotCondition ($data.$key.status -cin 'PASS','FAIL','NOT VERIFIED') 'Incomplete observation'
    $gates[$key]=$data.$key
  }
  $current='recheck'
  $null=Read-Processes
  $final=@(Read-Registrations)
  Require-PilotCondition ($initial[0].last -eq $final[0].last -and $initial[0].next -eq $final[0].next) 'Cycle changed'
  Passed tasks $final
  $seconds=[math]::Floor(($final[0].next-(Get-Date)).TotalSeconds)
  $gates.margin=@{status=$(if($seconds -gt 180){'PASS'}else{'FAIL'});seconds=$seconds;requiredExclusive=180}
  if ($quiet -ceq 'QUIET' -and ([datetime]::UtcNow-$observed).TotalSeconds -lt 180){
    Passed external @{operatorAttestation=$observed.ToString('o')}
  }
  Passed recheck 'Idle snapshot repeated'
} catch {
  $gates[$current].status='FAIL'
  if($_.Exception.Message -match '^(Registration mismatch Tees4 Production (Worker|Artwork( - Dry Run)?)|Child process requires review|Cycle changed|Unreviewed process PID [0-9]+|Observer incomplete|Expected PRINTHOST Windows PowerShell 5.1|Wrong identity|High-integrity Windows PowerShell required|Interactive PS 5.1 required)$'){$gates[$current].reason=$_.Exception.Message}
  $gates[$current].line=$_.InvocationInfo.ScriptLineNumber
  $gates[$current].errorType=$_.Exception.GetType().Name
}
$ready=@($gates.Values|Where-Object {$_.status -cne 'PASS'}).Count -eq 0
$report=[ordered]@{mode='Preflight';started=$started.ToString('o');finished=[datetime]::UtcNow.ToString('o')
  decision=$(if($ready){'READY FOR OWNER REVIEW'}else{'NO-GO'});installationAuthorized=$false;gates=$gates}
foreach($key in $gates.Keys){Write-Host "$key  $($gates[$key].status)"}
Write-Host $report.decision
$report|ConvertTo-Json -Depth 16
