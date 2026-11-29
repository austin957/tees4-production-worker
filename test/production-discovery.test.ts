import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, linkSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { SupervisedSourceRow } from '../src/mockupify-writer-model.js';
import { WorkerError } from '../src/model.js';
import { runProductionCommand } from '../src/production-cli.js';
import { discoverProduction } from '../src/production-discovery.js';
import { ProductionQueue } from '../src/production-queue.js';
import { readProductionRegistry } from '../src/production-registry.js';
import type { ProductionRegistry } from '../src/production-registry.js';
import type { ProductBinding } from '../src/product-bindings.js';
import { masterInput } from '../src/sheets.js';
import { ShopifyReadonlyClient } from '../src/shopify-readonly.js';
import type { ProductRead, TaggedProduct } from '../src/shopify-readonly.js';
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
    listed: [] as TaggedProduct[], products: new Map<string, ProductRead>(), calls: [] as string[],
  };
  const evidence = {
    shopId,
    async readSource() { return structuredClone(state.rows); },
    readRegistry() { return structuredClone(state.registry); },
    shopify: {
      async verifyShop() { return { id: shopId, domain: 'fixture.myshopify.com', scopes: ['read_products'], apiVersion: '2026-10' }; },
      async adjustCandidates() { return structuredClone(state.listed); },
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
  const db = new DatabaseSync(path, { readOnly: true });
  t.after(() => db.close());
  assert.equal(db.prepare('SELECT count(*) AS total FROM production_source_evidence').get()?.total, 5);
  assert.equal(db.prepare('SELECT count(*) AS total FROM production_queue').get()?.total, 5);
});

test('retains source evidence when rows disappear and recovers it after a failed scan and restart', async t => {
  const { state, evidence, run, path } = fixture(t);
  const sibling = '00017-G2';
  state.rows.push(sourceRow(3, sibling));
  const offline = { ...evidence.shopify, async adjustCandidates() { throw new WorkerError('FIXTURE_THROTTLED', 'Fixture'); } };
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
  const db = new DatabaseSync(path, { readOnly: true });
  t.after(() => db.close());
  const stored = db.prepare('SELECT rows FROM production_source_evidence WHERE digest = ?').get(completed.source!.digest);
  assert.deepEqual(JSON.parse(stored!.rows as string), [sourceRow()]);
});

test('classifies duplicates, conflicting approved bindings, and metadata-only candidates without binding guesses', async t => {
  const { state, run } = fixture(t);
  const first = product();
  const second = product([base, base], ['adjust'], duplicateId);
  const upper = product([base, base], ['ADJUST'], otherId);
  state.listed = [first, first, second, upper];
  state.products.set(first.id, first).set(second.id, second);
  let items = await run();
  assert.equal(items.length, 1);
  assert.equal(items[0]?.state, 'MANUAL_REVIEW');
  assert.deepEqual(items[0]?.observations.map(observation => observation.productId), [first.id, second.id]);
  assert.equal(items[0]?.shopifyProductId, null);
  assert.deepEqual(state.calls, [first.id, first.id, second.id, second.id]);
  state.registry.bindings = [binding(first), binding(second)];
  items = await run();
  assert.deepEqual(items[0]?.issues, ['AMBIGUOUS_SHOPIFY_BINDING']);
  state.registry.bindings = [];
  state.rows = [{ ...sourceRow(), vendor: 'Different vendor', productSku: 'NEW-SKU' }];
  const titleOnly = { ...product(['supplier-blue', 'supplier-green'], ['adjust'], otherId), vendor: 'Unrelated vendor' };
  state.listed = [titleOnly];
  state.products.set(otherId, titleOnly);
  items = await run();
  assert.equal(items.find(item => item.productSku === 'NEW-SKU')?.state, 'AWAITING_EXPORT');
  assert.ok(items.some(item => item.productSku === null && item.observations[0]?.productId === otherId && item.state === 'AWAITING_SOURCE'));
});

test('a proposed binding or an exact title and vendor only queues independent owner review', async t => {
  const { state, run } = fixture(t);
  const candidate = product(['supplier-blue', 'supplier-green']);
  state.listed = [candidate];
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

test('Shopify drift between complete snapshots preserves the last verified time and clears current findings', async t => {
  const { state, evidence, run } = fixture(t);
  state.registry.bindings = [binding()];
  state.products.set(productId, product(finals, []));
  assert.equal((await run())[0]?.state, 'COMPLETED');
  state.now += 1000;
  let reads = 0;
  const changing = { ...evidence.shopify, async product() { return ++reads === 1 ? product(finals, []) : product(); } };
  const item = (await run({ shopify: changing }))[0]!;
  assert.equal(item.state, 'MANUAL_REVIEW');
  assert.equal(item.lastError, 'SHOPIFY_PRODUCT_CHANGED');
  assert.equal(item.lastVerifiedAt, date);
  assert.deepEqual(item.shopifyVariantIds, []);
  assert.equal(item.productEvidenceDigest, null);
  assert.equal((await run())[0]?.lastVerifiedAt, date + 1000);
});

test('reads dispatch journals and binding history from SQLite without changing worker evidence', async t => {
  const { worker, state, run } = fixture(t);
  const store = new Store(worker);
  const record = store.createProductBinding(binding(), 'Fixture operator', product(), date - 1000);
  store.recordProductBindingReview(record.id, { event: 'approved', by: 'Fixture owner', source: 'fixture export', at: date });
  store.close();
  const db = new DatabaseSync(worker);
  t.after(() => db.close());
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
  assert.ok('summary' in status);
  assert.deepEqual(status.summary, { total: 2, awaitingExport: 1, awaitingBinding: 0, awaitingHextom: 0,
    readyForReview: 1, recoveryRequired: 0, completed: 0, blockedOrAmbiguous: 0 });
  const at = async (iso: string) => {
    const report = await runProductionCommand('production-next', [], {}, env, () => Date.parse(iso));
    assert.ok('protectedUntil' in report);
    assert.equal(report.executionAuthorized, false);
    return report;
  };
  const protectedStart = await at('2026-07-10T21:20:00Z');
  assert.equal(protectedStart.protectedUntil, '2026-07-11T02:10:00.000Z');
  assert.equal(protectedStart.items.find(item => item.productSku === base)?.writeDeferral?.code, 'HEXTOM_WINDOW');
  assert.equal(protectedStart.items.find(item => item.productSku === '00017-G2')?.writeDeferral?.code, 'MOCKUPIFY_WINDOW');
  const beforeStart = await at('2026-07-10T21:19:59Z');
  assert.equal(beforeStart.protectedUntil, null);
  assert.equal(beforeStart.items.find(item => item.productSku === '00017-G2')?.writeDeferral?.code, 'EXPORT_SAFETY_MARGIN');
  assert.ok((await at('2026-07-11T02:10:00Z')).items.every(item => item.writeDeferral === null));
  assert.deepEqual(readFileSync(path), before);
  assert.equal(existsSync(worker), false);
  const cli = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', fileURLToPath(new URL('../src/cli.js', import.meta.url)),
    'production-status'], { env: { ...process.env, ...env }, encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  assert.deepEqual(JSON.parse(cli.stdout).summary, status.summary);
});

test('interrupted and concurrent scans preserve the last complete snapshot and suppress stale next actions', async t => {
  const { path, run, state, evidence, env } = fixture(t);
  const baseline = await run();
  const abandoned = new ProductionQueue(path);
  const abandonedRun = abandoned.begin(shopId);
  abandoned.close();
  let plan = await runProductionCommand('production-next', [], {}, env, () => date);
  assert.ok('protectedUntil' in plan);
  assert.match(plan.items[0]!.nextAction, /^Refresh discovery/);
  const recovered = new ProductionQueue(path);
  t.after(() => recovered.close());
  assert.deepEqual(await run(), baseline);
  assert.throws(() => recovered.publish(abandonedRun, [], date), { code: 'PRODUCTION_SCAN_SUPERSEDED' });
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
  plan = await runProductionCommand('production-next', [], {}, env, () => date);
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
  symlinkSync(worker, symlink);
  const sidecarAlias = join(dir, 'bad-queue.sqlite');
  linkSync(worker, `${sidecarAlias}-journal`);
  const danglingSidecar = join(dir, 'dangling-queue.sqlite');
  symlinkSync(join(dir, 'missing.sqlite'), `${danglingSidecar}-journal`);
  const workerBytes = readFileSync(worker);
  for (const path of [worker, alias, symlink, `${worker}-journal`, sidecarAlias, danglingSidecar]) {
    await assert.rejects(runProductionCommand('production-discover', [], {}, { ...env, TEES4_PRODUCTION_QUEUE_DATABASE: path }),
      { code: 'PRODUCTION_QUEUE_FILE' });
  }
  await assert.rejects(runProductionCommand('production-discover', [], {}, { ...env, TEES4_DATABASE: `${env.TEES4_PRODUCTION_QUEUE_DATABASE}-journal` }),
    { code: 'PRODUCTION_QUEUE_FILE' });
  assert.throws(() => new ProductionQueue(worker), { code: 'PRODUCTION_QUEUE_FILE' });
  assert.deepEqual(readFileSync(worker), workerBytes);
  for (const path of [`${worker}-journal`, sidecarAlias, danglingSidecar]) assert.equal(existsSync(path), false);
});

test('discovery uses bounded Shopify cursor pages and complete detail reads beyond the first page', async t => {
  const { run } = fixture(t);
  const first = product(['fixture-one', 'fixture-two']);
  const second = product([base, base], ['adjust'], duplicateId);
  const lists = [first, second];
  const variables: { first: number; after: string | null }[] = [];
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
    } else if (body.query.includes('Tees4ReadAdjustCandidates')) {
      variables.push(body.variables);
      const firstPage = body.variables.after === null;
      const nodes = firstPage ? [first] : [{ ...first, tags: ['ADJUST'] }, second];
      data = { products: { nodes, pageInfo: { hasNextPage: firstPage, endCursor: 'second' } } };
    } else {
      const current = lists.find(value => value.id === body.variables.id)!;
      data = { product: { ...current, options: current.options.map(option => ({ ...option, optionValues: option.values.map(name => ({ name })) })),
        variants: { nodes: current.variants, pageInfo: { hasNextPage: false } } } };
    }
    return Response.json({ data }, { headers: { 'X-Shopify-API-Version': '2026-10' } });
  };
  const shopify = new ShopifyReadonlyClient({ shopId, domain: 'fixture.myshopify.com', version: '2026-10',
    clientId: 'fixture-id', clientSecret: 'fixture-secret' }, fetcher);
  const result = await run({ shopify });
  assert.equal(result[0]?.state, 'MANUAL_REVIEW');
  assert.deepEqual(result[0]?.observations.map(row => row.productId), [productId, duplicateId]);
  assert.deepEqual(variables, [{ first: 100, after: null, search: 'tag:adjust' }, { first: 100, after: 'second', search: 'tag:adjust' }]);
});
