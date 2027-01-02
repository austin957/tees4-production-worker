import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { GoogleAuth } from 'google-auth-library';
import { trackCoordinatedWorkbookWrite, verifyReadOwner, withMasterInputCoordination } from '../src/master-input-coordination.js';
import { runProductionCommand } from '../src/production-cli.js';
import { runInUnattendedWindow } from '../src/production-schedule.js';

const affiliateSource = readFileSync(new URL('../../docs/affiliate-master-input-coordination/MasterInputCoordination.gs', import.meta.url), 'utf8');
const coordinationId = 2_147_483_647;
const coordinationKey = 'tees4_master_input_lock_v1';
type Metadata = { metadataId: number; metadataKey: string; metadataValue: string };
type Filter = { developerMetadataLookup: Partial<Metadata> };

function workbook() {
  const metadata = new Map<number, Metadata>();
  const rows = ['historical row'];
  let loseAcquire = false;
  let loseWrite = false;
  let loseRelease = false;
  let createCount = 0;
  let minutes = '1400';
  function found(filter: Filter) {
    return [...metadata.values()].filter(record => Object.entries(filter.developerMetadataLookup)
      .every(([key, value]) => record[key as keyof Metadata] === value));
  }
  function search(data: { dataFilters: Filter[] }) {
    return { matchedDeveloperMetadata: found(data.dataFilters[0]!).map(developerMetadata => ({ developerMetadata })) };
  }
  function batchUpdate(data: { requests: Array<{
    createDeveloperMetadata?: { developerMetadata: Metadata };
    deleteDeveloperMetadata?: { dataFilter: Filter };
    append?: string;
  }> }) {
    return { replies: data.requests.map(request => {
      if (request.createDeveloperMetadata) {
        createCount++;
        const record = request.createDeveloperMetadata.developerMetadata;
        if (metadata.has(record.metadataId)) throw Error('duplicate metadata ID');
        metadata.set(record.metadataId, record);
        if (loseAcquire) { loseAcquire = false; throw Error('lost acquire response'); }
        return { createDeveloperMetadata: { developerMetadata: record } };
      }
      if (request.deleteDeveloperMetadata) {
        const deletedDeveloperMetadata = found(request.deleteDeveloperMetadata.dataFilter);
        for (const record of deletedDeveloperMetadata) metadata.delete(record.metadataId);
        if (loseRelease) { loseRelease = false; throw Error('lost release response'); }
        return { deleteDeveloperMetadata: { deletedDeveloperMetadata } };
      }
      assert(request.append);
      rows.push(request.append);
      if (loseWrite) { loseWrite = false; throw Error('lost write response'); }
      return {};
    }) };
  }
  const affiliate = runInNewContext(affiliateSource + '\nwithAffiliateMasterInputCoordination_;', {
    Utilities: { getUuid: randomUUID, formatDate: () => minutes },
    Sheets: { Spreadsheets: { batchUpdate, DeveloperMetadata: { search } } },
  }) as (book: { getId: () => string }, run: (append: (requests: unknown[]) => void) => void) => { deferred?: string } | undefined;
  return {
    call: async <T>(path: string, data: unknown) => (path.endsWith(':search')
      ? search(data as Parameters<typeof search>[0])
      : batchUpdate(data as Parameters<typeof batchUpdate>[0])) as T,
    affiliate: (run: Parameters<typeof affiliate>[1]) => affiliate({ getId: () => 'scratch' }, run),
    loseNextAcquire: () => { loseAcquire = true; },
    loseNextWrite: () => { loseWrite = true; },
    loseNextRelease: () => { loseRelease = true; },
    setMinute: (value: string) => { minutes = value; },
    get createCount() { return createCount; },
    metadata, rows,
  };
}

test('bounded read requires the exact current Worker fence before and after the read', async () => {
  const book = workbook();
  const control = new AbortController();
  let changed = false;
  const call = async <T>(path: string, data: object, signal?: AbortSignal): Promise<T> => {
    if (signal) {
      assert.equal(path, '/developerMetadata/' + coordinationId);
      const record = book.metadata.get(coordinationId)!;
      return (changed ? { ...record, metadataValue: 'worker:1798776000000:' + randomUUID() } : record) as T;
    }
    return book.call(path, data);
  };
  await withMasterInputCoordination('worker', async () => {
    await verifyReadOwner(control.signal);
    changed = true;
    await assert.rejects(verifyReadOwner(control.signal), { code: 'MASTER_INPUT_COORDINATION_CONFLICT' });
    control.abort();
    await assert.rejects(verifyReadOwner(control.signal), { name: 'AbortError' });
  }, call);
  assert.equal(book.createCount, 1);
  assert.deepEqual(book.rows, ['historical row']);
});

test('the scheduled completion-only route defers before opening the journal when Artwork owns the workbook', async t => {
  const sheets = workbook();
  const now = () => Date.parse('2026-12-19T10:00:00-06:00');
  t.mock.method(GoogleAuth.prototype, 'getClient', async () => ({
    request: async ({ url, data }: { url: string; data: unknown }) => ({ data: await sheets.call(url, data) }),
  }));
  await runInUnattendedWindow(now, () => withMasterInputCoordination('artwork', async () => {
    const owner = sheets.metadata.get(coordinationId)?.metadataValue;
    assert.match(owner ?? '', /^artwork:/);
    const result = await runProductionCommand('production-mockupify-authorized-cycle', [], {
      execute: true, admit: true, candidate: 'fixture-sku', 'completion-only-export': '3',
    }, { TEES4_SCHEDULED_PRODUCT_CYCLE: 'true', TEES4_DATABASE: resolve('fixture-worker.sqlite'),
      TEES4_PRODUCTION_QUEUE_DATABASE: resolve('fixture-queue.sqlite') }, now);
    assert.partialDeepStrictEqual(result, { results: [{ state: 'deferred', issue: 'MASTER_INPUT_BUSY', holder: 'artwork' }] });
    assert.equal(sheets.metadata.get(coordinationId)?.metadataValue, owner);
  }, sheets.call));
  assert.equal(sheets.metadata.size, 0);
});

test('the scheduled spreadsheet-first route reads the source without taking an Artwork-owned workbook fence', async t => {
  const sheets = workbook();
  const now = () => Date.parse('2026-12-19T10:00:00-06:00');
  let reads = 0;
  t.mock.method(GoogleAuth.prototype, 'getClient', async () => ({
    request: async ({ url, data, method }: { url: string; data: unknown; method?: string }) => {
      if (method === 'GET') {
        reads++;
        assert.match(sheets.metadata.get(coordinationId)?.metadataValue ?? '', /^artwork:/u);
        return { data: { values: [['Artwork Name', 'Product Title', 'Product Description', 'Vendor', 'Product', 'Colors', 'Tags',
          'Product SKU', 'Tees-4 Completed', '', 'Artwork SKU']] } };
      }
      return { data: await sheets.call(url, data) };
    },
  }));
  await runInUnattendedWindow(now, () => withMasterInputCoordination('artwork', async () => {
    const owner = sheets.metadata.get(coordinationId)?.metadataValue;
    const result = await runProductionCommand('production-mockupify-authorized-cycle', [], { execute: true, admit: true },
      { TEES4_SCHEDULED_PRODUCT_CYCLE: 'true', TEES4_SPREADSHEET_FIRST_QUEUE: 'true',
        TEES4_DATABASE: resolve('fixture-worker.sqlite'), TEES4_PRODUCTION_QUEUE_DATABASE: resolve('fixture-queue.sqlite') }, now);
    assert.partialDeepStrictEqual(result, { results: [{ state: 'deferred', issue: 'MASTER_INPUT_BUSY', holder: 'artwork' }] });
    assert.equal(sheets.metadata.get(coordinationId)?.metadataValue, owner);
  }, sheets.call));
  assert.equal(reads, 1);
});

test('long Worker discovery excludes the actual Apps Script implementation and Artwork, then the importer can retry', async () => {
  const sheets = workbook();
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const run = withMasterInputCoordination('worker', async () => {
    const first = [...sheets.rows];
    started.resolve();
    await resume.promise;
    assert.deepEqual(sheets.rows, first);
  }, sheets.call);
  await started.promise;
  for (let i = 0; i < 3; i++) {
    assert.equal(sheets.affiliate(() => assert.fail('Importer read or append while discovery is active'))?.deferred, 'MASTER_INPUT_BUSY');
  }
  const artwork = await withMasterInputCoordination('artwork', async () => assert.fail('Artwork overlapped'), sheets.call);
  assert.equal(artwork.acquired, false);
  resume.resolve();
  assert.equal((await run).acquired, true);
  sheets.affiliate(write => write([{ append: 'one verified submission' }]));
  assert.deepEqual(sheets.rows, ['historical row', 'one verified submission']);
  assert.equal(sheets.metadata.size, 0);
});

test('an active importer excludes the Worker and ordinary Worker retry sees all committed rows', async () => {
  const sheets = workbook();
  let deferred: ReturnType<typeof withMasterInputCoordination> | undefined;
  sheets.affiliate(write => {
    deferred = withMasterInputCoordination('worker', async () => assert.fail('Discovery overlapped'), sheets.call);
    write([{ append: 'verified submission' }]);
  });
  await assert.rejects(deferred!, { code: 'MASTER_INPUT_COORDINATION_UNKNOWN' });
  const read = await withMasterInputCoordination('worker', async () => [...sheets.rows], sheets.call);
  assert.deepEqual(read, { acquired: true, value: ['historical row', 'verified submission'] });
});

test('lost acquisition responses require readback of the original owner in both clients', async () => {
  const sheets = workbook();
  sheets.loseNextAcquire();
  assert.equal((await withMasterInputCoordination('worker', async () => 1, sheets.call)).acquired, true);
  sheets.loseNextAcquire();
  sheets.affiliate(write => write([{ append: 'one write' }]));
  assert.equal(sheets.createCount, 2);
  assert.deepEqual(sheets.rows, ['historical row', 'one write']);
});

test('lost business-write responses retain the lock even if existing recovery catches the exception', async () => {
  const sheets = workbook();
  await assert.rejects(withMasterInputCoordination('worker', async () => {
    await trackCoordinatedWorkbookWrite(async () => { throw new Error('uncertain Sheets acknowledgement'); }).catch(() => {});
  }, sheets.call), { code: 'MASTER_INPUT_COORDINATION_WRITE_UNCERTAIN' });
  assert.equal(sheets.affiliate(() => assert.fail('unsettled Worker write'))?.deferred, 'MASTER_INPUT_BUSY');

  const other = workbook();
  other.loseNextWrite();
  assert.throws(() => other.affiliate(write => {
    try { write([{ append: 'possibly committed' }]); } catch { /* Existing importer stores a pending checkpoint. */ }
  }), /MASTER_INPUT_COORDINATION_WRITE_UNCERTAIN/u);
  assert.equal((await withMasterInputCoordination('worker', async () => assert.fail('unsettled importer write'), other.call)).acquired, false);
  assert.deepEqual(other.rows, ['historical row', 'possibly committed']);
});

test('a stale owner survives restart, and exact recovery cannot delete a replacement owner', async () => {
  const sheets = workbook();
  const record = { metadataId: coordinationId, metadataKey: coordinationKey,
    metadataValue: 'affiliate:1000000000000:' + randomUUID() };
  sheets.metadata.set(coordinationId, record);
  const attempt = await withMasterInputCoordination('worker', async () => assert.fail('time-based lock theft'), sheets.call);
  assert.deepEqual(attempt, { acquired: false, holder: 'affiliate', heldSince: 1_000_000_000_000 });
  const approvedDelete = { requests: [{ deleteDeveloperMetadata: { dataFilter: { developerMetadataLookup: record } } }] };
  await sheets.call(':batchUpdate', approvedDelete);
  const restarted = await withMasterInputCoordination('worker', async () => {
    await sheets.call(':batchUpdate', approvedDelete);
    assert.equal(sheets.metadata.size, 1);
  }, sheets.call);
  assert.equal(restarted.acquired, true);
});

test('an unrelated owner and unavailable acquisition fail closed, and source-change exceptions still propagate', async () => {
  const sheets = workbook();
  sheets.metadata.set(coordinationId, { metadataId: coordinationId, metadataKey: 'foreign', metadataValue: 'keep me' });
  await assert.rejects(withMasterInputCoordination('worker', async () => assert.fail(), sheets.call), { code: 'MASTER_INPUT_COORDINATION_CONFLICT' });
  assert.throws(() => sheets.affiliate(() => assert.fail()), /MASTER_INPUT_COORDINATION_CONFLICT/u);
  assert.equal(sheets.metadata.get(coordinationId)?.metadataValue, 'keep me');
  await assert.rejects(withMasterInputCoordination('worker', async () => assert.fail(), async () => { throw Error('offline'); }),
    { code: 'MASTER_INPUT_COORDINATION_UNKNOWN' });
  const clear = workbook();
  await assert.rejects(withMasterInputCoordination('worker', async () => { throw Error('PRODUCTION_SOURCE_CHANGED'); }, clear.call),
    /PRODUCTION_SOURCE_CHANGED/u);
  assert.equal(clear.metadata.size, 0);
});

test('an uncertain release reports a failure without retrying, and protected time admits neither client', async () => {
  const sheets = workbook();
  sheets.loseNextRelease();
  await assert.rejects(withMasterInputCoordination('worker', async () => 1, sheets.call),
    { code: 'MASTER_INPUT_COORDINATION_RELEASE_UNKNOWN' });
  assert.equal(sheets.metadata.size, 0);
  assert.equal(sheets.createCount, 1);

  sheets.setMinute('1615');
  assert.equal(sheets.affiliate(() => assert.fail('affiliate blackout'))?.deferred, 'PRODUCTION_WINDOW');
  await assert.rejects(runInUnattendedWindow(() => Date.parse('2026-12-17T22:15:00Z'), () =>
    withMasterInputCoordination('worker', async () => assert.fail('worker blackout'), sheets.call)),
  { code: 'PRODUCTION_WINDOW' });
  assert.equal(sheets.createCount, 1);
});

import { syncShopifyBlockers } from '../src/pending-integrations.js';

function blockerFixture(formula = true, sku = '1234567890-202LS') {
  const book = workbook();
  const result = { sku, state: 'held', issue: 'SHOPIFY_TRANSIENT' };
  const header = ['Product SKU', 'Tees-4 Completed', '', 'Artwork SKU', '', '', '', '', '', 'Shopify Blocker'];
  const row = [sku, '', '', '1234567890', '', '', '', '', '', ''];
  const calls: unknown[] = [];
  let reads = 0;
  const options = { duplicate: false, move: false, lose: false, ignore: false };
  const sheet = {
    async get(range: string, render?: string) {
      assert.equal(range, "'Master Input'!H:Q");
      assert(book.metadata.has(coordinationId));
      reads++;
      const data = [...row];
      if (render === 'FORMULA' && formula) data[0] = '=K2&"-202LS"';
      if (render === 'FORMATTED_VALUE' && data[9]?.startsWith('=')) data[9] = '';
      return [header, ...(options.move && reads > 2 ? [[]] : []), data, ...(options.duplicate ? [data] : [])];
    },
    async putCells(cells: { range: string; value: string }[]) {
      assert(book.metadata.has(coordinationId));
      calls.push(cells);
      if (!options.ignore) row[9] = cells[0]!.value;
      if (options.lose) throw Error('lost POST');
    },
  };
  const run = (completed = false, rowNumber = 2) => withMasterInputCoordination('worker', () =>
    syncShopifyBlockers(sheet, [result], new Map(completed ? [[sku, { artworkSku: sku.split('-')[0]!, rowNumber }]] : []), () => {}), book.call);
  return { run, book, row, result, calls, options };
}

for (const formula of [true, false]) test('verified blocker and completion release the lock, formula=' + formula, async () => {
  const f = blockerFixture(formula);
  await f.run();
  assert.deepEqual(f.calls, [[{ range: "'Master Input'!Q2", value: 'Shopify temporarily unavailable (SHOPIFY_TRANSIENT)' }]]);
  assert.equal(f.book.metadata.size, 0);
  await f.run();
  assert.equal(f.calls.length, 1);
  f.row[1] = 'Yes';
  await f.run(true);
  assert.deepEqual(f.calls[1], [{ range: "'Master Input'!Q2", value: '' }]);
  assert.equal(f.book.metadata.size, 0);
});

test('blockers skip duplicate, mismatched, formula-protected, manual and deferred rows', async () => {
  for (const kind of ['duplicate', 'artwork', 'formula', 'note', 'deferred']) {
    const f = blockerFixture();
    if (kind === 'duplicate') f.options.duplicate = true;
    if (kind === 'artwork') f.row[3] = '999';
    if (kind === 'formula') f.row[9] = '=""';
    if (kind === 'note') f.row[9] = 'owner note';
    if (kind === 'deferred') f.result.issue = 'PHASE_C_CYCLE_CANDIDATE_LIMIT';
    await f.run();
    assert.equal(f.calls.length, 0);
    assert.equal(f.book.metadata.size, 0);
  }
});

test('pre-dispatch row movement releases without writing', async () => {
  const f = blockerFixture();
  f.options.move = true;
  await assert.rejects(f.run(), { code: 'SHOPIFY_BLOCKER_WRITE_UNVERIFIED' });
  assert.equal(f.calls.length + f.book.metadata.size, 0);
});

test('ambiguous blocker POST or missing readback fences replay', async () => {
  for (const key of ['lose', 'ignore'] as const) {
    const f = blockerFixture();
    f.options[key] = true;
    await assert.rejects(f.run(), { code: 'MASTER_INPUT_COORDINATION_WRITE_UNCERTAIN' });
    assert.equal(f.book.metadata.size, 1);
    assert.equal((await f.run()).acquired, false);
    assert.equal(f.calls.length, 1);
  }
});

test('lost release after verified blocker never replays the write', async () => {
  const f = blockerFixture();
  f.book.loseNextRelease();
  await assert.rejects(f.run(), { code: 'MASTER_INPUT_COORDINATION_RELEASE_UNKNOWN' });
  await f.run();
  assert.equal(f.calls.length, 1);
});

test('do not create ambiguous bare codes or overwrite manual codes', async () => {
  const f = blockerFixture();
  f.result.issue = 'UNKNOWN_PROVIDER_ISSUE';
  await f.run();
  f.row[9] = 'SHOPIFY_TRANSIENT';
  f.row[1] = 'Yes';
  await f.run(true);
  assert.equal(f.calls.length, 0);
});

test('completed receipt cleans an owned blocker only on its bound row', async () => {
  const f = blockerFixture();
  f.result.issue = 'PHASE_C_TEMPLATE_REVIEW_EXPIRED';
  await f.run();
  f.row[1] = 'Yes';
  await f.run(true, 8);
  assert.equal(f.calls.length, 1);
  await f.run(true);
  await f.run(true);
  assert.deepEqual(f.calls[1], [{ range: "'Master Input'!Q2", value: '' }]);
  assert.equal(f.calls.length, 2);
});

test('6240 never receives a blocker write or cleanup', async () => {
  const f = blockerFixture(false, '3596288524-320');
  f.row[3] = '3596288524';
  await f.run();
  f.row[1] = 'Yes';
  f.row[9] = 'Shopify temporarily unavailable (SHOPIFY_TRANSIENT)';
  await f.run(true);
  assert.equal(f.calls.length, 0);
});

import { blockerCompletionBindings, pendingIntegrationKey } from '../src/pending-integrations.js';
import type { MockupifyJournal } from '../src/mockupify-writer-model.js';
import { masterInput } from '../src/sheets.js';
test('blocker cleanup requires one exact independently journaled receipt and honors poll scope', () => {
  const policy = { digest: 'policy', shopId: 'shop' };
  const assignment = { productSku: '1234567890-202LS', artworkSku: '1234567890', productId: 'gid://shopify/Product/12345',
    shopId: policy.shopId, rowNumber: 18, spreadsheetId: masterInput.spreadsheetId };
  const receipt = { key: pendingIntegrationKey(assignment), verificationDigest: 'a'.repeat(64),
    firstVerifiedAt: 1, backlogVerifiedAt: 2, completedAt: 3 };
  const event = { event: 'tracked_master_input_completion', ...receipt, productSku: assignment.productSku,
    artworkSku: assignment.artworkSku, productGid: assignment.productId, sourceRow: 19 };
  const journal = { plan: { correlation: { ...assignment, correlationId: 'fixture' }, productionRow: { standingPolicyDigest: policy.digest } },
    skuHandoff: { assignment }, trackedCompletion: receipt, shopifyProductGid: assignment.productId } as unknown as MockupifyJournal;
  const check = (rows = [journal], events = [event], scope?: Set<string>) =>
    blockerCompletionBindings(rows, () => events, policy, scope, 4);
  assert.equal(check().get(assignment.productSku)?.rowNumber, 19);
  assert.equal(check([journal, journal]).size, 0);
  assert.equal(check([journal], [event, event]).size, 0);
  assert.equal(check([journal], [{ ...event, productGid: 'other' }]).size, 0);
  assert.equal(check([journal], [event], new Set()).size, 0);
  assert.equal(check([journal], []).size, 0);
  receipt.completedAt = 1;
  assert.equal(check([journal], [{ ...event, ...receipt }]).size, 0);
  receipt.completedAt = 3;
  receipt.key = 'wrong';
  assert.equal(check([journal], [{ ...event, ...receipt }]).size, 0);
});
