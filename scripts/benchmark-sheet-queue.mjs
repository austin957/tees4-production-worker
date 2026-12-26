import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { ProductionQueue } from '../dist/src/production-queue.js';
import { discoverProduction } from '../dist/src/production-discovery.js';
import { candidateSkuSet, selectSheetQueue, verifyCandidateSkuOwners } from '../dist/src/production-sheet-queue.js';
import { eligiblePipelineRow } from '../dist/src/production-pipeline.js';

const productCount = 4267;
const variantCount = 415973;
const index = Array.from({ length: productCount }, (_, n) => ({
  id: 'gid://shopify/Product/' + (n + 1), updatedAt: '2026-11-01T22:00:00Z',
}));
const variants = n => 97 + Number(n <= variantCount - 97 * productCount);
const rows = Array.from({ length: 403 }, (_, n) => ({
  sourceRow: n + 12, productSku: `${100000 + n}-202`, artworkSku: String(100000 + n),
  title: 'Queued artwork ' + n, sheetArtworkName: 'Queued file ' + n, description: 'Fixture description',
  vendor: 'Fixture artist', garment: 'Fixture shirt', rawColors: 'Blue', completion: n < 50 ? 'Yes' : null, tags: null,
}));
const registry = { bindings: [], exports: [], dispatches: [] };
const policy = { creationWindow: true, templates: [{ id: 10679, garment: 'Fixture shirt' }] };
const shop = { id: 'gid://shopify/Shop/88', domain: 'fixture.myshopify.com', scopes: ['read_products'], apiVersion: '2026-10' };
const { searched } = candidateSkuSet(rows[50].productSku,
  ['Blue', 'Green', 'Red', 'Black'].flatMap(Color => ['S', 'M', 'L', 'XL', '2XL'].map(Size => ({ Color, Size }))));

function transport() {
  const counts = { identity: 0, index: 0, detail: 0, exactSearch: 0, variants: 0 };
  const readProduct = id => {
    const n = Number(id.split('/').pop());
    const length = variants(n);
    counts.variants += length;
    return { ...index[n - 1], title: 'Existing product ' + n, handle: 'existing-' + n, productType: 'Existing garment',
      vendor: 'Fixture vendor', status: 'ACTIVE', tags: [], options: [], variants: Array.from({ length }, (_, i) => ({
        id: 'gid://shopify/ProductVariant/' + ((n - 1) * 100 + i + 1),
        sku: `CATALOG-${n}-${i}`, selectedOptions: [],
      })) };
  };
  const shopify = {
    async verifyShop() { counts.identity++; await delay(1); return shop; },
    async catalog(progress) {
      const pages = Math.ceil(productCount / 100);
      for (let page = 1; page <= pages; page++) {
        counts.index++;
        await delay(1);
        progress(page, Math.min(page * 100, productCount));
      }
      return index;
    },
    async *catalogDetails(ids) {
      for (let offset = 0; offset < ids.length; offset += 10) {
        counts.detail++;
        await delay(1);
        for (const id of ids.slice(offset, offset + 10)) yield { id, snapshot: readProduct(id), issue: null };
      }
    },
    async product(id) { counts.detail++; await delay(1); return readProduct(id); },
    async exactSkuOwners(skus) {
      for (let offset = 0; offset < skus.length; offset += 20) {
        counts.exactSearch++;
        await delay(1);
      }
      assert.deepEqual(skus, searched);
      return [];
    },
  };
  return { counts, shopify };
}

for (let run = 1; run <= 3; run++) {
  const directory = mkdtempSync(join(tmpdir(), 'tees4-sheet-benchmark-'));
  let queue;
  try {
    queue = new ProductionQueue(join(directory, 'discovery.sqlite'));
    const baseline = transport();
    let start = performance.now();
    const scan = await discoverProduction(queue, { shopId: shop.id, shopify: baseline.shopify,
      readSource: async () => rows, readRegistry: () => registry });
    const existing = scan.items.flatMap(item => eligiblePipelineRow(item) ?? []).sort((a, b) => a.row - b.row);
    assert.equal(existing[0]?.productSku, rows[50].productSku);
    assert.equal(baseline.counts.variants, variantCount);
    const fullCatalogMs = performance.now() - start;

    const candidate = transport();
    start = performance.now();
    const chosen = selectSheetQueue(rows, queue.snapshot().items, keys => queue.readSourceObservations(keys), registry, policy, new Map());
    assert.equal(chosen.ordered[0]?.productSku, existing[0]?.productSku);
    const selectionMs = performance.now() - start;
    const owners = await verifyCandidateSkuOwners(candidate.shopify, shop, searched);
    assert.equal(owners.length, 0);
    const selectionAndExactSearchMs = performance.now() - start;
    console.log(JSON.stringify({ run, rows: rows.length, products: productCount, variants: variantCount, fullCatalogMs,
      selectionMs, selectionAndExactSearchMs, baseline: baseline.counts, candidate: candidate.counts }));
  } finally {
    queue?.close();
    rmSync(directory, { recursive: true, force: true });
  }
}
