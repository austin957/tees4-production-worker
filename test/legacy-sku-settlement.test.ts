import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import { legacySkuSettlementStatus, settleLegacySkuDispatch } from '../src/legacy-sku-settlement.js';
import { mockupifyDigest } from '../src/mockupify-writer-model.js';
import { readProductionRegistry } from '../src/production-registry.js';
import type { ProductRead } from '../src/shopify-readonly.js';
import { legacyTerminalAcknowledgment } from '../src/shopify-sku-journal.js';
import { Store } from '../src/store.js';
import { shopifySkuSchema } from '../src/store-schema.js';

// These IDs are the production allowlist boundary. Products, journal payloads,
// approvals, variant IDs, and read responses below are all synthetic.
const cases = [
  { operation: 'f4c69e96-934e-4e4e-a5af-ef199123bb1e', planId: '0be6b60eb3b91a617a1d5a5488db945fb01e32bb4e59bc7f3fc27a3188281bd3',
    correlationId: 'ef9c9c4c0562372b853f1f34d3efcc1026899ca0e4c8cd48b9745a7b485b2fc4',
    sku: '7941046079-320', productId: 'gid://shopify/Product/10521617400099', exportId: 20220, count: 9, published: false },
  { operation: '48abbddd-6160-42e6-8adc-c2cb7869dd6b', planId: '6953c1fad2d74dac777f9bfca59495db08279ab4044f12487d116cd5c12ff518',
    correlationId: 'ced0c5fb5cf84e39f7ac7c0fd503ac12a84c47aafcdbb7f14d377d9a8be6b47a',
    sku: '7216454957-320', productId: 'gid://shopify/Product/10504471642403', exportId: 20216, count: 18, published: true },
  { operation: '44639b35-a225-4ae6-bc61-b55c3231ae7c', planId: 'f2d91a7565d18e1e25c3a3d9d919a8e96d1e1d065afd74789c5dcb8c7504cb45',
    correlationId: '2bc2130b15f534bdaa8f7bbc78399bb3e67614657772e01f6637d3aebcb67f86',
    sku: '7392638536-202', productId: 'gid://shopify/Product/10484926873891', exportId: 20212, count: 140, published: true },
];
const shop = { id: 'gid://shopify/Shop/76973965603', domain: 'fixture.myshopify.com', scopes: ['read_products', 'read_publications'], apiVersion: '2026-10' };
const at = 1800000000000;

function seed(db: DatabaseSync, target: typeof cases[number], index: number, archiveMissing = false) {
  const bindingId = `fixture-binding-${index}`;
  const rowNumber = 12 + index;
  const artworkSku = `synthetic-artwork-${index}`;
  const color = 'Fixture Black';
  const sizes = Array.from({ length: target.count }, (_, n) => `Fixture size ${n + 1}`);
  const variants = sizes.map((size, n) => ({ variantId: `gid://shopify/ProductVariant/${1000 * (index + 1) + n}`,
    color, size, currentSku: `synthetic-initial-${n}`, targetSku: target.sku }));
  const provenance = { correlationId: target.correlationId, exportId: target.exportId, designId: 80 + index, batchId: 40 + index };
  const binding = { id: bindingId, status: 'approved', shopId: shop.id, productId: target.productId, productSku: target.sku, artworkSku, rowNumber };
  const journal = { plan: { mode: 'production', review: { shop }, correlation: { productSku: target.sku } }, exportId: target.exportId,
    designId: provenance.designId, batchId: provenance.batchId, exportTerminal: true, exportStatus: index ? 'held' : 'validated_for_binding_review',
    observedProductGids: [target.productId], shopifyProductGid: index === 2 ? null : target.productId,
    publicationObserved: index === 1, claims: { start_export: { state: 'acknowledged' } } };
  db.prepare('INSERT INTO product_bindings VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(bindingId, 'fixture-sheet', rowNumber, target.sku, shop.id, target.productId, 'approved', at - 5000, JSON.stringify(binding));
  db.prepare('INSERT INTO mockupify_writer_journal VALUES (?, ?, ?, ?, ?, ?)')
    .run(target.correlationId, target.sku, provenance.batchId, provenance.designId, target.exportId, JSON.stringify(journal));
  const archive = { event: 'mockupify_export_read', detail: { id: target.exportId, status: 'finished', batch: { id: provenance.batchId },
    products: archiveMissing ? [] : [{ status: 'created', design: { id: provenance.designId }, shopifyProductGid: target.productId }] } };
  db.prepare('INSERT INTO mockupify_writer_events(correlation_id,body) VALUES (?, ?)').run(target.correlationId, JSON.stringify(archive));
  const plan = { id: target.planId, bindingId, shopId: shop.id, productId: target.productId, productSku: target.sku, artworkSku, rowNumber, provenance,
    hextomShapeDigest: 'synthetic-reviewed-shape', variants };
  db.prepare('INSERT INTO shopify_sku_plans VALUES (?, ?, ?)').run(target.planId, bindingId, JSON.stringify(plan));
  const approval = db.prepare('INSERT INTO shopify_sku_approvals(plan_id,body) VALUES (?, ?)').run(target.planId, JSON.stringify({
    approvedAt: at - 5000, expiresAt: at - 1000, by: 'Fixture owner', source: 'Synthetic review', forLive: true,
  }));
  const approvalSequence = Number(approval.lastInsertRowid);
  const originallyClaimed = at - 4000;
  db.prepare('INSERT INTO shopify_sku_dispatches VALUES (?, ?, ?, ?, ?, ?, 0)')
    .run(target.operation, target.planId, approvalSequence, shop.id, target.productId, originallyClaimed);
  for (const evidence of [
    { event: 'claimed', at: originallyClaimed, dispatchId: target.operation, approvalSequence,
      live: { hextomPause: { shopId: shop.id, productId: target.productId } } },
    { event: 'shopify_response', at: at - 3500, dispatchId: target.operation, response: { userErrors: [], productId: target.productId,
      variants: variants.map(variant => ({ id: variant.variantId, sku: variant.targetSku })) } },
    { event: 'readback', at: at - 3000, dispatchId: target.operation, status: 'AWAITING_HEXTOM', hextomPauseVerified: true,
      variants: variants.map(variant => ({ variantId: variant.variantId, observedSku: variant.targetSku, status: 'AT_TARGET' })) },
  ]) db.prepare('INSERT INTO shopify_sku_events(plan_id,body) VALUES (?, ?)').run(target.planId, JSON.stringify(evidence));
  return { id: target.productId, status: 'ACTIVE', title: 'Synthetic product', handle: `synthetic-${index}`, vendor: 'Fixture',
    productType: 'Fixture', tags: [], publishedAt: target.published ? new Date(at - 2000).toISOString() : null,
    hasSalesChannelPublication: target.published, createdAt: new Date(at - 6000).toISOString(), updatedAt: new Date(at - 1500).toISOString(),
    options: [{ id: 'fixture-color', name: 'Color', position: 1, values: [color] }, { id: 'fixture-size', name: 'Size', position: 2, values: sizes }],
    variants: variants.map(variant => ({ id: variant.variantId, sku: `${target.sku}-${color}-${variant.size}`, price: '10.00',
      selectedOptions: [{ name: 'Color', value: color }, { name: 'Size', value: variant.size }] })),
  } satisfies ProductRead;
}

async function fixture(t: TestContext, archiveMissing = false) {
  const directory = mkdtempSync(join(tmpdir(), 'tees4-legacy-settlement-'));
  const path = join(directory, 'worker.sqlite');
  const store = new Store(path);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const products = new Map<string, ProductRead>();
  {
    using db = new DatabaseSync(path);
    db.exec(shopifySkuSchema);
    cases.forEach((target, index) => products.set(target.productId, seed(db, target, index, archiveMissing && index === 2)));
  }
  await store.verifyMockupifyDurability(directory);
  const reader = { async verifyShop() { return shop; }, async productForExport(id: string) { return structuredClone(products.get(id)!); } };
  const preview = (target = cases[0]!) => settleLegacySkuDispatch(store, target.operation, reader);
  const execute = (target: typeof cases[number], digest: string, name = 'backup.sqlite') => ({
    approval: { digest, dispatchId: target.operation, by: 'Fixture owner', source: 'Synthetic terminal acknowledgement', approvedAt: at - 1, expiresAt: at + 60_000 },
    backupPath: join(directory, name),
  });
  return { store, reader, products, preview, execute, path, directory };
}

test('settles all three synthetic historical patterns without clearing completion holds or changing the schema', async t => {
  const { store, reader, preview, execute, path } = await fixture(t);
  const before = cases.map(target => mockupifyDigest(store.inspectMockupifyJournal(target.correlationId)));
  assert.equal(legacySkuSettlementStatus(store, path).registryGatePassed, false);
  for (const target of cases) {
    const report = await preview(target);
    assert.equal(report.published, target.published);
    assert.equal(report.variants.length, target.count);
    assert.equal(report.status, 'preview');
    const result = await settleLegacySkuDispatch(store, target.operation, reader, execute(target, report.digest, `${target.exportId}.sqlite`), () => at);
    assert.equal(result.status, 'acknowledged');
    assert.equal(result.productCompletionRecorded, false);
  }
  const status = legacySkuSettlementStatus(store, path);
  assert.equal(status.registryGatePassed, true);
  assert.ok(status.dispatches.every(entry => entry.terminalAcknowledged && !entry.settled));
  assert.deepEqual(cases.map(target => mockupifyDigest(store.inspectMockupifyJournal(target.correlationId))), before);
  const reopened = new Store(path, { existing: true, readOnly: true });
  try {
    assert.equal(reopened.hasVerifiedMockupifyDurability(), true);
    for (const target of cases) {
      assert.equal(reopened.shopifySkuJournal.hasProductDispatch(shop.id, target.productId), true);
      assert.throws(() => reopened.shopifySkuJournal.assertNoDispatch(reopened.shopifySkuJournal.getPlan(target.planId)),
        { code: 'SKU_EXECUTION_ALREADY_CLAIMED' });
      const events = reopened.shopifySkuJournal.inspect(target.planId).events;
      assert.equal(events.find(event => event.event === 'readback')?.status, 'AWAITING_HEXTOM');
      assert.equal(events.filter(event => event.event === legacyTerminalAcknowledgment).length, 1);
    }
  } finally { reopened.close(); }
  const rollbackRoot = process.env.TEES4_TEST_LEGACY_ROLLBACK_ROOT;
  if (rollbackRoot) {
    const { Store: OriginalStore } = await import(pathToFileURL(join(rollbackRoot, 'dist', 'src', 'store.js')).href) as typeof import('../src/store.js');
    const old = new OriginalStore(path, { existing: true, readOnly: true });
    try {
      assert.equal(old.hasVerifiedMockupifyDurability(), true);
      assert.ok(cases.every(target => old.shopifySkuJournal.hasProductDispatch(shop.id, target.productId)));
    } finally { old.close(); }
  }
  const lock = store.productionPipeline.acquire();
  try { assert.equal(legacySkuSettlementStatus(store, path).registryGatePassed, false); }
  finally { store.productionPipeline.release(lock); }
  using db = new DatabaseSync(path);
  db.prepare('INSERT INTO mockupify_writer_journal VALUES (?, ?, NULL, NULL, NULL, ?)')
    .run('synthetic-unrelated-correlation', 'synthetic-unrelated-sku', JSON.stringify({ plan: { mode: 'production', correlation: {
      productSku: 'synthetic-unrelated-sku',
    } }, claims: { create_batch: { state: 'uncertain' } } }));
  const blocked = legacySkuSettlementStatus(store, path);
  assert.equal(blocked.registryGatePassed, false);
  assert.equal(blocked.unresolvedExports.length, 1);
});

test('refuses unknown dispatches, unstable variants, and an absent original export association', async t => {
  const { store, reader, products, preview } = await fixture(t, true);
  const target = cases[0]!;
  await assert.rejects(settleLegacySkuDispatch(store, 'unknown', reader), { code: 'LEGACY_SETTLEMENT_SCOPE' });
  await assert.rejects(preview(cases[2]!), { code: 'LEGACY_SETTLEMENT_HISTORY' });
  const product = products.get(target.productId)!;
  product.variants[0]!.id = 'gid://shopify/ProductVariant/999999';
  await assert.rejects(preview(), { code: 'LEGACY_SETTLEMENT_VARIANTS' });
});

test('rejects owner evidence after durable history changes and retains the deployment idle gate', async t => {
  const { store, reader, preview, execute, path } = await fixture(t);
  const target = cases[0]!;
  const report = await preview();
  store.shopifySkuJournal.append(target.planId, { event: 'blocked', at, code: 'SYNTHETIC_EVIDENCE_CHANGED' });
  const stale = execute(target, report.digest);
  await assert.rejects(settleLegacySkuDispatch(store, target.operation, reader, stale, () => at), { code: 'LEGACY_SETTLEMENT_APPROVAL' });
  assert.equal(existsSync(stale.backupPath), false);
  const fresh = await preview();
  const lock = store.productionPipeline.acquire();
  try {
    await assert.rejects(settleLegacySkuDispatch(store, target.operation, reader, execute(target, fresh.digest), () => at),
      { code: 'LEGACY_SETTLEMENT_DURABILITY' });
    assert.equal(legacySkuSettlementStatus(store, path).registryGatePassed, false);
  } finally { store.productionPipeline.release(lock); }
});

test('recovers from interruption before the append and handles an unobserved successful append idempotently', async t => {
  const { store, reader, preview, execute, path, products } = await fixture(t);
  const target = cases[0]!;
  const report = await preview();
  const first = execute(target, report.digest);
  const run = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', `
    import { readFileSync } from 'node:fs';
    const { Store } = await import(${JSON.stringify(new URL('../src/store.js', import.meta.url).href)});
    const { settleLegacySkuDispatch } = await import(${JSON.stringify(new URL('../src/legacy-sku-settlement.js', import.meta.url).href)});
    const input = JSON.parse(readFileSync(0, 'utf8'));
    const store = new Store(input.path, { existing: true });
    let reads = 0;
    await settleLegacySkuDispatch(store, input.operation, {
      async verifyShop() { return input.shop; },
      async productForExport() { if (++reads === 3) process.exit(73); return input.product; },
    }, input.first, () => input.at);
    process.exit(74);
  `], { encoding: 'utf8', timeout: 15000, input: JSON.stringify({ path, operation: target.operation, shop, product: products.get(target.productId), first, at }) });
  assert.equal(run.status, 73, run.stderr);
  assert.ok(existsSync(first.backupPath));
  assert.equal(readProductionRegistry(path, shop.id).dispatches.find(item => item.id === target.operation)?.terminalAcknowledged, undefined);
  const retry = execute(target, report.digest, 'retry.sqlite');
  await settleLegacySkuDispatch(store, target.operation, reader, retry, () => at);
  const resumed = new Store(path, { existing: true });
  try {
    const repeated = await settleLegacySkuDispatch(resumed, target.operation, reader, retry, () => at);
    assert.equal(repeated.status, 'already_acknowledged');
    assert.equal(resumed.shopifySkuJournal.inspect(target.planId).events.filter(e => e.event === legacyTerminalAcknowledgment).length, 1);
  } finally { resumed.close(); }
});
