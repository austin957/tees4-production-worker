# Read-only process inspection for the PRINTHOST rollout. Load in Windows PowerShell.
if (-not ('Tees4.RolloutProcessIdentity' -as [type])) {
    Add-Type -Language CSharp -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace Tees4
{
    public sealed class RolloutProcessIdentity
    {
        public int ProcessId { get; private set; }
        public DateTime CreatedUtc { get; private set; }
        public string ExecutablePath { get; private set; }
        public string CommandLine { get; private set; }
        public int ParentProcessId { get; private set; }
        public string OwnerSid { get; private set; }
        public bool Elevated { get; private set; }
        public int SessionId { get; private set; }
        public int IntegrityLevel { get; private set; }

        private const uint QueryLimitedInformation = 0x1000;
        private const int ProcessCommandLineInformation = 60;
        private const uint TokenQuery = 0x0008;

        [StructLayout(LayoutKind.Sequential)]
        private struct UnicodeString
        {
            public ushort Length;
            public ushort MaximumLength;
            public IntPtr Buffer;
        }

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern SafeProcessHandle OpenProcess(uint access, bool inherit, int pid);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool GetProcessTimes(SafeProcessHandle process, out long creation, out long exit,
            out long kernel, out long user);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern bool QueryFullProcessImageName(SafeProcessHandle process, uint flags,
            StringBuilder imageName, ref int size);

        [DllImport("ntdll.dll")]
        private static extern int NtQueryInformationProcess(SafeProcessHandle process, int informationClass,
            IntPtr information, int length, out int returnedLength);

        [StructLayout(LayoutKind.Sequential)]
        private struct ProcessBasicInformation
        {
            public IntPtr ExitStatus, PebBase, Affinity, BasePriority, ProcessId, ParentProcessId;
        }

        [DllImport("ntdll.dll", EntryPoint = "NtQueryInformationProcess")]
        private static extern int ReadBasicInformation(SafeProcessHandle process, int informationClass,
            out ProcessBasicInformation information, int length, out int returnedLength);

        [DllImport("advapi32.dll", SetLastError = true)]
        private static extern bool OpenProcessToken(SafeProcessHandle process, uint access, out SafeFileHandle token);

        [DllImport("advapi32.dll", SetLastError = true)]
        private static extern bool GetTokenInformation(SafeFileHandle token, int informationClass,
            out int value, int length, out int returnedLength);

        [DllImport("advapi32.dll", EntryPoint = "GetTokenInformation", SetLastError = true)]
        private static extern bool ReadTokenInformation(SafeFileHandle token, int informationClass,
            IntPtr value, int length, out int returnedLength);

        private static int TokenInteger(SafeFileHandle token, int informationClass)
        {
            int value, length;
            if (!GetTokenInformation(token, informationClass, out value, sizeof(int), out length) || length != sizeof(int))
                throw new InvalidOperationException("The process token could not be verified.");
            return value;
        }

        private void ReadCallerEvidence(SafeProcessHandle process)
        {
            int bytes;
            ProcessBasicInformation info;
            int size = Marshal.SizeOf(typeof(ProcessBasicInformation));
            if (ReadBasicInformation(process, 0, out info, size, out bytes) != 0 || bytes != size ||
                info.ProcessId.ToInt64() != ProcessId || info.ParentProcessId.ToInt64() < 0 ||
                info.ParentProcessId.ToInt64() > Int32.MaxValue)
                throw new InvalidOperationException("The process ancestry could not be verified.");
            ParentProcessId = info.ParentProcessId.ToInt32();
            SafeFileHandle token;
            if (!OpenProcessToken(process, TokenQuery, out token))
                throw new Win32Exception(Marshal.GetLastWin32Error());
            using (token)
            using (var identity = new System.Security.Principal.WindowsIdentity(token.DangerousGetHandle()))
            {
                OwnerSid = identity.User.Value;
                Elevated = TokenInteger(token, 20) == 1;
                SessionId = TokenInteger(token, 12);
                ReadTokenInformation(token, 25, IntPtr.Zero, 0, out bytes);
                if (bytes <= IntPtr.Size || bytes > 4096)
                    throw new InvalidOperationException("The process integrity level could not be read.");
                var buffer = Marshal.AllocHGlobal(bytes);
                try
                {
                    if (!ReadTokenInformation(token, 25, buffer, bytes, out size))
                        throw new Win32Exception(Marshal.GetLastWin32Error());
                    var integritySid = new System.Security.Principal.SecurityIdentifier(Marshal.ReadIntPtr(buffer)).Value;
                    IntegrityLevel = Int32.Parse(integritySid.Substring(integritySid.LastIndexOf('-') + 1));
                }
                finally { Marshal.FreeHGlobal(buffer); }
            }
        }

        public static RolloutProcessIdentity Read(int processId)
        {
            return Read(processId, false);
        }

        public static RolloutProcessIdentity Read(int processId, bool includeCallerEvidence)
        {
            // All evidence is read through one process handle, including after a PID has been reused.
            using (var process = OpenProcess(QueryLimitedInformation, false, processId))
            {
                if (process.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
                long creation, exit, kernel, user;
                if (!GetProcessTimes(process, out creation, out exit, out kernel, out user))
                    throw new Win32Exception(Marshal.GetLastWin32Error());
                if (exit != 0) throw new InvalidOperationException("Process exited during inspection.");

                var image = new StringBuilder(32768);
                int imageSize = image.Capacity;
                if (!QueryFullProcessImageName(process, 0, image, ref imageSize))
                    throw new Win32Exception(Marshal.GetLastWin32Error());

                int length;
                int status = NtQueryInformationProcess(process, ProcessCommandLineInformation, IntPtr.Zero, 0, out length);
                int header = Marshal.SizeOf(typeof(UnicodeString));
                if (length < header || length > 1024 * 1024)
                    throw new InvalidOperationException("Command line size unavailable. NTSTATUS 0x" + status.ToString("X8"));
                IntPtr storage = Marshal.AllocHGlobal(length);
                try
                {
                    int returned;
                    status = NtQueryInformationProcess(process, ProcessCommandLineInformation, storage, length, out returned);
                    if (status != 0 || returned < header || returned > length)
                        throw new InvalidOperationException("Command line unavailable. NTSTATUS 0x" + status.ToString("X8"));

                    var value = (UnicodeString)Marshal.PtrToStructure(storage, typeof(UnicodeString));
                    long offset = value.Buffer.ToInt64() - storage.ToInt64();
                    if (value.Length == 0 || (value.Length & 1) != 0 || value.Length > value.MaximumLength ||
                        offset < header || offset > returned - value.Length)
                        throw new InvalidOperationException("Unverifiable command line data.");
                    string command = Marshal.PtrToStringUni(value.Buffer, value.Length / 2);
                    if (String.IsNullOrWhiteSpace(command) || command.IndexOf('\0') >= 0)
                        throw new InvalidOperationException("Unverifiable command line text.");

                    var identity = new RolloutProcessIdentity {
                        ProcessId = processId,
                        CreatedUtc = DateTime.FromFileTimeUtc(creation),
                        ExecutablePath = image.ToString(),
                        CommandLine = command
                    };
                    if (includeCallerEvidence) identity.ReadCallerEvidence(process);
                    return identity;
                }
                finally { Marshal.FreeHGlobal(storage); }
            }
        }
    }
}
'@ -ErrorAction Stop
}

$script:ConfirmedUnrelatedWorkerProcesses = @{}
$script:WorkerRolloutProcessNames = @('node', 'powershell', 'pwsh', 'powershell_ise')
$script:WorkerCommandPattern = '(?i)Tees4-Production-Worker|shopify-pilot-50d6363|production-worker-cycle\.mjs|production-pipeline\.mjs|invoke-production-(?:cycle|artwork(?:-approval)?)\.ps1|\bproduction-(?:discover|artwork-run|mockupify-authorized-cycle)\b|\bmockupify-writer-'

function Get-WorkerProcessIdentity {
    param([Parameter(Mandatory)][ValidateRange(1, 2147483647)][int]$ProcessId)
    [Tees4.RolloutProcessIdentity]::Read($ProcessId)
}

function Get-WorkerCallerIdentity {
    param([Parameter(Mandatory)][ValidateRange(1, 2147483647)][int]$ProcessId)
    [Tees4.RolloutProcessIdentity]::Read($ProcessId, $true)
}

function Test-SameWorkerProcess {
    param($Expected, $Actual)
    $null -ne $Expected -and $null -ne $Actual -and
        $Expected.ProcessId -eq $Actual.ProcessId -and $Expected.CreatedUtc -eq $Actual.CreatedUtc -and
        $Expected.ExecutablePath -ceq $Actual.ExecutablePath -and $Expected.CommandLine -ceq $Actual.CommandLine
}

function Test-ProductionWorkerIdentity {
    param($Identity)
    $Identity.ExecutablePath -match $script:WorkerCommandPattern -or $Identity.CommandLine -match $script:WorkerCommandPattern
}

function Confirm-UnrelatedWorkerProcess {
    param(
        [Parameter(Mandatory)][Tees4.RolloutProcessIdentity]$ReviewedIdentity,
        [Parameter(Mandatory)][ValidateNotNullOrEmpty()][string]$Reason
    )
    if ([string]::IsNullOrWhiteSpace($Reason)) { throw 'Give the independently verified role of the process.' }
    $CurrentIdentity = Get-WorkerProcessIdentity -ProcessId $ReviewedIdentity.ProcessId
    if (!(Test-SameWorkerProcess $ReviewedIdentity $CurrentIdentity)) {
        throw 'The reviewed process identity changed. Inspect the current process again.'
    }
    if (Test-ProductionWorkerIdentity $CurrentIdentity) { throw 'A production-worker process cannot be cleared as unrelated.' }
    $script:ConfirmedUnrelatedWorkerProcesses[$CurrentIdentity.ProcessId] = @{
        Identity = $CurrentIdentity
        Reason = $Reason.Trim()
    }
    [pscustomobject]@{ ProcessId = $CurrentIdentity.ProcessId; CreatedUtc = $CurrentIdentity.CreatedUtc
        Disposition = 'confirmed unrelated'; Reason = $Reason.Trim() }
}

function Assert-WorkerIdle {
    $Processes = @(Get-Process -ErrorAction Stop)
    $CurrentShell = @($Processes | Where-Object { $_.Id -eq $PID -and $_.ProcessName -in $script:WorkerRolloutProcessNames })
    if ($CurrentShell.Count -ne 1) { throw 'Could not verify the current PowerShell session in the Windows process table.' }

    $Blocked = $false
    foreach ($Process in $Processes) {
        if ($Process.Id -eq $PID -or ($Process.ProcessName -and $Process.ProcessName -notin $script:WorkerRolloutProcessNames)) {
            continue
        }

        $Disposition = 'identity unavailable'
        $CreatedUtc = $null
        try {
            $CreatedUtc = $Process.StartTime.ToUniversalTime()
            $Identity = Get-WorkerProcessIdentity -ProcessId $Process.Id
            if ($CreatedUtc -eq $Identity.CreatedUtc -and $Process.ProcessName) {
                $Approval = $script:ConfirmedUnrelatedWorkerProcesses[$Process.Id]
                if (Test-ProductionWorkerIdentity $Identity) { $Disposition = 'production worker' }
                elseif ($Approval -and (Test-SameWorkerProcess $Approval.Identity $Identity)) {
                    [pscustomobject]@{ Name = $Process.ProcessName; ProcessId = $Process.Id; CreatedUtc = $CreatedUtc
                        Disposition = 'confirmed unrelated'; Reason = $Approval.Reason }
                    continue
                }
                elseif ($Approval) { $Disposition = 'reviewed identity changed' }
                else { $Disposition = 'unreviewed process' }
            }
        } catch {
            # An inaccessible or changing process is never evidence of idleness.
        }
        $Blocked = $true
        [pscustomobject]@{ Name = $Process.ProcessName; ProcessId = $Process.Id; CreatedUtc = $CreatedUtc
            Disposition = $Disposition }
    }
    if ($Blocked) { throw 'Worker idle check blocked. Verify the listed identities and repeat the check.' }
    "Worker idle check passed on $env:COMPUTERNAME at $([DateTime]::UtcNow.ToString('o'))"
}
