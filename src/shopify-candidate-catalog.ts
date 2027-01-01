import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import type { RunBatchStage } from './batch-stages.js';
import type { SupervisedSourceRow } from './mockupify-writer-model.js';
import { mockupifyDigest } from './mockupify-writer-model.js';
import { WorkerError } from './model.js';
import { emptyCoverage, scanCatalog, type CatalogReader } from './production-catalog.js';
import type { CatalogCoverage, ReadProduct } from './production-catalog.js';
import { normalizeProductIdentity as normalize, productIdentitySlug as slug } from './production-matching.js';
import { readStableShopifyProduct } from './shopify-readonly.js';
import type { CatalogProduct, ProductRead, ShopifyReadContext, ShopifyReadonlyClient } from './shopify-readonly.js';

const applicationId = 0x54344349;
export const candidateCatalogMaxAgeMs = 24 * 60 * 60_000;
export const versionOverlapMs = 2_000;
const detailBatchSize = 60;
const maxProductReads = 4 * detailBatchSize;
const key = (...parts: string[]) => JSON.stringify(parts);
const normalizedSet = (values: string[]) => JSON.stringify([...new Set(values.map(normalize).filter(Boolean))].sort());

function metadataKeys(title: string | null, handle: string | null, garment: string | null, colors: string[], vendor: string | null, tags: string[]) {
  const keys = [];
  if (normalize(title)) keys.push(key('title', normalize(title)));
  if (slug(handle)) keys.push(key('handle', slug(handle)));
  const garmentName = normalize(garment);
  if (garmentName && colors.some(color => normalize(color))) {
    const colorSet = normalizedSet(colors);
    if (vendor?.trim()) keys.push(key('garment-vendor', garmentName, colorSet, normalize(vendor)));
    for (const tag of tags.map(normalize).filter(tag => tag && tag !== 'adjust')) keys.push(key('garment-tag', garmentName, colorSet, tag));
  }
  return keys;
}

type Projection = CatalogProduct & { keys: string[] };

export function projectCandidateIdentity(product: ProductRead): Projection {
  const options = product.options.filter(option => ['color', 'colour'].includes(normalize(option.name)));
  const keys = new Set(metadataKeys(product.title, product.handle, product.productType,
    options.length === 1 ? options[0]!.values : [], product.vendor, product.tags.filter(tag => tag !== 'adjust')));
  for (const tag of product.tags) if (tag !== 'adjust') keys.add(key('artwork-tag', tag));
  // Preserve nulls, empty strings, temporary and unexpected values without normalizing ownership.
  keys.add(key('inventory', JSON.stringify(product.variants.map(v => [v.id, v.sku]))));
  keys.add('detail:' + mockupifyDigest(product));
  for (const { sku } of product.variants) {
    if (!sku) continue;
    keys.add(key('sku', sku));
    for (let index = sku.indexOf('-'); index !== -1; index = sku.indexOf('-', index + 1)) {
      if (index) keys.add(key('sku', sku.slice(0, index)));
    }
  }
  return { id: product.id, updatedAt: product.updatedAt, keys: [...keys] };
}

export function candidateIdentityKeys(rows: SupervisedSourceRow[], ids: string[]) {
  const skuPrefixes = [...new Set([...ids, ...rows.flatMap(row => row.artworkSku ? [row.artworkSku] : [])])];
  const keys = [...new Set([...skuPrefixes.map(id => key('sku', id)), ...rows.flatMap(row => [
    ...metadataKeys(row.title, row.title, row.garment, row.rawColors?.split(',') ?? [], row.vendor, row.tags?.split(',') ?? []),
    ...(row.artworkSku ? [key('artwork-tag', row.artworkSku)] : []),
  ])])];
  return { keys, skuPrefixes };
}

type Snapshot = { shopId: string; startedAt: number; finishedAt: number; index: CatalogProduct[]; hits: string[]; details: Map<string, string> };
function seal(shopId: string, start: number, end: number, product: CatalogProduct, keys: string[]) {
  return 'seal:' + mockupifyDigest([shopId, start, end, product.id, product.updatedAt, [...keys].sort()]);
}

const schema = `
  CREATE TABLE identity_snapshot (singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    shop_id TEXT NOT NULL, started_at INTEGER NOT NULL, finished_at INTEGER NOT NULL, product_count INTEGER NOT NULL) STRICT;
  CREATE TABLE identity_products (id TEXT PRIMARY KEY, updated_at TEXT NOT NULL) STRICT;
  CREATE TABLE identity_keys (key TEXT NOT NULL, id TEXT NOT NULL REFERENCES identity_products(id), PRIMARY KEY (key, id)) WITHOUT ROWID, STRICT;
`;

export class CandidateIdentityCatalog {
  private readonly db: DatabaseSync;
  private checked: { version: number; details: Map<string, string> } | undefined;

  constructor(path: string) {
    this.db = new DatabaseSync(path, { timeout: 5000 });
    try {
      this.db.exec('PRAGMA foreign_keys = ON; BEGIN IMMEDIATE');
      const app = this.db.prepare('PRAGMA application_id').get()?.application_id;
      const version = this.db.prepare('PRAGMA user_version').get()?.user_version;
      if (app === 0 && version === 0 && !this.db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) {
        this.db.exec(`${schema} PRAGMA application_id = ${applicationId}; PRAGMA user_version = 1;`);
      } else if (app !== applicationId || version !== 1) {
        throw new WorkerError('SHOPIFY_IDENTITY_PROJECTION_INVALID', 'Use an isolated Shopify identity projection database.');
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  revision() {
    return [this.db.prepare('PRAGMA data_version').get()?.data_version,
      this.db.prepare('SELECT total_changes() AS n').get()?.n];
  }

  replace(shopId: string, startedAt: number, finishedAt: number, products: Projection[], coverage: CatalogCoverage, expected?: ReturnType<CandidateIdentityCatalog['revision']>) {
    if (!coverage.complete || coverage.verificationProducts !== products.length || finishedAt < startedAt ||
        new Set(products.map(product => product.id)).size !== products.length) {
      throw new WorkerError('SHOPIFY_IDENTITY_PROJECTION_INCOMPLETE', 'Require complete catalog reconciliation to publish the identity projection.');
    }
    this.checked = undefined;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (expected && !isDeepStrictEqual(expected, this.revision())) {
        throw new WorkerError('SHOPIFY_CANDIDATE_CHANGED', 'Identity projection changed during the catalog refresh.');
      }
      this.db.exec('DELETE FROM identity_keys; DELETE FROM identity_products; DELETE FROM identity_snapshot');
      const productStatement = this.db.prepare('INSERT INTO identity_products VALUES (?, ?)');
      const keyStatement = this.db.prepare('INSERT INTO identity_keys VALUES (?, ?)');
      for (const product of products) {
        productStatement.run(product.id, product.updatedAt);
        keyStatement.run(seal(shopId, startedAt, finishedAt, product, product.keys), product.id);
        for (const value of product.keys) keyStatement.run(value, product.id);
      }
      this.db.prepare('INSERT INTO identity_snapshot VALUES (1, ?, ?, ?, ?)').run(shopId, startedAt, finishedAt, products.length);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  snapshot(shopId: string, now: number, keys: string[]): Snapshot | undefined {
    this.db.exec('BEGIN');
    try {
      const saved = this.db.prepare('SELECT * FROM identity_snapshot WHERE singleton = 1').get();
      if (!saved || saved.shop_id !== shopId || typeof saved.started_at !== 'number' || typeof saved.finished_at !== 'number' ||
          saved.started_at > saved.finished_at || saved.finished_at > now || now - saved.started_at >= candidateCatalogMaxAgeMs) return;
      const index = this.db.prepare('SELECT id, updated_at FROM identity_products ORDER BY LENGTH(id), id').all()
        .map(row => ({ id: String(row.id), updatedAt: String(row.updated_at) }));
      if (index.length !== saved.product_count) return;
      // A product count cannot detect a missing title, blank variant or SKU key.
      // Older unsealed snapshots force a complete scan without a schema migration.
      // External commits change data_version. Our sole local writer clears checked before BEGIN.
      const version = this.db.prepare('PRAGMA data_version').get()?.data_version;
      if (typeof version !== 'number') return;
      if (this.checked?.version !== version) {
        const details = new Map<string, string>();
        const groups = new Map<string, string[]>();
        for (const row of this.db.prepare('SELECT id, key FROM identity_keys').iterate()) {
          const id = String(row.id);
          if (!groups.has(id)) groups.set(id, []);
          groups.get(id)!.push(String(row.key));
        }
        if (groups.size !== index.length) return;
        for (const product of index) {
          const values = groups.get(product.id);
          if (!values) return;
          const body = values.filter(v => !v.startsWith('seal:'));
          const digest = body.find(v => v.startsWith('detail:'));
          if (!digest || body.length + 1 !== values.length ||
              !values.includes(seal(shopId, saved.started_at, saved.finished_at, product, body))) return;
          details.set(product.id, digest.slice(7));
        }
        this.checked = { version, details };
      }
      const details = new Map(this.checked.details);
      const lookup = this.db.prepare('SELECT id FROM identity_keys WHERE key = ?');
      const hits = [...new Set(keys.flatMap(value => lookup.all(value).map(row => String(row.id))))];
      return { shopId, index, hits, details, startedAt: saved.started_at, finishedAt: saved.finished_at };
    } finally {
      this.db.exec('COMMIT');
    }
  }

  close() { this.db.close(); }
}

export type CandidateCatalogReader = Pick<ShopifyReadonlyClient,
  'verifyShop' | 'catalog' | 'product' | 'changedVariantOwners' | 'variantSkuPrefixOwners'> & Partial<Pick<ShopifyReadonlyClient, 'catalogDetails'>>;
export type ScopedIdentityCatalog = { catalog: CandidateIdentityCatalog; shopify: CandidateCatalogReader };

// Two complete independent reads, preserving the single-product stability contract.
async function stableBatch(reader: CandidateCatalogReader, ids: string[], context: ShopifyReadContext) {
  const batch = reader.catalogDetails;
  if (!batch || ids.length < 2) return;
  const read = async () => {
    const rows = new Map<string, ProductRead>();
    for (let offset = 0; offset < ids.length; offset += detailBatchSize) {
      context.signal?.throwIfAborted();
      const part = ids.slice(offset, offset + detailBatchSize);
      for await (const { id, snapshot, issue } of batch.call(reader, part, context)) {
        if (issue || !snapshot || id !== part[rows.size - offset] || snapshot.id !== id) {
          throw new WorkerError('SHOPIFY_CANDIDATE_CHANGED', 'Require exact candidate detail batch membership.');
        }
        rows.set(id, snapshot);
      }
      if (rows.size !== offset + part.length) throw new WorkerError('SHOPIFY_CANDIDATE_CHANGED', 'Incomplete candidate detail batch.');
    }
    if (rows.size !== ids.length) throw new WorkerError('SHOPIFY_CANDIDATE_CHANGED', 'Incomplete candidate detail batch.');
    return rows;
  };
  const first = await read();
  const second = await read();
  if (!isDeepStrictEqual(first, second)) throw new WorkerError('SHOPIFY_CANDIDATE_CHANGED', 'Candidate detail batch changed.');
  return second;
}

export async function scanCandidateIdentity<T>(catalog: CandidateIdentityCatalog, shopify: CandidateCatalogReader,
  shopId: string, { keys, skuPrefixes }: ReturnType<typeof candidateIdentityKeys>, clock: () => number, stage: RunBatchStage,
  project: (product: ProductRead) => T,
  journalProductIds: readonly string[] = []) {
  const snapshot = catalog.snapshot(shopId, clock(), keys);
  if (!snapshot) return;
  const coverage = emptyCoverage();
  const metrics = { requests: 0, retries: 0, throttles: 0, waitMs: 0 };
  const known = new Map(snapshot.index.map(product => [product.id, product.updatedAt]));
  const identity = await stage('CANDIDATE_CATALOG_SHOP', signal => shopify.verifyShop({ signal, metrics }));
  if (identity.id !== shopId) throw new WorkerError('SHOPIFY_SHOP_MISMATCH', 'The identity projection belongs to another shop.');
  const readIndex = (label: string) => stage(label, signal => shopify.catalog((pages, count) => {
    if (label === 'CANDIDATE_CATALOG_INITIAL_INDEX') {
      coverage.initialPages = pages;
      coverage.catalogProducts = count;
    } else {
      coverage.verificationPages = pages;
      coverage.verificationProducts = count;
    }
  }, { signal, metrics }));
  const since = Math.max(0, snapshot.startedAt - versionOverlapMs);
  const readChanges = async () => {
    try {
      return await stage('CANDIDATE_CATALOG_VARIANT_CHANGES', signal => shopify.changedVariantOwners(since, { signal, metrics }));
    } catch (error) {
      // Discard the entire projection. Both callers require an uncached scan on undefined.
      if (error instanceof WorkerError && error.code === 'SHOPIFY_PAGINATION') return;
      throw error;
    }
  };
  if (skuPrefixes.some(prefix => !/^[A-Za-z0-9_-]+$/u.test(prefix))) return;
  const readSkuPrefixes = () => stage('CANDIDATE_CATALOG_SKU_PREFIXES', signal => shopify.variantSkuPrefixOwners(skuPrefixes, { signal, metrics }));
  const initial = await readIndex('CANDIDATE_CATALOG_INITIAL_INDEX');
  const versions = new Map(initial.map(product => [product.id, product.updatedAt]));
  const changes = await readChanges();
  if (!changes) return;
  const skuOwners = await readSkuPrefixes();
  const ids = new Set([...snapshot.hits, ...journalProductIds,
    ...initial.filter(product => known.get(product.id) !== product.updatedAt).map(product => product.id),
    ...changes.map(change => change.productId), ...skuOwners.map(owner => owner.productId)]);
  // A disappeared projected hit or journal binding remains ambiguous until a full reconciliation.
  if ([...ids].some(id => !versions.has(id)) || ids.size > (shopify.catalogDetails ? maxProductReads : detailBatchSize)) return;
  const products = new Map<string, ReadProduct<T>>();
  await stage('CANDIDATE_CATALOG_AUTHORITATIVE_DETAILS', async (signal, report) => {
    const prior = metrics.requests;
    const batch = await stableBatch(shopify, [...ids], { signal, metrics });
    for (const id of ids) {
      const product = batch ? batch.get(id) : await readStableShopifyProduct(shopify, id, { signal, metrics });
      if (!product || product.id !== id || product.updatedAt !== versions.get(id) || !product.variants.length ||
          product.variants.some(variant => !variant.id) || new Set(product.variants.map(variant => variant.id)).size !== product.variants.length ||
          skuOwners.some(owner => owner.productId === id && !product.variants.some(variant =>
            variant.id === owner.variantId && variant.sku === owner.sku))) {
        throw new WorkerError('SHOPIFY_CANDIDATE_CHANGED', 'Require a stable authoritative read for every related or changed product.');
      }
      products.set(id, { productId: id, updatedAt: product.updatedAt, digest: mockupifyDigest(product), title: product.title,
        hasExactAdjustTag: product.tags.includes('adjust'), lastError: null, observedAt: clock(), snapshot: project(product) });
    }
    report({ products: products.size, detailRequests: metrics.requests - prior });
  });
  const verified = await readIndex('CANDIDATE_CATALOG_FINAL_INDEX');
  const latestChanges = await readChanges();
  if (!latestChanges) return;
  const latestSkuOwners = await readSkuPrefixes();
  const latestIdentity = await stage('CANDIDATE_CATALOG_SHOP', async (signal, report) => {
    const current = await shopify.verifyShop({ signal, metrics });
    report({ ...metrics, products: products.size });
    return current;
  });
  if (!isDeepStrictEqual(verified, initial) || !isDeepStrictEqual(latestChanges, changes) || !isDeepStrictEqual(latestSkuOwners, skuOwners) ||
      latestIdentity.id !== identity.id || latestIdentity.domain !== identity.domain ||
      !isDeepStrictEqual(catalog.snapshot(shopId, clock(), keys), snapshot)) {
    throw new WorkerError('SHOPIFY_CANDIDATE_CHANGED', 'The Shopify catalog or maintenance projection changed during verification.');
  }
  coverage.inspectedProducts = products.size;
  coverage.complete = true;
  return { coverage, products, projectionDigest: mockupifyDigest([snapshot.shopId, snapshot.startedAt, snapshot.finishedAt, snapshot.index]) };
}


// A complete uncached fallback is also a discovery pass for the identity sidecar.
// Use the scan start as the delta anchor. Never publish partial or intermediate drift reads.
export async function scanWithIdentityRefresh<T>(reader: CatalogReader, shopId: string, clock: () => number,
  inspect: (product: ProductRead) => T, stage: RunBatchStage, catalog?: CandidateIdentityCatalog,
  cache?: import('./shopify-catalog-cache.js').ShopifyCatalogCache) {
  const coverage = emptyCoverage();
  const revision = catalog?.revision();
  const startedAt = clock();
  const projections = new Map<string, Projection>();
  const products = await scanCatalog(reader, shopId, [], new Set(), coverage, clock, product => {
    if (catalog) projections.set(product.id, projectCandidateIdentity(product));
    return inspect(product);
  }, stage, catalog ? undefined : cache);
  if (catalog && coverage.complete) {
    const final = [...products.keys()].map(id => projections.get(id)!);
    const shop = await stage('SHOPIFY_REFRESH_IDENTITY', signal => reader.verifyShop({ signal }));
    if (shop.id !== shopId) throw new WorkerError('SHOPIFY_SHOP_MISMATCH', 'Shop changed during catalog refresh.');
    catalog.replace(shopId, startedAt, clock(), final, coverage, revision);
  }
  return { products, coverage };
}
