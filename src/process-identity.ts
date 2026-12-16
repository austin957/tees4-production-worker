import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, readlinkSync } from 'node:fs';
import { hostname } from 'node:os';
import { win32 } from 'node:path';
import { WorkerError } from './model.js';

type ProcessIdentity = { host: string; machine: string; pid: number; started: string };
const host = hostname().toLowerCase();
const prefix = 'process-v1:';

function probe(pid: number): { machine: string; started: string | null } {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Invalid PID');
  if (process.platform === 'win32') {
    const powershell = win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const script = [
      "$ErrorActionPreference = 'Stop'",
      "$machine = (Get-ItemProperty -LiteralPath 'HKLM:\\SOFTWARE\\Microsoft\\Cryptography' -Name MachineGuid).MachineGuid",
      '$started = $null',
      `try { $target = [System.Diagnostics.Process]::GetProcessById(${pid}) }`,
      'catch {',
      '  if ($_.Exception.GetBaseException() -isnot [System.ArgumentException]) { throw }',
      '  $target = $null',
      '}',
      'if ($null -ne $target) { $started = $target.StartTime.ToFileTimeUtc().ToString() }',
      'ConvertTo-Json -Compress -InputObject @{ machine = $machine; started = $started }',
    ].join('\n');
    const { machine, started } = JSON.parse(execFileSync(powershell,
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      { encoding: 'utf8', windowsHide: true, timeout: 8000, stdio: ['ignore', 'pipe', 'pipe'] }));
    if (typeof machine !== 'string' || !/^[\da-f-]{36}$/i.test(machine) ||
        started !== null && (typeof started !== 'string' || !/^\d+$/.test(started))) throw new Error('Invalid process evidence');
    if (started === null && pidExists(pid)) throw new Error('Conflicting process evidence');
    return { machine: fingerprint(machine.toLowerCase()), started };
  }
  if (process.platform !== 'linux') throw new Error('Process identity unavailable');
  const machine = fingerprint(readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim() + ':' + readlinkSync('/proc/self/ns/pid'));
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const started = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
    if (!started || !/^\d+$/.test(started)) throw new Error('Invalid process evidence');
    return { machine, started };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || pidExists(pid)) throw error;
    return { machine, started: null };
  }
}

function fingerprint(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

export function pidExists(pid: number) {
  try { process.kill(pid, 0); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
}

let identity: ProcessIdentity | undefined;
export function processLockToken() {
  const nonce = randomUUID();
  if (process.platform !== 'win32' && process.platform !== 'linux') return nonce;
  if (!identity) {
    try {
      const current = probe(process.pid);
      if (!current.started) throw new Error('Missing process start');
      identity = { ...current, started: current.started, host, pid: process.pid };
    } catch {
      throw new WorkerError('PRODUCTION_PROCESS_IDENTITY_UNVERIFIED', 'Could not establish the current worker process identity.');
    }
  }
  return prefix + JSON.stringify({ nonce, owner: identity });
}

export function lockOwnerStatus(token: string, recordedPid?: number) {
  if (!token.startsWith(prefix)) return 'legacy';
  try {
    const { owner } = JSON.parse(token.slice(prefix.length)) as { owner: ProcessIdentity | null };
    if (!owner || !/^[a-f0-9]{64}$/.test(owner.machine) || !/^\d+$/.test(owner.started) ||
        recordedPid !== undefined && owner.pid !== recordedPid) return 'unverified';
    if (owner.host !== host) return 'different_host';
    const current = probe(owner.pid);
    if (owner.machine !== current.machine) return 'different_host';
    if (owner.started === current.started) return 'active';
    return current.started === null ? 'process_exited' : 'pid_reused';
  } catch {
    return 'unverified';
  }
}
