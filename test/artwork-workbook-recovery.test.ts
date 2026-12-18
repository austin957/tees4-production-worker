import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ArtworkUploadJournal } from '../src/artwork-upload-journal.js';
import { withRecoverableArtworkLock } from '../src/artwork-workbook-recovery.js';
import type { DriveArtworkFile, googleDriveArtwork } from '../src/google-drive-artwork.js';
import { trackCoordinatedWorkbookWrite } from '../src/master-input-coordination.js';
import { WorkerError } from '../src/model.js';
import { runInUnattendedWindow } from '../src/production-schedule.js';

const supported = process.platform === 'win32' || process.platform === 'linux';
const destination = { id: 'finished-folder', driveId: 'fixture-drive' };
const bytes = Buffer.from('synthetic artwork');
const evidence = { destination, name: '1234567890.png', artworkSku: '1234567890', variation: 'Adult',
  outputSha256: createHash('sha256').update(bytes).digest('hex') };
const key = JSON.stringify([destination.driveId, destination.id, evidence.name]);
const reserved = 'reserved-drive-id';
const operation = 'upload-operation';
const record = (role: string) => ({
  metadataId: 2_147_483_647, metadataKey: 'tees4_master_input_lock_v1',
  metadataValue: [role, Date.now(), randomUUID()].join(':'), visibility: 'DOCUMENT',
  location: { locationType: 'SPREADSHEET', spreadsheet: true },
});
type RecordValue = ReturnType<typeof record>;
type Filter = Pick<RecordValue, 'metadataId' | 'metadataKey' | 'metadataValue'>;
type Batch = { requests: [{ createDeveloperMetadata?: { developerMetadata: RecordValue };
  deleteDeveloperMetadata?: { dataFilter: { developerMetadataLookup: Filter } } }] };

function fakeSheets(owner?: RecordValue) {
  const state = { owner, deletes: [] as Filter[], replaceOnDelete: undefined as RecordValue | undefined, loseDeleteAck: false };
  return {
    state,
    async call<T>(endpoint: string, data: object): Promise<T> {
      if (endpoint === '/developerMetadata:search') {
        return { matchedDeveloperMetadata: state.owner ? [{ developerMetadata: state.owner }] : [] } as T;
      }
      const request = (data as Batch).requests[0];
      if (request.createDeveloperMetadata) {
        if (state.owner) throw Error('metadata already owned');
        state.owner = { ...request.createDeveloperMetadata.developerMetadata, location: record('worker').location };
        return { replies: [{ createDeveloperMetadata: { developerMetadata: state.owner } }] } as T;
      }
      const filter = request.deleteDeveloperMetadata!.dataFilter.developerMetadataLookup;
      state.deletes.push(filter);
      if (state.replaceOnDelete) {
        state.owner = state.replaceOnDelete;
        state.replaceOnDelete = undefined;
      }
      const deleted = state.owner && Object.entries(filter).every(([k, v]) => state.owner?.[k as keyof Filter] === v) ? [state.owner] : [];
      if (deleted.length) state.owner = undefined;
      if (state.loseDeleteAck) { state.loseDeleteAck = false; throw Error('lost acknowledgement'); }
      return { replies: [{ deleteDeveloperMetadata: { deletedDeveloperMetadata: deleted } }] } as T;
    },
  };
}

function drive(readback: 'missing' | 'corrupt' | 'timeout' | 'verified'): ReturnType<typeof googleDriveArtwork> {
  const file: DriveArtworkFile = { id: reserved, name: evidence.name, mimeType: 'image/png', parents: [destination.id],
    driveId: destination.driveId, version: '1', revisionId: 'version-1', size: bytes.length, modifiedTime: null,
    owners: [], canDownload: true, artworkSkus: [evidence.artworkSku], artworkRoles: ['production'],
    artworkVariations: [evidence.variation], attributions: [], reportedDimensions: null };
  return {
    list: async () => {
      if (readback === 'timeout') throw Error('Drive read timed out');
      return readback === 'missing' ? [] : [file];
    },
    stat: async () => file,
    download: async () => readback === 'corrupt' ? Buffer.from('different bytes') : bytes,
  };
}

function scratch(context: { after: (fn: () => void | Promise<void>) => void }) {
  const root = mkdtempSync(join(tmpdir(), 'tees4-artwork-recovery-'));
  const path = join(root, 'artwork.sqlite');
  const journal = new ArtworkUploadJournal(path);
  context.after(() => { journal.close(); rmSync(root, { recursive: true, force: true }); });
  return { path, journal };
}

async function startArtwork(path: string, mode: 'source' | 'upload' | 'workbook') {
  const script = [
    'import { ArtworkUploadJournal } from ' + JSON.stringify(new URL('../src/artwork-upload-journal.js', import.meta.url).href),
    'import { withRecoverableArtworkLock } from ' + JSON.stringify(new URL('../src/artwork-workbook-recovery.js', import.meta.url).href),
    'import { trackCoordinatedWorkbookWrite } from ' + JSON.stringify(new URL('../src/master-input-coordination.js', import.meta.url).href),
    'const [path, mode, key, reserved, operation, json] = process.argv.slice(1)',
    'const evidence = JSON.parse(json)',
    'const journal = new ArtworkUploadJournal(path, false, true)',
    'let metadata',
    'await withRecoverableArtworkLock(journal, evidence.destination, () => { throw Error("unexpected Drive read") }, async owner => {',
    '  if (mode === "upload") {',
    '    const claim = journal.reserve(key, operation, reserved)',
    '    if (!journal.beginAttempt(key, claim, Date.now(), { owner, evidence })) throw Error("attempt missing")',
    '  }',
    '  const wait = () => { process.send(metadata); return new Promise(() => setInterval(() => {}, 1000)) }',
    '  await (mode === "workbook" ? trackCoordinatedWorkbookWrite(wait) : wait())',
    '}, async (endpoint, body) => {',
    '  metadata = body.requests[0].createDeveloperMetadata.developerMetadata',
    '  metadata.location.locationType = "SPREADSHEET"',
    '  return { replies: [{ createDeveloperMetadata: { developerMetadata: metadata } }] }',
    '})',
  ].join('\n');
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e',
    script, path, mode, key, reserved, operation, JSON.stringify(evidence)], {
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'], windowsHide: true,
  });
  const closed = once(child, 'close');
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await closed;
  };
  try {
    const [metadata] = await Promise.race([once(child, 'message'), closed.then(() => assert.fail('Artwork exited before its checkpoint'))]);
    return { metadata: metadata as RecordValue, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

const noDrive = (): never => assert.fail('recovery unexpectedly read Drive');

test('a live Artwork process stays fenced and a later process recovers it after interruption during a source read', { skip: !supported, timeout: 30_000 }, async context => {
  const { path, journal } = scratch(context);
  const child = await startArtwork(path, 'source');
  const sheets = fakeSheets(child.metadata);
  try {
    assert.equal((await withRecoverableArtworkLock(journal, destination, noDrive, async () => assert.fail(), sheets.call)).acquired, false);
    assert.equal(sheets.state.deletes.length, 0);
  } finally { await child.stop(); }
  sheets.state.loseDeleteAck = true;
  assert.deepEqual(await withRecoverableArtworkLock(journal, destination, noDrive, async () => 'ordinary artwork', sheets.call),
    { acquired: true, value: 'ordinary artwork' });
  assert.deepEqual(sheets.state.deletes[0], { metadataId: child.metadata.metadataId, metadataKey: child.metadata.metadataKey, metadataValue: child.metadata.metadataValue });
  assert.equal(sheets.state.deletes.filter(filter => filter.metadataValue === child.metadata.metadataValue).length, 1);
  assert.equal(sheets.state.owner, undefined);
});

test('interrupted Drive creates retain the lock until the exact reserved file has a verified checksum', { skip: !supported, timeout: 30_000 }, async context => {
  const { path, journal } = scratch(context);
  const child = await startArtwork(path, 'upload');
  await child.stop();
  const sheets = fakeSheets(child.metadata);
  for (const readback of ['missing', 'corrupt', 'timeout'] as const) {
    const result = await withRecoverableArtworkLock(journal, destination, () => drive(readback), async () => assert.fail(), sheets.call);
    assert.equal(result.acquired, false);
    assert.deepEqual(sheets.state.owner, child.metadata);
    assert.equal(journal.read(key)?.verifiedId, null);
  }
  assert.equal(sheets.state.deletes.length, 0);
  assert.equal((await withRecoverableArtworkLock(journal, destination, () => drive('verified'), async () => {
    assert.deepEqual({ ...journal.read(key) }, { operationId: operation, reservedId: reserved, verifiedId: reserved, attempts: 1, retryAt: 0 });
  }, sheets.call)).acquired, true);
});

test('an interrupted workbook write, a legacy owner, and an affiliate owner all stay fenced', { skip: !supported, timeout: 30_000 }, async context => {
  const { path, journal } = scratch(context);
  const child = await startArtwork(path, 'workbook');
  await child.stop();
  for (const owner of [child.metadata, record('artwork'), record('affiliate'), record('worker')]) {
    const sheets = fakeSheets(owner);
    assert.equal((await withRecoverableArtworkLock(journal, destination, noDrive, async () => assert.fail(), sheets.call)).acquired, false);
    assert.equal(sheets.state.deletes.length, 0);
    assert.deepEqual(sheets.state.owner, owner);
  }
});

test('a racing affiliate owner survives the exact recovery delete and ordinary acquisition defers', { skip: !supported, timeout: 30_000 }, async context => {
  const { path, journal } = scratch(context);
  const child = await startArtwork(path, 'source');
  await child.stop();
  const sheets = fakeSheets(child.metadata);
  const next = record('affiliate');
  sheets.state.replaceOnDelete = next;
  assert.equal((await withRecoverableArtworkLock(journal, destination, noDrive, async () => assert.fail(), sheets.call)).acquired, false);
  assert.equal(sheets.state.owner, next);
  assert.deepEqual(sheets.state.deletes.map(filter => filter.metadataValue), [child.metadata.metadataValue]);
});

test('read-only source and Shopify failures release the lock on ordinary exit, while a failed write retains it', { skip: !supported }, async context => {
  const { journal } = scratch(context);
  const sheets = fakeSheets();
  for (const failure of ['ARTWORK_DOWNLOAD_TIMEOUT', 'SHOPIFY_READ_TIMEOUT']) {
    await assert.rejects(withRecoverableArtworkLock(journal, destination, noDrive, async () => {
      throw new WorkerError(failure, 'Synthetic provider read error');
    }, sheets.call), { code: failure });
    assert.equal(sheets.state.owner, undefined);
  }
  await assert.rejects(withRecoverableArtworkLock(journal, destination, noDrive,
    () => trackCoordinatedWorkbookWrite(async () => { throw Error('uncertain write'); }), sheets.call),
  { code: 'MASTER_INPUT_COORDINATION_WRITE_UNCERTAIN' });
  assert.ok(sheets.state.owner);
});

test('an acknowledged attempt without a verified Drive receipt retains the lock on ordinary exit', { skip: !supported }, async context => {
  const { journal } = scratch(context);
  const sheets = fakeSheets();
  await assert.rejects(withRecoverableArtworkLock(journal, destination, noDrive, async owner => {
    const claim = journal.reserve(key, operation, reserved);
    assert.equal(journal.beginAttempt(key, claim, Date.now(), { owner, evidence }), true);
  }, sheets.call), { code: 'ARTWORK_WORKBOOK_RECOVERY_REQUIRED' });
  assert.equal(sheets.state.deletes.length, 0);
});

test('the protected window prevents acquisition and leaves metadata untouched', { skip: !supported }, async context => {
  const { journal } = scratch(context);
  const original = record('artwork');
  const sheets = fakeSheets(original);
  await assert.rejects(runInUnattendedWindow(() => Date.parse('2026-12-18T22:15:00Z'),
    () => withRecoverableArtworkLock(journal, destination, noDrive, async () => assert.fail(), sheets.call)), { code: 'PRODUCTION_WINDOW' });
  assert.deepEqual(sheets.state.owner, original);
  assert.equal(sheets.state.deletes.length, 0);
});

