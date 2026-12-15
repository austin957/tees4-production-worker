import assert from 'node:assert/strict';
import { test } from 'node:test';
import { completeTrackedProduction } from '../src/pipeline-sheet-completion.js';
import { markTrackedMasterInput, pendingIntegrationHeaders, savePendingIntegration } from '../src/pending-integrations.js';
import type { PendingIntegration, TrackedCompletionSheet } from '../src/pending-integrations.js';
import type { MockupifyJournal } from '../src/mockupify-writer-model.js';
import { review, shop } from './mockupify-writer-fixture.js';

const clock = () => Date.parse('2026-01-02T18:00:00Z');
const record: PendingIntegration = { artworkSku: '000123', productSku: '000123-320', title: 'Fixture design',
  designer: 'Fixture artist', sourceRow: 25, productGid: 'gid://shopify/Product/9999',
  shopDomain: shop.domain, completedAt: clock(), synchronizedAt: clock(), correlationId: 'fixture-correlation' };

function fixture() {
  // A fixture layout deliberately differs from production column positions.
  const headers = ['Product SKU', 'Flash Prints DTF Upload?', 'Artwork SKU', 'TeeInBlue Completed?', 'Tees-4 Completed', 'Shopify Completed'];
  let source: string[] | undefined = [record.productSku, 'Pending', record.artworkSku, '', '', ''];
  const backlog: unknown[][] = [[...pendingIntegrationHeaders]];
  const inserted = new Set<string>();
  const calls: string[] = [];
  let rejectInsert = false;
  let dropInsertResponse = false;
  let rejectMaster = false;
  let journal = { plan: { source: { title: record.title }, review: { ...review, designerAttribution: record.designer },
    stars: { artworkApprovalDigest: 'fixture-artwork-proof' } }, revision: 0 } as MockupifyJournal;
  const sheet: TrackedCompletionSheet = {
    ensureBacklog: async () => {},
    readBacklog: async () => structuredClone(backlog),
    insertBacklog: async (key, values) => {
      calls.push('insert');
      if (rejectInsert || inserted.has(key)) throw new Error('Rejected');
      inserted.add(key);
      backlog.push([...values]);
      if (dropInsertResponse) throw new Error('Lost response after commit');
    },
    updateBacklog: async (row, changes) => {
      calls.push('update');
      for (const { column, value } of changes) backlog[row - 1]![column] = value;
    },
    get: async range => {
      if (range === "'Master Input'!1:1") return [[...headers]];
      assert.equal(range, "'Master Input'!25:25");
      return source ? [[...source]] : [];
    },
    putCells: async changes => {
      calls.push('master');
      assert.deepEqual(changes, [{ range: "'Master Input'!E25", value: 'Yes' }, { range: "'Master Input'!F25", value: 'Yes' }]);
      assert.equal(journal.trackedCompletion?.completedAt, undefined);
      assert.equal(typeof journal.trackedCompletion?.backlogVerifiedAt, 'number');
      assert.equal(backlog[1]?.[7], 'Yes');
      if (rejectMaster) throw new Error('Sheet outage');
      source![4] = source![5] = 'Yes';
    },
  };
  const assignment = { shopId: shop.id, productId: record.productGid, artworkSku: record.artworkSku,
    productSku: record.productSku, rowNumber: record.sourceRow, spreadsheetId: 'fixture' };
  const store: Parameters<typeof completeTrackedProduction>[0] = {
    getMockupifyJournal: () => journal,
    hasVerifiedMockupifyDurability: () => true,
    updateMockupifyJournal: updated => {
      assert.equal(updated.revision, journal.revision);
      journal = { ...updated, revision: journal.revision + 1 };
      return journal;
    },
  };
  const complete = (hextomVerified = true, finalSkuVerified?: boolean) => completeTrackedProduction(store, record.correlationId, {
    sheet, clock, guard: () => {}, verify: async () => {
      assert.ok(source, 'An archived source row must not be looked up again');
      return { assignment, hextomVerified, digest: 'fixture-verification',
        skuStage: finalSkuVerified === undefined ? hextomVerified ? 'hextom' : 'base' : finalSkuVerified ? 'final' : 'pending_final',
        ...(finalSkuVerified === undefined ? {} : { finalSkuVerified }) };
    },
  });
  return { complete, sheet, backlog, calls, headers, source: () => source,
    removeSource: () => { source = undefined; }, loseInsertAck: () => { dropInsertResponse = true; },
    rejectInsert: () => { rejectInsert = true; }, rejectMaster: (fail: boolean) => { rejectMaster = fail; } };
}

test('only verified Hextom completion writes the backlog, then exact source headers, with downstream still pending', async () => {
  const f = fixture();
  await assert.rejects(f.complete(false), { code: 'MASTER_INPUT_HEXTOM_NOT_VERIFIED' });
  assert.deepEqual(f.calls, []);
  assert.equal((await f.complete()).status, 'complete');
  assert.deepEqual(f.calls, ['insert', 'master']);
  assert.equal(f.backlog[1]?.[9], 'Pending');
  assert.equal(f.backlog[1]?.[10], 'Pending');
  assert.deepEqual(f.source(), [record.productSku, 'Pending', record.artworkSku, '', 'Yes', 'Yes']);
  f.removeSource();
  assert.equal((await f.complete()).status, 'already_complete');
  assert.deepEqual(f.calls, ['insert', 'master']);
  assert.equal(f.backlog[1]?.[0], record.artworkSku);
  assert.equal(f.backlog[1]?.[1], record.productSku);
  assert.equal(f.backlog[1]?.[5], record.productGid);
});

test('an unverified tracking write never enables source completion', async () => {
  const f = fixture();
  f.rejectInsert();
  await assert.rejects(f.complete(), { code: 'PENDING_INTEGRATIONS_WRITE_UNVERIFIED' });
  assert.deepEqual(f.calls, ['insert']);
  assert.equal(f.source()?.[4], '');
});

test('lost backlog acknowledgement and a source write outage recover without duplicates or overwriting downstream changes', async () => {
  const f = fixture();
  f.loseInsertAck();
  f.rejectMaster(true);
  await assert.rejects(f.complete(), { code: 'MASTER_INPUT_COMPLETION_WRITE_UNVERIFIED' });
  f.backlog[1]![9] = 'Yes';
  f.backlog[1]![11] = 'verified elsewhere';
  f.rejectMaster(false);
  assert.equal((await f.complete()).status, 'complete');
  assert.deepEqual(f.calls, ['insert', 'master', 'master']);
  assert.equal(f.backlog.length, 2);
  assert.equal(f.backlog[1]?.[9], 'Yes');
  assert.equal(f.backlog[1]?.[10], 'Pending');
  assert.equal(f.backlog[1]?.[11], 'verified elsewhere');
});

test('one artwork can have two product records, but duplicate relationship evidence holds', async () => {
  const f = fixture();
  await savePendingIntegration(record, f.sheet, () => {});
  await savePendingIntegration({ ...record, productSku: '000123-235', productGid: 'gid://shopify/Product/10000',
    correlationId: 'other-fixture' }, f.sheet, () => {});
  assert.equal(f.backlog.length, 3);
  f.backlog.push([...f.backlog[1]!]);
  await assert.rejects(f.complete(), { code: 'PENDING_INTEGRATIONS_DUPLICATE' });
  assert.equal(f.source()?.[4], '');
});

test('conflicting Shopify completion headers hold after preserving the tracking row', async () => {
  const f = fixture();
  f.headers.push('Shopify Completion');
  await assert.rejects(f.complete(), { code: 'MASTER_INPUT_COMPLETION_HEADERS' });
  assert.deepEqual(f.calls, ['insert']);
  assert.equal(f.source()?.[4], '');
});

test('an existing verified artwork pointer survives an update and contradictory pointers hold', async () => {
  const f = fixture();
  await savePendingIntegration({ ...record, artworkDriveId: 'fixture-drive', artworkSha256: 'a'.repeat(64) }, f.sheet, () => {});
  await savePendingIntegration(record, f.sheet, () => {});
  assert.equal(f.backlog[1]?.[16], 'fixture-drive');
  assert.equal(f.backlog[1]?.[17], 'a'.repeat(64));
  await assert.rejects(savePendingIntegration({ ...record, artworkDriveId: 'other-drive' }, f.sheet, () => {}),
    { code: 'PENDING_INTEGRATIONS_ARTWORK_CONFLICT' });
});

test('completion matches displayed formula and numeric SKUs while protecting an entered completion formula', async () => {
  const f = fixture();
  let enteredCompletion = '=""';
  let displayedProduct = record.productSku;
  const putCells = [{ range: "'Master Input'!E25", value: 'Yes' }, { range: "'Master Input'!F25", value: 'Yes' }];
  const writes: typeof putCells[] = [];
  const sheet: TrackedCompletionSheet = {
    ...f.sheet,
    get: async (range, render) => {
      if (range === "'Master Input'!1:1") return [[...f.headers]];
      assert.equal(range, "'Master Input'!25:25");
      return [[render === 'FORMATTED_VALUE' ? displayedProduct : '=C25&"-320"', 'Pending',
        render === 'FORMATTED_VALUE' ? record.artworkSku : 123, '', render === 'FORMATTED_VALUE' && enteredCompletion === '=""'
          ? '' : enteredCompletion, enteredCompletion === 'Yes' ? 'Yes' : '']];
    },
    putCells: async changes => {
      writes.push(changes);
      enteredCompletion = 'Yes';
    },
  };

  await assert.rejects(markTrackedMasterInput(record, sheet, () => {}), { code: 'MASTER_INPUT_COMPLETION_CONFLICT' });
  enteredCompletion = '';
  displayedProduct = '000124-320';
  await assert.rejects(markTrackedMasterInput(record, sheet, () => {}), { code: 'MASTER_INPUT_COMPLETION_ROW_CHANGED' });
  assert.deepEqual(writes, []);

  displayedProduct = record.productSku;
  await markTrackedMasterInput(record, sheet, () => {});
  await markTrackedMasterInput(record, sheet, () => {});
  assert.deepEqual(writes, [putCells]);
});

test('verified direct Shopify SKUs complete Sheets without Hextom and preserve the tracking row across retries', async () => {
  const f = fixture();
  await assert.rejects(f.complete(false, false), { code: 'MASTER_INPUT_FINAL_SKUS_NOT_VERIFIED' });
  assert.deepEqual(f.calls, []);
  f.rejectMaster(true);
  await assert.rejects(f.complete(false, true), { code: 'MASTER_INPUT_COMPLETION_WRITE_UNVERIFIED' });
  f.rejectMaster(false);
  assert.equal((await f.complete(false, true)).status, 'complete');
  assert.deepEqual(f.calls, ['insert', 'master', 'master']);
  assert.equal(f.backlog.length, 2);
  assert.deepEqual(f.backlog[1]?.slice(9, 11), ['Pending', 'Pending']);
});
