import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyCoverage, scanCatalog } from '../src/production-catalog.js';
import type { ProductRead } from '../src/shopify-readonly.js';
import { Store } from '../src/store.js';

test('versioned catalog reuse still reindexes the shop and rereads changed, approved and new products', async () => {
  const store = new Store(':memory:');
  try {
    const shop = { id: 'gid://shopify/Shop/1', domain: 'fixture.myshopify.com', scopes: [], apiVersion: 'fixture' };
    const version = '2026-12-13T16:00:00Z';
    const later = '2026-12-13T16:00:02Z';
    const make = (id: string, updatedAt = version, sku = 'old'): ProductRead => ({
      id, updatedAt, title: id, status: 'ACTIVE', handle: id, vendor: '', productType: '', tags: [], options: [],
      createdAt: version, publishedAt: null, variants: [{ id: id + '-variant', sku, selectedOptions: [] }],
    });
    const products = new Map([['stable', make('stable')], ['changed', make('changed')], ['approved', make('approved')], ['removed', make('removed')]]);
    let indexes = 0;
    const reads: string[] = [];
    const client = {
      verifyShop: async () => shop,
      catalog: async () => { indexes++; return [...products.values()].map(({ id, updatedAt }) => ({ id, updatedAt })); },
      product: async (id: string) => { reads.push(id); return products.get(id)!; },
    };
    const scan = (coverage = emptyCoverage(), cache = store.shopifyCatalogCache) =>
      scanCatalog(client, shop.id, [], new Set(['approved']), coverage, () => Date.parse(later) + 2000,
        product => product.variants[0]?.sku, undefined, cache);
    await scan();
    assert.equal(indexes, 2);
    products.delete('removed');
    products.set('changed', make('changed', later, 'duplicate'));
    products.set('new', make('new', later, 'other'));
    reads.length = 0;
    const coverage = emptyCoverage();
    const result = await scan(coverage);
    assert.equal(indexes, 4);
    assert.equal(coverage.complete, true);
    assert.equal(coverage.reusedProductDetails, 1);
    assert.deepEqual(reads.sort(), ['approved', 'approved', 'changed', 'new']);
    assert.equal(result.get('changed')?.snapshot, 'duplicate');
    assert.equal(result.has('removed'), false);
    assert.equal(store.shopifyCatalogCache.load(shop.id).has('removed'), false);

    // The authoritative export gate bypasses stored details, including updates
    // whose timestamps cannot distinguish changes.
    products.set('stable', make('stable', version, 'new-conflict'));
    const fresh = await scanCatalog(client, shop.id, [], new Set(), emptyCoverage(), Date.now,
      product => product.variants[0]?.sku);
    assert.equal(fresh.get('stable')?.snapshot, 'new-conflict');
  } finally { store.close(); }
});
