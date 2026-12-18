import { isDeepStrictEqual } from 'node:util';
import { isKittensStandingVersion, kittensStandingVersion, previousMatchingDriveVersion, standingVersionFingerprint } from './artwork-standing-version.js';
import type { StandingSourceRecord, StandingVersionTransition } from './artwork-standing-version.js';
import { mockupifyDigest } from './mockupify-writer-model.js';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { WorkerError } from './model.js';
import type { ApprovedArtworkLink, ArtworkVariation } from './production-artwork-config.js';
import type { AuthorizedArtworkFolder } from './google-drive-artwork.js';
import type { ArtworkSourceReview, SourceInspection } from './production-artwork-intake.js';

export type VisualAction = 'approve' | 'reject' | 'correction' | 'upscale';
export type VisualDecision = {
  groupId: string; folderId: string; skus: string[]; source: SourceInspection | null;
  action: VisualAction; approver: string; at: number; note: string;
  variations: { artworkSku: string; variation: ArtworkVariation }[];
};

export function sameVisualSource(pin: ApprovedArtworkLink, source: SourceInspection | null) {
  return !!source && pin.fileId === source.fileId && pin.version === source.version &&
    pin.revisionId === source.revisionId && pin.sha256 === source.sha256;
}

export function visualPinFromDecision(folderId: string, artworkSku: string, receipt: VisualDecision & { id: number }): ApprovedArtworkLink | undefined {
  const source = receipt.source;
  if (!source?.version || !source.revisionId || !source.sha256) return undefined;
  return { folderId, artworkSku, fileId: source.fileId, slot: 'original', version: source.version,
    revisionId: source.revisionId, sha256: source.sha256, ownerEmail: null,
    approvedBy: receipt.approver, evidence: `Local artwork review #${receipt.id} at ${new Date(receipt.at).toISOString()}` };
}

export interface ArtworkUploadClaim {
  operationId: string;
  reservedId: string | null;
  verifiedId: string | null;
  attempts: number;
  retryAt: number;
}

export type ArtworkUploadEvidence = {
  destination: AuthorizedArtworkFolder; name: string; artworkSku: string; variation: string; outputSha256: string;
};

type SourceReconciliation = {
  now: number; folderId: string; artworkSku: string; previous: string; current: string;
  fileId: string; version: string; revisionId: string; sha256: string;
  approvedBy: string; reason: string; sheetDigest: string;
};

export class ArtworkUploadJournal {
  private readonly db: DatabaseSync;

  constructor(path: string, readOnly = false, existingOnly = false) {
    const file = existingOnly ? pathToFileURL(path).href + (readOnly ? '?mode=ro' : '?mode=rw') : path;
    this.db = new DatabaseSync(file, { timeout: 5000, readOnly });
    if (readOnly) return;
    if (existingOnly) {
      this.db.exec('PRAGMA synchronous = FULL');
      return;
    }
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
      CREATE TABLE IF NOT EXISTS artwork_visual_reviews (
        id INTEGER PRIMARY KEY,
        folder_id TEXT NOT NULL,
        group_id TEXT NOT NULL,
        action TEXT NOT NULL,
        receipt TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS artwork_visual_reviews_folder ON artwork_visual_reviews(folder_id, id);
      CREATE TABLE IF NOT EXISTS artwork_dashboard_snapshots (
        folder_id TEXT PRIMARY KEY,
        snapshot TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS artwork_source_observations (
        folder_id TEXT NOT NULL,
        artwork_sku TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        PRIMARY KEY (folder_id, artwork_sku)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS artwork_source_reconciliations (
        id INTEGER PRIMARY KEY,
        recorded_at INTEGER NOT NULL,
        folder_id TEXT NOT NULL,
        artwork_sku TEXT NOT NULL,
        previous_fingerprint TEXT NOT NULL,
        approved_fingerprint TEXT NOT NULL,
        file_id TEXT NOT NULL,
        file_version TEXT NOT NULL,
        revision_id TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        approved_by TEXT NOT NULL,
        reason TEXT NOT NULL,
        sheet_digest TEXT NOT NULL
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

  initializeWorkbookRecovery() {
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS artwork_workbook_owners (
        owner TEXT PRIMARY KEY, process_token TEXT NOT NULL, workbook_write INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      CREATE TABLE IF NOT EXISTS artwork_workbook_uploads (
        owner TEXT NOT NULL, destination_key TEXT NOT NULL, operation_id TEXT NOT NULL, reserved_id TEXT NOT NULL,
        evidence TEXT NOT NULL, PRIMARY KEY (owner, destination_key)
      ) STRICT;`);
  }

  recordWorkbookOwner(owner: string, token: string) {
    this.db.prepare('INSERT INTO artwork_workbook_owners (owner, process_token) VALUES (?, ?)').run(owner, token);
  }

  recordWorkbookWrite(owner: string) {
    if (this.db.prepare('UPDATE artwork_workbook_owners SET workbook_write = 1 WHERE owner = ?').run(owner).changes !== 1) {
      throw new WorkerError('ARTWORK_WORKBOOK_EVIDENCE_MISSING', 'The scheduled Artwork workbook owner is missing from the journal.');
    }
  }

  workbookOwner(owner: string) {
    return this.db.prepare('SELECT process_token AS token, workbook_write AS workbookWrite FROM artwork_workbook_owners WHERE owner = ?')
      .get(owner) as { token: string; workbookWrite: number } | undefined;
  }

  pendingWorkbookUploads(owner: string) {
    return this.db.prepare(
      `SELECT u.destination_key AS key, u.operation_id AS operationId, u.reserved_id AS reservedId,
        u.evidence, c.operation_id AS claimOperationId, c.reserved_id AS claimReservedId
      FROM artwork_workbook_uploads u LEFT JOIN artwork_upload_claims c USING (destination_key)
      WHERE u.owner = ? AND (c.verified_id IS NOT u.reserved_id OR c.operation_id IS NOT u.operation_id OR c.reserved_id IS NOT u.reserved_id)`)
      .all(owner) as { key: string; operationId: string; reservedId: string; evidence: string;
        claimOperationId: string | null; claimReservedId: string | null }[];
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

  beginAttempt(key: string, claim: ArtworkUploadClaim, now: number,
    workbook?: { owner: string; evidence: ArtworkUploadEvidence }) {
    // Longer than the HTTP deadline. A killed process leaves the same create ID and a bounded retry time.
    const retryAt = now + Math.min(3_600_000, 180_000 * 2 ** Math.min(claim.attempts, 5));
    const begin = () => this.db.prepare(`UPDATE artwork_upload_claims SET attempts = attempts + 1, retry_at = ?
      WHERE destination_key = ? AND operation_id = ? AND reserved_id = ?
      AND attempts = ? AND retry_at <= ? AND verified_id IS NULL`)
      .run(retryAt, key, claim.operationId, claim.reservedId, claim.attempts, now).changes === 1;
    if (!workbook) return begin();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (!this.workbookOwner(workbook.owner)) {
        throw new WorkerError('ARTWORK_WORKBOOK_EVIDENCE_MISSING', 'The scheduled Artwork workbook owner is missing from the journal.');
      }
      const claimed = begin();
      if (claimed) {
        this.db.prepare('INSERT INTO artwork_workbook_uploads VALUES (?, ?, ?, ?, ?)')
          .run(workbook.owner, key, claim.operationId, claim.reservedId, JSON.stringify(workbook.evidence));
      }
      this.db.exec('COMMIT');
      return claimed;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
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

  sourceReviews(artworkSku: string | null, limit: number, includeResolved = false) {
    if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'artwork_source_reviews'").get()) return [];
    const rows = this.db.prepare(`SELECT first_seen, last_seen, resolved_at, review FROM artwork_source_reviews
      WHERE (? = 1 OR resolved_at IS NULL) AND (? IS NULL OR artwork_sku = ?) ORDER BY first_seen, artwork_sku, variation, folder_id LIMIT ?`)
      .all(Number(includeResolved), artworkSku, artworkSku, limit) as { first_seen: number; last_seen: number; resolved_at: number | null; review: string }[];
    return rows.map(row => ({ firstSeen: row.first_seen, lastSeen: row.last_seen, ...(includeResolved ? { resolvedAt: row.resolved_at } : {}), ...(JSON.parse(row.review) as ArtworkSourceReview) }));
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

  sourceFingerprint(folderId: string, artworkSku: string): string | null {
    if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'artwork_source_observations'").get()) return null;
    const row = this.db.prepare('SELECT fingerprint FROM artwork_source_observations WHERE folder_id = ? AND artwork_sku = ?')
      .get(folderId, artworkSku) as { fingerprint: string } | undefined;
    return row?.fingerprint ?? null;
  }

  private applySourceReconciliation(record: SourceReconciliation) {
    const changed = this.db.prepare('UPDATE artwork_source_observations SET fingerprint = ? WHERE folder_id = ? AND artwork_sku = ? AND fingerprint = ?')
      .run(record.current, record.folderId, record.artworkSku, record.previous);
    if (changed.changes !== 1 || record.previous === record.current) {
      throw new WorkerError('ARTWORK_RECONCILE_OBSERVATION_CHANGED', 'The historical observation changed; do not override it.');
    }
    this.db.prepare(`INSERT INTO artwork_source_reconciliations
      (recorded_at, folder_id, artwork_sku, previous_fingerprint, approved_fingerprint, file_id,
        file_version, revision_id, sha256, approved_by, reason, sheet_digest)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(record.now, record.folderId, record.artworkSku, record.previous, record.current, record.fileId,
        record.version, record.revisionId, record.sha256, record.approvedBy, record.reason, record.sheetDigest);
  }

  reconcileSourceFingerprint(record: SourceReconciliation) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.applySourceReconciliation(record);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  standingSourceRecords(fileId: string): StandingSourceRecord[] {
    if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'artwork_standing_source_approvals'").get()) return [];
    return this.db.prepare(`SELECT folder_id, artwork_sku, authorization, pin, approved_at FROM artwork_standing_source_approvals
      WHERE json_extract(pin, '$.fileId') = ? ORDER BY artwork_sku, folder_id`).all(fileId).map(row => {
      const pin = JSON.parse(row.pin as string) as ApprovedArtworkLink;
      if (row.artwork_sku !== pin.artworkSku || row.folder_id !== pin.folderId) {
        throw new WorkerError('ARTWORK_STANDING_VERSION_AUDIT_CONFLICT', 'A standing record disagrees with its journal identity.');
      }
      return { authorization: row.authorization as string, pin, approvedAt: Number(row.approved_at) };
    });
  }

  standingVersionTransition(folderId: string, fileId: string) {
    if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'artwork_standing_version_transitions'").get()) return undefined;
    const row = this.db.prepare('SELECT receipt FROM artwork_standing_version_transitions WHERE folder_id = ? AND file_id = ?')
      .get(folderId, fileId);
    return row && JSON.parse(row.receipt as string) as StandingVersionTransition;
  }

  standingSourceApproval(folderId: string, artworkSku: string):
    { authorization: string; pin: ApprovedArtworkLink; versionTransition?: StandingVersionTransition } | undefined {
    const row = this.db.prepare(`SELECT authorization, pin FROM artwork_standing_source_approvals WHERE folder_id = ? AND artwork_sku = ?`)
      .get(folderId, artworkSku) as { authorization: string; pin: string } | undefined;
    const { fileId, artworkSkus } = kittensStandingVersion;
    const transition = artworkSkus.some(sku => sku === artworkSku) && this.standingVersionTransition(folderId, fileId);
    const pin = row && (JSON.parse(row.pin) as ApprovedArtworkLink);
    if (!transition) return row && pin ? { authorization: row.authorization, pin } : undefined;
    const { reviewDigest, approvedAt: _at, approvedBy: _by, reason: _reason, ...evidence } = transition;
    if (!row || !pin || evidence.folderId !== folderId || !isKittensStandingVersion(evidence) ||
        mockupifyDigest(evidence) !== reviewDigest || !isDeepStrictEqual(evidence.originals, this.standingSourceRecords(fileId))) {
      throw new WorkerError('ARTWORK_STANDING_VERSION_AUDIT_CONFLICT', 'The version transition no longer agrees with the original standing records.');
    }
    return { authorization: row.authorization, pin: { ...pin, version: transition.toVersion }, versionTransition: transition };
  }

  recordStandingVersionTransition(transition: StandingVersionTransition) {
    const { reviewDigest, approvedAt, approvedBy, reason, ...evidence } = transition;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (!isKittensStandingVersion(evidence) || approvedBy.trim().length < 3 || reason.trim().length < 12 ||
          !Number.isSafeInteger(approvedAt) || approvedAt <= 0 || mockupifyDigest(evidence) !== reviewDigest ||
          !isDeepStrictEqual(evidence.originals, this.standingSourceRecords(evidence.fileId)) ||
          this.standingVersionTransition(evidence.folderId, evidence.fileId) ||
          evidence.originals.some(({ pin }) => this.visualSourcePin(evidence.folderId, pin.artworkSku))) {
        throw new WorkerError('ARTWORK_STANDING_VERSION_APPROVAL_CHANGED', 'The reviewed standing records changed or the transition already exists.');
      }
      const old = standingVersionFingerprint(evidence.fileId, evidence.fromVersion, evidence.revisionId, evidence.sha256);
      const current = standingVersionFingerprint(evidence.fileId, evidence.toVersion, evidence.revisionId, evidence.sha256);
      for (const { pin } of evidence.originals) {
        const before = this.sourceFingerprint(pin.folderId, pin.artworkSku);
        if (before !== null && before !== old && before !== current) {
          throw new WorkerError('ARTWORK_STANDING_VERSION_OBSERVATION_CONFLICT', 'A linked SKU has a conflicting source observation.');
        }
        this.db.prepare(`INSERT INTO artwork_source_observations VALUES (?, ?, ?)
          ON CONFLICT(folder_id, artwork_sku) DO UPDATE SET fingerprint = excluded.fingerprint`)
          .run(pin.folderId, pin.artworkSku, current);
      }
      this.db.exec(`CREATE TABLE IF NOT EXISTS artwork_standing_version_transitions (
        folder_id TEXT NOT NULL, file_id TEXT NOT NULL, receipt TEXT NOT NULL, PRIMARY KEY (folder_id, file_id)
      ) STRICT`);
      this.db.prepare('INSERT INTO artwork_standing_version_transitions VALUES (?, ?, ?)')
        .run(evidence.folderId, evidence.fileId, JSON.stringify(transition));
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  recordStandingSourceApproval(now: number, authorization: string, pin: ApprovedArtworkLink,
    rebaseline?: { previous: string; fromVersion: string; sheetDigest: string }) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (rebaseline) {
        const { previous, fromVersion, sheetDigest } = rebaseline;
        const { folderId, artworkSku, fileId, version, revisionId, sha256, approvedBy } = pin;
        if (!version || !revisionId ||
            previousMatchingDriveVersion(previous, fileId, version, revisionId, sha256) !== fromVersion ||
            this.standingSourceApproval(folderId, artworkSku) || this.visualSourcePin(folderId, artworkSku)) {
          throw new WorkerError('ARTWORK_STANDING_APPROVAL_CONFLICT', 'The same-revision rebaseline does not match an unapproved source observation.');
        }
        this.applySourceReconciliation({ now, folderId, artworkSku, previous, fileId, version, revisionId, sha256,
          current: standingVersionFingerprint(fileId, version, revisionId, sha256), approvedBy, sheetDigest,
          reason: `Master Input standing authorization ${authorization}: same Drive revision and PNG SHA-256, version ${fromVersion} to ${version}.` });
      }
      this.insertStandingSourceApproval(now, authorization, pin);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private insertStandingSourceApproval(now: number, authorization: string, pin: ApprovedArtworkLink) {
    const encoded = JSON.stringify(pin);
    this.db.prepare(`INSERT INTO artwork_standing_source_approvals VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`)
      .run(pin.folderId, pin.artworkSku, authorization, encoded, now);
    const current = this.db.prepare('SELECT authorization, pin FROM artwork_standing_source_approvals WHERE folder_id = ? AND artwork_sku = ?')
      .get(pin.folderId, pin.artworkSku);
    if (current?.authorization !== authorization || current.pin !== encoded) {
      throw new WorkerError('ARTWORK_STANDING_APPROVAL_CONFLICT', 'A different source or policy already holds a standing approval.');
    }
  }

  visualDecisions(folderId: string) {
    const rows = this.db.prepare('SELECT id, receipt FROM artwork_visual_reviews WHERE folder_id = ? ORDER BY id DESC').all(folderId);
    return rows.map(row => ({ id: Number(row.id), ...(JSON.parse(row.receipt as string) as VisualDecision) }));
  }

  visualSourcePin(folderId: string, artworkSku: string): ApprovedArtworkLink | undefined {
    const row = this.db.prepare(`SELECT id, receipt FROM artwork_visual_reviews
      WHERE folder_id = ? AND action = 'approve' AND EXISTS (
        SELECT 1 FROM json_each(receipt, '$.skus') WHERE value = ?
      ) ORDER BY id DESC LIMIT 1`).get(folderId, artworkSku);
    if (!row) return undefined;
    return visualPinFromDecision(folderId, artworkSku, { id: Number(row.id), ...(JSON.parse(row.receipt as string) as VisualDecision) });
  }

  withVisualUpscale(pin: ApprovedArtworkLink, variation: ArtworkVariation): ApprovedArtworkLink {
    if (pin.upscaleApproval?.variations.includes(variation)) return pin;
    const rows = this.db.prepare(`SELECT id, receipt FROM artwork_visual_reviews
      WHERE folder_id = ? AND action = 'upscale' ORDER BY id DESC`).all(pin.folderId);
    const grant = rows.map(row => ({ id: row.id, ...(JSON.parse(row.receipt as string) as VisualDecision) }))
      .find(grant => sameVisualSource(pin, grant.source) &&
        grant.variations.some(entry => entry.artworkSku === pin.artworkSku && entry.variation === variation));
    return grant ? { ...pin, upscaleApproval: { approvedBy: grant.approver,
      evidence: `Local upscale review #${grant.id}`, variations: [variation] } } : pin;
  }

  recordVisualDecisions(decisions: VisualDecision[], assertCurrent: () => void) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      assertCurrent();
      const insert = this.db.prepare('INSERT INTO artwork_visual_reviews (folder_id, group_id, action, receipt) VALUES (?, ?, ?, ?)');
      for (const decision of decisions) insert.run(decision.folderId, decision.groupId, decision.action, JSON.stringify(decision));
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  dashboardDataVersion() {
    return Number(this.db.prepare('PRAGMA data_version').get()?.data_version);
  }

  readDashboardSnapshot(folderId: string) {
    return this.db.prepare('SELECT snapshot FROM artwork_dashboard_snapshots WHERE folder_id = ?').get(folderId)?.snapshot as string | undefined;
  }

  writeDashboardSnapshot(folderId: string, snapshot: string) {
    this.db.prepare(`INSERT INTO artwork_dashboard_snapshots VALUES (?, ?) ON CONFLICT (folder_id)
      DO UPDATE SET snapshot = excluded.snapshot`).run(folderId, snapshot);
  }

  recordRun(now: number, report: unknown) {
    this.db.prepare('INSERT INTO artwork_runs (recorded_at, report) VALUES (?, ?)').run(now, JSON.stringify(report));
  }

  close() {
    this.db.close();
  }
}
