import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { diagnostic, signalExitCode, workerSignals } from './process-diagnostics.js';

const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning',
  fileURLToPath(new URL('./cli.js', import.meta.url)), ...process.argv.slice(2)], { stdio: 'inherit' });
const report = (state: string, fields: object = {}) =>
  diagnostic({ event: 'worker_supervisor', state, childPid: child.pid ?? null, ...fields });
report('started');

// Signal the exact child only. Windows can terminate it without giving it a JS signal callback.
const handlers = workerSignals.map(signal => {
  const handler = () => {
    report('signal', { signal });
    child.kill(process.platform === 'win32' ? 'SIGTERM' : signal);
  };
  process.on(signal, handler);
  return { signal, handler };
});
let childError = false;
child.on('error', () => {
  childError = true;
  report('child_error');
});
child.once('close', (code, signal) => {
  for (const { signal, handler } of handlers) process.removeListener(signal, handler);
  report('child_exit', { code, signal, windowsExitHex: process.platform === 'win32' && code !== null
    ? `0x${(code >>> 0).toString(16).padStart(8, '0')}` : null });
  process.exitCode = childError ? 1 : code ?? (signal ? signalExitCode(signal) : 1);
});
