$ErrorActionPreference='Stop'
. "$PSScriptRoot\..\scripts\portal-owner.ps1"
$errors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile("$PSScriptRoot\..\scripts\Read-PortalAncestry.ps1",[ref]$null,[ref]$errors)
if($errors){throw $errors[0]}
foreach($def in $ast.EndBlock.Statements){
    if($def -is [Management.Automation.Language.FunctionDefinitionAst]){. ([scriptblock]::Create($def.Extent.Text))}
}
function Get-WinEvent {
    if($case -eq 'deny'){throw [UnauthorizedAccessException]::new('private')}
    if($case -eq 'empty'){Write-Error -ErrorId NoMatchingEventsFound -Message 'private' -ErrorAction Stop}
    foreach($n in 784,992){
        if($case -eq 'missing' -and $n -eq 784){continue}
        $item=[pscustomobject]@{RecordId=$n;TimeCreated=$now}
        $item|Add-Member ScriptMethod ToXml {
            if($case -eq 'parse'){return '<invalid'}
            $id=$this.RecordId
            $parent=if($id -eq 784){640}else{784}
            $name=if($id -eq 784){'smss'}else{'wininit'}
            if($case -eq 'wrong'){$parent=12}
            "<Event><EventData><Data Name='NewProcessId'>$($id.ToString('x'))</Data><Data Name='ProcessId'>$($parent.ToString('x'))</Data><Data Name='NewProcessName'>C:\Windows\System32\$name.exe</Data><Data Name='ParentProcessName'>C:\Windows\System32\smss.exe</Data><Data Name='SubjectUserSid'>S-1-5-18</Data><Data Name='CommandLine'>private</Data></EventData></Event>"
        }
        $item
    }
}
$now=[datetime]::UtcNow
foreach($case in 'deny','empty','missing','parse','wrong','valid'){
    $r=Get-AuditWindow $now $now
    if(($r|ConvertTo-Json -Depth 8) -match 'private'){throw 'Leak'}
    if($case -eq 'valid'){
        if($r.status -ne 'LINKS_MATCH_ONLY' -or $r.links[0].xmlUtf8Sha256.Length -ne 64){throw ($r|ConvertTo-Json)}
    }elseif($r.status -ne 'NOT VERIFIED' -or !$r.failure){throw $case}
    if($case -eq 'deny' -and $r.failure.reason -ne 'ACCESS_DENIED'){throw $case}
    if($case -eq 'empty' -and $r.failure.reason -ne 'NO_MATCHING_EVENTS'){throw $case}
    if($case -eq 'parse' -and $r.stage -ne 'parse'){throw $case}
}
if((Get-Coverage $now $now.AddSeconds(1)) -ne 'WINDOW_START_BEFORE_OLDEST_RECORD'){throw 'Coverage'}
'7 diagnostic cases passed'
