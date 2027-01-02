param(
    [switch]$PhaseC,
    [switch]$Execute,
    [string]$ActivationFile,
    [switch]$VerifyReadiness,
    [string]$Candidate,
    [string]$CompletionOnlyExport
)

$ErrorActionPreference = "Stop"
$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$Stamp = Get-Date -Format "yyyy-MM-dd"
$LogDirectory = Join-Path $env:LOCALAPPDATA "Tees4-Production-Worker\logs"
New-Item -ItemType Directory -Path $LogDirectory -Force | Out-Null
$Log = Join-Path $LogDirectory "cycle-$Stamp.log"

$Started = Get-Date
$ArtworkMutex = $null
$ArtworkLockHeld = $false
try {
    . (Join-Path $PSScriptRoot 'production-task-triggers.ps1')
    . (Join-Path $PSScriptRoot 'production-native-process.ps1')
    if ($VerifyReadiness -and ($Execute -or -not $PhaseC -or -not $ActivationFile)) { throw "CYCLE_READINESS_ARGUMENTS" }
    if (-not ($Execute -and $PhaseC) -and -not $VerifyReadiness -and -not (Test-Tees4UnattendedWindow)) {
        ("[{0}] CYCLE_SKIPPED PRODUCTION_WINDOW workerStarted=false" -f $Started.ToString("o")) |
            Out-File -FilePath $Log -Append
        exit 0
    }
    if ($Execute -and -not $PhaseC) { throw "CYCLE_PHASE_C_REQUIRED" }
    if ($Candidate -and (-not $Execute -or -not $PhaseC -or -not $ActivationFile -or $Candidate -cnotmatch '^[A-Za-z0-9_-]+$')) {
        throw 'CYCLE_PHASE_C_CANDIDATE_INVALID'
    }
    if ($PSBoundParameters.ContainsKey('CompletionOnlyExport') -and (!$Candidate -or $CompletionOnlyExport -cnotmatch '^[1-9][0-9]*$')) {
        throw 'CYCLE_PHASE_C_COMPLETION_EXPORT_INVALID'
    }
    ("[{0}] CYCLE_START phaseC={1} execute={2}" -f $Started.ToString("o"), $PhaseC.IsPresent, $Execute.IsPresent) |
        Out-File -FilePath $Log -Append
    if ($ActivationFile) {
        if (-not $PhaseC -or $ActivationFile -notmatch '^(?:[A-Za-z]:[\\/]|\\\\)') { throw "CYCLE_ACTIVATION_PATH_REQUIRED" }
        $Activation = Get-Content -LiteralPath $ActivationFile -Raw | ConvertFrom-Json
        $CompletionSetting = $Activation.PSObject.Properties['masterInputCompletionWriteEnabled']
        if ($CompletionSetting -and $CompletionSetting.Value -isnot [bool]) {
            throw 'CYCLE_COMPLETION_SETTING_INVALID'
        }
        $CompletionEnabled = $Execute -and $CompletionSetting.Value -eq $true
        $Paths = @{
            policyFile = 'TEES4_PHASE_C_POLICY_FILE'
            database = 'TEES4_DATABASE'
            queueDatabase = 'TEES4_PRODUCTION_QUEUE_DATABASE'
            artworkJournal = 'TEES4_ARTWORK_UPLOAD_JOURNAL'
            artworkConfig = 'TEES4_PRODUCTION_ARTWORK_CONFIG'
            colorMappings = 'TEES4_PHASE_C_COLOR_MAPPINGS'
        }
        if ($Activation.automaticSkuPolicyFile) {
            $Paths.automaticSkuPolicyFile = 'TEES4_AUTOMATIC_SKU_POLICY_FILE'
        } else {
            Remove-Item Env:TEES4_AUTOMATIC_SKU_POLICY_FILE -ErrorAction SilentlyContinue
        }
        # The owner-authorized scheduled route finalizes SKUs directly in Shopify.
        Remove-Item Env:TEES4_AUTOMATIC_SKU_HEXTOM_FILE -ErrorAction SilentlyContinue
        $Margin = $Activation.exportMarginMinutes
        if (($Margin -isnot [int] -and $Margin -isnot [long]) -or $Margin -lt 60) { throw "CYCLE_EXPORT_MARGIN_REQUIRED" }
        foreach ($Name in $Paths.Keys) {
            $Value = $Activation.$Name
            if ($Value -isnot [string] -or $Value -notmatch '^(?:[A-Za-z]:[\\/]|\\\\)' -or
                -not (Test-Path -LiteralPath $Value -PathType Leaf)) { throw "CYCLE_ACTIVATION_FILE_REQUIRED:$Name" }
            Set-Item -Path ("Env:" + $Paths[$Name]) -Value $Value
        }
        $Policy = Get-Content -LiteralPath $env:TEES4_PHASE_C_POLICY_FILE -Raw | ConvertFrom-Json
        if ($Policy.schemaVersion -ne 3 -or $Policy.creationMode -cne 'owner-authorized-window-v1' -or $Policy.enabled -isnot [bool] -or -not $Policy.enabled) { throw "CYCLE_CREATION_POLICY_REQUIRED" }
        if ($Execute -or $VerifyReadiness) {
            $Backup = $Activation.durabilityBackupDirectory
            if ($Backup -isnot [string] -or $Backup -notmatch '^(?:[A-Za-z]:[\\/]|\\\\)' -or
                -not (Test-Path -LiteralPath $Backup -PathType Container)) { throw "CYCLE_DURABILITY_BACKUP_DIRECTORY_REQUIRED" }
            $env:TEES4_MOCKUPIFY_DURABILITY_BACKUP_DIRECTORY = $Backup
        }
        $env:TEES4_PHASE_C_GENERAL_ADMISSION = 'true'
        $env:TEES4_MOCKUPIFY_EXPORT_MARGIN_MINUTES = [string]$Margin
        $env:TEES4_PIPELINE_UNATTENDED_ENABLED = if ($Execute) { 'true' } else { 'false' }
        $env:TEES4_MASTER_INPUT_COMPLETION_WRITE_ENABLED = if ($CompletionEnabled) { 'true' } else { 'false' }
        $env:TEES4_ARTWORK_DRIVE_UPLOAD_ENABLED = 'false'
        if ($Execute) {
            # Use the existing destination-only writer under the same Windows principal.
            # Share the artwork scheduler's mutex so both entry points cannot create concurrently.
            $ArtworkMutex = [System.Threading.Mutex]::new($false, 'Global\Tees4ProductionArtworkWorker')
            try { $ArtworkLockHeld = $ArtworkMutex.WaitOne(0) }
            catch [System.Threading.AbandonedMutexException] { $ArtworkLockHeld = $true }
            if (!$ArtworkLockHeld) {
                'CYCLE_DEFERRED ARTWORK_SCHEDULE_LOCK workerStarted=false' | Out-File -FilePath $Log -Append
                exit 0
            }
            $ProfilePath = Join-Path $env:LOCALAPPDATA 'Tees4-Production-Worker\artwork-scheduler\profile.clixml'
            $ArtworkProfile = $null
            if (Test-Path -LiteralPath $ProfilePath -PathType Leaf) {
                $ArtworkProfile = Import-Clixml -LiteralPath $ProfilePath
                if ($ArtworkProfile.UserSid -ne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) {
                    throw 'ARTWORK_SCHEDULE_IDENTITY'
                }
                $env:TEES4_LEGACY_ARTWORK_WORKER_DATABASE = $ArtworkProfile.Environment['TEES4_DATABASE']
                if (!$env:TEES4_ARTWORK_DRIVE_WRITER_CREDENTIALS) {
                    $env:TEES4_ARTWORK_DRIVE_WRITER_CREDENTIALS = $ArtworkProfile.Environment['TEES4_ARTWORK_DRIVE_WRITER_CREDENTIALS']
                }
                if (!$env:TEES4_ARTWORK_AUTH_MODE) {
                    $env:TEES4_ARTWORK_AUTH_MODE = $ArtworkProfile.Environment['TEES4_ARTWORK_AUTH_MODE']
                }
                if ($env:TEES4_ARTWORK_AUTH_MODE -ceq 'workload' -and !$env:GOOGLE_APPLICATION_CREDENTIALS) {
                    $env:GOOGLE_APPLICATION_CREDENTIALS = $ArtworkProfile.Environment['GOOGLE_APPLICATION_CREDENTIALS']
                }
            }
            if ($CompletionEnabled) {
                if (!$ArtworkProfile -or $ArtworkProfile.Environment['TEES4_ARTWORK_AUTH_MODE'] -cne 'workload' -or
                    !$ArtworkProfile.Environment['GOOGLE_APPLICATION_CREDENTIALS']) {
                    throw 'CYCLE_COMPLETION_WORKLOAD_PROFILE_REQUIRED'
                }
                $env:GOOGLE_APPLICATION_CREDENTIALS = $ArtworkProfile.Environment['GOOGLE_APPLICATION_CREDENTIALS']
            }
            if (!$CompletionOnlyExport) { $env:TEES4_ARTWORK_DRIVE_UPLOAD_ENABLED = 'true' }
        }
        Remove-Item Env:TEES4_PHASE_C_CANDIDATE, Env:TEES4_PHASE_C_MANIFESTS, Env:TEES4_PHASE_C_COMPLETION_ONLY_EXPORT -ErrorAction SilentlyContinue
        if ($Candidate) { $env:TEES4_PHASE_C_CANDIDATE = $Candidate }
        if ($CompletionOnlyExport) { $env:TEES4_PHASE_C_COMPLETION_ONLY_EXPORT = $CompletionOnlyExport }
    }
    # Task Scheduler doesn't automatically inherit interactive PowerShell vars.
    if (-not $env:TEES4_DATABASE -or -not $env:TEES4_PRODUCTION_QUEUE_DATABASE) {
        throw "CYCLE_DATABASE_ENV_REQUIRED"
    }
    Set-Location -LiteralPath $Root
    if ($VerifyReadiness) {
        $Report = & node.exe (Join-Path $Root 'dist\src\cli.js') production-mockupify-template-readiness `
            --policy $env:TEES4_PHASE_C_POLICY_FILE --color-mappings $env:TEES4_PHASE_C_COLOR_MAPPINGS
        if ($LASTEXITCODE -ne 0) { throw "CYCLE_READINESS_FAILED:$LASTEXITCODE" }
        $Report | Write-Output
        if (($Report | Out-String | ConvertFrom-Json).ready -ne $true) { throw "CYCLE_READINESS_BLOCKED" }
        ("[{0}] CYCLE_READINESS_VERIFIED" -f (Get-Date -Format o)) | Out-File -FilePath $Log -Append
        return
    }
    $CycleArguments = @()
    if ($PhaseC) { $CycleArguments += '--phase-c' }
    if ($Execute) { $CycleArguments += '--execute' }
    # Give the native supervisor independent console lifetime and record its
    # OS exit status without piping its output through Windows PowerShell.
    $CycleId = [guid]::NewGuid().ToString('N')
    $CyclePrefix = Join-Path $LogDirectory "cycle-$CycleId"
    $env:TEES4_CYCLE_LOG_PREFIX = $CyclePrefix
    $CycleExitCode = Invoke-Tees4NativeCycle -Root $Root -Entrypoint (Join-Path $Root 'scripts\production-worker-cycle.mjs') `
        -CycleArguments $CycleArguments -Log $Log -CycleId $CycleId
    if ($CycleExitCode -ne 0) { throw "CYCLE_EXECUTION_FAILED:$CycleExitCode" }
    ("[{0}] CYCLE_PROCESS_FINISHED elapsedSeconds={1}" -f (Get-Date -Format o), [Math]::Round(((Get-Date) - $Started).TotalSeconds, 1)) |
        Out-File -FilePath $Log -Append
} catch {
    ("[{0}] {1}" -f (Get-Date -Format o), $_.Exception.Message) | Out-File -FilePath $Log -Append
    exit 1
} finally {
    if ($ArtworkLockHeld) { $ArtworkMutex.ReleaseMutex() }
    if ($ArtworkMutex) { $ArtworkMutex.Dispose() }
}
