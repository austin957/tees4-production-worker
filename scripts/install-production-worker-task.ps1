param(
    [string]$TaskName = "Tees4 Production Worker",
    [int]$EveryMinutes = 15,
    [switch]$PhaseC,
    [switch]$Execute
)

$ErrorActionPreference = "Stop"
if ($Execute -and -not $PhaseC) { throw "Use -PhaseC to configure a supervised policy cycle." }
if ($EveryMinutes -lt 5 -or $EveryMinutes -gt 60) { throw "Invalid interval" }
$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
if (-not (Test-Path -LiteralPath (Join-Path $Root "dist\src\cli.js"))) {
    throw "Build and test the reviewed revision before scheduling."
}
$Invoke = Join-Path $PSScriptRoot "invoke-production-cycle.ps1"
$Arguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $Invoke + '"'
if ($PhaseC) { $Arguments += ' -PhaseC' }
if ($Execute) { $Arguments += ' -Execute' }
$Action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument $Arguments -WorkingDirectory $Root
$Trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).Date.AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes $EveryMinutes) -RepetitionDuration (New-TimeSpan -Days 3650)
$RunLimitMinutes = if ($PhaseC) { 60 } else { 15 }
$Settings = New-ScheduledTaskSettingsSet -Disable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes $RunLimitMinutes) -StartWhenAvailable
Register-ScheduledTask -TaskName $TaskName -Action $Action -Trigger $Trigger -Settings $Settings -Description "Tees4 bounded production worker cycles" -Force | Out-Null
Write-Host "Task registered disabled. Review the task identity, environment and policy before activation."
