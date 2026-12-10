import { kittensStandingVersion, standingVersionFingerprint } from '../src/artwork-standing-version.js';
import { mockupifyDigest } from '../src/mockupify-writer-model.js';
import type { ApprovedArtworkLink } from '../src/production-artwork-config.js';
import type { DriveArtworkFile } from '../src/google-drive-artwork.js';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ArtworkUploadJournal } from '../src/artwork-upload-journal.js';
import type { MasterInputArtworkRow } from '../src/google-sheets.js';
import { reconcileStandingArtworkVersion, validateRebaselineReferences } from '../src/production-artwork-source-rebaseline.js';
import { locateArtworkOriginal } from '../src/production-artwork-intake.js';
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

function standingFixture() {
  const directory = mkdtempSync(join(tmpdir(), 'tees4-standing-version-'));
  const path = join(directory, 'journal.sqlite');
  const config = join(directory, 'config.json');
  const scope = kittensStandingVersion;
  const authorization = { policy: 'master-input-authorized-v1', effectiveAt: '2026-12-01T00:00:00.000Z',
    approvedBy: 'Original fixture approver', evidence: 'Fixture existing standing authorization' };
  writeFileSync(config, JSON.stringify({ schemaVersion: 1, garmentVariations: { 'Youth Shirt': 'Youth', 'Adult Shirt': 'Adult' },
    automaticProduction: { sourceFolderId: 'original-folder', destinationFolderId: 'finished-folder', sharedDriveId: 'shared-drive',
      filenameTemplate: '{ArtworkSKU}.png', standingSourceApproval: authorization } }));
  const pins = scope.artworkSkus.map((artworkSku): ApprovedArtworkLink => ({
    artworkSku, folderId: 'original-folder', fileId: scope.fileId, slot: 'original', revisionId: scope.revisionId,
    sha256: scope.sha256, version: scope.fromVersion, ownerEmail: null, approvedBy: authorization.approvedBy, evidence: authorization.evidence,
  }));
  const time = 1796830000000;
  const journal = new ArtworkUploadJournal(path);
  const old = standingVersionFingerprint(scope.fileId, scope.fromVersion, scope.revisionId, scope.sha256);
  for (const pin of pins) {
    journal.recordStandingSourceApproval(time - 1000, mockupifyDigest(authorization), pin);
    journal.observeSource(pin.folderId, pin.artworkSku, old);
  }
  journal.close();
  const file: DriveArtworkFile = {
    id: scope.fileId, name: scope.filename, driveId: 'shared-drive', parents: ['original-folder'], version: scope.toVersion,
    revisionId: scope.revisionId, mimeType: 'image/png', size: 1024, modifiedTime: null, owners: [], canDownload: true,
    artworkSkus: [], artworkRoles: ['original'], artworkVariations: [], attributions: [scope.designer], reportedDimensions: null,
  };
  const rows: MasterInputArtworkRow[] = scope.artworkSkus.map((artworkSku, index) => ({
    artworkSku, sourceRow: 200 + index, productSku: artworkSku + '-fixture', sheetArtworkName: 'Fixture Christmas Kittens', title: 'Fixture',
    description: 'Fixture', garment: index === 0 ? 'Youth Shirt' : 'Adult Shirt', rawColors: null, tags: null, vendor: scope.designer,
    completion: null, notes: `Drive file ID: ${scope.fileId}; Original filename: ${scope.filename}`,
    ledgerCredits: [{ artworkId: 'affiliate:fixture', contributor: 'fixture', designer: scope.designer }],
  }));
  let observedHash: string = scope.sha256;
  let readCount = 0;
  let changeBeforeFinal: (() => void) | undefined;
  const run = (values: Record<string, unknown> = {}) =>
    reconcileStandingArtworkVersion({ config, 'file-id': scope.fileId, ...values }, { TEES4_ARTWORK_UPLOAD_JOURNAL: path }, () => time,
      async () => structuredClone(rows), scopes => {
        assert.deepEqual(scopes, [{ id: 'original-folder', driveId: 'shared-drive' }]);
        return {
          list: async () => {
            readCount++;
            if (readCount === 2) changeBeforeFinal?.();
            return [structuredClone(file)];
          },
          stat: async () => structuredClone(file),
          download: async () => { throw new Error('Inspection is injected in this fixture'); },
        };
      }, async (_drive, _folder, current) => ({ fileId: current.id, filename: current.name, mimeType: current.mimeType,
        version: current.version, revisionId: current.revisionId, createdTime: null, reasons: [],
        sha256: observedHash, image: { width: 4000, height: 4000, resolution: null }, issue: null }));
  return { run, file, rows, path, pins, old, directory, time, authorization,
    setHash: (hash: string) => { observedHash = hash; },
    driftOnApproval: (change: () => void) => { readCount = 0; changeBeforeFinal = change; } };
}

const approval = (digest: string) => ({ approve: true, 'review-digest': digest,
  'approved-by': 'Fixture operator', reason: 'Approve the independently reviewed metadata-only transition' });

test('preview is read-only and one explicit approval atomically advances both pins while preserving original evidence', async t => {
  const f = standingFixture();
  t.after(() => rmSync(f.directory, { recursive: true, force: true }));
  const before = readFileSync(f.path);
  const preview = await f.run();
  assert.equal(preview.mode, 'read_only_preview');
  assert.equal(preview.executionAuthorized, false);
  assert.deepEqual(readFileSync(f.path), before);
  await assert.rejects(f.run(approval('stale')), { code: 'ARTWORK_STANDING_VERSION_OPERATOR_APPROVAL' });
  assert.deepEqual(readFileSync(f.path), before);
  assert.equal((await f.run(approval(preview.reviewDigest))).mode, 'standing_version_reconciled');
  const journal = new ArtworkUploadJournal(f.path, true);
  try {
    const scope = kittensStandingVersion;
    const receipt = journal.standingVersionTransition('original-folder', scope.fileId);
    assert.equal(receipt?.reviewDigest, preview.reviewDigest);
    assert.equal(receipt?.approvedBy, 'Fixture operator');
    assert.equal(receipt?.approvedAt, f.time);
    assert.deepEqual(journal.standingSourceRecords(scope.fileId).map(record => record.pin), f.pins);
    for (const pin of f.pins) {
      const effective = journal.standingSourceApproval(pin.folderId, pin.artworkSku)?.pin;
      assert.deepEqual(effective, { ...pin, version: '6' });
      const siblings = f.rows.filter(row => row.artworkSku === pin.artworkSku);
      assert.equal(locateArtworkOriginal(pin.artworkSku, siblings, [f.file], pin).issue, 'ARTWORK_APPROVED_REVISION_MISMATCH');
      assert.equal(locateArtworkOriginal(pin.artworkSku, siblings, [f.file], effective).issue, null);
      assert.equal(locateArtworkOriginal(pin.artworkSku, siblings, [{ ...f.file, version: '7' }], effective).issue,
        'ARTWORK_APPROVED_REVISION_MISMATCH');
      assert.equal(journal.sourceFingerprint(pin.folderId, pin.artworkSku),
        standingVersionFingerprint(scope.fileId, '6', scope.revisionId, scope.sha256));
    }
  } finally { journal.close(); }
  await assert.rejects(f.run(approval(preview.reviewDigest)), { code: 'ARTWORK_STANDING_VERSION_ALREADY_RECONCILED' });
});

test('standing version reconciliation holds changed bytes, changed revision, missing approvals and conflicting shared metadata', async t => {
  const f = standingFixture();
  t.after(() => rmSync(f.directory, { recursive: true, force: true }));
  const before = readFileSync(f.path);
  f.setHash('f'.repeat(64));
  await assert.rejects(f.run(), { code: 'ARTWORK_STANDING_VERSION_BYTES_MISMATCH' });
  f.setHash(kittensStandingVersion.sha256);
  f.file.revisionId = 'other-revision';
  await assert.rejects(f.run(), { code: 'ARTWORK_STANDING_VERSION_SOURCE_MISMATCH' });
  f.file.revisionId = kittensStandingVersion.revisionId;
  f.file.parents = ['other-folder'];
  await assert.rejects(f.run(), { code: 'ARTWORK_STANDING_VERSION_SOURCE_MISMATCH' });
  f.file.parents = ['original-folder'];
  f.rows[1]!.vendor = 'Conflicting designer';
  f.rows[1]!.ledgerCredits![0]!.designer = 'Conflicting designer';
  await assert.rejects(f.run(), { code: 'ARTWORK_RECONCILE_SHARED_ATTRIBUTION' });
  f.rows[1]!.vendor = kittensStandingVersion.designer;
  f.rows[1]!.ledgerCredits![0]!.designer = kittensStandingVersion.designer;
  f.rows.push({ ...f.rows[1]!, artworkSku: 'unapproved-third-sku' });
  await assert.rejects(f.run(), { code: 'ARTWORK_STANDING_VERSION_SHARED_SCOPE' });
  f.rows.pop();
  assert.deepEqual(readFileSync(f.path), before);
  const sql = new DatabaseSync(f.path);
  sql.prepare('DELETE FROM artwork_standing_source_approvals WHERE artwork_sku = ?').run(f.pins[1]!.artworkSku);
  sql.close();
  await assert.rejects(f.run(), { code: 'ARTWORK_STANDING_VERSION_APPROVAL_REQUIRED' });
});

test('a late source change or conflicting observation leaves both existing standing pins at version 4', async t => {
  const f = standingFixture();
  t.after(() => rmSync(f.directory, { recursive: true, force: true }));
  const preview = await f.run();
  f.driftOnApproval(() => { f.file.version = '7'; });
  await assert.rejects(f.run(approval(preview.reviewDigest)), { code: 'ARTWORK_STANDING_VERSION_SOURCE_MISMATCH' });
  f.file.version = '6';
  f.driftOnApproval(() => {
    const sql = new DatabaseSync(f.path);
    sql.prepare('UPDATE artwork_source_observations SET fingerprint = ? WHERE artwork_sku = ?')
      .run('b'.repeat(64), f.pins[1]!.artworkSku);
    sql.close();
  });
  await assert.rejects(f.run(approval(preview.reviewDigest)), { code: 'ARTWORK_STANDING_VERSION_OBSERVATION_CONFLICT' });
  const journal = new ArtworkUploadJournal(f.path, true);
  try {
    assert.equal(journal.standingVersionTransition('original-folder', kittensStandingVersion.fileId), undefined);
    assert.equal(journal.sourceFingerprint('original-folder', f.pins[0]!.artworkSku), f.old);
    assert.equal(journal.standingSourceApproval('original-folder', f.pins[0]!.artworkSku)?.pin.version, '4');
    assert.equal(journal.standingSourceApproval('original-folder', f.pins[1]!.artworkSku)?.pin.version, '4');
  } finally { journal.close(); }
});

test('removing either original standing record invalidates both effective approvals', async t => {
  const f = standingFixture();
  t.after(() => rmSync(f.directory, { recursive: true, force: true }));
  const preview = await f.run();
  await f.run(approval(preview.reviewDigest));
  const sql = new DatabaseSync(f.path);
  sql.prepare('DELETE FROM artwork_standing_source_approvals WHERE artwork_sku = ?').run(f.pins[1]!.artworkSku);
  sql.close();
  const journal = new ArtworkUploadJournal(f.path, true);
  try {
    for (const pin of f.pins) {
      assert.throws(() => journal.standingSourceApproval(pin.folderId, pin.artworkSku),
        { code: 'ARTWORK_STANDING_VERSION_AUDIT_CONFLICT' });
    }
  } finally { journal.close(); }
});
