import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { mockupifyDigest } from '../src/mockupify-writer-model.js';
import { verifyLegacyDiscoveryProcesses } from '../src/discovery-process.js';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { SupervisedSourceRow } from '../src/mockupify-writer-model.js';
import { WorkerError } from '../src/model.js';
import { emptyCoverage, observeCatalog } from '../src/production-catalog.js';
import { runProductionCommand } from '../src/production-cli.js';
import { discoverProduction, prepareArtworkCatalog } from '../src/production-discovery.js';
import { withoutBatchStages } from '../src/batch-stages.js';
import { ProductionQueue } from '../src/production-queue.js';
import type { planProductionQueue } from '../src/production-queue-plan.js';
import { readProductionRegistry } from '../src/production-registry.js';
import type { ProductionRegistry } from '../src/production-registry.js';
import type { ProductBinding } from '../src/product-bindings.js';
import { masterInput } from '../src/sheets.js';
import { ShopifyReadonlyClient } from '../src/shopify-readonly.js';
import type { ProductRead } from '../src/shopify-readonly.js';
import { shopifyRecoverySchema, shopifySkuSchema } from '../src/store-schema.js';
import { Store } from '../src/store.js';

const shopId = 'gid://shopify/Shop/1';
const productId = 'gid://shopify/Product/10';
const duplicateId = 'gid://shopify/Product/11';
const otherId = 'gid://shopify/Product/12';
const base = '00017-G1';
const date = Date.parse('2026-07-10T20:00:00Z');
const sourceRow = (sourceRow = 2, productSku = base, artworkSku = '00017'): SupervisedSourceRow => ({
  sourceRow, productSku, artworkSku, completion: null, sheetArtworkName: 'Fixture artwork.png',
  title: 'Fixture artwork', description: 'Description', vendor: 'Attribution', tags: 'fixture', garment: 'Tank', rawColors: 'Blue, Green',
});
const product = (skus: (string | null)[] = [base, base], tags = ['adjust'], id = productId): ProductRead => ({
  id, status: 'ACTIVE', tags, title: 'Fixture artwork', vendor: 'Attribution', handle: 'fixture-artwork', productType: 'Tank',
  createdAt: '2026-07-01T00:00:00Z', updatedAt: '2026-07-02T00:00:00Z', publishedAt: null,
  options: [
    { id: 'option1', name: 'Color', position: 1, values: ['Blue', 'Green'] },
    { id: 'option2', name: 'Size', position: 2, values: ['Large'] },
  ],
  variants: ['Blue', 'Green'].map((color, index) => ({ sku: skus[index] ?? null, id: `gid://shopify/ProductVariant/${index + 1}`,
    selectedOptions: [{ name: 'Color', value: color }, { name: 'Size', value: 'Large' }] })),
});
const finals = [`${base}-Blue-Large`, `${base}-Green-Large`];
const binding = (snapshot = product(), status: ProductBinding['status'] = 'approved', sku = base): ProductBinding => ({
  spreadsheetId: masterInput.spreadsheetId, rowNumber: 2, productSku: sku, artworkSku: '00017', shopId, productId: snapshot.id,
  id: `fixture-binding-${snapshot.id}`, status, createdAt: date, updatedAt: date, shopifySnapshot: snapshot,
  confirmation: status === 'approved' ? { by: 'Fixture owner', source: 'fixture export', at: date } : null,
});

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'tees4-phase-a-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'queue.sqlite');
  const worker = join(dir, 'worker.sqlite');
  const env = { TEES4_PRODUCTION_QUEUE_DATABASE: path, TEES4_DATABASE: worker, TEES4_MOCKUPIFY_EXPORT_MARGIN_MINUTES: '10' };
  const state = {
    now: date, rows: [sourceRow()], registry: { bindings: [], exports: [], dispatches: [] } as ProductionRegistry,
    products: new Map<string, ProductRead>(), calls: [] as string[],
  };
  const evidence = {
    shopId,
    async readSource() { return structuredClone(state.rows); },
    readRegistry() { return structuredClone(state.registry); },
    shopify: {
      async verifyShop() { return { id: shopId, domain: 'fixture.myshopify.com', scopes: ['read_products'], apiVersion: '2026-10' }; },
      async catalog(progress?: (pages: number, products: number) => void) {
        const index = [...state.products.values()].map(({ id, updatedAt }) => ({ id, updatedAt }));
        progress?.(1, index.length);
        return index;
      },
      async product(id: string) {
        state.calls.push(id);
        const current = state.products.get(id);
        if (!current) throw new WorkerError('SHOPIFY_PRODUCT_NOT_FOUND', 'Fixture product is missing.');
        return structuredClone(current);
      },
    },
  };
  const run = async (override: Partial<typeof evidence> = {}) => {
    const queue = new ProductionQueue(path);
    try { return (await discoverProduction(queue, { ...evidence, ...override }, () => state.now)).items; }
    finally { queue.close(); }
  };
  return { dir, path, worker, env, state, evidence, run };
}

test('Artwork catalog preparation leaves the queue untouched and rechecks index and source before publishing', async t => {
  const { state, evidence, path } = fixture(t);
  state.products.set(productId, product());
  const queue = new ProductionQueue(path);
  try {
    const clock = () => state.now;
    const before = queue.snapshot();
    const prepared = await prepareArtworkCatalog(queue, evidence, clock, withoutBatchStages);
    assert.deepEqual(queue.snapshot(), before);
    assert.equal(state.calls.length, 1);
    const snapshot = await discoverProduction(queue, evidence, clock, withoutBatchStages, prepared);
    assert.equal(snapshot.scan?.status, 'complete');
    assert.equal(state.calls.length, 1, 'the fenced phase repeats the index without the wide product scan');

    const stale = await prepareArtworkCatalog(queue, evidence, clock, withoutBatchStages);
    state.products.set(productId, { ...product(), updatedAt: '2026-07-10T19:00:00Z' });
    await assert.rejects(discoverProduction(queue, evidence, clock, withoutBatchStages, stale), { code: 'SHOPIFY_CATALOG_CHANGED' });
    const current = await prepareArtworkCatalog(queue, evidence, clock, withoutBatchStages);
    state.registry.bindings.push(binding());
    await assert.rejects(discoverProduction(queue, evidence, clock, withoutBatchStages, current), { code: 'PRODUCTION_REGISTRY_CHANGED' });
    const sourcePrepared = await prepareArtworkCatalog(queue, evidence, clock, withoutBatchStages);
    let reads = 0;
    await assert.rejects(discoverProduction(queue, { ...evidence, readSource: async () => [sourceRow(++reads)] },
      clock, withoutBatchStages, sourcePrepared), { code: 'PRODUCTION_SOURCE_CHANGED' });
  } finally { queue.close(); }
});

test('discovers independent garments across artwork, using exact SKU strings and stable work IDs', async t => {
  const { state, run, path } = fixture(t);
  state.rows = [sourceRow(), sourceRow(3, '00017-G2'), sourceRow(7, '00018-G1', '00018'),
    { ...sourceRow(8), productSku: null }, { ...sourceRow(9, '00019-G1'), sheetArtworkName: null }];
  const first = await run();
  const again = await run();
  assert.deepEqual(again, first);
  assert.equal(new Set(first.map(item => item.id)).size, 5);
  assert.equal(first.filter(item => item.state === 'AWAITING_EXPORT').length, 3);
  assert.deepEqual(first.find(item => item.productSku === '00017-G2')?.source?.rowNumbers, [3]);
  assert.equal(first.filter(item => item.state === 'AWAITING_SOURCE').length, 2);
  using db = new DatabaseSync(path, { readOnly: true });
  assert.equal(db.prepare('SELECT count(*) AS total FROM production_source_evidence').get()?.total, 5);
  assert.equal(db.prepare('SELECT count(*) AS total FROM production_queue').get()?.total, 5);
});

test('retains source evidence when rows disappear and recovers it after a failed scan and restart', async t => {
  const { state, evidence, run, path } = fixture(t);
  const sibling = '00017-G2';
  state.rows.push(sourceRow(3, sibling));
  const offline = { ...evidence.shopify, async catalog() { throw new WorkerError('FIXTURE_THROTTLED', 'Fixture'); } };
  await assert.rejects(run({ shopify: offline }), { code: 'FIXTURE_THROTTLED' });
  state.rows = [];
  state.registry.bindings = [binding()];
  state.products.set(productId, product(finals, []));
  const items = await run();
  const completed = items.find(item => item.productSku === base)!;
  assert.equal(completed.state, 'COMPLETED');
  assert.equal(completed.source?.kind, 'archived');
  assert.deepEqual(completed.source?.rowNumbers, [2]);
  assert.match(completed.source?.reference ?? '', /^master-input:[a-f0-9]{64}$/);
  assert.equal(items.find(item => item.productSku === sibling)?.state, 'AWAITING_SOURCE');
  using db = new DatabaseSync(path, { readOnly: true });
  const stored = db.prepare('SELECT rows FROM production_source_evidence WHERE digest = ?').get(completed.source!.digest);
  assert.deepEqual(JSON.parse(stored!.rows as string), [sourceRow()]);
});

test('classifies duplicates, conflicting approved bindings, and metadata-only candidates without binding guesses', async t => {
  const { state, run } = fixture(t);
  const first = product();
  const second = product([base, base], ['adjust'], duplicateId);
  state.products.set(first.id, first).set(second.id, second);
  let items = await run();
  assert.equal(items.length, 1);
  assert.equal(items[0]?.state, 'MANUAL_REVIEW');
  assert.deepEqual(items[0]?.observations.map(observation => observation.productId), [first.id, second.id]);
  assert.equal(items[0]?.shopifyProductId, null);
  assert.deepEqual(state.calls, [first.id, second.id]);
  state.registry.bindings = [binding(first), binding(second)];
  items = await run();
  assert.deepEqual(items[0]?.issues, ['AMBIGUOUS_SHOPIFY_BINDING']);
  state.registry.bindings = [];
  state.rows = [{ ...sourceRow(), vendor: 'Different vendor', productSku: 'NEW-SKU' }];
  const titleOnly = { ...product(['supplier-blue', 'supplier-green'], ['adjust'], otherId), vendor: 'Unrelated vendor' };
  state.products.set(otherId, titleOnly);
  items = await run();
  const proposed = items.find(item => item.productSku === 'NEW-SKU');
  assert.equal(proposed?.state, 'MANUAL_REVIEW');
  assert.equal(proposed?.shopifyProductId, null);
  assert.ok(proposed?.candidates?.[0]?.reasons.includes('TITLE_MATCH'));
});

test('a proposed binding or an exact title and vendor only queues independent owner review', async t => {
  const { state, run } = fixture(t);
  const candidate = product(['supplier-blue', 'supplier-green']);
  state.products.set(productId, candidate);
  let item = (await run())[0]!;
  assert.equal(item.state, 'AWAITING_BINDING');
  assert.equal(item.bindingId, null);
  assert.equal(item.lastVerifiedAt, null);
  state.registry.bindings = [binding(candidate, 'proposed')];
  item = (await run())[0]!;
  assert.equal(item.state, 'AWAITING_BINDING');
  assert.equal(item.shopifyProductId, null);
  assert.deepEqual(item.shopifyVariantIds, []);
  assert.equal(item.operatorApprovalRequired, true);
});

test('flags reused Product SKUs and shifted binding rows even if Shopify looks complete', async t => {
  const { state, run } = fixture(t);
  state.registry.bindings = [binding()];
  state.products.set(productId, product(finals, []));
  state.rows.push(sourceRow(3));
  assert.deepEqual((await run())[0]?.issues, ['DUPLICATE_SOURCE_PRODUCT_SKU']);
  state.rows = [sourceRow(3)];
  assert.deepEqual((await run())[0]?.issues, ['BINDING_SOURCE_CONFLICT']);
  state.rows = [sourceRow(2, base, 'other-art')];
  assert.deepEqual((await run())[0]?.issues, ['HISTORICAL_ARTWORK_SKU_CONFLICT']);
});

test('requires exact Color and Size, complete variant identities, and exact lowercase adjust lifecycle evidence', async t => {
  const { state, run } = fixture(t);
  state.registry.bindings = [binding()];
  const scenarios = [
    { snapshot: product([base, null]), columnI: null, state: 'PRE_HEXTOM' },
    { snapshot: product(), columnI: 'Yes', state: 'HEXTOM_PENDING' },
    { snapshot: product([finals[0]!, base]), columnI: 'Yes', state: 'HEXTOM_PENDING', issue: 'PARTIALLY_TRANSFORMED' },
    { snapshot: product([finals[0]!, base], []), columnI: 'Yes', state: 'POST_HEXTOM_REVIEW', issue: 'PARTIALLY_TRANSFORMED' },
    { snapshot: product(finals), columnI: 'Yes', state: 'POST_HEXTOM_REVIEW', issue: 'ADJUST_REMAINS_ON_FINAL_SKUS' },
    { snapshot: product([`${base}-Blue-Large-Blue-Large`, finals[1]!], []), columnI: null,
      state: 'SKU_RECOVERY_REQUIRED', issue: 'DUPLICATE_TRANSFORMATIONS' },
    { snapshot: product([`${base}-Large-Blue`, finals[1]!], []), columnI: 'Yes', state: 'SKU_RECOVERY_REQUIRED', issue: 'UNEXPECTED_SKUS' },
    { snapshot: product([`${base}-Large-Blue`, base]), columnI: 'Yes', state: 'POST_HEXTOM_REVIEW', issue: 'COLUMN_I_YES_WITH_SKU_EXCEPTIONS' },
    { snapshot: product([base, base], []), columnI: null, state: 'MANUAL_REVIEW', issue: 'HEXTOM_STAGE_UNCONFIRMED' },
    { snapshot: product(), columnI: 'yes', state: 'MANUAL_REVIEW', issue: 'INVALID_COLUMN_I' },
    { snapshot: product(finals, ['ADJUST']), columnI: null, state: 'COMPLETED' },
  ];
  for (const scenario of scenarios) {
    state.rows[0]!.completion = scenario.columnI;
    state.products.set(productId, scenario.snapshot);
    const item = (await run())[0]!;
    assert.equal(item.state, scenario.state, JSON.stringify(scenario));
    if (scenario.issue) assert.ok(item.issues.includes(scenario.issue));
    assert.equal(item.lastVerifiedAt, date);
    assert.equal(item.shopifyVariantIds.length, 2);
    assert.equal(item.variants[0]?.expectedSku, finals[0]);
  }
  const replaced = product(finals, []);
  replaced.variants[0]!.id = 'gid://shopify/ProductVariant/99';
  state.products.set(productId, replaced);
  const item = (await run())[0]!;
  assert.deepEqual(item.issues, ['VARIANT_ID_OR_COLOR_SIZE_CHANGED']);
  assert.deepEqual(item.shopifyVariantIds, []);
});

test('uses recorded owner confirmation if a deleted row was never captured, but cannot invent column I', async t => {
  const { state, run } = fixture(t);
  state.rows = [];
  state.registry.bindings = [binding()];
  state.products.set(productId, product());
  assert.deepEqual((await run())[0]?.issues, ['LIVE_SOURCE_REQUIRED_FOR_PREPARATION']);
  state.products.set(productId, product(finals, []));
  const completed = (await run())[0]!;
  assert.equal(completed.state, 'COMPLETED');
  assert.equal(completed.source?.kind, 'approved_binding');
  assert.equal(completed.source?.columnI, null);
});

test('detail drift fails the scan and preserves the prior complete queue and source digest', async t => {
  const { state, evidence, env, run } = fixture(t);
  state.registry.bindings = [binding()];
  state.products.set(productId, product(finals, []));
  const [complete] = await run();
  assert.equal(complete?.state, 'COMPLETED');
  state.now += 1000;
  let reads = 0;
  const changing = { ...evidence.shopify, async product() { return ++reads === 1 ? product(finals, []) : product(); } };
  await assert.rejects(run({ shopify: changing }), { code: 'SHOPIFY_PRODUCT_CHANGED' });
  const coverage = await runProductionCommand('production-coverage', [], {}, env);
  assert.ok('complete' in coverage);
  assert.equal(coverage.complete, false);
  assert.equal(coverage.scan?.status, 'failed');
  assert.equal(coverage.scan?.lastCompleteAt, date);
  assert.equal(coverage.coverage?.issue, 'SHOPIFY_PRODUCT_CHANGED');
  const candidates = await runProductionCommand('production-candidates', [], { sku: base }, env);
  assert.ok('counts' in candidates);
  assert.equal(candidates.results?.[0]?.assessment, 'SCAN_INCOMPLETE');
  assert.equal(candidates.results?.[0]?.source?.digest, complete?.source?.digest);
  const status = await runProductionCommand('production-status', [], {}, env);
  assert.ok('items' in status);
  assert.deepEqual(status.items, [{ ...complete, exportAssessment: 'SCAN_INCOMPLETE' }]);
  assert.equal((await run())[0]?.lastVerifiedAt, date + 1000);
});

test('reads dispatch journals and binding history from SQLite without changing worker evidence', async t => {
  const { worker, state, run } = fixture(t);
  const store = new Store(worker);
  const record = store.createProductBinding(binding(), 'Fixture operator', product(), date - 1000);
  store.recordProductBindingReview(record.id, { event: 'approved', by: 'Fixture owner', source: 'fixture export', at: date });
  store.close();
  using db = new DatabaseSync(worker);
  db.exec(shopifySkuSchema + shopifyRecoverySchema);
  db.prepare('INSERT INTO shopify_sku_plans VALUES (?, ?, ?)').run('initial-plan', record.id, '{}');
  db.prepare('INSERT INTO shopify_sku_approvals VALUES (1, ?, ?)').run('initial-plan', '{}');
  db.prepare(`INSERT INTO shopify_sku_dispatches VALUES ('initial-claim', 'initial-plan', 1, ?, ?, ?, 0)`).run(shopId, productId, date);
  const readRegistry = () => readProductionRegistry(worker, shopId);
  const before = readFileSync(worker);
  state.products.set(productId, product(finals, []));
  let item = (await run({ readRegistry }))[0]!;
  assert.equal(item.state, 'MANUAL_REVIEW');
  assert.deepEqual(item.issues, ['UNRESOLVED_SKU_DISPATCH']);
  assert.deepEqual(item.dispatches, [{ id: 'initial-claim', kind: 'initial', productId, settled: false }]);
  assert.deepEqual(readFileSync(worker), before);
  assert.equal(db.prepare('SELECT count(*) AS total FROM product_binding_events').get()?.total, 2);
  db.prepare('INSERT INTO shopify_sku_events(plan_id, body) VALUES (?, ?)').run('initial-plan',
    JSON.stringify({ event: 'readback', dispatchId: 'initial-claim', status: 'VERIFIED_COMPLETE' }));
  assert.equal((await run({ readRegistry }))[0]?.state, 'COMPLETED');
  state.products.set(productId, product([base, null]));
  assert.deepEqual((await run({ readRegistry }))[0]?.issues, ['INITIAL_DISPATCH_ALREADY_CLAIMED', 'MISSING_SKUS']);
  db.prepare("INSERT INTO shopify_recovery_approvals VALUES (1, 'recovery', '{}')").run();
  db.prepare("INSERT INTO shopify_recovery_dispatches VALUES ('recovery', ?, ?, 1, '{}')").run(shopId, productId);
  state.products.set(productId, product(finals, []));
  item = (await run({ readRegistry }))[0]!;
  assert.equal(item.state, 'MANUAL_REVIEW');
  assert.equal(item.dispatches[1]?.settled, false);
  db.prepare("INSERT INTO shopify_recovery_events(operation_id, body) VALUES ('recovery', ?)")
    .run(JSON.stringify({ event: 'verified_complete' }));
  assert.equal((await run({ readRegistry }))[0]?.state, 'COMPLETED');
  state.products.set(productId, product([base, null], []));
  assert.equal((await run({ readRegistry }))[0]?.issues[0], 'RECOVERY_DISPATCH_ALREADY_CLAIMED');
});

test('status and next actions are offline and defer future writes at the Chicago boundaries', async t => {
  const { state, env, run, path, worker } = fixture(t);
  state.rows.push(sourceRow(3, '00017-G2'));
  state.registry.bindings = [binding()];
  state.products.set(productId, product([base, null]));
  await run();
  const before = readFileSync(path);
  const status = await runProductionCommand('production-status', [], {}, env);
  assert.ok('summary' in status && !('schemaVersion' in status));
  assert.deepEqual(status.summary, { total: 2, awaitingExport: 1, awaitingBinding: 0, awaitingHextom: 0,
    readyForReview: 1, recoveryRequired: 0, completed: 0, blockedOrAmbiguous: 0 });
  const at = async (iso: string) => {
    const report = await runProductionCommand('production-next', [], {}, env, () => Date.parse(iso));
    assert.ok('protectedUntil' in report);
    assert.equal(report.executionAuthorized, false);
    return report;
  };
  const protectedStart = await at('2026-07-10T21:15:00Z');
  assert.equal(protectedStart.protectedUntil, '2026-07-11T03:00:00.000Z');
  assert.equal(protectedStart.items.find(item => item.productSku === base)?.writeDeferral?.code, 'HEXTOM_WINDOW');
  assert.equal(protectedStart.items.find(item => item.productSku === '00017-G2')?.writeDeferral?.code, 'MOCKUPIFY_WINDOW');
  const beforeStart = await at('2026-07-10T21:14:59Z');
  assert.equal(beforeStart.protectedUntil, null);
  assert.equal(beforeStart.items.find(item => item.productSku === '00017-G2')?.writeDeferral?.code, 'EXPORT_SAFETY_MARGIN');
  assert.ok((await at('2026-07-11T03:00:00Z')).items.every(item => item.writeDeferral === null));
  assert.deepEqual(readFileSync(path), before);
  assert.equal(existsSync(worker), false);
  const cli = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', fileURLToPath(new URL('../src/cli.js', import.meta.url)),
    'production-status'], { env: { ...process.env, ...env }, encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  assert.deepEqual(JSON.parse(cli.stdout).summary, status.summary);
});

test('recovers an exited process without reusing the prior successful coverage', async t => {
  const { path, run, state, env } = fixture(t);
  const baseline = await run();
  using db = new DatabaseSync(path, { readOnly: true });
  const prior = db.prepare('SELECT * FROM production_catalog_scan WHERE run = 1').get();
  const interrupted = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', `
    const { ProductionQueue } = await import(process.argv[1]);
    const queue = new ProductionQueue(process.argv[2]);
    const run = queue.begin(process.argv[3], Number(process.argv[4]));
    queue.captureSource(run, new Map([[null, [JSON.parse(process.argv[5])]]]), Number(process.argv[4]));
    process.exit(17);
  `, new URL('../src/production-queue.js', import.meta.url).href, path, shopId, String(date), JSON.stringify({ ...sourceRow(15), productSku: null })], { encoding: 'utf8' });
  assert.equal(interrupted.status, 17, interrupted.stderr);
  const evidence = db.prepare('SELECT * FROM production_source_evidence ORDER BY digest').all();
  const plan = await runProductionCommand('production-next', [], {}, env, () => date);
  assert.ok('protectedUntil' in plan);
  assert.match(plan.items[0]!.nextAction, /^Refresh discovery/);
  await assert.rejects(run(), { code: 'PRODUCTION_SCAN_ALREADY_RUNNING' });
  await assert.rejects(runProductionCommand('production-recover-discovery', [], { run: '1' }, env, () => date + 61_000),
    { code: 'PRODUCTION_SCAN_RECOVERY_MISMATCH' });
  await assert.rejects(runProductionCommand('production-recover-discovery', [], { run: '2', legacy: true }, env, () => date),
    { code: 'PRODUCTION_SCAN_LEASE_ACTIVE' });
  const recoveryTime = date + 61_000;
  assert.deepEqual(await runProductionCommand('production-recover-discovery', [], { run: '2' }, env, () => recoveryTime), {
    run: 2, status: 'failed', finishedAt: recoveryTime, coverage: null, reason: 'PRODUCTION_SCAN_INTERRUPTED', ownerRecorded: true,
  });
  using opened = new DisposableStack();
  const recovered = opened.adopt(new ProductionQueue(path), queue => queue.close());
  assert.equal(recovered.snapshot().coverage, null);
  assert.equal(recovered.snapshot().scan?.lastCompleteAt, date);
  assert.deepEqual(recovered.snapshot().items, baseline);
  assert.ok(recovered.snapshot().pending.some(entry => entry.rows.some(row => row.sourceRow === 15)));
  assert.deepEqual(db.prepare('SELECT * FROM production_source_evidence ORDER BY digest').all(), evidence);
  assert.deepEqual(db.prepare('SELECT * FROM production_catalog_scan WHERE run = 1').get(), prior);
  assert.throws(() => recovered.publish(2, [], recoveryTime, emptyCoverage()), { code: 'PRODUCTION_SCAN_SUPERSEDED' });
  state.now = recoveryTime;
  await run();
  assert.equal(recovered.snapshot().scan?.run, 3);
  assert.equal(recovered.snapshot().scan?.status, 'complete');
  assert.equal(recovered.snapshot().coverage?.complete, true);
  assert.equal(db.prepare('SELECT reason FROM production_discovery_recovery WHERE run = 2').get()?.reason, 'PRODUCTION_SCAN_INTERRUPTED');
});

test('a concurrent discovery cannot replace, finalize or recover an active owner', async t => {
  const { path, run, state } = fixture(t);
  const release = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const ongoing = run({ async readSource() {
    started.resolve();
    await release.promise;
    return structuredClone(state.rows);
  } });
  try {
    await started.promise;
    await assert.rejects(run({ async readSource() { assert.fail('A conflicting scan attempted live reads'); } }),
      { code: 'PRODUCTION_SCAN_ALREADY_RUNNING' });
    using opened = new DisposableStack();
    const other = opened.adopt(new ProductionQueue(path), queue => queue.close());
    assert.throws(() => other.renew(1, date + 61_000), { code: 'PRODUCTION_SCAN_SUPERSEDED' });
    assert.throws(() => other.publish(1, [], date, emptyCoverage()), { code: 'PRODUCTION_SCAN_SUPERSEDED' });
    other.fail(1, new WorkerError('FAILED', 'fixture'), date, emptyCoverage());
    assert.throws(() => other.recoverAbandoned(1, date + 61_000, true), { code: 'PRODUCTION_SCAN_PROCESS_ACTIVE' });
    assert.equal(other.snapshot().scan?.status, 'running');
    assert.equal(other.snapshot().coverage, null);
  } finally {
    release.resolve();
    await ongoing;
  }
  using db = new DatabaseSync(path, { readOnly: true });
  assert.equal(db.prepare('SELECT status FROM production_scan WHERE run = 1').get()?.status, 'complete');
});

test('the recorded owner can extend its lease and recovery refuses a different host', t => {
  const { path } = fixture(t);
  using opened = new DisposableStack();
  const owner = opened.adopt(new ProductionQueue(path), queue => queue.close());
  const other = opened.adopt(new ProductionQueue(path), queue => queue.close());
  const run = owner.begin(shopId, date);
  owner.renew(run, date + 30_000);
  owner.renew(run, date + 10_000);
  assert.throws(() => other.recoverAbandoned(run, date + 61_000), { code: 'PRODUCTION_SCAN_LEASE_ACTIVE' });
  using db = new DatabaseSync(path);
  db.prepare('UPDATE production_discovery_owner SET host = ? WHERE run = ?').run('different-fixture-host', run);
  assert.throws(() => other.recoverAbandoned(run, date + 91_000), { code: 'PRODUCTION_SCAN_OWNER_HOST' });
  assert.equal(other.snapshot().scan?.status, 'running');
});

test('a failed consistency check preserves the last completed assignments and blocks next actions', async t => {
  const { path, run, state, evidence, env } = fixture(t);
  const baseline = await run();
  using opened = new DisposableStack();
  const recovered = opened.adopt(new ProductionQueue(path), queue => queue.close());
  let sheetsReads = 0;
  await assert.rejects(run({ async readSource() { return ++sheetsReads === 1 ? state.rows : []; } }), { code: 'PRODUCTION_SOURCE_CHANGED' });
  assert.deepEqual(recovered.snapshot().items, baseline);
  assert.equal(recovered.snapshot().scan?.lastError, 'PRODUCTION_SOURCE_CHANGED');
  let registryReads = 0;
  await assert.rejects(run({ readRegistry() {
    const registry = evidence.readRegistry();
    if (++registryReads > 1) registry.dispatches.push({ id: 'arrived', productId, kind: 'recovery', settled: false });
    return registry;
  } }), { code: 'PRODUCTION_REGISTRY_CHANGED' });
  const plan = await runProductionCommand('production-next', [], {}, env, () => date);
  assert.ok('protectedUntil' in plan);
  assert.match(plan.items[0]!.nextAction, /^Refresh discovery/);
});

test('requires an explicit queue path before production commands open files or configure providers', async t => {
  const { env, worker, path } = fixture(t);
  for (const command of ['production-discover', 'production-status', 'production-next']) {
    await assert.rejects(runProductionCommand(command, [], {}, { TEES4_DATABASE: env.TEES4_DATABASE }),
      { code: 'PRODUCTION_QUEUE_PATH_REQUIRED' });
  }
  assert.equal(existsSync(worker), false);
  assert.equal(existsSync(path), false);
});

test('rejects queue aliases, sidecar collisions and foreign database files before opening for write', async t => {
  const { dir, env, worker } = fixture(t);
  const store = new Store(worker);
  store.close();
  const alias = join(dir, 'worker-hard-link.sqlite');
  linkSync(worker, alias);
  const symlink = join(dir, 'worker-symbolic-link.sqlite');
  const sidecarAlias = join(dir, 'bad-queue.sqlite');
  linkSync(worker, `${sidecarAlias}-journal`);
  const danglingSidecar = join(dir, 'dangling-queue.sqlite');
  if (process.platform === 'win32') {
    // Junctions exercise the same lstat guard without Windows file-symlink privileges.
    const aliasTarget = join(dir, 'alias-target');
    mkdirSync(aliasTarget);
    symlinkSync(aliasTarget, symlink, 'junction');
    const target = join(dir, 'sidecar-target');
    mkdirSync(target);
    symlinkSync(target, `${danglingSidecar}-journal`, 'junction');
    rmSync(target, { recursive: true });
  } else {
    symlinkSync(worker, symlink, 'file');
    symlinkSync(join(dir, 'missing.sqlite'), `${danglingSidecar}-journal`, 'file');
  }
  const workerBytes = readFileSync(worker);
  for (const path of [worker, alias, symlink, `${worker}-journal`, sidecarAlias, danglingSidecar]) {
    await assert.rejects(runProductionCommand('production-discover', [], {}, { ...env, TEES4_PRODUCTION_QUEUE_DATABASE: path }),
      { code: 'PRODUCTION_QUEUE_FILE', message: /Use a dedicated queue file/ });
  }
  await assert.rejects(runProductionCommand('production-discover', [], {}, { ...env, TEES4_DATABASE: `${env.TEES4_PRODUCTION_QUEUE_DATABASE}-journal` }),
    { code: 'PRODUCTION_QUEUE_FILE' });
  assert.throws(() => new ProductionQueue(worker), { code: 'PRODUCTION_QUEUE_FILE' });
  assert.deepEqual(readFileSync(worker), workerBytes);
  for (const path of [`${worker}-journal`, sidecarAlias, danglingSidecar]) assert.equal(existsSync(path), false);
});

test('Shopify throttle exhaustion preserves the completed queue and recovery repeats both catalog passes', async t => {
  const { run, state, env, path } = fixture(t);
  const prior = await run();
  assert.equal(prior[0]?.exportAssessment, 'NO_MATCH_IN_COMPLETE_SCAN');
  state.now += 1000;
  const first = product(['fixture-one', 'fixture-two']);
  const second = product([base, base], ['adjust'], duplicateId);
  const lists = [first, second];
  const variables: { first: number; after: string | null }[] = [];
  const graphqlHeaders = { 'X-Shopify-API-Version': '2026-10' };
  let throttled = true;
  let denied = 0;
  let clock = date;
  const fetcher: typeof fetch = async (url, init) => {
    const request = new Request(url, init);
    if (new URL(request.url).pathname.endsWith('/access_token')) {
      return Response.json({ access_token: 'fixture-token', expires_in: 86400 });
    }
    const body = await request.json();
    assert.match(body.query, /^query Tees4Read/);
    let data;
    if (body.query.includes('Tees4ReadIdentity')) {
      data = { shop: { id: shopId, myshopifyDomain: 'fixture.myshopify.com' }, currentAppInstallation: { accessScopes: [{ handle: 'read_products' }] } };
    } else if (body.query.includes('Tees4ReadCatalog')) {
      variables.push(body.variables);
      const firstPage = body.variables.after === null;
      const nodes = firstPage ? [first] : [second];
      data = { products: { nodes, pageInfo: { hasNextPage: firstPage, endCursor: 'second' } } };
    } else {
      assert.match(body.query, /Tees4ReadProductDetailsBatch/);
      const ids: string[] = body.variables.ids;
      if (throttled && ids.includes(productId)) {
        denied += 1;
        return Response.json({ errors: [{ extensions: { code: 'THROTTLED' } }] }, { headers: graphqlHeaders });
      }
      data = { nodes: ids.map(id => {
        const current = lists.find(value => value.id === id)!;
        return { ...current, options: current.options.map(option => ({ ...option, optionValues: option.values.map(name => ({ name })) })),
          variants: { nodes: current.variants, pageInfo: { hasNextPage: false } } };
      }) };
    }
    return Response.json({ data }, { headers: graphqlHeaders });
  };
  const shopify = new ShopifyReadonlyClient({ shopId, domain: 'fixture.myshopify.com', version: '2026-10',
    clientId: 'fixture-id', clientSecret: 'fixture-secret' }, fetcher, async delay => { clock += delay; }, () => clock);
  const pages = [{ first: 100, after: null }, { first: 100, after: 'second' }];
  await assert.rejects(run({ shopify }), { code: 'SHOPIFY_THROTTLED' });
  assert.equal(denied, 8);
  assert.deepEqual(variables, pages);
  const queue = new ProductionQueue(path, true);
  try {
    const failed = queue.snapshot();
    assert.equal(failed.scan?.status, 'failed');
    assert.equal(failed.scan?.lastCompleteAt, date);
    assert.equal(failed.coverage?.complete, false);
    assert.equal(failed.coverage?.verificationPages, 0);
    assert.deepEqual(failed.items, prior);
  } finally {
    queue.close();
  }
  const review = await runProductionCommand('production-candidates', [], { sku: base }, env);
  assert.ok('counts' in review);
  assert.equal(review.results?.[0]?.assessment, 'SCAN_INCOMPLETE');
  assert.equal(review.results?.[0]?.source?.digest, prior[0]?.source?.digest);
  throttled = false;
  variables.length = 0;
  const result = await run({ shopify });
  assert.equal(result[0]?.state, 'MANUAL_REVIEW');
  assert.equal(result[0]?.source?.digest, prior[0]?.source?.digest);
  assert.equal(result[0]?.potentialDuplicate, true);
  assert.deepEqual(result[0]?.observations.map(row => row.productId), [productId, duplicateId]);
  assert.deepEqual(variables, [...pages, ...pages]);
});

test('locates untagged inactive and outside-Mockupify products using SKU and option evidence', async t => {
  const { state, run, env } = fixture(t);
  state.products.set(productId, { ...product(finals, []), title: 'Renamed listing', handle: 'renamed',
    vendor: 'Outside vendor', status: 'ARCHIVED' });
  const item = (await run())[0]!;
  assert.equal(item.state, 'AWAITING_BINDING');
  assert.equal(item.exportAssessment, 'POSSIBLE_EXISTING_PRODUCT');
  assert.equal(item.shopifyProductId, null);
  assert.equal(item.bindingId, null);
  assert.equal(item.mockupifyCorrelationId, null);
  assert.deepEqual(item.candidates?.[0]?.reasons, ['PRODUCT_SKU_COLOR_SIZE']);
  assert.equal(item.candidates?.[0]?.product?.status, 'ARCHIVED');
  assert.equal(item.candidates?.[0]?.matchingVariants.length, 2);
  assert.equal(item.candidates?.[0]?.options[0]?.name, 'Color');

  const summary = await runProductionCommand('production-candidates', [], {}, env);
  assert.ok('counts' in summary);
  assert.equal(summary.counts.POSSIBLE_EXISTING_PRODUCT, 1);
  assert.equal('results' in summary, false);
  const detail = await runProductionCommand('production-candidates', [], { sku: base }, env);
  assert.ok('counts' in detail && 'results' in detail);
  assert.deepEqual(detail.results?.[0]?.candidates, item.candidates);
});

test('reports duplicate titles with missing vendors and distinguishes insufficient evidence from a complete negative search', async t => {
  const { state, env, run } = fixture(t);
  state.rows[0]!.vendor = null;
  const noCandidate = (await run())[0]!;
  assert.equal(noCandidate.exportAssessment, 'INSUFFICIENT_EVIDENCE');
  state.rows.push({ ...sourceRow(3, 'UNMATCHED', 'SEPARATE-ART'), title: 'Different title', garment: 'Beanie' });
  const left = { ...product(['vendor-sku-a', null], []), vendor: '', status: 'DRAFT' };
  const right = { ...product(['vendor-sku-b', null], ['ADJUST'], duplicateId), vendor: '' };
  state.products.set(left.id, left).set(right.id, right);
  const items = await run();
  const duplicate = items.find(item => item.productSku === base)!;
  assert.equal(duplicate.state, 'MANUAL_REVIEW');
  assert.equal(duplicate.potentialDuplicate, true);
  assert.equal(duplicate.candidates?.length, 2);
  assert.ok(duplicate.candidates?.every(candidate => candidate.confidence === 'METADATA_SIGNAL' &&
    candidate.reasons.includes('TITLE_MATCH') && !candidate.reasons.includes('VENDOR_MATCH')));
  assert.equal(items.find(item => item.productSku === 'UNMATCHED')?.exportAssessment, 'NO_MATCH_IN_COMPLETE_SCAN');
  const review = await runProductionCommand('production-candidates', [], { duplicates: true, limit: '1' }, env);
  assert.ok('counts' in review && 'results' in review);
  assert.equal(review.potentialDuplicates, 1);
  assert.equal(review.results?.[0]?.productSku, base);
});

test('matches archived source rows and exact Artwork SKU clues while retaining restored history', async t => {
  const { state, run, path } = fixture(t);
  const original = (await run())[0]!;
  state.rows = [];
  state.products.set(productId, { ...product(['00017', null], []), title: 'Unrelated title', handle: 'different-name' });
  const archived = (await run())[0]!;
  assert.equal(archived.id, original.id);
  assert.equal(archived.source?.kind, 'archived');
  assert.equal(archived.exportAssessment, 'POSSIBLE_EXISTING_PRODUCT');
  assert.equal(archived.state, 'AWAITING_SOURCE');
  assert.ok(archived.candidates?.[0]?.reasons.includes('EXACT_ARTWORK_SKU'));
  assert.deepEqual(await run(), [archived]);
  using db = new DatabaseSync(path, { readOnly: true });
  assert.equal(db.prepare('SELECT count(*) AS n FROM production_queue_history WHERE id = ?').get(original.id)?.n, 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM production_source_evidence').get()?.n, 1);
});

test('flags both assignments and preserves independently completed products on cross-product SKU collisions', async t => {
  const { state, run } = fixture(t);
  state.rows.push({ ...sourceRow(3, 'OTHER-SKU', 'OTHER-ART'), garment: 'Beanie', title: 'Sibling assignment' });
  state.registry.bindings = [binding()];
  state.products.set(productId, product(finals, []));
  state.products.set(duplicateId, product([base, 'OTHER-SKU'], [], duplicateId));
  const items = await run();
  const approved = items.find(item => item.productSku === base)!;
  assert.equal(approved.state, 'COMPLETED');
  assert.equal(approved.shopifyProductId, productId);
  assert.equal(approved.exportAssessment, 'EXISTING_PRODUCT_VERIFIED');
  assert.equal(approved.potentialDuplicate, true);
  assert.deepEqual(state.calls, [productId, duplicateId, productId]);
  const unbound = items.find(item => item.productSku === 'OTHER-SKU')!;
  assert.equal(unbound.state, 'MANUAL_REVIEW');
  assert.equal(unbound.exportAssessment, 'POSSIBLE_EXISTING_PRODUCT');
  assert.equal(unbound.shopifyProductId, null);
});

test('incomplete pages and provider errors expose coverage and block absent assessments across restarts', async t => {
  const { state, evidence, env, run } = fixture(t);
  state.rows.push(sourceRow(3, 'OTHER-SKU', 'OTHER-ART'));
  const broken = { ...evidence.shopify, async catalog(progress?: (pages: number, products: number) => void) {
    progress?.(1, 100);
    throw new WorkerError('SHOPIFY_PAGINATION', 'Fixture cursor failure');
  } };
  await assert.rejects(run({ shopify: broken }), { code: 'SHOPIFY_PAGINATION' });
  const coverage = await runProductionCommand('production-coverage', [], {}, env);
  assert.ok('complete' in coverage);
  assert.equal(coverage.complete, false);
  assert.equal(coverage.coverage?.initialPages, 1);
  assert.equal(coverage.coverage?.catalogProducts, 100);
  const pending = await runProductionCommand('production-candidates', [], { assessment: 'SCAN_INCOMPLETE' }, env);
  assert.ok('counts' in pending && 'results' in pending);
  assert.equal(pending.counts.SCAN_INCOMPLETE, 2);
  assert.equal(pending.results?.length, 2);

  const recovered = await run();
  assert.ok(recovered.every(item => item.exportAssessment === 'NO_MATCH_IN_COMPLETE_SCAN'));
  state.products.set(productId, product(finals, []));
  const unavailable = { ...evidence.shopify, async product(): Promise<ProductRead> {
    throw new WorkerError('SHOPIFY_TRANSIENT', 'Fixture request failure');
  } };
  await assert.rejects(run({ shopify: unavailable }), { code: 'SHOPIFY_TRANSIENT' });
  const blocked = await runProductionCommand('production-next', [], {}, env);
  assert.ok('protectedUntil' in blocked);
  assert.ok(blocked.items.every(item => item.state === 'MANUAL_REVIEW' && item.exportAssessment === 'SCAN_INCOMPLETE' &&
    /Refresh discovery/.test(item.nextAction)));
});

test('rejects a listed product that is still absent after reconciliation and isolates shops', async t => {
  const { state, evidence, env, run } = fixture(t);
  const otherShop = 'gid://shopify/Shop/9';
  const foreignProduct = product([base, base], [], otherId);
  state.registry.bindings = [{ ...binding(foreignProduct), shopId: otherShop }];
  const item = (await run())[0]!;
  assert.equal(item.exportAssessment, 'INSUFFICIENT_EVIDENCE');
  assert.deepEqual(item.candidates, []);
  assert.equal(state.calls.length, 0);
  await assert.rejects(run({ shopId: otherShop }), { code: 'PRODUCTION_QUEUE_SHOP' });
  state.registry.bindings = [];
  let passes = 0;
  const changing = { ...evidence.shopify, async catalog(progress?: (pages: number, products: number) => void) {
    const rows = ++passes === 1 ? [] : [foreignProduct];
    progress?.(1, rows.length);
    return rows.map(({ id, updatedAt }) => ({ id, updatedAt }));
  } };
  await assert.rejects(run({ shopify: changing }), { code: 'SHOPIFY_CATALOG_CHANGED' });
  const report = await runProductionCommand('production-coverage', [], {}, env);
  assert.ok('complete' in report);
  assert.equal(report.complete, false);
  assert.equal(report.coverage?.verificationProducts, 1);
  assert.deepEqual(report.coverage?.reconciliation, { rounds: 1, attemptedProducts: 1, verifiedProducts: 0 });
  assert.deepEqual(report.coverage?.drift, {
    appeared: { count: 1, sampleProductIds: [otherId] },
    disappeared: { count: 0, sampleProductIds: [] },
    updatedAtChanged: { count: 0, sampleProductIds: [] },
  });
  const wrongIdentity = { ...evidence.shopify, async verifyShop() {
    return { ...await evidence.shopify.verifyShop(), id: otherShop };
  } };
  await assert.rejects(run({ shopify: wrongIdentity }), { code: 'SHOPIFY_SHOP_MISMATCH' });
  assert.deepEqual(state.calls, [otherId]);
});

test('holds the previous snapshot when membership and timestamp drift exceeds the product budget', async t => {
  const { state, evidence, env, run } = fixture(t);
  const [prior] = await run();
  const initial = [product(), product(['unrelated', 'unrelated'], [], duplicateId)];
  state.products = new Map(initial.map(snapshot => [snapshot.id, snapshot]));
  const appeared = Array.from({ length: 51 }, (_, i) => `gid://shopify/Product/${20 + i}`);
  const changed = { ...initial[0]!, updatedAt: '2026-07-03T00:00:00Z' };
  const final = [changed, ...appeared.map(id => product([], [], id))];
  let passes = 0;
  const changing = { ...evidence.shopify, async catalog(progress?: (pages: number, products: number) => void) {
    const rows = ++passes === 1 ? initial : final;
    progress?.(1, rows.length);
    return rows.map(({ id, updatedAt }) => ({ id, updatedAt }));
  } };
  state.now += 1000;
  await assert.rejects(run({ shopify: changing }), { code: 'SHOPIFY_CATALOG_CHANGED' });
  assert.equal(passes, 2);
  const status = await runProductionCommand('production-coverage', [], {}, env);
  assert.ok('complete' in status);
  assert.equal(status.complete, false);
  assert.equal(status.scan?.lastCompleteAt, date);
  assert.equal(status.coverage?.inspectedProducts, 2);
  assert.deepEqual(status.coverage?.reconciliation, { rounds: 0, attemptedProducts: 0, verifiedProducts: 0 });
  assert.deepEqual(status.coverage?.drift, {
    appeared: { count: appeared.length, sampleProductIds: appeared.slice(0, 10) },
    disappeared: { count: 1, sampleProductIds: [duplicateId] },
    updatedAtChanged: { count: 1, sampleProductIds: [productId] },
  });
  const report = await runProductionCommand('production-candidates', [], { sku: base }, env);
  assert.ok('counts' in report);
  assert.equal(report.results?.[0]?.assessment, 'SCAN_INCOMPLETE');
  assert.equal(report.results?.[0]?.source?.digest, prior?.source?.digest);
  const [current] = await run();
  assert.equal(current?.exportAssessment, 'POSSIBLE_EXISTING_PRODUCT');
  assert.equal(current?.source?.digest, prior?.source?.digest);
});

test('reconciles creation, deletion, and variant updates and flags manual Shopify duplicates', async t => {
  const { state, evidence, env, run } = fixture(t);
  const first = product(['old', 'old'], []);
  const removed = product(['removed', 'removed'], [], duplicateId);
  const stableId = 'gid://shopify/Product/9';
  const stable = { ...product(['stable', 'stable'], [], stableId), title: 'Unrelated', handle: 'unrelated', vendor: 'Other' };
  state.products.set(stableId, stable).set(productId, first).set(duplicateId, removed);
  let passes = 0;
  const shopify = { ...evidence.shopify, async catalog(progress?: (pages: number, products: number) => void) {
    if (++passes === 2) {
      state.products.set(productId, { ...first, variants: product(finals).variants, updatedAt: '2026-07-03T00:00:00Z' });
      state.products.delete(duplicateId);
      state.products.set(otherId, product([base, base], [], otherId));
    }
    return evidence.shopify.catalog(progress);
  } };
  const [item] = await run({ shopify });
  assert.equal(passes, 3);
  assert.equal(item?.exportAssessment, 'POSSIBLE_EXISTING_PRODUCT');
  assert.equal(item?.potentialDuplicate, true);
  assert.deepEqual(item?.candidates?.map(candidate => candidate.productId).sort(), [productId, otherId]);
  assert.equal(item?.bindingId, null);
  assert.deepEqual(state.calls, [stableId, productId, duplicateId, productId, otherId, duplicateId]);
  const report = await runProductionCommand('production-coverage', [], {}, env);
  assert.ok('complete' in report);
  assert.equal(report.complete, true);
  assert.deepEqual(report.coverage?.reconciliation, { rounds: 1, attemptedProducts: 3, verifiedProducts: 3 });
});

test('rechecks another catalog change during reconciliation and fails if drift continues beyond two rounds', async t => {
  const { state, evidence } = fixture(t);
  const initial = product();
  for (const settles of [true, false]) {
    let passes = 0;
    const shopify = { ...evidence.shopify, async catalog(progress?: (pages: number, products: number) => void) {
      passes += 1;
      const version = settles ? Math.min(passes, 3) : passes;
      state.products.set(productId, { ...initial, updatedAt: `2026-07-0${version}T00:00:00Z` });
      return evidence.shopify.catalog(progress);
    } };
    const coverage = emptyCoverage();
    const result = observeCatalog(shopify, shopId, [], new Set(), coverage, () => date);
    if (settles) assert.equal((await result).get(productId)?.snapshot?.updatedAt, '2026-07-03T00:00:00Z');
    else await assert.rejects(result, { code: 'SHOPIFY_CATALOG_CHANGED' });
    assert.equal(passes, 4);
    assert.equal(coverage.complete, settles);
    assert.deepEqual(coverage.reconciliation, { rounds: 2, attemptedProducts: 2, verifiedProducts: settles ? 1 : 0 });
  }
});

test('an apparently removed product that is still readable keeps reconciliation incomplete', async t => {
  const { state, evidence } = fixture(t);
  state.products.set(productId, product());
  let passes = 0;
  const shopify = { ...evidence.shopify, async catalog(progress?: (pages: number, products: number) => void) {
    if (++passes === 1) return evidence.shopify.catalog(progress);
    progress?.(1, 0);
    return [];
  } };
  const coverage = emptyCoverage();
  await assert.rejects(observeCatalog(shopify, shopId, [], new Set(), coverage, () => date), { code: 'SHOPIFY_CATALOG_CHANGED' });
  assert.equal(coverage.complete, false);
  assert.deepEqual(state.calls, [productId, productId]);
});

test('a repeated cursor in the final reconciliation pass cannot replace a complete queue', async t => {
  const { env, run } = fixture(t);
  const [prior] = await run();
  assert.equal(prior?.exportAssessment, 'NO_MATCH_IN_COMPLETE_SCAN');
  const added = product();
  const later = product([], [], duplicateId);
  const headers = { 'X-Shopify-API-Version': '2026-10' };
  let passes = 0;
  const page = (nodes: ProductRead[], hasNextPage: boolean) =>
    Response.json({ data: { products: { nodes, pageInfo: { hasNextPage, endCursor: 'repeated' } } } }, { headers });
  const fetcher: typeof fetch = async (url, init) => {
    if (String(url).endsWith('/access_token')) return Response.json({ access_token: 'fixture', expires_in: 86400 });
    const body = JSON.parse(String(init?.body));
    if (body.query.includes('Tees4ReadIdentity')) {
      return Response.json({ data: { shop: { id: shopId, myshopifyDomain: 'fixture.myshopify.com' },
        currentAppInstallation: { accessScopes: [{ handle: 'read_products' }] } } }, { headers });
    }
    if (body.query.includes('Tees4ReadCatalog')) {
      if (body.variables.after) return page([later], true);
      passes += 1;
      return page(passes === 1 ? [] : [added], passes > 2);
    }
    assert.deepEqual(body.variables.ids, [added.id]);
    return Response.json({ data: { nodes: [{ ...added, options: [], variants: {
      nodes: added.variants, pageInfo: { hasNextPage: false },
    } }] } }, { headers });
  };
  const shopify = new ShopifyReadonlyClient({ shopId, domain: 'fixture.myshopify.com', version: '2026-10',
    clientId: 'fixture', clientSecret: 'fixture' }, fetcher);
  await assert.rejects(run({ shopify }), { code: 'SHOPIFY_PAGINATION' });
  assert.equal(passes, 3);
  const report = await runProductionCommand('production-coverage', [], {}, env);
  assert.ok('complete' in report);
  assert.equal(report.complete, false);
  assert.equal(report.scan?.lastCompleteAt, date);
  assert.equal(report.coverage?.verificationPages, 2);
  const candidate = await runProductionCommand('production-candidates', [], { sku: base }, env);
  assert.ok('counts' in candidate);
  assert.equal(candidate.results?.[0]?.assessment, 'SCAN_INCOMPLETE');
  assert.equal(candidate.results?.[0]?.source?.digest, prior?.source?.digest);
});

test('bounds concurrent detail reads and waits for them before verifying the index', async t => {
  const { state, evidence } = fixture(t);
  for (let id = 10; id < 17; id += 1) {
    const gid = `gid://shopify/Product/${id}`;
    state.products.set(gid, product([base, base], [], gid));
  }
  const first = Promise.withResolvers<void>();
  const thirdStarted = Promise.withResolvers<void>();
  let active = 0;
  let peak = 0;
  let passes = 0;
  const shopify = { ...evidence.shopify,
    async catalog(progress?: (pages: number, products: number) => void) {
      passes += 1;
      assert.equal(active, 0);
      return evidence.shopify.catalog(progress);
    },
    async product(id: string) {
      active += 1;
      peak = Math.max(peak, active);
      if (active === 3) thirdStarted.resolve();
      await first.promise;
      active -= 1;
      return evidence.shopify.product(id);
    },
  };
  const coverage = emptyCoverage();
  const discovery = observeCatalog(shopify, shopId, [], new Set(), coverage, () => date);
  await thirdStarted.promise;
  assert.equal(passes, 1);
  first.resolve();
  const result = await discovery;
  assert.equal(peak, 3);
  assert.equal(passes, 2);
  assert.equal(coverage.complete, true);
  assert.equal(coverage.inspectedProducts, 7);
  assert.deepEqual([...result.keys()], [...state.products.keys()]);
});

test('stops scheduling after a fatal detail read and drains in-flight reads before failing', async t => {
  const { state, evidence } = fixture(t);
  for (const id of [productId, duplicateId, otherId, 'gid://shopify/Product/13']) {
    state.products.set(id, product([base, base], [], id));
  }
  const release = Promise.withResolvers<void>();
  const started: string[] = [];
  let passes = 0;
  const shopify = { ...evidence.shopify,
    async catalog(progress?: (pages: number, products: number) => void) {
      passes += 1;
      return evidence.shopify.catalog(progress);
    },
    async product(id: string) {
      started.push(id);
      if (id === productId) throw new WorkerError('SHOPIFY_THROTTLED', 'Fixture retry budget exhausted.');
      await release.promise;
      return evidence.shopify.product(id);
    },
  };
  const coverage = emptyCoverage();
  let failed = false;
  const discovery = observeCatalog(shopify, shopId, [], new Set(), coverage, () => date);
  const rejection = assert.rejects(discovery.catch(error => { failed = true; throw error; }), { code: 'SHOPIFY_THROTTLED' });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(failed, false);
  assert.deepEqual(started, [productId, duplicateId, otherId]);
  release.resolve();
  await rejection;
  assert.deepEqual(started, [productId, duplicateId, otherId]);
  assert.equal(passes, 1);
  assert.equal(coverage.complete, false);
  assert.equal(coverage.inspectedProducts, 2);
});

function createPhaseAQueue(path: string) {
  using db = new DatabaseSync(path);
  // The original Phase A schema, including its strict tables and foreign key.
  db.exec(`
    CREATE TABLE production_scan (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      shop_id TEXT NOT NULL,
      run INTEGER NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('running', 'failed', 'complete')),
      finished_at INTEGER,
      last_complete_at INTEGER,
      last_error TEXT
    ) STRICT;
    CREATE TABLE production_source_evidence (
      digest TEXT PRIMARY KEY,
      product_sku TEXT,
      first_seen_at INTEGER NOT NULL,
      rows TEXT NOT NULL
    ) STRICT;
    CREATE TABLE production_source_latest (
      product_sku TEXT PRIMARY KEY,
      digest TEXT NOT NULL REFERENCES production_source_evidence(digest)
    ) STRICT;
    CREATE TABLE production_queue (
      id TEXT PRIMARY KEY,
      body TEXT NOT NULL
    ) STRICT;
    PRAGMA application_id = 0x54455334;
    PRAGMA user_version = 1;
  `);
  const oldRow = { ...sourceRow(), vendor: 'Prior attribution' };
  const row = sourceRow();
  const addSource = db.prepare('INSERT INTO production_source_evidence VALUES (?, ?, ?, ?)');
  for (const [index, value] of [oldRow, row].entries()) {
    addSource.run(mockupifyDigest([masterInput, [value]]), value.productSku, date - 2000 + index * 1000, JSON.stringify([value]));
  }
  const digest = mockupifyDigest([masterInput, [row]]);
  const id = `assignment:${mockupifyDigest([masterInput.spreadsheetId, base])}`;
  db.prepare('INSERT INTO production_source_latest VALUES (?, ?)').run(base, digest);
  db.prepare('INSERT INTO production_scan VALUES (1, ?, 8, ?, ?, ?, ?)').run(shopId, 'complete', date, date, null);
  db.prepare('INSERT INTO production_queue VALUES (?, ?)').run(id, JSON.stringify({
    id, productSku: base, artworkSku: row.artworkSku, source: { kind: 'live', reference: `master-input:${digest}`,
      digest, rowNumbers: [2], columnI: null }, state: 'AWAITING_EXPORT', issues: [],
    requiredNextAction: 'Prepare a read-only Mockupify plan and verify export provenance before any dispatch.',
    bindingId: null, shopifyProductId: null, shopifyVariantIds: [], variants: [], observations: [], dispatches: [],
    mockupifyCorrelationId: null, productEvidenceDigest: null, lastVerifiedAt: null, lastError: null, operatorApprovalRequired: true,
  }));
  return { id, digest };
}

function legacyRows(db: DatabaseSync) {
  return [
    db.prepare('SELECT * FROM production_scan ORDER BY singleton').all(),
    db.prepare('SELECT * FROM production_source_evidence ORDER BY digest').all(),
    db.prepare('SELECT * FROM production_source_latest ORDER BY product_sku').all(),
    db.prepare('SELECT * FROM production_queue ORDER BY id').all(),
  ];
}

test('migrates a populated Phase A queue without changing legacy records and keeps its backup readable', async t => {
  const { dir, path, env, worker, run } = fixture(t);
  const before = createPhaseAQueue(path);
  new Store(worker).close();
  const workerBytes = readFileSync(worker);
  const backupPath = join(dir, 'queue-v1-backup.sqlite');
  using db = new DatabaseSync(path);
  await backup(db, backupPath);
  const original = legacyRows(db);
  const review = await runProductionCommand('production-candidates', [], {}, env);
  assert.ok('counts' in review);
  assert.equal(review.counts.SCAN_INCOMPLETE, 1);
  assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 1);
  new ProductionQueue(path).close();
  assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 3);
  assert.deepEqual(legacyRows(db), original);
  using restored = new DatabaseSync(backupPath, { readOnly: true });
  assert.equal(restored.prepare('PRAGMA user_version').get()?.user_version, 1);
  assert.deepEqual(legacyRows(restored), original);
  new ProductionQueue(backupPath, true).close();
  const after = (await run())[0]!;
  assert.equal(after.id, before.id);
  assert.equal(after.source?.digest, before.digest);
  assert.equal(after.exportAssessment, 'NO_MATCH_IN_COMPLETE_SCAN');
  assert.equal(db.prepare('SELECT count(*) AS n FROM production_queue_history').get()?.n, 1);
  assert.deepEqual(readFileSync(worker), workerBytes);
});

test('legacy run recovery fails closed until Windows process state can be verified', async t => {
  const { path, env, run } = fixture(t);
  createPhaseAQueue(path);
  using db = new DatabaseSync(path);
  db.exec("UPDATE production_scan SET run = 41, status = 'running', finished_at = NULL");
  const original = legacyRows(db);
  await assert.rejects(runProductionCommand('production-recover-discovery', [], { run: '41' }, env, () => date),
    { code: 'PRODUCTION_SCAN_LEGACY_CONFIRMATION' });
  assert.throws(() => new ProductionQueue(path), { code: 'PRODUCTION_SCAN_LEGACY_CONFIRMATION' });
  if (process.platform !== 'win32') {
    await assert.rejects(runProductionCommand('production-recover-discovery', [], { run: '41', legacy: true }, env, () => date),
      { code: 'PRODUCTION_SCAN_LEGACY_HOST' });
  }
  assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 1);
  assert.deepEqual(legacyRows(db), original);

  // Simulate a migrated queue with a run still lacking an ownership record.
  db.exec("UPDATE production_scan SET status = 'complete', finished_at = last_complete_at");
  using opened = new DisposableStack();
  const queue = opened.adopt(new ProductionQueue(path), value => value.close());
  db.exec("UPDATE production_scan SET status = 'running', finished_at = NULL");
  const before = queue.snapshot();
  const processList = [{ ProcessId: 123, CommandLine: 'node cli.js production-recover-discovery --run 41 --legacy' }];
  for (const [command, code] of [
    ['node cli.js production-artwork-run --scheduled', 'PRODUCTION_SCAN_PROCESS_ACTIVE'],
    ['node cli.js production-discover --summary', 'PRODUCTION_SCAN_PROCESS_ACTIVE'],
    [null, 'PRODUCTION_SCAN_PROCESS_UNVERIFIED'],
  ] as const) {
    assert.throws(() => queue.recoverAbandoned(41, date, true,
      () => verifyLegacyDiscoveryProcesses([...processList, { ProcessId: 456, CommandLine: command }], 123)), { code });
    assert.deepEqual(queue.snapshot(), before);
  }
  assert.equal(queue.recoverAbandoned(41, date, true, () => verifyLegacyDiscoveryProcesses(processList, 123)).ownerRecorded, false);
  assert.equal(queue.snapshot().coverage, null);
  assert.deepEqual(queue.snapshot().pending, before.pending);
  assert.deepEqual(queue.snapshot().items, before.items);
  await run();
  assert.equal(queue.snapshot().scan?.run, 42);
  assert.equal(queue.snapshot().scan?.status, 'complete');
  assert.equal(queue.snapshot().coverage?.complete, true);
});

test('an interrupted queue migration rolls back schema, version and data and can be retried', t => {
  const { path } = fixture(t);
  createPhaseAQueue(path);
  using db = new DatabaseSync(path);
  const original = legacyRows(db);
  const child = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', `
    import { DatabaseSync } from 'node:sqlite';
    const execute = DatabaseSync.prototype.exec;
    DatabaseSync.prototype.exec = function (sql) {
      const result = execute.call(this, sql);
      if (sql.includes('PRAGMA user_version = 3;')) process.exit(17);
      return result;
    };
    const { ProductionQueue } = await import(process.argv[1]);
    new ProductionQueue(process.argv[2]);
  `, new URL('../src/production-queue.js', import.meta.url).href, path], { encoding: 'utf8' });
  assert.equal(child.status, 17, child.stderr);
  assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 1);
  assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name = 'production_catalog_scan'").get(), undefined);
  assert.deepEqual(legacyRows(db), original);
  new ProductionQueue(path).close();
  assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 3);
  assert.deepEqual(legacyRows(db), original);
});

test('rejects unsupported versions, inconsistent schemas and malformed migration evidence', t => {
  const { dir } = fixture(t);
  const cases = [
    ['unknown-version', 'PRAGMA user_version = 17', 'PRODUCTION_QUEUE_FILE'],
    ['missing-table', 'DROP TABLE production_queue', 'PRODUCTION_QUEUE_SCHEMA'],
    ['premature-version', 'PRAGMA user_version = 2', 'PRODUCTION_QUEUE_SCHEMA'],
    ['bad-item', "UPDATE production_queue SET body = '{}'", 'PRODUCTION_QUEUE_INTEGRITY'],
    ['bad-source', "UPDATE production_source_evidence SET rows = '[]'", 'PRODUCTION_QUEUE_INTEGRITY'],
  ] as const;
  for (const [name, change, code] of cases) {
    const path = join(dir, `${name}.sqlite`);
    createPhaseAQueue(path);
    using db = new DatabaseSync(path);
    db.exec(change);
    const before = readFileSync(path);
    assert.throws(() => new ProductionQueue(path), { code });
    assert.deepEqual(readFileSync(path), before);
  }
});

test('operator summary commands stay concise for a 191-assignment queue', async t => {
  const { run, state, env } = fixture(t);
  state.rows = Array.from({ length: 191 }, (_, index) => sourceRow(index + 2, `TEST-${index + 1}`));
  await run();
  const calls = [
    ['production-coverage'],
    ['production-candidates'],
    ['production-status', '--summary'],
  ];
  for (const args of calls) {
    const report = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning',
      fileURLToPath(new URL('../src/cli.js', import.meta.url)), ...args], { env, encoding: 'utf8' });
    assert.equal(report.status, 0, report.stderr);
    assert.ok(report.stdout.length < 2000);
    const data = JSON.parse(report.stdout);
    assert.equal(data.executionAuthorized, false);
    assert.equal(data.coverage.complete, true);
    assert.equal('items' in data || 'results' in data, false);
    if (args[0] === 'production-status') assert.equal(data.summary.total, 191);
    if (args[0] === 'production-candidates') assert.equal(data.counts.NO_MATCH_IN_COMPLETE_SCAN, 191);
  }
});

test('validates 130 exact garment mappings against 191 assignments while preserving historical Row 38', async t => {
  const { dir, path, worker, env, state, run } = fixture(t);
  state.now = Date.now();
  const config = join(dir, 'artwork-config.json');
  const baselineConfig = {
    schemaVersion: 1,
    folders: [{ id: 'fixture-folder', driveId: 'fixture-drive', role: 'mixed', variations: ['Adult', 'Youth'] }],
    garmentVariations: { 'Adult Shirt': 'Adult', 'Fixture Infant': 'Infant' },
    approvedLinks: [{ artworkSku: '00017', folderId: 'fixture-folder', fileId: 'fixture-pin', slot: 'original',
      revisionId: 'fixture-revision', sha256: 'ab'.repeat(32), approvedBy: 'Fixture owner', evidence: 'Fixture original review' }],
    attributions: [{ artworkSku: '00017', value: 'Designed by Fixture', evidence: 'Fixture attribution review' }],
  };
  const configBytes = JSON.stringify(baselineConfig);
  writeFileSync(config, configBytes);
  new Store(worker).close();

  const newGarments = ['Adult LongSleeve Shirt', 'Adult Sweatshirt', "Women's Shirt", 'Youth Shirt', 'Youth Sweatshirt'];
  const expectedVariation = ['Adult', 'Adult', 'Adult', 'Youth', 'Youth'];
  const completed = product(finals, []);
  const historical = { ...sourceRow(38, '#REF!', 'fixture-historical-artwork'), garment: 'Youth Shirt', completion: '#REF!', title: 'Fixture archived assignment' };
  state.rows = [{ ...sourceRow(), garment: 'Adult Shirt' }, historical,
    ...Array.from({ length: 188 }, (_, index) => {
      const sku = 'fixture-sku-' + index;
      const rowNumber = index < 34 ? index + 3 : index + 4;
      return { ...sourceRow(rowNumber, sku, 'fixture-artwork-' + index), title: 'Fixture assignment ' + index,
        garment: newGarments[Math.floor(index / 26)] ?? 'Adult Shirt' };
    })];
  // After Row 38 is deleted, an unrelated assignment shifts into its former position.
  state.rows.push({ ...sourceRow(192, 'fixture-shifted-sku', 'fixture-shifted-artwork'),
    title: 'Fixture shifted assignment', garment: 'Adult Shirt' });
  state.products.set(productId, completed);
  state.registry.bindings = [binding(completed)];
  const firstScan = await run();
  const recorded = firstScan.find(item => item.productSku === '#REF!')!;
  assert.equal(recorded.state, 'MANUAL_REVIEW');
  state.rows = state.rows.filter(row => row !== historical).map(row => row.sourceRow > 38 ? { ...row, sourceRow: row.sourceRow - 1 } : row);
  const historicalBinding = { ...binding(product(finals, [], otherId), 'stale', '#REF!'),
    artworkSku: historical.artworkSku!, rowNumber: 38 };
  state.registry.bindings.push(historicalBinding);
  const latest = await run();
  assert.equal(latest.length, 191);
  const retained = latest.find(item => item.productSku === '#REF!')!;
  assert.equal(retained.state, 'MANUAL_REVIEW');
  assert.deepEqual(retained.source, { ...recorded.source, kind: 'archived' });
  assert.ok(state.rows.some(row => row.sourceRow === 38 && row.productSku !== '#REF!'));

  const beforeDb = [readFileSync(path), readFileSync(worker)];
  const childEnv = { ...process.env, ...env, TEES4_PRODUCTION_ARTWORK_CONFIG: config };
  delete (childEnv as NodeJS.ProcessEnv).TEES4_PRODUCTION_ARTWORK_OUTPUT_DIRECTORY;
  delete (childEnv as NodeJS.ProcessEnv).TEES4_PRODUCTION_PREPARATION_EVIDENCE;
  const validation = spawnSync(process.execPath, ['scripts/validate-production-artwork-variations.mjs'], { encoding: 'utf8', env: childEnv });
  assert.equal(validation.status, 0, validation.stderr);
  const result = JSON.parse(validation.stdout) as { updatedConfig: string; assignments: unknown; counts: unknown };
  assert.deepEqual(result.assignments, { before: 191, after: 191 });
  assert.deepEqual(result.counts, [
    { status: 'ARTWORK_DISCOVERY_REQUIRED', before: 59, after: 189 },
    { status: 'COMPLETED', before: 1, after: 1 },
    { status: 'GARMENT_MAPPING_REQUIRED', before: 130, after: 0 },
    { status: 'MANUAL_REVIEW', before: 1, after: 1 },
  ]);
  const additions = Object.fromEntries(newGarments.map((garment, index) => [garment, expectedVariation[index]]));
  assert.deepEqual(JSON.parse(readFileSync(result.updatedConfig, 'utf8')), {
    ...baselineConfig, garmentVariations: { ...baselineConfig.garmentVariations, ...additions },
  });
  const planned = await runProductionCommand('production-queue-plan', [], { details: true, config: result.updatedConfig }, env, () => state.now);
  assert.ok('schemaVersion' in planned && 'matchingAssignments' in planned);
  const results: NonNullable<Awaited<ReturnType<typeof planProductionQueue>>['results']> = planned.results ?? [];
  for (const [index, garment] of newGarments.entries()) {
    const assignments = results.filter(item => item.garment === garment && item.productSku !== '#REF!');
    assert.equal(assignments.length, 26);
    assert.ok(assignments.every(item => item.artwork.variation === expectedVariation[index] &&
      item.artwork.approvalStatus === 'unverified' && item.status === 'ARTWORK_DISCOVERY_REQUIRED'));
  }
  const manual = results.find(item => item.productSku === '#REF!')!;
  assert.equal(manual.status, 'MANUAL_REVIEW');
  assert.equal(manual.artworkSku, historical.artworkSku);
  assert.deepEqual(manual.source, retained.source);
  assert.deepEqual([readFileSync(path), readFileSync(worker)], beforeDb);
  assert.equal(readFileSync(config, 'utf8'), configBytes);

  state.rows.find(row => row.productSku === 'fixture-sku-0')!.garment = 'Adult Longsleeve Shirt';
  await run();
  const unknown = await runProductionCommand('production-queue-plan', [], { sku: 'fixture-sku-0', config: result.updatedConfig }, env, () => state.now);
  assert.ok('schemaVersion' in unknown && 'matchingAssignments' in unknown);
  assert.equal(unknown.results?.[0]?.status, 'GARMENT_MAPPING_REQUIRED');
  assert.equal(unknown.results?.[0]?.artwork.variation, null);

  const shifted = state.rows.find(row => row.productSku === base)!;
  shifted.sourceRow = 200;
  shifted.garment = newGarments[0]!;
  await run();
  const shiftedPlan = await runProductionCommand('production-queue-plan', [], { sku: base, config: result.updatedConfig }, env, () => state.now);
  assert.ok('schemaVersion' in shiftedPlan && 'matchingAssignments' in shiftedPlan);
  assert.deepEqual(shiftedPlan.results?.[0]?.source?.rowNumbers, [200]);
  assert.equal(shiftedPlan.results?.[0]?.artwork.variation, 'Adult');
  assert.equal(shiftedPlan.results?.[0]?.status, 'MANUAL_REVIEW');
  assert.ok(shiftedPlan.results?.[0]?.blockers.includes('BINDING_SOURCE_CONFLICT'));
});

test('an indexed product missing from a detail batch keeps catalog coverage incomplete', async () => {
  const present = product([base], [], productId);
  const index = [present, product([base], [], duplicateId)].map(({ id, updatedAt }) => ({ id, updatedAt }));
  const domain = 'fixture.myshopify.com';
  const version = '2026-10';
  const headers = { 'X-Shopify-API-Version': version };
  let indexReads = 0;
  const shopify = new ShopifyReadonlyClient({ shopId, domain, version, clientId: 'fixture', clientSecret: 'fixture' },
    async (url, init) => {
      if (String(url).endsWith('/access_token')) return Response.json({ access_token: 'fixture', expires_in: 86_400 });
      const { query } = JSON.parse(String(init?.body));
      if (query.includes('Tees4ReadIdentity')) return Response.json({ data: {
        shop: { id: shopId, myshopifyDomain: domain }, currentAppInstallation: { accessScopes: [{ handle: 'read_products' }] },
      } }, { headers });
      if (query.includes('Tees4ReadProductDetailsBatch')) return Response.json({ data: { nodes: [
        { ...present, options: [], variants: { nodes: present.variants, pageInfo: { hasNextPage: false } } }, null,
      ] } }, { headers });
      indexReads += 1;
      return Response.json({ data: { products: { nodes: index, pageInfo: { hasNextPage: false } } } }, { headers });
    });
  const coverage = emptyCoverage();
  await observeCatalog(shopify, shopId, [], new Set(), coverage, Date.now);
  assert.equal(indexReads, 2);
  assert.equal(coverage.inspectedProducts, 1);
  assert.equal(coverage.complete, false);
  assert.equal(coverage.issue, 'SHOPIFY_PRODUCT_NOT_FOUND');
});
