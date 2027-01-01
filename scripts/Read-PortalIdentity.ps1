# Diagnostic only. This entry point cannot approve an identity or invoke the installer.
[CmdletBinding()]
param([Parameter(Mandatory)][int]$OperatorPid)
$ErrorActionPreference='Stop'
function Assert-InputPin($path,$expected) {
    if (((Get-Item -LiteralPath $path -Force).Attributes -band 1024) -or
        (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -cne $expected) { throw 'Diagnostic input mismatch' }
}
function Convert-PortalUtc($value) {
    if ($value -is [datetime]) {
        if ($value.Kind -eq [DateTimeKind]::Unspecified) { throw 'Ambiguous timestamp' }
        return $value.ToUniversalTime().ToString('o',[Globalization.CultureInfo]::InvariantCulture)
    }
    if ($value -isnot [string] -or $value -cnotmatch '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{7}Z$') { throw 'Invalid UTC timestamp' }
    $time=[datetime]::ParseExact($value,'o',[Globalization.CultureInfo]::InvariantCulture,[Globalization.DateTimeStyles]::RoundtripKind)
    return $time.ToString('o',[Globalization.CultureInfo]::InvariantCulture)
}
function Read-PortalTargets($json) {
    $options=@{}
    if ((Get-Command ConvertFrom-Json).Parameters.ContainsKey('DateKind')) { $options.DateKind='String' }
    foreach ($t in ($json | ConvertFrom-Json @options)) {
        $t.createdUtc=Convert-PortalUtc $t.createdUtc
        $t
    }
}
function Get-ReadFailure($err) {
    $baseError=$err.Exception.GetBaseException()
    if ($baseError -is [ComponentModel.Win32Exception]) {return "WIN32_$($baseError.NativeErrorCode)"}
    # Do not return exception messages or raw invocation data.
    return $baseError.GetType().Name
}
function Read-PortalSample($target) {
    $sample=[ordered]@{}
    try {
        $item=Get-WorkerCallerIdentity -ProcessId $target.pid
        $sample.pid=$item.ProcessId
        $sample.parent=$item.ParentProcessId
        $sample.createdUtc=Convert-PortalUtc $item.CreatedUtc
        $sample.session=$item.SessionId
        $sample.ownerSid=$item.OwnerSid
        $sample.executable=$item.ExecutablePath
        if ($item.CommandLine -and $item.ExecutablePath) {
            # Match the approved reader byte for byte. Never normalize command text.
            $plain=[string]$item.ProcessId+'|'+$sample.createdUtc+'|'+$item.ExecutablePath+'|'+$item.CommandLine
            $sample.identitySha256=[BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($plain))).Replace('-','').ToLowerInvariant()
            $sample.workerPattern=[bool](Test-ProductionWorkerIdentity $item)
        }
    } catch { $sample.identityError=Get-ReadFailure $_; return $sample }
    if ($sample.parent -eq $target.parent) {
        try { $sample.parentCreatedUtc=Convert-PortalUtc (Get-Process -Id $target.parent -ErrorAction Stop).StartTime }
        catch { $sample.parentError=Get-ReadFailure $_ }
    } else { $sample.parentError='UNEXPECTED_PARENT' }
    if ($sample.executable -ine $target.executable) { $sample.imageError='UNEXPECTED_PATH'; return $sample }
    try {
        $sample.imageSha256=(Get-FileHash -LiteralPath $target.executable -Algorithm SHA256).Hash
        $sig=Get-AuthenticodeSignature -LiteralPath $target.executable
        $sample.signature=[string]$sig.Status
        $sample.signer=$sig.SignerCertificate.Subject
        $sample.thumbprint=$sig.SignerCertificate.Thumbprint
    } catch { $sample.imageError=Get-ReadFailure $_ }
    return $sample
}
function Compare-PortalSamples($target,$known,$before,$after) {
    $pins=@($known | Where-Object {$_.pid -eq $target.pid})
    $digest=$null
    if ($pins.Count -eq 1 -and $pins[0].reason -and $pins[0].identitySha256 -match '^[0-9a-f]{64}$') {
        $digest=$pins[0].identitySha256.ToLowerInvariant()
    }
    $expected=[ordered]@{pid=$target.pid;parent=$target.parent;parentCreatedUtc=$target.parentCreatedUtc
        createdUtc=(Convert-PortalUtc $target.createdUtc);session=0;ownerSid=$target.ownerSid;executable=$target.executable
        imageSha256=$target.sha256;signature='Valid';signer=$null;thumbprint=$null
        identitySha256=$digest;workerPattern=$false}
    $fields=[ordered]@{}
    $changed=$false
    $partial=$false
    foreach($key in $expected.Keys) {
        $ref=$expected[$key]
        $a=$before[$key]
        $b=$after[$key]
        $missing=[string]::IsNullOrWhiteSpace([string]$a) -or [string]::IsNullOrWhiteSpace([string]$b)
        $different=!$missing -and [string]$a -cne [string]$b
        if ($different) { $changed=$true }
        if ($missing) { $partial=$true }
        $status='MATCH'
        $reason='EXACT'
        if ($different) { $status='FAIL'; $reason='CHANGED_DURING_INSPECTION' }
        elseif ($key -eq 'identitySha256' -and $pins.Count -gt 0 -and !$digest) { $status='FAIL'; $reason='INVALID_OR_DUPLICATE_PIN' }
        elseif ($missing) {
            $status='NOT VERIFIED'
            $reason='INCOMPLETE_READ'
            if (!$before.identityError -and !$after.identityError -and $key -eq 'identitySha256') { $reason='COMMAND_IDENTITY_UNAVAILABLE' }
        }
        elseif ($null -eq $ref) { $status='UNREVIEWED'; $reason='NO_INDEPENDENT_PIN' }
        elseif ($key -eq 'executable' -and $a -ieq $ref) { $reason='WINDOWS_PATH_MATCH' }
        elseif ([string]$a -cne [string]$ref) { $status='FAIL'; $reason='EXPECTED_VALUE_MISMATCH' }
        $fields[$key]=[ordered]@{expected=$ref;before=$a;after=$b;status=$status;reason=$reason}
    }
    $states=@($fields.Values|ForEach-Object {$_.status})
    $stability=if($changed){'CHANGED'}elseif($partial){'INCOMPLETE'}else{'STABLE'}
    $status=if($states -contains 'FAIL'){'FAIL'}elseif($partial){'NOT VERIFIED'}elseif($states -contains 'UNREVIEWED'){'UNREVIEWED'}else{'MATCH'}
    $errors=@(foreach($side in 'before','after'){
        $source=if($side -eq 'before'){$before}else{$after}
        foreach($key in 'identityError','parentError','imageError'){
            if($source[$key]){[ordered]@{sample=$side;field=$key;code=$source[$key]}}
        }
    })
    [ordered]@{pid=$target.pid;role=$target.role;status=$status;stability=$stability;fields=$fields;errors=$errors}
}
function Get-PortalStability($rows) {
    if (@($rows|Where-Object {$_.stability -eq 'CHANGED'}).Count) { return $false }
    if ($rows.Count -ne 3 -or @($rows|Where-Object {$_.stability -ne 'STABLE'}).Count -or
        @($rows|ForEach-Object {$_.pid}|Sort-Object -Unique).Count -ne 3) { return $null }
    return $true
}
$me=[Security.Principal.WindowsIdentity]::GetCurrent()
if ($env:COMPUTERNAME -ine 'PRINTHOST' -or $me.Name -ine 'PRINTHOST\austi' -or
    $PSVersionTable.PSVersion.Major -ne 7 -or (Get-ExecutionPolicy) -ne 'RemoteSigned' -or
    $Host.Name -ne 'ConsoleHost' -or ![Environment]::UserInteractive -or ![Environment]::Is64BitProcess -or
    (Get-Process -Id $PID).SessionId -ne 1 -or
    !([Security.Principal.WindowsPrincipal]::new($me)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -or
    !(& "$env:SystemRoot\System32\whoami.exe" /groups /fo csv /nh|Select-String 'S-1-16-12288')) {
    throw 'Use the elevated PRINTHOST operator console in Windows PowerShell 5.1'
}
$reader="$PSScriptRoot\candidate-src\scripts\production-worker-idle.ps1"
$inventory="$PSScriptRoot\candidate-src\reviewed.json"
$targets="$PSScriptRoot\session-zero-targets.json"
Assert-InputPin $reader '6CBF7397C5E36BC21760B7206C1024B4391C96CA4662A19058E97FFF7EE8CADC'
Assert-InputPin $inventory '0D81DFA89B6213F42D3C75B593F0F8A6CA2389F1751BF47DEE9F0DA02CC059A3'
Assert-InputPin $targets 'DCC9C708697A83638C3821DE26CC807B8F0D8190CB75B244E6A3DDB3E28493B3'
. $reader
$caller=Get-WorkerCallerIdentity -ProcessId $OperatorPid
$self=Get-WorkerCallerIdentity -ProcessId $PID
if ($self.ParentProcessId -ne $OperatorPid -or $caller.OwnerSid -ne $me.User.Value -or
    $caller.SessionId -ne 1 -or !$caller.Elevated -or $caller.IntegrityLevel -ne 12288 -or
    $caller.CreatedUtc -gt $self.CreatedUtc -or
    $caller.ExecutablePath -ine "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe") {
    throw 'Operator console binding failed'
}
$known=Get-Content -LiteralPath $inventory -Raw | ConvertFrom-Json
$expected=@(Read-PortalTargets (Get-Content -LiteralPath $targets -Raw))
$start=[datetime]::UtcNow.ToString('o')
$first=@{}
foreach ($target in $expected) {
    $parent=@($expected|Where-Object {$_.pid -eq $target.parent})
    # PID 2168 had no historical creation pin. Keep that field explicitly unreviewed.
    $target|Add-Member -NotePropertyName parentCreatedUtc -NotePropertyValue $(if($parent.Count -eq 1){$parent[0].createdUtc}else{$null})
    $first[$target.pid]=Read-PortalSample $target
}
$results=@(foreach($target in $expected){
    Compare-PortalSamples $target $known $first[$target.pid] (Read-PortalSample $target)
})
[ordered]@{started=$start;finished=[datetime]::UtcNow.ToString('o');operator=$me.Name;operatorPid=$OperatorPid
    stableAcrossInspection=(Get-PortalStability $results);processClearance=$false;decision='REVIEW REQUIRED';processes=$results} | ConvertTo-Json -Depth 9
