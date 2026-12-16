import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { parseExportDetail } from '../src/mockupify-readonly.js';
import { previewMockupifySkuReplacement } from '../src/mockupify-sku-replacement.js';
import { discoverProduction } from '../src/production-discovery.js';
import { ProductionQueue } from '../src/production-queue.js';
import { readProductionRegistry } from '../src/production-registry.js';
import { mockupifyOperations } from '../src/mockupify-writer-model.js';
import { masterInput } from '../src/sheets.js';
import { approveSkuReplacement, dryRunSkuReplacement, executeSkuReplacement, reconcileSkuReplacement, simulateSkuReplacement } from '../src/shopify-sku-execution.js';
import { shopifySkuWriter } from '../src/shopify-sku-write-adapter.js';
import { processAutomaticSku } from '../src/shopify-sku-automatic.js';
import { reportSupervisedSkuPilot } from '../src/shopify-sku-pilot-report.js';
import type { SimulatedSkuWriter } from '../src/shopify-sku-write-adapter.js';
import { WorkerError } from '../src/model.js';
import type { ProductRead } from '../src/shopify-readonly.js';
import { Store } from '../src/store.js';
import { FakeMockupify, initialTime, input, png, productGid, review, shop } from './mockupify-writer-fixture.js';

const colors = ['Black', 'White'];
const sizes = ['X-Small', 'Small', 'Medium', 'Large', 'X-Large', '2X-Large', '3X-Large'];
const initialSkus = [
  '70253-Black-X-Small', '70253-Black-Small', '70253-Black-Medium', '70253-Black-Large',
  '70253-Black-X-Large', '70253-Black-2X-Large', '70253-Black-3X-Large',
  '70253-White-X-Small', '70253-White-Small', '70253-White-Medium', '70253-White-Large',
  '70253-White-X-Large', '70253-White-2X-Large', '70253-White-3X-Large',
];
const assignment = {
  spreadsheetId: masterInput.spreadsheetId, rowNumber: 9, productSku: input.source.productSku!,
  artworkSku: input.source.artworkSku!, shopId: shop.id, productId: productGid,
};
const sourceRow = { rowNumber: 9, productSku: assignment.productSku, artworkSku: assignment.artworkSku };

function databaseFixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'tees4-sku-replacement-'));
  const path = join(directory, 'worker.sqlite');
  const cleanup = new DisposableStack();
  cleanup.defer(() => rmSync(directory, { recursive: true, force: true }));
  t.after(() => cleanup.dispose());
  return {
    path,
    openStore: (options?: ConstructorParameters<typeof Store>[1]) =>
      cleanup.adopt(new Store(path, options), store => store.close()),
  };
}

async function seed(store: Store, approve = true) {
  const api = new FakeMockupify();
  api.designId = 70253;
  const variants = colors.flatMap(Color => sizes.map(Size => ({ options: { Color, Size }, price: '18.99' })));
  for (const color of api.catalog.find(template => template.id === 10779)!.colors) {
    color.sizes = sizes;
    color.price = '18.99';
  }
  api.shopifyVariants = variants;
  api.shopifySkus = initialSkus;
  const writer = api.writer(store);
  const { correlationId } = (await writer.prepare(input, { ...review, product: { ...review.product, variants } }, png)).plan.correlation;
  for (const operation of mockupifyOperations) {
    await writer.dispatch(correlationId, operation, api.approve(store, correlationId, operation), png);
  }
  api.finish();
  const journal = await writer.reconcile(correlationId);
  assert.equal(journal.exportStatus, 'validated_for_binding_review');
  // Build persisted production-shaped evidence using only simulated provider calls.
  const { skuHandoff: _handoff, ...legacyJournal } = journal;
  store.updateMockupifyJournal({ ...legacyJournal, plan: { ...journal.plan, mode: 'production' } }, { event: 'fixture' });
  const snapshot: ProductRead = {
    id: productGid, title: review.product.title, handle: 'fixture', status: 'ACTIVE', vendor: review.product.vendor,
    tags: review.product.tags, productType: 'Tank Top', publishedAt: null,
    createdAt: new Date(initialTime).toISOString(), updatedAt: new Date(initialTime).toISOString(),
    options: [{ id: 'fixture-color', name: 'Color', position: 1, values: colors },
      { id: 'fixture-size', name: 'Size', position: 2, values: sizes }],
    variants: variants.map(({ options }, index) => ({
      id: `gid://shopify/ProductVariant/${index + 8}`, sku: initialSkus[index]!,
      selectedOptions: Object.entries(options).map(([name, value]) => ({ name, value })),
    })),
  };
  const binding = store.createProductBinding(assignment, 'Fixture operator', snapshot, initialTime);
  if (approve) store.recordProductBindingReview(binding.id, {
    event: 'approved', by: 'Fixture owner', at: initialTime + 1, source: 'Fixture export evidence',
  });
  return { id: binding.id, correlationId, snapshot };
}

function liveEvidence(snapshot: ProductRead) {
  return { shopId: shop.id, shopify: { async product() { return structuredClone(snapshot); } },
    async readMasterInput() { return [sourceRow]; } };
}

test('maps the complete pilot SKU pattern from the approved binding and leaves the SQLite records intact', async t => {
  const { openStore } = databaseFixture(t);
  const store = openStore();
  const { id, correlationId, snapshot } = await seed(store);
  const before = [store.inspectProductBinding(id), store.inspectMockupifyJournal(correlationId)];
  const reader = openStore({ readOnly: true });
  const preview = await previewMockupifySkuReplacement(reader, id, liveEvidence(snapshot), () => initialTime);
  assert.equal(preview.mode, 'read_only');
  assert.equal(preview.executionAuthorized, false);
  assert.equal(preview.variantCount, 14);
  assert.deepEqual(preview.provenance, { correlationId, batchId: 71, designId: 70253, exportId: 301 });
  assert.deepEqual(preview.variants, snapshot.variants.map((variant, index) => ({
    variantId: variant.id, color: colors[Math.floor(index / sizes.length)], size: sizes[index % sizes.length],
    currentSku: initialSkus[index], targetSku: assignment.productSku, eligibility: 'ELIGIBLE_FOR_REVIEW',
  })));
  assert.deepEqual([store.inspectProductBinding(id), store.inspectMockupifyJournal(correlationId)], before);
});

test('holds preview eligibility from 4:15 PM inclusive until 10:00 PM exclusive in Chicago', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const { id, snapshot } = await seed(store);
  for (const [timestamp, deferred] of [
    ['2026-11-27T22:14:29Z', false], ['2026-11-27T22:14:30Z', true], ['2026-11-27T22:15:00Z', true],
    ['2026-11-28T03:59:59Z', true], ['2026-11-28T04:00:00Z', false],
  ] as const) {
    const preview = await previewMockupifySkuReplacement(store, id, liveEvidence(snapshot), () => Date.parse(timestamp));
    assert.equal(preview.status, deferred ? 'DEFERRED_PROTECTED_WINDOW' : 'ELIGIBLE_FOR_REVIEW');
    assert.equal(preview.futureWritesProtectedUntil, deferred ? '2026-11-28T04:00:00.000Z' : null);
    assert.ok(preview.variants.every(variant => variant.eligibility === preview.status));
    assert.equal(preview.executionAuthorized, false);
  }
});

test('rejects mismatched provenance and unapproved bindings before provider reads', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const { id, correlationId, snapshot } = await seed(store, false);
  const evidence = { ...liveEvidence(snapshot), async readMasterInput(): Promise<never> { return assert.fail('No provider reads expected'); } };
  const preview = () => previewMockupifySkuReplacement(store, id, evidence);
  await assert.rejects(preview(), { code: 'SKU_REPLACEMENT_APPROVAL_REQUIRED' });
  store.recordProductBindingReview(id, { event: 'approved', by: 'Fixture owner', at: initialTime, source: 'Fixture export' });
  const journal = store.getMockupifyJournal(correlationId);
  for (const change of [
    { exportStatus: 'held' as const }, { designId: 70254 }, { exportId: 302 }, { exportId: null },
    { shopifyProductGid: 'gid://shopify/Product/3' },
    { observedProductGids: [productGid, 'gid://shopify/Product/3'] },
    { plan: { ...journal.plan, source: { ...journal.plan.source, productSku: 'wrong-sku' } } },
  ]) {
    store.updateMockupifyJournal({ ...journal, ...change, revision: store.getMockupifyJournal(correlationId).revision }, { event: 'fixture' });
    await assert.rejects(preview(), { code: 'MOCKUPIFY_PROVENANCE_REQUIRED' });
  }
});

test('rejects drift, duplicates, missing variants, unexpected SKUs, and mixed or completed Hextom stages', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const { id, snapshot } = await seed(store);
  const rejectChange = (edit: (product: ProductRead) => void, code: string) => {
    const changed = structuredClone(snapshot);
    edit(changed);
    return assert.rejects(previewMockupifySkuReplacement(store, id, liveEvidence(changed)), { code });
  };
  await rejectChange(product => { product.id = 'gid://shopify/Product/3'; }, 'SHOPIFY_PRODUCT_MISMATCH');
  await rejectChange(product => { product.title = 'Changed title'; }, 'SKU_REPLACEMENT_BINDING_DRIFT');
  await rejectChange(product => { product.variants[0]!.id = 'gid://shopify/ProductVariant/99'; }, 'SKU_REPLACEMENT_BINDING_DRIFT');
  await rejectChange(product => { product.variants[0]!.id = product.variants[1]!.id; }, 'SKU_REPLACEMENT_VARIANTS');
  await rejectChange(product => { product.variants[1]!.sku = product.variants[0]!.sku; }, 'SKU_REPLACEMENT_VARIANTS');
  await rejectChange(product => { product.variants[1]!.selectedOptions = product.variants[0]!.selectedOptions; }, 'SKU_REPLACEMENT_VARIANTS');
  await rejectChange(product => { product.variants.pop(); }, 'SKU_REPLACEMENT_VARIANTS');
  await rejectChange(product => { product.options[0]!.position = 2; }, 'SKU_REPLACEMENT_OPTIONS');
  await rejectChange(product => { product.variants[0]!.selectedOptions[0]!.name = 'Colour'; }, 'SKU_REPLACEMENT_OPTIONS');
  await rejectChange(product => { product.tags = ['ADJUST']; }, 'SKU_REPLACEMENT_STAGE_CHANGED');
  for (const sku of [null, '', '70254-Black-X-Small', '70253-black-X-Small']) {
    await rejectChange(product => { product.variants[0]!.sku = sku; }, 'SKU_REPLACEMENT_UNEXPECTED_SKU');
  }
  for (const sku of [assignment.productSku, `${assignment.productSku}-Black-X-Small`]) {
    await rejectChange(product => { product.variants[0]!.sku = sku; }, 'SKU_REPLACEMENT_STAGE_CHANGED');
  }
  await rejectChange(product => {
    for (const variant of product.variants) variant.sku = assignment.productSku;
  }, 'SKU_REPLACEMENT_STAGE_CHANGED');
});

test('fails closed when Shopify, the source row, or the approved binding changes during the preview', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const { id, snapshot } = await seed(store);
  let reads = 0;
  await assert.rejects(previewMockupifySkuReplacement(store, id, {
    ...liveEvidence(snapshot), shopify: { async product() {
      const current = structuredClone(snapshot);
      if (++reads === 2) current.variants[0]!.sku = `${assignment.productSku}-Black-X-Small`;
      return current;
    } },
  }), { code: 'SHOPIFY_PRODUCT_CHANGED' });
  assert.equal(reads, 2);

  reads = 0;
  await assert.rejects(previewMockupifySkuReplacement(store, id, {
    ...liveEvidence(snapshot), async readMasterInput() {
      return ++reads === 1 ? [sourceRow] : [sourceRow, { ...sourceRow, rowNumber: 10 }];
    },
  }), { code: 'SKU_REPLACEMENT_SOURCE_CHANGED' });

  reads = 0;
  await assert.rejects(previewMockupifySkuReplacement(store, id, {
    ...liveEvidence(snapshot), async readMasterInput() {
      if (++reads === 2) store.recordProductBindingReview(id, {
        event: 'stale', review: 'recheck', by: 'Fixture operator', at: initialTime + 2, code: 'FIXTURE_DRIFT',
      });
      return [sourceRow];
    },
  }), { code: 'SKU_REPLACEMENT_BINDING_DRIFT' });
});

test('preview CLI rejects execute and requires an existing SQLite database', t => {
  const { path } = databaseFixture(t);
  const run = (...args: string[]) => spawnSync(process.execPath, [
    '--disable-warning=ExperimentalWarning', 'dist/src/cli.js', 'mockupify-sku-replacement-preview', 'fixture-binding', ...args,
  ], { encoding: 'utf8', env: { ...process.env, TEES4_DATABASE: path } });
  const execute = run('--execute');
  assert.equal(execute.status, 1);
  assert.match(execute.stderr, /CLI_USAGE/);
  const missing = run();
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /DATABASE_OPEN/);
  assert.equal(existsSync(path), false);
});

async function executionFixture(t: TestContext, database?: ReturnType<typeof databaseFixture>) {
  const store = database?.openStore() ?? new Store(':memory:');
  if (!database) t.after(() => store.close());
  const { id, correlationId, snapshot } = await seed(store);
  const evidence = liveEvidence(snapshot);
  const clock = () => initialTime + 10;
  const dryRun = await dryRunSkuReplacement(store, id, evidence, clock);
  const { plan } = dryRun;
  const approve = () => approveSkuReplacement(store, id, plan.id, 'Fixture owner', 'Fixture SKU execution review', evidence, clock);
  const requests: Parameters<SimulatedSkuWriter['updateSkus']>[0][] = [];
  const apply = (request: Parameters<SimulatedSkuWriter['updateSkus']>[0], count = request.variables.variants.length) => {
    const variants = request.variables.variants.slice(0, count).map(({ id, inventoryItem }) => {
      const variant = snapshot.variants.find(variant => variant.id === id)!;
      variant.sku = inventoryItem.sku;
      return { id, sku: variant.sku };
    });
    snapshot.updatedAt = new Date(initialTime + 100).toISOString();
    return variants;
  };
  const writer: SimulatedSkuWriter = {
    async verifyShop() { return { ...shop, scopes: ['write_products'] }; },
    hextomPaused: () => true,
    async updateSkus(request) {
      requests.push(request);
      return { httpStatus: 200, requestId: 'fixture-request', productId: productGid, variants: apply(request), userErrors: [] };
    },
  };
  return { store, id, correlationId, snapshot, evidence, clock, dryRun, plan, approve, requests, apply, writer };
}

test('Phase 22B dry-run maps all 14 variants and prepares a single SKU-only request', async t => {
  const { store, dryRun, plan, evidence, id, requests } = await executionFixture(t);
  assert.deepEqual(plan.variants.map(row => row.currentSku), initialSkus);
  assert.equal(dryRun.variantCount, 14);
  assert.equal(dryRun.executionAuthorized, false);
  assert.equal(dryRun.liveWritesEnabled, false);
  assert.deepEqual(dryRun.request.variables, {
    productId: productGid,
    variants: plan.variants.map(row => ({ id: row.variantId, inventoryItem: { sku: assignment.productSku } })),
  });
  assert.match(dryRun.request.query, /allowPartialUpdates: false/);
  const later = await dryRunSkuReplacement(store, id, evidence, () => Date.parse('2026-11-27T22:15:00Z'));
  assert.equal(later.status, 'DEFERRED_PROTECTED_WINDOW');
  assert.equal(later.plan.id, plan.id);
  assert.equal(requests.length, 0);
  assert.throws(() => store.shopifySkuJournal.getPlan(plan.id), { code: 'SKU_EXECUTION_APPROVAL_REQUIRED' });
});

test('one separately approved simulation updates 14 SKUs and journals the response and Shopify readback', async t => {
  const { store, plan, approve, evidence, writer, requests, clock, id, correlationId, snapshot } = await executionFixture(t);
  const history = () => [store.inspectProductBinding(id), store.inspectMockupifyJournal(correlationId)];
  const before = history();
  const beforeProduct = structuredClone(snapshot);
  await assert.rejects(simulateSkuReplacement(store, plan.id, 1, evidence, writer, clock), { code: 'SKU_EXECUTION_APPROVAL_REQUIRED' });
  const { approvalSequence } = await approve();
  const result = await simulateSkuReplacement(store, plan.id, approvalSequence, evidence, writer, clock);
  assert.equal(result.status, 'VERIFIED_COMPLETE');
  assert.equal(requests.length, 1);
  assert.equal(result.variants.length, 14);
  assert.ok(result.variants.every(row => row.status === 'AT_TARGET' && row.observedSku === assignment.productSku));
  assert.deepEqual(history(), before);
  assert.deepEqual(snapshot, { ...beforeProduct, updatedAt: snapshot.updatedAt,
    variants: beforeProduct.variants.map(variant => ({ ...variant, sku: assignment.productSku })) });
  const journal = store.shopifySkuJournal.inspect(plan.id);
  assert.deepEqual(journal.plan, plan);
  assert.deepEqual(journal.events.map(event => event.event), ['approved', 'claimed', 'shopify_response', 'readback']);
  assert.ok(journal.events.some(event => event.event === 'shopify_response' && event.response.requestId === 'fixture-request'));
  await assert.rejects(simulateSkuReplacement(store, plan.id, approvalSequence, evidence, writer, clock), { code: 'SKU_EXECUTION_ALREADY_CLAIMED' });
  assert.equal(requests.length, 1);
});

test('a changed SKU, variant set, Shopify product, binding or source invalidates an approved plan', async t => {
  const { store, plan, approve, evidence, writer, requests, clock, snapshot, correlationId, id } = await executionFixture(t);
  const { approvalSequence } = await approve();
  const simulate = (current = evidence) => simulateSkuReplacement(store, plan.id, approvalSequence, current, writer, clock);
  const changedProduct = (edit: (product: ProductRead) => void) => {
    const product = structuredClone(snapshot);
    edit(product);
    return liveEvidence(product);
  };
  await assert.rejects(simulate(changedProduct(product => { product.variants[0]!.sku = 'unexpected'; })),
    { code: 'SKU_REPLACEMENT_UNEXPECTED_SKU' });
  await assert.rejects(simulate(changedProduct(product => { product.variants.pop(); })), { code: 'SKU_REPLACEMENT_VARIANTS' });
  await assert.rejects(simulate(changedProduct(product => { product.variants[0]!.id = product.variants[1]!.id; })),
    { code: 'SKU_REPLACEMENT_VARIANTS' });
  await assert.rejects(simulate(changedProduct(product => { product.title = 'Changed'; })), { code: 'SKU_REPLACEMENT_BINDING_DRIFT' });
  await assert.rejects(simulate(changedProduct(product => { product.variants[0]!.sku = `${assignment.productSku}-Black-X-Small`; })),
    { code: 'SKU_REPLACEMENT_STAGE_CHANGED' });
  await assert.rejects(simulate({ ...evidence, async readMasterInput() { return [{ ...sourceRow, rowNumber: 10 }]; } }),
    { code: 'SKU_REPLACEMENT_SOURCE_CHANGED' });
  await assert.rejects(simulate({ ...evidence, async readMasterInput() {
    return [sourceRow, { ...sourceRow, rowNumber: 10, productSku: 'different-garment' }];
  } }), { code: 'SKU_EXECUTION_PLAN_CHANGED' });
  const provenance = store.getMockupifyJournal(correlationId);
  store.updateMockupifyJournal(provenance, { event: 'fixture' });
  await assert.rejects(simulate(), { code: 'SKU_EXECUTION_PLAN_CHANGED' });
  store.recordProductBindingReview(id, { event: 'stale', review: 'recheck', by: 'Fixture owner', at: initialTime, code: 'FIXTURE_DRIFT' });
  await assert.rejects(simulate(), { code: 'SKU_REPLACEMENT_APPROVAL_REQUIRED' });
  assert.equal(requests.length, 0);
});

test('approval requires the exact plan ID and the latest unexpired approval sequence', async t => {
  const { store, id, plan, approve, evidence, writer, requests, clock } = await executionFixture(t);
  await assert.rejects(approveSkuReplacement(store, id, 'different-plan', 'Fixture owner', 'Fixture review', evidence, clock),
    { code: 'SKU_EXECUTION_PLAN_CHANGED' });
  const first = await approve();
  const second = await approve();
  await assert.rejects(simulateSkuReplacement(store, plan.id, first.approvalSequence, evidence, writer, clock),
    { code: 'SKU_EXECUTION_APPROVAL_CHANGED' });
  await assert.rejects(simulateSkuReplacement(store, plan.id, second.approvalSequence, evidence, writer, () => second.expiresAt),
    { code: 'SKU_EXECUTION_APPROVAL_CHANGED' });
  let replaced = false;
  await assert.rejects(simulateSkuReplacement(store, plan.id, second.approvalSequence, {
    ...evidence, async readMasterInput() {
      if (!replaced) {
        replaced = true;
        await approve();
      }
      return [sourceRow];
    },
  }, writer, clock), { code: 'SKU_EXECUTION_APPROVAL_CHANGED' });
  assert.equal(requests.length, 0);
});

test('execution checks Shopify scope, Hextom pause, and both ends of the protected window', async t => {
  const { store, plan, evidence, writer, requests, id } = await executionFixture(t);
  const cutoff = Date.parse('2026-11-27T22:15:00Z');
  const end = Date.parse('2026-11-28T04:00:00Z');
  let now = cutoff - 31_000;
  const executionClock = () => now;
  const approval = await approveSkuReplacement(store, id, plan.id, 'Fixture owner', 'Fixture review', evidence, executionClock);
  const simulate = (adapter = writer, time = executionClock) =>
    simulateSkuReplacement(store, plan.id, approval.approvalSequence, evidence, adapter, time);
  await assert.rejects(simulate({ ...writer, async verifyShop() { return { ...shop, scopes: ['read_products'] }; } }),
    { code: 'SKU_EXECUTION_WRITE_SCOPE_REQUIRED' });
  await assert.rejects(simulate({ ...writer, hextomPaused: () => false }), { code: 'SKU_EXECUTION_HEXTOM_HOLD' });
  now = cutoff;
  await assert.rejects(simulate(), { code: 'HEXTOM_WINDOW' });
  now = cutoff - 31_000;
  let pauses = 0;
  await assert.rejects(simulate({ ...writer, hextomPaused() {
    if (++pauses === 2) now = cutoff;
    return true;
  } }), { code: 'HEXTOM_WINDOW' });
  assert.ok(store.shopifySkuJournal.inspect(plan.id).events.some(event => event.event === 'cancelled_before_send'));
  assert.equal(requests.length, 0);
  now = end - 1;
  const evening = await approveSkuReplacement(store, id, plan.id, 'Fixture owner', 'Fixture evening review', evidence, executionClock);
  await assert.rejects(simulateSkuReplacement(store, plan.id, evening.approvalSequence, evidence, writer, executionClock), { code: 'HEXTOM_WINDOW' });
  now = end;
  assert.equal((await simulateSkuReplacement(store, plan.id, evening.approvalSequence, evidence, writer, executionClock)).status, 'VERIFIED_COMPLETE');
  assert.equal(requests.length, 1);
});

test('journal records Shopify indexed validation errors and observes all original SKUs', async t => {
  const { store, plan, approve, evidence, writer, clock } = await executionFixture(t);
  const { approvalSequence } = await approve();
  const userErrors = [{ code: 'INVALID_INPUT', field: ['variants', '1', 'inventoryItem', 'sku'], message: 'Fixture SKU rejected' }];
  const result = await simulateSkuReplacement(store, plan.id, approvalSequence, evidence, {
    ...writer, async updateSkus() { return { productId: null, variants: null, userErrors }; },
  }, clock);
  assert.equal(result.status, 'VERIFIED_REJECTED');
  assert.ok(result.variants.every(variant => variant.status === 'AT_ORIGINAL'));
  assert.ok(store.shopifySkuJournal.inspect(plan.id).events.some(event => event.event === 'shopify_response'
    && event.response.userErrors?.[0]?.field?.[1] === '1'));
});

test('partial results are held and read-only recovery preserves transformed SKUs', async t => {
  const { store, plan, approve, evidence, writer, clock, snapshot, apply, requests } = await executionFixture(t);
  const { approvalSequence } = await approve();
  const sim = simulateSkuReplacement(store, plan.id, approvalSequence, evidence, {
    ...writer, async updateSkus(request) {
      requests.push(request);
      return { productId: productGid, variants: apply(request, 3), userErrors: [] };
    },
  }, clock);
  const result = await sim;
  assert.equal(result.status, 'HELD_PARTIAL_UPDATE');
  assert.equal(result.variants.filter(variant => variant.status === 'AT_TARGET').length, 3);
  assert.equal(result.variants.filter(variant => variant.status === 'AT_ORIGINAL').length, 11);
  snapshot.variants[0]!.sku = `${assignment.productSku}-Black-X-Small`;
  const recovery = await reconcileSkuReplacement(store, plan.id, evidence, clock);
  assert.equal(recovery.status, 'HELD_POSSIBLE_HEXTOM_OR_UNEXPECTED_SKU');
  assert.equal(recovery.variants[0]!.observedSku, snapshot.variants[0]!.sku);
  await assert.rejects(simulateSkuReplacement(store, plan.id, approvalSequence, evidence, writer, clock), { code: 'SKU_EXECUTION_ALREADY_CLAIMED' });
  assert.equal(requests.length, 1);
});

test('network failures never resend and fresh readback can recover a lost successful response', async t => {
  const { store, plan, approve, evidence, writer, clock, apply, requests } = await executionFixture(t);
  const { approvalSequence } = await approve();
  let offline = false;
  const networkEvidence = { ...evidence, shopify: { async product() {
    if (offline) throw new WorkerError('SHOPIFY_TRANSIENT', 'Fixture connection failure');
    return evidence.shopify.product();
  } } };
  await assert.rejects(simulateSkuReplacement(store, plan.id, approvalSequence, networkEvidence, {
    ...writer, async updateSkus(request) {
      requests.push(request);
      apply(request);
      offline = true;
      throw new Error('Fixture lost response');
    },
  }, clock), { code: 'SHOPIFY_TRANSIENT' });
  assert.deepEqual(store.shopifySkuJournal.inspect(plan.id).events.slice(-2).map(event => event.event), ['dispatch_error', 'readback_error']);
  offline = false;
  const result = await reconcileSkuReplacement(store, plan.id, networkEvidence, clock);
  assert.equal(result.status, 'VERIFIED_TARGETS_DISPATCH_UNCONFIRMED');
  await assert.rejects(simulateSkuReplacement(store, plan.id, approvalSequence, networkEvidence, writer, clock),
    { code: 'SKU_EXECUTION_ALREADY_CLAIMED' });
  assert.equal(requests.length, 1);
});

test('a persisted claim holds an interrupted execution even when all variants still have original SKUs', async t => {
  const database = databaseFixture(t);
  const { store, plan, approve, evidence, writer, clock, requests } = await executionFixture(t, database);
  const { approvalSequence } = await approve();
  store.shopifySkuJournal.claim(plan, approvalSequence, clock(), () => {});
  const restarted = database.openStore({ existing: true });
  assert.equal((await reconcileSkuReplacement(restarted, plan.id, evidence, clock)).status, 'HELD_DISPATCH_UNCONFIRMED');
  await assert.rejects(simulateSkuReplacement(restarted, plan.id, approvalSequence, evidence, writer, clock),
    { code: 'SKU_EXECUTION_ALREADY_CLAIMED' });
  assert.equal(requests.length, 0);
});

test('concurrent executors that cleared preflight can dispatch only once across SQLite connections', async t => {
  const database = databaseFixture(t);
  const { store, plan, approve, evidence, writer, clock, requests } = await executionFixture(t, database);
  const other = database.openStore({ existing: true });
  const { approvalSequence } = await approve();
  const firstRead = Promise.withResolvers<void>();
  const resumeRead = Promise.withResolvers<void>();
  const secondClaim = Promise.withResolvers<void>();
  const resumeWrite = Promise.withResolvers<void>();
  let reads = 0;
  const first = simulateSkuReplacement(store, plan.id, approvalSequence, {
    ...evidence, shopify: { async product() {
      if (++reads === 2) {
        firstRead.resolve();
        await resumeRead.promise;
      }
      return evidence.shopify.product();
    } },
  }, writer, clock);
  await firstRead.promise;
  const second = simulateSkuReplacement(other, plan.id, approvalSequence, evidence, {
    ...writer, async updateSkus(request) {
      secondClaim.resolve();
      await resumeWrite.promise;
      return writer.updateSkus(request);
    },
  }, clock);
  await secondClaim.promise;
  try {
    resumeRead.resolve();
    await assert.rejects(first, { code: 'SKU_EXECUTION_ALREADY_CLAIMED' });
  } finally {
    resumeWrite.resolve();
    await second;
  }
  assert.equal(requests.length, 1);
});

test('first SKU approval adds an immutable journal and preserves an existing registry and its durability history', async t => {
  const database = databaseFixture(t);
  const { path } = database;
  const { store, plan, approve, id, correlationId } = await executionFixture(t, database);
  const before = [store.inspectProductBinding(id), store.inspectMockupifyJournal(correlationId)];
  assert.ok((await store.verifyMockupifyDurability(dirname(path))).admitted);
  await approve();
  assert.equal(store.mockupifyDurabilityStatus().admitted, false);
  assert.deepEqual([store.inspectProductBinding(id), store.inspectMockupifyJournal(correlationId)], before);
  using db = new DatabaseSync(path);
  assert.throws(() => db.prepare('UPDATE shopify_sku_plans SET body = ? WHERE id = ?').run('{}', plan.id), /append-only/);
  assert.throws(() => db.prepare('UPDATE shopify_sku_approvals SET body = ? WHERE plan_id = ?').run('{}', plan.id), /append-only/);
  assert.throws(() => db.prepare('DELETE FROM shopify_sku_events WHERE plan_id = ?').run(plan.id), /append-only/);
  assert.ok((await store.verifyMockupifyDurability(dirname(path))).admitted);
});

test('the SKU CLI defaults to read-only verification and requires explicit live flags', t => {
  const { path } = databaseFixture(t);
  const run = (...args: string[]) => spawnSync(process.execPath, [
    '--disable-warning=ExperimentalWarning', 'dist/src/cli.js', ...args,
  ], { encoding: 'utf8', env: { ...process.env, TEES4_DATABASE: path } });
  assert.match(run('mockupify-sku-replacement-execute', 'fixture-binding').stderr, /CLI_USAGE/);
  assert.match(run('mockupify-sku-replacement-dry-run', 'fixture-binding', '--execute').stderr, /CLI_USAGE/);
  assert.match(run('mockupify-sku-replacement-dry-run', 'fixture-binding').stderr, /DATABASE_OPEN/);
  assert.match(run('mockupify-sku-replacement-run', 'fixture-binding').stderr, /DATABASE_OPEN/);
  assert.match(run('mockupify-sku-replacement-approve', 'fixture-binding', 'fixture-plan', '--by', 'owner', '--source', 'review').stderr, /DATABASE_OPEN/);
  assert.equal(existsSync(path), false);
  const store = new Store(path);
  store.close();
  assert.match(run('mockupify-sku-replacement-run', 'fixture-binding', '--execute').stderr, /CLI_USAGE/);
  assert.match(run('mockupify-sku-replacement-run', 'fixture-binding', '--plan-id', 'fixture-plan').stderr, /CLI_USAGE/);
  assert.match(run('mockupify-sku-replacement-run', 'fixture-binding', '--execute',
    '--plan-id', '0'.repeat(64), '--approval-sequence', '1').stderr, /SKU_EXECUTION_APPROVAL_REQUIRED/);
  const inspect = run('mockupify-sku-replacement-inspect', 'fixture-plan');
  assert.match(inspect.stderr, /SKU_EXECUTION_APPROVAL_REQUIRED/);
});

type SkuRequest = Parameters<SimulatedSkuWriter['updateSkus']>[0];
const skuWriterApiVersion = '2026-10';
const skuWriterInstallation = 'gid://shopify/AppInstallation/124';
const skuWriterEnv = {
  TEES4_SHOPIFY_SHOP_ID: shop.id,
  TEES4_SHOPIFY_API_VERSION: skuWriterApiVersion,
  TEES4_SHOPIFY_DOMAIN: shop.domain,
  TEES4_SHOPIFY_CLIENT_ID: 'fixture-reader',
  TEES4_SHOPIFY_CLIENT_SECRET: 'fixture-reader-secret',
  TEES4_SHOPIFY_SKU_WRITE_CLIENT_ID: 'fixture-writer',
  TEES4_SHOPIFY_SKU_WRITE_CLIENT_SECRET: 'fixture-writer-secret',
  TEES4_SHOPIFY_SKU_WRITE_INSTALLATION_ID: skuWriterInstallation,
};

const singleAppWriterEnv = {
  ...skuWriterEnv,
  TEES4_SHOPIFY_SKU_WRITE_CLIENT_ID: skuWriterEnv.TEES4_SHOPIFY_CLIENT_ID,
  TEES4_SHOPIFY_SKU_WRITE_CLIENT_SECRET: skuWriterEnv.TEES4_SHOPIFY_CLIENT_SECRET,
  TEES4_SHOPIFY_SKU_WRITE_ALLOW_SINGLE_APP: 'true',
};

async function liveExecutionFixture(t: TestContext, { database, env = skuWriterEnv }: {
  database?: ReturnType<typeof databaseFixture>; env?: typeof skuWriterEnv;
} = {}) {
  const fixture = await executionFixture(t, database);
  const { id, store, evidence, plan, correlationId, requests, apply } = fixture;
  const { history } = store.inspectMockupifyJournal(correlationId);
  const observation = history.find(event => event && typeof event === 'object' &&
    'event' in event && event.event === 'mockupify_export_read') as { detail: ReturnType<typeof parseExportDetail> };
  let now = fixture.clock();
  let scopes = ['read_products', 'read_publications', 'write_products'];
  let authenticatedShop = { id: shop.id, myshopifyDomain: shop.domain };
  let installationId = skuWriterInstallation;
  let result = (request: SkuRequest): Response => shopifyResponse({
    data: { productVariantsBulkUpdate: { product: { id: productGid }, productVariants: apply(request), userErrors: [] } },
  });
  const calls: string[] = [];
  const clock = () => now;
  const pause = { shopId: shop.id, productId: productGid, paused: true, verifiedBy: 'Fixture Hextom operator',
    source: 'Fixture Hextom admin observation', verifiedAt: now, holdUntil: now + 10 * 60_000 };
  const liveEvidence = {
    ...evidence,
    readPause: (): unknown => ({ ...pause }),
    async readExport(exportId: number) {
      calls.push('export');
      assert.equal(exportId, observation.detail.id);
      return structuredClone(observation.detail);
    },
    async readMasterInput() {
      calls.push('source');
      return evidence.readMasterInput();
    },
    shopify: { async product() {
      calls.push('product');
      return evidence.shopify.product();
    } },
  };
  const fetcher: typeof fetch = async (url, init) => {
    assert.equal(init?.method, 'POST');
    assert.equal(init?.redirect, 'error');
    assert.ok(init?.signal);
    if (String(url) === `https://${shop.domain}/admin/oauth/access_token`) {
      calls.push('token');
      const params = new URLSearchParams(String(init?.body));
      assert.equal(params.get('client_id'), env.TEES4_SHOPIFY_SKU_WRITE_CLIENT_ID);
      assert.equal(params.get('client_secret'), env.TEES4_SHOPIFY_SKU_WRITE_CLIENT_SECRET);
      return Response.json({ access_token: 'fixture-writer-token', expires_in: 3600 });
    }
    assert.equal(String(url), `https://${shop.domain}/admin/api/${skuWriterApiVersion}/graphql.json`);
    assert.equal(new Headers(init?.headers).get('X-Shopify-Access-Token'), 'fixture-writer-token');
    const request = JSON.parse(String(init?.body)) as SkuRequest;
    if (request.query.startsWith('query Tees4SkuWriteIdentity')) {
      calls.push('identity');
      return shopifyResponse({ data: { shop: authenticatedShop,
        currentAppInstallation: { id: installationId, accessScopes: scopes.map(handle => ({ handle })) } } });
    }
    calls.push('mutation');
    requests.push(request);
    return result(request);
  };
  const approveLive = () => approveSkuReplacement(store, id, plan.id, 'Fixture owner', 'Fixture live approval', evidence, clock, true);
  const run = (approvalSequence: number, overrides: Partial<typeof liveEvidence> = {}, execute = true, planId = plan.id) =>
    executeSkuReplacement(store, { execute, bindingId: id, planId, approvalSequence }, { ...liveEvidence, ...overrides },
      shopifySkuWriter(env, fetcher, clock), clock);
  return { ...fixture, liveEvidence, run, approveLive, pause, calls, clock,
    setTime: (value: number) => { now = value; }, setScopes: (value: string[]) => { scopes = value; },
    setShop: (value: typeof authenticatedShop) => { authenticatedShop = value; },
    setInstallation: (value: string) => { installationId = value; }, setResult: (value: typeof result) => { result = value; } };
}

function shopifyResponse(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { 'X-Shopify-API-Version': skuWriterApiVersion, 'X-Request-ID': 'fixture-request-id' } });
}

test('live path authenticates the separate installation and sends exactly the approved 14 SKU-only updates', async t => {
  const f = await liveExecutionFixture(t);
  const approval = await f.approveLive();
  const result = await f.run(approval.approvalSequence);
  assert.equal(result.status, 'VERIFIED_COMPLETE');
  assert.deepEqual(f.requests, [f.dryRun.request]);
  assert.deepEqual(f.calls, ['token', 'identity', 'export', 'source', 'source', 'product', 'product', 'mutation', 'product', 'product']);
  const events = f.store.shopifySkuJournal.inspect(f.plan.id).events;
  assert.deepEqual(events.map(entry => entry.event), ['approved', 'claimed', 'shopify_response', 'readback']);
  const claim = events[1];
  assert.equal(claim?.event === 'claimed' && claim.live?.installationId, skuWriterInstallation);
  assert.equal(claim?.event === 'claimed' && claim.live?.hextomPause.source, f.pause.source);
  assert.equal(events[3]?.event === 'readback' && events[3].hextomPauseVerified, true);
});

test('shared writer credentials require an explicit opt-in and a complete matching pair', () => {
  const noFetch: typeof fetch = async () => assert.fail('Unexpected Shopify request');
  for (const flag of [undefined, 'false', 'TRUE', '1']) {
    assert.throws(() => shopifySkuWriter({ ...singleAppWriterEnv, TEES4_SHOPIFY_SKU_WRITE_ALLOW_SINGLE_APP: flag }, noFetch),
      { code: 'SKU_EXECUTION_INSTALLATION_UNAUTHORIZED' });
  }
  for (const overrides of [
    { TEES4_SHOPIFY_SKU_WRITE_CLIENT_ID: skuWriterEnv.TEES4_SHOPIFY_SKU_WRITE_CLIENT_ID },
    { TEES4_SHOPIFY_SKU_WRITE_CLIENT_SECRET: skuWriterEnv.TEES4_SHOPIFY_SKU_WRITE_CLIENT_SECRET },
    { TEES4_SHOPIFY_SKU_WRITE_INSTALLATION_ID: 'gid://shopify/Shop/124' },
  ]) {
    assert.throws(() => shopifySkuWriter({ ...singleAppWriterEnv, ...overrides }, noFetch),
      { code: 'SKU_EXECUTION_INSTALLATION_UNAUTHORIZED' });
  }
});

test('single-app live path verifies and journals one exact 14-variant dispatch and readback', async t => {
  const f = await liveExecutionFixture(t, { env: singleAppWriterEnv });
  const { approvalSequence } = await f.approveLive();
  assert.equal((await f.run(approvalSequence)).status, 'VERIFIED_COMPLETE');
  assert.equal(f.requests[0]?.variables.variants.length, 14);
  assert.deepEqual(f.requests, [f.dryRun.request]);
  assert.deepEqual(f.calls, ['token', 'identity', 'export', 'source', 'source', 'product', 'product', 'mutation', 'product', 'product']);
  const { events } = f.store.shopifySkuJournal.inspect(f.plan.id);
  assert.deepEqual(events.map(entry => entry.event), ['approved', 'claimed', 'shopify_response', 'readback']);
  const claim = events[1];
  assert.equal(claim?.event === 'claimed' && claim.live?.installationId, skuWriterInstallation);
  assert.equal(events[3]?.event === 'readback' && events[3].hextomPauseVerified, true);

  const callsBeforeRepeat = f.calls.length;
  await assert.rejects(f.run(approvalSequence), { code: 'SKU_EXECUTION_ALREADY_CLAIMED' });
  assert.equal(f.calls.length, callsBeforeRepeat);
  assert.equal(f.requests.length, 1);
});

test('single-app live path rejects inexact, simulated, superseded and expired approvals before contacting Shopify', async t => {
  const f = await liveExecutionFixture(t, { env: singleAppWriterEnv });
  const simulationApproval = await f.approve();
  await assert.rejects(f.run(simulationApproval.approvalSequence), { code: 'SKU_EXECUTION_APPROVAL_MODE' });
  const superseded = await f.approveLive();
  const approval = await f.approveLive();
  await assert.rejects(f.run(superseded.approvalSequence), { code: 'SKU_EXECUTION_APPROVAL_CHANGED' });
  await assert.rejects(f.run(approval.approvalSequence, {}, false), { code: 'SKU_EXECUTION_APPROVAL_REQUIRED' });
  await assert.rejects(f.run(approval.approvalSequence, {}, true, '1'.repeat(64)), { code: 'SKU_EXECUTION_APPROVAL_REQUIRED' });
  f.setTime(approval.expiresAt);
  await assert.rejects(f.run(approval.approvalSequence), { code: 'SKU_EXECUTION_APPROVAL_CHANGED' });
  assert.deepEqual(f.calls, []);
});

test('single-app live path independently verifies the authenticated shop ID, domain, installation and write scope', async t => {
  const f = await liveExecutionFixture(t, { env: singleAppWriterEnv });
  const { approvalSequence } = await f.approveLive();
  f.setShop({ id: 'gid://shopify/Shop/999', myshopifyDomain: shop.domain });
  await assert.rejects(f.run(approvalSequence), { code: 'SHOPIFY_SHOP_MISMATCH' });
  f.setShop({ id: shop.id, myshopifyDomain: 'other.myshopify.com' });
  await assert.rejects(f.run(approvalSequence), { code: 'SHOPIFY_SHOP_MISMATCH' });
  f.setShop({ id: shop.id, myshopifyDomain: shop.domain });
  f.setScopes(['read_products', 'read_publications']);
  await assert.rejects(f.run(approvalSequence), { code: 'SKU_EXECUTION_WRITE_SCOPE_REQUIRED' });
  f.setScopes(['read_products', 'read_publications', 'write_products']);
  f.setInstallation('gid://shopify/AppInstallation/125');
  await assert.rejects(f.run(approvalSequence), { code: 'SKU_EXECUTION_INSTALLATION_UNAUTHORIZED' });
  assert.deepEqual(f.calls, ['token', 'identity', 'token', 'identity', 'token', 'identity', 'token', 'identity']);
  assert.equal(f.requests.length, 0);
});

test('single-app live path stops on missing, expired, mismatched or withdrawn Hextom pause evidence', async t => {
  const f = await liveExecutionFixture(t, { env: singleAppWriterEnv });
  const { approvalSequence } = await f.approveLive();
  for (const pause of [null, { ...f.pause, paused: false }, { ...f.pause, productId: 'gid://shopify/Product/9' },
    { ...f.pause, holdUntil: f.clock() }]) {
    await assert.rejects(f.run(approvalSequence, { readPause: () => pause }), { code: 'SKU_EXECUTION_HEXTOM_HOLD' });
  }
  let reads = 0;
  await assert.rejects(f.run(approvalSequence, { readPause: () => ++reads === 1 ? f.pause : null }),
    { code: 'SKU_EXECUTION_HEXTOM_HOLD' });
  assert.equal(f.requests.length, 0);
  assert.equal(f.store.shopifySkuJournal.inspect(f.plan.id).events.at(-1)?.event, 'cancelled_before_send');
});

test('live readback holds an acknowledged result when the Hextom pause expires during the reads', async t => {
  const f = await liveExecutionFixture(t);
  const { approvalSequence } = await f.approveLive();
  let reads = 0;
  const result = await f.run(approvalSequence, { shopify: { async product() {
    if (++reads === 4) f.setTime(f.pause.holdUntil);
    return f.evidence.shopify.product();
  } } });
  assert.equal(result.status, 'HELD_HEXTOM_PAUSE_UNVERIFIED');
  assert.equal((await reconcileSkuReplacement(f.store, f.plan.id, f.evidence, f.clock)).status, 'HELD_HEXTOM_PAUSE_UNVERIFIED');
  await assert.rejects(f.run(approvalSequence), { code: 'SKU_EXECUTION_ALREADY_CLAIMED' });
  assert.equal(f.requests.length, 1);
});

test('single-app live path blocks the protected window and rechecks the cutoff immediately before dispatch', async t => {
  const f = await liveExecutionFixture(t, { env: singleAppWriterEnv });
  const cutoff = Date.parse('2026-11-27T22:15:00Z');
  const end = Date.parse('2026-11-28T04:00:00Z');
  const prepare = async (at: number) => {
    f.setTime(at);
    Object.assign(f.pause, { verifiedAt: at, holdUntil: at + 60_000 });
    return (await f.approveLive()).approvalSequence;
  };
  const afternoon = await prepare(cutoff - 31_000);
  let reads = 0;
  await assert.rejects(f.run(afternoon, { readPause: () => {
    if (++reads === 2) f.setTime(cutoff);
    return f.pause;
  } }), { code: 'HEXTOM_WINDOW' });
  assert.equal(f.store.shopifySkuJournal.inspect(f.plan.id).events.at(-1)?.event, 'cancelled_before_send');
  await assert.rejects(f.run(afternoon), { code: 'HEXTOM_WINDOW' });
  const evening = await prepare(end - 1);
  await assert.rejects(f.run(evening), { code: 'HEXTOM_WINDOW' });
  assert.equal(f.requests.length, 0);
  f.setTime(end);
  assert.equal((await f.run(evening)).status, 'VERIFIED_COMPLETE');
});

test('live path blocks changes to Mockupify export provenance before dispatch', async t => {
  const f = await liveExecutionFixture(t);
  const { approvalSequence } = await f.approveLive();
  await assert.rejects(f.run(approvalSequence, { async readExport(id) {
    const detail = await f.liveEvidence.readExport(id);
    detail.products[0]!.shopifyProductGid = 'gid://shopify/Product/9';
    return detail;
  } }), { code: 'MOCKUPIFY_PROVENANCE_REQUIRED' });
  assert.equal(f.requests.length, 0);
});

test('live path holds partial mutation results and requires explicit read-only reconciliation', async t => {
  const f = await liveExecutionFixture(t);
  const { approvalSequence } = await f.approveLive();
  f.setResult(request => shopifyResponse({ data: { productVariantsBulkUpdate: {
    product: { id: productGid }, productVariants: f.apply(request, 3),
    userErrors: [{ code: 'INVALID_INPUT', field: ['variants', '3', 'inventoryItem', 'sku'], message: 'Fixture error' }],
  } } }));
  await assert.rejects(f.run(approvalSequence), { code: 'SKU_EXECUTION_RECONCILIATION_REQUIRED' });
  assert.equal(f.calls.at(-1), 'mutation');
  const recovery = await reconcileSkuReplacement(f.store, f.plan.id, f.evidence, f.clock);
  assert.equal(recovery.status, 'HELD_PARTIAL_UPDATE');
  assert.equal(recovery.variants.filter(variant => variant.status === 'AT_TARGET').length, 3);
  await assert.rejects(f.run(approvalSequence), { code: 'SKU_EXECUTION_ALREADY_CLAIMED' });
  assert.equal(f.requests.length, 1);
});

test('live path retains the exclusive claim after a connection interruption and restart', async t => {
  const database = databaseFixture(t);
  const f = await liveExecutionFixture(t, { database });
  const { approvalSequence } = await f.approveLive();
  f.setResult(request => {
    f.apply(request);
    throw new DOMException('Fixture timeout', 'TimeoutError');
  });
  await assert.rejects(f.run(approvalSequence), { code: 'SKU_EXECUTION_RECONCILIATION_REQUIRED' });
  assert.equal(f.calls.at(-1), 'mutation');
  const restarted = database.openStore({ existing: true });
  assert.equal((await reconcileSkuReplacement(restarted, f.plan.id, f.evidence, f.clock)).status, 'VERIFIED_TARGETS_DISPATCH_UNCONFIRMED');
  await assert.rejects(f.run(approvalSequence), { code: 'SKU_EXECUTION_ALREADY_CLAIMED' });
  assert.equal(f.requests.length, 1);
});

test('live mutation transport does not retry a throttled response', async t => {
  const f = await liveExecutionFixture(t, { env: singleAppWriterEnv });
  const { approvalSequence } = await f.approveLive();
  f.setResult(() => shopifyResponse({ errors: [{ extensions: { code: 'THROTTLED' } }] }, 429));
  await assert.rejects(f.run(approvalSequence), { code: 'SKU_EXECUTION_RECONCILIATION_REQUIRED' });
  const event = f.store.shopifySkuJournal.inspect(f.plan.id).events.at(-1);
  assert.equal(event?.event === 'shopify_response' && event.response.httpStatus, 429);
  assert.equal(f.requests.length, 1);
});

test('acknowledged live mutation with interrupted readback requires read-only reconciliation', async t => {
  const f = await liveExecutionFixture(t);
  const { approvalSequence } = await f.approveLive();
  let reads = 0;
  await assert.rejects(f.run(approvalSequence, { shopify: { async product() {
    if (++reads === 3) throw new WorkerError('SHOPIFY_TRANSIENT', 'Fixture readback interruption');
    return f.evidence.shopify.product();
  } } }), { code: 'SKU_EXECUTION_RECONCILIATION_REQUIRED' });
  assert.equal(f.store.shopifySkuJournal.inspect(f.plan.id).events.at(-1)?.event, 'readback_error');
  assert.equal((await reconcileSkuReplacement(f.store, f.plan.id, f.evidence, f.clock)).status, 'HELD_HEXTOM_PAUSE_UNVERIFIED');
  assert.equal(f.requests.length, 1);
});


test('Phase A recognizes the pilot’s validated original and repeated supplier SKUs using the same journal evidence', async t => {
  const { path, openStore } = databaseFixture(t);
  const store = openStore();
  const { id, correlationId, snapshot } = await seed(store);
  const before = [store.inspectProductBinding(id), store.inspectMockupifyJournal(correlationId)];
  using opened = new DisposableStack();
  const queue = opened.adopt(new ProductionQueue(join(dirname(path), 'phase-a.sqlite')), value => value.close());
  const source = new FakeMockupify().rows;
  const run = async (current: ProductRead) => {
    const scan = await discoverProduction(queue, {
      shopId: shop.id,
      readRegistry: () => readProductionRegistry(path, shop.id),
      async readSource() { return source; },
      shopify: {
        async verifyShop() { return { ...shop, scopes: ['read_products'], apiVersion: '2026-10' }; },
        async catalog(progress) {
          progress?.(1, 1);
          return [{ id: current.id, updatedAt: current.updatedAt }];
        },
        async product() { return current; },
      },
    }, () => initialTime);
    assert.equal(scan.items.length, 1);
    return scan.items[0]!;
  };
  const beforeHextom = await run(snapshot);
  assert.equal(beforeHextom.state, 'PRE_HEXTOM');
  assert.deepEqual(beforeHextom.issues, ['VERIFIED_MOCKUPIFY_INITIAL_SKUS']);
  const repeated = { ...snapshot, tags: [], variants: snapshot.variants.map(variant => ({ ...variant,
    sku: `${variant.sku}-${variant.selectedOptions[0]!.value}-${variant.selectedOptions[1]!.value}`,
  })) };
  const afterHextom = await run(repeated);
  assert.equal(afterHextom.state, 'SKU_RECOVERY_REQUIRED');
  assert.ok(afterHextom.issues.includes('REPEATED_MOCKUPIFY_SUFFIX'));
  assert.equal(afterHextom.shopifyVariantIds.length, 14);
  assert.deepEqual([store.inspectProductBinding(id), store.inspectMockupifyJournal(correlationId)], before);
});

for (const count of [1, 14, 140, 141]) {
  test(`verified export hands off ${count} variants to one independently verified SKU update`, async t => {
    const { openStore } = databaseFixture(t);
    const store = openStore();
    const api = new FakeMockupify();
    const variants = Array.from({ length: count }, (_, index) => ({
      options: { Color: index % 2 ? 'White' : 'Black', Size: `Fixture size ${index + 1}` }, price: '18.99',
    }));
    api.shopifyVariants = variants;
    const writer = api.writer(store);
    const { correlationId } = (await writer.prepare(input, { ...review, product: { ...review.product, variants } }, png)).plan.correlation;
    for (const operation of mockupifyOperations) {
      await writer.dispatch(correlationId, operation, api.approve(store, correlationId, operation), png);
    }
    api.finish();
    const reconciled = await writer.reconcile(correlationId);
    const handoff = reconciled.skuHandoff!;
    assert.equal(handoff.exportId, reconciled.exportId);
    assert.deepEqual(handoff.assignment, assignment);
    assert.equal(handoff.variants.length, count);
    assert.equal((await writer.reconcile(correlationId)).skuHandoff?.productSnapshotDigest, handoff.productSnapshotDigest);
    const current = store.getMockupifyJournal(correlationId);
    const event = store.inspectMockupifyJournal(correlationId).history.at(-1) as { verified: { snapshot: ProductRead }[] };
    // Exercise the existing supervised approval on a production-shaped synthetic journal.
    store.updateMockupifyJournal({ ...current, plan: { ...current.plan, mode: 'production' } }, { event: 'fixture' });
    const product = event.verified[0]!.snapshot;
    const { descriptionHtml: _html, hasSalesChannelPublication: _publication, variants: snapshotVariants, ...base } = product;
    const binding = store.createProductBinding(handoff.assignment, 'Fixture owner', {
      ...base, variants: snapshotVariants.map(({ price: _price, ...variant }) => variant),
    }, api.now);
    store.recordProductBindingReview(binding.id, { event: 'approved', by: 'Fixture owner', source: 'Fixture binding', at: api.now });
    const evidence = { ...liveEvidence(product), readPublicationProduct: async () => structuredClone(product) };
    const clock = () => api.now;
    const { plan } = await dryRunSkuReplacement(store, binding.id, evidence, clock);
    assert.equal(plan.postExportHandoff, true);
    product.updatedAt = new Date(api.now + 1).toISOString();
    assert.equal((await dryRunSkuReplacement(store, binding.id, evidence, clock)).plan.id, plan.id);
    product.hasSalesChannelPublication = true;
    await assert.rejects(dryRunSkuReplacement(store, binding.id, evidence, clock), { code: 'SKU_REPLACEMENT_PUBLICATION_REQUIRED' });
    product.hasSalesChannelPublication = false;
    const first = product.variants[0]!;
    const variantId = first.id;
    first.id = 'gid://shopify/ProductVariant/999';
    await assert.rejects(dryRunSkuReplacement(store, binding.id, evidence, clock), { code: 'SKU_HANDOFF_CHANGED' });
    first.id = variantId;
    let mutations = 0;
    const adapter: SimulatedSkuWriter = {
      async verifyShop() { return { ...shop, scopes: ['write_products'], installationId: 'gid://shopify/AppInstallation/42' }; },
      hextomPaused: () => true,
      async updateSkus(request) {
        mutations++;
        assert.match(request.query, /allowPartialUpdates: false/);
        assert.equal(request.variables.variants.length, count);
        const updated = request.variables.variants.map(({ id, inventoryItem }) => {
          assert.equal(inventoryItem.sku, assignment.productSku);
          product.variants.find(variant => variant.id === id)!.sku = inventoryItem.sku;
          return { id, sku: inventoryItem.sku };
        });
        return { httpStatus: 200, productId: productGid, variants: updated, userErrors: [] };
      },
    };
    if (count === 1) {
      const detail = store.inspectMockupifyJournal(correlationId).history.findLast(row =>
        row && typeof row === 'object' && 'event' in row && row.event === 'mockupify_export_read') as
        { detail: ReturnType<typeof parseExportDetail> };
      const readExport = async () => detail.detail;
      const { approvalSequence } = await approveSkuReplacement(store, binding.id, plan.id, 'Fixture owner', 'Fixture live approval',
        evidence, clock, true, readExport);
      t.mock.method(store, 'hasVerifiedMockupifyDurability', () => true);
      await assert.rejects(executeSkuReplacement(store, { execute: true, bindingId: binding.id, planId: plan.id, approvalSequence }, {
        ...evidence, readExport, readPause: () => ({ shopId: shop.id, productId: productGid, paused: true,
          verifiedBy: 'Fixture owner', source: 'Fixture dashboard observation', verifiedAt: api.now, holdUntil: api.now + 60_000,
          noPendingWork: false, noInFlightWork: true }),
      }, adapter, clock), { code: 'SKU_EXECUTION_HEXTOM_HOLD' });
      assert.equal(mutations, 0);
    }
    const resumed = openStore({ existing: true });
    let result;
    if (count === 140) {
      const detail = store.inspectMockupifyJournal(correlationId).history.findLast(row =>
        row && typeof row === 'object' && 'event' in row && row.event === 'mockupify_export_read') as
        { detail: ReturnType<typeof parseExportDetail> };
      const readExport = async () => detail.detail;
      const { approvalSequence } = await approveSkuReplacement(store, binding.id, plan.id, 'Fixture owner', 'Fixture live approval',
        evidence, clock, true, readExport);
      t.mock.method(resumed, 'hasVerifiedMockupifyDurability', () => true);
      result = await executeSkuReplacement(resumed, { execute: true, bindingId: binding.id, planId: plan.id, approvalSequence }, {
        ...evidence, readExport, readPause: () => ({ shopId: shop.id, productId: productGid, paused: true,
          verifiedBy: 'Fixture owner', source: 'Fixture dashboard observation', verifiedAt: api.now, holdUntil: api.now + 60_000,
          noPendingWork: true, noInFlightWork: true }),
      }, adapter, clock);
      const reader = openStore({ existing: true, readOnly: true });
      const passed = await reportSupervisedSkuPilot(reader, plan.id, evidence, readExport, clock);
      assert.equal(passed.status, 'PASS');
      assert.deepEqual(passed.counts, { expected: count, observed: count, matched: count });
      assert.equal(passed.automaticPolicyDraft?.enabled, false);
      assert.equal(passed.automaticPolicyDraft?.expiresAt, null);
      assert.ok(passed.variants.every(variant => variant.observedSku === assignment.productSku));
      const first = product.variants[0]!;
      first.sku = 'Changed fixture SKU';
      product.hasSalesChannelPublication = true;
      const failed = await reportSupervisedSkuPilot(reader, plan.id, evidence, readExport, clock);
      assert.equal(failed.status, 'FAIL');
      assert.equal(failed.checks.unpublished, false);
      assert.equal(failed.counts.matched, count - 1);
      assert.equal(failed.variants[0]?.observedSku, first.sku);
      assert.equal(failed.automaticPolicyDraft, null);
      first.sku = assignment.productSku;
      product.hasSalesChannelPublication = false;
    } else {
      const { approvalSequence } = await approveSkuReplacement(store, binding.id, plan.id, 'Fixture owner', 'Fixture execution', evidence, clock);
      result = await simulateSkuReplacement(resumed, plan.id, approvalSequence, evidence, adapter, clock);
      await assert.rejects(simulateSkuReplacement(resumed, plan.id, approvalSequence, evidence, adapter, clock), { code: 'SKU_EXECUTION_ALREADY_CLAIMED' });
    }
    assert.equal(result.status, 'AWAITING_HEXTOM');
    assert.equal(result.variants.filter(variant => variant.status === 'AT_TARGET').length, count);
    assert.equal(mutations, 1);
    assert.deepEqual(product.tags, review.product.tags);
    assert.equal(product.hasSalesChannelPublication, false);
  });
}

test('a conflicting binding records a handoff exception without replacing an existing SKU stage', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const api = new FakeMockupify();
  const writer = api.writer(store);
  const { correlationId } = (await writer.prepare(input, review, png)).plan.correlation;
  for (const operation of mockupifyOperations) await writer.dispatch(correlationId, operation, api.approve(store, correlationId, operation), png);
  api.finish();
  const unrelated = { ...assignment, rowNumber: 99, productSku: 'fixture-other', artworkSku: 'fixture-other' };
  store.createProductBinding(unrelated, 'Fixture conflict', { id: productGid, variants: [] } as unknown as ProductRead, api.now);
  const result = await writer.reconcile(correlationId);
  assert.equal(result.exportStatus, 'held');
  assert.equal(result.skuHandoff, undefined);
  assert.equal(store.listProductBindings().length, 1);
  assert.partialDeepStrictEqual(store.inspectMockupifyJournal(correlationId).history.at(-1), {
    skuHandoffStatus: 'HELD_FOR_REVIEW', skuHandoffIssue: 'SKU_HANDOFF_ASSIGNMENT_CONFLICT',
  });
});

async function automaticFixture(t: TestContext) {
  const { openStore } = databaseFixture(t);
  const store = openStore();
  const api = new FakeMockupify();
  const { publicationSafety } = review;
  const writer = api.writer(store);
  const prepared = await writer.prepare(input, { ...review, publicationSafety: {
    ...publicationSafety, hextomHold: { source: 'Fixture provider hold', verifiedAt: api.now - 500,
      noPendingWork: true, noInFlightWork: true },
  } }, png);
  const id = prepared.plan.correlation.correlationId;
  for (const operation of mockupifyOperations) await writer.dispatch(id, operation, api.approve(store, id, operation), png);
  api.finish();
  const reconciled = await writer.reconcile(id);
  const proof = store.inspectMockupifyJournal(id).history;
  const exportEvent = proof.findLast(event => event && typeof event === 'object' && 'event' in event &&
    event.event === 'mockupify_export_read') as { detail: ReturnType<typeof parseExportDetail> };
  const { verified } = proof.at(-1) as { verified: { snapshot: ProductRead }[] };
  const product = verified[0]!.snapshot;
  const journal = store.updateMockupifyJournal({ ...reconciled, plan: { ...reconciled.plan, mode: 'production' } }, { event: 'fixture' });
  const pilotProductId = 'gid://shopify/Product/123';
  const binding = store.createProductBinding({ ...assignment, rowNumber: 123, productId: pilotProductId, productSku: 'Pilot SKU' },
    'Fixture owner', { ...product, id: pilotProductId }, api.now - 1000);
  const pilot = {
    id: 'fixture-supervised-plan', version: 1 as const, bindingId: binding.id, shopId: shop.id, productId: pilotProductId,
    rowNumber: 123, productSku: 'Pilot SKU', artworkSku: assignment.artworkSku,
    provenance: { correlationId: 'fixture-previous-export', batchId: 12, designId: 13, exportId: 14 },
    evidenceDigest: 'fixture', sourceDigest: 'fixture', productShapeDigest: 'fixture', hextomShapeDigest: 'fixture',
    requestDigest: 'fixture', variants: [{ variantId: 'gid://shopify/ProductVariant/123', color: 'Black', size: 'M',
      currentSku: '13-Black-M', targetSku: 'Pilot SKU' }],
  };
  const approvalAt = api.now - 1000;
  const { approvalSequence } = store.shopifySkuJournal.approve(pilot, { by: 'Fixture owner', source: 'Fixture approval',
    approvedAt: approvalAt, expiresAt: api.now, forLive: true }, () => {});
  const pilotDispatch = store.shopifySkuJournal.claim(pilot, approvalSequence, approvalAt, () => {}, { installationId: skuWriterInstallation,
    hextomPause: { digest: 'fixture', paused: true, shopId: shop.id, productId: pilotProductId, verifiedBy: 'Fixture owner', source: 'Fixture hold',
      verifiedAt: approvalAt, holdUntil: api.now } });
  store.shopifySkuJournal.append(pilot.id, { event: 'shopify_response', dispatchId: pilotDispatch.id, at: approvalAt,
    response: { httpStatus: 200, productId: pilotProductId, userErrors: [], variants: [{ id: pilot.variants[0]!.variantId, sku: pilot.productSku }] } });
  store.shopifySkuJournal.append(pilot.id, { event: 'readback', dispatchId: pilotDispatch.id, at: approvalAt,
    status: 'AWAITING_HEXTOM', hextomPauseVerified: true,
    variants: [{ variantId: pilot.variants[0]!.variantId, observedSku: pilot.productSku, status: 'AT_TARGET' }] });
  t.mock.method(store, 'hasVerifiedMockupifyDurability', () => true);
  const policy = { enabled: true, shopId: shop.id, installationId: skuWriterInstallation, owner: 'Fixture owner',
    approvalReference: 'Fixture rollout approval', pilotPlanId: pilot.id, approvedAt: api.now - 500, expiresAt: api.now + 90_000 };
  const hold = { shopId: shop.id, paused: true, verifiedBy: 'Fixture owner', source: 'Fixture dashboard', heldSince: api.now - 500,
    verifiedAt: api.now, holdUntil: api.now + 90_000, noPendingWork: true, noInFlightWork: true };
  const evidence = { ...liveEvidence(product), readPublicationProduct: async () => structuredClone(product),
    readExport: async () => exportEvent.detail, readPolicy: () => policy, readShopHold: () => hold };
  const adapter = { async verifyShop() { return { ...shop, scopes: ['write_products'], installationId: skuWriterInstallation }; },
    async updateSkus(request: Parameters<SimulatedSkuWriter['updateSkus']>[0]) {
      assert.deepEqual(Object.keys(request.variables).sort(), ['productId', 'variants']);
      assert.match(request.query, /allowPartialUpdates: false/);
      const variants = request.variables.variants.map(({ id, inventoryItem }) => {
        assert.equal(inventoryItem.sku, sourceRow.productSku);
        product.variants.find(variant => variant.id === id)!.sku = inventoryItem.sku;
        return { id, sku: inventoryItem.sku };
      });
      return { httpStatus: 200, productId: productGid, variants, userErrors: [] };
    } };
  const send = t.mock.method(adapter, 'updateSkus');
  const run = (db = store, skuEvidence: Omit<typeof evidence, 'readShopHold'> & { readShopHold?: typeof evidence.readShopHold } = evidence) =>
    processAutomaticSku(db, db.getMockupifyJournal(id), skuEvidence, () => adapter, () => api.now);
  return { run, openStore, send, api, id, store, journal, policy, hold, product, evidence };
}

test('continuous SKU assignment uses the export window and refuses an export from a prior window', async t => {
  const f = await automaticFixture(t);
  const exported = f.journal.claims.start_export!;
  const originalTime = f.api.now;
  const plan = { ...f.journal.plan, productionRow: {
    continuousCreation: true as const, phaseCPlanDigest: 'fixture', artworkApprovalDigest: 'fixture',
    exportEvidenceDigest: 'fixture', preparationEvidenceDigest: 'fixture', variation: 'Adult',
  } };
  const starsObservation = {
    correlationId: f.id, shopId: shop.id, shopDomain: shop.domain, batchId: f.journal.batchId, designId: f.journal.designId,
    observedAt: exported.claimedAt, connectionEvidence: 'fixture', exclusiveBatchControlEvidence: 'fixture',
    creationWindow: { approvedAt: exported.claimedAt - 1, expiresAt: originalTime + 172_800_000,
      owner: 'Fixture owner', evidence: 'Fixture window', templateIds: [plan.correlation.mockupifyTemplateId] },
  };
  f.store.updateMockupifyJournal({ ...f.journal, plan,
    claims: { ...f.journal.claims, start_export: { ...exported, starsObservation } } }, { event: 'fixture_window' });
  const { readShopHold: _hold, ...evidence } = f.evidence;
  f.api.now += 86_400_000;
  f.policy.expiresAt = f.api.now + 90_000;
  assert.equal((await f.run(f.store, evidence)).issue, 'AUTOMATIC_SKU_HANDOFF_WINDOW');
  assert.equal(f.send.mock.callCount(), 0);
  f.api.now = originalTime;
  assert.equal((await f.run(f.store, evidence)).status, 'AWAITING_HEXTOM');
  assert.equal(f.send.mock.callCount(), 1);
  assert.ok(f.store.getMockupifyJournal(f.id).automaticSkuClaim?.productionWindowDigest);
});

test('automatic SKU mode requires owner authorization, verified live pilot and a held unpublished export', async t => {
  const f = await automaticFixture(t);
  f.policy.enabled = false;
  assert.equal((await f.run()).issue, 'AUTOMATIC_SKU_DISABLED');
  f.policy.enabled = true;
  const pilotPlanId = f.policy.pilotPlanId;
  f.policy.pilotPlanId = 'missing';
  assert.equal((await f.run()).status, 'HELD_FOR_REVIEW');
  f.policy.pilotPlanId = pilotPlanId;
  f.hold.noPendingWork = false;
  assert.equal((await f.run()).issue, 'SKU_EXECUTION_HEXTOM_HOLD');
  f.hold.noPendingWork = true;
  f.product.hasSalesChannelPublication = true;
  assert.equal((await f.run()).issue, 'SKU_REPLACEMENT_PUBLICATION_REQUIRED');
  f.product.hasSalesChannelPublication = false;
  const sku = f.product.variants[0]!.sku;
  f.product.variants[0]!.sku = 'unexpected';
  assert.equal((await f.run()).issue, 'SKU_HANDOFF_CHANGED');
  f.product.variants[0]!.sku = sku;
  assert.equal(f.send.mock.callCount(), 0);
  assert.deepEqual(await f.run(), { status: 'AWAITING_HEXTOM', verifiedCount: f.product.variants.length });
  assert.equal(f.send.mock.callCount(), 1);
  assert.equal((await f.run(f.openStore({ existing: true }))).status, 'SKU_DISPATCH_RECORDED');
  assert.equal(f.send.mock.callCount(), 1);
});

test('automatic SKU window and last-moment disable prevent a mutation', async t => {
  const f = await automaticFixture(t);
  const initial = f.api.now;
  f.api.now = Date.parse('2026-11-27T22:15:00Z');
  f.policy.expiresAt = f.api.now + 1;
  assert.equal((await f.run()).issue, 'HEXTOM_WINDOW');
  f.api.now = initial;
  const claim = f.store.claimAutomaticSku.bind(f.store);
  t.mock.method(f.store, 'claimAutomaticSku', (...args: Parameters<typeof claim>) => {
    const result = claim(...args);
    f.policy.enabled = false;
    return result;
  });
  assert.equal((await f.run()).issue, 'AUTOMATIC_SKU_DISABLED');
  assert.equal(f.send.mock.callCount(), 0);
  assert.ok(f.store.getMockupifyJournal(f.id).automaticSkuClaim);
});

test('automatic SKU timeout leaves a durable claim and requires human reconciliation', async t => {
  const f = await automaticFixture(t);
  f.send.mock.mockImplementation(async () => { throw new Error('Fixture timeout'); });
  assert.equal((await f.run()).status, 'RECONCILIATION_REQUIRED');
  assert.equal((await f.run(f.openStore({ existing: true }))).status, 'SKU_DISPATCH_RECORDED');
  assert.equal(f.send.mock.callCount(), 1);
  assert.partialDeepStrictEqual(f.store.inspectMockupifyJournal(f.id).history.at(-1), {
    event: 'automatic_sku_held', status: 'RECONCILIATION_REQUIRED',
  });
});

test('an automatic Shopify acknowledgment cannot substitute for independent SKU readback', async t => {
  const f = await automaticFixture(t);
  f.send.mock.mockImplementation(async request => ({
    httpStatus: 200, productId: productGid, userErrors: [],
    variants: request.variables.variants.map(({ id, inventoryItem }) => ({ id, sku: inventoryItem.sku })),
  }));
  assert.deepEqual(await f.run(), { status: 'RECONCILIATION_REQUIRED', issue: 'AUTOMATIC_SKU_READBACK_HELD' });
  const events = f.store.inspectMockupifyJournal(f.id).history;
  assert.ok(events.some(event => event && typeof event === 'object' && 'event' in event && event.event === 'automatic_sku_acknowledged'));
  assert.ok(events.every(event => !event || typeof event !== 'object' || !('event' in event) || event.event !== 'automatic_sku_readback'));
});
