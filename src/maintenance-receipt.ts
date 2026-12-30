import { linkSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { WorkerError } from './model.js';
import type { shadowProductMaintenance } from './product-maintenance.js';

// Publish the complete offline observation atomically, never overwrite an earlier observation.
export function persistShadowReceipt(path: string, report: ReturnType<typeof shadowProductMaintenance>) {
  if (!path.endsWith('.shadow.json')) throw new WorkerError('SHADOW_PATH', 'Use a new .shadow.json file.');
  const temporary = path + '.' + randomUUID();
  const bytes = JSON.stringify(report) + '\n';
  writeFileSync(temporary, bytes, { flag: 'wx', mode: 0o600, flush: true });
  try {
    try {
      linkSync(temporary, path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    if (readFileSync(path, 'utf8') !== bytes) {
      throw new WorkerError('SHADOW_RECEIPT_CONFLICT', 'A different observation requires a new receipt.');
    }
  } finally {
    unlinkSync(temporary);
  }
}
