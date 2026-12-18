import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { GoogleAuth } from 'google-auth-library';
import { trackCoordinatedWorkbookWrite, withMasterInputCoordination } from '../src/master-input-coordination.js';
import { runProductionCommand } from '../src/production-cli.js';
import { runInUnattendedWindow } from '../src/production-schedule.js';
import { ArtworkUploadJournal } from '../src/artwork-upload-journal.js';
import { Store } from '../src/store.js';

const metadataId = 2_147_483_647;
const metadataKey = 'tees4_master_input_lock_v1';
const clock = () => Date.parse('2026-12-17T19:00:00Z');
type Metadata = { metadataId: number; metadataKey: string; metadataValue: string };
type Filter = { developerMetadataLookup: Partial<Metadata> };
type Batch = { requests: Array<{ createDeveloperMetadata?: { developerMetadata: Metadata };
  deleteDeveloperMetadata?: { dataFilter: Filter } }> };

function fixture(initial?: Metadata) {
  let owner = initial;
  const requests: string[] = [];
  const find = (filter: Filter) => owner && Object.entries(filter.developerMetadataLookup)
    .every(([key, value]) => owner?.[key as keyof Metadata] === value) ? [owner] : [];
  async function call<T>(path: string, data: object): Promise<T> {
    if (path.endsWith('/developerMetadata:search')) {
      requests.push('search');
      return { matchedDeveloperMetadata: find((data as { dataFilters: Filter[] }).dataFilters[0]!)
        .map(developerMetadata => ({ developerMetadata })) } as T;
    }
    assert.ok(path.endsWith(':batchUpdate'));
    return { replies: (data as Batch).requests.map(request => {
      if (request.createDeveloperMetadata) {
        requests.push('create');
        assert.equal(request.createDeveloperMetadata.developerMetadata.metadataId, metadataId);
        assert.equal(request.createDeveloperMetadata.developerMetadata.metadataKey, metadataKey);
        if (owner) throw Error('duplicate metadata ID');
        owner = request.createDeveloperMetadata.developerMetadata;
        return { createDeveloperMetadata: { developerMetadata: owner } };
      }
      requests.push('delete');
      assert.ok(request.deleteDeveloperMetadata);
      const deletedDeveloperMetadata = find(request.deleteDeveloperMetadata.dataFilter);
      if (deletedDeveloperMetadata.length) owner = undefined;
      return { deleteDeveloperMetadata: { deletedDeveloperMetadata } };
    }) } as T;
  }
  return { call, requests, owner: () => owner };
}

test('the scheduled Artwork upload defers before discovery or an upload attempt while the importer owns the workbook', async context => {
  const scratch = mkdtempSync(join(tmpdir(), 'tees4-artwork-lock-'));
  context.after(() => rmSync(scratch, { recursive: true, force: true }));
  const database = join(scratch, 'worker.sqlite');
  const queue = join(scratch, 'queue.sqlite');
  const journal = join(scratch, 'artwork.sqlite');
  new Store(database).close();
  new ArtworkUploadJournal(journal).close();
  const original = { metadataId, metadataKey, metadataValue: `affiliate:1000000000000:${randomUUID()}` };
  const sheets = fixture(original);
  context.mock.method(GoogleAuth.prototype, 'getClient', async () => ({
    request: async ({ url, data }: { url: string; data: object }) => {
      assert.match(url, /\/spreadsheets\/1UxdIY03ICu5t2G0fEo0nor6-giAEF4xdMuNEvYN_JMM(?:\/developerMetadata:search|:batchUpdate)$/u);
      return { data: await sheets.call(url, data) };
    },
  }));
  const result = await runProductionCommand('production-artwork-run', [], { scheduled: true, upload: true }, {
    TEES4_DATABASE: database, TEES4_PRODUCTION_QUEUE_DATABASE: queue, TEES4_ARTWORK_UPLOAD_JOURNAL: journal,
    TEES4_ARTWORK_DRIVE_UPLOAD_ENABLED: 'true', TEES4_PIPELINE_UNATTENDED_ENABLED: 'false',
  }, clock);
  assert.deepEqual(result, { outcome: 'MASTER_INPUT_BUSY', holder: 'affiliate', heldSince: 1_000_000_000_000 });
  assert.deepEqual(sheets.requests, ['create', 'search']);
  assert.deepEqual(sheets.owner(), original);
  assert.equal(existsSync(queue), false);
  const persisted = new ArtworkUploadJournal(journal, true);
  try { assert.equal(persisted.workbookOwner(original.metadataValue), undefined); }
  finally { persisted.close(); }
  const registry = new Store(database, { existing: true });
  try {
    const lock = registry.productionPipeline.acquire();
    registry.productionPipeline.release(lock);
  } finally { registry.close(); }
});

test('an uncertain write in the Artwork scope retains the lock and fences both roles until exact-owner recovery', async () => {
  const sheets = fixture();
  await assert.rejects(withMasterInputCoordination('artwork', async () => {
    await trackCoordinatedWorkbookWrite(async () => { throw Error('response lost after dispatch'); }).catch(() => {});
  }, sheets.call), { code: 'MASTER_INPUT_COORDINATION_WRITE_UNCERTAIN' });
  const owner = sheets.owner()!;
  assert.match(owner.metadataValue, /^artwork:/u);
  const recover = (identity: Metadata) => sheets.call(':batchUpdate', {
    requests: [{ deleteDeveloperMetadata: { dataFilter: { developerMetadataLookup: identity } } }],
  });
  await recover({ ...owner, metadataValue: `artwork:1000000000000:${randomUUID()}` });
  assert.deepEqual(sheets.owner(), owner);
  for (const role of ['worker', 'artwork'] as const) {
    const result = await withMasterInputCoordination(role, async () => assert.fail('protected work started'), sheets.call);
    assert.equal(result.acquired, false);
  }
  await recover(owner);
  assert.deepEqual(await withMasterInputCoordination('artwork', async () => 'recovered', sheets.call), { acquired: true, value: 'recovered' });
  assert.equal(sheets.owner(), undefined);
});

test('an interrupted Artwork process leaves metadata behind and a later run cannot take over', async context => {
  const scratch = mkdtempSync(join(tmpdir(), 'tees4-artwork-interrupt-'));
  context.after(() => rmSync(scratch, { recursive: true, force: true }));
  const file = join(scratch, 'metadata.json');
  const entry = new URL('../src/master-input-coordination.js', import.meta.url).href;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { writeFileSync } from 'node:fs';
    const { withMasterInputCoordination } = await import(process.argv[1]);
    await withMasterInputCoordination('artwork', async () => process.exit(23), async (path, body) => {
      const record = body.requests[0].createDeveloperMetadata.developerMetadata;
      writeFileSync(process.argv[2], JSON.stringify(record), { flag: 'wx' });
      return { replies: [{ createDeveloperMetadata: { developerMetadata: record } }] };
    });
  `, entry, file], { encoding: 'utf8', timeout: 10_000 });
  assert.equal(child.status, 23, child.stderr);
  const original = JSON.parse(readFileSync(file, 'utf8')) as Metadata;
  const sheets = fixture(original);
  assert.equal((await withMasterInputCoordination('artwork', async () => assert.fail('replayed interrupted work'), sheets.call)).acquired, false);
  assert.deepEqual(sheets.owner(), original);
  assert.deepEqual(sheets.requests, ['create', 'search']);
});

test('the Artwork scope propagates source changes and still observes the protected window', async () => {
  const sheets = fixture();
  await assert.rejects(withMasterInputCoordination('artwork', async () => { throw Error('PRODUCTION_SOURCE_CHANGED'); }, sheets.call), /PRODUCTION_SOURCE_CHANGED/u);
  assert.equal(sheets.owner(), undefined);
  await assert.rejects(runInUnattendedWindow(() => Date.parse('2026-12-17T22:15:00Z'), () =>
    withMasterInputCoordination('artwork', async () => assert.fail('Artwork began during blackout'), sheets.call)), { code: 'PRODUCTION_WINDOW' });
  assert.deepEqual(sheets.requests, ['create', 'delete']);
});
