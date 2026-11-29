import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { MasterInputSkuRow } from '../src/google-sheets.js';
import type { ProductBinding } from '../src/product-bindings.js';
import { masterInput } from '../src/sheets.js';
import {
  approvePostHextomSkuRecovery, executePostHextomSkuRecovery, pilotRecovery, reconcilePostHextomSkuRecovery,
} from '../src/shopify-post-hextom-recovery-execution.js';
import { shopifyRecoveryWriter } from '../src/shopify-sku-write-adapter.js';
import type { SkuWriter } from '../src/shopify-sku-write-adapter.js';
import { Store } from '../src/store.js';
import { planPostHextomSkuRecovery } from '../src/shopify-post-hextom-recovery.js';
import type { ProductRead, ShopIdentity } from '../src/shopify-readonly.js';

const bindingId = '3e66387c-df11-4d88-ba05-cd498def29cb';
const productId = 'gid://shopify/Product/10467506880803';
const shopId = 'gid://shopify/Shop/76973965603';
const productSku = '8419620257-S105';
const artworkSku = '8419620257';
const stamp = '2026-11-29T22:25:00Z';
const now = Date.parse(stamp);
const colors = ['Black', 'White'];
const sizes = ['X-Small', 'Small', 'Medium', 'Large', 'X-Large', '2X-Large', '3X-Large'];

function fixture() {
  const product: ProductRead = {
    id: productId, title: 'Synthetic pilot product', status: 'ACTIVE', tags: ['stock'],
    handle: 'test-pilot', vendor: 'Fixture vendor', productType: 'Tank Top', publishedAt: null,
    createdAt: stamp, updatedAt: stamp,
    options: [
      { id: 'fixture-color', name: 'Color', position: 1, values: colors },
      { id: 'fixture-size', name: 'Size', position: 2, values: sizes },
    ],
    variants: colors.flatMap((color, colorIndex) => sizes.map((size, sizeIndex) => ({
      id: `gid://shopify/ProductVariant/${100 + colorIndex * sizes.length + sizeIndex}`,
      sku: `70253-${color}-${size}-${color}-${size}`,
      selectedOptions: [{ name: 'Size', value: size }, { name: 'Color', value: color }],
    }))),
  };
  const binding: ProductBinding = {
    id: bindingId, status: 'approved', shopId, productId, spreadsheetId: masterInput.spreadsheetId,
    rowNumber: 9, productSku, artworkSku, createdAt: now, updatedAt: now,
    confirmation: { by: 'Fixture owner', source: 'Synthetic owner review', at: now },
    shopifySnapshot: {
      ...structuredClone(product),
      tags: ['adjust', 'stock'],
      variants: product.variants.map(variant => ({ ...structuredClone(variant), sku: productSku })),
    },
  };
  const identity: ShopIdentity = { id: shopId, domain: '64c645.myshopify.com', scopes: ['read_products'], apiVersion: '2026-10' };
  const rows: MasterInputSkuRow[] = [{ rowNumber: 9, productSku, artworkSku }];
  const reads: string[] = [];
  const store = { getProductBinding(id: string) {
    assert.equal(id, bindingId);
    reads.push('binding');
    return structuredClone(binding);
  } };
  const shopify = {
    async verifyShop() {
      reads.push('shop');
      return structuredClone(identity);
    },
    async product(id: string) {
      assert.equal(id, productId);
      reads.push('product');
      return structuredClone(product);
    },
  };
  const readSource = async () => {
    reads.push('source');
    return structuredClone(rows);
  };
  return { binding, product, identity, rows, reads, store, shopify, readSource,
    plan: () => planPostHextomSkuRecovery(store, bindingId, shopify, readSource, () => now) };
}

test('plans deterministic recovery for all 14 approved variants and reports protected hours', async () => {
  const subject = fixture();
  const report = await subject.plan();
  assert.deepEqual(subject.reads, ['binding', 'source', 'shop', 'product', 'product', 'shop', 'source', 'binding']);
  assert.equal(report.mode, 'read_only');
  assert.equal(report.executionAuthorized, false);
  assert.equal(report.futureWritesProtectedUntil, '2026-11-30T03:10:00.000Z');
  assert.equal(report.plan.variantCount, 14);
  assert.match(report.plan.operationId, /^post_hextom_sku_recovery:v1:[a-f0-9]{64}$/);
  assert.match(report.plan.digest, /^[a-f0-9]{64}$/);

  const expected = colors.flatMap((color, colorIndex) => sizes.map((size, sizeIndex) => ({
    variantId: `gid://shopify/ProductVariant/${100 + colorIndex * sizes.length + sizeIndex}`,
    color, size, currentSku: `70253-${color}-${size}-${color}-${size}`,
    expectedFinalSku: `8419620257-S105-${color}-${size}`,
  })));
  assert.deepEqual(report.plan.variants, expected);
  subject.product.variants.reverse();
  assert.deepEqual(await subject.plan(), report);
  subject.product.updatedAt = '2026-11-29T22:26:00Z';
  const newer = await subject.plan();
  assert.equal(newer.plan.operationId, report.plan.operationId);
  assert.notEqual(newer.plan.digest, report.plan.digest);
});

test('rejects a changed Shopify snapshot even when its updatedAt stays the same', async () => {
  const subject = fixture();
  const read = subject.shopify.product;
  let count = 0;
  subject.shopify.product = async id => {
    if (++count === 2) subject.product.variants[0]!.sku = 'unexpected';
    return read(id);
  };
  await assert.rejects(subject.plan(), { code: 'SHOPIFY_PRODUCT_CHANGED' });
  assert.equal(count, 2);
});

test('rejects the wrong authenticated shop or product and an ineligible Hextom stage', async () => {
  const wrongShop = fixture();
  wrongShop.identity.domain = 'fixture.myshopify.com';
  await assert.rejects(wrongShop.plan(), { code: 'SHOPIFY_SHOP_MISMATCH' });
  assert.equal(wrongShop.reads.includes('product'), false);

  const wrongProduct = fixture();
  wrongProduct.product.id = 'gid://shopify/Product/1';
  await assert.rejects(wrongProduct.plan(), { code: 'SHOPIFY_PRODUCT_MISMATCH' });

  const tagged = fixture();
  tagged.product.tags.push('adjust');
  await assert.rejects(tagged.plan(), { code: 'SKU_RECOVERY_STAGE_MISMATCH' });
  const draft = fixture();
  draft.product.status = 'DRAFT';
  await assert.rejects(draft.plan(), { code: 'SKU_RECOVERY_STAGE_MISMATCH' });
});

test('rejects incomplete, duplicate or replaced variant IDs, unexpected pairs and ambiguous option names', async () => {
  const missing = fixture();
  missing.product.variants.pop();
  await assert.rejects(missing.plan(), { code: 'SKU_RECOVERY_VARIANTS' });
  const duplicate = fixture();
  duplicate.product.variants[1]!.id = duplicate.product.variants[0]!.id;
  await assert.rejects(duplicate.plan(), { code: 'SKU_RECOVERY_VARIANTS' });
  const missingId = fixture();
  missingId.product.variants[0]!.id = null;
  await assert.rejects(missingId.plan(), { code: 'INVALID_SHOPIFY_ID' });
  const replaced = fixture();
  replaced.product.variants[0]!.id = 'gid://shopify/ProductVariant/1111';
  await assert.rejects(replaced.plan(), { code: 'SKU_RECOVERY_VARIANTS' });
  const unexpected = fixture();
  unexpected.product.variants[0]!.selectedOptions[0]!.value = '2X Large';
  await assert.rejects(unexpected.plan(), { code: 'SKU_RECOVERY_VARIANTS' });
  const ambiguous = fixture();
  ambiguous.product.options[1]!.name = 'Color';
  await assert.rejects(ambiguous.plan(), { code: 'SKU_RECOVERY_OPTIONS' });
  const duplicateSelection = fixture();
  duplicateSelection.product.variants[0]!.selectedOptions[0]!.name = 'Color';
  await assert.rejects(duplicateSelection.plan(), { code: 'SKU_RECOVERY_VARIANTS' });
});

test('requires the exact duplicate suffix for every variant', async () => {
  for (const sku of [
    null, '70253-Black-X-Small', '70253-Black-X-Small-White-X-Small',
    '70253-Black-X-Small-Black-X-Small-Black-X-Small', '12345-Black-X-Small-Black-X-Small',
    '8419620257-S105-Black-X-Small',
  ]) {
    const subject = fixture();
    subject.product.variants[0]!.sku = sku;
    await assert.rejects(subject.plan(), { code: 'SKU_RECOVERY_UNEXPECTED_SKU' });
  }
});

test('requires approved binding evidence and matching live Master Input H and K on the physical row', async () => {
  const unconfirmed = fixture();
  unconfirmed.binding.confirmation = null;
  await assert.rejects(unconfirmed.plan(), { code: 'SKU_RECOVERY_BINDING_REQUIRED' });

  const conflictingBinding = fixture();
  conflictingBinding.binding.artworkSku = 'wrong';
  await assert.rejects(conflictingBinding.plan(), { code: 'SKU_RECOVERY_BINDING_MISMATCH' });

  for (const rows of [
    [],
    [{ rowNumber: 10, productSku, artworkSku }],
    [{ rowNumber: 9, productSku, artworkSku: 'wrong' }],
    [{ rowNumber: 9, productSku, artworkSku }, { rowNumber: 10, productSku, artworkSku }],
  ]) {
    const subject = fixture();
    subject.rows.splice(0, subject.rows.length, ...rows);
    await assert.rejects(subject.plan(), { code: 'SKU_RECOVERY_SOURCE_MISMATCH' });
    assert.equal(subject.reads.includes('product'), false);
  }

  const changing = fixture();
  const read = changing.shopify.product;
  changing.shopify.product = async id => {
    changing.rows.push({ rowNumber: 10, productSku: 'Synthetic other garment', artworkSku });
    return read(id);
  };
  await assert.rejects(changing.plan(), { code: 'SKU_RECOVERY_SOURCE_CHANGED' });

  const revoked = fixture();
  const readProduct = revoked.shopify.product;
  revoked.shopify.product = async id => {
    revoked.binding.status = 'rejected';
    return readProduct(id);
  };
  await assert.rejects(revoked.plan(), { code: 'SKU_RECOVERY_BINDING_CHANGED' });
});

test('the CLI refuses execution flags and requires an existing database without creating it', t => {
  const directory = mkdtempSync(join(tmpdir(), 'tees4 recovery '));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const database = join(directory, 'missing.sqlite');
  const run = (...flags: string[]) => spawnSync(process.execPath, [
    '--disable-warning=ExperimentalWarning', 'dist/src/cli.js', 'shopify-post-hextom-recovery-plan', bindingId, ...flags,
  ], { env: { ...process.env, TEES4_DATABASE: database }, encoding: 'utf8' });
  const missing = run();
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /DATABASE_OPEN/);
  const execute = run('--execute');
  assert.equal(execute.status, 1);
  assert.match(execute.stderr, /CLI_USAGE/);
  assert.equal(existsSync(database), false);
});

async function executionFixture(t: TestContext, durable = false) {
  const subject = fixture();
  const directory = mkdtempSync(join(tmpdir(), 'tees4 recovery execution '));
  const path = join(directory, 'worker.sqlite');
  const store = new Store(path);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  using db = new DatabaseSync(path);
  db.prepare(`INSERT INTO product_bindings (id, spreadsheet_id, row_number, product_sku, shop_id, product_id, status, created_at, body)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(bindingId, masterInput.spreadsheetId, 9, productSku, shopId, productId,
    'approved', now, JSON.stringify(subject.binding));
  subject.product.descriptionHtml = '<p>Synthetic product.</p>';
  subject.product.hasSalesChannelPublication = false;
  subject.product.variants.forEach(variant => { variant.price = '10.00'; });
  assert.equal(await subject.plan().then(report => report.plan.operationId), pilotRecovery.operationId);
  const { plan } = await subject.plan();
  const reviewed = { operationId: plan.operationId, planDigest: plan.digest };
  const installationId = 'gid://shopify/AppInstallation/123';
  let time = Date.parse('2026-11-29T18:00:00Z');
  const clock = () => time;
  const hold = { shopId, productId, paused: true, verifiedBy: 'Fixture verifier', source: 'Synthetic hold',
    verifiedAt: time, holdUntil: time + 10 * 60_000, noPendingWork: true, noInFlightWork: true };
  const reader = { verifyShop: subject.shopify.verifyShop, productForExport: subject.shopify.product };
  const evidence = { shopify: reader, readMasterInput: subject.readSource, readPause: () => hold };
  const approval = await approvePostHextomSkuRecovery(store, {
    ...reviewed, installationId, by: 'Fixture owner', evidence: 'Synthetic review',
  }, evidence, clock, plan.digest);
  if (durable) await store.verifyMockupifyDurability(directory);
  else t.mock.method(store, 'hasVerifiedMockupifyDurability', () => true);
  const replies = plan.variants.map(variant => ({ id: variant.variantId, sku: variant.expectedFinalSku }));
  let attempts = 0;
  const writerIdentity = { id: shopId, domain: subject.identity.domain, installationId, scopes: ['write_products'] };
  const writer: SkuWriter = {
    async verifyShop() { return writerIdentity; },
    async updateSkus(request) {
      attempts++;
      const observer = new Store(path, { readOnly: true, existing: true });
      try {
        const claim = observer.shopifyRecoveryJournal.inspect(reviewed.operationId).claim;
        assert.equal(claim?.planDigest, reviewed.planDigest);
        assert.equal(claim.approvalSequence, approval.approvalSequence);
      } finally {
        observer.close();
      }
      assert.match(request.query, /productVariantsBulkUpdate[\s\S]*allowPartialUpdates: false/);
      assert.deepEqual(request.variables, { productId, variants: replies.map(({ id, sku }) => ({ id, inventoryItem: { sku } })) });
      subject.product.variants.forEach(variant => {
        variant.sku = replies.find(reply => reply.id === variant.id)!.sku;
      });
      return { productId, variants: replies, userErrors: [] };
    },
  };
  const options = { ...reviewed, approvalSequence: approval.approvalSequence, enabled: true, execute: true };
  const execute = () => executePostHextomSkuRecovery(store, options, evidence, writer, clock, plan.digest);
  const reconcile = async () => {
    const readOnly = new Store(path, { readOnly: true, existing: true });
    try {
      return await reconcilePostHextomSkuRecovery(readOnly, reviewed, reader, plan.digest);
    } finally {
      readOnly.close();
    }
  };
  return { subject, store, path, approval, hold, writerIdentity, writer, options, execute, reconcile,
    attempts: () => attempts, setTime: (value: number) => { time = value; },
    journal: () => store.shopifyRecoveryJournal.inspect(reviewed.operationId) };
}

test('supervised recovery commits one durable claim, updates only all 14 SKUs, and verifies fresh readback', async t => {
  const f = await executionFixture(t, true);
  const result = await f.execute();
  assert.equal(result.status, 'VERIFIED_COMPLETE');
  assert.ok(result.variants.every(variant => variant.expectedFinalSku === variant.observedSku));
  assert.equal(f.attempts(), 1);
  assert.deepEqual(f.journal().events.map(e => e.event), ['shopify_response', 'verified_complete']);
  const journal = f.journal();
  assert.equal((await f.reconcile()).status, 'VERIFIED_COMPLETE');
  await assert.rejects(f.execute(), { code: 'SKU_RECOVERY_ALREADY_CLAIMED' });
  assert.deepEqual(f.journal(), journal);
  assert.equal(f.attempts(), 1);
  using db = new DatabaseSync(f.path);
  assert.throws(() => db.prepare('DELETE FROM shopify_recovery_dispatches').run(), /append-only/);
  assert.equal(db.prepare('SELECT count(*) AS count FROM shopify_sku_dispatches').get()?.count, 0);
});

test('requires opt-in and rejects an unadmitted operation or digest before dispatch', async t => {
  const f = await executionFixture(t);
  f.options.enabled = false;
  await assert.rejects(f.execute(), { code: 'SKU_RECOVERY_DISABLED' });
  f.options.enabled = true;
  f.options.execute = false;
  await assert.rejects(f.execute(), { code: 'SKU_RECOVERY_DISABLED' });
  f.options.execute = true;
  f.options.planDigest = 'f'.repeat(64);
  await assert.rejects(f.execute(), { code: 'SKU_RECOVERY_PLAN_CHANGED' });
  assert.equal(f.journal().claim, null);
  assert.equal(f.attempts(), 0);
  assert.throws(() => shopifyRecoveryWriter({}), { code: 'SKU_RECOVERY_SINGLE_APP_REQUIRED' });
});

test('checks shop GID, domain, installation and write scope before mutation', async t => {
  const f = await executionFixture(t);
  const { writerIdentity: identity } = f;
  identity.id = 'gid://shopify/Shop/1';
  await assert.rejects(f.execute(), { code: 'SHOPIFY_SHOP_MISMATCH' });
  identity.id = shopId;
  identity.domain = 'other.myshopify.com';
  await assert.rejects(f.execute(), { code: 'SHOPIFY_SHOP_MISMATCH' });
  identity.domain = f.subject.identity.domain;
  identity.installationId = 'gid://shopify/AppInstallation/321';
  await assert.rejects(f.execute(), { code: 'SKU_RECOVERY_INSTALLATION' });
  identity.installationId = 'gid://shopify/AppInstallation/123';
  identity.scopes = ['read_products'];
  await assert.rejects(f.execute(), { code: 'SKU_EXECUTION_WRITE_SCOPE_REQUIRED' });
  assert.equal(f.journal().claim, null);
  assert.equal(f.attempts(), 0);
});

test('rejects an expired approval, protected hours, stale snapshots and missing or expired Hextom evidence', async t => {
  const f = await executionFixture(t);
  f.setTime(f.approval.expiresAt);
  await assert.rejects(f.execute(), { code: 'SKU_RECOVERY_APPROVAL_REQUIRED' });
  f.setTime(f.approval.approvedAt);
  f.hold.holdUntil = f.approval.approvedAt + 1;
  await assert.rejects(f.execute(), { code: 'SKU_EXECUTION_HEXTOM_HOLD' });
  f.hold.holdUntil = f.approval.expiresAt - 1;
  for (const field of ['noPendingWork', 'noInFlightWork'] as const) {
    f.hold[field] = false;
    await assert.rejects(f.execute(), { code: 'SKU_EXECUTION_HEXTOM_HOLD' });
    f.hold[field] = true;
  }
  // A non-SKU edit with same updatedAt leaves the original plan digest intact.
  f.subject.product.variants[0]!.price = '10.01';
  await assert.rejects(f.execute(), { code: 'SKU_RECOVERY_PLAN_CHANGED' });
  f.subject.product.variants[0]!.price = '10.00';
  const protectedTime = Date.parse('2026-11-29T22:20:00Z');
  const approval = f.journal().approvals[0]!;
  const { sequence: _sequence, ...previous } = approval;
  f.options.approvalSequence = f.store.shopifyRecoveryJournal.approve({
    ...previous, approvedAt: protectedTime, expiresAt: protectedTime + 15 * 60_000,
  }, () => {}).sequence;
  f.setTime(protectedTime);
  await assert.rejects(f.execute(), { code: 'HEXTOM_WINDOW' });
  assert.equal(f.journal().claim, null);
  assert.equal(f.attempts(), 0);
});

test('incomplete acknowledgment and timeout retain claims without retry or promotion on reconciliation', async t => {
  for (const failure of ['incomplete', 'timeout']) {
    const f = await executionFixture(t);
    const send = f.writer.updateSkus;
    f.writer.updateSkus = async request => {
      const response = await send(request);
      if (failure === 'timeout') throw new Error('Synthetic timeout after send');
      return { ...response, variants: response.variants?.slice(1) ?? null };
    };
    await assert.rejects(f.execute(), { code: 'SKU_RECOVERY_RECONCILIATION_REQUIRED' });
    const history = f.journal();
    assert.ok(history.claim);
    assert.equal(history.events.at(-1)?.event, 'held');
    assert.equal((await f.reconcile()).status, 'TARGETS_OBSERVED_COMPLETION_UNVERIFIED');
    await assert.rejects(f.execute(), { code: 'SKU_RECOVERY_ALREADY_CLAIMED' });
    assert.deepEqual(f.journal(), history);
    assert.equal(f.attempts(), 1);
  }
});

test('acknowledgment with mismatched readback or an expired hold stays unresolved', async t => {
  const f = await executionFixture(t);
  const send = f.writer.updateSkus;
  f.writer.updateSkus = async request => {
    const response = await send(request);
    f.subject.product.variants[0]!.sku = 'unexpected after mutation';
    return response;
  };
  await assert.rejects(f.execute(), { code: 'SKU_RECOVERY_RECONCILIATION_REQUIRED' });
  assert.equal((await f.reconcile()).status, 'HELD_READBACK_MISMATCH');
  assert.equal(f.journal().events.at(-1)?.event, 'held');
  const expired = await executionFixture(t);
  const expiredSend = expired.writer.updateSkus;
  expired.writer.updateSkus = async request => {
    const response = await expiredSend(request);
    expired.setTime(expired.hold.holdUntil);
    return response;
  };
  await assert.rejects(expired.execute(), { code: 'SKU_RECOVERY_RECONCILIATION_REQUIRED' });
  assert.equal((await expired.reconcile()).status, 'TARGETS_OBSERVED_COMPLETION_UNVERIFIED');
  assert.equal(expired.journal().events.at(-1)?.event, 'held');
});

test('recovery fences the original dispatch without changing its existing journal', async t => {
  const f = await executionFixture(t);
  using db = new DatabaseSync(f.path);
  db.prepare('INSERT INTO shopify_sku_plans VALUES (?, ?, ?)').run('original-plan', bindingId, '{}');
  const { lastInsertRowid } = db.prepare('INSERT INTO shopify_sku_approvals(plan_id, body) VALUES (?, ?)')
    .run('original-plan', '{}');
  db.prepare(`INSERT INTO shopify_sku_dispatches(id, plan_id, approval_sequence, shop_id, product_id, claimed_at)
    VALUES (?, ?, ?, ?, ?, ?)`).run('original-dispatch', 'original-plan', lastInsertRowid, shopId, productId, now);
  await assert.rejects(f.execute(), { code: 'SKU_RECOVERY_ORIGINAL_DISPATCH_UNRESOLVED' });
  assert.equal(f.journal().claim, null);
  assert.equal(f.attempts(), 0);

  const readback = JSON.stringify({ event: 'readback', dispatchId: 'original-dispatch', status: 'VERIFIED_REJECTED' });
  db.prepare('INSERT INTO shopify_sku_events(plan_id, body) VALUES (?, ?)').run('original-plan', readback);
  assert.equal((await f.execute()).status, 'VERIFIED_COMPLETE');
  assert.equal(db.prepare('SELECT body FROM shopify_sku_events WHERE plan_id = ?').get('original-plan')?.body, readback);
  assert.throws(() => db.prepare(`INSERT INTO shopify_sku_dispatches(id, plan_id, approval_sequence, shop_id, product_id,
    claimed_at) VALUES (?, ?, ?, ?, ?, ?)`).run('extra-dispatch', 'original-plan', lastInsertRowid, shopId, productId, now),
  /A Shopify recovery dispatch already exists/);
});

test('a failed Shopify readback preserves the acknowledgment and original claim', async t => {
  const f = await executionFixture(t);
  const send = f.writer.updateSkus;
  f.writer.updateSkus = async request => {
    const response = await send(request);
    f.subject.identity.domain = 'unavailable.myshopify.com';
    return response;
  };
  await assert.rejects(f.execute(), { code: 'SKU_RECOVERY_RECONCILIATION_REQUIRED' });
  const history = f.journal();
  assert.ok(history.claim);
  assert.deepEqual(history.events.map(event => event.event), ['shopify_response', 'held']);
  assert.equal((await f.reconcile()).status, 'HELD_READBACK_UNAVAILABLE');
  assert.deepEqual(f.journal(), history);
});
