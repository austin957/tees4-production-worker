$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
. (Join-Path $root 'scripts/production-task-triggers.ps1')

# Build trigger objects without registering or running any Windows task.
function New-ScheduledTaskTrigger {
    param([switch]$Once, [switch]$Daily, [datetime]$At, [timespan]$RepetitionInterval, [timespan]$RepetitionDuration)
    [pscustomobject]@{
        StartBoundary = $At.ToString('s')
        Daily = $Daily.IsPresent
        Repetition = [pscustomobject]@{ Interval = $RepetitionInterval; Duration = $RepetitionDuration }
    }
}

foreach ($now in @([datetime]'2026-03-08T02:47:30', [datetime]'2026-11-01T03:58:00')) {
    $utc = [datetime]::SpecifyKind($now, [DateTimeKind]::Utc)
    $default = @(New-Tees4ProductionTriggers 15 $utc)
    $start = [DateTimeOffset]::Parse($default[0].StartBoundary)
    if ($default.Count -ne 1 -or $start.Offset.TotalMinutes -ne 0 -or $start.Minute % 15 -ne 0 -or
        $start.UtcDateTime -le $utc -or $null -ne $default[0].Repetition.Duration) {
        throw 'Default trigger must repeat indefinitely from the next UTC quarter-hour.'
    }
    $custom = @(New-Tees4ProductionTriggers 17 $utc)
    if ($custom.Count -ne 3 -or !$custom[1].Daily -or !$custom[2].Daily -or
        $custom[1].StartBoundary -notmatch 'T03:00:00Z$' -or $custom[2].StartBoundary -notmatch 'T04:00:00Z$') {
        throw 'Custom interval must retain a 10 PM Chicago wake-up in both DST offsets.'
    }
}
Write-Output 'Tees-4 task scheduling checks passed.'

foreach ($entry in @(
    @('2026-03-08T21:12:59Z', $true), @('2026-03-08T21:13:00Z', $false),
    @('2026-03-08T21:15:00Z', $false), @('2026-03-09T02:59:59Z', $false), @('2026-03-09T03:00:00Z', $true),
    @('2026-11-01T22:15:00Z', $false), @('2026-11-02T03:59:59Z', $false), @('2026-11-02T04:00:00Z', $true)
)) {
    $utc = ([DateTimeOffset]::Parse($entry[0])).UtcDateTime
    if ((Test-Tees4UnattendedWindow $utc) -ne $entry[1]) { throw "Unexpected unattended window at $utc" }
}

# Ensure the installed artwork launch path refuses protected hours before
# loading the automation profile or starting any provider/API work.
$artworkRunner = Get-Content -LiteralPath (Join-Path $root 'scripts/invoke-production-artwork.ps1') -Raw
$windowInclude = $artworkRunner.IndexOf("production-task-triggers.ps1")
$windowGate = $artworkRunner.IndexOf("if (!(Test-Tees4UnattendedWindow))")
$profileLoad = $artworkRunner.IndexOf("Import-Clixml")
$workerLaunch = $artworkRunner.IndexOf("WORKER_LAUNCH")
if ($windowInclude -lt 0 -or $windowGate -le $windowInclude -or
    $profileLoad -le $windowGate -or $workerLaunch -le $windowGate -or
    !$artworkRunner.Contains("SKIPPED_OUTSIDE_PRODUCTION_WINDOW")) {
    throw 'Artwork scheduled launcher must gate protected hours before credentials and worker launch.'
}
Write-Output 'Artwork launcher protected-window ordering checks passed.'
