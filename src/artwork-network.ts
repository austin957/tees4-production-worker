import type { GoogleAuthOptions } from 'google-auth-library';
import { guardUnattendedRequest } from './production-schedule.js';
import { setTimeout as wait } from 'node:timers/promises';
import { WorkerError } from './model.js';

export const googleArtworkAuthOptions = { transporterOptions: {
  timeout: 15_000, retryConfig: { retry: 1 },
  adapter: (options, send) => { guardUnattendedRequest(); return send(options); },
} } satisfies NonNullable<GoogleAuthOptions['clientOptions']>;

export async function artworkDeadline<T>(timeoutMs: number, error: WorkerError, work: (signal: AbortSignal) => T | Promise<T>) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => { reject(error); controller.abort(error); }, timeoutMs);
      }),
      Promise.resolve().then(() => work(controller.signal)),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export class ArtworkReadRetry extends WorkerError {
  constructor(code: string, message: string, public readonly retryAfterMs = 0) {
    super(code, message, true);
  }
}

export function artworkRetryAfter(value: string | null) {
  if (!value) return 0;
  const delay = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isNaN(delay) ? 0 : Math.max(0, delay);
}

export async function retryArtworkRead<T>(work: () => Promise<T>, attempts = 3, sleep = (delay: number) => wait(delay)) {
  for (let attempt = 1; ; attempt++) {
    try { return await work(); }
    catch (error) {
      if (!(error instanceof WorkerError) || !error.retryable || attempt >= attempts) throw error;
      const delay = Math.max(500 * 2 ** (attempt - 1), error instanceof ArtworkReadRetry ? error.retryAfterMs : 0);
      if (delay > 15_000) throw error;
      await sleep(delay);
    }
  }
}
