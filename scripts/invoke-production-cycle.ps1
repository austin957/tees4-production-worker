param(
    [switch]$PhaseC,
    [switch]$Execute
)

$ErrorActionPreference = "Stop"
$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$Stamp = Get-Date -Format "yyyy-MM-dd"
$LogDirectory = Join-Path $env:LOCALAPPDATA "Tees4-Production-Worker\logs"
New-Item -ItemType Directory -Path $LogDirectory -Force | Out-Null
$Log = Join-Path $LogDirectory "cycle-$Stamp.log"

$Started = Get-Date
try {
    if ($Execute -and -not $PhaseC) { throw "CYCLE_PHASE_C_REQUIRED" }
    ("[{0}] CYCLE_START phaseC={1} execute={2}" -f $Started.ToString("o"), $PhaseC.IsPresent, $Execute.IsPresent) |
        Out-File -FilePath $Log -Append
    # Task Scheduler doesn't automatically inherit interactive PowerShell vars.
    if (-not $env:TEES4_DATABASE -or -not $env:TEES4_PRODUCTION_QUEUE_DATABASE) {
        throw "CYCLE_DATABASE_ENV_REQUIRED"
    }
    Set-Location -LiteralPath $Root
    $CycleArguments = @()
    if ($PhaseC) { $CycleArguments += '--phase-c' }
    if ($Execute) { $CycleArguments += '--execute' }
    & node.exe (Join-Path $Root "scripts\production-worker-cycle.mjs") @CycleArguments *>> $Log
    if ($LASTEXITCODE -ne 0) { throw "CYCLE_EXECUTION_FAILED:$LASTEXITCODE" }
    ("[{0}] CYCLE_COMPLETE elapsedSeconds={1}" -f (Get-Date -Format o), [Math]::Round(((Get-Date) - $Started).TotalSeconds, 1)) |
        Out-File -FilePath $Log -Append
} catch {
    ("[{0}] {1}" -f (Get-Date -Format o), $_.Exception.Message) | Out-File -FilePath $Log -Append
    exit 1
}
