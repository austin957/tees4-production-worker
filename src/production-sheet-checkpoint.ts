import { DatabaseSync } from 'node:sqlite';
import { WorkerError } from './model.js';
import type { QueuedSource } from './production-sheet-queue.js';

const applicationId = 0x54345143;

// Isolated sidecar: existing builds enforce an exact schema on the production queue database.
export class SheetQueueCheckpoint {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path, { timeout: 5000 });
    try {
      this.db.exec('BEGIN IMMEDIATE');
      const app = this.db.prepare('PRAGMA application_id').get()?.application_id;
      const version = this.db.prepare('PRAGMA user_version').get()?.user_version;
      if (app === 0 && version === 0 && !this.db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) {
        this.db.exec(`CREATE TABLE checkpoint (
          workbook TEXT NOT NULL, sku TEXT NOT NULL, body TEXT NOT NULL CHECK (json_valid(body)), PRIMARY KEY (workbook, sku)
        ) STRICT;
        PRAGMA application_id = ${applicationId};
        PRAGMA user_version = 1`);
      } else if (app !== applicationId || version !== 1 ||
          this.db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') {
        throw new WorkerError('PRODUCTION_SHEET_CHECKPOINT_INVALID', 'Use an intact spreadsheet queue checkpoint sidecar.');
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  read(workbook: string, sku: string): Checkpoint | undefined {
    const row = this.db.prepare('SELECT body FROM checkpoint WHERE workbook = ? AND sku = ?').get(workbook, sku);
    if (!row) return;
    const value = JSON.parse(row.body as string) as Checkpoint;
    if (!value || value.workbookId !== workbook || value.productSku !== sku ||
        !/^[0-9a-f]{64}$/u.test(value.identity) || !/^[0-9a-f]{64}$/u.test(value.fingerprint) ||
        !Number.isSafeInteger(value.rowNumber) || value.rowNumber < 1 || !Number.isSafeInteger(value.at) ||
        (value.lastAttemptAt !== undefined && (!Number.isSafeInteger(value.lastAttemptAt) || value.lastAttemptAt > value.at))) {
      throw new WorkerError('PRODUCTION_SHEET_CHECKPOINT_INVALID', 'The candidate checkpoint disagrees with its stable assignment.');
    }
    return value;
  }

  lastAttempt(entry: QueuedSource, now: number) {
    const prior = this.read(entry.workbookId, entry.productSku);
    if (prior?.identity === entry.identity && prior.fingerprint === entry.fingerprint && prior.at <= now) {
      return prior.lastAttemptAt;
    }
  }

  record(entry: QueuedSource, at: number, evidence?: { finalSkus: string[]; owners: number; verifiedAt: number; shopId: string },
    issue = entry.issue, attempted = false) {
    const { identity, workbookId, productSku, row, fingerprint, templateId, state, correlationId } = entry;
    const previous = this.read(workbookId, productSku);
    const sameSource = previous?.identity === identity && previous.fingerprint === fingerprint;
    const observed = evidence ?? (sameSource ? previous?.evidence : undefined);
    const lastAttemptAt = attempted ? at : sameSource ? previous?.lastAttemptAt : undefined;
    const checkpoint: Checkpoint = { identity, workbookId, productSku, artworkSku: row.artworkSku, rowNumber: row.sourceRow,
      garment: row.garment, fingerprint, templateId, state: issue ? 'held' : state, correlationId, issue, at,
      retry: state !== 'complete' && state !== 'journal' ? 'fresh_evidence_required' : 'journal_or_complete',
      ...(lastAttemptAt !== undefined && lastAttemptAt <= at ? { lastAttemptAt } : {}),
      ...(observed ? { evidence: observed } : {}) };
    this.db.prepare(`INSERT INTO checkpoint (workbook, sku, body) VALUES (?, ?, ?)
      ON CONFLICT (workbook, sku) DO UPDATE SET body = excluded.body`).run(workbookId, productSku, JSON.stringify(checkpoint));
  }

  close() { this.db.close(); }
}

type Checkpoint = Pick<QueuedSource, 'identity' | 'workbookId' | 'productSku' | 'fingerprint' | 'templateId' | 'state' | 'correlationId' | 'issue'> & {
  artworkSku: string | null;
  rowNumber: number;
  garment: string | null;
  at: number;
  lastAttemptAt?: number;
  retry: 'fresh_evidence_required' | 'journal_or_complete';
  evidence?: { finalSkus: string[]; owners: number; verifiedAt: number; shopId: string };
};
