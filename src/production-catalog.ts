import { isDeepStrictEqual } from 'node:util';
import { batchStages, withoutBatchStages } from './batch-stages.js';
import type { RunBatchStage } from './batch-stages.js';
import { mockupifyDigest } from './mockupify-writer-model.js';
import type { CatalogDetailScan, ShopifyCatalogCache } from './shopify-catalog-cache.js';
import { WorkerError } from './model.js';
import { adjustTag, readStableShopifyProduct } from './shopify-readonly.js';
import type { CatalogProduct, ProductRead, ShopifyReadContext, ShopifyReadonlyClient, ShopifyReadMetrics } from './shopify-readonly.js';

const detailConcurrency = 3;
const detailProgressIntervalMs = 15_000;
const driftSampleLimit = 10;
const maxReconciliationRounds = 2;
const maxReconciliationProducts = 50;

type DriftGroup = { count: number; sampleProductIds: string[] };

export type CatalogCoverage = {
  complete: boolean;
  initialPages: number;
  catalogProducts: number;
  inspectedProducts: number;
  verificationPages: number;
  verificationProducts: number;
  knownProductsOutsideCatalog: number;
  issue: string | null;
  reusedProductDetails?: number;
  drift?: { appeared: DriftGroup; disappeared: DriftGroup; updatedAtChanged: DriftGroup };
  reconciliation?: { rounds: number; attemptedProducts: number; verifiedProducts: number };
};

export interface ProductObservation {
  productId: string;
  digest: string | null;
  title: string | null;
  hasExactAdjustTag: boolean | null;
  lastError: string | null;
}

export type ReadProduct<T = ProductRead> = ProductObservation & { snapshot: T | null; updatedAt: string | null; observedAt: number };

export function emptyCoverage(): CatalogCoverage {
  return { complete: false, initialPages: 0, catalogProducts: 0, inspectedProducts: 0, verificationPages: 0,
    verificationProducts: 0, knownProductsOutsideCatalog: 0, issue: null };
}

function catalogDrift(initial: Map<string, string>, final: CatalogProduct[]) {
  const appeared: DriftGroup = { count: 0, sampleProductIds: [] };
  const disappeared: DriftGroup = { count: 0, sampleProductIds: [] };
  const updatedAtChanged: DriftGroup = { count: 0, sampleProductIds: [] };
  const changedIds: string[] = [];
  const record = (group: DriftGroup, id: string) => {
    changedIds.push(id);
    group.count += 1;
    if (group.sampleProductIds.length < driftSampleLimit) group.sampleProductIds.push(id);
  };
  const finalIds = new Set(final.map(product => product.id));
  for (const { id, updatedAt } of final) {
    const before = initial.get(id);
    if (before === undefined) record(appeared, id);
    else if (before !== updatedAt) record(updatedAtChanged, id);
  }
  for (const id of initial.keys()) {
    if (!finalIds.has(id)) record(disappeared, id);
  }
  return { changedIds, drift: { appeared, disappeared, updatedAtChanged } };
}

export type CatalogReader = Pick<ShopifyReadonlyClient, 'verifyShop' | 'catalog' | 'product'> &
  Partial<Pick<ShopifyReadonlyClient, 'catalogDetails'>>;

export function observeCatalog(
  shopify: CatalogReader, shopId: string, knownIds: string[], approvedIds: Set<string>, coverage: CatalogCoverage, clock: () => number,
  stage?: RunBatchStage, cache?: ShopifyCatalogCache,
) {
  return scanCatalog(shopify, shopId, knownIds, approvedIds, coverage, clock, product => product, stage, cache);
}

// Project each verified product before reading the next batch. Keep the full snapshot digest and
// indexed version even when the caller only needs a match flag or an aggregate count.
export type DetailReuse = {
  details: ReadonlyMap<string, string>;
  excluded: ReadonlySet<string>;
};

export async function scanCatalog<T>(
  shopify: CatalogReader,
  shopId: string, knownIds: string[], approvedIds: Set<string>, coverage: CatalogCoverage, clock: () => number,
  project: (product: ProductRead) => T, stage: RunBatchStage = withoutBatchStages, cache?: ShopifyCatalogCache,
  observeShop?: (identity: Awaited<ReturnType<CatalogReader['verifyShop']>>) => void, reuse?: DetailReuse,
) {
  const detailStage = stage === withoutBatchStages ? batchStages(() => {}) : stage;
  const identity = await stage('SHOPIFY_CATALOG_IDENTITY', signal => shopify.verifyShop({ signal }));
  if (identity.id !== shopId) {
    throw new WorkerError('SHOPIFY_SHOP_MISMATCH', 'The discovery connection returned a different Shopify shop.');
  }
  observeShop?.(identity);
  const scan = (details?: CatalogDetailScan) =>
    scanCatalogDetails(shopify, knownIds, approvedIds, coverage, clock, project, stage, detailStage, details, reuse);
  return cache ? cache.scan(shopId, scan) : scan();
}

async function scanCatalogDetails<T>(shopify: CatalogReader, knownIds: string[], approvedIds: Set<string>,
  coverage: CatalogCoverage, clock: () => number, project: (product: ProductRead) => T,
  stage: RunBatchStage, detailStage: RunBatchStage, cache?: CatalogDetailScan, reuse?: DetailReuse) {
  const scanStartedAt = clock();
  const initial = await stage('SHOPIFY_INITIAL_INDEX', signal => shopify.catalog((pages, count) => {
    coverage.initialPages = pages;
    coverage.catalogProducts = count;
  }, { signal }));
  let indexed = initial;
  let byId = new Map(indexed.map(product => [product.id, product.updatedAt]));
  const known = new Set(knownIds);
  coverage.knownProductsOutsideCatalog = [...known].filter(id => !byId.has(id)).length;
  const observations = new Map<string, ReadProduct<T>>();
  const saveObservation = (productId: string, initialRead: boolean, snapshot: ProductRead | null, lastError: string | null) => {
    const listed = byId.has(productId);
    if (snapshot) {
      if (snapshot.id !== productId) lastError = 'SHOPIFY_PRODUCT_MISMATCH';
      else if (!listed || snapshot.updatedAt !== byId.get(productId)) lastError = 'SHOPIFY_CATALOG_CHANGED';
      else {
        const ids = snapshot.variants.map(variant => variant.id);
        if (!ids.length || ids.includes(null) || new Set(ids).size !== ids.length) lastError = 'SHOPIFY_VARIANT_INVENTORY_INVALID';
      }
    }
    if (lastError) {
      snapshot = null;
    } else if (initialRead && listed) {
      coverage.inspectedProducts += 1;
    }
    const digest = snapshot && mockupifyDigest(snapshot);
    observations.set(productId, { productId, snapshot: snapshot && project(snapshot), updatedAt: snapshot?.updatedAt ?? null,
      lastError, observedAt: clock(), digest,
      title: snapshot?.title ?? null, hasExactAdjustTag: snapshot ? snapshot.tags.includes(adjustTag) : null });
    return snapshot?.variants.length ?? 0;
  };
  const recordRead = (id: string, initialRead: boolean, product: ProductRead | null, issue: string | null) => {
    const variants = saveObservation(id, initialRead, product, issue);
    // Avoid reusing a snapshot read during Shopify's timestamp granularity interval.
    if (product && variants && Date.parse(product.updatedAt) + 1000 <= scanStartedAt) cache?.put(product);
    else cache?.delete(id);
    return variants;
  };
  const inspect = async (productId: string, initialRead: boolean, context: ShopifyReadContext) => {
    let snapshot: ProductRead | null = null;
    let lastError: string | null = null;
    try {
      snapshot = approvedIds.has(productId)
        ? await readStableShopifyProduct(shopify, productId, context)
        : await shopify.product(productId, context);
      if (!snapshot) lastError = 'SHOPIFY_PRODUCT_CHANGED';
    } catch (error) {
      if (!(error instanceof WorkerError) || !['SHOPIFY_PRODUCT_NOT_FOUND', 'SHOPIFY_PRODUCT_CHANGED'].includes(error.code)) throw error;
      lastError = error.code;
    }
    context.signal?.throwIfAborted();
    return recordRead(productId, initialRead, snapshot, lastError);
  };
  const inspectDetails = async (productIds: string[], initialRead: boolean, signal: AbortSignal,
    report: (counts: Record<string, number>) => void) => {
    let completedReads = 0;
    let verifiedVariants = 0;
    const metrics: ShopifyReadMetrics = { requests: 0, retries: 0, throttles: 0, waitMs: 0 };
    const context = { signal, metrics };
    const progress = () => report({ products: productIds.length, completedReads, verifiedVariants, ...metrics });
    const completeRead = (variants: number) => {
      completedReads += 1;
      verifiedVariants += variants;
      if (completedReads % 250 === 0) progress();
    };
    progress();
    const ticker = setInterval(progress, detailProgressIntervalMs).unref();
    const stopProgress = () => clearInterval(ticker);
    signal.addEventListener('abort', stopProgress, { once: true });
    try {
      let individualIds = productIds;
      if (shopify.catalogDetails) {
        // Preserve independent stable reads for approved bindings and direct lookups for IDs outside the index.
        const needsIndividualRead = (id: string) => approvedIds.has(id) || !byId.has(id);
        individualIds = productIds.filter(needsIndividualRead);
        for await (const { id, snapshot, issue } of shopify.catalogDetails(productIds.filter(id => !needsIndividualRead(id)), context)) {
          signal.throwIfAborted();
          completeRead(recordRead(id, initialRead, snapshot, issue ?? (snapshot ? null : 'SHOPIFY_PRODUCT_CHANGED')));
        }
      }
      let nextProduct = 0;
      let stopped = false;
      const readDetails = async () => {
        try {
          while (!stopped && !signal.aborted && nextProduct < individualIds.length) {
            completeRead(await inspect(individualIds[nextProduct++]!, initialRead, context));
          }
        } catch (error) {
          stopped = true;
          throw error;
        }
      };
      // Drain in-flight reads before starting the verification index.
      const readers = await Promise.allSettled(Array.from({ length: detailConcurrency }, readDetails));
      for (const result of readers) {
        if (result.status === 'rejected') throw result.reason;
      }
      signal.throwIfAborted();
      if (completedReads !== productIds.length) throw new WorkerError('SHOPIFY_CATALOG_CHANGED', 'Shopify catalog detail reads were incomplete.');
    } finally {
      signal.removeEventListener('abort', stopProgress);
      stopProgress();
      progress();
    }
  };
  const verifyIndex = (signal: AbortSignal) => {
    coverage.verificationPages = 0;
    coverage.verificationProducts = 0;
    return shopify.catalog((pages, count) => {
      coverage.verificationPages = pages;
      coverage.verificationProducts = count;
    }, { signal });
  };
  const needsDetails = [...new Set([...byId.keys(), ...known])].filter(id => {
    const updatedAt = byId.get(id);
    if (updatedAt === undefined || approvedIds.has(id)) return true;
    const product = cache?.get(id, updatedAt);
    if (!product || (reuse && (reuse.excluded.has(id) || reuse.details.get(id) !== mockupifyDigest(product)))) return true;
    if (!saveObservation(id, true, product, null)) return true;
    coverage.reusedProductDetails = (coverage.reusedProductDetails ?? 0) + 1;
    return false;
  });
  await detailStage('SHOPIFY_PRODUCT_DETAILS', (signal, progress) => inspectDetails(needsDetails, true, signal, progress));
  let verified = await stage('SHOPIFY_VERIFICATION_INDEX', verifyIndex);
  while (!isDeepStrictEqual(indexed, verified)) {
    const { changedIds, drift } = catalogDrift(byId, verified);
    coverage.drift ??= drift;
    const progress = coverage.reconciliation ??= { rounds: 0, attemptedProducts: 0, verifiedProducts: 0 };
    if (!changedIds.length || progress.rounds >= maxReconciliationRounds ||
        progress.attemptedProducts + changedIds.length > maxReconciliationProducts) {
      throw new WorkerError('SHOPIFY_CATALOG_CHANGED', 'Shopify catalog changes exceeded the reconciliation budget.');
    }
    // Only membership or version drift is reconcilable. Contradictory identity or variant inventory stays a failure.
    for (const id of changedIds) {
      const issue = observations.get(id)?.lastError;
      if (issue === 'SHOPIFY_PRODUCT_MISMATCH' || issue === 'SHOPIFY_VARIANT_INVENTORY_INVALID') {
        throw new WorkerError(issue, 'Shopify returned conflicting product or variant identities.');
      }
    }
    progress.rounds += 1;
    progress.attemptedProducts += changedIds.length;
    indexed = verified;
    byId = new Map(indexed.map(product => [product.id, product.updatedAt]));
    await detailStage('SHOPIFY_RECONCILIATION_DETAILS', (signal, report) => inspectDetails(changedIds, false, signal, report));
    verified = await stage('SHOPIFY_VERIFICATION_INDEX', verifyIndex);
  }

  let verifiedProducts = 0;
  for (const [id, observation] of observations) {
    if (byId.has(id)) {
      if (observation.updatedAt === byId.get(id)) verifiedProducts += 1;
      else coverage.issue ??= observation.lastError ?? 'SHOPIFY_CATALOG_CHANGED';
    } else if (observation.lastError !== 'SHOPIFY_PRODUCT_NOT_FOUND') {
      coverage.issue ??= observation.lastError ?? 'SHOPIFY_CATALOG_CHANGED';
    }
  }
  if (coverage.reconciliation) coverage.reconciliation.verifiedProducts = verifiedProducts;
  coverage.knownProductsOutsideCatalog = [...known].filter(id => !byId.has(id)).length;
  const products = new Map<string, ReadProduct<T>>();
  for (const id of new Set([...byId.keys(), ...known])) {
    products.set(id, observations.get(id)!);
  }
  if (coverage.reconciliation && coverage.issue) {
    throw new WorkerError('SHOPIFY_CATALOG_CHANGED', 'Shopify catalog details still conflict after reconciliation.');
  }
  coverage.complete = coverage.issue === null && verifiedProducts === indexed.length;
  if (coverage.complete) cache?.verified(new Set(byId.keys()));
  return products;
}
