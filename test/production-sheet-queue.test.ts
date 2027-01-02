import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backup } from 'node:sqlite';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { mockupifyDigest } from '../src/mockupify-writer-model.js';
import type { MockupifyJournal, SupervisedSourceRow } from '../src/mockupify-writer-model.js';
import type { AdmissionPolicy } from '../src/production-admission-policy.js';
import type { ProductionItem } from '../src/production-discovery.js';
import type { ProductionRegistry } from '../src/production-registry.js';
import { SheetQueueCheckpoint } from '../src/production-sheet-checkpoint.js';
import { assertQueueRegistry, assertQueueSource, candidateSkuSet, outstandingQueueExports, selectSheetQueue,
  sourceFingerprint, verifyCandidateSkuOwners } from '../src/production-sheet-queue.js';
import { masterInput } from '../src/sheets.js';
import { ShopifyReadonlyClient } from '../src/shopify-readonly.js';
import type { ProductRead } from '../src/shopify-readonly.js';

const row = (n: number, overrides: Partial<SupervisedSourceRow> = {}): SupervisedSourceRow => ({
  sourceRow: n, artworkSku: String(n), productSku: `${n}-202`, garment: 'Fixture shirt', completion: null,
  title: 'Fixture art', sheetArtworkName: 'Fixture art.png', description: 'Fixture text', vendor: 'Fixture artist',
  tags: 'fixture', rawColors: 'Blue', ...overrides,
});
const registry: ProductionRegistry = { bindings: [], dispatches: [], exports: [] };
const policy = { creationWindow: true, templates: [{ id: 10679, garment: 'Fixture shirt' }] } as AdmissionPolicy;
const item = (source: SupervisedSourceRow) => ({
  id: source.productSku!, productSku: source.productSku, artworkSku: source.artworkSku,
  source: { kind: 'live', digest: mockupifyDigest([masterInput, [source]]), rowNumbers: [source.sourceRow], columnI: source.completion },
  state: 'AWAITING_EXPORT', exportAssessment: 'NO_MATCH_IN_COMPLETE_SCAN', dispatches: [], observations: [], issues: [],
}) as unknown as ProductionItem;

function select(current: SupervisedSourceRow[], reconciled = current, mutate?: (items: ProductionItem[]) => void) {
  const items = reconciled.map(item);
  mutate?.(items);
  const source = new Map(reconciled.map(row => [mockupifyDigest([masterInput, [row]]), [row]]));
  return selectSheetQueue(current, items, () => source, registry, policy, new Map());
}

test('selects in spreadsheet order and preserves completed, mapping, and sibling holds', () => {
  const rows = [row(12, { completion: 'Yes' }), row(13, { completion: 'Yes' }), row(14, { rawColors: null }),
    row(15), row(16), row(17)];
  const result = select(rows.reverse(), undefined, items => {
    const sibling = items.find(item => item.productSku === '15-202')!;
    sibling.potentialDuplicate = true;
    sibling.issues = ['PREPARATION_COMPLETED_TITLE_MATCH'];
  });
  assert.deepEqual(result.ordered.map(entry => entry.productSku), ['16-202', '17-202']);
  assert.equal(result.entries.get('12-202')?.state, 'complete');
  assert.equal(result.entries.get('14-202')?.issue, 'PREPARATION_COLOR_EVIDENCE');
  assert.equal(result.entries.get('15-202')?.issue, 'PREPARATION_COMPLETED_TITLE_MATCH');
});

test('rebinds a moved row but refuses duplicate, newly changed, and completed source', () => {
  const old = row(20);
  const moved = { ...old, sourceRow: 32 };
  assert.equal(sourceFingerprint(old), sourceFingerprint(moved));
  assert.equal(assertQueueSource(old, [moved]), moved);
  const result = select([moved], [old]).ordered[0]!;
  assert.equal(result.item?.source?.rowNumbers[0], 32);
  assert.equal(result.item?.source?.digest, mockupifyDigest([masterInput, [moved]]));
  assert.equal(select([old, moved], [old]).entries.get('20-202')?.issue, 'PREPARATION_DUPLICATE_SOURCE_SKU');
  assert.equal(select([{ ...old, rawColors: 'White' }], [old]).entries.get('20-202')?.issue, 'PREPARATION_PERIODIC_SOURCE_CHANGED');
  assert.throws(() => assertQueueSource(old, [{ ...old, completion: 'Yes' }]), { code: 'PREPARATION_SOURCE_CHANGED' });
});

test('an outstanding export occupies the slot through spreadsheet completion and unresolved writes stop admission', () => {
  const open = { plan: { correlation: { correlationId: 'fixture' } },
    claims: { start_export: { state: 'acknowledged' } }, exportId: 101, skuHandoff: {} } as MockupifyJournal;
  const uncertain = { ...open, claims: { start_export: { state: 'uncertain' } }, exportId: null } as MockupifyJournal;
  const complete = { ...open, trackedCompletion: { completedAt: 123 } } as MockupifyJournal;
  assert.deepEqual(outstandingQueueExports([open, uncertain, complete]), [open, uncertain]);
  assert.throws(() => assertQueueRegistry({ ...registry, exports: [{ journal: uncertain, history: [] }] }),
    { code: 'PIPELINE_RECONCILE_REQUIRED' });
  assert.throws(() => assertQueueRegistry({ ...registry, dispatches: [{ id: 'd', productId: 'p', kind: 'initial', settled: false }] }),
    { code: 'PIPELINE_RECONCILE_REQUIRED' });
});

test('only exactly verified terminal historical holds remain outside the active export slot', () => {
  const old = {
    plan: { correlation: { correlationId: 'ced0c5fb5cf84e39f7ac7c0fd503ac12a84c47aafcdbb7f14d377d9a8be6b47a' } },
    claims: { start_export: { state: 'acknowledged' } }, exportId: 20216, exportTerminal: true,
    skuHandoff: {},
  } as MockupifyJournal;
  const verified = [old.plan.correlation.correlationId];
  const ordinary = { ...old, plan: { correlation: { correlationId: 'different' } } } as MockupifyJournal;
  const pending = { ...old, exportTerminal: false };
  const uncertain = { ...old, claims: { start_export: { state: 'uncertain' } } } as MockupifyJournal;
  assert.deepEqual(outstandingQueueExports([old, ordinary, pending, uncertain], verified), [ordinary, pending, uncertain]);
  assert.deepEqual(outstandingQueueExports([old]), [old]);
});

test('checkpoint survives backup and restart, rebinds movement and expires affected evidence', async t => {
  const root = mkdtempSync(join(tmpdir(), 'tees4-sheet-checkpoint-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'checkpoint.sqlite');
  const copy = join(root, 'copy.sqlite');
  const old = row(20);
  const entry = select([old]).ordered[0]!;
  let journal = new SheetQueueCheckpoint(path);
  const evidence = { finalSkus: ['20-202-Blue-M'], owners: 0, verifiedAt: 11, shopId: 'fixture' };
  journal.record(entry, 12, evidence, undefined, true);
  journal.close();
  const db = new DatabaseSync(path, { readOnly: true });
  try { await backup(db, copy); }
  finally { db.close(); }
  journal = new SheetQueueCheckpoint(copy);
  try {
    journal.record(select([{ ...old, sourceRow: 32 }], [old]).ordered[0]!, 13);
    assert.equal(journal.read(entry.workbookId, entry.productSku)?.rowNumber, 32);
    assert.equal(journal.lastAttempt(entry, 13), 12);
    assert.deepEqual(journal.read(entry.workbookId, entry.productSku)?.evidence, evidence);
    journal.record(select([{ ...old, rawColors: 'White' }], [old]).entries.get(entry.productSku)!, 14);
    assert.equal(journal.read(entry.workbookId, entry.productSku)?.evidence, undefined);
    assert.equal(journal.lastAttempt(entry, 14), undefined);
  } finally { journal.close(); }
});

test('a new workbook row can enter preflight without inventing a negative catalog receipt', () => {
  const fresh = row(22);
  const result = selectSheetQueue([fresh], [], () => new Map(), registry, policy, new Map(), undefined, true);
  assert.equal(result.ordered[0]?.item?.exportAssessment, 'INSUFFICIENT_EVIDENCE');
  assert.equal(result.ordered[0]?.maintenanceDigest, undefined);
});

test('a separate process exits after checkpointing and restart preserves the exact advisory identity', t => {
  const root = mkdtempSync(join(tmpdir(), 'tees4-sheet-checkpoint-exit-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'checkpoint.sqlite');
  const entry = select([row(20)]).ordered[0]!;
  const module = new URL('../src/production-sheet-checkpoint.js', import.meta.url);
  const child = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e',
    `const { SheetQueueCheckpoint } = await import(process.argv[1]);
     const checkpoint = new SheetQueueCheckpoint(process.argv[2]);
     checkpoint.record(JSON.parse(process.argv[3]), 100, undefined, undefined, true);
     process.exit(27);`, module.href, path, JSON.stringify(entry)], { encoding: 'utf8' });
  assert.equal(child.status, 27, child.stderr);
  const restarted = new SheetQueueCheckpoint(path);
  try {
    assert.equal(restarted.lastAttempt(entry, 101), 100);
    assert.equal(restarted.read(entry.workbookId, entry.productSku)?.evidence, undefined);
    assert.throws(() => assertQueueSource(entry.row, [{ ...entry.row, rawColors: 'changed after exit' }]),
      { code: 'PREPARATION_SOURCE_CHANGED' });
  } finally { restarted.close(); }
});

const shop = { id: 'gid://shopify/Shop/9', domain: 'fixture.myshopify.com' };
const target = '20-202-Blue-M';
const owner = { id: 'gid://shopify/ProductVariant/10', sku: target, product: { id: 'gid://shopify/Product/11' } };
const config = { shopId: shop.id, domain: shop.domain, clientId: 'fixture', clientSecret: 'fixture', version: '2026-10' };
const identity = { shop: { id: shop.id, myshopifyDomain: shop.domain },
  currentAppInstallation: { accessScopes: [{ handle: 'read_products' }] } };
const page = (nodes: unknown[], cursor: string | null, warnings: unknown[] = []) => ({
  data: { productVariants: { nodes, pageInfo: { hasNextPage: cursor !== null, endCursor: cursor } } },
  extensions: { search: [{ warnings }] },
});

test('paginates Shopify SKU filters, filters inexact search results and rejects warnings and partial results', async () => {
  const make = (pages: unknown[]) => new ShopifyReadonlyClient(config, async (url, init) => {
    if (String(url).includes('/oauth/access_token')) return Response.json({ access_token: 'fixture', expires_in: 86400 });
    const request = JSON.parse(String(init?.body));
    if (request.query.includes('Tees4ReadIdentity')) return Response.json({ data: identity }, { headers: { 'X-Shopify-API-Version': '2026-10' } });
    assert.equal(new Headers(init?.headers).get('Shopify-Search-Query-Debug'), '1');
    assert.equal(request.variables.search, `sku:"${target}"`);
    return Response.json(pages.shift(), { headers: { 'X-Shopify-API-Version': '2026-10' } });
  });
  const fuzzy = { ...owner, id: 'gid://shopify/ProductVariant/12', sku: target.toLowerCase() };
  assert.deepEqual(await make([page([fuzzy], 'first'), page([owner], null)]).exactSkuOwners([target]),
    [{ variantId: owner.id, productId: owner.product.id, sku: target }]);
  assert.deepEqual(await make([page([], null)]).exactSkuOwners([target]), []);
  await assert.rejects(make([page([], null, [{ message: 'ignored filter' }])]).exactSkuOwners([target]),
    { code: 'SHOPIFY_SKU_SEARCH_WARNING' });
  await assert.rejects(make([page([owner], 'first'), page([], null)]).exactSkuOwners([target]));
  await assert.rejects(make([{ ...page([], null), errors: [{ message: 'partial' }] }]).exactSkuOwners([target]),
    { code: 'SHOPIFY_GRAPHQL' });
});

test('verifies exact owners directly and stops on changes, missing search entries, or invalid variant projections', async () => {
  const recorded = { productId: owner.product.id, variantId: owner.id, sku: target };
  const product = { id: owner.product.id, variants: [{ id: owner.id, sku: target }] } as ProductRead;
  const reader = {
    verifyShop: async () => ({ ...shop, scopes: [], apiVersion: '2026-10' }),
    exactSkuOwners: async () => [recorded],
    product: async () => product,
  };
  assert.deepEqual(await verifyCandidateSkuOwners(reader, shop, [target]), [recorded]);
  let calls = 0;
  await assert.rejects(verifyCandidateSkuOwners({ ...reader, exactSkuOwners: async () => ++calls === 1 ? [recorded] : [] },
    shop, [target]), { code: 'SHOPIFY_CANDIDATE_CHANGED' });
  await assert.rejects(verifyCandidateSkuOwners({ ...reader,
    product: async () => ({ ...product, variants: [{ id: owner.id, sku: 'changed', selectedOptions: [] }] }),
  }, shop, [target]), { code: 'SHOPIFY_CANDIDATE_CHANGED' });
  assert.deepEqual(candidateSkuSet('20-202', [{ Color: 'Blue', Size: 'M' }]).finalSkus, [target]);
  assert.throws(() => candidateSkuSet('20-202', [{ Color: 'Blue', Size: 'M' }, { Color: 'Blue', Size: 'M' }]));
});

test('variant delta uses complete verified Shopify pagination, including variant changes without a new product timestamp', async () => {
  const since = Date.parse('2026-12-22T12:00:00Z');
  const version = new Date(since + 1000).toISOString();
  const requestCursors: unknown[] = [];
  const read = new ShopifyReadonlyClient(config, async (url, init) => {
    if (String(url).includes('/oauth/access_token')) return Response.json({ access_token: 'fixture', expires_in: 86400 });
    const headers = { 'X-Shopify-API-Version': '2026-10' };
    const request = JSON.parse(String(init?.body));
    if (request.query.includes('Tees4ReadIdentity')) return Response.json({ data: identity }, { headers });
    assert.equal(new Headers(init?.headers).get('Shopify-Search-Query-Debug'), '1');
    assert.match(request.variables.search, /^updated_at:>=/u);
    requestCursors.push(request.variables.after);
    return Response.json(request.variables.after === null ? page([{ ...owner, updatedAt: version }], 'second') :
      page([{ ...owner, id: 'gid://shopify/ProductVariant/11', updatedAt: version }], null), { headers });
  });
  assert.deepEqual(await read.changedVariantOwners(since), [owner.id, 'gid://shopify/ProductVariant/11']
    .map(variantId => ({ variantId, productId: owner.product.id, updatedAt: version })));
  assert.deepEqual(requestCursors, [null, 'second']);
});

test('variant prefix lookup checks the literal boundary and retains unknown suffixes', async () => {
  const read = new ShopifyReadonlyClient(config, async (url, init) => {
    if (String(url).includes('/oauth/access_token')) return Response.json({ access_token: 'fixture', expires_in: 86400 });
    const headers = { 'X-Shopify-API-Version': '2026-10' };
    const request = JSON.parse(String(init?.body));
    if (request.query.includes('Tees4ReadIdentity')) return Response.json({ data: identity }, { headers });
    assert.equal(request.variables.search, 'sku:"20-202" OR sku:20-202-*');
    return Response.json(page([owner, { ...owner, sku: '20-2020-Wrong', id: 'gid://shopify/ProductVariant/11' }], null), { headers });
  });
  assert.deepEqual(await read.variantSkuPrefixOwners(['20-202']), [{ productId: owner.product.id, variantId: owner.id, sku: target }]);
  await assert.rejects(read.variantSkuPrefixOwners(['20-*']), { code: 'SHOPIFY_SKU_COVERAGE_INVALID' });
});

test('indexed selection retains conflicts from SKU-less physical rows and duplicate queue items', () => {
  const a = row(543);
  assert.equal(select([a, row(543, { productSku: null })]).entries.get(a.productSku!)?.issue, 'PREPARATION_DUPLICATE_SOURCE_SKU');
  assert.equal(select([a], [a, a]).ordered.length, 0);
});

test('local cycle report separates outcomes from target issues, excludes interval end and suppresses raw log lines', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cycle-summary-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const base = join(dir, 'cycle-' + 'a'.repeat(32));
  const at = Date.parse('2026-12-24T15:15:00-06:00');
  writeFileSync(base + '.stdout.json', JSON.stringify({ throughput: { observedAt: at }, outcome: 'ZERO_SHOPIFY_COMPLETIONS' }));
  writeFileSync(base + '.stderr.log', [
    'ignored private detail',
    JSON.stringify({ at, event: 'phase_c_target', state: 'started' }),
    JSON.stringify({ at, event: 'phase_c_target', state: 'held', issue: 'EXPORT_SAFETY_MARGIN', sku: 'private' }),
    JSON.stringify({ at: at + 1, event: 'phase_c_target', state: 'advanced' }),
    ...[2, 8].map(elapsedMs => JSON.stringify({ at, stage: 'TEST', state: 'completed', elapsedMs })),
  ].join('\n'));
  const result = spawnSync(process.execPath, ['scripts/production-cycle-summary.mjs', dir,
    new Date(at).toISOString(), new Date(at + 1).toISOString()], { encoding: 'utf8' });
  assert.equal(result.status, 0);
  assert.doesNotMatch(result.stdout, /private/);
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.outcomes, { ZERO_SHOPIFY_COMPLETIONS: 1 });
  assert.deepEqual(report.targetResults, { EXPORT_SAFETY_MARGIN: 1 });
  assert.deepEqual(report.stages.TEST, { count: 2, medianMs: 5 });
});

test('only terminal acknowledged linked color-policy handoffs can release export capacity', () => {
  const j = { plan: { productionRow: { finalSkuPolicy: 'product-color-v1' }, correlation: { productSku: 'fixture', artworkSku: 'art' },
    review: { shop: { id: 'shop' } } }, exportId: 100, exportTerminal: true, exportStatus: 'validated_for_binding_review',
    claims: { start_export: { state: 'acknowledged' } }, shopifyProductGid: 'gid',
    shopifyCreationVerification: { exportId: 100, productGid: 'gid' }, skuHandoff: { exportId: 100,
      assignment: { productSku: 'fixture', artworkSku: 'art', productId: 'gid', shopId: 'shop' }, variants: [{ variantId: 'v' }] }
  } as unknown as MockupifyJournal;
  assert.deepEqual(outstandingQueueExports([j]), []);
  for (const change of [{ exportTerminal: false }, { shopifyProductGid: 'wrong' }, { exportId: 99 },
    { claims: { start_export: { state: 'uncertain' } } }, { publicationObserved: true }, { directFinalization: { claimedAt: 1 } }]) {
    assert.equal(outstandingQueueExports([{ ...j, ...change } as MockupifyJournal]).length, 1);
  }
});

import { artworkDiscoverySnapshot } from '../src/production-sheet-queue.js';
import { orderGroupTurns, prepareGroupTurn, recoveredTurns, soloPrefix } from '../src/production-export-group.js';
import { sharedArtworkCandidates } from '../src/production-sheet-queue.js';
import { isSkippableAdmissionIssue } from '../src/production-mockupify-authorized-cycle.js';

test('new rows require real fresh discovery before dispatch and moved rows preserve the discovery evidence', () => {
  const old = row(20);
  const moved = { ...old, sourceRow: 44 };
  const actual = item(old);
  const items: ProductionItem[] = [];
  const queue = { snapshot: () => ({ scan: { status: 'complete', shopId: 'shop', finishedAt: 1 }, coverage: { complete: true }, items }),
    readSourceObservations: () => new Map([[actual.source!.digest, [old]]]) } as unknown as Parameters<typeof artworkDiscoverySnapshot>[0];
  const view = (r = moved, now = 2) => artworkDiscoverySnapshot(queue, r, 'shop', now);
  assert.equal(select([moved], []).ordered.length, 0);
  assert.throws(() => view());
  items.push(actual);
  assert.deepEqual(view().items[0]!.source!.rowNumbers, [44]);
  assert.deepEqual(actual.source!.rowNumbers, [20]);
  assert.throws(() => view({ ...moved, title: 'unrelated' }));
  assert.throws(() => view(moved, 100000000));
  items.push(actual);
  assert.throws(() => view());
});

test('invalid PNG and corrupt cache turn the whole group behind untouched FIFO peers only before registration', () => {
  for (const code of ['ARTWORK_PNG_INVALID', 'MOCKUPIFY_PREPARATION_INVALID']) {
    assert.ok(isSkippableAdmissionIssue(code));
    const ordered = select([row(20), row(21), row(22), row(23)]).ordered;
    orderGroupTurns(ordered, [ordered.slice(0, 2), ordered.slice(2)], new Map([['21-202', { at: 1 }]]));
    assert.deepEqual(ordered.map(e => e.row.sourceRow), [22, 23, 20, 21]);
  }
  assert.equal(isSkippableAdmissionIssue('MOCKUPIFY_WRITE_UNCERTAIN'), false);
});

test('group turns discard held siblings, preserve FIFO and stop on provider deferral', async () => {
  const entries = select(Array.from({ length: 8 }, (_, i) => row(20 + i))).ordered;
  const groups = [0, 2, 4, 6].map(i => entries.slice(i, i + 2));
  const ordered = [...entries];
  const seen: number[] = [];
  const picked = await prepareGroupTurn(ordered, groups, async group => {
    seen.push(group[0]!.row.sourceRow);
    return group === groups[1] ? group : undefined;
  });
  assert.deepEqual(seen, [20, 22]);
  assert.deepEqual(picked, groups[1]);
  assert.equal(ordered[0], entries[2]);
  const deferred = [...entries];
  await assert.rejects(prepareGroupTurn(deferred, groups, async () => { throw Error('MOCKUPIFY_RATE_LIMITED'); }), /RATE_LIMITED/);
  assert.deepEqual(deferred, entries);
  await prepareGroupTurn(deferred, groups, async () => undefined);
  assert.deepEqual(deferred, groups[3]);
  const singleton = [entries[7]!, ...entries.slice(0, 6)];
  await prepareGroupTurn(singleton, groups.slice(0, 3), async () => assert.fail('skip FIFO'));
  assert.equal(singleton.length, 7);
});

test('standing FIFO covers every approved garment and keeps unsupported, completed and held rows out', () => {
  const templates = [
    [10679, 'Adult Shirt', '202'], [10681, 'Adult Sweatshirt', '320'], [10684, "Women's Shirt", '213'],
    [10683, 'Adult LongSleeve Shirt', '202LS'], [10680, 'Youth Shirt', '235'], [10682, 'Youth Sweatshirt', '320Y'],
  ] as const;
  const rows = templates.map(([, garment, suffix], i) => {
    const art = i < 2 ? '100' : i >= 4 ? '200' : String(i + 20);
    return row(i + 20, { garment, artworkSku: art, productSku: art + '-' + suffix });
  });
  rows.push(row(12, { garment: 'Adult Tank Top' }), row(13, { garment: 'Adult Shirt', rawColors: null }),
    row(14, { garment: 'Adult Shirt', completion: 'Yes' }));
  const items = rows.map(item);
  const sources = new Map(rows.map(r => [mockupifyDigest([masterInput, [r]]), [r]]));
  const result = selectSheetQueue(rows.reverse(), items, () => sources, registry, {
    ...policy, creationWindow: true, templates: templates.map(([id, garment]) => ({ id, garment })),
  } as AdmissionPolicy, new Map(), r => r.garment === 'Youth Shirt');
  const groups = sharedArtworkCandidates(result);
  orderGroupTurns(result.ordered, groups, new Map());
  assert.deepEqual(result.ordered.map(e => e.row.sourceRow), [20, 21, 22, 23, 24, 25]);
  assert.equal(result.entries.get('12-202')?.issue, 'PHASE_C_UNSUPPORTED_GARMENT');
  assert.equal(result.entries.get('13-202')?.issue, 'PREPARATION_COLOR_EVIDENCE');
  assert.equal(result.entries.get('14-202')?.state, 'complete');
  assert.deepEqual(groups.map(g => g.map(e => e.templateId)), [[10680, 10682], [10679, 10681]]);
  const attempts = new Map([['100-202', { at: 1 }]]);
  orderGroupTurns(result.ordered, groups, attempts);
  assert.deepEqual(soloPrefix(result.ordered, groups, new Map()).map(r => r.sourceRow), [22, 23]);
  attempts.set('22-213', { at: 2 });
  attempts.set('23-202LS', { at: 3 });
  orderGroupTurns(result.ordered, groups, attempts);
  assert.deepEqual(result.ordered.map(e => e.row.sourceRow), [24, 25, 20, 21, 22, 23]);
});

test('whole-family hold then isolated color hold reranks only surviving rows on turn three', async () => {
  const rows = select([20, 21, 22, 23, 24].map(i => row(i))).ordered;
  const groups = [rows.slice(0, 2), rows.slice(2)];
  const picked = await prepareGroupTurn<number>(rows, groups, async group => {
    if (group === groups[0]) return undefined;
    if (group.length === 3) return { colorHold: group[1]! };
    return group.map(e => e.row.sourceRow);
  });
  assert.deepEqual(picked, [22, 24]);
  assert.deepEqual(groups.map(g => g.length), [2, 3]);
});

test('an isolated template color hold rebuilds the remaining family before registration', async () => {
  const rows = select([row(20), row(21), row(22), row(23)]).ordered;
  const groups = [rows.slice(0, 4)];
  const visited: number[][] = [];
  const picked = await prepareGroupTurn<number>(rows, groups, async members => {
    visited.push(members.map(e => e.row.sourceRow));
    if (members.length === 4) return { colorHold: members[1]! };
    return members.map(e => e.row.sourceRow);
  });
  assert.deepEqual(visited, [[20,21,22,23], [20,22,23]]);
  assert.deepEqual(picked, [20,22,23]);
  assert.deepEqual(rows.map(e => e.row.sourceRow), picked);
});

test('an interrupted checkpoint rotates a family and preserves independent solo fallback', () => {
  const rows = select([row(20), row(21), row(22)]).ordered;
  const groups = [rows.slice(0, 2)];
  assert.deepEqual(soloPrefix(rows, groups, new Map(), false).map(e => e.sourceRow), [22]);
  const turns = recoveredTurns(rows, new Map([['21-202', { at: 1 }], ['22-202', { at: 2 }]]),
    { lastAttempt: entry => entry.productSku === '21-202' ? 3 : undefined }, 4);
  orderGroupTurns(rows, groups, turns);
  assert.deepEqual(rows.map(e => e.row.sourceRow), [22, 20, 21]);
});

test('an earlier solo is not displaced by a group, and a later solo cannot overtake one', () => {
  const rows = select(Array.from({ length: 5 }, (_, i) => row(20 + i))).ordered;
  const groups = [rows.slice(1, 3)];
  orderGroupTurns(rows, groups, new Map());
  assert.deepEqual(soloPrefix(rows, groups, new Map()).map(r => r.sourceRow), [20]);
  orderGroupTurns(rows, groups, new Map([['20-202', { at: 1 }]]));
  assert.deepEqual(soloPrefix(rows, groups, new Map()), []);
  assert.deepEqual(rows.map(e => e.row.sourceRow), [21, 22, 23, 24, 20]);
});

test('prior supplier or title evidence cannot grant priority or authorize an ambiguous export', async () => {
  const rows = select(Array.from({ length: 6 }, (_, i) => row(20 + i))).ordered;
  const groups = [0, 2, 4].map(i => rows.slice(i, i + 2));
  rows[1]!.row.title = 'Jolly Jingle Bow';
  rows[1]!.row.rawColors = '01, 57';
  const attempts = new Map([[rows[2]!.productSku, { at: 2 }], [rows[4]!.productSku, { at: 1 }]]);
  orderGroupTurns(rows, groups, attempts);
  assert.deepEqual(rows.map(e => e.row.sourceRow), [20, 21, 24, 25, 22, 23]);
  const visited: number[] = [];
  await assert.rejects(prepareGroupTurn(rows, groups, async group => {
    visited.push(group[0]!.row.sourceRow);
    if (group === groups[0]) throw new Error('PREPARATION_MOCKUPIFY_RECONCILIATION_REQUIRED');
    return undefined;
  }), /PREPARATION_MOCKUPIFY_RECONCILIATION_REQUIRED/);
  assert.deepEqual(visited, [20]);
  assert.equal(isSkippableAdmissionIssue('PREPARATION_MOCKUPIFY_RECONCILIATION_REQUIRED'), false);
});
