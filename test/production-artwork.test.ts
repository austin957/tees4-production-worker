import assert from 'node:assert/strict';
import { createHash, createCipheriv } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { crc32, deflateSync } from 'node:zlib';
import sharp from 'sharp';
import { artworkSnapshotDigest } from '../src/artwork-evidence-storage.js';
import { assertLosslessArtworkPng, inspectArtworkPng, optimizeArtworkPng } from '../src/artwork-png.js';
import { googleDriveArtwork } from '../src/google-drive-artwork.js';
import type { DriveRead } from '../src/google-drive-artwork.js';
import { destinationArtworkUpload } from '../src/google-drive-artwork-upload.js';
import { mockupifyDigest } from '../src/mockupify-writer-model.js';
import type { SupervisedSourceRow } from '../src/mockupify-writer-model.js';
import { proposeArtworkDriveVersion, readCurrentArtworkInventory, readQueueArtworkReview, runArtworkCommand, runArtworkInventory, runLocalArtworkApproval, runLocalArtworkOptimization, runLocalArtworkReview, runLocalLossyArtwork } from '../src/production-artwork-cli.js';
import { runProductionCommand } from '../src/production-cli.js';
import { runArtworkDiagnostic } from '../src/production-artwork-diagnostic.js';
import { artworkVariations, parseArtworkConfig } from '../src/production-artwork-config.js';
import { discoverProductionArtwork, verifyLocalArtworkSource } from '../src/production-artwork.js';
import { resizeProductionArtwork } from '../src/production-artwork-resize.js';
import { emptyCoverage } from '../src/production-catalog.js';
import type { ProductionItem } from '../src/production-discovery.js';
import { currentDrivePreparation, readPreparationEvidence, verifyPreparationArtwork } from '../src/production-preparation-input.js';
import type { PreparationEvidence } from '../src/production-preparation-input.js';
import { ProductionQueue } from '../src/production-queue.js';
import { masterInput } from '../src/sheets.js';
import { WorkerError } from '../src/model.js';
import { Store } from '../src/store.js';

const now = Date.parse('2026-01-02T18:00:00Z');
const shop = 'gid://shopify/Shop/9';
const artSku = '000123';
const owner = 'fixture@example.invalid';
const attribution = 'Designed by Fixture';
const folderMime = 'application/vnd.google-apps.folder';
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

function png(width = 3, height = 2) {
  const chunk = (name: string, data: Buffer) => {
    const type = Buffer.from(name);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    const body = Buffer.concat([type, data]);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.alloc((1 + width * 3) * height))), chunk('IEND', Buffer.alloc(0)),
  ]);
}

function asset(id: string, folderId: string, name = artSku + '.png', bytes: Buffer = png(), extra = {}) {
  return { bytes, raw: {
    id, name, mimeType: 'image/png', parents: [folderId], trashed: false, size: String(bytes.length), version: '7',
    headRevisionId: 'rev7', owners: [{ emailAddress: owner, displayName: 'Fixture' }],
    capabilities: { canDownload: true }, properties: { artworkSku: artSku, designerAttribution: attribution }, ...extra,
  } };
}

function pin(file: ReturnType<typeof asset>, folderId = file.raw.parents[0]!, slot?: 'original' | typeof artworkVariations[number]) {
  return { ...(slot ? { slot } : {}), artworkSku: artSku, folderId, fileId: file.raw.id,
    version: file.raw.version as string | null, revisionId: file.raw.headRevisionId as string | null,
    sha256: sha(file.bytes), ownerEmail: owner as string | null, approvedBy: 'Fixture owner', evidence: 'Existing fixture source review' };
}

const folders = [{ id: 'originals', role: 'original' }, ...artworkVariations.map(variation => ({
  id: variation.toLowerCase(), role: 'production', variation,
}))];
const garmentByVariation = { Adult: 'Adult Tank Top', Youth: 'Youth Shirt', Toddler: 'Fixture Toddler', Infant: 'Fixture Infant' };
const baseConfig = {
  schemaVersion: 1, folders,
  garmentVariations: Object.fromEntries(artworkVariations.map(variation => [garmentByVariation[variation], variation])),
  attributions: [{ artworkSku: artSku, value: attribution, evidence: 'Fixture attribution record' }],
};

function assignment(variation: typeof artworkVariations[number] = 'Adult', rowNumber = 9, artworkSku = artSku, rawColors = '50', productSku = `${artworkSku}-${variation}`) {
  const row: SupervisedSourceRow = {
    sourceRow: rowNumber, sheetArtworkName: 'Fixture Artwork', title: 'Fixture title', description: attribution, vendor: 'Fixture',
    tags: '', garment: garmentByVariation[variation], rawColors, productSku,
    artworkSku, completion: null,
  };
  const digest = mockupifyDigest([masterInput, [row]]);
  const item: ProductionItem = {
    id: `work:${row.productSku}`, productSku: row.productSku, artworkSku: row.artworkSku,
    source: { kind: 'live', digest, rowNumbers: [row.sourceRow], reference: `master-input:${digest}`, columnI: null },
    bindingId: null, shopifyProductId: null, shopifyVariantIds: [], variants: [], observations: [], dispatches: [],
    mockupifyCorrelationId: null, productEvidenceDigest: null, lastVerifiedAt: null, lastError: null,
    requiredNextAction: 'Fixture', operatorApprovalRequired: true, state: 'AWAITING_EXPORT', issues: [],
    exportAssessment: 'NO_MATCH_IN_COMPLETE_SCAN',
  };
  return { item, row, digest };
}

function fake(files: ReturnType<typeof asset>[], hooks: {
  onStat?: (raw: ReturnType<typeof asset>['raw'], count: number) => unknown;
  onMedia?: (file: ReturnType<typeof asset>) => Readable;
  onFolder?: (id: string) => object;
} = {}, folderIds = folders.map(folder => folder.id)) {
  const requests: URL[] = [];
  const counters = new Map<string, number>();
  const read: DriveRead = async (url, type) => {
    requests.push(url);
    assert.equal(url.origin, 'https://www.googleapis.com');
    const fileId = url.pathname.match(/^\/drive\/v3\/files\/([^/]+)$/)?.[1];
    if (url.pathname === '/drive/v3/files') {
      const folderId = /^'([^']+)' in parents/u.exec(url.searchParams.get('q') ?? '')?.[1];
      assert.ok(folderIds.includes(folderId!));
      const children = files.filter(file => file.raw.parents.includes(folderId!));
      // Exercise real cursor handling, even on very small catalogs.
      return url.searchParams.has('pageToken') ? { files: children.slice(1).map(file => file.raw) }
        : { files: children.slice(0, 1).map(file => file.raw), ...(children.length > 1 ? { nextPageToken: 'page-two' } : {}) };
    }
    assert.ok(fileId);
    if (folderIds.includes(fileId)) {
      return { id: fileId, name: fileId, mimeType: folderMime, trashed: false, ...hooks.onFolder?.(fileId) };
    }
    const file = files.find(file => file.raw.id === fileId)!;
    assert.ok(file);
    if (type === 'stream') {
      assert.equal(url.searchParams.get('alt'), 'media');
      return hooks.onMedia?.(file) ?? Readable.from([file.bytes]);
    }
    const count = (counters.get(fileId) ?? 0) + 1;
    counters.set(fileId, count);
    return hooks.onStat?.(file.raw, count) ?? file.raw;
  };
  return { read, requests };
}

function synthetic(files: ReturnType<typeof asset>[], pins: ReturnType<typeof pin>[], hooks?: Parameters<typeof fake>[1],
  assignments = [assignment()], configOverrides = {}) {
  const config = parseArtworkConfig({ ...baseConfig, approvedLinks: pins, ...configOverrides });
  const { read, requests } = fake(files, hooks, config.folders.map(folder => folder.id));
  const snapshot = { scan: { shopId: shop, run: 1, status: 'complete', finishedAt: now }, items: assignments.map(value => value.item),
    coverage: { ...emptyCoverage(), complete: true }, pending: [] };
  const phaseCInputs = new Map<string, PreparationEvidence>([[assignments[0]!.row.productSku!, {
    artworkSku: artSku, sheetArtworkName: 'Fixture Artwork', designerAttribution: attribution, artwork: null,
    supplierColors: [{ brand: 'Tultex', style: 'S105', code: '50', name: 'Black', mockupifyColorId: 11, evidence: 'Fixture supplier lookup' }],
    expectedShopifyTitle: null,
  }]]);
  const staged = new Map<string, Buffer>();
  const options = {
    snapshot, config, sources: new Map(assignments.map(value => [value.digest, [value.row]])),
    drive: googleDriveArtwork(config.folders, read), phaseCInputs, approvedTemplates: new Map([['Adult Tank Top', 10779], ['Youth Shirt', 10680]]),
    async stage(digest: string, bytes: Buffer) { staged.set(digest, bytes); return digest + '.png'; },
    async readStaged(name: string) { return staged.get(name.slice(0, -4))!; },
    clock: () => now,
  };
  return { options, staged, requests };
}

test('finds exact SKU metadata and exact filename tokens without approving names or longer SKUs', async () => {
  const original = asset('original', 'originals', 'Unnamed.png');
  const production = asset('render', 'adult', 'shirt-000123.png', png(), { properties: {} });
  const unrelated = asset('unrelated', 'adult', 'shirt-0001234.png', png(), { properties: {} });
  const filenameOnly = asset('name-only', 'youth', 'Fixture Artwork.png', png(), { properties: {} });
  const { options, requests, staged } = synthetic([original, production, unrelated, filenameOnly], []);
  const report = await discoverProductionArtwork(options);
  assert.equal(report.assignments[0]?.state, 'MISSING_PROVENANCE');
  assert.ok(report.candidates.some(candidate => candidate.reasons.includes('EXACT_ARTWORK_SKU_METADATA')));
  assert.ok(report.candidates.some(candidate => candidate.reasons.includes('EXACT_ARTWORK_SKU_TOKEN')));
  assert.deepEqual(report.candidates.find(candidate => candidate.file.id === 'name-only')?.reasons, ['EXACT_SOURCE_ARTWORK_NAME']);
  assert.ok(report.candidates.every(candidate => candidate.sha256 && candidate.verifiedAt && !candidate.linkVerified));
  assert.equal(report.manifest.assignments.length, 0);
  assert.equal(staged.size, 0);
  assert.equal(requests.some(url => url.pathname.endsWith('/unrelated')), false);
});

test('flags duplicate filenames and never selects between conflicting reviewed revisions', async () => {
  const first = asset('first', 'originals', 'Fixture Artwork.png');
  const second = asset('second', 'originals', first.raw.name, png(2, 2));
  const production = asset('render', 'adult');
  const { options } = synthetic([first, second, production], [pin(first), pin(second), pin(production)]);
  const report = await discoverProductionArtwork(options);
  assert.equal(report.assignments[0]?.state, 'CANDIDATE_REVIEW');
  assert.ok(report.assignments[0]?.issues.includes('DUPLICATE_FILENAME_ORIGINAL'));
  assert.ok(report.assignments[0]?.issues.includes('DUPLICATE_ARTWORK_SKU_ORIGINAL'));
  assert.ok(report.assignments[0]?.issues.includes('CONFLICTING_APPROVED_LINKS_ORIGINAL'));
  assert.equal(report.manifest.assignments.length, 0);
});

test('a reviewed pin does not select automatically while a duplicate candidate remains', async () => {
  const original = asset('original', 'originals');
  const duplicate = asset('duplicate', 'originals', original.raw.name);
  const production = asset('production', 'adult');
  const { options } = synthetic([original, duplicate, production], [pin(original), pin(production)]);
  const report = await discoverProductionArtwork(options);
  assert.equal(report.assignments[0]?.state, 'CANDIDATE_REVIEW');
  assert.equal(report.manifest.assignments.length, 0);
});

test('selects existing reviewed bytes in the exact Adult, Youth, Toddler and Infant folders', async () => {
  const original = asset('original', 'originals', 'Fixture Artwork.png');
  const variants = artworkVariations.map((variation, index) => asset('variant' + index, variation.toLowerCase(), artSku + '.png', png(index + 5, 3)));
  const assignments = artworkVariations.map((variation, index) => assignment(variation, 9 + index));
  const { options, staged, requests } = synthetic([original, ...variants], [pin(original), ...variants.map(file => pin(file))], {}, assignments);
  const report = await discoverProductionArtwork(options);
  assert.deepEqual(new Set(report.assignments.map(item => item.variation)), new Set(artworkVariations));
  assert.ok(report.assignments.every(item => item.state === 'VERIFIED_ARTWORK'));
  assert.equal(report.manifest.assignments.length, 1);
  assert.equal(report.manifest.assignments[0]?.productSku, assignments[0]?.row.productSku);
  assert.equal(report.manifest.assignments[0]?.artwork?.preparedSha256, sha(variants[0]!.bytes));
  assert.ok(report.assignments.find(item => item.variation === 'Toddler')?.issues.includes('MISSING_APPROVED_MOCKUPIFY_GARMENT'));
  assert.equal(staged.size, 5);
  assert.equal(requests.filter(url => url.searchParams.get('alt') === 'media').length, 5);
  assert.deepEqual(await discoverProductionArtwork(options), report);
});

test('keeps named color evidence in the managed draft only for the approved template', async () => {
  const original = asset('original', 'originals');
  const production = asset('production', 'adult', artSku + '.png', png(5));
  const selection = assignment('Adult', 9, artSku, 'Black');
  const { options } = synthetic([original, production], [pin(original), pin(production)], {}, [selection]);
  const input = options.phaseCInputs.get(selection.row.productSku!)!;
  input.supplierColors = [];
  input.namedColors = { templateId: 10779, colors: [{ name: 'Black', mockupifyColorId: 11, evidence: 'Fixture catalog' }] };
  const result = await discoverProductionArtwork(options);
  assert.deepEqual(result.manifest.assignments[0]?.namedColors, input.namedColors);
  input.namedColors = { ...input.namedColors, templateId: 10680 };
  const blocked = await discoverProductionArtwork(options);
  assert.equal(blocked.manifest.assignments.length, 0);
  assert.ok(blocked.assignments[0]?.issues.includes('MOCKUPIFY_NAMED_COLOR_TEMPLATE'));
});

test('reports missing original, production and attribution independently of supplier mappings', async () => {
  const { options } = synthetic([], [], {}, [assignment()], { attributions: [] });
  options.phaseCInputs.clear();
  const [entry] = (await discoverProductionArtwork(options)).assignments;
  assert.equal(entry?.state, 'MISSING_ORIGINAL');
  for (const issue of ['MISSING_ORIGINAL_ARTWORK', 'MISSING_PRODUCTION_ARTWORK', 'MISSING_DESIGNER_ATTRIBUTION', 'MISSING_SUPPLIER_COLOR_MAPPING']) {
    assert.ok(entry?.issues.includes(issue));
  }
});

test('rejects incorrect pins, conflicting attribution and changed versions during download', async () => {
  const original = asset('original', 'originals');
  const production = asset('render', 'adult');
  const wrongRevision = synthetic([original, production], [{ ...pin(original), revisionId: 'rev6' }, pin(production)]);
  assert.equal((await discoverProductionArtwork(wrongRevision.options)).assignments[0]?.state, 'CONFLICTING_REVISION');
  const changed = synthetic([original, production], [pin(original), pin(production)], {
    onStat: (raw, count) => raw.id === 'render' && count === 2 ? { ...raw, version: '8' } : raw,
  });
  const report = await discoverProductionArtwork(changed.options);
  assert.equal(report.assignments[0]?.state, 'CONFLICTING_REVISION');
  assert.equal(report.candidates.find(candidate => candidate.file.id === 'render')?.sha256, null);
  assert.equal(report.manifest.assignments.length, 0);
  const badAttribution = asset('variant', 'adult', artSku + '.png', png(), {
    appProperties: { designerAttribution: 'Different designer' },
  });
  const conflict = synthetic([original, badAttribution], [pin(original), pin(badAttribution)]);
  assert.equal((await discoverProductionArtwork(conflict.options)).assignments[0]?.state, 'CONFLICTING_ATTRIBUTION');
});

test('rejects malformed PNGs and interrupted media without staging those bytes', async () => {
  const original = asset('original', 'originals');
  const corrupt = png();
  corrupt[30] = corrupt[30]! ^ 1;
  assert.throws(() => inspectArtworkPng(corrupt), { code: 'ARTWORK_PNG_INVALID' });
  for (const [bytes, onMedia, code] of [
    [corrupt, undefined, 'ARTWORK_PNG_INVALID'],
    [png(), (file: ReturnType<typeof asset>) => file.raw.id === 'render' ? Readable.from([file.bytes.subarray(0, 24)]) : Readable.from([file.bytes]),
      'DRIVE_ARTWORK_DOWNLOAD_INTERRUPTED'],
  ] as const) {
    const production = asset('render', 'adult', artSku + '.png', bytes);
    const { options, staged } = synthetic([original, production], [pin(original), pin(production)], onMedia ? { onMedia } : {});
    const report = await discoverProductionArtwork(options);
    assert.ok(report.assignments[0]?.issues.includes(code));
    assert.equal(report.manifest.assignments.length, 0);
    assert.equal(report.candidates.find(candidate => candidate.file.id === 'render')?.stagedPath, null);
    if (code === 'ARTWORK_PNG_INVALID') assert.equal(staged.has(sha(production.bytes)), false);
  }
});

test('rejects unlisted files, unknown folders and shared-drive escapes before media reads', async () => {
  const { read, requests } = fake([]);
  const drive = googleDriveArtwork([{ id: 'originals', driveId: null }], read);
  await assert.rejects(drive.list('not-authorized'), { code: 'DRIVE_ARTWORK_UNAUTHORIZED_FOLDER' });
  await assert.rejects(drive.stat('originals', 'unknown-file'), { code: 'DRIVE_ARTWORK_UNAUTHORIZED_FILE' });
  assert.equal(requests.length, 0);
  const foreign = fake([], { onFolder: () => ({ driveId: 'outsideDrive' }) });
  await assert.rejects(googleDriveArtwork([{ id: 'originals', driveId: 'expectedDrive' }], foreign.read).list('originals'),
    { code: 'DRIVE_ARTWORK_UNAUTHORIZED_FOLDER' });
  assert.equal(foreign.requests.length, 1);
  assert.throws(() => parseArtworkConfig({ ...baseConfig, approvedLinks: [pin(asset('outside', 'foreign'))] }),
    { code: 'ARTWORK_CONFIGURATION' });
  const escaped = asset('render', 'adult');
  const outside = fake([escaped], { onStat: raw => ({ ...raw, parents: ['outside'] }) });
  const limited = googleDriveArtwork([{ id: 'adult', driveId: null }], outside.read);
  await limited.list('adult');
  await assert.rejects(limited.stat('adult', 'render'), { code: 'DRIVE_ARTWORK_UNAUTHORIZED_FILE' });
  assert.equal(outside.requests.some(url => url.searchParams.has('alt')), false);
});

test('accepts reviewed shared-drive files without personal owners and scopes their listing to that drive', async () => {
  const original = asset('original', 'originals');
  const production = asset('render', 'adult', artSku + '.png', png(5), { driveId: 'fixture-drive', owners: [] });
  const { options, requests } = synthetic([original, production], [pin(original), { ...pin(production), ownerEmail: null }], {
    onFolder: id => id === 'adult' ? { driveId: 'fixture-drive' } : {},
  }, [assignment()], { folders: folders.map(folder => folder.id === 'adult' ? { ...folder, driveId: 'fixture-drive' } : folder) });
  const report = await discoverProductionArtwork(options);
  assert.equal(report.manifest.assignments.length, 1);
  assert.ok(report.candidates.some(candidate => candidate.file.driveId === 'fixture-drive' && candidate.linkVerified));
  const query = requests.find(url => url.searchParams.get('q')?.startsWith("'adult'"));
  assert.equal(query?.searchParams.get('corpora'), 'drive');
  assert.equal(query?.searchParams.get('driveId'), 'fixture-drive');
});

test('skips completed production assignments entirely', async () => {
  const done = assignment();
  done.item.state = 'COMPLETED';
  const { options, requests } = synthetic([], [], {}, [done]);
  const report = await discoverProductionArtwork(options);
  assert.equal(report.skippedAssignments, 1);
  assert.equal(report.assignments.length, 0);
  assert.equal(requests.length, 0);
});

function local(t: TestContext) {
  const temp = mkdtempSync(join(tmpdir(), 'tees4-artwork-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  return temp;
}

test('CLI writes a Phase C compatible draft, preserves the queue, and reads concise local status', async t => {
  const temp = local(t);
  const path = join(temp, 'queue.sqlite');
  const configPath = join(temp, 'config.json');
  const inputPath = join(temp, 'input.json');
  const output = join(temp, 'reports');
  const { item, row } = assignment();
  const original = asset('original', 'originals');
  const production = asset('render', 'adult', artSku + '.png', png(8, 3));
  writeFileSync(configPath, JSON.stringify({ ...baseConfig, approvedLinks: [pin(original), pin(production)] }));
  writeFileSync(inputPath, JSON.stringify({ schemaVersion: 1, assignments: [{
    productSku: row.productSku, artworkSku: artSku, sheetArtworkName: row.sheetArtworkName, designerAttribution: attribution,
    supplierColors: [{ brand: 'Tultex', style: 'S105', code: '50', name: 'Black', mockupifyColorId: 11, evidence: 'Fixture catalog evidence' }],
  }] }));
  const seed = new ProductionQueue(path);
  const run = seed.begin(shop);
  seed.captureSource(run, new Map([[row.productSku, [row]]]), now);
  seed.publish(run, [item], now, { ...emptyCoverage(), complete: true });
  seed.close();
  const before = readFileSync(path);
  const queue = new ProductionQueue(path, true);
  try {
    const { read, requests } = fake([original, production]);
    const args = { config: configPath, evidence: inputPath, output };
    const create = (folders: Parameters<typeof googleDriveArtwork>[0]) => googleDriveArtwork(folders, read);
    const report = await runArtworkCommand('production-artwork-discover', args, {}, queue, () => now, create);
    assert.equal(report.status, 'complete');
    assert.equal(report.executionAuthorized, false);
    assert.equal(report.totals?.draftManifestAssignments, 1);
    const prepared = readPreparationEvidence(report.manifestPath!).get(row.productSku!)!;
    assert.deepEqual(await verifyPreparationArtwork(prepared.artwork!), production.bytes);
    assert.equal(currentDrivePreparation(prepared, artworkSnapshotDigest(queue.snapshot())), true);
    assert.equal(currentDrivePreparation(prepared, 'different-queue'), false);
    assert.deepEqual(prepared.driveArtwork?.provenance.production, {
      fileId: 'render', folderId: 'adult', driveId: null, version: '7', revisionId: 'rev7', sha256: sha(production.bytes),
      owners: [{ email: owner, name: 'Fixture' }], evidence: 'Existing fixture source review', approvedBy: 'Fixture owner',
    });
    const second = await runArtworkCommand('production-artwork-discover', args, {}, queue, () => now, create);
    assert.equal(readFileSync(report.manifestPath!, 'utf8'), readFileSync(second.manifestPath!, 'utf8'));
    assert.throws(() => readPreparationEvidence(report.manifestPath!), { code: 'PREPARATION_DRIVE_EVIDENCE_STALE' });
    const previousCalls = requests.length;
    const status = await runArtworkCommand('production-artwork-status', { output }, {}, queue, () => now);
    assert.equal(status.status, 'complete');
    assert.equal(status.manifestPath, second.manifestPath);
    assert.equal('details' in status, false);
    const stale = await runArtworkCommand('production-artwork-status', { output }, {}, undefined, () => now);
    assert.equal(stale.status, 'stale');
    assert.equal(stale.manifestPath, null);
    const latestEvidence = readPreparationEvidence(second.manifestPath!).get(row.productSku!)!;
    const stagedFile = latestEvidence.artwork!.preparedPath;
    const outside = join(temp, 'outside.png');
    writeFileSync(outside, production.bytes);
    rmSync(stagedFile);
    const outsideDirectory = join(temp, 'outside-artwork');
    mkdirSync(outsideDirectory);
    symlinkSync(outsideDirectory, stagedFile, 'junction');
    assert.equal(currentDrivePreparation(latestEvidence, artworkSnapshotDigest(queue.snapshot())), false);
    rmSync(stagedFile);
    await t.test('rejects a staged PNG symlink even when its target has matching bytes', t => {
      try {
        symlinkSync(outside, stagedFile, 'file');
      } catch (error) {
        if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
        t.skip('Windows denied file-symlink creation. Enable Developer Mode or run with the symlink privilege.');
        return;
      }
      try {
        assert.equal(currentDrivePreparation(latestEvidence, artworkSnapshotDigest(queue.snapshot())), false);
      } finally {
        rmSync(stagedFile);
      }
    });
    writeFileSync(stagedFile, production.bytes);
    mkdirSync(join(output, `scan-${now + 1}-000000`));
    const interrupted = await runArtworkCommand('production-artwork-status', { output }, {}, queue, () => now);
    assert.equal(interrupted.status, 'interrupted');
    assert.equal(interrupted.manifestPath, null);
    assert.throws(() => readPreparationEvidence(second.manifestPath!), { code: 'PREPARATION_DRIVE_EVIDENCE_STALE' });
    assert.equal(requests.length, previousCalls);
    assert.deepEqual(readFileSync(path), before);
  } finally {
    queue.close();
  }
});

test('rejects traversal, symlinked ancestors, SQLite paths and declared backup overlap', async t => {
  const temp = local(t);
  const actual = join(temp, 'actual');
  const alias = join(temp, 'alias');
  mkdirSync(actual);
  symlinkSync(actual, alias, 'junction');
  const dbDir = join(temp, 'db');
  const backupDir = join(temp, 'safe-backups');
  mkdirSync(dbDir);
  mkdirSync(backupDir);
  const env = { TEES4_DATABASE: join(dbDir, 'worker.sqlite'), TEES4_PRODUCTION_QUEUE_DATABASE: join(dbDir, 'queue.sqlite'),
    TEES4_PRODUCTION_ARTWORK_BACKUP_DIRECTORIES: JSON.stringify([backupDir]) };
  const command = (output: string) => runArtworkCommand('production-artwork-status', { output }, env, undefined, () => now);
  for (const output of [join(alias, 'reports'), temp + '/actual/../other', dbDir, env.TEES4_DATABASE,
    env.TEES4_PRODUCTION_QUEUE_DATABASE + '-wal', backupDir, join(backupDir, 'artwork')]) {
    await assert.rejects(command(output), { code: 'ARTWORK_OUTPUT_DIRECTORY' });
  }
  const dedicated = join(temp, 'dedicated');
  assert.equal((await command(dedicated)).status, 'no_scan');
});

const mixedFolder = { id: 'unified', role: 'mixed', variations: [...artworkVariations], classificationRules: [
  { slot: 'Adult', nameSuffix: '-Adult' },
  { slot: 'Youth', dimensions: { width: 6, height: 3 } },
] };

test('resolves a mixed folder using reviewed links, metadata, filename suffixes and PNG dimensions with one download per file', async () => {
  const original = asset('original', 'unified', 'Fixture Artwork.png', png(), {
    properties: { artworkSku: artSku, artworkRole: 'original' },
  });
  const adult = asset('adult-file', 'unified', 'Fixture Artwork-Adult.png', png(5, 3), { properties: {} });
  const youth = asset('youth-file', 'unified', artSku + '-other.png', png(6, 3), { properties: {} });
  const toddler = asset('toddler-file', 'unified', artSku + '-small.png', png(7, 3), {
    appProperties: { artworkRole: 'production', artworkVariation: 'Toddler' },
  });
  const infant = asset('infant-file', 'unified', artSku + '-smallest.png', png(8, 3));
  const files = [original, adult, youth, toddler, infant];
  const assignments = artworkVariations.map((variation, index) => assignment(variation, 9 + index));
  const { options, requests } = synthetic(files, files.map((file, index) =>
    pin(file, 'unified', (['original', ...artworkVariations] as const)[index]!)), {}, assignments, { folders: [mixedFolder] });
  const report = await discoverProductionArtwork(options);
  assert.ok(report.assignments.every(item => item.state === 'VERIFIED_ARTWORK'));
  assert.equal(report.manifest.assignments.length, 1);
  assert.equal(report.manifest.assignments[0]?.driveProvenance.production.slot, 'Adult');
  const byId = new Map(report.candidates.map(candidate => [candidate.file.id, candidate]));
  assert.ok(byId.get(adult.raw.id)?.reasons.includes('EXACT_SOURCE_ARTWORK_NAME_WITH_SUFFIX'));
  const classified = [original, adult, youth, toddler, infant].map(file => byId.get(file.raw.id)!.classification);
  assert.deepEqual(classified.map(entry => entry.slot), ['original', ...artworkVariations]);
  assert.deepEqual(classified.map(entry => entry.signals.map(signal => signal.source)), [
    ['reviewed_link', 'drive_metadata'], ['reviewed_link', 'filename_suffix'], ['reviewed_link', 'verified_dimensions'],
    ['reviewed_link', 'drive_metadata'], ['reviewed_link'],
  ]);
  const media = requests.filter(url => url.searchParams.get('alt') === 'media');
  assert.equal(media.length, 5);
  assert.equal(new Set(media.map(url => url.pathname)).size, 5);
  assert.equal(requests.filter(url => url.pathname.endsWith('/unified')).length, 1);
});

test('a duplicate candidate in the mixed production slot blocks even a reviewed pin', async () => {
  const original = asset('original', 'unified');
  const production = asset('first', 'unified', artSku + '-Adult.png');
  const duplicate = asset('second', 'unified', production.raw.name);
  const { options, staged } = synthetic([original, production, duplicate],
    [pin(original, 'unified', 'original'), pin(production, 'unified', 'Adult')], {}, [assignment()], { folders: [mixedFolder] });
  const report = await discoverProductionArtwork(options);
  assert.equal(report.assignments[0]?.state, 'CANDIDATE_REVIEW');
  assert.ok(report.assignments[0]?.issues.includes('DUPLICATE_ARTWORK_SKU_PRODUCTION'));
  assert.equal(report.manifest.assignments.length, 0);
  assert.equal(report.candidates.find(candidate => candidate.file.id === 'second')?.linkVerified, false);
  assert.equal(staged.size, 1); // The two independently pinned files have identical bytes in this fixture.
});

test('holds conflicting or unresolved mixed variations for review even when the exact Artwork SKU is known', async () => {
  const original = asset('original', 'unified');
  const conflict = asset('conflict', 'unified', artSku + '-Adult.png', png(6, 3));
  const unknown = asset('unknown', 'unified', artSku + '-undocumented.png', png(9, 3), {
    properties: { artworkSku: artSku, artworkRole: 'production' },
    imageMediaMetadata: { width: 9, height: 3 },
  });
  const { options } = synthetic([original, conflict, unknown], [pin(original, 'unified', 'original'), pin(conflict, 'unified', 'Adult')],
    {}, [assignment()], { folders: [mixedFolder] });
  const report = await discoverProductionArtwork(options);
  assert.deepEqual(report.assignments[0]?.ambiguousCandidates, ['conflict', 'unknown']);
  assert.equal(report.assignments[0]?.state, 'CANDIDATE_REVIEW');
  assert.ok(report.assignments[0]?.issues.includes('ARTWORK_VARIATION_CONFLICT'));
  assert.ok(report.assignments[0]?.issues.includes('ARTWORK_VARIATION_UNRESOLVED'));
  assert.ok(!report.assignments[0]?.issues.includes('MISSING_PRODUCTION_ARTWORK'));
  assert.equal(report.manifest.assignments.length, 0);
  assert.equal(report.candidates.find(candidate => candidate.file.id === 'conflict')?.linkVerified, false);
});

test('a revised mixed-folder sibling cannot be excluded as a competing variation', async () => {
  const original = asset('original', 'unified');
  const adult = asset('adult-file', 'unified', artSku + '-Adult.png');
  const sibling = asset('youth-file', 'unified', artSku + '-Youth.png', png(6, 3), {
    appProperties: { artworkVariation: 'Youth' },
  });
  const { options } = synthetic([original, adult, sibling], [pin(original, 'unified', 'original'), pin(adult, 'unified', 'Adult')], {
    onStat: (file, count) => file.id === sibling.raw.id && count === 2 ? { ...file, version: '8' } : file,
  }, [assignment()], { folders: [mixedFolder] });
  const report = await discoverProductionArtwork(options);
  assert.equal(report.assignments[0]?.state, 'CONFLICTING_REVISION');
  assert.deepEqual(report.assignments[0]?.ambiguousCandidates, ['youth-file']);
  assert.equal(report.manifest.assignments.length, 0);
});

test('agreeing filename and pixel rules classify a candidate without establishing a reviewed link', async () => {
  const original = asset('original', 'unified');
  const adult = asset('adult-file', 'unified', artSku + '-Adult.png', png(5, 3));
  const { options, staged } = synthetic([original, adult], [pin(original, 'unified', 'original')], {}, [assignment()], {
    folders: [{ ...mixedFolder, classificationRules: [...mixedFolder.classificationRules,
      { slot: 'Adult', dimensions: { width: 5, height: 3 } }] }],
  });
  const report = await discoverProductionArtwork(options);
  const candidate = report.candidates.find(item => item.file.id === 'adult-file');
  assert.equal(candidate?.classification.slot, 'Adult');
  assert.equal(candidate?.sha256, sha(adult.bytes));
  assert.equal(candidate?.linkVerified, false);
  assert.equal(staged.has(sha(adult.bytes)), false);
  assert.equal(report.assignments[0]?.state, 'MISSING_PROVENANCE');
  assert.equal(report.manifest.assignments.length, 0);
});

test('deduplicates an unchanged file ID across pages and fails closed on contradictory repeated metadata', async () => {
  const original = asset('original', 'unified');
  const production = asset('render', 'unified', artSku + '-Adult.png');
  const pins = [pin(original, 'unified', 'original'), pin(production, 'unified', 'Adult')];
  const config = { folders: [mixedFolder] };
  const repeated = synthetic([original, production, original], pins, {}, [assignment()], config);
  const result = await discoverProductionArtwork(repeated.options);
  assert.equal(result.candidates.length, 2);
  assert.equal(result.manifest.assignments.length, 1);
  assert.equal(repeated.requests.filter(url => url.searchParams.get('alt') === 'media').length, 2);

  const changed = { ...original, raw: { ...original.raw, version: '8' } };
  const inconsistent = synthetic([original, production, changed], pins, {}, [assignment()], config);
  await assert.rejects(discoverProductionArtwork(inconsistent.options), { code: 'DRIVE_ARTWORK_FILE_CONFLICT' });
  assert.equal(inconsistent.requests.filter(url => url.searchParams.get('alt') === 'media').length, 0);
});

test('keeps legacy folder slots and requires explicit allowed slots on reviewed links for mixed folders', () => {
  const original = pin(asset('original', 'originals'));
  assert.equal(parseArtworkConfig({ ...baseConfig, approvedLinks: [original] }).approvedLinks[0]?.slot, 'original');
  const mixed = pin(asset('original', 'unified'));
  for (const approvedLinks of [[mixed], [{ ...mixed, slot: 'Youth' }]]) {
    assert.throws(() => parseArtworkConfig({ ...baseConfig, folders: [{ ...mixedFolder, variations: ['Adult'], classificationRules: [] }],
      approvedLinks }), { code: 'ARTWORK_CONFIGURATION' });
  }
  assert.throws(() => parseArtworkConfig({ ...baseConfig, folders: [mixedFolder, { id: mixedFolder.id, role: 'original' }] }),
    { code: 'ARTWORK_CONFIGURATION' });
});

const automaticProduction = {
  sourceFolderId: 'source-shared', destinationFolderId: 'finished-shared', sharedDriveId: 'shared-drive',
  filenameTemplate: '{ArtworkSKU}-{Variation}.png',
  namingApproval: { filenameTemplate: '{ArtworkSKU}-{Variation}.png', approvedBy: 'Fixture owner', evidence: 'Fixture name review' },
};
const shared = { driveId: automaticProduction.sharedDriveId };
const sharedHooks = { onFolder: () => shared };
const automaticConfig = { folders: [], automaticProduction };
const sharedSource = (bytes: Buffer, extra = {}) => asset('source-file', automaticProduction.sourceFolderId, 'Fixture Artwork.png', bytes, { ...shared, ...extra });
const sharedFinished = (id: string, name: string, bytes: Buffer, extra = {}) => asset(id, automaticProduction.destinationFolderId, name, bytes, { ...shared, ...extra });

async function transparentOriginal() {
  return sharp({ create: { width: 3501, height: 307, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: { create: { width: 101, height: 101, channels: 4, background: '#cc3355' } }, left: 1700, top: 103 }])
    .png().toBuffer();
}

function localArtworkFixture(t: TestContext, bytes: Buffer) {
  const root = mkdtempSync(join(tmpdir(), 'tees4-local-artwork-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const original = sharedSource(bytes);
  const configPath = join(root, 'config.json');
  const config = { ...baseConfig, ...automaticConfig, approvedLinks: [pin(original)] };
  const output = join(root, 'new-review');
  writeFileSync(configPath, JSON.stringify(config));
  const { row, digest } = assignment('Adult', 2);
  const values = { output, config: configPath, row: '2', 'product-sku': row.productSku, 'artwork-sku': artSku,
    'file-id': original.raw.id, 'source-name': original.raw.name, attribution, variation: 'Adult' };
  const provider = fake([original], sharedHooks, [automaticProduction.sourceFolderId]);
  const createDrive = (authorized: Parameters<typeof googleDriveArtwork>[0]) => googleDriveArtwork(authorized, provider.read);
  return { original, config, configPath, output, row, digest, values, provider, createDrive };
}

test('writes one independently verified local PNG without a queue, destination plan or overwrite', async t => {
  const { original, values, row, digest, output, provider, createDrive } = localArtworkFixture(t, await transparentOriginal());
  let reads = 0;
  const readRow = async () => { reads++; return [row]; };
  const result = await runLocalArtworkReview(values, {}, readRow, () => now, createDrive);
  assert.equal(reads, 2);
  assert.equal(result.mode, 'local_artwork_review');
  assert.equal(result.executionAuthorized, false);
  assert.equal(result.sourceDigest, digest);
  assert.equal(result.original.revisionId, original.raw.headRevisionId);
  assert.equal(result.original.sha256, sha(original.bytes));
  assert.equal(result.attribution?.value, attribution);
  const pngPath = join(output, `${artSku}-Adult.png`);
  assert.equal(result.pngPath, pngPath);
  const bytes = readFileSync(pngPath);
  assert.equal(sha(bytes), result.generated.sha256);
  assert.deepEqual(inspectArtworkPng(bytes, { staticOnly: true, expectedDpi: 300 }), { width: 3300, height: Math.round(307 * 3300 / 3501) });
  assert.equal((await sharp(bytes).raw().toBuffer())[3], 0);
  assert.deepEqual(readdirSync(output).sort(), [`${artSku}-Adult.png`, 'local-artwork-review.json']);
  assert.deepEqual(provider.requests.filter(url => url.searchParams.get('alt') === 'media').map(url => url.pathname),
    [`/drive/v3/files/${original.raw.id}`]);
  await assert.rejects(runLocalArtworkReview(values, {}, readRow, () => now, createDrive), { code: 'ARTWORK_OUTPUT_DIRECTORY' });
  assert.deepEqual(readFileSync(pngPath), bytes);
  // This route validates its own arguments without requiring or opening a queue.
  await assert.rejects(runProductionCommand('production-artwork-review', [], {}, {}), { code: 'CLI_USAGE' });
});

test('holds the local file on conflicting or changing live row and Drive evidence', async t => {
  const { original, config, configPath, values, row, output, provider, createDrive } = localArtworkFixture(t, png(3400, 15));
  for (const invalid of [
    [{ ...row, artworkSku: 'wrong' }],
    [{ ...row, garment: 'Youth Shirt' }],
    [{ ...row, sheetArtworkName: null }],
    [{ ...row, sheetArtworkName: '   ' }],
    [{ ...row, description: attribution + 'x' }],
    [{ ...row, sourceRow: 3 }],
    [row, { ...row, sourceRow: 3 }],
  ]) {
    await assert.rejects(runLocalArtworkReview(values, {}, async () => invalid, () => now, createDrive),
      { code: 'ARTWORK_LOCAL_SOURCE_UNVERIFIED' });
  }
  assert.equal(provider.requests.length, 0);
  let reads = 0;
  await assert.rejects(runLocalArtworkReview(values, {}, async () => [
    reads++ ? { ...row, sheetArtworkName: 'Edited during review' } : row,
  ], () => now, createDrive), { code: 'PRODUCTION_SOURCE_CHANGED' });
  for (const [changed, code] of [
    [{ revisionId: null }, 'ARTWORK_LOCAL_PIN_UNVERIFIED'],
    [{ revisionId: 'different' }, 'ARTWORK_APPROVED_REVISION_MISMATCH'],
    [{ sha256: '0'.repeat(64) }, 'ARTWORK_APPROVED_CHECKSUM_MISMATCH'],
  ] as const) {
    writeFileSync(configPath, JSON.stringify({ ...config, approvedLinks: [{ ...pin(original), ...changed }] }));
    await assert.rejects(runLocalArtworkReview(values, {}, async () => [row], () => now, createDrive), { code });
  }
  assert.equal(existsSync(output), false);
});

test('records a create-only visual approval and revalidates the exact PNG, report, original and assignment', async t => {
  const { original, config, configPath, values, row, createDrive } = localArtworkFixture(t, png(3400, 15));
  const readSource = async () => [row];
  const review = await runLocalArtworkReview(values, {}, readSource, () => now, createDrive);
  const args = { report: review.reportPath, config: values.config, 'approved-by': 'Fixture owner', 'approved-on': '2026-01-02',
    'worker-commit': 'ab'.repeat(20), sha256: review.generated.sha256 };
  const run = (record = false, options = args, read = readSource) => runLocalArtworkApproval(record, options, {}, read, () => now, createDrive);
  await assert.rejects(run(true, { ...args, sha256: '0'.repeat(64) }), { code: 'ARTWORK_VISUAL_APPROVAL_INVALID' });
  const receipt = await run(true);
  assert.equal(receipt.scope, 'visual_review_only');
  assert.equal(receipt.executionAuthorized, false);
  assert.equal(receipt.approval.workerCommit, args['worker-commit']);
  assert.equal(receipt.original.revisionId, original.raw.headRevisionId);
  assert.equal(receipt.reportSha256, sha(readFileSync(review.reportPath)));
  const receiptBytes = readFileSync(receipt.receiptPath);
  await assert.rejects(run(true), { code: 'ARTWORK_VISUAL_APPROVAL_EXISTS' });
  assert.deepEqual(await run(), receipt);
  assert.deepEqual(readFileSync(receipt.receiptPath), receiptBytes);
  for (const copy of [{ title: 'Revised title' }, { description: `New marketing copy\n${attribution}` }]) {
    const current = await run(false, args, async () => [{ ...row, ...copy }]);
    assert.equal(current.sourceVerification, 'artwork_identity');
    assert.equal(current.sourceDigest, receipt.sourceDigest);
    assert.notEqual(current.currentSourceDigest, current.sourceDigest);
  }
  await assert.rejects(run(false, args, async () => [{ ...row, description: 'Copy without the required affiliate credit' }]),
    { code: 'ARTWORK_LOCAL_SOURCE_UNVERIFIED' });
  writeFileSync(configPath, JSON.stringify({ ...config,
    approvedLinks: [{ ...config.approvedLinks[0], approvedBy: 'Changed approver' }] }));
  await assert.rejects(run(), { code: 'ARTWORK_VISUAL_APPROVAL_INVALID' });
  writeFileSync(configPath, JSON.stringify(config));

  const pngBytes = readFileSync(review.pngPath);
  writeFileSync(review.pngPath, Buffer.concat([pngBytes, Buffer.from([0])]));
  await assert.rejects(run(), { code: 'ARTWORK_VISUAL_APPROVAL_INVALID' });
  writeFileSync(review.pngPath, pngBytes);
  const reportBytes = readFileSync(review.reportPath);
  writeFileSync(review.reportPath, Buffer.concat([reportBytes, Buffer.from('\n')]));
  await assert.rejects(run(), { code: 'ARTWORK_VISUAL_APPROVAL_INVALID' });
  writeFileSync(review.reportPath, reportBytes);
  await assert.rejects(run(false, args, async () => [{ ...row, rawColors: 'changed' }]), { code: 'ARTWORK_VISUAL_APPROVAL_INVALID' });
  const revision = original.raw.headRevisionId;
  original.raw.headRevisionId = 'changed';
  await assert.rejects(run(), { code: 'ARTWORK_APPROVED_REVISION_MISMATCH' });
  original.raw.headRevisionId = revision;
  assert.deepEqual(await run(), receipt);
});

test('rechecks every Drive byte and preserves visual approval across a strictly newer pinned metadata version', async t => {
  const { original, config, configPath, values, output, row, provider, createDrive } = localArtworkFixture(t, png(3400, 15));
  const read = async () => [row];
  const review = await runLocalArtworkReview(values, {}, read, () => now, createDrive);
  const receipt = await runLocalArtworkApproval(true, { ...values, report: review.reportPath, 'approved-by': 'Fixture owner',
    'approved-on': '2026-01-02', 'worker-commit': 'ab'.repeat(20), sha256: review.generated.sha256 }, {}, read, () => now, createDrive);
  const currentConfig = join(output, '..', 'updated-config.json');
  const preserved = [configPath, review.reportPath, receipt.receiptPath, review.pngPath];
  const snapshots = preserved.map(path => readFileSync(path));
  const run = (path = currentConfig, source = read) => runLocalArtworkApproval(false,
    { config: path, report: review.reportPath }, {}, source, () => now, createDrive);
  const priorVersion = original.raw.version;
  original.raw.version = String(Number(priorVersion) + 1);
  const currentPin = { ...config.approvedLinks[0]!, version: original.raw.version };
  const proposed = { ...config, approvedLinks: [currentPin] };
  writeFileSync(currentConfig, JSON.stringify(proposed));
  await assert.rejects(run(configPath), { code: 'ARTWORK_APPROVED_REVISION_MISMATCH' });
  const mediaReads = () => provider.requests.filter(url => url.searchParams.get('alt') === 'media').length;
  const count = mediaReads();
  const verified = await run();
  assert.equal(mediaReads(), count + 1);
  assert.equal(verified.original.version, priorVersion);
  assert.equal(verified.driveVersionVerification?.kind, 'metadata_only');
  assert.equal(verified.driveVersionVerification?.verifiedVersion, original.raw.version);
  assert.equal(verified.driveVersionVerification?.revisionId, original.raw.headRevisionId);
  assert.equal(verified.driveVersionVerification?.sha256, sha(original.bytes));
  assert.equal(verified.driveVersionVerification?.reportSha256, receipt.reportSha256);
  assert.deepEqual(preserved.map(path => readFileSync(path)), snapshots);

  const before = { ...original.raw };
  const oldBytes = original.bytes;
  original.bytes = png(3400, 16);
  original.raw.size = String(original.bytes.length);
  await assert.rejects(run(), { code: 'ARTWORK_APPROVED_CHECKSUM_MISMATCH' });
  original.bytes = oldBytes;
  Object.assign(original.raw, before);
  original.raw.headRevisionId = 'another-revision';
  writeFileSync(currentConfig, JSON.stringify({ ...proposed, approvedLinks: [{ ...currentPin, revisionId: original.raw.headRevisionId }] }));
  await assert.rejects(run(), { code: 'ARTWORK_VISUAL_APPROVAL_INVALID' });
  Object.assign(original.raw, before);
  writeFileSync(currentConfig, JSON.stringify(proposed));
  original.raw.name = 'Different original.png';
  await assert.rejects(run(), { code: 'ARTWORK_LOCAL_ORIGINAL_UNVERIFIED' });
  Object.assign(original.raw, before);
  original.raw.parents = ['different-folder'];
  await assert.rejects(run(), { code: 'ARTWORK_LOCAL_ORIGINAL_UNVERIFIED' });
  Object.assign(original.raw, before);
  original.raw.owners = [{ emailAddress: 'other-owner@example.invalid', displayName: 'Other owner' }];
  await assert.rejects(run(), { code: 'ARTWORK_OWNERSHIP_UNVERIFIED' });
  Object.assign(original.raw, before);
  original.raw.properties = { artworkSku: artSku, designerAttribution: 'Different attribution' };
  await assert.rejects(run(), { code: 'ARTWORK_LOCAL_METADATA_CONFLICT' });
  Object.assign(original.raw, before);
  await assert.rejects(run(currentConfig, async () => [{ ...row, tags: 'changed' }]), { code: 'ARTWORK_VISUAL_APPROVAL_INVALID' });
  writeFileSync(currentConfig, JSON.stringify({ ...proposed, approvedLinks: [{ ...currentPin, evidence: 'Changed approved pin evidence' }] }));
  await assert.rejects(run(), { code: 'ARTWORK_VISUAL_APPROVAL_INVALID' });
  assert.deepEqual(preserved.map(path => readFileSync(path)), snapshots);
});

test('proposes only the verified metadata version without replacing an approval or producing artwork', async t => {
  const fixture = localArtworkFixture(t, png(3400, 15));
  const { original, configPath, values, output, row, createDrive } = fixture;
  const { automaticProduction: _automatic, ...prior } = fixture.config;
  const config = { ...prior, folders: [{ id: automaticProduction.sourceFolderId, driveId: automaticProduction.sharedDriveId,
    role: 'mixed', variations: ['Adult'] }], approvedLinks: prior.approvedLinks.map(link => ({ ...link, slot: 'original' })) };
  writeFileSync(configPath, JSON.stringify(config));
  const read = async () => [row];
  const review = await runLocalArtworkReview(values, {}, read, () => now, createDrive);
  const receipt = await runLocalArtworkApproval(true, { ...values, report: review.reportPath, 'approved-by': 'Fixture owner',
    'approved-on': '2026-01-02', 'worker-commit': 'ab'.repeat(20), sha256: review.generated.sha256 }, {}, read, () => now, createDrive);
  const retained = [configPath, review.reportPath, receipt.receiptPath, review.pngPath];
  const snapshots = retained.map(path => readFileSync(path));
  const proposalPath = join(output, '..', 'proposed-config.json');
  const beforeVersion = original.raw.version;
  const current = String(Number(beforeVersion) + 1);
  const args = { report: review.reportPath, config: configPath, output: proposalPath, 'observed-version': current };
  const propose = () => proposeArtworkDriveVersion(args, {}, read, () => now, createDrive);
  await assert.rejects(propose(), { code: 'ARTWORK_APPROVED_REVISION_MISMATCH' });
  assert.equal(existsSync(proposalPath), false);

  original.raw.version = current;
  const before = { ...original.raw };
  const sourceBytes = original.bytes;
  original.bytes = png(3400, 16);
  original.raw.size = String(original.bytes.length);
  await assert.rejects(propose(), { code: 'ARTWORK_APPROVED_CHECKSUM_MISMATCH' });
  original.bytes = sourceBytes;
  Object.assign(original.raw, before);
  original.raw.headRevisionId = 'changed-head';
  await assert.rejects(propose(), { code: 'ARTWORK_APPROVED_REVISION_MISMATCH' });
  Object.assign(original.raw, before);
  const contraryClassification = { artworkRole: 'production', artworkVariation: 'Adult' };
  original.raw.properties = { ...original.raw.properties, ...contraryClassification };
  await assert.rejects(propose(), { code: 'ARTWORK_LOCAL_METADATA_CONFLICT' });
  assert.equal(existsSync(proposalPath), false);
  Object.assign(original.raw, before);

  const result = await propose();
  assert.equal(result.status, 'awaiting_owner_review');
  assert.equal(result.executionAuthorized, false);
  assert.equal(result.original.sha256, sha(sourceBytes));
  assert.equal(result.driveVersionVerification.reviewedVersion, beforeVersion);
  assert.equal(result.driveVersionVerification.verifiedVersion, current);
  assert.deepEqual(JSON.parse(readFileSync(proposalPath, 'utf8')),
    { ...config, approvedLinks: [{ ...config.approvedLinks[0], version: current }] });
  await assert.rejects(propose(), { code: 'ARTWORK_VERSION_PROPOSAL_OUTPUT' });
  assert.deepEqual(retained.map(path => readFileSync(path)), snapshots);
  assert.deepEqual(readdirSync(output).sort(), [`${artSku}-Adult.png`, 'local-artwork-approval.json', 'local-artwork-review.json']);
});

test('reviews a pinned mixed-folder original whose Drive filename differs from the live artwork name', async t => {
  const square = await sharp({ create: { width: 4000, height: 4000, channels: 4,
    background: { r: 40, g: 90, b: 120, alpha: 0.5 } } }).png().toBuffer();
  const { original, output, row, values, configPath } = localArtworkFixture(t, square);
  const folder = { ...mixedFolder, ...shared };
  original.raw.parents = [folder.id];
  original.raw.name = '33.png';
  values['source-name'] = original.raw.name;
  const originalPin = pin(original, folder.id, 'original');
  const adult = asset('existing-adult', folder.id, 'Fixture Artwork-Adult.png', png(), shared);
  const production = asset('existing-production', folder.id, `${artSku}-finished.png`, png(), {
    ...shared, properties: { artworkSku: artSku, artworkRole: 'production' },
  });
  const unclassified = asset('unclassified', folder.id, `${artSku}-unclassified.png`, png(), shared);
  const competingName = asset('competing-name', folder.id, 'Fixture Artwork.png', png(), { ...shared, properties: {} });
  const competingFilename = asset('competing-filename', folder.id, '33.png', png(), { ...shared, properties: {} });
  const sibling = { ...row, sourceRow: 3, productSku: 'fixture-sibling' };
  const conflictingMetadata = { ...original, raw: { ...original.raw, properties: { ...original.raw.properties, artworkRole: 'production' } } };
  const config = { ...baseConfig, folders: [folder], approvedLinks: [originalPin] };
  const run = async (files: ReturnType<typeof asset>[], localConfig: unknown, rows = [row, sibling], request = values) => {
    writeFileSync(configPath, JSON.stringify(localConfig));
    const provider = fake(files, sharedHooks, [folder.id]);
    const result = await runLocalArtworkReview(request, {}, async () => rows, () => now,
      authorized => googleDriveArtwork(authorized, provider.read));
    assert.deepEqual(provider.requests.filter(url => url.searchParams.get('alt') === 'media').map(url => url.pathname),
      [`/drive/v3/files/${original.raw.id}`]);
    return result;
  };
  await assert.rejects(run([original], { ...config, approvedLinks: [pin(original, folder.id)] }), { code: 'ARTWORK_CONFIGURATION' });
  await assert.rejects(run([original], { ...config, approvedLinks: [{ ...originalPin, slot: 'Adult' }] }),
    { code: 'ARTWORK_LOCAL_PIN_UNVERIFIED' });
  await assert.rejects(run([original], { ...config, approvedLinks: [originalPin, originalPin] }), { code: 'ARTWORK_LOCAL_PIN_UNVERIFIED' });
  await assert.rejects(run([original, adult, unclassified], config), { code: 'ARTWORK_LOCAL_ORIGINAL_UNVERIFIED' });
  for (const competitor of [competingName, competingFilename]) {
    await assert.rejects(run([original, competitor], config), { code: 'ARTWORK_LOCAL_ORIGINAL_UNVERIFIED' });
  }
  await assert.rejects(run([original], config, [row, { ...sibling, sheetArtworkName: 'Conflicting name' }]),
    { code: 'CONFLICTING_SHEET_ARTWORK_NAMES' });
  await assert.rejects(run([original], config, [row], { ...values, 'source-name': row.sheetArtworkName! }),
    { code: 'ARTWORK_LOCAL_ORIGINAL_UNVERIFIED' });
  await assert.rejects(run([conflictingMetadata], config), { code: 'ARTWORK_LOCAL_METADATA_CONFLICT' });
  await assert.rejects(run([original], { ...config, folders: [{ ...folder, classificationRules: [
    { slot: 'Adult', dimensions: { width: 4000, height: 4000 } },
  ] }] }), { code: 'ARTWORK_VARIATION_CONFLICT' });
  assert.equal(existsSync(output), false);

  const result = await run([original, adult, production], config);
  assert.equal(result.sourceDigest, mockupifyDigest([masterInput, [row]]));
  assert.equal(result.original.slot, 'original');
  assert.equal(result.original.name, '33.png');
  assert.equal(result.original.sha256, originalPin.sha256);
  assert.equal(result.generated.upscaled, false);
  const pngBytes = readFileSync(result.pngPath);
  assert.deepEqual(inspectArtworkPng(pngBytes, { staticOnly: true, expectedDpi: 300 }), { width: 3300, height: 3300 });
  assert.equal((await sharp(pngBytes).metadata()).hasAlpha, true);
  assert.deepEqual(readdirSync(output).sort(), [`${artSku}-Adult.png`, 'local-artwork-review.json']);
});

test('generates and validates four 300 DPI PNGs with rounded proportional heights and transparent pixels', async () => {
  const source = await transparentOriginal();
  const sourceSha = sha(source);
  for (const [size, width] of [['Adult', 3300], ['Youth', 2700], ['Toddler', 1800], ['Infant', 1200]] as const) {
    const resized = await resizeProductionArtwork(source, size, false);
    const height = Math.round(307 * width / 3501);
    assert.deepEqual(inspectArtworkPng(resized.bytes, { staticOnly: true, expectedDpi: 300 }), { width, height });
    assert.equal(resized.sha256, sha(resized.bytes));
    assert.equal(resized.upscaled, false);
    const { data, info } = await sharp(resized.bytes).raw().toBuffer({ resolveWithObject: true });
    assert.equal(info.channels, 4);
    assert.equal(data[3], 0);
    const center = 4 * (Math.floor(height / 2) * width + Math.floor(width / 2));
    assert.equal(data[center + 3], 255);
    assert.equal(data[center], 0xcc);
  }
  assert.equal(sha(source), sourceSha);
});

test('rejects invalid PNGs and requires revision-bound variation-specific approval before upscaling', async () => {
  await assert.rejects(resizeProductionArtwork(Buffer.from('not a PNG'), 'Infant', false), { code: 'ARTWORK_PNG_INVALID' });
  const original = sharedSource(png(1250, 21));
  const approved = { ...pin(original), upscaleApproval: { approvedBy: 'Fixture owner', evidence: 'Reviewed exact low-resolution original', variations: ['Toddler'] } };
  const assignments = artworkVariations.map((variation, index) => assignment(variation, 9 + index));
  const { options } = synthetic([original], [approved], sharedHooks, assignments, automaticConfig);
  const { automaticProduction: report } = await discoverProductionArtwork(options);
  assert.ok(report);
  const resultFor = (variation: typeof artworkVariations[number]) => report.results.find(result => result.variation === variation);
  assert.deepEqual(artworkVariations.map(variation => [variation, resultFor(variation)?.generated?.upscaled ?? null, resultFor(variation)?.issues]), [
    ['Adult', null, ['ARTWORK_UPSCALE_APPROVAL_REQUIRED']], ['Youth', null, ['ARTWORK_UPSCALE_APPROVAL_REQUIRED']],
    ['Toddler', true, []], ['Infant', false, []],
  ]);
  assert.equal(resultFor('Toddler')?.upscaleApproval?.evidence, approved.upscaleApproval.evidence);
});

test('requires a pinned source, exact verified sheet SKU and attribution before generation', async () => {
  const original = sharedSource(png(3400, 15));
  const cases = [
    synthetic([original], [], sharedHooks, [assignment()], automaticConfig),
    synthetic([original], [{ ...pin(original), artworkSku: 'other-sku' }], sharedHooks, [assignment()], automaticConfig),
    synthetic([original], [{ ...pin(original), version: '8' }], sharedHooks, [assignment()], automaticConfig),
    synthetic([sharedSource(original.bytes, { properties: { artworkSku: 'other-sku' } })], [pin(original)], sharedHooks, [assignment()], automaticConfig),
    synthetic([sharedSource(original.bytes, { properties: { artworkRole: 'production' } })], [pin(original)], sharedHooks, [assignment()], automaticConfig),
    synthetic([sharedSource(Buffer.from('broken PNG'))], [pin(original)], sharedHooks, [assignment()], automaticConfig),
    synthetic([original], [pin(original)], sharedHooks, [assignment()], { ...automaticConfig, attributions: [] }),
    synthetic([], [pin(original)], sharedHooks, [assignment()], automaticConfig),
    synthetic([original], [pin(original)], sharedHooks, [assignment()], automaticConfig),
  ];
  cases.at(-1)!.options.sources.clear();
  for (const { options } of cases) {
    const report = await discoverProductionArtwork(options);
    assert.deepEqual(report.automaticProduction?.results, []);
    assert.deepEqual(report.manifest.assignments, []);
  }
});

test('holds unnamed policy, planned-name collisions, and existing finished entries without replacing them', async () => {
  const original = sharedSource(png(3400, 15));
  const unapproved = synthetic([original], [pin(original)], sharedHooks, [assignment()], {
    ...automaticConfig, automaticProduction: { ...automaticProduction, namingApproval: null },
  });
  const preview = await discoverProductionArtwork(unapproved.options);
  assert.equal(preview.automaticProduction?.results.filter(result => result.generated).length, 1);
  assert.ok(preview.automaticProduction?.results.every(result => !result.uploadPlan && result.issues.includes('ARTWORK_NAMING_APPROVAL_REQUIRED')));
  assert.equal(preview.manifest.assignments.length, 0);

  const finished = sharedFinished('old-adult', artSku + '-Adult.png', png(3300, 15));
  const shortcut = sharedFinished('old-shortcut', artSku + '-adult.PNG', png(), { mimeType: 'application/vnd.google-apps.shortcut' });
  const existing = synthetic([original, finished, shortcut], [pin(original)], sharedHooks, [assignment()], automaticConfig);
  const collision = await discoverProductionArtwork(existing.options);
  const held = collision.automaticProduction?.results.find(result => result.variation === 'Adult');
  assert.deepEqual(held?.existingFileIds, ['old-adult', 'old-shortcut']);
  assert.ok(held?.issues.includes('ARTWORK_OUTPUT_NAME_DUPLICATE'));
  assert.equal(held?.uploadPlan, null);
  assert.equal(held?.generated, null);
  assert.equal(collision.manifest.assignments.length, 0);
  assert.equal(existing.requests.some(url => url.pathname.endsWith('/old-shortcut')), false);

  const reviewed = synthetic([original, finished], [pin(original), pin(finished, automaticProduction.destinationFolderId, 'Adult')],
    sharedHooks, [assignment()], automaticConfig);
  const reused = await discoverProductionArtwork(reviewed.options);
  assert.equal(reused.manifest.assignments[0]?.artwork?.preparedSha256, sha(finished.bytes));
  assert.equal(reused.automaticProduction?.results.find(result => result.variation === 'Adult')?.uploadPlan, null);

  const namedOriginal = sharedSource(original.bytes, { properties: { artworkSku: 'SKU' } });
  const planned = synthetic([namedOriginal], [{ ...pin(namedOriginal), artworkSku: 'SKU' }], sharedHooks,
    [assignment('Adult', 9, 'SKU'), assignment('Adult', 10, 'sku')], { ...automaticConfig,
      attributions: [{ artworkSku: 'SKU', value: attribution, evidence: 'Fixture attribution record' }] });
  const duplicate = await discoverProductionArtwork(planned.options);
  assert.equal(duplicate.automaticProduction?.results.length, 1);
  assert.ok(duplicate.automaticProduction?.results.every(result => !result.generated && result.issues.includes('ARTWORK_OUTPUT_NAME_DUPLICATE')));
});

test('scopes both folders to the configured shared drive and keeps upload execution disabled', async () => {
  const original = sharedSource(png(3400, 15));
  const { options, requests } = synthetic([original], [pin(original)], sharedHooks, [assignment()], automaticConfig);
  const report = await discoverProductionArtwork(options);
  const again = await discoverProductionArtwork(options);
  assert.deepEqual(again, report);
  assert.equal(report.automaticProduction?.results.filter(result => result.uploadPlan).length, 1);
  const plan = report.automaticProduction?.results[0]?.uploadPlan;
  assert.equal(plan?.status, 'UPLOAD_DISABLED');
  assert.equal(plan?.executionAuthorized, false);
  assert.equal(plan?.request.path, '/upload/drive/v3/files');
  assert.deepEqual(plan?.request.metadata.parents, [automaticProduction.destinationFolderId]);
  assert.equal(plan?.sourceSha256, sha(original.bytes));
  assert.equal(plan?.request.metadata.appProperties.outputSha256, report.automaticProduction?.results[0]?.generated?.sha256);
  assert.ok(requests.every(url => url.searchParams.get('supportsAllDrives') === 'true'));
  assert.ok(requests.filter(url => url.pathname === '/drive/v3/files').every(url =>
    url.searchParams.get('driveId') === shared.driveId && url.searchParams.get('corpora') === 'drive' &&
    url.searchParams.get('includeItemsFromAllDrives') === 'true'));
  assert.equal(requests.filter(url => url.searchParams.get('alt') === 'media').length, 2);
  assert.equal(requests.some(url => url.pathname.startsWith('/upload')), false);
  await assert.rejects(destinationArtworkUpload(automaticProduction.sourceFolderId, options.config.automaticProduction!.destination).upload(),
    { code: 'ARTWORK_UPLOAD_DISABLED' });

  const wrong = synthetic([original], [pin(original)], { onFolder: () => ({ driveId: 'wrong-drive' }) }, [assignment()], automaticConfig);
  await assert.rejects(discoverProductionArtwork(wrong.options), { code: 'DRIVE_ARTWORK_UNAUTHORIZED_FOLDER' });
  for (const conflict of [{ destinationFolderId: automaticProduction.sourceFolderId }, { filenameTemplate: '../{ArtworkSKU}-{Variation}.png' },
    { filenameTemplate: '{ArtworkSKU}.png' }, { filenameTemplate: '{Variation}_{ArtworkSKU}.png' }]) {
    assert.throws(() => parseArtworkConfig({ ...baseConfig, ...automaticConfig, automaticProduction: { ...automaticProduction, ...conflict } }),
      { code: 'ARTWORK_CONFIGURATION' });
  }
});

const youthSku = '000456';
const sharedAttributions = [...baseConfig.attributions, { artworkSku: youthSku, value: attribution, evidence: 'Fixture youth attribution record' }];

function sharedArtworkPilot(original = sharedSource(png(3400, 15), { properties: {} })) {
  const adult = assignment();
  const youth = assignment('Youth', 10, youthSku, '58');
  const adultPin = pin(original);
  const youthPin = { ...adultPin, artworkSku: youthSku, evidence: 'Independent fixture youth original approval' };
  const setup = (pins = [adultPin, youthPin], hooks = sharedHooks, attributions = sharedAttributions) => {
    const fixture = synthetic([original], pins, hooks, [adult, youth], { ...automaticConfig, attributions });
    fixture.options.phaseCInputs.set(youth.row.productSku!, {
      artworkSku: youthSku, sheetArtworkName: youth.row.sheetArtworkName!, designerAttribution: attribution, artwork: null,
      supplierColors: [{ brand: 'Tultex', style: '235', code: '58', name: 'Fixture Youth Color', mockupifyColorId: 27, evidence: 'Fixture youth supplier lookup' }],
      expectedShopifyTitle: null,
    });
    return fixture;
  };
  return { original, adult, youth, adultPin, youthPin, setup };
}

test('independently approved SKUs share one physical original and retain distinct filenames, approval and assignment evidence', async () => {
  const { original, adult, youth, adultPin, youthPin, setup } = sharedArtworkPilot();
  const { options, requests } = setup();
  const first = await discoverProductionArtwork(options);
  assert.equal(requests.filter(url => url.searchParams.get('alt') === 'media').length, 1);
  assert.equal(first.candidates.length, 2);
  assert.ok(first.candidates.every(candidate => candidate.linkVerified && candidate.sha256 === sha(original.bytes)));
  const outputs = first.automaticProduction!.results;
  assert.deepEqual(outputs.map(result => result.name), [`${artSku}-Adult.png`, `${youthSku}-Youth.png`]);
  assert.ok(outputs.every(result => result.generated && result.uploadPlan?.executionAuthorized === false));
  assert.equal(new Set(outputs.map(result => result.uploadPlan?.operationId)).size, 2);
  assert.notEqual(outputs[0]?.generated?.sha256, outputs[1]?.generated?.sha256);

  const rows = first.manifest.assignments;
  assert.deepEqual(rows.map(row => [row.productSku, row.artworkSku, row.driveProvenance.production.slot]), [
    [adult.row.productSku, artSku, 'Adult'], [youth.row.productSku, youthSku, 'Youth'],
  ]);
  assert.deepEqual(rows.map(row => row.driveProvenance.original.evidence), [adultPin.evidence, youthPin.evidence]);
  assert.deepEqual(rows.map(row => row.driveProvenance.attributionEvidence), sharedAttributions.map(entry => entry.evidence));
  assert.equal(rows[0]?.artwork?.originalPath, rows[1]?.artwork?.originalPath);
  assert.equal(rows[0]?.artwork?.preparedSha256, outputs[0]?.generated?.sha256);
  assert.equal(rows[1]?.artwork?.preparedSha256, outputs[1]?.generated?.sha256);
  assert.deepEqual(rows.map(row => row.supplierColors), [adult, youth].map(({ row }) => options.phaseCInputs.get(row.productSku!)!.supplierColors));
  assert.deepEqual(await discoverProductionArtwork(options), first);
});

test('a shared original grants no approval to another SKU and no supplier evidence crosses assignments', async () => {
  const { adult, youth, adultPin, setup } = sharedArtworkPilot();
  const one = await discoverProductionArtwork(setup([adultPin]).options);
  assert.deepEqual(one.manifest.assignments.map(row => row.productSku), [adult.row.productSku]);
  assert.ok(one.automaticProduction?.results.every(result => result.artworkSku === artSku));
  assert.ok(one.assignments.find(row => row.productSku === youth.row.productSku)?.issues.includes('MISSING_ORIGINAL_PROVENANCE'));
  assert.equal(one.candidates.find(candidate => candidate.artworkSku === youthSku)?.linkVerified, false);

  const { options } = setup();
  options.phaseCInputs.set(youth.row.productSku!, options.phaseCInputs.get(adult.row.productSku!)!);
  const wrongSupplier = await discoverProductionArtwork(options);
  assert.deepEqual(wrongSupplier.manifest.assignments.map(row => row.productSku), [adult.row.productSku]);
  assert.ok(wrongSupplier.assignments.find(row => row.productSku === youth.row.productSku)?.issues.includes('SUPPLIER_COLOR_SOURCE_CONFLICT'));

  options.snapshot.items.push({ ...youth.item, id: 'duplicate-youth-assignment' });
  const ambiguous = await discoverProductionArtwork(options);
  assert.deepEqual(ambiguous.manifest.assignments.map(row => row.productSku), [adult.row.productSku]);
  assert.ok(ambiguous.assignments.filter(row => row.productSku === youth.row.productSku)
    .every(row => row.issues.includes('AMBIGUOUS_PRODUCT_SKU')));
  assert.ok(ambiguous.automaticProduction?.results.every(result => result.artworkSku === artSku));
});

test('shared original links still fail closed on contradictory pins, Drive metadata and designer attribution', async () => {
  const { adultPin, youthPin, setup } = sharedArtworkPilot();
  for (const conflicting of [{ ...youthPin, version: '8' }, { ...youthPin, revisionId: 'rev8' }, { ...youthPin, sha256: '0'.repeat(64) },
    { ...youthPin, ownerEmail: 'different-owner@example.invalid' }, adultPin]) {
    const { options, requests } = setup([adultPin, conflicting]);
    const rejected = await discoverProductionArtwork(options);
    assert.ok(rejected.candidates.every(candidate => candidate.issue === 'ARTWORK_APPROVED_LINK_CONFLICT' && !candidate.linkVerified));
    assert.equal(requests.filter(url => url.searchParams.get('alt') === 'media').length, 0);
    assert.equal(rejected.manifest.assignments.length, 0);
  }

  const stale = await discoverProductionArtwork(setup([
    { ...adultPin, revisionId: null }, { ...youthPin, version: null, revisionId: 'rev8' },
  ]).options);
  assert.deepEqual(stale.manifest.assignments.map(row => row.artworkSku), [artSku]);
  assert.equal(stale.candidates.find(candidate => candidate.artworkSku === youthSku)?.issue, 'ARTWORK_APPROVED_REVISION_MISMATCH');

  const mixed = asset('shared-original', 'unified', 'Fixture Artwork.png', png(3400, 15), { properties: {} });
  const mixedRole = synthetic([mixed], [pin(mixed, 'unified', 'original'),
    { ...pin(mixed, 'unified', 'Youth'), artworkSku: youthSku }], {}, [assignment(), assignment('Youth', 10, youthSku)],
  { folders: [mixedFolder] });
  const rejectedRoles = await discoverProductionArtwork(mixedRole.options);
  assert.ok(rejectedRoles.candidates.every(candidate => candidate.issue === 'ARTWORK_APPROVED_LINK_CONFLICT' && !candidate.linkVerified));
  assert.equal(rejectedRoles.manifest.assignments.length, 0);

  const oneMetadata = sharedArtworkPilot(sharedSource(png(3400, 15), { properties: { artworkSku: artSku } }));
  const scoped = await discoverProductionArtwork(oneMetadata.setup().options);
  assert.deepEqual(scoped.manifest.assignments.map(row => row.artworkSku), [artSku]);
  assert.equal(scoped.candidates.find(candidate => candidate.artworkSku === youthSku)?.issue, 'ARTWORK_SKU_METADATA_CONFLICT');

  const metadata = sharedArtworkPilot(sharedSource(png(3400, 15), {
    properties: { artworkSku: artSku }, appProperties: { artworkSku: youthSku },
  }));
  const rejectedMetadata = await discoverProductionArtwork(metadata.setup().options);
  assert.ok(rejectedMetadata.candidates.every(candidate => candidate.issue === 'ARTWORK_SKU_METADATA_CONFLICT' && !candidate.linkVerified));
  assert.equal(rejectedMetadata.manifest.assignments.length, 0);

  const conflictingAttributions = [sharedAttributions[0]!, { ...sharedAttributions[1]!, value: 'Designed by Another Fixture' }];
  const attributionReport = await discoverProductionArtwork(setup([adultPin, youthPin], sharedHooks, conflictingAttributions).options);
  assert.ok(attributionReport.assignments.every(row => row.state === 'CONFLICTING_ATTRIBUTION'));
  assert.equal(attributionReport.manifest.assignments.length, 0);
  assert.deepEqual(attributionReport.automaticProduction?.results, []);
});

test('optimizes static PNGs with identical decoded RGBA samples and unchanged 300 DPI metadata', async () => {
  const width = 300;
  const height = 120;
  const pixels = Buffer.alloc(width * height * 4);
  for (let i = 0; i < pixels.length; i += 4) {
    pixels[i] = i % 239;
    pixels[i + 1] = i % 181;
    pixels[i + 2] = i % 131;
    pixels[i + 3] = (i / 4) % 256;
  }
  const encode = (raw: Buffer, density: number) => sharp(raw, { raw: { width, height, channels: 4 } })
    .withDensity(density).png({ compressionLevel: 0, progressive: true }).toBuffer();
  const source = await encode(pixels, 300);
  const optimized = optimizeArtworkPng(source)!;
  assert.ok(optimized.length < source.length);
  assert.notEqual(sha(optimized), sha(source));
  assertLosslessArtworkPng(source, optimized);
  assert.deepEqual(inspectArtworkPng(optimized, { expectedDpi: 300 }), { width, height });
  assert.deepEqual(await sharp(optimized).raw().toBuffer(), pixels);
  assert.throws(() => assertLosslessArtworkPng(source, source), { code: 'ARTWORK_OPTIMIZATION_MISMATCH' });
  assert.throws(() => optimizeArtworkPng(Buffer.concat([source, Buffer.from([0])])), { code: 'ARTWORK_PNG_INVALID' });
  assert.throws(() => optimizeArtworkPng(optimized.subarray(0, -1)), { code: 'ARTWORK_PNG_INVALID' });
  const wrongDpi = await encode(pixels, 299);
  assert.throws(() => assertLosslessArtworkPng(source, wrongDpi), { code: 'ARTWORK_PNG_INVALID' });
  pixels[3] = 1;
  const changed = optimizeArtworkPng(await encode(pixels, 300))!;
  assert.throws(() => assertLosslessArtworkPng(source, changed), { code: 'ARTWORK_OPTIMIZATION_MISMATCH' });
});

test('requires a distinct visual review for the optimized PNG and keeps an oversized derivative held', async t => {
  const width = 3300;
  const height = 180;
  const pixels = Buffer.alloc(width * height * 4);
  const cipher = createCipheriv('aes-128-ctr', Buffer.alloc(16, 1), Buffer.alloc(16));
  cipher.update(Buffer.alloc(width * 135 * 4)).copy(pixels);
  const art = (compressionLevel: number, density?: number) => {
    const image = sharp(pixels, { raw: { width, height, channels: 4 } });
    return (density === undefined ? image : image.withDensity(density)).png({ compressionLevel }).toBuffer();
  };
  const { values, output, row, createDrive } = localArtworkFixture(t, await art(1));
  const read = async () => [row];
  const originalReview = await runLocalArtworkReview(values, {}, read, () => now, createDrive);
  // Use deliberately uncompressed synthetic production bytes for this optimization test.
  const source = await art(0, 300);
  originalReview.generated.sha256 = sha(source);
  writeFileSync(originalReview.pngPath, source);
  writeFileSync(originalReview.reportPath, JSON.stringify(originalReview));
  const approval = { 'approved-by': 'Fixture owner', 'approved-on': '2026-01-02', 'worker-commit': 'ab'.repeat(20) };
  const originalArgs = { report: originalReview.reportPath, config: values.config, ...approval, sha256: sha(source) };
  const derive = (command: Parameters<typeof runLocalArtworkOptimization>[0], args: Record<string, unknown>) =>
    runLocalArtworkOptimization(command, { config: values.config, ...args }, {}, read, () => now, createDrive);
  const outputPath = join(output, '..', 'optimization');
  const options = { report: originalReview.reportPath, output: outputPath };
  await assert.rejects(derive('production-artwork-optimize', options), { code: 'ARTWORK_VISUAL_APPROVAL_INVALID' });
  assert.equal(existsSync(outputPath), false);
  const originalReceipt = await runLocalArtworkApproval(true, originalArgs, {}, read, () => now, createDrive);
  const originalReportBytes = readFileSync(originalReview.reportPath);
  const originalReceiptBytes = readFileSync(originalReceipt.receiptPath);
  const staged = await derive('production-artwork-optimize', options);
  assert.equal(staged.status, 'awaiting_derived_visual_review');
  assert.ok(staged.derived && staged.reportPath && 'pngPath' in staged && typeof staged.pngPath === 'string');
  assert.equal(staged.original.sha256, sha(source));
  assert.equal(staged.artworkSku, artSku);
  assert.equal(staged.productSku, row.productSku);
  assert.equal(staged.destination.status, 'exceeds_worker_ceiling');
  assert.equal(staged.destination.maxBytes, 1_500_000);
  assert.ok(staged.derived.sizeBytes > 1_500_000 && staged.derived.sizeBytes < source.length);
  assert.equal(staged.derived.sha256, sha(readFileSync(staged.pngPath)));
  const imported = await derive('production-artwork-optimize', { ...options, output: join(output, '..', 'imported'), candidate: staged.pngPath });
  assert.ok('pngPath' in imported && typeof imported.pngPath === 'string');
  assert.deepEqual(readFileSync(imported.pngPath), readFileSync(staged.pngPath));
  const mismatch = join(output, '..', 'imported-mismatch');
  await assert.rejects(derive('production-artwork-optimize', { ...options, output: mismatch, candidate: originalReview.pngPath }),
    { code: 'ARTWORK_OPTIMIZATION_MISMATCH' });
  assert.equal(existsSync(mismatch), false);
  await assert.rejects(derive('production-artwork-optimize', options), { code: 'ARTWORK_OUTPUT_DIRECTORY' });
  const report = staged.reportPath;
  await assert.rejects(derive('production-artwork-optimization-status', { report }), { code: 'ARTWORK_OPTIMIZATION_EVIDENCE' });
  await assert.rejects(derive('production-artwork-optimization-approve', { report, ...approval, sha256: sha(source) }),
    { code: 'ARTWORK_OPTIMIZATION_EVIDENCE' });
  const args = { report, ...approval, sha256: staged.derived.sha256 };
  const approved = await derive('production-artwork-optimization-approve', args);
  assert.equal(approved.status, 'derived_visual_approval_current');
  assert.ok('destination' in approved);
  assert.equal(approved.destination.status, 'exceeds_worker_ceiling');
  assert.equal(approved.executionAuthorized, false);
  await assert.rejects(derive('production-artwork-optimization-approve', args), { code: 'ARTWORK_VISUAL_APPROVAL_EXISTS' });
  assert.deepEqual(await derive('production-artwork-optimization-status', { report }), approved);
  assert.deepEqual(readFileSync(originalReview.pngPath), source);
  assert.deepEqual(readFileSync(originalReview.reportPath), originalReportBytes);
  assert.deepEqual(readFileSync(originalReceipt.receiptPath), originalReceiptBytes);
  writeFileSync(staged.pngPath, source);
  await assert.rejects(derive('production-artwork-optimization-status', { report }), { code: 'ARTWORK_OPTIMIZATION_MISMATCH' });
});

test('binds lossy palette approval to the exact production PNG, assignment, and current source evidence', async t => {
  const { values, output, row, original, config, configPath, createDrive } = localArtworkFixture(t, png(3400, 15));
  const read = async () => [row];
  const parent = await runLocalArtworkReview(values, {}, read, () => now, createDrive);
  const parentArgs = { report: parent.reportPath, config: values.config, 'approved-by': 'Fixture owner',
    'approved-on': '2026-01-02', 'worker-commit': 'ab'.repeat(20), sha256: parent.generated.sha256 };
  const { width, height } = parent.generated;
  const encode = (dpi = 300, candidateWidth = width, alpha = 0, palette = true, red = 77) => sharp({
    create: { width: candidateWidth, height, channels: 4, background: { r: red, g: 100, b: 99, alpha: 1 } },
  }).composite([{ input: { create: { width: 1, height: 1, channels: 4,
    background: { r: 0, g: 0, b: 0, alpha } } }, left: 0, top: 0, blend: 'dest-out' }])
    .withDensity(dpi).png({ palette }).toBuffer();
  // dest-out makes the selected pixel fully transparent when the overlay is opaque.
  const candidate = await encode(300, width, 1);
  const directory = join(output, '..', 'lossy');
  const candidatePath = join(output, '..', 'external-palette.png');
  writeFileSync(candidatePath, candidate);
  const run = (command: Parameters<typeof runLocalLossyArtwork>[0], options: Record<string, unknown>) =>
    runLocalLossyArtwork(command, { config: values.config, ...options }, {}, read, () => now, createDrive);
  const stage = () => run('production-artwork-lossy-stage', { report: parent.reportPath, candidate: candidatePath, output: directory });
  await assert.rejects(stage(), { code: 'ARTWORK_VISUAL_APPROVAL_INVALID' });
  const parentReceipt = await runLocalArtworkApproval(true, parentArgs, {}, read, () => now, createDrive);
  const parentBytes = readFileSync(parent.pngPath);
  const parentReceiptBytes = readFileSync(parentReceipt.receiptPath);
  for (const [bad, code] of [
    [Buffer.alloc(1_500_001), 'MOCKUPIFY_ARTWORK_TOO_LARGE'],
    [await encode(299, width, 1), 'ARTWORK_PNG_INVALID'],
    [await encode(300, width + 1, 1), 'ARTWORK_LOSSY_EVIDENCE'],
    [await encode(), 'ARTWORK_LOSSY_PALETTE_REQUIRED'],
    [await encode(300, width, 1, false), 'ARTWORK_LOSSY_PALETTE_REQUIRED'],
  ] as const) {
    writeFileSync(candidatePath, bad);
    await assert.rejects(stage(), { code });
    assert.equal(existsSync(directory), false);
  }
  writeFileSync(candidatePath, candidate);
  const staged = await stage();
  const { reportPath, pngPath } = staged;
  const approvalPath = join(directory, 'local-artwork-lossy-approval.json');
  const currentReview = () => readQueueArtworkReview(reportPath, values, {}, read, () => now, createDrive);
  assert.equal(staged.status, 'awaiting_lossy_visual_approval');
  assert.equal(staged.original.sha256, sha(parentBytes));
  assert.equal(staged.derived.sha256, sha(candidate));
  assert.equal(staged.derived.dpi, 300);
  assert.equal(staged.variation, 'Adult');
  assert.equal(existsSync(approvalPath), false);
  assert.equal((await currentReview()).checked, null);
  const status = () => run('production-artwork-lossy-status', { report: reportPath });
  await assert.rejects(status(), { code: 'ARTWORK_LOSSY_EVIDENCE' });
  const approveArgs = { report: reportPath, 'approved-by': 'Fixture owner', 'approved-on': '2026-01-02',
    evidence: 'Fixture exact file approval', 'original-sha256': sha(parentBytes), sha256: sha(candidate) };
  const approve = (options = approveArgs) => run('production-artwork-lossy-approve', options);
  await assert.rejects(approve({ ...approveArgs, sha256: '0'.repeat(64) }), { code: 'ARTWORK_LOSSY_EVIDENCE' });
  await assert.rejects(approve({ ...approveArgs, 'original-sha256': '0'.repeat(64) }), { code: 'ARTWORK_LOSSY_EVIDENCE' });
  writeFileSync(approvalPath, parentReceiptBytes);
  await assert.rejects(status(), { code: 'ARTWORK_LOSSY_EVIDENCE' });
  rmSync(approvalPath);
  const approved = await approve();
  assert.equal(approved.status, 'lossy_visual_approval_current');
  assert.equal(approved.executionAuthorized, false);
  assert.deepEqual(await status(), approved);
  await assert.rejects(approve(), { code: 'ARTWORK_VISUAL_APPROVAL_EXISTS' });
  const verified = (await currentReview()).lossyApproval;
  assert.ok(verified);

  const originalPath = join(directory, 'drive-original.png');
  writeFileSync(originalPath, original.bytes);
  const art = { originalPath, preparedPath: pngPath, lossyReview: reportPath,
    originalRef: `drive:${original.raw.id}@revision:${original.raw.headRevisionId}`,
    originalSha256: sha(original.bytes), preparedSha256: sha(candidate) };
  const binding = { review: verified, sourceDigest: verified.sourceDigest, artworkSku: artSku, productSku: row.productSku!, attribution };
  await assert.rejects(verifyPreparationArtwork(art), { code: 'PREPARATION_LOSSY_APPROVAL_REQUIRED' });
  const { lossyReview: _omitted, ...withoutReceipt } = art;
  await assert.rejects(verifyPreparationArtwork(withoutReceipt), { code: 'PREPARATION_LOSSY_APPROVAL_REQUIRED' });
  await assert.rejects(verifyPreparationArtwork(art, { ...binding, productSku: 'another-product' }), { code: 'PREPARATION_LOSSY_APPROVAL_REQUIRED' });
  assert.deepEqual(await verifyPreparationArtwork(art, binding), candidate);
  writeFileSync(pngPath, await encode(300, width, 1, true, 150));
  await assert.rejects(status(), { code: 'ARTWORK_LOSSY_EVIDENCE' });
  writeFileSync(pngPath, candidate);
  const reportBytes = readFileSync(reportPath);
  writeFileSync(reportPath, Buffer.concat([reportBytes, Buffer.from('\n')]));
  await assert.rejects(status(), { code: 'ARTWORK_LOSSY_EVIDENCE' });
  writeFileSync(reportPath, reportBytes);
  writeFileSync(parent.pngPath, candidate);
  await assert.rejects(status(), { code: 'ARTWORK_VISUAL_APPROVAL_INVALID' });
  writeFileSync(parent.pngPath, parentBytes);
  const revision = original.raw.headRevisionId;
  original.raw.headRevisionId = 'changed';
  await assert.rejects(status(), { code: 'ARTWORK_APPROVED_REVISION_MISMATCH' });
  original.raw.headRevisionId = revision;
  writeFileSync(configPath, JSON.stringify({ ...config, attributions: [{ ...config.attributions[0], evidence: 'Different reviewed record' }] }));
  await assert.rejects(status(), { code: 'ARTWORK_VISUAL_APPROVAL_INVALID' });
  assert.deepEqual(readFileSync(parentReceipt.receiptPath), parentReceiptBytes);
  assert.deepEqual(readFileSync(candidatePath), candidate);
});

test('inventories shared artwork by exact variation, reuses verified revisions, and feeds readiness without Phase C writes', async t => {
  const root = mkdtempSync(join(tmpdir(), 'tees4-artwork-inventory-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const queuePath = join(root, 'queue.sqlite');
  const workerPath = join(root, 'worker.sqlite');
  const config = join(root, 'artwork-config.json');
  const output = join(root, 'inventory');
  const legacy = join(root, 'existing-evidence');
  const env = { TEES4_PRODUCTION_QUEUE_DATABASE: queuePath, TEES4_DATABASE: workerPath, TEES4_PRODUCTION_ARTWORK_OUTPUT_DIRECTORY: legacy };
  mkdirSync(legacy);
  writeFileSync(join(legacy, 'local-artwork-approval.json'), 'existing visual approval');
  const original = asset('inventory-source', 'originals', 'source-000123.png');
  const production = asset('inventory-adult', 'adult', '000123-Adult.png', png(3300), { properties: {} });
  const wrong = asset('wrong-infant', 'infant', '000987-Infant.png', png(100), { properties: {} });
  const duplicate = asset('duplicate-infant', 'infant', wrong.raw.name, png(110), { properties: { artworkSku: '000111' } });
  const ambiguous = asset('mixed-infant', 'mixed', '000987.png', png(), { properties: {} });
  const unused = asset('unused-toddler', 'toddler', '000123-Toddler.png', png(1800));
  const files = [original, production, wrong, duplicate, ambiguous, unused];
  const settings = { ...baseConfig, approvedLinks: [pin(original)],
    folders: [...folders, { id: 'mixed', role: 'mixed', variations: ['Infant'] }] };
  writeFileSync(config, JSON.stringify(settings));
  const parsed = parseArtworkConfig(settings);
  const adult = assignment();
  const shared = assignment('Adult', 10, artSku, '50', 'fixture-shared-adult');
  const youth = assignment('Youth', 11);
  const infant = assignment('Infant', 12, '000987');
  const completed = assignment('Toddler', 13);
  completed.item.state = 'COMPLETED';
  const manual = assignment('Youth', 38, '000654', '50', '#REF!');
  manual.item.state = 'MANUAL_REVIEW';
  manual.item.source!.kind = 'archived';
  const assignments = [adult, shared, youth, infant, completed, manual];
  const seed = new ProductionQueue(queuePath);
  const run = seed.begin(shop);
  seed.captureSource(run, new Map(assignments.map(entry => [entry.row.productSku, [entry.row]])), now);
  seed.publish(run, assignments.map(entry => entry.item), now, { ...emptyCoverage(), complete: true });
  seed.close();
  new Store(workerPath).close();
  const queue = new ProductionQueue(queuePath, true);
  const before = [readFileSync(queuePath), readFileSync(workerPath)];
  const provider = fake(files, {}, parsed.folders.map(folder => folder.id));
  const drive: typeof googleDriveArtwork = authorized => googleDriveArtwork(authorized, provider.read);
  const values = { output, config };
  try {
    await assert.rejects(runArtworkInventory({ ...values, output: legacy }, env, queue, () => now, drive),
      { code: 'ARTWORK_OUTPUT_DIRECTORY' });
    await assert.rejects(runArtworkInventory({ ...values, output: join(legacy, 'nested') },
      { TEES4_DATABASE: workerPath, TEES4_PRODUCTION_QUEUE_DATABASE: queuePath }, queue, () => now, drive),
    { code: 'ARTWORK_OUTPUT_DIRECTORY' });
    assert.equal(provider.requests.length, 0);
    const targeted = await runArtworkInventory({ ...values, 'artwork-sku': artSku }, env, queue, () => now, drive);
    assert.equal(targeted.summary.assignments, 3);
    assert.equal(targeted.summary.artworkSkus, 1);
    assert.equal(targeted.summary.downloads, 2);
    assert.equal(targeted.summary.byVariation.Adult?.assignments, 2);
    assert.equal(targeted.summary.byVariation.Youth?.byBlocker.MISSING_PRODUCTION_ARTWORK, 1);
    assert.deepEqual(readdirSync(join(targeted.reportPath, '..')), ['inventory.json']);
    assert.throws(() => readPreparationEvidence(targeted.reportPath), { code: 'INVALID_INPUT' });
    const report = readCurrentArtworkInventory(targeted.reportPath, queue.snapshot(), parsed, now);
    const candidate = report.candidates.find(entry => entry.file.id === production.raw.id)!;
    assert.equal(candidate.file.revisionId, 'rev7');
    assert.equal(candidate.sha256, sha(production.bytes));
    assert.equal(candidate.linkVerified, false);
    assert.equal(candidate.stagedPath, null);
    assert.equal(report.assignments[0]?.attribution?.value, attribution);

    const plan = async (reportPath: string) => {
      const result = await runProductionCommand('production-queue-plan', [], { config, 'artwork-inventory': reportPath, details: true },
        { TEES4_PRODUCTION_QUEUE_DATABASE: queuePath, TEES4_DATABASE: workerPath }, () => now);
      assert.ok('schemaVersion' in result && 'matchingAssignments' in result);
      return result;
    };
    const targetPlan = await plan(targeted.reportPath);
    assert.equal(targetPlan.summary.assignments, 6);
    assert.equal(targetPlan.summary.byStatus.ARTWORK_APPROVAL_REQUIRED, 2);
    assert.equal(targetPlan.summary.byStatus.MISSING_ARTWORK, 1);
    assert.equal(targetPlan.summary.byStatus.ARTWORK_DISCOVERY_REQUIRED, 1);

    const full = await runArtworkInventory(values, env, queue, () => now, drive);
    assert.equal(full.summary.assignments, 4);
    assert.equal(full.summary.reusedInspections, 2);
    assert.equal(full.summary.downloads, 3);
    assert.equal(full.summary.byVariation.Infant?.byBlocker.DUPLICATE_FILENAME_PRODUCTION, 1);
    assert.equal(full.summary.byVariation.Infant?.byBlocker.ARTWORK_PRODUCTION_DIMENSION_MISMATCH, 1);
    assert.equal(full.summary.byVariation.Infant?.byBlocker.ARTWORK_VARIATION_UNRESOLVED, 1);
    assert.equal(full.summary.byVariation.Infant?.byBlocker.ARTWORK_SKU_METADATA_CONFLICT, 1);
    assert.ok(!provider.requests.some(url => url.pathname.endsWith('/unused-toddler')));
    const fullPlan = await plan(full.reportPath);
    assert.equal(fullPlan.summary.byStatus.ARTWORK_EVIDENCE_REVIEW, 1);
    assert.equal(fullPlan.summary.byStatus.COMPLETED, 1);
    assert.equal(fullPlan.summary.byStatus.MANUAL_REVIEW, 1);

    const repeated = await runArtworkInventory(values, env, queue, () => now, drive);
    assert.equal(repeated.summary.downloads, 0);
    assert.equal(repeated.summary.reusedInspections, 5);

    production.raw.version = '8';
    production.raw.headRevisionId = 'rev8';
    const changed = await runArtworkInventory(values, env, queue, () => now, drive);
    assert.equal(changed.summary.downloads, 1);
    assert.equal(changed.summary.byBlocker.ARTWORK_REVISION_CHANGED_SINCE_INVENTORY, 2);
    const changedReport = readCurrentArtworkInventory(changed.reportPath, queue.snapshot(), parsed, now);
    assert.deepEqual(changedReport.candidates.find(entry => entry.file.id === production.raw.id)?.previousRevision,
      { version: '7', revisionId: 'rev7' });
    assert.throws(() => readCurrentArtworkInventory(changed.reportPath, queue.snapshot(), parsed, now + 86_400_000),
      { code: 'ARTWORK_INVENTORY_STALE' });
    assert.throws(() => readCurrentArtworkInventory(changed.reportPath, queue.snapshot(),
      parseArtworkConfig({ ...settings, approvedLinks: [] }), now), { code: 'ARTWORK_INVENTORY_STALE' });

    const throttled = fake(files, { onMedia() { throw new WorkerError('DRIVE_ARTWORK_RATE_LIMIT', 'Fixture throttle'); } },
      parsed.folders.map(folder => folder.id));
    const throttledOutput = join(root, 'throttled');
    await assert.rejects(runArtworkInventory({ ...values, output: throttledOutput }, env, queue, () => now,
      authorized => googleDriveArtwork(authorized, throttled.read)), { code: 'DRIVE_ARTWORK_RATE_LIMIT' });
    assert.equal(existsSync(throttledOutput), false);
    assert.deepEqual([readFileSync(queuePath), readFileSync(workerPath)], before);
    assert.equal(readFileSync(join(legacy, 'local-artwork-approval.json'), 'utf8'), 'existing visual approval');
  } finally {
    queue.close();
  }
});

test('inventory verifies reviewed Drive pins independently of the Mockupify ceiling', async () => {
  const bytes = await sharp({ create: { width: 3300, height: 150, channels: 4, background: '#aabbcc80' } })
    .png({ compressionLevel: 0 }).toBuffer();
  assert.ok(bytes.length > 1_500_000);
  const original = asset('large-source', 'originals');
  const prepared = asset('large-production', 'adult', '000123-Adult.png', bytes);
  const { options } = synthetic([original, prepared], [pin(original), pin(prepared)]);
  const { snapshot, sources, config, drive, clock } = options;
  const inventory = await discoverProductionArtwork({ snapshot, sources, config, drive, clock, inventory: { artworkSku: artSku, previous: [] } });
  assert.ok(inventory.assignments[0]?.issues.includes('MOCKUPIFY_ARTWORK_TOO_LARGE'));
  assert.equal(inventory.candidates.find(candidate => candidate.file.id === 'large-production')?.linkVerified, true);
  assert.ok(inventory.candidates.every(candidate => candidate.stagedPath === null));
  assert.deepEqual(inventory.manifest.assignments, []);
});

test('diagnoses original folder counts and naming gaps from cached source without reading PNG bytes', async t => {
  const root = mkdtempSync(join(tmpdir(), 'tees4-artwork-diagnostic-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const queuePath = join(root, 'queue.sqlite');
  const config = join(root, 'artwork-config.json');
  const folderId = 'fixture-original-folder';
  const file = (id: string, name: string, extra: Record<string, unknown> = {}) => asset(id, folderId, name, png(), extra);
  const pinned = file('fixture-pinned', 'Independently linked.png', { properties: {} });
  const approved = pin(pinned, folderId, 'original');
  pinned.raw.headRevisionId = 'rev8';
  const files = [
    file('exact', 'Exact Name.png', { properties: { artworkRole: 'original' } }),
    file('unclassified', 'Unclassified.png', { properties: {} }),
    file('other-slot', 'Production.png', { properties: { artworkRole: 'production', artworkVariation: 'Adult' } }),
    file('format', 'blue_ridge.png', { properties: {} }),
    file('suffix', 'Orange Sunset FINAL.png', { properties: {} }),
    file('unmatched', 'Private contact@example.test 123456789\u202E.psd', { properties: {}, mimeType: 'image/vnd.adobe.photoshop' }),
    pinned,
  ];
  writeFileSync(config, JSON.stringify({ ...baseConfig, folders: [{ id: folderId, role: 'mixed', variations: ['Adult'] }],
    approvedLinks: [approved] }));
  const configBefore = readFileSync(config);
  const rows: [string, string | null][] = [[artSku, null], ['000001', 'Exact Name.png'], ['000001', 'Exact Name.png'],
    ['000002', 'Unclassified'], ['000003', 'Production'], ['000004', 'Blue Ridge'], ['000005', 'Orange Sunset'],
    ['000006', null], ['000007', 'Absent'], ['000008', null], ['000009', 'Completed']];
  const assignments = rows.map(([sku, name], index) => {
    const entry = assignment('Adult', index + 2, sku, '50', 'fixture-product-' + index);
    entry.row.sheetArtworkName = name;
    entry.digest = mockupifyDigest([masterInput, [entry.row]]);
    entry.item.source!.digest = entry.digest;
    entry.item.source!.reference = `master-input:${entry.digest}`;
    if (sku === '000008') {
      entry.item.state = 'AWAITING_SOURCE';
      entry.item.issues = ['MISSING_ARTWORK_OR_GARMENT_DETAILS'];
    }
    if (sku === '000009') entry.item.state = 'COMPLETED';
    return entry;
  });
  const seed = new ProductionQueue(queuePath);
  const run = seed.begin(shop);
  seed.captureSource(run, new Map(assignments.map(({ row }) => [row.productSku, [row]])), now);
  seed.publish(run, assignments.map(({ item }) => item), now, { ...emptyCoverage(), complete: true });
  seed.close();
  const before = readFileSync(queuePath);
  const provider = fake(files, {}, [folderId]);
  const drive: typeof googleDriveArtwork = authorized => googleDriveArtwork(authorized, provider.read);
  const queue = new ProductionQueue(queuePath, true);
  try {
    const result = await runArtworkDiagnostic({ config, 'folder-id': folderId, 'sample-limit': '8', 'list-files': true }, {}, queue, drive);
    assert.equal(result.executionAuthorized, false);
    assert.equal(result.activeAssignments, 9);
    assert.equal(result.artworkSkus, 8);
    assert.deepEqual(result.totals, {
      eligibleFiles: 7, pngFiles: 6, exactFilenameFiles: 1, exactStemFiles: 3, matchedFiles: 4, unmatchedFiles: 3,
      unmatchedPngFiles: 2, unmatchedFilesWithNamingHints: 2, matchedOriginalFiles: 2, matchedUnclassifiedFiles: 1,
    });
    assert.deepEqual(result.byDiagnosis, { original_candidate: 2, found_unclassified: 1, other_slot_only: 1,
      likely_filename_mismatch: 2, missing_source_name: 1, no_file_evidence_in_folder: 1 });
    assert.equal(result.assignmentsMissingSourceNames, 2);
    assert.equal(result.sourceHeldAssignmentsMissingNames, 1);
    assert.deepEqual(result.observedPinIssues, { ARTWORK_APPROVED_REVISION_MISMATCH: 1 });
    assert.equal(result.files?.length, 7);
    assert.equal(result.files?.filter(entry => entry.match === 'unmatched').length, 3);
    assert.ok(!JSON.stringify(result.files).includes('fixture-pinned'));
    const samples = JSON.stringify(result.samples);
    assert.ok(!samples.includes('example.test') && !samples.includes('123456789') && !samples.includes('fixture-product-') &&
      !samples.includes('\\u202e'));
    assert.ok(result.samples.unmatchedFiles.some(sample => sample.name.includes('[email]')));
    assert.ok(samples.includes('possible_copy_or_export_suffix'));
    assert.ok(samples.includes('case_spacing_or_punctuation'));
    assert.equal(provider.requests.filter(url => url.pathname === '/drive/v3/files').length, 2);
    assert.ok(provider.requests.every(url => !url.searchParams.has('alt')));
    assert.ok(provider.requests.filter(url => url.pathname === '/drive/v3/files').every(url =>
      url.searchParams.get('q')?.includes("'application/vnd.google-apps.shortcut'")));
    await assert.rejects(runArtworkDiagnostic({ config, 'folder-id': 'not-reviewed' }, {}, queue, drive),
      { code: 'ARTWORK_DIAGNOSTIC_FOLDER' });
    assert.deepEqual(readFileSync(queuePath), before);
    assert.deepEqual(readFileSync(config), configBefore);
  } finally {
    queue.close();
  }
});

test('company-owned attribution applies to all four Adult assignments and holds SKU-wide conflicts', async () => {
  const garments = ['Adult Shirt', 'Adult Sweatshirt', "Women's Shirt", 'Adult LongSleeve Shirt'];
  const assignments = garments.map((garment, index) => {
    const entry = assignment('Adult', 11 + index, artSku, '50', 'fixture-adult-' + index);
    Object.assign(entry.row, { vendor: 'Tees 4', description: 'Fixture marketing copy', garment });
    const digest = mockupifyDigest([masterInput, [entry.row]]);
    return { ...entry, digest, item: { ...entry.item, source: { ...entry.item.source!, digest } } };
  });
  const rows = assignments.map(entry => entry.row);
  const source = asset('company-original', 'company-folder', 'Fixture Artwork.png', png(3300),
    { properties: { artworkSku: artSku, designerAttribution: 'Tees-4' } });
  const sourcePin = pin(source, 'company-folder', 'original');
  const reviewed = { artworkSku: artSku, value: 'Tees-4', sheetVendor: 'Tees 4', evidence: 'Fixture owner confirmation' };
  const overrides = { folders: [{ id: 'company-folder', role: 'mixed', variations: ['Adult'] }],
    attributions: [reviewed], garmentVariations: Object.fromEntries(garments.map(garment => [garment, 'Adult'])) };
  const inventory = (liveAttributionRows = rows, attributions: { artworkSku: string; value: string; evidence: string; sheetVendor?: string }[] = [reviewed]) => {
    const base = synthetic([source], [sourcePin], {}, assignments, { ...overrides, attributions });
    const { snapshot, sources, config, drive, clock } = base.options;
    return discoverProductionArtwork({ snapshot, sources, config, drive, clock, liveAttributionRows,
      inventory: { artworkSku: artSku, previous: [] } });
  };
  const accepted = await inventory();
  assert.equal(accepted.assignments.length, 4);
  for (const result of accepted.assignments) {
    assert.equal(result.variation, 'Adult');
    assert.equal(result.attribution?.value, 'Tees-4');
    assert.ok(!result.issues.includes('CONFLICTING_DESIGNER_ATTRIBUTION'));
    assert.ok(!result.issues.includes('MISSING_DESIGNER_ATTRIBUTION'));
  }
  assert.equal(accepted.candidates[0]?.linkVerified, true);
  assert.deepEqual(accepted.manifest.assignments, []);

  for (const vendor of ['Other company', 'Tees-4', null]) {
    const changed = rows.map((row, index) => index === 2 ? { ...row, vendor } : row);
    const result = await inventory(changed);
    assert.ok(result.assignments.every(entry => entry.issues.includes('CONFLICTING_DESIGNER_ATTRIBUTION')));
  }
  const withoutException = await inventory(rows, [{ artworkSku: artSku, value: 'Tees-4', evidence: 'Fixture attribution' }]);
  assert.ok(withoutException.assignments.every(entry => entry.issues.includes('CONFLICTING_DESIGNER_ATTRIBUTION')));
  const duplicates = await inventory(rows, [reviewed, reviewed]);
  assert.ok(duplicates.assignments.every(entry => entry.issues.includes('CONFLICTING_DESIGNER_ATTRIBUTION')));

  const local = async (live = rows, link = sourcePin) => {
    const { config, drive } = synthetic([source], [link], {}, assignments, overrides).options;
    const first = rows[0]!;
    return verifyLocalArtworkSource({ rowNumber: first.sourceRow, productSku: first.productSku!, artworkSku: artSku,
      fileId: source.raw.id, sourceName: source.raw.name, attribution: 'Tees-4', variation: 'Adult' }, config, drive, async () => live, () => now);
  };
  assert.equal((await local()).attribution?.value, 'Tees-4');
  await assert.rejects(local(rows.map((row, index) => index === 3 ? { ...row, vendor: null } : row)),
    { code: 'CONFLICTING_DESIGNER_ATTRIBUTION' });
  await assert.rejects(local(rows, { ...sourcePin, revisionId: 'old-revision' }), { code: 'ARTWORK_APPROVED_REVISION_MISMATCH' });
  await assert.rejects(local(rows, { ...sourcePin, sha256: '0'.repeat(64) }), { code: 'ARTWORK_APPROVED_CHECKSUM_MISMATCH' });
  source.raw.properties.designerAttribution = 'Other designer';
  assert.ok((await inventory()).assignments.every(entry => entry.issues.includes('CONFLICTING_DESIGNER_ATTRIBUTION')));
  await assert.rejects(local(), { code: 'ARTWORK_LOCAL_METADATA_CONFLICT' });
  for (const invalid of [{ ...reviewed, sheetVendor: 'Other company' }, { ...reviewed, value: 'Affiliate Name' }]) {
    assert.throws(() => parseArtworkConfig({ ...baseConfig, attributions: [invalid] }), { code: 'ARTWORK_CONFIGURATION' });
  }
});

test('automatic production stages one PNG per eligible artwork SKU and assigned variation', async () => {
  const original = sharedSource(png(3400, 15));
  const adult = assignment();
  const siblingAdult = assignment('Adult', 10, artSku, '50', `${artSku}-adult-sibling`);
  const youth = assignment('Youth', 11, artSku);
  const duplicateInfant = assignment('Infant', 12, artSku);
  duplicateInfant.item.potentialDuplicate = true;
  const completedToddler = assignment('Toddler', 13, artSku);
  completedToddler.item.state = 'COMPLETED';
  const { options, requests } = synthetic([original], [pin(original)], sharedHooks,
    [adult, siblingAdult, youth, duplicateInfant, completedToddler], automaticConfig);
  const report = await discoverProductionArtwork(options);
  const outputs = report.automaticProduction!.results;
  assert.deepEqual(outputs.map(output => [output.variation, output.name, output.generated?.width]), [
    ['Adult', `${artSku}-Adult.png`, 3300], ['Youth', `${artSku}-Youth.png`, 2700],
  ]);
  assert.ok(outputs.every(output => output.uploadPlan?.executionAuthorized === false));
  assert.equal(report.assignments.find(entry => entry.productSku === adult.row.productSku)?.generatedArtwork,
    report.assignments.find(entry => entry.productSku === siblingAdult.row.productSku)?.generatedArtwork);
  assert.equal(report.assignments.find(entry => entry.productSku === duplicateInfant.row.productSku)?.generatedArtwork, undefined);
  assert.equal(report.assignments.some(entry => entry.productSku === completedToddler.row.productSku), false);
  assert.equal(requests.filter(url => url.searchParams.get('alt') === 'media').length, 1);
});
