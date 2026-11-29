import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { MasterInputSkuRow } from '../src/google-sheets.js';
import type { ProductBinding } from '../src/product-bindings.js';
import { masterInput } from '../src/sheets.js';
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
