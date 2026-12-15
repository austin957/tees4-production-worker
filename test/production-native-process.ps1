$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
. (Join-Path $Root 'scripts\production-native-process.ps1')
$Node = (Get-Command node.exe -CommandType Application).Source
$Temp = Join-Path ([IO.Path]::GetTempPath()) ('tees4 cycle ' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $Temp | Out-Null
try {
    $Entrypoint = Join-Path $Temp 'fixture with spaces.mjs'
    $Log = Join-Path $Temp 'cycle.log'
    @'
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
writeFileSync(join(process.cwd(), 'arguments.json'), JSON.stringify(process.argv.slice(2)));
process.exit(0xc000013a);
'@ | Set-Content -Encoding ASCII -LiteralPath $Entrypoint
    $Code = Invoke-Tees4NativeCycle -Node $Node -Root $Temp -Entrypoint $Entrypoint -CycleArguments @('--phase-c') -Log $Log -CycleId 'fixture'
    if ($Code -ne -1073741510) { throw "Missing signed native exit code: $Code" }
    $Trace = Get-Content -LiteralPath $Log -Raw
    if ($Trace -notmatch 'CYCLE_NATIVE_STARTED cycleId=fixture launcherPid=\d+ supervisorPid=\d+' -or
        $Trace -notmatch 'CYCLE_NATIVE_EXIT cycleId=fixture code=-1073741510 hex=0xc000013a') {
        throw 'Native parent trace is missing process identity or exit status.'
    }
    if ((Get-Content -LiteralPath (Join-Path $Temp 'arguments.json') -Raw) -cne '["--phase-c"]') {
        throw 'The worker did not receive the expected native arguments.'
    }
} finally {
    Remove-Item -LiteralPath $Temp -Recurse -Force
}
