import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import sharp from 'sharp';
import type { ArtworkProgress } from '../src/artwork-progress.js';
import { admissionMockup, standingArtwork, standingArtworkPriority, standingOriginalProbe } from '../src/production-admission-artwork.js';
import { isSkippableAdmissionIssue, orderStandingCandidates } from '../src/production-mockupify-authorized-cycle.js';
import { standingVersionFingerprint } from '../src/artwork-standing-version.js';
import { ArtworkUploadJournal } from '../src/artwork-upload-journal.js';
import { canonicalSource, googleDriveArtwork } from '../src/google-drive-artwork.js';
import type { DriveArtworkFile } from '../src/google-drive-artwork.js';
import { destinationArtworkUpload, googleDriveArtworkWriter, verifyArtworkWriterAccess } from '../src/google-drive-artwork-upload.js';
import type { ArtworkCreateWriter } from '../src/google-drive-artwork-upload.js';
import type { MasterInputArtworkRow } from '../src/google-sheets.js';
import { mockupifyDigest } from '../src/mockupify-writer-model.js';
import { WorkerError } from '../src/model.js';
import { emptyCoverage } from '../src/production-catalog.js';
import { runAutomaticArtwork, verifyExistingArtwork } from '../src/production-artwork-automatic.js';
import { readArtworkUploadHandoffs } from '../src/production-artwork-handoff.js';
import { parseArtworkConfig } from '../src/production-artwork-config.js';
import { runProductionCommand } from '../src/production-cli.js';
import type { ProductionItem } from '../src/production-discovery.js';
import { masterInput } from '../src/sheets.js';
import { Store } from '../src/store.js';

const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const sourceBytes = await sharp({ create: { width: 3300, height: 120, channels: 4, background: '#bc6542aa' } }).png().toBuffer();
const folder = { id: 'finished-folder', driveId: 'shared-drive' };
const time = Date.UTC(2026, 11, 6, 19);
const filenameTemplate = '{ArtworkSKU}.png';
const productionName = 'fixture-Art.png';

function sheetRow(sourceRow: number, productSku: string, overrides: Partial<MasterInputArtworkRow> = {}): MasterInputArtworkRow {
  return { sourceRow, productSku, artworkSku: 'fixture-Art', sheetArtworkName: 'Original Artwork', title: 'Fixture Design',
    description: 'Fixture Designer.', vendor: 'Fixture Vendor', garment: 'Adult Shirt', rawColors: 'Black', tags: null,
    completion: null, notes: null, ...overrides };
}
function queueItem({ notes: _notes, ...row }: MasterInputArtworkRow): ProductionItem {
  return {
    id: String(row.sourceRow), productSku: row.productSku, artworkSku: row.artworkSku,
    source: { kind: 'live', digest: mockupifyDigest([masterInput, [row]]), reference: 'fixture', rowNumbers: [row.sourceRow], columnI: null },
    state: 'AWAITING_EXPORT', issues: [], exportAssessment: 'NO_MATCH_IN_COMPLETE_SCAN', bindingId: null, shopifyProductId: null,
    shopifyVariantIds: [], variants: [], observations: [], dispatches: [], mockupifyCorrelationId: null,
    productEvidenceDigest: null, lastVerifiedAt: time, lastError: null, requiredNextAction: '', operatorApprovalRequired: false,
  };
}
function driveFile(id: string, name: string, parent: string, bytes: Buffer): DriveArtworkFile {
  return {
    id, name, parents: [parent], mimeType: 'image/png', driveId: folder.driveId, version: '4', revisionId: 'fixture-revision',
    size: bytes.length, modifiedTime: null, owners: [], canDownload: true, artworkSkus: [], artworkRoles: [],
    artworkVariations: [], attributions: [], reportedDimensions: null,
  };
}

async function fixture(run: (value: ReturnType<typeof setup>) => Promise<void>) {
  const directory = mkdtempSync(join(tmpdir(), 'tees4-automatic-artwork-'));
  const data = setup(join(directory, 'artwork.sqlite'));
  try { await run(data); }
  finally { data.close(); rmSync(directory, { recursive: true, force: true }); }
}

function setup(path: string) {
  let journal = new ArtworkUploadJournal(path);
  let now = time;
  let reserved = 0;
  let downloads = 0;
  const sends: string[] = [];
  const rows = [sheetRow(12, 'sku-12'), sheetRow(13, 'sku-13')];
  const snapshot = { scan: { status: 'complete', finishedAt: time },
    coverage: { ...emptyCoverage(), complete: true }, items: rows.map(queueItem), pending: [] };
  const config = parseArtworkConfig({
    schemaVersion: 1, garmentVariations: { 'Adult Shirt': 'Adult', 'Youth Shirt': 'Youth' },
    approvedLinks: [{ artworkSku: 'fixture-Art', folderId: 'originals', fileId: 'fixture-original-id',
      version: '4', revisionId: 'fixture-revision', sha256: digest(sourceBytes), approvedBy: 'Fixture Owner', evidence: 'Fixture pin' }],
    attributions: [{ artworkSku: 'fixture-Art', value: 'Fixture Designer', evidence: 'Fixture credit' }],
    automaticProduction: { sourceFolderId: 'originals', destinationFolderId: folder.id, sharedDriveId: folder.driveId,
      filenameTemplate, namingApproval: { filenameTemplate, approvedBy: 'Fixture Owner', evidence: 'Fixture naming' } },
  });
  const files = new Map<string, { file: DriveArtworkFile; bytes: Buffer }>([[ 'fixture-original-id', {
    file: driveFile('fixture-original-id', 'Original Artwork.png', 'originals', sourceBytes), bytes: sourceBytes,
  }]]);
  const drive = {
    async list(id: string) { return [...files.values()].map(value => value.file).filter(file => file.parents[0] === id); },
    async stat(_id: string, fileId: string) { return files.get(fileId)!.file; },
    async download(id: string, file: DriveArtworkFile) {
      if (id === 'originals') downloads += 1;
      return Buffer.from(files.get(file.id)!.bytes);
    },
  };
  const writer: ArtworkCreateWriter = {
    async reserveId() { return 'generated-' + ++reserved; },
    async create(id, plan, bytes) {
      sends.push(id);
      files.set(id, { file: driveFile(id, plan.name, folder.id, bytes), bytes });
    },
  };
  const registry = { bindings: [], exports: [], dispatches: [] };
  return {
    rows, snapshot, config, files, writer, sends, drive,
    async mockup(index = 0) {
      const { notes: _notes, ledgerCredits: _credits, ...source } = rows[index]!;
      return admissionMockup(source, { config, journalPath: path, drive, readRows: async () => rows, clock: () => now });
    },
    probe: () => standingOriginalProbe({ config, journalPath: path, drive, readRows: async () => rows, clock: () => now }),
    reviews: () => journal.sourceReviews(null, 100),
    recordVisual: (decision: Parameters<ArtworkUploadJournal['recordVisualDecisions']>[0][number]) =>
      journal.recordVisualDecisions([decision], () => {}),
    standing: () => journal.standingSourceApproval('originals', 'fixture-Art'),
    readQueue: (sku?: string) => runProductionCommand('production-artwork-source-queue', [], { 'artwork-sku': sku },
      { TEES4_ARTWORK_UPLOAD_JOURNAL: path }),
    downloads: () => downloads,
    drySource: (reader: ReturnType<typeof googleDriveArtwork>) => runAutomaticArtwork({ config,
      readRows: async () => rows, drive: reader, journal, readiness: () => ({ snapshot, registry }), clock: () => now }),
    run: (live = false, readRows = async () => rows, knownOutput?: Parameters<typeof runAutomaticArtwork>[0]['knownOutput'], progress?: ArtworkProgress, standingAdmission = false, groupDeadline?: number) => runAutomaticArtwork({ config, readRows, drive, journal,
      readiness: () => ({ snapshot, registry }), writer: live ? writer : undefined, knownOutput, progress, standingAdmission, groupDeadline, clock: () => now }),
    reconcileVersion(newVersion: string) {
      const original = files.get('fixture-original-id')!;
      const checksum = digest(original.bytes);
      const previous = mockupifyDigest([original.file.id, original.file.version, original.file.revisionId, checksum]);
      const current = mockupifyDigest([original.file.id, newVersion, original.file.revisionId, checksum]);
      journal.reconcileSourceFingerprint({
        now, folderId: 'originals', artworkSku: 'fixture-Art', previous, current,
        fileId: original.file.id, version: newVersion, revisionId: original.file.revisionId!,
        sha256: checksum, approvedBy: 'Fixture Owner', reason: 'Approved unchanged PNG test revision reconciliation',
        sheetDigest: 'fixture-sheet-digest',
      });
      original.file.version = newVersion;
      config.approvedLinks[0]!.version = newVersion;
    },
    advance() { now += 180_001; },
    setTime(at: number) { now = at; snapshot.scan.finishedAt = at; },
    handoffs: () => readArtworkUploadHandoffs(path, true),
    priority: () => standingArtworkPriority(config, path),
    observe(sku: string, version: string, revision = 'fixture-revision', sha = digest(sourceBytes)) {
      journal.observeSource('originals', sku, standingVersionFingerprint('fixture-original-id', version, revision, sha));
    },
    reconciliations() {
      const db = new DatabaseSync(path, { readOnly: true });
      try { return db.prepare('SELECT artwork_sku, approved_by, file_version, sha256 FROM artwork_source_reconciliations ORDER BY id').all(); }
      finally { db.close(); }
    },
    fingerprint: (sku: string) => journal.sourceFingerprint('originals', sku),
    staged: (row: MasterInputArtworkRow, pin: NonNullable<ReturnType<typeof readArtworkUploadHandoffs>[number]['sourcePin']>,
      artworkDrive = drive) => {
      const { notes: _notes, ledgerCredits: _credits, ...source } = row;
      return standingArtwork(source, pin, { config, journalPath: path, drive: artworkDrive, readRows: async () => rows, clock: () => now }, undefined, true);
    },
    reopen() { journal.close(); journal = new ArtworkUploadJournal(path); },
    close() { journal.close(); },
  };
}

test('standing creation logs a missing original, moves on, and rechecks the original in a later cycle', async () => fixture(async f => {
  const [first, second] = f.rows;
  Object.assign(second!, { artworkSku: 'fixture-Other', sheetArtworkName: 'Other Artwork' });
  const original = f.files.get('fixture-original-id')!;
  f.files.delete(original.file.id);
  f.files.set('fixture-other', { file: driveFile('fixture-other', 'Other Artwork.png', 'originals', sourceBytes), bytes: sourceBytes });
  const rows = [first!, second!].map(({ notes: _notes, ...source }) => source);
  const pipeline = new Store(':memory:');
  try {
    const lock = pipeline.productionPipeline.acquire();
    const attempts = () => new Map(pipeline.productionPipeline.status().rows.map(entry => [entry.row.productSku, entry]));
    const ordered = () => orderStandingCandidates(rows, attempts());
    const record = (row: typeof rows[number], issue: string | null, at: number) => pipeline.productionPipeline.record(lock,
      { productSku: row.productSku!, artworkSku: row.artworkSku!, row: row.sourceRow, sourceDigest: mockupifyDigest(row) }, {}, issue, at, true);
    const probe = f.probe();
    assert.equal(ordered()[0], rows[0]);
    await assert.rejects(probe(rows[0]!), { code: 'ARTWORK_ORIGINAL_NOT_FOUND' });
    const blocked = record(rows[0]!, 'ARTWORK_ORIGINAL_NOT_FOUND', time);
    assert.ok(isSkippableAdmissionIssue(blocked.issue));
    assert.equal(ordered()[0], rows[1]);
    await assert.doesNotReject(probe(rows[1]!));
    assert.equal(attempts().get(first!.productSku!)?.issue, 'ARTWORK_ORIGINAL_NOT_FOUND');
    assert.equal(record(rows[0]!, blocked.issue, time + 1).at, time + 1);
    record(rows[1]!, null, time + 2);
    f.files.set(original.file.id, original);
    assert.equal(ordered()[0], rows[0]);
    await assert.doesNotReject(f.probe()(rows[0]!));
    record(rows[0]!, null, time + 3);
    assert.equal(attempts().get(first!.productSku!)?.issue, null);
    assert.equal(f.downloads(), 0);
    assert.deepEqual(f.sends, []);
  } finally { pipeline.close(); }
}));

test('standing creation selects verified artwork ahead of a full cycle of missing originals', async () => fixture(async f => {
  const missing = Array.from({ length: 5 }, (_, index) => sheetRow(index + 20, 'missing-' + index, { artworkSku: 'missing-' + index }));
  const wrongVariation = sheetRow(19, 'wrong-variation', { garment: 'Youth Shirt' });
  const ready = sheetRow(40, 'verified-product');
  const rows = [...missing, wrongVariation, ready].map(({ notes: _notes, ...row }) => row);
  const attempts = new Map([[ready.productSku!, { at: time }]]);
  assert.equal(orderStandingCandidates(rows, attempts, f.priority())[0]?.productSku, wrongVariation.productSku);
  await f.run(true);
  const priority = f.priority();
  assert.equal(priority(rows[5]!), false);
  assert.equal(orderStandingCandidates(rows, attempts, priority)[0]?.productSku, ready.productSku);
  assert.equal(orderStandingCandidates(rows, attempts, priority)[1]?.productSku, wrongVariation.productSku);
}));

test('artwork stops at the cutoff, resumes with its reserved ID, and retains verified handoffs', async () => fixture(async f => {
  const cutoff = Date.parse('2026-12-06T22:15:00Z');
  const resume = Date.parse('2026-12-07T04:00:00Z');
  f.setTime(cutoff - 4 * 60_000);
  let reads = 0;
  const paused = await f.run(true, async () => {
    // Move the clock during the final Sheets preflight, after reserving the ID.
    if (++reads === 2) f.setTime(cutoff);
    return f.rows;
  });
  assert.partialDeepStrictEqual(paused.results, [{ status: 'DEFERRED', issue: 'PRODUCTION_WINDOW', retryAt: resume }]);
  assert.deepEqual(f.sends, []);
  assert.deepEqual(f.reviews(), []);

  f.setTime(resume - 1);
  const before = f.downloads();
  assert.partialDeepStrictEqual((await f.run(true)).results, [{ status: 'DEFERRED', retryAt: resume }]);
  assert.ok(f.downloads() > before, 'read-only source verification still runs');
  assert.deepEqual(f.sends, []);

  f.reopen();
  f.setTime(resume);
  assert.partialDeepStrictEqual((await f.run(true)).results, [{ status: 'UPLOADED', driveFileId: 'generated-1' }]);
  assert.partialDeepStrictEqual((await f.run(true)).results, [{ status: 'REUSED' }]);
  f.setTime(resume + 24 * 60 * 60_000 - 1);
  assert.partialDeepStrictEqual((await f.run(true)).results, [{ status: 'DEFERRED' }]);
  assert.partialDeepStrictEqual(f.handoffs(), [{ driveFileId: 'generated-1' }]);
  assert.deepEqual(f.sends, ['generated-1']);
}));

test('Master Input inclusion authorizes an unambiguous original without a visual approval', async () => fixture(async f => {
  f.config.approvedLinks.length = 0;
  f.config.automaticProduction!.standingSourceApproval = {
    policy: 'master-input-authorized-v1', effectiveAt: '2026-12-07T00:00:00.000Z',
    approvedBy: 'Tees-4 owner', evidence: 'Design Input Master inclusion authorizes production',
  };
  const dry = await f.run();
  assert.partialDeepStrictEqual(dry.results, [{ status: 'READY', sourceApproval: 'master-input-authorized-v1' }]);
  assert.deepEqual(f.sends, []);
  const live = await f.run(true);
  assert.partialDeepStrictEqual(live.results, [{ status: 'UPLOADED', sourceApproval: 'master-input-authorized-v1' }]);
  assert.deepEqual(f.sends, ['generated-1']);
  assert.partialDeepStrictEqual((await f.run(true)).results, [{ status: 'REUSED' }]);
  assert.deepEqual(f.sends, ['generated-1']);
}));

test('Master Input authorization accepts exact shared Adult and Youth originals with matching designer credit', async () => fixture(async f => {
  f.config.approvedLinks.length = 0;
  f.config.automaticProduction!.standingSourceApproval = {
    policy: 'master-input-authorized-v1', effectiveAt: '2026-12-07T00:00:00.000Z',
    approvedBy: 'Tees-4 owner', evidence: 'Design Input Master inclusion authorizes production',
  };
  f.rows[1]!.artworkSku = 'fixture-Youth';
  f.rows[1]!.garment = 'Youth Shirt';
  f.config.attributions.push({ artworkSku: 'fixture-Youth', value: 'Fixture Designer', evidence: 'Fixture credit' });
  for (const row of f.rows) row.notes = 'Drive file ID: fixture-original-id · Original filename: Original Artwork.png';
  f.snapshot.items.splice(0, f.snapshot.items.length, ...f.rows.map(queueItem));
  const preview = await f.run();
  assert.deepEqual(preview.results.map((result: any) => [result.artworkSku, result.status, result.sourceApproval]),
    [['fixture-Art', 'READY', 'master-input-authorized-v1'], ['fixture-Youth', 'READY', 'master-input-authorized-v1']]);
  assert.deepEqual(f.sends, []);
  const uploaded = await f.run(true);
  assert.deepEqual(uploaded.results.map((result: any) => result.status), ['UPLOADED', 'UPLOADED']);
  assert.equal(f.sends.length, 2);
  f.reopen();
  const reused = await f.run(true);
  assert.deepEqual(reused.results.map((result: any) => result.status), ['REUSED', 'REUSED']);
  assert.equal(f.sends.length, 2);
}));

for (const fault of ['none', 'orphan', 'checksum', 'duplicate', 'revision', 'sku', 'mixed']) {
  test('standing Worker exact filename collision evidence ' + fault, async () => fixture(async f => {
    configureSharedStanding(f);
    for (const row of f.rows) row.sheetArtworkName = 'Different display name';
    f.snapshot.items.splice(0, f.snapshot.items.length, ...f.rows.map(queueItem));
    const original = f.files.get('fixture-original-id')!;
    original.file.sha256Checksum = digest(sourceBytes);
    const bytes = fault === 'duplicate' ? sourceBytes : await sharp(sourceBytes).flop().png({ compressionLevel: 9 }).toBuffer();
    const file = driveFile('other-original-id', original.file.name, 'originals', bytes);
    file.sha256Checksum = fault === 'checksum' ? '0'.repeat(64) : digest(bytes);
    if (fault === 'revision') file.revisionId = null;
    if (fault === 'sku') file.artworkSkus = ['fixture-Art'];
    f.files.set(file.id, { file, bytes });
    if (fault !== 'orphan') f.rows.push({ ...f.rows[0]!, sourceRow: 97, artworkSku: 'fixture-other',
      productSku: 'other-320', notes: 'Drive file ID: other-original-id · Original filename: Original Artwork.png' });
    if (fault === 'mixed') f.rows.push({ ...f.rows.at(-1)!, sourceRow: 98, notes: null });
    if (fault === 'none') {
      assert.equal((await f.mockup()).originalSha256, digest(sourceBytes));
      assert.partialDeepStrictEqual((await f.run()).results, [{ issue: 'ARTWORK_ORIGINAL_AMBIGUOUS' }]);
      assert.partialDeepStrictEqual((await f.run(false, undefined, undefined, undefined, true)).results, [{ status: 'READY' }]);
      // Exercise one scheduled assignment. The sibling remains source evidence
      // but must not start an independent turn after the injected change.
      f.snapshot.items.splice(1);
      let reads = 0;
      const changed = await f.run(true, async () => {
        if (++reads === 2) file.revisionId = 'changed-after-preparation';
        return f.rows;
      }, undefined, undefined, true);
      assert.partialDeepStrictEqual(changed.results, [{ status: 'BLOCKED', issue: 'ARTWORK_STANDING_SOURCE_CHANGED' }]);
    } else await assert.rejects(f.mockup(), { code: 'ARTWORK_ORIGINAL_AMBIGUOUS' });
    assert.deepEqual(f.sends, []);
  }));
}

function configureSharedStanding(f: ReturnType<typeof setup>) {
  f.config.approvedLinks.length = 0;
  f.config.automaticProduction!.standingSourceApproval = {
    policy: 'master-input-authorized-v1', effectiveAt: '2026-12-07T00:00:00.000Z',
    approvedBy: 'Fixture owner', evidence: 'Master Input standing authorization',
  };
  f.rows[1]!.artworkSku = 'fixture-Youth';
  f.rows[1]!.garment = 'Youth Shirt';
  f.config.attributions.push({ artworkSku: 'fixture-Youth', value: 'Fixture Designer', evidence: 'Fixture credit' });
  for (const row of f.rows) row.notes = 'Drive file ID: fixture-original-id · Original filename: Original Artwork.png';
  f.snapshot.items.splice(0, f.snapshot.items.length, ...f.rows.map(queueItem));
}

test('same-byte 2 to 4 rebaseline keeps shared SKU receipts separate and passes Phase C artwork verification', async () => fixture(async f => {
  configureSharedStanding(f);
  for (const sku of ['fixture-Art', 'fixture-Youth']) f.observe(sku, '2');
  const prior = f.fingerprint('fixture-Art');
  const preview = await f.run();
  assert.partialDeepStrictEqual(preview.results, [
    { status: 'READY', sourceObservationRebaseline: { fromVersion: '2', toVersion: '4', previewOnly: true } },
    { status: 'READY', sourceObservationRebaseline: { fromVersion: '2', toVersion: '4', previewOnly: true } },
  ]);
  assert.equal(f.fingerprint('fixture-Art'), prior);
  assert.equal(f.standing(), undefined);
  assert.deepEqual(f.handoffs(), []);
  assert.deepEqual(f.reconciliations(), []);

  assert.partialDeepStrictEqual((await f.run(true)).results, [
    { status: 'UPLOADED', variation: 'Adult', name: 'fixture-Art.png', attribution: 'Fixture Designer' },
    { status: 'UPLOADED', variation: 'Youth', name: 'fixture-Youth.png', attribution: 'Fixture Designer' },
  ]);
  f.reopen();
  assert.equal(f.standing()?.pin.version, '4');
  assert.partialDeepStrictEqual(f.reconciliations(), [
    { artwork_sku: 'fixture-Art', file_version: '4', approved_by: 'Fixture owner', sha256: digest(sourceBytes) },
    { artwork_sku: 'fixture-Youth', file_version: '4', approved_by: 'Fixture owner', sha256: digest(sourceBytes) },
  ]);
  const adult = f.handoffs().find(item => item.artworkSku === 'fixture-Art' && item.variation === 'Adult')!;
  assert.equal(adult.sourcePin?.version, '4');
  const staged = await f.staged(f.rows[0]!, adult.sourcePin!);
  assert.equal(staged.provenance.designer, 'Fixture Designer');
  assert.equal(staged.provenance.productionDriveFileId, 'generated-1');
  assert.equal(staged.preparedPath, null);

  assert.partialDeepStrictEqual((await f.run(true)).results, [
    { status: 'REUSED', driveFileId: 'generated-1' }, { status: 'REUSED', driveFileId: 'generated-2' },
  ]);
  assert.deepEqual(f.sends, ['generated-1', 'generated-2']);
}));

for (const scenario of ['valid original', 'absent original', 'changed parent'] as const) {
  test(`Phase C checks a verified production receipt against Drive with ${scenario}`, async () => fixture(async f => {
    assert.partialDeepStrictEqual((await f.run(true)).results, [{ status: 'UPLOADED', variation: 'Adult' }]);
    const [receipt] = f.handoffs();
    assert.ok(receipt?.sourcePin);
    const originalId = receipt.sourcePin.fileId;
    const originalFolder = { id: 'originals', driveId: folder.driveId };
    const reads: string[] = [];
    const metadata = (file: DriveArtworkFile) => ({ ...file, trashed: false, size: String(file.size),
      headRevisionId: file.revisionId, capabilities: { canDownload: file.canDownload } });
    const original = metadata(f.files.get(originalId)!.file);
    const production = metadata(f.files.get(receipt.driveFileId)!.file);
    const drive = googleDriveArtwork([originalFolder, folder], async (url, type) => {
      const id = url.pathname.split('/').at(-1)!;
      if (id === 'files') {
        if (url.searchParams.get('q')!.startsWith(`'${folder.id}'`)) return { files: [production] };
        const page = url.searchParams.get('pageToken');
        reads.push(page ? 'source list page 2' : 'source list page 1');
        if (!page) return { files: [], nextPageToken: 'second-page' };
        return { files: scenario === 'absent original' ? [] : [original] };
      }
      if (id === originalFolder.id || id === folder.id) {
        return { id, driveId: folder.driveId, name: id, mimeType: 'application/vnd.google-apps.folder', trashed: false };
      }
      if (id === originalId) reads.push(type === 'stream' ? 'source download' : 'source stat');
      if (type === 'stream') return Readable.from([f.files.get(id)!.bytes]);
      if (id === originalId) return scenario === 'changed parent' ? { ...original, parents: ['other-folder'] } : original;
      assert.equal(id, receipt.driveFileId);
      return production;
    });

    const staged = f.staged(f.rows[0]!, receipt.sourcePin, drive);
    if (scenario === 'valid original') {
      assert.partialDeepStrictEqual(await staged, { variation: 'Adult', executionAuthorized: false, preparedPath: null,
        provenance: { designer: 'Fixture Designer', productionDriveFileId: receipt.driveFileId,
          productionSha256: receipt.outputSha256, originalDriveFileId: originalId } });
      assert.deepEqual(reads, ['source list page 1', 'source list page 2', 'source stat', 'source stat', 'source download', 'source stat']);
    } else {
      await assert.rejects(staged, { code: 'DRIVE_ARTWORK_UNAUTHORIZED_FILE' });
      assert.deepEqual(reads, scenario === 'absent original' ? ['source list page 1', 'source list page 2'] :
        ['source list page 1', 'source list page 2', 'source stat']);
    }
  }));
}

test('metadata reconciliation never accepts a changed checksum or changed head revision', async () => fixture(async f => {
  configureSharedStanding(f);
  f.observe('fixture-Art', '2', 'fixture-revision', 'a'.repeat(64));
  f.observe('fixture-Youth', '2', 'different-historical-revision');
  const adult = f.fingerprint('fixture-Art');
  const youth = f.fingerprint('fixture-Youth');
  assert.partialDeepStrictEqual((await f.run(true)).results, [
    { status: 'BLOCKED', issue: 'ARTWORK_SOURCE_CHANGED_SINCE_DISCOVERY' },
    { status: 'BLOCKED', issue: 'ARTWORK_SOURCE_CHANGED_SINCE_DISCOVERY' },
  ]);
  assert.equal(f.fingerprint('fixture-Art'), adult);
  assert.equal(f.fingerprint('fixture-Youth'), youth);
  assert.deepEqual(f.sends, []);
}));

test('a shared designer change during rebaseline cannot commit an approval or upload', async () => fixture(async f => {
  configureSharedStanding(f);
  f.observe('fixture-Art', '2');
  const historical = f.fingerprint('fixture-Art');
  // Put the sibling outside this run's eligible groups to isolate the Adult write path.
  f.snapshot.items[1]!.shopifyProductId = 'gid://shopify/Product/100';
  let reads = 0;
  const result = await f.run(true, async () => {
    if (++reads === 1) return f.rows;
    return f.rows.map(row => row.artworkSku === 'fixture-Youth' ? { ...row, vendor: 'Different designer' } : row);
  });
  assert.partialDeepStrictEqual(result.results, [{ status: 'BLOCKED', issue: 'ARTWORK_STANDING_SOURCE_CHANGED' }]);
  assert.equal(f.fingerprint('fixture-Art'), historical);
  assert.deepEqual(f.reconciliations(), []);
  assert.deepEqual(f.sends, []);
}));

test('shared original blocks mismatched designer credit without an upload', async () => fixture(async f => {
  f.config.approvedLinks.length = 0;
  f.config.automaticProduction!.standingSourceApproval = {
    policy: 'master-input-authorized-v1', effectiveAt: '2026-12-07T00:00:00.000Z',
    approvedBy: 'Tees-4 owner', evidence: 'Design Input Master inclusion authorizes production',
  };
  f.rows[1]!.artworkSku = 'fixture-Youth';
  f.rows[1]!.garment = 'Youth Shirt';
  f.rows[1]!.vendor = 'Other Designer';
  f.config.attributions.push({ artworkSku: 'fixture-Youth', value: 'Other Designer', evidence: 'Fixture credit' });
  for (const row of f.rows) row.notes = 'Drive file ID: fixture-original-id · Original filename: Original Artwork.png';
  f.snapshot.items.splice(0, f.snapshot.items.length, ...f.rows.map(queueItem));
  const result = await f.run(true);
  assert.deepEqual(result.results.map((entry: any) => entry.issue),
    ['ARTWORK_SOURCE_APPROVAL_REQUIRED', 'ARTWORK_ATTRIBUTION_MISMATCH']);
  assert.deepEqual(f.sends, []);
}));

test('Master Input authorization rejects ambiguous originals without creating output', async () => fixture(async f => {
  f.config.approvedLinks.length = 0;
  f.config.automaticProduction!.standingSourceApproval = {
    policy: 'master-input-authorized-v1', effectiveAt: '2026-12-07T00:00:00.000Z',
    approvedBy: 'Tees-4 owner', evidence: 'Design Input Master inclusion authorizes production',
  };
  const original = f.files.get('fixture-original-id')!;
  f.files.set('second-original', { ...original, file: { ...original.file, id: 'second-original' } });
  assert.partialDeepStrictEqual((await f.run(true)).results, [{ status: 'BLOCKED', issue: 'ARTWORK_ORIGINAL_AMBIGUOUS' }]);
  assert.deepEqual(f.sends, []);
}));

test('a sheet file ID and original filename disambiguate an unrelated display-title match', async () => fixture(async f => {
  f.config.approvedLinks.length = 0;
  f.config.automaticProduction!.standingSourceApproval = {
    policy: 'master-input-authorized-v1', effectiveAt: '2026-12-07T00:00:00.000Z',
    approvedBy: 'Fixture Owner', evidence: 'Fixture standing approval',
  };
  const original = f.files.get('fixture-original-id')!;
  original.file.name = 'Original Upload.png';
  for (const row of f.rows) {
    row.notes = 'Drive file ID: fixture-original-id · original file Original Upload.png';
  }
  f.files.set('title-match', {
    file: driveFile('title-match', 'Original Artwork.png', 'originals', sourceBytes), bytes: sourceBytes,
  });

  f.files.get('title-match')!.file.artworkSkus.push('fixture-Art');
  assert.partialDeepStrictEqual((await f.run(true)).results, [{ issue: 'ARTWORK_ORIGINAL_AMBIGUOUS' }]);
  assert.deepEqual(f.sends, []);
  f.files.get('title-match')!.file.artworkSkus.length = 0;

  const result = await f.run(true);
  assert.partialDeepStrictEqual(result.results, [{ status: 'UPLOADED', source: { fileId: original.file.id } }]);
  assert.equal(f.sends.length, 1);
}));

test('uses exact approved original and one Adult output for all pending assignments', async () => fixture(async f => {
  f.rows[0]!.notes = 'Drive file ID: fixture-original-id · Original filename: Original Artwork.png';
  const result = await f.run();
  assert.deepEqual(result.blockers, []);
  assert.equal(result.results.length, 1);
  assert.deepEqual(result.results.map(value => {
    const output = value as { status: string; name: string; output: { width: number; dpi: number }; assignments: unknown[] };
    return [output.status, output.name, output.output.width, output.output.dpi, output.assignments.length];
  }), [['READY', productionName, 3300, 300, 2]]);
  assert.equal(f.downloads(), 1);
  assert.deepEqual(f.sends, []);
}));

test('SKU-only names hold two sizes for the same Artwork SKU before any upload', async () => fixture(async f => {
  f.rows[1]!.garment = 'Youth Shirt';
  f.snapshot.items[1] = queueItem(f.rows[1]!);
  const dry = await f.run();
  assert.equal(dry.results.length, 0);
  assert.equal(dry.blockers.filter(item => item.issue === 'ARTWORK_FILENAME_VARIATION_COLLISION').length, 2);
  const live = await f.run(true);
  assert.equal(live.results.length, 0);
  assert.equal(live.blockers.filter(item => item.issue === 'ARTWORK_FILENAME_VARIATION_COLLISION').length, 2);
  assert.deepEqual(f.sends, []);
}));

test('historical size-suffixed file remains readable and is not renamed', async () => fixture(async f => {
  const png = await (await import('../src/production-artwork-resize.js')).resizeProductionArtwork(sourceBytes, 'Adult', false);
  const oldName = 'fixture-Art-Adult.png';
  const historic = { artworkSku: 'fixture-Art', variation: 'Adult' as const, name: oldName,
    driveFileId: 'historical-file', outputSha256: png.sha256 };
  f.files.set(historic.driveFileId, {
    file: driveFile(historic.driveFileId, oldName, folder.id, png.bytes), bytes: png.bytes,
  });
  assert.equal((await verifyExistingArtwork(f.drive, folder, historic)).status, 'REUSED');
  const result = await f.run();
  assert.equal(result.results.length, 0);
  assert.equal(result.blockers.filter(item => item.issue === 'ARTWORK_LEGACY_OUTPUT_REVIEW_REQUIRED').length, 2);
  assert.equal(f.files.get(historic.driveFileId)?.file.name, oldName);
  assert.deepEqual(f.sends, []);
}));

test('rejects conflicting sheet references, competing originals, and revision/checksum drift', async () => fixture(async f => {
  const original = f.files.get('fixture-original-id')!;
  f.rows[1]!.notes = 'Drive file ID: competing-file-id';
  assert.partialDeepStrictEqual((await f.run(true)).results, [{ issue: 'ARTWORK_SHEET_REFERENCE_CONFLICT' }]);
  f.rows[1]!.notes = null;
  f.files.set('competing-file-id', { ...original, file: { ...original.file, id: 'competing-file-id' } });
  assert.partialDeepStrictEqual((await f.run(true)).results, [{ issue: 'ARTWORK_LOCAL_ORIGINAL_UNVERIFIED' }]);
  f.files.delete('competing-file-id');
  original.file.version = '5';
  assert.partialDeepStrictEqual((await f.run(true)).results, [{ issue: 'ARTWORK_APPROVED_REVISION_MISMATCH' }]);
  original.file.version = '4';
  original.bytes = Buffer.from(sourceBytes);
  // Modify a PNG without making it malformed, by replacing the pin's expected digest.
  f.config.approvedLinks[0]!.sha256 = '0'.repeat(64);
  assert.partialDeepStrictEqual((await f.run(true)).results, [{ issue: 'ARTWORK_APPROVED_CHECKSUM_MISMATCH' }]);
  assert.deepEqual(f.sends, []);
}));

test('blocks unknown artwork, changed attribution, and unapproved enlargement', async () => fixture(async f => {
  f.config.approvedLinks[0]!.artworkSku = 'other';
  assert.partialDeepStrictEqual((await f.run(true)).results, [{ issue: 'ARTWORK_SOURCE_APPROVAL_REQUIRED' }]);
  f.config.approvedLinks[0]!.artworkSku = 'fixture-Art';
  f.rows[1]!.description = 'A different designer.';
  f.snapshot.items[1] = queueItem(f.rows[1]!);
  assert.partialDeepStrictEqual((await f.run(true)).results, [{ issue: 'ARTWORK_ATTRIBUTION_MISMATCH' }]);
  f.rows[1]!.description = 'Fixture Designer.';
  f.snapshot.items[1] = queueItem(f.rows[1]!);
  const smaller = await sharp(sourceBytes).resize({ width: 1800 }).png().toBuffer();
  f.files.get('fixture-original-id')!.bytes = smaller;
  f.config.approvedLinks[0]!.sha256 = digest(smaller);
  assert.partialDeepStrictEqual((await f.run(true)).results, [{ issue: 'ARTWORK_UPSCALE_APPROVAL_REQUIRED' }]);
  assert.deepEqual(f.sends, []);
}));

test('excludes five historical test designs by Artwork SKU even when their rows move', async () => fixture(async f => {
  const testSkus = ['9412568726', '1872146404', '8951008594', '2476119646', '6389032815'];
  const testRows = testSkus.map((artworkSku, index) =>
    sheetRow(100 + index, 'test-product-' + index, { artworkSku }));
  f.rows.push(...testRows);
  f.snapshot.items.push(...testRows.map(queueItem));
  const result = await f.run(true);
  assert.deepEqual(result.blockers.filter(item => item.issue === 'PROTECTED_TEST_ARTWORK_SKU')
    .map(item => item.artworkSku), testSkus);
  assert.equal(result.results.length, 1);
  assert.partialDeepStrictEqual(result.results, [{ artworkSku: 'fixture-Art', status: 'UPLOADED' }]);
  assert.deepEqual(f.sends, ['generated-1']);
}));

test('protects rows 2–11, the pilot SKU after a row move, and completed products before sizing', async () => fixture(async f => {
  const protectedRows = [
    ...Array.from({ length: 10 }, (_, offset) => sheetRow(offset + 2, 'test-' + offset, { garment: 'Youth Shirt' })),
    sheetRow(15, 'fixture-row-15', { garment: 'Youth Shirt' }),
    sheetRow(19, '9412568726-202', { garment: 'Youth Shirt' }),
    sheetRow(20, 'sheet-complete', { completion: 'Yes', garment: 'Youth Shirt' }),
    sheetRow(21, 'shopify-complete', { garment: 'Youth Shirt' }),
  ];
  f.rows.push(...protectedRows);
  f.snapshot.items.push(...protectedRows.map(queueItem));
  f.snapshot.items.at(-1)!.shopifyProductId = 'gid://shopify/Product/123';
  const result = await f.run(true);
  assert.equal(result.blockers.filter(blocker => blocker.issue === 'PROTECTED_SHEET_ROW').length, 10);
  assert.deepEqual(result.blockers.slice(-4).map(blocker => blocker.issue),
    ['PROTECTED_COMPLETED_PRODUCT', 'PROTECTED_COMPLETED_PRODUCT', 'PROTECTED_COMPLETED_PRODUCT', 'ARTWORK_EXISTING_PRODUCT_OR_DISPATCH']);
  assert.partialDeepStrictEqual(result.results, [{ variation: 'Adult', status: 'UPLOADED' }]);
  assert.deepEqual(f.sends, ['generated-1']);
}));

test('standing admission creates one verified production PNG for an eligible source on the old pilot row', async () => fixture(async f => {
  const row = sheetRow(15, 'eligible-artwork-202');
  f.rows.splice(0, f.rows.length, row);
  f.snapshot.items.splice(0, f.snapshot.items.length, queueItem(row));
  const run = () => f.run(true, undefined, undefined, undefined, true);
  assert.partialDeepStrictEqual((await run()).results, [{ status: 'UPLOADED', driveFileId: 'generated-1' }]);
  const receipt = f.handoffs()[0]!;
  assert.deepEqual(receipt.sourcePin, { fileId: 'fixture-original-id', revisionId: 'fixture-revision',
    version: '4', sha256: digest(sourceBytes) });
  assert.equal((await f.staged(row, receipt.sourcePin!)).provenance.productionDriveFileId, receipt.driveFileId);
  assert.partialDeepStrictEqual((await run()).results, [{ status: 'REUSED', driveFileId: 'generated-1' }]);
  assert.deepEqual(f.sends, ['generated-1']);
}));

test('blocks conflicting file identities, duplicate names and changed bytes', async () => fixture(async f => {
  await f.run(true);
  const existing = f.files.get('generated-1')!;
  f.files.delete('generated-1');
  const replacement = { ...existing, file: { ...existing.file, id: 'already-there' } };
  f.files.set('already-there', replacement);
  assert.partialDeepStrictEqual((await f.run(true)).results, [{ issue: 'ARTWORK_DESTINATION_CONFLICT' }]);
  f.files.delete('already-there');
  f.files.set('generated-1', existing);
  assert.partialDeepStrictEqual((await f.run(true)).results, [{ status: 'REUSED', driveFileId: 'generated-1' }]);
  f.files.set('dupe', { ...existing, file: { ...existing.file, id: 'dupe', name: productionName.toUpperCase() } });
  assert.partialDeepStrictEqual((await f.run(true)).results, [{ issue: 'ARTWORK_DESTINATION_CONFLICT' }]);
  f.files.delete('dupe');
  existing.bytes = Buffer.alloc(existing.bytes.length);
  assert.partialDeepStrictEqual((await f.run(true)).results, [{ issue: 'ARTWORK_DESTINATION_CHECKSUM' }]);
  assert.deepEqual(f.sends, ['generated-1']);
}));

test('reuses a verified prior upload after source-version-only operation drift, without rewriting its receipt', async () => fixture(async f => {
  assert.partialDeepStrictEqual((await f.run(true)).results, [{ status: 'UPLOADED', driveFileId: 'generated-1' }]);
  const generated = f.files.get('generated-1')!;
  const baseline = await f.run();
  assert.partialDeepStrictEqual(baseline.results, [{ status: 'REUSED', driveFileId: 'generated-1' }]);
  f.reconcileVersion('6');
  f.reopen();

  assert.partialDeepStrictEqual((await f.run()).results, [{ status: 'REUSED', driveFileId: 'generated-1' }]);
  assert.partialDeepStrictEqual((await f.run(true)).results, [{ status: 'REUSED', driveFileId: 'generated-1' }]);
  assert.deepEqual(f.sends, ['generated-1']);
  assert.equal(f.files.get('generated-1'), generated);
  // A changed generated output must not inherit the old verification receipt.
  generated.bytes = Buffer.alloc(generated.bytes.length);
  assert.partialDeepStrictEqual((await f.run()).results, [{ issue: 'ARTWORK_DESTINATION_CHECKSUM' }]);
  assert.deepEqual(f.sends, ['generated-1']);
}));

test('does not adopt a different operation while the prior upload claim is incomplete', async () => fixture(async f => {
  const create = f.writer.create;
  f.writer.create = async () => { throw new WorkerError('ARTWORK_UPLOAD_RETRYABLE', 'fixture upload failure'); };
  assert.partialDeepStrictEqual((await f.run(true)).results, [{ issue: 'ARTWORK_UPLOAD_RETRYABLE' }]);
  f.writer.create = create;
  f.files.get('fixture-original-id')!.file.version = '6';
  f.config.approvedLinks[0]!.version = '6';
  f.reopen();
  assert.partialDeepStrictEqual((await f.run(true)).results, [{ issue: 'ARTWORK_UPLOAD_CLAIM_CONFLICT' }]);
  assert.deepEqual(f.sends, []);
}));

test('transient checksum readback retries the same Drive file without another create', async () => fixture(async f => {
  const originalDownload = f.drive.download;
  let corruptedReadbacks = 0;
  f.drive.download = async (folderId, file) => {
    const bytes = await originalDownload(folderId, file);
    if (folderId === folder.id && file.id === 'generated-1' && corruptedReadbacks++ === 0) {
      return Buffer.alloc(bytes.length);
    }
    return bytes;
  };
  const result = await f.run(true);
  assert.partialDeepStrictEqual(result.results, [{ status: 'UPLOADED', driveFileId: 'generated-1' }]);
  assert.equal(corruptedReadbacks, 2);
  assert.deepEqual(f.sends, ['generated-1']);
  assert.partialDeepStrictEqual((await f.run(true)).results, [{ status: 'REUSED' }]);
  assert.deepEqual(f.sends, ['generated-1']);
}));

test('adopts a manually created byte-identical output without sending a create', async () => fixture(async f => {
  const bytes = await (await import('../src/production-artwork-resize.js')).resizeProductionArtwork(sourceBytes, 'Adult', false);
  f.files.set('manual', { file: driveFile('manual', productionName, folder.id, bytes.bytes), bytes: bytes.bytes });
  assert.partialDeepStrictEqual((await f.run(true)).results, [{ status: 'REUSED', driveFileId: 'manual' }]);
  assert.deepEqual(f.sends, []);
}));

test('retries a failed upload with the same persisted ID and backs off between attempts', async () => fixture(async f => {
  const create = f.writer.create;
  f.writer.create = async id => {
    f.sends.push(id);
    throw new WorkerError('ARTWORK_UPLOAD_RETRYABLE', 'Fixture quota failure');
  };
  assert.partialDeepStrictEqual((await f.run(true)).results, [{ issue: 'ARTWORK_UPLOAD_RETRYABLE' }]);
  f.reopen();
  assert.partialDeepStrictEqual((await f.run(true)).results, [{ status: 'RETRY_WAIT' }]);
  f.advance();
  f.writer.create = create;
  assert.partialDeepStrictEqual((await f.run(true)).results, [{ status: 'UPLOADED', driveFileId: 'generated-1' }]);
  assert.deepEqual(f.sends, ['generated-1', 'generated-1']);
}));

test('recovers an interrupted run after remote create without another write', async () => fixture(async f => {
  const create = f.writer.create;
  f.writer.create = async (...args) => {
    await create(...args);
    throw new Error('Fixture interruption before readback');
  };
  await assert.rejects(() => f.run(true), /Fixture interruption/);
  f.reopen();
  assert.partialDeepStrictEqual((await f.run(true)).results, [{ status: 'UPLOADED', driveFileId: 'generated-1' }]);
  assert.deepEqual(f.sends, ['generated-1']);
}));

test('rereads the sheet and stops a create when assignments change', async () => fixture(async f => {
  let reads = 0;
  const result = await f.run(true, async () => ++reads === 1 ? f.rows : f.rows.map(row => ({ ...row, completion: 'Yes' })));
  assert.partialDeepStrictEqual(result.results, [{ issue: 'ARTWORK_ASSIGNMENTS_CHANGED' }]);
  assert.deepEqual(f.sends, []);
}));

test('Drive adapter sends only a generated-ID multipart create and treats conflicts as uncertain', async () => {
  const calls: { url: URL; init: RequestInit }[] = [];
  const writer = googleDriveArtworkWriter('originals', folder, 'unused', async (url, init) => {
    calls.push({ url, init });
    return calls.length === 1 ? Response.json({ ids: ['reserved-id'] }) : new Response(null, { status: 409 });
  });
  const id = await writer.reserveId();
  const plan = destinationArtworkUpload('originals', folder).plan(productionName, {
    artworkSku: 'fixture-Art', variation: 'Adult', sourceSha256: digest(sourceBytes), fileId: 'fixture-original-id',
    version: '4', revisionId: 'fixture-revision', outputSha256: digest(sourceBytes),
  });
  await assert.rejects(() => writer.create(id, plan, sourceBytes), { code: 'ARTWORK_UPLOAD_ID_CONFLICT' });
  assert.equal(calls[0]?.url.pathname, '/drive/v3/files/generateIds');
  assert.equal(calls[1]?.init.method, 'POST');
  assert.equal(calls[1]?.url.searchParams.get('supportsAllDrives'), 'true');
  assert.match(String(calls[1]?.init.body), /"parents":\["finished-folder"\].*"id":"reserved-id"/);
});

test('large uploads send data to a create session and reject a location on another origin', async () => {
  const bytes = Buffer.alloc(5_000_001);
  const plan = destinationArtworkUpload('originals', folder).plan(productionName, {
    artworkSku: 'fixture-Art', variation: 'Adult', sourceSha256: digest(sourceBytes), fileId: 'fixture-original-id',
    version: '4', revisionId: 'fixture-revision', outputSha256: digest(bytes),
  });
  let location = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=fixture';
  const methods: string[] = [];
  const writer = googleDriveArtworkWriter('originals', folder, 'unused', async (url, init) => {
    methods.push(init.method!);
    if (init.method === 'POST') {
      assert.equal(url.searchParams.get('supportsAllDrives'), 'true');
      assert.equal(url.searchParams.get('uploadType'), 'resumable');
      assert.equal(JSON.parse(init.body as string).id, 'reserved-id');
      return new Response(null, { headers: { location } });
    }
    assert.equal(url.searchParams.get('upload_id'), 'fixture');
    assert.deepEqual(Buffer.from(init.body as Uint8Array), bytes);
    return Response.json({ id: 'reserved-id' });
  });
  await writer.create('reserved-id', plan, bytes);
  location = 'https://example.invalid/upload/drive/v3/files?upload_id=fixture';
  await assert.rejects(() => writer.create('reserved-id', plan, bytes), { code: 'ARTWORK_UPLOAD_REQUEST_UNCERTAIN' });
  assert.deepEqual(methods, ['POST', 'PUT', 'POST']);
});

test('a Drive resume session cannot send its PNG body after the cutoff', async () => {
  const bytes = Buffer.alloc(5_000_001);
  const plan = destinationArtworkUpload('originals', folder).plan(productionName, {
    artworkSku: 'fixture-Art', variation: 'Adult', sourceSha256: digest(sourceBytes),
    fileId: 'fixture-original-id', version: '4', revisionId: 'fixture-revision', outputSha256: digest(bytes),
  });
  const cutoff = Date.parse('2026-12-06T22:15:00Z');
  let now = cutoff - 180_000;
  const methods: string[] = [];
  const writer = googleDriveArtworkWriter('originals', folder, 'unused', async (_url, init) => {
    methods.push(init.method!);
    now = cutoff;
    return new Response(null, { headers: {
      location: 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=fixture',
    } });
  }, undefined, () => now);
  await assert.rejects(writer.create('reserved-id', plan, bytes),
    { code: 'PRODUCTION_WINDOW', retryAt: Date.parse('2026-12-07T04:00:00Z') });
  assert.deepEqual(methods, ['POST']);
});

test('concurrent cycles sharing a journal dispatch at most one create for the same destination', async () => fixture(async f => {
  await Promise.all([f.run(true), f.run(true)]);
  assert.deepEqual(f.sends, ['generated-1']);
  assert.partialDeepStrictEqual((await f.run(true)).results, [{ status: 'REUSED', driveFileId: 'generated-1' }]);
}));


test('scheduled verification confirms a pinned existing file even with no eligible sheet rows', async () => fixture(async f => {
  const png = await (await import('../src/production-artwork-resize.js')).resizeProductionArtwork(sourceBytes, 'Adult', false);
  const known = { artworkSku: 'fixture-Art', variation: 'Adult', name: productionName,
    driveFileId: 'prior-upload', outputSha256: png.sha256 };
  f.files.set(known.driveFileId, { file: driveFile(known.driveFileId, known.name, folder.id, png.bytes), bytes: png.bytes });
  assert.deepEqual(await verifyExistingArtwork(f.drive, folder, known), { ...known, status: 'REUSED' });
  assert.partialDeepStrictEqual((await f.run(false, undefined, known)).results, [{ status: 'REUSED', driveFileId: known.driveFileId }]);
  assert.partialDeepStrictEqual((await f.run(true, undefined, known)).results, [{ status: 'REUSED', driveFileId: known.driveFileId }]);
  f.files.delete(known.driveFileId);
  await assert.rejects(() => verifyExistingArtwork(f.drive, folder, known), { code: 'ARTWORK_VERIFIED_FILE_MISSING' });
  assert.partialDeepStrictEqual((await f.run(true, undefined, known)).results, [{ issue: 'ARTWORK_VERIFIED_FILE_MISSING' }]);
  assert.deepEqual(f.sends, []);
}));

test('checks the uploader with read-only destination capabilities and fails closed without create access', async () => {
  let canAddChildren = true;
  const request = async (url: URL, init: RequestInit) => {
    assert.equal(url.origin, 'https://www.googleapis.com');
    assert.equal(url.pathname, '/drive/v3/files/finished-folder');
    assert.equal(init.method, 'GET');
    return Response.json({ id: folder.id, driveId: folder.driveId, mimeType: 'application/vnd.google-apps.folder',
      trashed: false, capabilities: { canAddChildren } });
  };
  await verifyArtworkWriterAccess(folder, request);
  canAddChildren = false;
  await assert.rejects(() => verifyArtworkWriterAccess(folder, request), { code: 'ARTWORK_UPLOAD_REFRESH_FAILED' });
});


test('discovers and persists an unapproved original, then resolves the queue after an exact manual pin', async () => fixture(async f => {
  const pin = f.config.approvedLinks.pop()!;
  assert.partialDeepStrictEqual((await f.run(true)).results, [{ issue: 'ARTWORK_SOURCE_APPROVAL_REQUIRED', sourceReviewQueued: true }]);
  f.reopen();
  const queue = await f.readQueue('fixture-Art');
  assert.partialDeepStrictEqual(queue, { reviews: [{ artworkSku: 'fixture-Art', issue: 'ARTWORK_SOURCE_APPROVAL_REQUIRED',
    firstSeen: time, targetWidth: 3300, effectiveDpi: 300, source: { fileId: pin.fileId, filename: 'Original Artwork.png',
      version: '4', revisionId: 'fixture-revision', sha256: pin.sha256, image: { width: 3300, height: 120 },
      reasons: ['EXACT_SOURCE_ARTWORK_NAME'] } }] });
  await f.run(true);
  assert.equal(f.downloads(), 1);
  assert.deepEqual(f.sends, []);
  f.config.approvedLinks.push(pin);
  assert.partialDeepStrictEqual((await f.run(true)).results, [{ status: 'UPLOADED' }]);
  assert.deepEqual(f.reviews(), []);
  assert.deepEqual(f.sends, ['generated-1']);
}));

test('queues missing, ambiguous, insufficient-quality and revised originals without creating a file', async () => fixture(async f => {
  const pin = f.config.approvedLinks.pop()!;
  const original = f.files.get(pin.fileId)!;
  f.files.delete(pin.fileId);
  assert.partialDeepStrictEqual((await f.run(true)).results, [{ issue: 'ARTWORK_ORIGINAL_NOT_FOUND' }]);
  assert.equal(f.reviews()[0]?.source, null);

  const smaller = await sharp(sourceBytes).resize({ width: 1650 }).withDensity(150).png().toBuffer();
  f.files.set(pin.fileId, { file: driveFile(pin.fileId, 'Original Artwork.png', 'originals', smaller), bytes: smaller });
  assert.partialDeepStrictEqual((await f.run(true)).results, [{ issue: 'ARTWORK_UPSCALE_APPROVAL_REQUIRED' }]);
  const review = f.reviews()[0]!;
  assert.equal(review.effectiveDpi, 150);
  assert.equal(Math.round(review.source!.image!.resolution!.xDpi), 150);
  f.files.set('competing-file', { ...original, file: { ...original.file, id: 'competing-file', name: 'fixture-Art original.png' } });
  assert.partialDeepStrictEqual((await f.run(true)).results, [{ issue: 'ARTWORK_ORIGINAL_AMBIGUOUS' }]);
  assert.equal(f.reviews()[0]?.candidates.length, 2);
  f.files.delete('competing-file');
  f.files.set(pin.fileId, { ...original, file: { ...original.file, version: '5', revisionId: 'new-revision' } });
  assert.partialDeepStrictEqual((await f.run(true)).results, [{ issue: 'ARTWORK_SOURCE_CHANGED_SINCE_DISCOVERY' }]);
  assert.equal(f.reviews()[0]?.source?.sha256, pin.sha256);
  assert.deepEqual(f.sends, []);
}));

function authorizeFixturePolicy(f: ReturnType<typeof setup>) {
  const pin = f.config.approvedLinks.pop()!;
  f.config.automaticProduction!.standingSourceApproval = { policy: 'new-exact-originals-v1',
    effectiveAt: new Date(time - 2000).toISOString(), approvedBy: 'Fixture Owner', evidence: 'Fixture policy authorization' };
  const { file } = f.files.get(pin.fileId)!;
  file.createdTime = new Date(time - 1000).toISOString();
  file.artworkSkus = [pin.artworkSku];
  file.artworkRoles = ['original'];
  file.attributions = ['Fixture Designer'];
  f.rows[0]!.notes = 'Drive file ID: fixture-original-id · Original filename: Original Artwork.png';
  return file;
}

test('standing authorization is explicit, pins the first eligible revision in live mode only, and never advances that pin', async () => fixture(async f => {
  const file = authorizeFixturePolicy(f);
  assert.partialDeepStrictEqual((await f.run()).results, [{ issue: 'ARTWORK_STANDING_APPROVAL_ELIGIBLE' }]);
  assert.equal(f.standing(), undefined);
  assert.deepEqual(f.sends, []);
  assert.partialDeepStrictEqual((await f.run(true)).results, [{ status: 'UPLOADED' }]);
  f.reopen();
  assert.equal(f.standing()?.pin.revisionId, 'fixture-revision');
  assert.deepEqual(f.reviews(), []);
  assert.partialDeepStrictEqual((await f.run(true)).results, [{ status: 'REUSED' }]);
  file.version = '5';
  file.revisionId = 'unapproved-new-head';
  assert.partialDeepStrictEqual((await f.run(true)).results, [{ issue: 'ARTWORK_APPROVED_REVISION_MISMATCH' }]);
  assert.equal(f.standing()?.pin.revisionId, 'fixture-revision');
  assert.deepEqual(f.sends, ['generated-1']);
}));

test('standing authorization holds backlog and implicit references', async () => fixture(async f => {
  const file = authorizeFixturePolicy(f);
  file.createdTime = new Date(time - 3000).toISOString();
  assert.partialDeepStrictEqual((await f.run(true)).results, [{ issue: 'ARTWORK_SOURCE_APPROVAL_REQUIRED' }]);
  file.createdTime = new Date(time - 1000).toISOString();
  f.rows[0]!.notes = null;
  assert.partialDeepStrictEqual((await f.run(true)).results, [{ issue: 'ARTWORK_SOURCE_APPROVAL_REQUIRED' }]);
  assert.equal(f.standing(), undefined);
  assert.deepEqual(f.sends, []);
}));


test('the legacy size-suffixed policy keeps independent visual grants for every size', async () => fixture(async f => {
  // Existing approved legacy jobs remain compatible; SKU-only jobs instead block multi-size collisions.
  f.config.automaticProduction!.filenameTemplate = '{ArtworkSKU}-{Variation}.png';
  f.config.automaticProduction!.namingApproval!.filenameTemplate = '{ArtworkSKU}-{Variation}.png';
  const pin = f.config.approvedLinks.pop()!;
  const original = f.files.get(pin.fileId)!;
  const smaller = await sharp(sourceBytes).resize({ width: 3000 }).png().toBuffer();
  original.bytes = smaller;
  original.file.size = smaller.length;
  f.config.garmentVariations.set('Toddler Shirt', 'Toddler');
  f.config.garmentVariations.set('Infant Shirt', 'Infant');
  f.rows.push(sheetRow(14, 'sku-14', { garment: 'Youth Shirt' }), sheetRow(16, 'sku-16', { garment: 'Toddler Shirt' }),
    sheetRow(17, 'sku-17', { garment: 'Infant Shirt' }));
  f.snapshot.items.splice(0, f.snapshot.items.length, ...f.rows.map(queueItem));
  const source = { fileId: pin.fileId, filename: original.file.name, mimeType: 'image/png',
    version: '4', revisionId: 'fixture-revision', createdTime: null, reasons: [], image: null, issue: null,
    sha256: digest(smaller) };
  const receipt = { groupId: 'fixture-decision', folderId: 'originals', skus: [pin.artworkSku], source,
    approver: 'Fixture Owner', at: time, note: '' };
  f.recordVisual({ ...receipt, action: 'approve', variations: [] });
  f.reopen();
  const first = await f.run(true);
  assert.partialDeepStrictEqual(first.results, [{ variation: 'Adult', issue: 'ARTWORK_UPSCALE_APPROVAL_REQUIRED' },
    { variation: 'Youth', status: 'UPLOADED', sourceApproval: 'visual' },
    { variation: 'Toddler', status: 'UPLOADED', sourceApproval: 'visual' },
    { variation: 'Infant', status: 'UPLOADED', sourceApproval: 'visual' }]);
  f.recordVisual({ ...receipt, action: 'upscale', note: 'Approved Adult enlargement',
    variations: [{ artworkSku: pin.artworkSku, variation: 'Adult' }] });
  const second = await f.run(true);
  assert.partialDeepStrictEqual(second.results, [{ variation: 'Adult', status: 'UPLOADED', sourceApproval: 'visual' },
    { variation: 'Youth', status: 'REUSED' }, { variation: 'Toddler', status: 'REUSED' }, { variation: 'Infant', status: 'REUSED' }]);
  assert.equal(f.sends.length, 4);
}));

test('source discovery normalizes case and spacing but blocks competing normalized names', async () => fixture(async f => {
  const pin = f.config.approvedLinks.pop()!;
  const original = f.files.get(pin.fileId)!;
  original.file.name = 'ORIGINAL   ARTWORK.png';
  assert.partialDeepStrictEqual((await f.run()).results, [{ issue: 'ARTWORK_SOURCE_APPROVAL_REQUIRED' }]);
  assert.deepEqual(f.reviews()[0]?.source?.reasons, ['NORMALIZED_SOURCE_ARTWORK_NAME']);
  f.files.set('competing-file', { ...original, file: { ...original.file, id: 'competing-file', name: 'Original Artwork.png' } });
  assert.partialDeepStrictEqual((await f.run()).results, [{ issue: 'ARTWORK_ORIGINAL_AMBIGUOUS' }]);
  f.files.delete('competing-file');
  f.config.approvedLinks.push(pin);
  assert.partialDeepStrictEqual((await f.run()).results, [{ status: 'READY' }]);
}));


test('a timed-out create and unavailable readback reconcile from the journal after reopening', async () => fixture(async f => {
  const create = f.writer.create;
  const list = f.drive.list;
  let unavailable = false;
  let stageEvents: Parameters<ArtworkProgress>[0][] = [];
  f.drive.list = async folderId => {
    if (folderId === folder.id && unavailable) throw new WorkerError('DRIVE_ARTWORK_LIST_TIMEOUT', 'Fixture readback timeout.');
    return list(folderId);
  };
  f.writer.create = async (...args) => {
    await create(...args);
    unavailable = true;
    throw new WorkerError('ARTWORK_UPLOAD_TIMEOUT_UNCERTAIN', 'Fixture lost create confirmation.');
  };
  const failed = await f.run(true, undefined, undefined, event => stageEvents.push(event));
  assert.partialDeepStrictEqual(failed.results, [{ issue: 'DRIVE_ARTWORK_LIST_TIMEOUT' }]);
  const order = stageEvents.filter(event => event.state === 'started').map(event => event.stage);
  for (const name of ['SHEETS_ARTWORK_AND_CREDIT_READ', 'SOURCE_DISCOVERY', 'DRIVE_ORIGINAL_FOLDER_LIST', 'DRIVE_SOURCE_DOWNLOAD',
    'GENERATE_ARTWORK', 'JOURNAL_RESERVED_ID_COMMIT', 'JOURNAL_UPLOAD_ATTEMPT_COMMIT', 'DRIVE_UPLOAD',
    'DESTINATION_READBACK_VERIFICATION', 'JOURNAL_RUN_COMMIT']) assert.ok(order.includes(name), name);
  assert.ok(order.indexOf('JOURNAL_UPLOAD_ATTEMPT_COMMIT') < order.indexOf('DRIVE_UPLOAD'));
  assert.ok(stageEvents.some(event => event.state === 'failed' && event.stage === 'DRIVE_UPLOAD' &&
    event.code === 'ARTWORK_UPLOAD_TIMEOUT_UNCERTAIN' && event.timestamp.endsWith('Z')));
  unavailable = false;
  f.reopen();
  stageEvents = [];
  assert.partialDeepStrictEqual((await f.run(true, undefined, undefined, event => stageEvents.push(event))).results,
    [{ status: 'UPLOADED', driveFileId: 'generated-1' }]);
  assert.deepEqual(f.sends, ['generated-1']);
  assert.ok(stageEvents.some(event => event.stage === 'JOURNAL_VERIFIED_OUTPUT_COMMIT' && event.state === 'completed'));
}));

test('scheduled upload saves a deferred backlog and resumes it without duplicate Drive creates', () => fixture(async f => {
  const paused = await f.run(true, undefined, undefined, undefined, false, time);
  assert.deepEqual(paused.results, [{ status: 'DEFERRED', issue: 'ARTWORK_CYCLE_BUDGET', remainingGroups: 1 }]);
  assert.deepEqual(f.sends, []);
  assert.equal(f.downloads(), 0);
  f.reopen();
  const resumed = await f.run(true, undefined, undefined, undefined, false, time + 60_000);
  assert.equal((resumed.results[0] as { status: string }).status, 'UPLOADED');
  assert.deepEqual(f.sends, ['generated-1']);
  await f.run(true, undefined, undefined, undefined, false, time + 60_000);
  assert.deepEqual(f.sends, ['generated-1']);
}));

test('legacy-only source survives downstream verification and generation with physical ancestry intact', async () => fixture(async f => {
  const legacy = '1F9EupLQSmsQX7MY6z8xtIcnSmPmL01eO';
  const original = f.config.folders.find(d => d.id === 'originals')!;
  original.id = canonicalSource;
  f.config.automaticProduction!.sourceFolderId = canonicalSource;
  f.config.approvedLinks.length = 0;
  f.config.automaticProduction!.standingSourceApproval = {
    policy: 'master-input-authorized-v1', effectiveAt: '2026-12-07T00:00:00.000Z',
    approvedBy: 'Fixture', evidence: 'Fixture source authorization',
  };
  const entry = { id: 'fixture-original-id', name: 'Original Artwork.png', mimeType: 'image/png', parents: [legacy],
    trashed: false, size: String(sourceBytes.length), sha256Checksum: digest(sourceBytes), capabilities: { canDownload: true },
    version: '4', headRevisionId: 'fixture-revision', properties: { artworkSku: 'fixture-Art' },
    owners: [{ emailAddress: 'fixture@example.invalid' }] };
  const reader = googleDriveArtwork(f.config.folders, async (url, kind) => {
    if (kind === 'stream') return Readable.from([sourceBytes]);
    const id = url.pathname.split('/').at(-1)!;
    if (id === entry.id) return entry;
    if (id === 'files') return { files: url.searchParams.get('q')?.includes(legacy) ? [entry] : [] };
    return { id, name: id, mimeType: 'application/vnd.google-apps.folder', trashed: false,
      driveId: id === legacy ? null : original.driveId };
  });
  const result = await f.drySource(reader);
  assert.partialDeepStrictEqual(result.results, [{ status: 'READY', sourceApproval: 'master-input-authorized-v1' }]);
  assert.deepEqual(f.sends, []);
}));

test('admission reads the exact approved original before any print run and rechecks approval on reuse', async () => fixture(async f => {
  const first = await f.mockup();
  assert.equal(first.provenance.preparation?.status, 'SKIPPED_NOT_REQUIRED');
  assert.deepEqual(first.png, sourceBytes);
  assert.equal(first.provenance.productionDriveFileId, undefined);
  f.reopen();
  const sibling = await f.mockup(1);
  assert.deepEqual(sibling.provenance.preparation, first.provenance.preparation);
  assert.notEqual(sibling.sourceDigest, first.sourceDigest);
  f.files.get('fixture-original-id')!.file.version = '5';
  await assert.rejects(f.mockup(), { code: 'ARTWORK_APPROVED_REVISION_MISMATCH' });
  f.files.get('fixture-original-id')!.file.version = '4';
  f.config.approvedLinks.length = 0;
  await assert.rejects(f.mockup(), { code: 'ARTWORK_SOURCE_APPROVAL_REQUIRED' });
  assert.deepEqual(f.handoffs(), []);
  assert.deepEqual(f.sends, []);
}));

test('an approved original never implies an upscale grant', async () => fixture(async f => {
  const bytes = await sharp(sourceBytes).resize(3000).png().toBuffer();
  const original = f.files.get('fixture-original-id')!;
  original.bytes = bytes;
  original.file.size = bytes.length;
  f.config.approvedLinks[0]!.sha256 = digest(bytes);
  await assert.rejects(f.mockup(), { code: 'ARTWORK_UPSCALE_APPROVAL_REQUIRED' });
  assert.deepEqual(f.handoffs(), []);
  assert.deepEqual(f.sends, []);
}));

import { conditionalConfig } from '../src/production-admission-artwork.js';
import { productionArtworkName as profiledName } from '../src/production-artwork-config.js';

test('conditional delivery isolates Adult and Youth names without changing the standing config', async () => fixture(async f => {
  const scope = conditionalConfig(f.config).automaticProduction!;
  assert.equal(profiledName(scope, '123', 'Adult'), '123-Adult.png');
  assert.equal(profiledName(scope, '123', 'Youth'), '123-Youth.png');
  assert.equal(f.config.automaticProduction!.filenameTemplate, '{ArtworkSKU}.png');
}));

for (const index of [0, 1]) test('shared conditional admission preserves ' + (index ? 'Youth' : 'Adult') +
  ' identity with a complete sibling family and reuses only its own receipt', async () => fixture(async f => {
  configureSharedStanding(f);
  f.rows.push({ ...f.rows[1 - index]!, productSku: 'fixture-sibling', sourceRow: 80 });
  const result = await f.mockup(index);
  const peer = await f.mockup(1 - index);
  assert.equal(result.provenance.preparation?.status, 'SKIPPED_NOT_REQUIRED');
  assert.equal(result.provenance.preparation?.source.artworkSku, f.rows[index]!.artworkSku);
  assert.equal(result.originalRef, peer.originalRef);
  assert.notEqual(result.provenance.preparation?.inputKey, peer.provenance.preparation?.inputKey);
  assert.notEqual(result.variation, peer.variation);
  f.reopen();
  assert.deepEqual((await f.mockup(index)).provenance.preparation, result.provenance.preparation);
  assert.deepEqual(f.sends, []);
}));

for (const fault of ['designer', 'filename', 'missing', 'different ID', 'revision', 'checksum', 'ambiguous']) {
  test('shared conditional admission holds ' + fault + ' even after a cache hit', async () => fixture(async f => {
    configureSharedStanding(f);
    await f.mockup();
    const extra = { ...f.rows[1]!, productSku: 'fixture-peer', sourceRow: 81 };
    f.rows.push(extra);
    const original = f.files.get('fixture-original-id')!;
    if (fault === 'designer') f.config.attributions.find(a => a.artworkSku === extra.artworkSku)!.value = 'Other Designer';
    if (fault === 'filename') extra.notes = extra.notes!.replace('Original Artwork.png', 'Other.png');
    if (fault === 'missing') extra.notes = null;
    if (fault === 'different ID') extra.notes = extra.notes!.replace('fixture-original-id', 'other-original-id');
    if (fault === 'revision' || fault === 'checksum') f.config.approvedLinks.push({
      artworkSku: extra.artworkSku!, slot: 'original', folderId: 'originals', fileId: original.file.id,
      version: '4', revisionId: fault === 'revision' ? 'stale' : 'fixture-revision',
      sha256: fault === 'checksum' ? '0'.repeat(64) : digest(sourceBytes),
      approvedBy: 'Fixture owner', evidence: 'Fixture pin', ownerEmail: null });
    if (fault === 'ambiguous') f.files.set('other-original-id', { ...original, file: { ...original.file, id: 'other-original-id' } });
    await assert.rejects(f.mockup(), { code: fault === 'ambiguous' ? 'ARTWORK_ORIGINAL_AMBIGUOUS' : 'ARTWORK_SOURCE_APPROVAL_REQUIRED' });
    assert.deepEqual(f.sends, []);
  }));
}
