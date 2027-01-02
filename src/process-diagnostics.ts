import { writeSync } from 'node:fs';
import { constants } from 'node:os';
import { getHeapStatistics } from 'node:v8';
import type { BatchStageEvent } from './batch-stages.js';

export const workerSignals = ['SIGINT', 'SIGTERM', 'SIGHUP', ...(process.platform === 'win32' ? ['SIGBREAK'] : [])] as NodeJS.Signals[];

export function signalExitCode(signal: NodeJS.Signals) {
  return 128 + (constants.signals[signal] ?? (signal === 'SIGBREAK' ? 21 : 0));
}

export function diagnostic(record: object) {
  try {
    writeSync(2, `${JSON.stringify({ at: Date.now(), pid: process.pid, ...record })}\n`);
  } catch {
    // A closed diagnostic stream must not change dispatch or shutdown behavior.
  }
}

export async function productionStage<T>(stage: string, work: () => Promise<T>) {
  const start = performance.now();
  let state = 'failed';
  try {
    const value = await work();
    state = 'completed';
    return value;
  } finally {
    diagnostic({ event: 'phase_c_timing', stage, state, elapsedMs: performance.now() - start });
  }
}

function memory() {
  const { rss, heapUsed, heapTotal, external } = process.memoryUsage();
  return { rss, heapUsed, heapTotal, external, peakRss: process.resourceUsage().maxRSS * 1024,
    heapLimit: getHeapStatistics().heap_size_limit };
}

let lastCompletedStage: string | null = null;

export function reportWorkerStage(event: Omit<BatchStageEvent, 'event'> & { event: string; sku?: string }) {
  if (event.state === 'completed') lastCompletedStage = event.stage;
  diagnostic({ ...event, lastCompletedStage, memory: memory() });
}

const shutdown = new AbortController();
export const workerShutdown = shutdown.signal;

export function observeWorkerProcess() {
  const report = (state: string, fields: object = {}) =>
    diagnostic({ event: 'worker_process', state, lastCompletedStage, memory: memory(), ...fields });
  report('started', { platform: process.platform, arch: process.arch, node: process.version });
  process.once('exit', code => report('exit', { code }));
  process.once('uncaughtException', (_error, origin) => {
    report('uncaught_exception', { origin });
    process.exit(1);
  });
  for (const signal of workerSignals) {
    process.once(signal, () => {
      shutdown.abort();
      report('signal', { signal });
      process.exit(signalExitCode(signal));
    });
  }
}
