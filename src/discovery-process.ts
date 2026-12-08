import { execFileSync } from 'node:child_process';
import { win32 } from 'node:path';
import { WorkerError } from './model.js';

export function discoveryProcessAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw new WorkerError('PRODUCTION_SCAN_PROCESS_UNVERIFIED', 'The recorded discovery process could not be checked.');
  }
}

export function assertLegacyDiscoveryIdle() {
  if (process.platform !== 'win32') {
    throw new WorkerError('PRODUCTION_SCAN_LEGACY_HOST', 'Run legacy discovery recovery on the original Windows worker host.');
  }
  let processes: unknown;
  try {
    const powershell = win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const command = [
      "$ErrorActionPreference = 'Stop'",
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
      `$p = @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Select-Object ProcessId,CommandLine)`,
      'ConvertTo-Json -InputObject $p -Compress',
    ].join('; ');
    const encoded = Buffer.from(command, 'utf16le').toString('base64');
    processes = JSON.parse(execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { encoding: 'utf8', windowsHide: true, timeout: 8_000, stdio: ['ignore', 'pipe', 'pipe'] }));
  } catch {
    throw new WorkerError('PRODUCTION_SCAN_PROCESS_UNVERIFIED', 'Windows did not return a verifiable list of Node workers.');
  }
  verifyLegacyDiscoveryProcesses(processes, process.pid);
}

export function verifyLegacyDiscoveryProcesses(processes: unknown, ownPid: number) {
  if (!Array.isArray(processes) || !processes.some(item => item?.ProcessId === ownPid) ||
      processes.some(item => !Number.isSafeInteger(item?.ProcessId) || item.ProcessId <= 0 || typeof item.CommandLine !== 'string' || !item.CommandLine.trim())) {
    throw new WorkerError('PRODUCTION_SCAN_PROCESS_UNVERIFIED', 'Some Windows Node processes could not be identified.');
  }
  if (processes.some(item => item.ProcessId !== ownPid &&
      /(?:^|[\s"'])(?:production-discover|production-artwork-run)(?=$|[\s"'])|(?:production-pipeline|production-worker-cycle)\.mjs(?=$|[\s"'])/i.test(item.CommandLine))) {
    throw new WorkerError('PRODUCTION_SCAN_PROCESS_ACTIVE', 'A Windows discovery-capable worker is still active. Wait for it to exit before recovery.');
  }
}
