import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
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
    await store.shopifyCatalogCache.scan(shop.id, async cache => assert.equal(cache?.get('removed', version), undefined));

    // The authoritative export gate bypasses stored details, including updates
    // whose timestamps cannot distinguish changes.
    products.set('stable', make('stable', version, 'new-conflict'));
    const fresh = await scanCatalog(client, shop.id, [], new Set(), emptyCoverage(), Date.now,
      product => product.variants[0]?.sku);
    assert.equal(fresh.get('stable')?.snapshot, 'new-conflict');
  } finally { store.close(); }
});

test('a failed cache scan rolls back and a completed scan leaves the durable journal admitted', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'tees4 cache '));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'worker.sqlite');
  const store = new Store(path);
  try {
    const receipt = await store.verifyMockupifyDurability(directory);
    const product = { id: 'fixture', updatedAt: '2026-12-13T16:00:00Z', variants: [], tags: [] } as unknown as ProductRead;
    await assert.rejects(store.shopifyCatalogCache.scan('fixture-shop', async cache => {
      cache!.put(product);
      throw Error('interrupted scan');
    }), /interrupted scan/);
    await store.shopifyCatalogCache.scan('fixture-shop', async cache => {
      assert.equal(cache!.get(product.id, product.updatedAt), undefined);
      cache!.put(product);
      cache!.verified(new Set([product.id]));
    });
    await store.shopifyCatalogCache.scan('fixture-shop', async cache => {
      assert.deepEqual(cache!.get(product.id, product.updatedAt), product);
    });
    using journal = new DatabaseSync(path, { readOnly: true });
    assert.equal(journal.prepare("SELECT 1 FROM sqlite_schema WHERE name LIKE 'shopify_catalog_detail_cache%'").get(), undefined);
    assert.deepEqual(store.mockupifyDurabilityStatus(), receipt);
  } finally {
    store.close();
  }
});
