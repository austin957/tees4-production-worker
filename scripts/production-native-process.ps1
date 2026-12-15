function Invoke-Tees4NativeCycle {
    param(
        [string]$Root,
        [string]$Entrypoint,
        [string[]]$CycleArguments,
        [string]$Log,
        [string]$CycleId
    )
    $StartInfo = New-Object System.Diagnostics.ProcessStartInfo
    $Node = Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1
    if (-not (Test-Path -LiteralPath $Node.Path -PathType Leaf)) { throw 'CYCLE_NODE_EXECUTABLE_REQUIRED' }
    $StartInfo.FileName = $Node.Path
    $StartInfo.WorkingDirectory = $Root
    $StartInfo.UseShellExecute = $false
    $StartInfo.CreateNoWindow = $true
    # The entry point is a file path and the remaining values are static worker flags.
    $StartInfo.Arguments = (@('"' + $Entrypoint + '"') + $CycleArguments) -join ' '
    $Native = [System.Diagnostics.Process]::Start($StartInfo)
    try {
        ("[{0}] CYCLE_NATIVE_STARTED cycleId={1} launcherPid={2} supervisorPid={3}" -f (Get-Date -Format o), $CycleId, $PID, $Native.Id) |
            Out-File -FilePath $Log -Append
        $Native.WaitForExit()
        $Code = $Native.ExitCode
        ("[{0}] CYCLE_NATIVE_EXIT cycleId={1} code={2} hex=0x{2:x8}" -f (Get-Date -Format o), $CycleId, $Code) |
            Out-File -FilePath $Log -Append
        $Code
    } finally {
        $Native.Dispose()
    }
}
