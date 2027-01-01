$ErrorActionPreference='Stop'
function Out-Host { process {} }
. "$PSScriptRoot\..\scripts\portal-owner.ps1"
function Reject([scriptblock]$action,[string]$expected){
    try{& $action}catch{
        if($_.Exception.Message -cnotlike $expected){throw}
        $script:rejected++
        return
    }
    throw "Expected rejection $expected"
}
$script:rejected=0
$op=@{computer='PRINTHOST';name='PRINTHOST\austi';sid='fixture';admin=$true;interactive=$true;console='ConsoleHost'
    version='5.1';session=1;high=$true;integrity=12288;shell='C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe'}
$targets=@(foreach($number in 19120,20764,2696){
    @{pid=$number;parent=$(if($number -eq 19120){2168}else{19120});ownerSid='synthetic';session=0;createdUtc='a';parentCreatedUtc='b'
    executable='fixture';signature='Valid';thumbprint='thumb';signer='cert';imageSha256='b'*64;identitySha256=([string]$number).PadLeft(64,'0');workerPattern=$false}
})
$pins=@{operatorSid='fixture';targets=@($targets|ForEach-Object {$_.Clone()})}
$links=@(
    @{pid=784;parent=640;recordId=1;image='C:\Windows\System32\smss.exe';creator='C:\Windows\System32\smss.exe';utc='1';sid='S-1-5-18'},
    @{pid=992;parent=784;recordId=2;image='C:\Windows\System32\wininit.exe';creator='C:\Windows\System32\smss.exe';utc='2';sid='S-1-5-18'}
)
$sample=[ordered]@{classification='OWNER_ATTESTED';operator=$op;ancestry=@{historical=$links};targets=$targets}
function Read-OwnerEvidence($pins){
    $script:reads++
    if($script:reads -eq $drift){$sample.targets[0].createdUtc='reused'}
    return $sample
}
function Read-Host($Prompt){
    $script:prompts++
    if($script:prompts -eq $decline){return 'APPROVE 2696'}
    return $Prompt.Substring(5)
}
$script:reads=0;$script:prompts=0;$drift=0;$decline=0
$receipt=Request-PortalOwnerEvidence $pins
if ($script:reads -ne 5 -or $script:prompts -ne 3 -or $receipt.approvals.Count -ne 3) {throw 'Revalidation count'}
$now=[datetime]::UtcNow
Assert-OwnerReceipt $receipt $sample $pins $now
foreach($field in 'computer','name','sid','admin','interactive','console','version','session','high','integrity','shell'){
    $wrong=$op.Clone();$wrong[$field]=$null
    Reject { Assert-PortalOperator $wrong $pins } 'OWNER_OPERATOR_MISMATCH'
}
Reject {Assert-BootEvidence @($links[0])} 'OWNER_ANCESTRY_INCOMPLETE'
Reject {Assert-OwnerTargets @($targets[0],$targets[1]) $pins} 'OWNER_TARGET_COUNT'
foreach($field in 'pid','parent','ownerSid','createdUtc','parentCreatedUtc','session','executable','signature','thumbprint','signer','imageSha256','identitySha256','workerPattern'){
    $bad=@($targets | ForEach-Object {$_.Clone()})
    $bad[2][$field]=$null
    Reject { Assert-OwnerTargets $bad $pins } 'OWNER_*'
}
Reject {Assert-OwnerReceipt $receipt $sample $pins ($now.AddMinutes(5))} 'OWNER_RECEIPT_EXPIRED'
Reject {Assert-OwnerReceipt $receipt $sample $pins ($now.AddMinutes(-1))} 'OWNER_RECEIPT_EXPIRED'
$receipt.classification='INDEPENDENT'
Reject {Assert-OwnerReceipt $receipt $sample $pins $now} 'OWNER_RECEIPT_INVALID'
$receipt.classification='OWNER_ATTESTED'
$receipt.approvals[0].classification='INDEPENDENT'
Reject {Assert-OwnerReceipt $receipt $sample $pins $now} 'OWNER_APPROVAL_INVALID'
$receipt.approvals[0].classification='OWNER_ATTESTED'
$receipt.approvals[0].identitySha256='wrong'
Reject {Assert-OwnerReceipt $receipt $sample $pins $now} 'OWNER_APPROVAL_INVALID'
$receipt.approvals=$receipt.approvals[0..1]
Reject {Assert-OwnerReceipt $receipt $sample $pins $now} 'OWNER_RECEIPT_INVALID'
$decline=2;$script:prompts=0
Reject {Request-PortalOwnerEvidence $pins} 'OWNER_APPROVAL_DECLINED'
$decline=0;$drift=2;$script:reads=0;$script:prompts=0
Reject {Request-PortalOwnerEvidence $pins} 'OWNER_IDENTITY_CHANGED'
foreach($mode in 'Install','Rehearse'){
    Reject {& "$PSScriptRoot\..\scripts\Install-Maintenance.v2.ps1" -Mode $mode -OwnerAttestation} 'Invalid mode'
}
Write-Host "PASS three exact owner approvals, five evidence samples and $script:rejected rejected cases"
if($env:COMPUTERNAME -ne 'PRINTHOST'){
    $result=(& "$PSScriptRoot\..\scripts\Install-Maintenance.v2.ps1" -Mode Preflight -OwnerAttestation | Out-String)|ConvertFrom-Json
    if($result.decision -cne 'NO-GO' -or $result.processReview -cne 'OWNER_REVIEW_INCOMPLETE'){throw 'False approval'}
}
