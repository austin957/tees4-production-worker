import { isDeepStrictEqual } from 'node:util';
import { mockupifyDigest } from './mockupify-writer-model.js';
import { WorkerError } from './model.js';
import { adjustTag, readStableShopifyProduct } from './shopify-readonly.js';
import type { CatalogProduct, ProductRead, ShopifyReadonlyClient } from './shopify-readonly.js';

const detailConcurrency = 3;
const driftSampleLimit = 10;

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
  drift?: { appeared: DriftGroup; disappeared: DriftGroup; updatedAtChanged: DriftGroup };
};

export interface ProductObservation {
  productId: string;
  digest: string | null;
  title: string | null;
  hasExactAdjustTag: boolean | null;
  lastError: string | null;
}

export type ReadProduct = ProductObservation & { snapshot: ProductRead | null; observedAt: number };

export function emptyCoverage(): CatalogCoverage {
  return { complete: false, initialPages: 0, catalogProducts: 0, inspectedProducts: 0, verificationPages: 0,
    verificationProducts: 0, knownProductsOutsideCatalog: 0, issue: null };
}

function catalogDrift(initial: Map<string, string>, final: CatalogProduct[]) {
  const appeared: DriftGroup = { count: 0, sampleProductIds: [] };
  const disappeared: DriftGroup = { count: 0, sampleProductIds: [] };
  const updatedAtChanged: DriftGroup = { count: 0, sampleProductIds: [] };
  const record = (group: DriftGroup, id: string) => {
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
  return { appeared, disappeared, updatedAtChanged };
}

export async function observeCatalog(
  shopify: Pick<ShopifyReadonlyClient, 'verifyShop' | 'catalog' | 'product'>,
  shopId: string, knownIds: string[], approvedIds: Set<string>, coverage: CatalogCoverage, clock: () => number,
) {
  if ((await shopify.verifyShop()).id !== shopId) {
    throw new WorkerError('SHOPIFY_SHOP_MISMATCH', 'The discovery connection returned a different Shopify shop.');
  }
  const initial = await shopify.catalog((pages, count) => {
    coverage.initialPages = pages;
    coverage.catalogProducts = count;
  });
  const byId = new Map(initial.map(product => [product.id, product.updatedAt]));
  const productIds = [...new Set([...byId.keys(), ...knownIds])];
  const observations = new Map<string, ReadProduct>();
  const inspect = async (productId: string) => {
    const listed = byId.has(productId);
    if (!listed) coverage.knownProductsOutsideCatalog += 1;
    let snapshot: ProductRead | null = null;
    let lastError: string | null = null;
    try {
      snapshot = approvedIds.has(productId)
        ? await readStableShopifyProduct(shopify, productId)
        : await shopify.product(productId);
      if (!snapshot) lastError = 'SHOPIFY_PRODUCT_CHANGED';
      else if (snapshot.id !== productId) lastError = 'SHOPIFY_PRODUCT_MISMATCH';
      else if (!listed || snapshot.updatedAt !== byId.get(productId)) lastError = 'SHOPIFY_CATALOG_CHANGED';
      else {
        const ids = snapshot.variants.map(variant => variant.id);
        if (!ids.length || ids.includes(null) || new Set(ids).size !== ids.length) lastError = 'SHOPIFY_VARIANT_INVENTORY_INVALID';
      }
    } catch (error) {
      if (!(error instanceof WorkerError) || !['SHOPIFY_PRODUCT_NOT_FOUND', 'SHOPIFY_PRODUCT_CHANGED'].includes(error.code)) throw error;
      lastError = error.code;
    }
    if (lastError) {
      snapshot = null;
    } else if (listed) {
      coverage.inspectedProducts += 1;
    }
    observations.set(productId, { productId, snapshot, lastError, observedAt: clock(), digest: snapshot && mockupifyDigest(snapshot),
      title: snapshot?.title ?? null, hasExactAdjustTag: snapshot ? snapshot.tags.includes(adjustTag) : null });
  };
  let nextProduct = 0;
  let stopped = false;
  const readDetails = async () => {
    try {
      while (!stopped && nextProduct < productIds.length) {
        await inspect(productIds[nextProduct++]!);
      }
    } catch (error) {
      stopped = true;
      throw error;
    }
  };
  // Drain in-flight reads before returning a failure or starting the verification index.
  const readers = await Promise.allSettled(Array.from({ length: detailConcurrency }, readDetails));
  for (const result of readers) {
    if (result.status === 'rejected') throw result.reason;
  }
  const products = new Map<string, ReadProduct>();
  for (const id of productIds) {
    const observation = observations.get(id)!;
    if (observation.lastError && (byId.has(id) || observation.lastError !== 'SHOPIFY_PRODUCT_NOT_FOUND')) {
      coverage.issue ??= observation.lastError;
    }
    products.set(id, observation);
  }
  const final = await shopify.catalog((pages, count) => {
    coverage.verificationPages = pages;
    coverage.verificationProducts = count;
  });
  if (!isDeepStrictEqual(initial, final)) {
    coverage.drift = catalogDrift(byId, final);
    throw new WorkerError('SHOPIFY_CATALOG_CHANGED', 'Shopify catalog IDs or timestamps changed during discovery.');
  }
  coverage.complete = coverage.issue === null && coverage.inspectedProducts === initial.length;
  return products;
}
