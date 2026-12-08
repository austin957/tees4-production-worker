import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ArtworkUploadJournal } from '../src/artwork-upload-journal.js';
import type { MasterInputArtworkRow } from '../src/google-sheets.js';
import { validateRebaselineReferences } from '../src/production-artwork-source-rebaseline.js';
import { parseArtworkSourceNotes } from '../src/production-artwork-source.js';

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

test('shared original reconciliation requires exact references and matching verified designer on every sibling', () => {
  const id = '1uTqqD3gvY24__DnCDQyRXSo63QVczXl4';
  const note = `Drive file ID: ${id}; Original filename: 2.png`;
  assert.deepEqual(parseArtworkSourceNotes(note).ids, [id]);
  assert.deepEqual(parseArtworkSourceNotes(note).filenames, ['2.png']);
  assert.equal(parseArtworkSourceNotes(note).invalidReference, false);
  const make = (artworkSku: string, sourceRow: number, vendor = 'Designer One', notes: string | null = note):
    MasterInputArtworkRow => ({
      artworkSku, sourceRow, productSku: artworkSku + '-202', sheetArtworkName: '2.png',
      title: 'Fixture Design', description: 'Fixture Designer', vendor,
      garment: 'Adult Shirt', rawColors: 'Black', tags: null, completion: null, notes,
      ledgerCredits: [{ artworkId: 'affiliate:submission', contributor: 'contributor', designer: vendor }],
    });
  const rows = [make('adult-sku', 198), make('youth-sku', 200)];
  assert.deepEqual(
    validateRebaselineReferences('adult-sku', id, '2.png', rows, [], []).sharedArtworkSkus,
    ['adult-sku', 'youth-sku']
  );
  assert.throws(() => validateRebaselineReferences('adult-sku', id, '2.png',
    [rows[0]!, make('youth-sku', 200, 'Different Designer')], [], []), /Shared original/);
  assert.throws(() => validateRebaselineReferences('adult-sku', id, '2.png',
    [rows[0]!, make('youth-sku', 200, 'Designer One', `Drive file ID: ${id}`)], [], []), /Each linked SKU/);
  assert.throws(() => validateRebaselineReferences('adult-sku', id, '2.png',
    [rows[0]!, make('adult-sku', 199, 'Designer One', 'Drive file ID: another-id; Original filename: 2.png'), rows[1]!], [], []),
    /Each linked SKU/);
});
