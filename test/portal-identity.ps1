$ErrorActionPreference='Stop'
$path=Join-Path $PSScriptRoot '..\scripts\Read-PortalIdentity.ps1'
$tree=[Management.Automation.Language.Parser]::ParseFile($path,[ref]$null,[ref]$null)
foreach($name in 'Convert-PortalUtc','Read-PortalTargets','Get-ReadFailure','Read-PortalSample','Compare-PortalSamples','Get-PortalStability'){
    $fn=$tree.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name},$true)
    . ([scriptblock]::Create($fn.Extent.Text))
}
if($tree.Extent.Text -match 'Confirm-UnrelatedWorkerProcess|Set-ExecutionPolicy|Start-Process|Stop-Process|Install-Maintenance|Set-Content|Out-File|ScheduledTask'){throw 'Unexpected capability'}
$target=(Read-PortalTargets '{"pid":22,"parent":11,"role":"fixture","executable":"C:\\fixture.exe","createdUtc":"2026-12-17T21:31:26.0831385Z"}')
$target|Add-Member -NotePropertyMembers @{sha256=('A'*64);parentCreatedUtc='2026-12-17T21:30:26.0831385Z';ownerSid='A'}
if ($target.createdUtc -isnot [string] -or $target.createdUtc -cne '2026-12-17T21:31:26.0831385Z') {throw 'Timestamp lost precision'}
$auto=ConvertFrom-Json '{"createdUtc":"2026-12-17T21:31:26.0831385Z"}'
if ((Convert-PortalUtc $auto.createdUtc) -cne $target.createdUtc) {throw 'Automatic DateTime conversion mismatch'}
function Get-WorkerCallerIdentity($ProcessId) {
    $script:reads++
    if($case -eq 'denied'){throw [ComponentModel.Win32Exception]::new(5)}
    $time=[datetime]::Parse($target.createdUtc).ToUniversalTime()
    if($case -eq 'reuse' -and $script:reads -eq 2){$time=$time.AddTicks(1)}
    $owner=if($case -eq 'owner' -and $script:reads -eq 2){'B'}else{'A'}
    $cmd=if($case -eq 'space'){'secret-canary '}elseif($case -eq 'empty'){''}else{'secret-canary'}
    return @{ProcessId=$ProcessId;CreatedUtc=$time;SessionId=0;OwnerSid=$owner;CommandLine=$cmd
        ParentProcessId=$(if($case -eq 'parent'){12}else{11})
        ExecutablePath=$(if($case -eq 'path'){'C:\other.exe'}else{$target.executable})}
}
function Get-Process($Id,$ErrorAction){
    if($case -eq 'parentDenied'){throw 'secret-canary'}
    $t=[datetime]::Parse($target.parentCreatedUtc).ToUniversalTime()
    if($case -eq 'parentTime'){$t=$t.AddTicks(1)}
    @{StartTime=$t}
}
function Test-ProductionWorkerIdentity($item){return ($case -eq 'worker')}
function Get-AuthenticodeSignature($LiteralPath){
    return @{Status=$(if($case -eq 'signature'){'Invalid'}else{'Valid'});SignerCertificate=@{Subject='fixture';Thumbprint='test'}}
}
function Get-FileHash($LiteralPath,$Algorithm){return @{Hash=$(if($case -eq 'image'){'B'*64}else{$target.sha256})}}
$known=@()
$cases='unknown','match','reuse','owner','denied','worker','signature','path','image','parent','parentTime','space','empty','parentDenied','duplicate'
foreach($case in $cases){
    $script:reads=0
    if($case -eq 'duplicate'){$known+=$known}
    $row=Compare-PortalSamples $target $known (Read-PortalSample $target) (Read-PortalSample $target)
    if(($row|ConvertTo-Json -Depth 9) -match 'secret-canary|CommandLine'){throw 'Sensitive field returned'}
    $expected=if($case -in 'unknown','match'){'UNREVIEWED'}elseif($case -in 'denied','empty','parentDenied'){'NOT VERIFIED'}else{'FAIL'}
    if($row.status -cne $expected){throw "Wrong result for $case $($row.status)"}
    if($case -eq 'unknown'){
        if ($row.fields.identitySha256.before -cne 'dee6d9e02ca88d72e42ccf8e5f80c3424cbf6f79bd45dee234a3d6c7f03f2a4d') {throw 'Digest format changed'}
        $known=@(@{pid=22;identitySha256=$row.fields.identitySha256.before;reason='fixture'})
    }
    if($case -eq 'match' -and ($row.stability -ne 'STABLE' -or $row.fields.identitySha256.status -ne 'MATCH' -or $row.fields.createdUtc.status -ne 'MATCH')){throw 'Stable reviewed fields rejected'}
    if($case -eq 'denied' -and ($row.errors[0].code -ne 'WIN32_5' -or $row.stability -ne 'INCOMPLETE')){throw 'Access denial misreported'}
    if($case -in 'reuse','owner' -and $row.stability -ne 'CHANGED'){throw 'Replacement undetected'}
    if($case -eq 'space' -and $row.fields.identitySha256.status -ne 'FAIL'){throw 'Whitespace stripped'}
}
$items=@(1..3|ForEach-Object {@{pid=$_;stability='STABLE'}})
if((Get-PortalStability $items) -ne $true){throw 'Stable aggregate'}
$items[1].stability='INCOMPLETE'
if($null -ne (Get-PortalStability $items)){throw 'Unknown is not a mismatch'}
$items[0].stability='CHANGED'
if($false -ne (Get-PortalStability $items)){throw 'Change hidden by missing data'}
Write-Host 'PASS 15 process comparisons, exact timestamps, redaction and tri-state stability'
