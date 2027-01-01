# Only in-process approvals can be consumed. No receipt file is accepted as input.
function Assert-PortalOperator($op,$pins) {
    if ($op.computer -ine 'PRINTHOST' -or $op.name -ine 'PRINTHOST\austi' -or
        !$pins.operatorSid -or $op.sid -cne $pins.operatorSid -or !$op.admin -or !$op.interactive -or
        $op.console -cne 'ConsoleHost' -or $op.version -cne '5.1' -or $op.session -ne 1 -or
        !$op.high -or $op.integrity -ne 12288 -or $op.shell -ine 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe') {
        throw 'OWNER_OPERATOR_MISMATCH'
    }
}
function Get-PortalOperator($pins) {
    $who=[Security.Principal.WindowsIdentity]::GetCurrent()
    $self=Get-WorkerCallerIdentity -ProcessId $PID
    $op=[ordered]@{computer=$env:COMPUTERNAME;name=$who.Name;sid=$who.User.Value;pid=$PID
        session=$self.SessionId;admin=([Security.Principal.WindowsPrincipal]::new($who)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
        high=$self.Elevated;integrity=$self.IntegrityLevel;shell=$self.ExecutablePath;created=$self.CreatedUtc.ToString('o')
        interactive=[Environment]::UserInteractive;console=$Host.Name;version=$PSVersionTable.PSVersion.ToString(2)}
    Assert-PortalOperator $op $pins
    return $op
}
function Get-OwnerDigest($value) {
    $data=[Text.Encoding]::UTF8.GetBytes(($value|ConvertTo-Json -Depth 12 -Compress))
    return [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($data)).Replace('-','')
}
function Assert-BootEvidence($links) {
    if (@($links).Count -ne 2) {throw 'OWNER_ANCESTRY_INCOMPLETE'}
    foreach($pair in @(@(784,640,'smss','smss'),@(992,784,'wininit','smss'))){
        $row=@($links|Where-Object {$_.pid -eq $pair[0]})
        if ($row.Count -ne 1 -or $row[0].parent -ne $pair[1] -or !$row[0].recordId -or
            $row[0].image -ine "C:\Windows\System32\$($pair[2]).exe" -or
            $row[0].creator -ine "C:\Windows\System32\$($pair[3]).exe" -or
            $row[0].sid -ne 'S-1-5-18'){ throw 'OWNER_ANCESTRY_MISMATCH' }
    }
    if($links[0].pid -ne 784 -or $links[0].recordId -ge $links[1].recordId -or
       $links[0].utc -cgt $links[1].utc){ throw 'OWNER_ANCESTRY_ORDER' }
}
function Read-BootEvidence {
    # 784 exited. Require the original Windows audit trail instead of inferring an edge from names.
    $start=[datetime]::FromFileTimeUtc(134420166500087248)
    $end=[datetime]::FromFileTimeUtc(134420166547336880).AddSeconds(1)
    try {
        $events=Get-WinEvent -FilterHashtable @{LogName='Security';ProviderName='Microsoft-Windows-Security-Auditing'
            Id=4688;StartTime=$start.ToLocalTime();EndTime=$end.ToLocalTime()} -Oldest -ErrorAction Stop
        $links=@(foreach($event in $events){
            [xml]$doc=$event.ToXml()
            $v=@{}
            foreach($field in $doc.Event.EventData.Data){
                if($field.Name -in 'NewProcessId','ProcessId','NewProcessName','ParentProcessName','SubjectUserSid'){
                    $v[$field.Name]=$field.InnerText
                }
            }
            $number=[Convert]::ToInt32($v.NewProcessId,16)
            if($number -in 784,992){
                [ordered]@{pid=$number;parent=[Convert]::ToInt32($v.ProcessId,16);image=$v.NewProcessName
                    creator=$v.ParentProcessName;recordId=$event.RecordId;sid=$v.SubjectUserSid;utc=$event.TimeCreated.ToUniversalTime().ToString('o')}
            }
        })
    } catch { throw 'OWNER_ANCESTRY_AUDIT_UNAVAILABLE' }
    Assert-BootEvidence $links
    return $links
}
function Read-OwnerChain($pins) {
    $links=@(Read-BootEvidence)
    $samples=@((Get-Counter -Counter '\Process(*)\ID Process','\Process(*)\Creating Process ID','\Process(*)\Elapsed Time' -ErrorAction SilentlyContinue).CounterSamples)
    $chain=@(foreach($ref in $pins.chain) {
        $matched=@($samples|Where-Object {$_.Path -like '*\id process' -and $_.RawValue -eq $ref.pid})
        if($matched.Count -ne 1 -or $matched[0].InstanceName -ine $ref.name){throw 'OWNER_ANCESTRY_PROCESS'}
        $prefix=$matched[0].Path.Substring(0,$matched[0].Path.LastIndexOf('\')+1)
        $group=@($samples|Where-Object {$_.Path.StartsWith($prefix)})
        if($group.Count -ne 3 -or @($group|Where-Object {$_.Status -notin 0,1}).Count -or
           @($group|Where-Object {$_.Path -ieq ($prefix+'Elapsed Time') -and [string]$_.RawValue -ceq $ref.start}).Count -ne 1 -or
           @($group|Where-Object {$_.Path -ieq ($prefix+'Creating Process ID') -and $_.RawValue -eq $ref.parent}).Count -ne 1){
            throw 'OWNER_ANCESTRY_COUNTER'
        }
        $node=[ordered]@{pid=$ref.pid;name=$ref.name;parent=$ref.parent;createdUtc=[datetime]::FromFileTimeUtc([long]$ref.start).ToString('o')}
        if($ref.pid -ne 4){
            $file="C:\Windows\System32\$($ref.name).exe"
            Test-PilotPin $file $ref.sha
            $sig=Get-AuthenticodeSignature -LiteralPath $file
            if($sig.Status -ne 'Valid' -or !$sig.SignerCertificate.Thumbprint){throw 'OWNER_ANCESTRY_SIGNATURE'}
            $node.executable=$file
            $node.imageSha256=$ref.sha
            $node.signer=$sig.SignerCertificate.Subject
            $node.thumbprint=$sig.SignerCertificate.Thumbprint
        }
        $node
    })
    $hostIdentity=Get-WorkerCallerIdentity -ProcessId 2168
    if ($hostIdentity.ProcessId -ne 2168 -or $hostIdentity.ParentProcessId -ne 736 -or
        $hostIdentity.CreatedUtc.ToString('o') -cne $chain[0].createdUtc -or
        $hostIdentity.ExecutablePath -ine $chain[0].executable -or $hostIdentity.SessionId -ne 0 -or
        !$hostIdentity.OwnerSid -or !$hostIdentity.CommandLine -or (Test-ProductionWorkerIdentity $hostIdentity)){
        throw 'OWNER_ANCESTRY_HOST'
    }
    $chain[0].hostIdentity=Get-SafeProcessEvidence $hostIdentity
    return [ordered]@{live=$chain;historical=$links}
}
function Assert-OwnerTargets($targets,$pins) {
    if(@($targets).Count -ne 3 -or @($pins.targets).Count -ne 3){throw 'OWNER_TARGET_COUNT'}
    foreach($number in 19120,20764,2696){
        $item=@($targets|Where-Object {$_.pid -eq $number})
        $expected=@($pins.targets|Where-Object {$_.pid -eq $number})
        if ($item.Count -ne 1 -or $expected.Count -ne 1){throw 'OWNER_TARGET_SET'}
        foreach($key in 'pid','parent','parentCreatedUtc','createdUtc','session','ownerSid','executable','imageSha256','signature','signer','thumbprint','identitySha256','workerPattern'){
            if($null -eq $item[0].$key -or [string]$item[0].$key -cne [string]$expected[0].$key){throw "OWNER_CHANGED_$key"}
        }
    }
}
function Read-OwnerEvidence($pins) {
    $operator=Get-PortalOperator $pins
    $ancestry=Read-OwnerChain $pins
    $targets=@(foreach($ref in $pins.targets){
        $idn=Get-WorkerCallerIdentity -ProcessId $ref.pid
        if (!$idn.CommandLine -or $idn.ExecutablePath -ine $ref.executable -or (Test-ProductionWorkerIdentity $idn)){throw 'OWNER_IMAGE_MISMATCH'}
        $safe=Get-SafeProcessEvidence $idn
        $sig=Get-AuthenticodeSignature -LiteralPath $ref.executable
        $parentTime=(Get-Process -Id $idn.ParentProcessId -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')
        $row=[ordered]@{pid=$safe.pid;parent=$safe.parent;parentCreatedUtc=$parentTime;createdUtc=$safe.createdUtc;session=$safe.session
            ownerSid=$safe.ownerSid;executable=$safe.executable;imageSha256=(Get-FileHash -LiteralPath $ref.executable).Hash
            signature=[string]$sig.Status;signer=$sig.SignerCertificate.Subject;thumbprint=$sig.SignerCertificate.Thumbprint
            identitySha256=$safe.identitySha256;workerPattern=$false}
        $row
    })
    Assert-OwnerTargets $targets $pins
    return [ordered]@{classification='OWNER_ATTESTED';operator=$operator;baseline=$pins.sourceSha256;ancestry=$ancestry;targets=$targets}
}
function Assert-OwnerReceipt($receipt,$fresh,$pins,[datetime]$now) {
    Assert-PortalOperator $fresh.operator $pins
    Assert-OwnerTargets $fresh.targets $pins
    Assert-BootEvidence $fresh.ancestry.historical
    $digest=Get-OwnerDigest $fresh
    if ($fresh.classification -cne 'OWNER_ATTESTED' -or $receipt.classification -cne 'OWNER_ATTESTED' -or
        $receipt.evidenceSha256 -cne $digest -or (Get-OwnerDigest $receipt.evidence) -cne $digest -or
        @($receipt.approvals).Count -ne 3){throw 'OWNER_RECEIPT_INVALID'}
    foreach($target in $fresh.targets){
        $entry=@($receipt.approvals|Where-Object {$_.pid -eq $target.pid})
        if($entry.Count -ne 1 -or $entry[0].classification -cne 'OWNER_ATTESTED' -or
           $entry[0].identitySha256 -cne $target.identitySha256 -or $entry[0].evidenceSha256 -cne $digest -or
           $entry[0].sid -cne $fresh.operator.sid -or $entry[0].operator -cne $fresh.operator.name -or
           $entry[0].reason -cne 'Employee Portal only, unrelated to Production Worker and Artwork writes'){throw 'OWNER_APPROVAL_INVALID'}
        $when=[datetime]::ParseExact($entry[0].utc,'o',[Globalization.CultureInfo]::InvariantCulture,[Globalization.DateTimeStyles]::RoundtripKind)
        if($when.Kind -ne 'Utc' -or $when -gt $now -or ($now-$when).TotalSeconds -ge 300){throw 'OWNER_RECEIPT_EXPIRED'}
    }
}
function Request-PortalOwnerEvidence($pins) {
    $evidence=Read-OwnerEvidence $pins
    $digest=Get-OwnerDigest $evidence
    $evidence|ConvertTo-Json -Depth 12|Out-Host
    Write-Host "OWNER_ATTESTED only. Evidence SHA256 $digest"
    $approvals=@(foreach($target in $evidence.targets){
        $answer="APPROVE $($target.pid) $($target.identitySha256)"
        Write-Host 'Approve only after verifying Employee Portal ownership and no Production Worker or Artwork writes.'
        if((Read-Host "Type $answer") -cne $answer){throw 'OWNER_APPROVAL_DECLINED'}
        if((Get-OwnerDigest (Read-OwnerEvidence $pins)) -cne $digest){throw 'OWNER_IDENTITY_CHANGED'}
        [ordered]@{classification='OWNER_ATTESTED';pid=$target.pid;identitySha256=$target.identitySha256
            evidenceSha256=$digest;operator=$evidence.operator.name;sid=$evidence.operator.sid;utc=[datetime]::UtcNow.ToString('o')
            reason='Employee Portal only, unrelated to Production Worker and Artwork writes'}
    })
    $receipt=[ordered]@{classification='OWNER_ATTESTED';evidence=$evidence;evidenceSha256=$digest;approvals=$approvals}
    Assert-OwnerReceipt $receipt (Read-OwnerEvidence $pins) $pins ([datetime]::UtcNow)
    return $receipt
}
