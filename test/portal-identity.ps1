$ErrorActionPreference='Stop'
$path=Join-Path $PSScriptRoot '..\scripts\Read-PortalIdentity.ps1'
$tree=[Management.Automation.Language.Parser]::ParseFile($path,[ref]$null,[ref]$null)
foreach($name in 'Read-BoundIdentity','Read-TargetEvidence'){
    $fn=$tree.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name},$true)
    . ([scriptblock]::Create($fn.Extent.Text))
}
if($tree.Extent.Text -match 'Confirm-UnrelatedWorkerProcess|Set-ExecutionPolicy|Start-Process|Stop-Process|Install-Maintenance|Set-Content|Out-File|ScheduledTask'){throw 'Unexpected capability'}
$target=@{pid=22;parent=11;executable='C:\fixture.exe';createdUtc=[datetime]::UtcNow.ToString('o');sha256='a'*64}
function Get-WorkerCallerIdentity($ProcessId) {
    $script:reads++
    if($case -eq 'denied'){throw [ComponentModel.Win32Exception]::new(5)}
    $time=[datetime]::Parse($target.createdUtc).ToUniversalTime()
    if($case -eq 'reuse' -and $script:reads -eq 2){$time=$time.AddTicks(1)}
    $owner=if($case -eq 'owner' -and $script:reads -eq 2){'B'}else{'A'}
    return @{ProcessId=$ProcessId;CreatedUtc=$time;SessionId=0;OwnerSid=$owner;CommandLine='secret-canary'
        ParentProcessId=11;ExecutablePath=$target.executable}
}
function Assert-InputPin($path,$expected){}
function Test-ProductionWorkerIdentity($item){return ($case -eq 'worker')}
function Get-AuthenticodeSignature($LiteralPath){
    return @{Status=$(if($case -eq 'signature'){'Invalid'}else{'Valid'});SignerCertificate=@{Subject='fixture';Thumbprint='test'}}
}
function Get-FileHash($LiteralPath,$Algorithm){return @{Hash=$target.sha256}}
$known=@()
foreach($case in 'unknown','match','reuse','owner','denied','worker','signature','duplicate'){
    $script:reads=0
    if($case -eq 'duplicate'){$known+=$known}
    $row=Read-TargetEvidence $target $known
    if(($row|ConvertTo-Json -Depth 6) -match 'secret-canary|CommandLine'){throw 'Sensitive field returned'}
    $expected=switch ($case) {
        unknown {'UNREVIEWED'}
        match {'EXISTING_DIGEST_MATCH'}
        denied {'NOT VERIFIED'}
        default {'FAIL'}
    }
    if($row.status -cne $expected){throw "Wrong result for $case $($row.status)"}
    if($case -eq 'unknown'){$known=@(@{pid=22;identitySha256=$row.before.identitySha256;reason='fixture'})}
}
Write-Host 'PASS eight identity and redaction cases'
