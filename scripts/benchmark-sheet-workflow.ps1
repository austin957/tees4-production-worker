param(
  [ValidateRange(1, 10)]
  [int]$Runs = 3
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$testPath = Join-Path $root 'dist/test/production-preparation.test.js'
if (-not (Test-Path -LiteralPath $testPath)) { throw 'Build the Worker before running the disposable workflow benchmark.' }
$original = [Environment]::GetEnvironmentVariable('TEES4_SYNTHETIC_FULL_WORKFLOW', 'Process')
[Environment]::SetEnvironmentVariable('TEES4_SYNTHETIC_FULL_WORKFLOW', 'true', 'Process')
try {
  for ($run = 1; $run -le $Runs; $run++) {
    $modes = @('legacy full cycle', 'spreadsheet-first full cycle')
    if ($run % 2 -eq 0) { [array]::Reverse($modes) }
    foreach ($mode in $modes) {
      $mutex = [System.Threading.Mutex]::new($false, 'LocalTees4Replica-' + [guid]::NewGuid())
      try {
        if (-not $mutex.WaitOne(0)) { throw 'The disposable benchmark mutex was busy.' }
        $watch = [System.Diagnostics.Stopwatch]::StartNew()
        try {
          $result = & node --disable-warning=ExperimentalWarning --test "--test-name-pattern=$mode" $testPath
          if ($LASTEXITCODE -ne 0) { throw ($result -join [Environment]::NewLine) }
        } finally {
          $mutex.ReleaseMutex()
          $watch.Stop()
        }
        $row = $result | Where-Object { $_ -like '{"scenario":*' } | ConvertFrom-Json
        if (-not $row -or $row.scenario -ne $mode) { throw 'The fixture did not emit matching workflow measurements.' }
        $row | Add-Member -NotePropertyName run -NotePropertyValue $run
        $row | Add-Member -NotePropertyName nativeMutexOwnershipMs -NotePropertyValue $watch.Elapsed.TotalMilliseconds
        $row | ConvertTo-Json -Compress -Depth 4
      } finally {
        $mutex.Dispose()
      }
    }
  }
} finally {
  [Environment]::SetEnvironmentVariable('TEES4_SYNTHETIC_FULL_WORKFLOW', $original, 'Process')
}
