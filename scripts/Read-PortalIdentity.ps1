# Diagnostic only. This entry point cannot approve an identity or invoke the installer.
[CmdletBinding()]
param([Parameter(Mandatory)][int]$OperatorPid)
$ErrorActionPreference='Stop'
function Assert-InputPin($path,$expected) {
    if (((Get-Item -LiteralPath $path -Force).Attributes -band 1024) -or
        (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -cne $expected) { throw 'Diagnostic input mismatch' }
}
function Read-BoundIdentity($target) {
    $item=Get-WorkerCallerIdentity -ProcessId $target.pid
    if ($item.ProcessId -ne $target.pid -or $item.ParentProcessId -ne $target.parent -or
        $item.CreatedUtc.ToString('o') -cne $target.createdUtc -or $item.SessionId -ne 0 -or
        $item.ExecutablePath -ine $target.executable -or !$item.OwnerSid -or !$item.CommandLine) {
        throw 'IDENTITY_MISMATCH'
    }
    $plain=[string]$item.ProcessId+'|'+$item.CreatedUtc.ToString('o')+'|'+$item.ExecutablePath+'|'+$item.CommandLine
    $digest=[BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($plain))).Replace('-','').ToLowerInvariant()
    return [ordered]@{pid=$item.ProcessId;parent=$item.ParentProcessId;createdUtc=$item.CreatedUtc.ToString('o')
        session=$item.SessionId;ownerSid=$item.OwnerSid;executable=$item.ExecutablePath;identitySha256=$digest
        workerPattern=[bool](Test-ProductionWorkerIdentity $item)}
}
function Read-TargetEvidence($target,$known) {
    $result=[ordered]@{pid=$target.pid;role=$target.role;status='NOT VERIFIED'}
    try {
        $before=Read-BoundIdentity $target
        $result.before=$before
        Assert-InputPin $before.executable $target.sha256
        $sig=Get-AuthenticodeSignature -LiteralPath $before.executable
        $result.signature=[string]$sig.Status
        $result.signer=$sig.SignerCertificate.Subject
        $result.thumbprint=$sig.SignerCertificate.Thumbprint
        $result.imageSha256=(Get-FileHash -LiteralPath $before.executable -Algorithm SHA256).Hash
        $after=Read-BoundIdentity $target
        $result.after=$after
        if (($before|ConvertTo-Json -Compress) -cne ($after|ConvertTo-Json -Compress) -or
            $result.imageSha256 -cne $target.sha256 -or $result.signature -cne 'Valid' -or
            !$result.thumbprint -or $before.workerPattern) { throw 'VERIFICATION_FAILED' }
        $matches=@($known|Where-Object {$_.pid -eq $target.pid})
        if ($matches.Count -eq 0) { $result.status='UNREVIEWED' }
        elseif ($matches.Count -eq 1 -and $matches[0].identitySha256 -ceq $before.identitySha256 -and $matches[0].reason) {
            $result.status='EXISTING_DIGEST_MATCH'
        } else { throw 'DIGEST_CONFLICT' }
    } catch {
        $errorDetail=$_.Exception.GetBaseException()
        $result.errorType=$errorDetail.GetType().Name
        if ($errorDetail -is [ComponentModel.Win32Exception]) { $result.win32=$errorDetail.NativeErrorCode }
        if ($errorDetail.Message -cin 'IDENTITY_MISMATCH','VERIFICATION_FAILED','DIGEST_CONFLICT','Diagnostic input mismatch') {
            $result.reason=$errorDetail.Message
            $result.status='FAIL'
        }
    }
    return $result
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
$expected=Get-Content -LiteralPath $targets -Raw | ConvertFrom-Json
$start=[datetime]::UtcNow.ToString('o')
$results=@(foreach($target in $expected){Read-TargetEvidence $target $known})
$stable=$true
foreach($target in $expected) {
    try {
        $end=Read-BoundIdentity $target
        $row=$results|Where-Object {$_.pid -eq $target.pid}
        if (($end|ConvertTo-Json -Compress) -cne ($row.after|ConvertTo-Json -Compress)) { $stable=$false }
    } catch { $stable=$false }
}
[ordered]@{started=$start;finished=[datetime]::UtcNow.ToString('o');operator=$me.Name;operatorPid=$OperatorPid
    stableAcrossInspection=$stable;processClearance=$false;decision='REVIEW REQUIRED';processes=$results} | ConvertTo-Json -Depth 7
