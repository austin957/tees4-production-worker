param(
    [string]$TaskName = "Tees4 Production Worker",
    [int]$EveryMinutes = 15
)

$ErrorActionPreference = "Stop"
if ($EveryMinutes -lt 5 -or $EveryMinutes -gt 60) { throw "Invalid interval" }
$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
if (-not (Test-Path -LiteralPath (Join-Path $Root "dist\src\cli.js"))) {
    throw "Build and test the reviewed revision before scheduling."
}
$Invoke = Join-Path $PSScriptRoot "invoke-production-cycle.ps1"
$Action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $Invoke + '"') -WorkingDirectory $Root
$Trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).Date.AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes $EveryMinutes) -RepetitionDuration (New-TimeSpan -Days 3650)
$Settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 15) -StartWhenAvailable
Register-ScheduledTask -TaskName $TaskName -Action $Action -Trigger $Trigger -Settings $Settings -Description "Tees4 read-only worker cycles; no product writes authorized" -Force | Out-Null
Write-Host "Task registered. No live write permission is enabled."
