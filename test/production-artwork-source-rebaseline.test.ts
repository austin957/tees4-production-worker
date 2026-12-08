import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ArtworkUploadJournal } from '../src/artwork-upload-journal.js';

test('source reconciliation is atomic, explicit, historically auditable and cannot replay stale approval', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tees4-reconcile-'));
  const path = join(dir, 'journal.sqlite');
  try {
    const journal = new ArtworkUploadJournal(path);
    const original = 'a'.repeat(64);
    const current = 'b'.repeat(64);
    assert.equal(journal.observeSource('folder', 'sku', original), true);
    assert.equal(journal.observeSource('folder', 'sku', current), false);
    const record = {
      now: 1796740000000, folderId: 'folder', artworkSku: 'sku', previous: original, current,
      fileId: 'original-file-id', version: '4', revisionId: 'exact-revision',
      sha256: 'c'.repeat(64), approvedBy: 'Operator', reason: 'Reviewed current live source and updated fingerprint',
      sheetDigest: 'd'.repeat(64),
    };
    assert.throws(() => journal.reconcileSourceFingerprint({ ...record, previous: 'f'.repeat(64) }),
      /historical observation changed/);
    assert.equal(journal.sourceFingerprint('folder', 'sku'), original);
    journal.reconcileSourceFingerprint(record);
    assert.equal(journal.sourceFingerprint('folder', 'sku'), current);
    assert.equal(journal.observeSource('folder', 'sku', current), true);
    assert.throws(() => journal.reconcileSourceFingerprint(record), /historical observation changed/);
    journal.close();

    const db = new DatabaseSync(path, { readOnly: true });
    const audit = db.prepare('SELECT * FROM artwork_source_reconciliations').all() as {
      previous_fingerprint: string; approved_fingerprint: string; file_id: string; approved_by: string;
    }[];
    assert.equal(audit.length, 1);
    assert.equal(audit[0]!.previous_fingerprint, original);
    assert.equal(audit[0]!.approved_fingerprint, current);
    assert.equal(audit[0]!.file_id, 'original-file-id');
    assert.equal(audit[0]!.approved_by, 'Operator');
    db.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
