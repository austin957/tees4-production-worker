import { WorkerError as PaginationError } from '../src/model.js';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { withoutBatchStages } from '../src/batch-stages.js';
import type { SupervisedSourceRow } from '../src/mockupify-writer-model.js';
import { emptyCoverage } from '../src/production-catalog.js';
import { indexProductionSources } from '../src/production-matching.js';
import { CandidateIdentityCatalog, candidateCatalogMaxAgeMs, candidateIdentityKeys, projectCandidateIdentity,
  scanCandidateIdentity, scanWithIdentityRefresh } from '../src/shopify-candidate-catalog.js';
import type { ProductRead } from '../src/shopify-readonly.js';

const start = Date.parse('2026-12-22T12:00:00Z');
const updatedAt = new Date(start - 10_000).toISOString();
const shop = { id: 'gid://shopify/Shop/9', domain: 'fixture.myshopify.com', scopes: ['read_products'], apiVersion: '2026-10' };
const source: SupervisedSourceRow = {
  sourceRow: 20, title: 'Fixture Trees', garment: 'Fixture shirt', vendor: 'Fixture vendor', rawColors: 'Blue',
  artworkSku: '100', productSku: '100-202', sheetArtworkName: 'Fixture.png', description: 'Fixture',
  tags: 'winter', completion: null,
};
const sourceSku = source.productSku!;
const artworkSku = source.artworkSku!;
const design = '777';
const keys = candidateIdentityKeys([source], [sourceSku, design]);
const match = indexProductionSources(new Map([[sourceSku, { rows: [source] }]]), new Set([sourceSku]));
const relevant = (product: ProductRead) => match(product, false).has(sourceSku) || product.variants.some(({ sku }) =>
  sku !== null && [sourceSku, artworkSku, design].some(id => sku === id || sku.startsWith(id + '-')));
function product(number: number, overrides: Partial<ProductRead> = {}): ProductRead {
  return { id: 'gid://shopify/Product/' + number, handle: 'other-' + number, title: 'Other artwork', productType: 'Other garment',
    vendor: 'Other vendor', options: [], tags: [], status: 'ACTIVE', updatedAt, publishedAt: null, createdAt: updatedAt,
    variants: [{ id: 'gid://shopify/ProductVariant/' + number, sku: 'other-' + number, selectedOptions: [] }], ...overrides };
}

function fixture(t: TestContext, initial: ProductRead[]) {
  const root = mkdtempSync(join(tmpdir(), 'tees4-candidate-catalog-'));
  const path = join(root, 'identity.sqlite');
  let catalog = new CandidateIdentityCatalog(path);
  const coverage = { ...emptyCoverage(), complete: true, verificationProducts: initial.length };
  catalog.replace(shop.id, start, start + 1, initial.map(projectCandidateIdentity), coverage);
  const state = { products: structuredClone(initial), now: start + 1000, variants: [] as { variantId: string; productId: string; updatedAt: string }[],
    catalogReads: 0, variantReads: 0, detailReads: [] as string[] };
  const reader = {
    verifyShop: async () => shop,
    catalog: async (report?: (pages: number, count: number) => void) => {
      state.catalogReads++;
      report?.(1, state.products.length);
      return state.products.map(({ id, updatedAt }) => ({ id, updatedAt }));
    },
    changedVariantOwners: async (since: number) => {
      assert.equal(since, start - 2000);
      state.variantReads++;
      return structuredClone(state.variants);
    },
    variantSkuPrefixOwners: async () => [] as { variantId: string; productId: string; sku: string }[],
    product: async (id: string) => {
      state.detailReads.push(id);
      return structuredClone(state.products.find(product => product.id === id)!);
    },
  };
  const run = () => scanCandidateIdentity(catalog, reader, shop.id, keys, () => state.now, withoutBatchStages, relevant);
  t.after(() => { catalog.close(); rmSync(root, { recursive: true, force: true }); });
  return { reader, state, run, path, get catalog() { return catalog; }, reopen() { catalog.close(); catalog = new CandidateIdentityCatalog(path); } };
}

test('projection retains conflicts for blank, unexpected, temporary and mismatched-suffix SKUs', async t => {
  const withSku = (n: number, sku: string | null) => product(n).variants.map(variant => ({ ...variant, sku }));
  const input = [
    product(1, { title: ' fixture  trees ', variants: withSku(1, null) }),
    product(2, { handle: 'fixture-trees', variants: withSku(2, 'unexpected') }),
    product(3, { tags: [artworkSku], variants: withSku(3, null) }),
    product(4, { variants: withSku(4, '777-Weird-Provider-Suffix') }),
    product(5, { variants: withSku(5, '100-202-Wrong-Suffix') }),
    product(6, { productType: 'FIXTURE SHIRT', vendor: 'Fixture vendor', options: [
      { id: 'fixture', name: 'Colour', position: 1, values: [' Blue '] },
    ] }),
    product(7, { productType: 'Fixture shirt', tags: ['WINTER'], options: [
      { id: 'fixture', name: 'Color', position: 1, values: ['Blue'] },
    ] }),
    product(8),
  ];
  const f = fixture(t, input);
  f.reopen();
  const result = await f.run();
  assert.ok(result?.coverage.complete);
  assert.deepEqual([...result.products].filter(([, row]) => row.snapshot).map(([id]) => id).sort(), input.filter(relevant).map(row => row.id));
  assert.equal(f.state.catalogReads, 2);
  assert.equal(f.state.variantReads, 2);
  assert.ok(!f.state.detailReads.includes(input[7]!.id));
  assert.equal(f.state.detailReads.length, 14);
});

test('authoritatively reads changed or new products and same-version variant changes even with zero projected hits', async t => {
  const original = [product(11), product(12), product(14)];
  const f = fixture(t, original);
  f.state.products[0]!.variants[0]!.sku = '100-202-new-suffix';
  f.state.products[1]!.title = source.title!;
  f.state.products[1]!.updatedAt = new Date(start + 15).toISOString();
  const changedSku = '100-202-update-without-product-version';
  f.state.products[2]!.variants[0]!.sku = changedSku;
  f.state.products.push(product(13, { title: source.title!, variants: [{ ...product(13).variants[0]!, sku: null }] }));
  f.state.variants.push({ variantId: original[0]!.variants[0]!.id!, productId: original[0]!.id, updatedAt: new Date(start + 20).toISOString() });
  f.reader.variantSkuPrefixOwners = async () => [{ variantId: original[2]!.variants[0]!.id!, productId: original[2]!.id, sku: changedSku }];
  const result = await f.run();
  assert.ok(result?.coverage.complete);
  assert.deepEqual([...result.products.values()].filter(row => row.snapshot).map(row => row.productId).sort(),
    f.state.products.map(row => row.id).sort());
});

test('expired, disappeared, unstable, and partially paginated evidence cannot approve absence', async t => {
  const f = fixture(t, [product(1, { title: source.title! })]);
  f.state.now = start + candidateCatalogMaxAgeMs;
  assert.equal(await f.run(), undefined);
  f.state.now = start + 1000;
  f.state.products = [];
  assert.equal(await f.run(), undefined);
  f.state.products = [product(1, { title: source.title! })];
  let reads = 0;
  f.reader.changedVariantOwners = async () => ++reads === 1 ? [] : [{
    variantId: product(1).variants[0]!.id!, productId: product(1).id, updatedAt,
  }];
  await assert.rejects(f.run(), { code: 'SHOPIFY_CANDIDATE_CHANGED' });
  f.reader.changedVariantOwners = async () => { throw Object.assign(new Error('partial page'), { code: 'SHOPIFY_PAGINATION' }); };
  await assert.rejects(f.run(), { code: 'SHOPIFY_PAGINATION' });
  for (const stop of [1, 2]) {
    let calls = 0;
    f.reader.changedVariantOwners = async () => {
      if (++calls === stop) throw new PaginationError('SHOPIFY_PAGINATION', 'Incomplete changes');
      return [];
    };
    assert.equal(await f.run(), undefined);
    assert.equal(calls, stop);
  }
});

test('two independent batches include every projected candidate and reject truncation or same-version drift', async t => {
  for (const fault of ['none', 'partial', 'drift', 'order']) {
    const f = fixture(t, [product(1, { title: source.title! }), product(2, { title: source.title! })]);
    let batches = 0;
    Object.assign(f.reader, { async *catalogDetails(ids: string[]) {
      batches++;
      for (const id of fault === 'order' ? [...ids].reverse() : ids) {
        const snapshot = structuredClone(f.state.products.find(p => p.id === id)!);
        if (fault === 'drift' && batches === 2) snapshot.variants[0]!.sku = null;
        yield { id, snapshot };
        if (fault === 'partial') return;
      }
    } });
    if (fault === 'none') {
      assert.equal((await f.run())?.products.size, 2);
      assert.equal(batches, 2);
      assert.equal(f.state.detailReads.length, 0);
    } else await assert.rejects(f.run(), { code: 'SHOPIFY_CANDIDATE_CHANGED' });
  }
});

test('incremental verification reads only changed owners across bounded pages and rejects second-pass drift', async t => {
  const f = fixture(t, Array.from({ length: 150 }, (_, i) => product(i + 1)));
  for (const p of f.state.products.slice(0, 61)) p.updatedAt = new Date(start + 500).toISOString();
  const pages: number[] = [];
  const reader = { ...f.reader, async *catalogDetails(ids: string[]) {
    pages.push(ids.length);
    for (const id of ids) {
      const snapshot = structuredClone(f.state.products.find(p => p.id === id)!);
      if (pages.length === 8) snapshot.variants[0]!.sku = 'changed';
      yield { id, snapshot };
    }
  } };
  const catalog = new CandidateIdentityCatalog(f.path);

  const run = () => scanCandidateIdentity(catalog, reader, shop.id, keys, () => f.state.now, withoutBatchStages, relevant);
  try {
    assert.equal((await run())?.products.size, 61);
    assert.deepEqual(pages, [60, 1, 60, 1]);
    await assert.rejects(run(), { code: 'SHOPIFY_CANDIDATE_CHANGED' });
  } finally { catalog.close(); }
});

test('a verified fallback refreshes the durable delta anchor and avoids repeating full reads after restart', async t => {
  const f = fixture(t, Array.from({ length: 4365 }, (_, i) => product(i + 1)));
  f.reader.changedVariantOwners = async () => { throw new PaginationError('SHOPIFY_PAGINATION', 'bounded page budget'); };
  assert.equal(await f.run(), undefined);
  const clock = () => f.state.now;
  const scan = await scanWithIdentityRefresh(f.reader, shop.id, clock, relevant, withoutBatchStages, f.catalog);
  assert.equal(scan.coverage.complete, true);
  assert.equal(f.state.detailReads.length, 4365);
  f.reopen();
  f.reader.changedVariantOwners = async since => { assert.equal(since, start + 1000 - 2000); return f.state.variants; };
  f.state.now += 5000;
  f.state.detailReads.length = 0;
  assert.equal((await f.run())?.coverage.complete, true);
  assert.equal(f.state.detailReads.length, 0);
  const changed = f.state.products[4]!;
  changed.variants[0]!.sku = sourceSku + '-new';
  f.state.variants.push({ productId: changed.id, variantId: changed.variants[0]!.id!, updatedAt });
  assert.equal((await f.run())?.products.get(changed.id)?.snapshot, true);
  assert.deepEqual(new Set(f.state.detailReads), new Set([changed.id]));
});

test('interruption, wrong shop and competing projection cannot publish a fallback', async t => {
  const f = fixture(t, [product(1)]);
  const refresh = () => scanWithIdentityRefresh(f.reader, shop.id, () => f.state.now, relevant, withoutBatchStages, f.catalog);
  const read = f.reader.product;
  f.reader.product = async () => { throw new Error('interrupted'); };
  await assert.rejects(refresh(), /interrupted/);
  f.reader.product = read;
  let count = 0;
  f.reader.verifyShop = async () => ++count === 2 ? { ...shop, id: 'other' } : shop;
  await assert.rejects(refresh(), { code: 'SHOPIFY_SHOP_MISMATCH' });
  assert.equal(f.catalog.snapshot(shop.id, f.state.now, [])?.startedAt, start);
  f.reader.product = async id => {
    const other = new CandidateIdentityCatalog(f.path);
    try { other.replace(shop.id, start+2, start+3, [projectCandidateIdentity(product(2))],
      { ...emptyCoverage(), complete: true, verificationProducts: 1 }); } finally { other.close(); }
    return read(id);
  };
  await assert.rejects(refresh(), { code: 'SHOPIFY_CANDIDATE_CHANGED' });
  assert.equal(f.catalog.snapshot(shop.id, f.state.now, [])?.startedAt, start+2);
});
