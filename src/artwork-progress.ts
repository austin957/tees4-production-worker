import type { RunBatchStage } from './batch-stages.js';
import { artworkDeadline } from './artwork-network.js';
import { asWorkerError, WorkerError } from './model.js';

export type ArtworkProgress = (event: {
  event: 'artwork_stage'; stage: string; state: 'started' | 'progress' | 'completed' | 'failed';
  timestamp: string; elapsedMs: number; code?: string; counts?: Record<string, number>; artworkSku?: string; variation?: string;
}) => void;

export function artworkStages(report?: ArtworkProgress, selection?: { artworkSku: string; variation: string }): RunBatchStage {
  return async (stage, work) => {
    const started = performance.now();
    const log = (state: Parameters<ArtworkProgress>[0]['state'], fields: { code?: string; counts?: Record<string, number> } = {}) => {
      report?.({ event: 'artwork_stage', timestamp: new Date().toISOString(), stage, state,
        elapsedMs: Math.round(performance.now() - started), ...selection, ...fields });
    };
    log('started');
    try {
      const timeoutMs = stage === 'SHOPIFY_PRODUCT_DETAILS' ? 480_000 : stage.startsWith('SHOPIFY_') ? 120_000 : 0;
      const task = (signal: AbortSignal) => work(signal, counts => { if (!signal.aborted) log('progress', { counts }); });
      const result = timeoutMs ? await artworkDeadline(timeoutMs, new WorkerError('ARTWORK_' + stage + '_TIMEOUT',
        'The read-only Shopify discovery stage exceeded its deadline.'), task) : await task(new AbortController().signal);
      log('completed');
      return result;
    } catch (error) {
      log('failed', { code: asWorkerError(error).code });
      throw error;
    }
  };
}
