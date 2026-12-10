[CmdletBinding()]
param(
    [ValidateSet('Install', 'Migrate', 'UpdateSchedule', 'Verify', 'Status', 'Pause', 'Resume', 'Uninstall')]
    [string]$Action = 'Install',
    [ValidateRange(1, 60)]
    [int]$EveryMinutes = 15,
    [switch]$RunWhenLoggedOff,
    [switch]$ApproveUploads
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'production-task-triggers.ps1')
$taskName = 'Tees4 Production Artwork'
$verifyName = 'Tees4 Production Artwork - Dry Run'
$root = Split-Path -Parent $PSScriptRoot
$runner = Join-Path $PSScriptRoot 'invoke-production-artwork.ps1'
$state = Join-Path $env:LOCALAPPDATA 'Tees4-Production-Worker\artwork-scheduler'
$profilePath = Join-Path $state 'profile.clixml'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$powershell = Join-Path $PSHOME 'powershell.exe'
if (!(Test-Path -LiteralPath $powershell -PathType Leaf)) {
    throw 'Run this installer in Windows PowerShell 5.1 using the existing Tees-4 Windows account.'
}

function Get-ArtworkTask([string]$Name) {
    Get-ScheduledTask -TaskName $Name -TaskPath '\' -ErrorAction SilentlyContinue
}

function Get-RunnerArguments([bool]$Live, [switch]$Legacy) {
    $arguments = '-NoProfile -NonInteractive'
    if (!$Legacy) { $arguments += ' -ExecutionPolicy Bypass' }
    $arguments += ' -File "' + $runner + '"'
    if ($Live) { $arguments += ' -Upload' }
    $arguments
}

function Resolve-ArtworkTaskSid([string]$UserId) {
    if ([string]::IsNullOrWhiteSpace($UserId)) { return $null }

    try {
        if ($UserId -match '^S-[0-9]+(?:-[0-9]+)+$') {
            return [Security.Principal.SecurityIdentifier]::new($UserId)
        }

        # A short Task Scheduler username is local. Qualify it before Windows can search trusted domains.
        if ($UserId.StartsWith('.\')) {
            $UserId = [Environment]::MachineName + $UserId.Substring(1)
        } elseif ($UserId -notmatch '[@\\]') {
            $UserId = [Environment]::MachineName + '\' + $UserId
        }
        $account = [Security.Principal.NTAccount]::new($UserId)
        return $account.Translate([Security.Principal.SecurityIdentifier])
    } catch {
        return $null
    }
}

function Assert-ArtworkTask($Task, [bool]$Live, [switch]$AllowLegacyArguments) {
    if (!$Task -or @($Task.Actions).Count -ne 1 -or
        $Task.Actions[0].Execute -ne $powershell -or
        ($Task.Actions[0].Arguments -cne (Get-RunnerArguments $Live) -and
            (!$AllowLegacyArguments -or $Task.Actions[0].Arguments -cne (Get-RunnerArguments $Live -Legacy))) -or
        $Task.Actions[0].WorkingDirectory -ne $root -or
        !$identity.User.Equals((Resolve-ArtworkTaskSid $Task.Principal.UserId))) {
        throw 'The task is missing or belongs to another checkout or Windows identity.'
    }
}

function Update-ArtworkTaskLaunch($Task, $Verification) {
    Assert-ArtworkTask $Task $true -AllowLegacyArguments
    Assert-ArtworkTask $Verification $false -AllowLegacyArguments
    if ($Task.Settings.Enabled -ne $false -or $Task.State -in @('Running', 'Queued') -or
        $Verification.State -in @('Running', 'Queued')) {
        throw 'Keep the live artwork task disabled and wait for both tasks to be idle before migrating.'
    }

    foreach ($entry in @($Task, $Verification)) {
        $live = $entry.TaskName -eq $Task.TaskName
        $arguments = Get-RunnerArguments $live
        if ($entry.Actions[0].Arguments -ceq $arguments) { continue }
        $action = New-ScheduledTaskAction -Execute $powershell -Argument $arguments -WorkingDirectory $root
        Set-ScheduledTask -TaskName $entry.TaskName -TaskPath $entry.TaskPath -Action $action | Out-Null
        $updated = Get-ArtworkTask $entry.TaskName
        Assert-ArtworkTask $updated $live
        if ($updated.Settings.Enabled -ne $entry.Settings.Enabled) {
            throw 'Task Scheduler returned an unexpected enabled state after updating the action.'
        }
    }
}

function Register-ArtworkTask([string]$Name, [bool]$Live, [bool]$UsePassword) {
    $taskAction = New-ScheduledTaskAction -Execute $powershell -Argument (Get-RunnerArguments $Live) -WorkingDirectory $root
    $settings = New-ScheduledTaskSettingsSet -Disable:$Live -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 2)
    $logon = if ($UsePassword) { 'Password' } else { 'Interactive' }
    $principal = New-ScheduledTaskPrincipal -UserId $identity.Name -LogonType $logon -RunLevel Limited
    $definition = @{
        Action = $taskAction
        Principal = $principal
        Settings = $settings
        Description = 'Tees-4 artwork only. Dry-run verification uses read-only requests.'
    }
    if ($Live) {
        $definition.Trigger = @(New-Tees4ProductionTriggers $EveryMinutes)
    }
    $task = New-ScheduledTask @definition
    $registration = @{ TaskName = $Name; TaskPath = '\'; InputObject = $task }
    if ($UsePassword) {
        $credential = Get-Credential -UserName $identity.Name -Message 'Use your current Windows account for Task Scheduler.'
        if (!$credential -or $credential.UserName -ne $identity.Name) { throw 'Use the current Windows account.' }
        $registration.User = $identity.Name
        $registration.Password = $credential.GetNetworkCredential().Password
    }
    Register-ScheduledTask @registration | Out-Null
}

$task = Get-ArtworkTask $taskName
$verification = Get-ArtworkTask $verifyName

switch ($Action) {
    'Install' {
        if ($task -or $verification) { throw 'Artwork tasks already exist. Pause and uninstall before changing the installation.' }
        if (!(Test-Path -LiteralPath (Join-Path $root 'dist\src\cli.js') -PathType Leaf)) {
            throw 'Build and test this checkout before installing.'
        }
        $node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
        if ((& $node --version) -notmatch '^v24\.') { throw 'Install Node.js 24 before setting up the artwork task.' }
        $settings = @{}
        $fileKeys = @('TEES4_DATABASE', 'TEES4_PRODUCTION_QUEUE_DATABASE', 'TEES4_PRODUCTION_ARTWORK_CONFIG',
            'TEES4_ARTWORK_UPLOAD_JOURNAL', 'GOOGLE_APPLICATION_CREDENTIALS', 'TEES4_ARTWORK_DRIVE_WRITER_CREDENTIALS')
        foreach ($key in $fileKeys) {
            $value = [Environment]::GetEnvironmentVariable($key)
            if ([string]::IsNullOrWhiteSpace($value) -or !(Test-Path -LiteralPath $value -PathType Leaf)) {
                throw "Set $key to its existing local file before installing."
            }
            $settings[$key] = (Resolve-Path -LiteralPath $value).ProviderPath
        }
        if ($settings.GOOGLE_APPLICATION_CREDENTIALS -eq $settings.TEES4_ARTWORK_DRIVE_WRITER_CREDENTIALS) {
            throw 'Use separate reader and uploader credentials.'
        }
        foreach ($key in @('TEES4_SHOPIFY_DOMAIN', 'TEES4_SHOPIFY_SHOP_ID', 'TEES4_SHOPIFY_CLIENT_ID', 'TEES4_SHOPIFY_CLIENT_SECRET')) {
            $value = [Environment]::GetEnvironmentVariable($key)
            if ([string]::IsNullOrWhiteSpace($value)) { throw "Set $key for the read-only Shopify scan." }
            if ($key -ne 'TEES4_SHOPIFY_CLIENT_SECRET') { $settings[$key] = $value }
        }
        if ($env:TEES4_SHOPIFY_API_VERSION) { $settings.TEES4_SHOPIFY_API_VERSION = $env:TEES4_SHOPIFY_API_VERSION }
        New-Item -ItemType Directory -Path $state -Force | Out-Null
        $artworkProfile = @{
            UserSid = $identity.User.Value
            Node = $node
            Environment = $settings
            ShopifySecret = (ConvertTo-SecureString $env:TEES4_SHOPIFY_CLIENT_SECRET -AsPlainText -Force)
        }
        $artworkProfile | Export-Clixml -LiteralPath $profilePath
        Register-ArtworkTask $taskName $true $RunWhenLoggedOff.IsPresent
        Write-Output 'Installed with scheduling disabled. Use Verify for the on-demand dry run.'
    }
    'Migrate' {
        Update-ArtworkTaskLaunch $task $verification
        Write-Output 'Artwork task launch actions updated. The live task remains disabled.'
    }
    'UpdateSchedule' {
        Assert-ArtworkTask $task $true
        if ($task.Settings.Enabled -or $task.State -in @('Running', 'Queued')) {
            throw 'Keep the live task disabled and wait for it to be idle before updating its triggers.'
        }
        $triggers = @(New-Tees4ProductionTriggers $EveryMinutes)
        Set-ScheduledTask -TaskName $task.TaskName -TaskPath $task.TaskPath -Trigger $triggers | Out-Null
        $updated = Get-ArtworkTask $task.TaskName
        Assert-ArtworkTask $updated $true
        if ($updated.Settings.Enabled -or @($updated.Triggers).Count -ne $triggers.Count) {
            throw 'Task Scheduler returned unexpected scheduling settings.'
        }
        Write-Output 'Artwork schedule updated. The live task remains disabled.'
    }
    'Verify' {
        Assert-ArtworkTask $task $true
        if ($task.Settings.Enabled -or $task.State -in @('Running', 'Queued')) {
            throw 'Pause artwork scheduling and wait for the active run to finish.'
        }
        if (!$verification) {
            Register-ArtworkTask $verifyName $false ($task.Principal.LogonType -eq 'Password')
            $verification = Get-ArtworkTask $verifyName
        }
        Assert-ArtworkTask $verification $false
        if ($verification.State -in @('Running', 'Queued')) { throw 'The dry run is already in progress.' }
        Start-ScheduledTask -InputObject $verification
        Write-Output 'Started the on-demand artwork dry run. Use Status to check its outcome.'
    }
    'Status' {
        foreach ($entry in @($task, $verification)) {
            if ($entry) {
                $info = Get-ScheduledTaskInfo -InputObject $entry
                $latestLog = Get-ChildItem -LiteralPath $state -Filter 'artwork-*.log' -ErrorAction SilentlyContinue |
                    Sort-Object LastWriteTime -Descending | Select-Object -First 1
                [pscustomobject]@{
                    TaskName = $entry.TaskName; State = $entry.State; Enabled = $entry.Settings.Enabled
                    Account = $entry.Principal.UserId; Logon = $entry.Principal.LogonType
                    LastRun = $info.LastRunTime; LastResult = $info.LastTaskResult; NextRun = $info.NextRunTime
                    Arguments = $entry.Actions[0].Arguments; LatestLog = $latestLog.FullName; LatestLogWrite = $latestLog.LastWriteTime
                }
            }
        }
        if (!$task -and !$verification) { Write-Output 'Artwork tasks are absent.' }
    }
    'Pause' {
        Assert-ArtworkTask $task $true
        Disable-ScheduledTask -InputObject $task | Out-Null
        Write-Output 'Disabled future runs. Any active upload may finish.'
    }
    'Resume' {
        Assert-ArtworkTask $task $true
        Assert-ArtworkTask $verification $false
        if (!$ApproveUploads) { throw 'Owner approval is required. Use Resume -ApproveUploads after reviewing the dry-run log.' }
        $info = Get-ScheduledTaskInfo -InputObject $verification
        if ($verification.State -in @('Running', 'Queued') -or $info.LastTaskResult -ne 0 -or
            $info.LastRunTime -lt (Get-Item -LiteralPath $profilePath).LastWriteTime.AddSeconds(-1)) {
            throw 'Complete a successful scheduled dry run for this installation first.'
        }
        Enable-ScheduledTask -InputObject $task | Out-Null
    }
    'Uninstall' {
        if ($task) {
            Assert-ArtworkTask $task $true
            if ($task.Settings.Enabled -or $task.State -in @('Running', 'Queued')) {
                throw 'Pause artwork scheduling and wait for the task to finish before uninstalling.'
            }
        }
        if ($verification) {
            Assert-ArtworkTask $verification $false
            if ($verification.State -in @('Running', 'Queued')) { throw 'Wait for the dry run to finish before uninstalling.' }
            Unregister-ScheduledTask -InputObject $verification -Confirm:$false
        }
        if ($task) { Unregister-ScheduledTask -InputObject $task -Confirm:$false }
        Write-Output 'Artwork tasks removed. Local databases, credentials, configuration, and logs were preserved.'
    }
}
