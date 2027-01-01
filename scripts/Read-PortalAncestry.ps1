# Diagnostic only. No approval is issued or consumed.
$ErrorActionPreference='Stop'
function Get-AuditFailure($err){
    $id=($err.FullyQualifiedErrorId -split ',')[0]
    if($id -cnotin 'NoMatchingEventsFound','LogInfoUnavailable','LogInfoNoAccess','OWNER_ANCESTRY_INCOMPLETE','OWNER_ANCESTRY_MISMATCH','OWNER_ANCESTRY_ORDER','MissingProcessId','NonLocalPath'){$id='Unknown'}
    $why='QUERY_ERROR'
    if($id -eq 'NoMatchingEventsFound'){$why='NO_MATCHING_EVENTS'}
    elseif($err.Exception.HResult -eq -2147024891 -or $err.Exception -is [UnauthorizedAccessException]){$why='ACCESS_DENIED'}
    [ordered]@{reason=$why;errorId=$id;hresult=('0x{0:X8}' -f $err.Exception.HResult)}
}
function Get-AuditWindow($since,$until){
    $result=[ordered]@{status='NOT VERIFIED';links=@();stage='query'}
    try {
        $events=@(Get-WinEvent -FilterHashtable @{LogName='Security';ProviderName='Microsoft-Windows-Security-Auditing'
            Id=4688;StartTime=$since.ToLocalTime();EndTime=$until.ToLocalTime()} -Oldest -ErrorAction Stop)
        $result.count=$events.Count
        $result.stage='parse'
        foreach($item in $events){
            $raw=$item.ToXml()
            [xml]$doc=$raw
            $v=@{}
            foreach($field in $doc.Event.EventData.Data){
                if($field.Name -in 'NewProcessId','ProcessId','NewProcessName','ParentProcessName','SubjectUserSid','TargetUserSid'){
                    $v[$field.Name]=$field.InnerText
                }
            }
            if(!$v.NewProcessId){throw 'MissingProcessId'}
            $number=[Convert]::ToInt32($v.NewProcessId,16)
            if($number -notin 784,992){continue}
            $sha=[Security.Cryptography.SHA256]::Create()
            try{$digest=[BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($raw))).Replace('-','')}
            finally{$sha.Dispose()}
            $result.links+=[ordered]@{pid=$number;parent=[Convert]::ToInt32($v.ProcessId,16);image=$v.NewProcessName
                creator=$v.ParentProcessName;recordId=$item.RecordId;sid=$v.SubjectUserSid;targetSid=$v.TargetUserSid
                utc=$item.TimeCreated.ToUniversalTime().ToString('o');xmlUtf8Sha256=$digest}
        }
        $result.stage='compare'
        Assert-BootEvidence $result.links
        $result.status='LINKS_MATCH_ONLY'
    }catch{$result.failure=Get-AuditFailure $_}
    return $result
}
function Get-Coverage($start,$oldest){
    if(!$oldest){return 'UNKNOWN'}
    if($oldest -gt $start){return 'WINDOW_START_BEFORE_OLDEST_RECORD'}
    'OLDEST_RECORD_PREDATES_OR_EQUALS_START'
}
$who=[Security.Principal.WindowsIdentity]::GetCurrent()
$p=Get-Process -Id $PID
if($env:COMPUTERNAME -ine 'PRINTHOST' -or $who.Name -ine 'PRINTHOST\austi' -or
    $PSVersionTable.PSVersion.ToString(2) -ne '5.1' -or $Host.Name -ne 'ConsoleHost' -or
    !$([Environment]::UserInteractive) -or $p.SessionId -ne 1 -or
    $p.Path -ine 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe' -or
    !([Security.Principal.WindowsPrincipal]::new($who)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -or
    !( & "$env:SystemRoot\System32\whoami.exe" /groups /fo csv | Select-String 'S-1-16-12288\b')){throw 'Operator gate failed'}
$helper=Join-Path $PSScriptRoot 'portal-owner.ps1'
$pins=Join-Path $PSScriptRoot '..\coverage\native-release-d447e96\owner-pins.json'
if((Get-FileHash -LiteralPath $helper).Hash -cne '85ED5FE0396F3CF856231032363B6ABBDE4478950DB30B8CF915E794AD734BDB' -or
   (Get-FileHash -LiteralPath $pins).Hash -cne '1624A948BB2715F71E3BD0BB09BBAB55682E747DC920376C140BB41950C86C2A' -or
   $who.User.Value -cne (Get-Content -LiteralPath $pins -Raw|ConvertFrom-Json).operatorSid){throw 'Pin mismatch'}
. $helper
$start=[datetime]::FromFileTimeUtc(134420166500087248)
$end=[datetime]::FromFileTimeUtc(134420166547336880).AddSeconds(1)
$r=[ordered]@{clearance='HOLD';utc=[datetime]::UtcNow.ToString('o');hostName=$env:COMPUTERNAME;operatorSid=$who.User.Value
    source='Security/Microsoft-Windows-Security-Auditing/4688';startUtc=$start.ToString('o');endUtc=$end.ToString('o')}
$r.window=Get-AuditWindow $start $end
try{
    $first=Get-WinEvent -LogName Security -Oldest -MaxEvents 1 -ErrorAction Stop
    $oldest=$first.TimeCreated.ToUniversalTime()
    $r.oldestUtc=$oldest.ToString('o')
    $r.oldestRecord=$first.RecordId
    $r.coverage=Get-Coverage $start $oldest
}catch{$r.coverage=Get-AuditFailure $_}
try{
    $log=Get-WinEvent -ListLog Security -ErrorAction Stop
    $r.logMode=$log.LogMode.ToString()
    $dir=Split-Path -Parent ([Environment]::ExpandEnvironmentVariables($log.LogFilePath))
    if($dir -notlike 'C:\*'){throw 'NonLocalPath'}
    $r.archives=@(Get-ChildItem -LiteralPath $dir -File -Filter 'Archive-Security*.evtx' -Force|Select-Object Name,Length)
}catch{$r.archiveFailure=Get-AuditFailure $_}
$r|ConvertTo-Json -Depth 8
