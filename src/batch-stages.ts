import { writeSync } from 'node:fs';
import { asWorkerError, WorkerError } from './model.js';

const deadlines: Record<string, number> = {
  PHASE_C: 24 * 60_000,
  SHOPIFY_PRODUCT_DETAILS: 15 * 60_000,
  SHOPIFY_RECONCILIATION_DETAILS: 3 * 60_000,
  EXPORT_HISTORY_DISCOVERY: 180_000,
  ARTWORK_INITIAL: 180_000,
  ARTWORK_FINAL: 180_000,
  POST: 15_000,
};

export class BatchStageTimeout extends WorkerError {
  constructor(stage: string) {
    super(`MOCKUPIFY_BATCH_${stage}_TIMEOUT`, `The electrician batch stage ${stage} exceeded its deadline.`);
  }
}

export function isBatchStageTimeout(code: string | undefined) {
  return /^MOCKUPIFY_BATCH_[A-Z_]+_TIMEOUT$/u.test(code ?? '');
}

type StageProgress = (counts: Record<string, number>) => void;
export type RunBatchStage = <T>(stage: string, work: (signal: AbortSignal, progress: StageProgress) => T | Promise<T>) => Promise<T>;
export const withoutBatchStages: RunBatchStage = async (_stage, work) => work(new AbortController().signal, () => {});

export type BatchStageEvent = { event: 'electrician_batch_stage'; stage: string; state: string; at: number;
  elapsedMs: number; timeoutMs: number; code?: string; counts?: Record<string, number> };

export function batchStages(report: (event: BatchStageEvent) => void = event => { writeSync(2, `${JSON.stringify(event)}\n`); },
  deadline = (stage: string) => deadlines[stage] ?? 90_000): RunBatchStage {
  let timedOut: BatchStageTimeout | undefined;
  const controller = new AbortController();
  return async (stage, work) => {
    if (timedOut) throw timedOut;
    const timeoutMs = deadline(stage);
    const started = performance.now();
    const log = (state: string, code?: string, counts?: Record<string, number>) => report({ event: 'electrician_batch_stage', stage, state,
      at: Date.now(), elapsedMs: Math.round(performance.now() - started), timeoutMs, ...(code ? { code } : {}), ...(counts ? { counts } : {}) });
    log('started');
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const run = () => work(controller.signal, counts => {
        if (!controller.signal.aborted) log('progress', undefined, counts);
      });
      const result = timeoutMs > 0 ? await Promise.race([
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            timedOut ??= new BatchStageTimeout(stage);
            reject(timedOut);
            controller.abort(timedOut);
          }, timeoutMs);
        }),
        Promise.resolve().then(run),
      ]) : await run();
      if (timedOut) throw timedOut;
      log('completed');
      return result;
    } catch (error) {
      log('failed', asWorkerError(error).code);
      throw error;
    } finally {
      clearTimeout(timer);
    }
  };
}
