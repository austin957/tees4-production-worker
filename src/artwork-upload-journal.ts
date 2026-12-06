import { DatabaseSync } from 'node:sqlite';
import { WorkerError } from './model.js';

export interface ArtworkUploadClaim {
  operationId: string;
  reservedId: string | null;
  verifiedId: string | null;
  attempts: number;
  retryAt: number;
}

export class ArtworkUploadJournal {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path, { timeout: 5000 });
    this.db.exec(`
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS artwork_upload_claims (
        destination_key TEXT PRIMARY KEY,
        operation_id TEXT NOT NULL,
        reserved_id TEXT,
        verified_id TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        retry_at INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      CREATE TABLE IF NOT EXISTS artwork_runs (
        id INTEGER PRIMARY KEY,
        recorded_at INTEGER NOT NULL,
        report TEXT NOT NULL
      ) STRICT;
    `);
  }

  read(key: string) {
    return this.db.prepare(`SELECT operation_id AS operationId, reserved_id AS reservedId,
      verified_id AS verifiedId, attempts, retry_at AS retryAt FROM artwork_upload_claims WHERE destination_key = ?`)
      .get(key) as ArtworkUploadClaim | undefined;
  }

  reserve(key: string, operationId: string, reservedId: string) {
    this.db.prepare(`INSERT INTO artwork_upload_claims (destination_key, operation_id, reserved_id)
      VALUES (?, ?, ?) ON CONFLICT (destination_key) DO NOTHING`).run(key, operationId, reservedId);
    return this.read(key)!;
  }

  beginAttempt(key: string, claim: ArtworkUploadClaim, now: number) {
    // Longer than the HTTP deadline. A killed process leaves the same create ID and a bounded retry time.
    const retryAt = now + Math.min(3_600_000, 180_000 * 2 ** Math.min(claim.attempts, 5));
    return this.db.prepare(`UPDATE artwork_upload_claims SET attempts = attempts + 1, retry_at = ?
      WHERE destination_key = ? AND operation_id = ? AND reserved_id = ?
      AND attempts = ? AND retry_at <= ? AND verified_id IS NULL`)
      .run(retryAt, key, claim.operationId, claim.reservedId, claim.attempts, now).changes === 1;
  }

  verify(key: string, operationId: string, id: string) {
    const result = this.db.prepare(`INSERT INTO artwork_upload_claims (destination_key, operation_id, verified_id)
      VALUES (?, ?, ?) ON CONFLICT (destination_key) DO UPDATE SET verified_id = excluded.verified_id, retry_at = 0
      WHERE operation_id = excluded.operation_id AND (reserved_id IS NULL OR reserved_id = excluded.verified_id)
      AND (verified_id IS NULL OR verified_id = excluded.verified_id)`).run(key, operationId, id);
    if (result.changes !== 1) throw new WorkerError('ARTWORK_UPLOAD_CLAIM_CONFLICT', 'The finished path has conflicting verification evidence.');
  }

  recordRun(now: number, report: unknown) {
    this.db.prepare('INSERT INTO artwork_runs (recorded_at, report) VALUES (?, ?)').run(now, JSON.stringify(report));
  }

  close() {
    this.db.close();
  }
}
