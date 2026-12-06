$ErrorActionPreference = "Stop"
$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$Stamp = Get-Date -Format "yyyy-MM-dd"
$LogDirectory = Join-Path $env:LOCALAPPDATA "Tees4-Production-Worker\logs"
New-Item -ItemType Directory -Path $LogDirectory -Force | Out-Null
$Log = Join-Path $LogDirectory "cycle-$Stamp.log"

try {
    # Task Scheduler doesn't automatically inherit interactive PowerShell vars.
    if (-not $env:TEES4_DATABASE -or -not $env:TEES4_PRODUCTION_QUEUE_DATABASE) {
        throw "CYCLE_DATABASE_ENV_REQUIRED"
    }
    Set-Location -LiteralPath $Root
    & node.exe (Join-Path $Root "scripts\production-worker-cycle.mjs") *>> $Log
    if ($LASTEXITCODE -ne 0) { throw "CYCLE_EXECUTION_FAILED" }
} catch {
    ("[{0}] {1}" -f (Get-Date -Format o), $_.Exception.Message) | Out-File -FilePath $Log -Append
    exit 1
}
