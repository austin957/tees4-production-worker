import { persistShadowReceipt } from '../src/maintenance-receipt.js';
import { compareDescription, descriptionShadow } from '../src/product-description.js';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { maintenanceCompareAt, shadowProductMaintenance } from '../src/product-maintenance.js';

const variantId = (id: number) => `gid://shopify/ProductVariant/${id}`;
function variant(id: number, size: string, price = '15.99') {
  return { id: variantId(id), sku: `sku-${id}`, price, compareAtPrice: null,
    selectedOptions: [{ name: 'Color', value: 'Black' }, { name: 'Size', value: size }] };
}

function snapshot(garment: string, ...variants: ReturnType<typeof variant>[]) {
  return { shopId: 'gid://shopify/Shop/1', productId: 'gid://shopify/Product/2', garment,
    currency: 'USD', sizeOptionName: 'Size', spangle: false, variants };
}

test('audited fixed prices apply to all 13 single-size rules and compare-at uses the new price', () => {
  const cases = [
    ['S105', '3X-Large', '23.99', '28.99'], ['S105', '2X-Large', '21.99', '25.99'],
    ['202ls', '4X-Large', '27.99', '33.99'],
    ['320', '5X-Large', '45.99', '54.99'], ['320', '4X-Large', '41.99', '49.99'],
    ['320', '3X-Large', '39.99', '47.99'], ['320', '2X-Large', '38.99', '46.99'],
    ['213', '3X-Large', '23.99', '28.99'], ['213', '2X-Large', '21.99', '25.99'],
    ['202', '5X-Large', '27.99', '33.99'], ['202', '4X-Large', '26.99', '31.99'],
    ['202', '3X-Large', '23.99', '28.99'], ['202', '2X-Large', '21.99', '25.99'],
  ] as const;
  for (const [garment, size, price, compareAtPrice] of cases) {
    const report = shadowProductMaintenance(snapshot(garment, variant(1, size)));
    const eligible = shadowProductMaintenance({ ...snapshot(garment, variant(1, size, '99.99')), spangle: true });
    const target = String(Number(price.split('.')[0]) + 3) + '.99';
    assert.deepEqual(eligible.variants[0]?.expected, { price: target, compareAtPrice: maintenanceCompareAt(target) });
    assert.deepEqual(report.variants[0]?.expected, { price, compareAtPrice }, `${garment} ${size}`);
  }
});

test('the fourteenth rule leaves individual sizes unchanged without affecting 4X or unlisted sizes', () => {
  const report = shadowProductMaintenance(snapshot('202ls', variant(1, '2X-Large'), variant(2, '3X-Large'),
    variant(3, '4X-Large'), variant(4, '5X-Large')));
  assert.deepEqual(report.variants.map(v => [v.hold, v.expected?.price]), [
    [null, '15.99'], [null, '15.99'],
    [null, '27.99'], [null, '15.99'],
  ]);
});

test('fixed prices require exact garment, selected size name, and option value', () => {
  const wrongOption = { ...variant(4, '2X-Large'), selectedOptions: [{ name: 'Colour', value: '2X-Large' }] };
  const report = shadowProductMaintenance(snapshot('202', variant(1, '2XL'), variant(2, '2x-Large'),
    variant(3, '2X-Large '), wrongOption));
  assert.deepEqual(report.variants.map(v => v.expected?.price), Array(4).fill('15.99'));
  for (const garment of ['202LS', '2020', 's105', '320Y', '235']) {
    assert.equal(shadowProductMaintenance(snapshot(garment, variant(1, '2X-Large'))).variants[0]?.expected?.price, '15.99');
  }
});

test('compare-at rounds decimal boundaries without binary drift and is deterministic', () => {
  for (const [actual, expected] of [
    ['0', '0.99'], ['1.24', '0.99'], ['1.25', '1.99'], ['1.26', '1.99'],
    ['15.99', '18.99'], ['20', '23.99'], ['10000000000000000000', '11999999999999999999.99'],
  ] as const) assert.equal(maintenanceCompareAt(actual), expected);
  for (const invalid of ['-1', '1e2', '1.999', '1\n', 'NaN', '']) {
    assert.throws(() => maintenanceCompareAt(invalid), { code: 'INVALID_MAINTENANCE_PRICE' });
  }
});

test('sorting preserves all variants, IDs, SKUs, other options and stable equal/unknown order', () => {
  const sizes = ['Unknown', '5XL', '2X-Large', 'X-Small', 'Medium', 'S', '4X-Large', 'L', 'X-Large', '3XL', '2XL', 'Other'];
  const input = snapshot('202', ...sizes.map((size, index) => variant(index + 1, size)));
  const copy = structuredClone(input);
  const report = shadowProductMaintenance(input);
  assert.deepEqual(report.expectedOrder, [4, 6, 5, 8, 9, 3, 11, 10, 7, 2, 1, 12].map(variantId));
  assert.deepEqual(report.variants.map(v => [v.id, v.sku, v.selectedOptions]),
    copy.variants.map(v => [v.id, v.sku, v.selectedOptions]));
  assert.deepEqual(input, copy);
});

test('Spangle uses the fixed matrix even when a sibling lacks an approved base', () => {
  const input = { ...snapshot('202', variant(1, '2X-Large'), variant(2, 'Large')), spangle: true };
  const report = shadowProductMaintenance(input);
  assert.deepEqual(report.variants.map(v => [v.hold, v.expected]), [
    [null, { price: '24.99', compareAtPrice: '29.99' }], ['APPROVED_BASE_REQUIRED', null],
  ]);
  assert.deepEqual(report.expectedOrder, [variantId(2), variantId(1)]);
});

test('invalid identity, confusing option labels and unsupported currency fail closed', () => {
  assert.throws(() => shadowProductMaintenance({ ...snapshot('202', variant(1, 'Large')), currency: 'CAD' }),
    { code: 'INVALID_MAINTENANCE_SNAPSHOT' });
  assert.throws(() => shadowProductMaintenance({ ...snapshot('202', variant(1, 'Large')), productId: '2' }),
    { code: 'INVALID_SHOPIFY_ID' });
  assert.throws(() => shadowProductMaintenance(snapshot('202', variant(1, 'Large'), variant(1, '2X-Large'))),
    { code: 'INVALID_MAINTENANCE_SNAPSHOT' });
  const item = variant(1, 'Large');
  item.selectedOptions.push({ name: 'Size', value: '2X-Large' });
  assert.throws(() => shadowProductMaintenance(snapshot('202', item)), { code: 'INVALID_MAINTENANCE_SNAPSHOT' });
});

test('existing Worker CLI runs the shadow on local data without Shopify credentials', () => {
  const directory = mkdtempSync(join(tmpdir(), 'tees4-maintenance-'));
  try {
    const fixture = join(directory, 'snapshot.json');
    const input = snapshot('202', variant(1, '2X-Large'));
    writeFileSync(fixture, JSON.stringify(input));
    const output = execFileSync(process.execPath, [
      '--disable-warning=ExperimentalWarning', fileURLToPath(new URL('../src/cli.js', import.meta.url)),
      'shopify-maintenance-shadow', fixture,
    ], { cwd: directory, env: {}, encoding: 'utf8' });
    assert.deepEqual(JSON.parse(output), shadowProductMaintenance(input));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('202ls never turns an individual 2X or 3X into the combined fixed price', () => {
  for (const size of ['2X-Large', '3X-Large']) {
    const result = shadowProductMaintenance(snapshot('202ls', variant(1, size)));
    assert.equal(result.variants[0]?.hold, null);
    assert.equal(result.variants[0]?.expected?.price, '15.99');
  }
});

test('compare-at recomputes from actual price and repeated snapshots converge', () => {
  const input = { ...snapshot('235'), variants: [{ ...variant(1, 'Medium', '20'), compareAtPrice: '29.99' }] };
  const first = shadowProductMaintenance(input).variants[0]!;
  assert.deepEqual(first.expected, { price: '20.00', compareAtPrice: '23.99' });
  const settled = shadowProductMaintenance({ ...input, variants: [{ ...input.variants[0], ...first.expected }] });
  assert.deepEqual(settled.variants[0]?.current, settled.variants[0]?.expected);
});



test('exact append preserves source, attribution, fragment whitespace and remains idempotent', () => {
  const base = ' \r\n<p>設計 &amp; ©</p>\n\nDesigned by A  ';
  const fragment = '\r\n<!-- fixture -->\t ';
  for (const separator of ['', ' '] as const) {
    const first = compareDescription(base, base, fragment, separator);
    assert.equal(first.expected, base + separator + fragment);
    assert.equal(first.state, 'append');
    const replay = compareDescription(base, first.expected, fragment, separator);
    assert.equal(replay.state, 'matched');
    assert.equal(first.expectedSha256, replay.expectedSha256);
    for (const changed of [base.trim(), first.expected + fragment, first.expected.trim(), '']) {
      assert.throws(() => compareDescription(base, changed, fragment, separator), { code: 'DESCRIPTION_READBACK_CONFLICT' });
    }
  }
  for (const [source, html] of [['', fragment], ['  ', fragment], [base, ''], [base + fragment, fragment]] as const) {
    assert.throws(() => compareDescription(source, source, html, ''), { code: 'DESCRIPTION_SOURCE_CONFLICT' });
  }
});

test('all seven garment policies reject missing source or an unverified fragment', () => {
  for (const garment of ['S105', '320Y', '320', '202ls', '235', '202', '213']) {
    const { shopId, productId } = snapshot(garment);
    const source = { shopId, productId, garment, designId: '1', baseHtml: 'abc',
      baseSha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' };
    const evidence = { source, currentHtml: 'abc', fragment: { html: '<!-- fixture -->', spacing: 'none' } };
    assert.throws(() => descriptionShadow(evidence, garment, shopId, productId), { code: 'DESCRIPTION_EVIDENCE' });
    assert.throws(() => descriptionShadow({ ...evidence, source: undefined }, garment, shopId, productId));
  }
});

test('Spangle replay survives price-only interruption, durable receipt replay and changed readback', () => {
  const directory = mkdtempSync(join(tmpdir(), 'shadow-receipt-'));
  try {
    const path = join(directory, 'first.shadow.json');
    const input = { ...snapshot('235'), spangle: true,
      variants: [{ ...variant(1, 'Small', '15.49'), approvedBasePrice: '15.49' }] };
    const before = shadowProductMaintenance(input);
    assert.deepEqual(before.variants[0]?.expected, { price: '18.49', compareAtPrice: '21.99' });
    persistShadowReceipt(path, before);
    persistShadowReceipt(path, before);
    const saved = JSON.parse(readFileSync(path, 'utf8'));
    assert.equal(saved.policyVersion, 'tees4-usd-v3');
    assert.equal(saved.variants[0].basis, '15.49');
    const interrupted = { ...input, variants: [{ ...input.variants[0], price: saved.variants[0].expected.price }] };
    const resumed = shadowProductMaintenance(interrupted);
    assert.equal(resumed.variants[0]?.matched, false);
    assert.deepEqual(resumed.variants[0]?.expected, before.variants[0]?.expected);
    assert.throws(() => persistShadowReceipt(path, resumed), { code: 'SHADOW_RECEIPT_CONFLICT' });
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), before);
    const after = shadowProductMaintenance({ ...input, variants: [{ ...input.variants[0], ...saved.variants[0].expected }] });
    assert.equal(after.variants[0]?.matched, true);
    assert.deepEqual(after.variants[0]?.expected, before.variants[0]?.expected);
    assert.equal(shadowProductMaintenance({ ...input, spangle: false }).variants[0]?.expected?.price, '15.49');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('Spangle cannot override the 202ls conjunction even with approved bases', () => {
  const variants = ['2X-Large', '3X-Large'].map((size, i) => ({ ...variant(i + 1, size), approvedBasePrice: '17.99' }));
  const result = shadowProductMaintenance({ ...snapshot('202ls'), variants, spangle: true });
  assert.deepEqual(result.variants.map(v => v.expected?.price), ['20.99', '20.99']);
  variants[0]!.selectedOptions[0]!.value = '3X-Large';
  const conflict = shadowProductMaintenance({ ...snapshot('202ls'), variants, spangle: true });
  assert.equal(conflict.variants[0]?.hold, 'SIZE_CONJUNCTION_UNVERIFIED');
  assert.equal(conflict.variants[0]?.expected, null);
  assert.equal(conflict.variants[1]?.expected?.price, '20.99');
});

test('order readback converges with equal and unknown labels', () => {
  const variants = ['other', 'S', 'XS', 'Small', 'custom'].map((size, i) => variant(i + 1, size));
  const before = shadowProductMaintenance(snapshot('235', ...variants));
  assert.equal(before.orderMatched, false);
  const ordered = before.expectedOrder.map(id => variants.find(v => v.id === id)!);
  assert.equal(shadowProductMaintenance(snapshot('235', ...ordered)).orderMatched, true);
  assert.deepEqual(ordered.map(v => v.sku), ['sku-3', 'sku-2', 'sku-4', 'sku-1', 'sku-5']);
});

test('publication and tag diagnostics reject drift and never grant permission from an offline fixture', () => {
  const input = snapshot('202', variant(1, 'Large'));
  const connected = Array.from({ length: 7 }, (_, i) => 'gid://shopify/Publication/' + (i + 1));
  const evidence = { shopId: input.shopId, productId: input.productId, exportId: '1', status: 'ACTIVE',
    tags: ['adjust', 'other'], scopes: ['read_products', 'write_products', 'read_publications', 'write_publications'],
    complete: true, destinations: connected.slice(0, 6), filters: connected.slice(3), connected, published: [], staged: [] };
  const read = (changes: object) => shadowProductMaintenance({ ...input, lifecycle: { ...evidence, ...changes } }).lifecycle!;
  assert.equal(read({}).publicationEnabled, false);
  assert.equal(read({}).removeAdjust, false);
  assert.deepEqual(read({}).holds, ['AUTHORITATIVE_MAPPING_AND_OWNERSHIP_REQUIRED']);
  for (const changes of [{ exportId: '20304' }, { productId: '?' }, { tags: ['Adjust'] }, { scopes: [] },
    { complete: false }, { destinations: Array(6).fill(connected[0]) }, { connected: [] },
    { published: [connected[1]] }, { staged: [connected[2]] }]) {
    assert.ok(read(changes).holds.length > 1);
    assert.equal(read(changes).removeAdjust, false);
  }
});
