import { DatabaseSync } from 'node:sqlite';
import { WorkerError } from './model.js';
import type { ApprovedArtworkLink } from './production-artwork-config.js';
import type { ArtworkSourceReview, SourceInspection } from './production-artwork-intake.js';

export interface ArtworkUploadClaim {
  operationId: string;
  reservedId: string | null;
  verifiedId: string | null;
  attempts: number;
  retryAt: number;
}

export class ArtworkUploadJournal {
  private readonly db: DatabaseSync;

  constructor(path: string, readOnly = false) {
    this.db = new DatabaseSync(path, { timeout: 5000, readOnly });
    if (readOnly) return;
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
      CREATE TABLE IF NOT EXISTS artwork_source_reviews (
        folder_id TEXT NOT NULL,
        artwork_sku TEXT NOT NULL,
        variation TEXT NOT NULL,
        first_seen INTEGER NOT NULL,
        last_seen INTEGER NOT NULL,
        resolved_at INTEGER,
        review TEXT NOT NULL,
        PRIMARY KEY (folder_id, artwork_sku, variation)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS artwork_source_inspections (
        folder_id TEXT NOT NULL,
        file_id TEXT NOT NULL,
        metadata_digest TEXT NOT NULL,
        inspection TEXT NOT NULL,
        PRIMARY KEY (folder_id, file_id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS artwork_source_observations (
        folder_id TEXT NOT NULL,
        artwork_sku TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        PRIMARY KEY (folder_id, artwork_sku)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS artwork_standing_source_approvals (
        folder_id TEXT NOT NULL,
        artwork_sku TEXT NOT NULL,
        authorization TEXT NOT NULL,
        pin TEXT NOT NULL,
        approved_at INTEGER NOT NULL,
        PRIMARY KEY (folder_id, artwork_sku)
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

  recordSourceReview(now: number, review: ArtworkSourceReview) {
    this.db.prepare(`INSERT INTO artwork_source_reviews (folder_id, artwork_sku, variation, first_seen, last_seen, review)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (folder_id, artwork_sku, variation) DO UPDATE SET
      last_seen = excluded.last_seen, review = excluded.review, resolved_at = NULL
      WHERE excluded.last_seen >= artwork_source_reviews.last_seen`)
      .run(review.folderId, review.artworkSku, review.variation, now, now, JSON.stringify(review));
  }

  resolveSourceReview(now: number, folderId: string, artworkSku: string, variation: string) {
    this.db.prepare(`UPDATE artwork_source_reviews SET resolved_at = ? WHERE folder_id = ? AND artwork_sku = ? AND variation = ?
      AND resolved_at IS NULL AND last_seen <= ?`).run(now, folderId, artworkSku, variation, now);
  }

  sourceReviews(artworkSku: string | null, limit: number) {
    if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'artwork_source_reviews'").get()) return [];
    const rows = this.db.prepare(`SELECT first_seen, last_seen, review FROM artwork_source_reviews
      WHERE resolved_at IS NULL AND (? IS NULL OR artwork_sku = ?) ORDER BY first_seen, artwork_sku, variation, folder_id LIMIT ?`)
      .all(artworkSku, artworkSku, limit) as { first_seen: number; last_seen: number; review: string }[];
    return rows.map(row => ({ firstSeen: row.first_seen, lastSeen: row.last_seen, ...(JSON.parse(row.review) as ArtworkSourceReview) }));
  }

  sourceInspection(folderId: string, fileId: string, metadataDigest: string) {
    const row = this.db.prepare(`SELECT inspection FROM artwork_source_inspections
      WHERE folder_id = ? AND file_id = ? AND metadata_digest = ?`).get(folderId, fileId, metadataDigest);
    return row ? JSON.parse(row.inspection as string) as SourceInspection : null;
  }

  recordSourceInspection(folderId: string, fileId: string, metadataDigest: string, inspection: SourceInspection) {
    this.db.prepare(`INSERT INTO artwork_source_inspections VALUES (?, ?, ?, ?) ON CONFLICT (folder_id, file_id)
      DO UPDATE SET metadata_digest = excluded.metadata_digest, inspection = excluded.inspection`)
      .run(folderId, fileId, metadataDigest, JSON.stringify(inspection));
  }

  observeSource(folderId: string, artworkSku: string, fingerprint: string) {
    this.db.prepare(`INSERT INTO artwork_source_observations VALUES (?, ?, ?) ON CONFLICT DO NOTHING`)
      .run(folderId, artworkSku, fingerprint);
    const first = this.db.prepare(`SELECT fingerprint FROM artwork_source_observations WHERE folder_id = ? AND artwork_sku = ?`)
      .get(folderId, artworkSku);
    return first?.fingerprint === fingerprint;
  }

  standingSourceApproval(folderId: string, artworkSku: string) {
    const row = this.db.prepare(`SELECT authorization, pin FROM artwork_standing_source_approvals WHERE folder_id = ? AND artwork_sku = ?`)
      .get(folderId, artworkSku) as { authorization: string; pin: string } | undefined;
    return row && { authorization: row.authorization, pin: JSON.parse(row.pin) as ApprovedArtworkLink };
  }

  recordStandingSourceApproval(now: number, authorization: string, pin: ApprovedArtworkLink) {
    const encoded = JSON.stringify(pin);
    this.db.prepare(`INSERT INTO artwork_standing_source_approvals VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`)
      .run(pin.folderId, pin.artworkSku, authorization, encoded, now);
    const current = this.standingSourceApproval(pin.folderId, pin.artworkSku);
    if (current?.authorization !== authorization || JSON.stringify(current.pin) !== encoded) {
      throw new WorkerError('ARTWORK_STANDING_APPROVAL_CONFLICT', 'A different source or policy already holds a standing approval.');
    }
  }

  recordRun(now: number, report: unknown) {
    this.db.prepare('INSERT INTO artwork_runs (recorded_at, report) VALUES (?, ?)').run(now, JSON.stringify(report));
  }

  close() {
    this.db.close();
  }
}
