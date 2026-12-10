function New-Tees4ProductionTriggers([int]$EveryMinutes, [datetime]$UtcNow = [datetime]::UtcNow) {
    $format = "yyyy-MM-dd'T'HH:mm:ss'Z'"
    $culture = [Globalization.CultureInfo]::InvariantCulture
    $first = $UtcNow.Date.AddMinutes(([math]::Floor($UtcNow.TimeOfDay.TotalMinutes / $EveryMinutes) + 1) * $EveryMinutes)
    $repeat = New-ScheduledTaskTrigger -Once -At ($first.ToLocalTime()) `
        -RepetitionInterval (New-TimeSpan -Minutes $EveryMinutes) -RepetitionDuration (New-TimeSpan -Days 1)
    $repeat.StartBoundary = $first.ToString($format, $culture)
    $repeat.Repetition.Duration = $null
    $repeat

    if (60 % $EveryMinutes -ne 0) {
        # Chicago's 10 PM is 03:00 UTC in daylight time or 04:00 UTC in standard time.
        # Keep an exact resume opportunity for custom intervals that drift off the hour.
        # The worker's America/Chicago gate remains authoritative at both times.
        foreach ($hour in @(3, 4)) {
            $boundary = $UtcNow.Date.AddHours($hour)
            if ($boundary -le $UtcNow) { $boundary = $boundary.AddDays(1) }
            $daily = New-ScheduledTaskTrigger -Daily -At ($boundary.ToLocalTime())
            $daily.StartBoundary = $boundary.ToString($format, $culture)
            $daily
        }
    }
}


function Test-Tees4UnattendedWindow([datetime]$UtcNow = [datetime]::UtcNow) {
    # Windows' Central Standard Time zone follows America/Chicago DST rules.
    $Zone = [TimeZoneInfo]::FindSystemTimeZoneById('Central Standard Time')
    $Central = [TimeZoneInfo]::ConvertTimeFromUtc($UtcNow, $Zone).TimeOfDay
    # The Node worker reserves the same two minutes for requests and a checkpoint.
    return ($Central -lt (New-TimeSpan -Hours 16 -Minutes 13) -or $Central -ge (New-TimeSpan -Hours 22))
}
