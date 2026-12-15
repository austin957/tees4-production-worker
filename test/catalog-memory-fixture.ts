import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { discoverProduction } from '../src/production-discovery.js';
import { ProductionQueue } from '../src/production-queue.js';
import { Store } from '../src/store.js';
import { emptyCoverage, observeCatalog, scanCatalog } from '../src/production-catalog.js';
import type { ProductRead } from '../src/shopify-readonly.js';

const shop = { id: 'gid://shopify/Shop/1', domain: 'fixture.myshopify.com', scopes: ['read_products'], apiVersion: '2026-10' };
const updatedAt = '2026-12-02T12:00:00Z';
const index = Array.from({ length: 4147 }, (_, n) => ({ id: `gid://shopify/Product/${n + 1}`, updatedAt }));
const buildProduct = (id: string): ProductRead => {
  const number = Number(id.split('/').at(-1));
  const variants = Array.from({ length: number <= 1355 ? 99 : 98 }, (_, i) => ({
    id: `gid://shopify/ProductVariant/${number * 1000 + i}`, sku: `fixture-${number}-color-${i}-Large`,
    selectedOptions: [{ name: 'Color', value: `Fixture color ${i}` }, { name: 'Size', value: 'Large' }],
  }));
  return { id, title: `Fixture ${number}`, handle: `fixture-${number}`, status: 'ACTIVE', vendor: 'Fixture',
    productType: 'Shirt', publishedAt: null, tags: [], createdAt: updatedAt, updatedAt, options: [], variants };
};
const shopify = {
  async verifyShop() { return shop; },
  async catalog() { return index; },
  async product(id: string) { return buildProduct(id); },
  async *catalogDetails(ids: string[]) {
    for (const id of ids) yield { id, snapshot: buildProduct(id) };
  },
};

const knownIds: string[] = [];
const args = [shopify, shop.id, knownIds, new Set<string>(), emptyCoverage(), Date.now] as const;
const started = performance.now();
if (process.argv[2] === 'production') {
  const directory = mkdtempSync(join(tmpdir(), 'tees4 catalog scale '));
  const store = new Store(join(directory, 'worker.sqlite'));
  const queue = new ProductionQueue(join(directory, 'queue.sqlite'));
  try {
    const evidence = { shopId: shop.id, shopify, readSource: async () => [],
      readRegistry: () => ({ bindings: [], exports: [], dispatches: [] }), catalogCache: store.shopifyCatalogCache };
    const first = await discoverProduction(queue, evidence);
    const second = await discoverProduction(queue, evidence);
    const { heapUsed, rss } = process.memoryUsage();
    console.log(JSON.stringify({ first: first.coverage, second: second.coverage, status: second.scan?.status,
      heapUsed, rss, peakRss: process.resourceUsage().maxRSS * 1024 }));
  } finally {
    queue.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
} else {
  const result = process.argv[2] === 'retained' ? await observeCatalog(...args) :
    await scanCatalog<number>(...args, product => product.variants.length);
  const digest = createHash('sha256');
  let variants = 0;
  for (const product of result.values()) {
    digest.update(product.digest!);
    variants += typeof product.snapshot === 'number' ? product.snapshot : product.snapshot!.variants.length;
  }
  const { heapUsed } = process.memoryUsage();
  console.log(JSON.stringify({ complete: args[4].complete, products: result.size, variants, digest: digest.digest('hex'),
    elapsedMs: Math.round(performance.now() - started), heapUsed, peakRss: process.resourceUsage().maxRSS * 1024 }));
}
