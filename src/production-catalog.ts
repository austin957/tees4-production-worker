import { isDeepStrictEqual } from 'node:util';
import { withoutBatchStages } from './batch-stages.js';
import type { RunBatchStage } from './batch-stages.js';
import { mockupifyDigest } from './mockupify-writer-model.js';
import { WorkerError } from './model.js';
import { adjustTag, readStableShopifyProduct } from './shopify-readonly.js';
import type { CatalogProduct, ProductRead, ShopifyReadonlyClient } from './shopify-readonly.js';

const detailConcurrency = 3;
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

export type ReadProduct = ProductObservation & { snapshot: ProductRead | null; observedAt: number };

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

export async function observeCatalog(
  shopify: Pick<ShopifyReadonlyClient, 'verifyShop' | 'catalog' | 'product'>,
  shopId: string, knownIds: string[], approvedIds: Set<string>, coverage: CatalogCoverage, clock: () => number,
  stage: RunBatchStage = withoutBatchStages,
) {
  if ((await stage('SHOPIFY_CATALOG_IDENTITY', () => shopify.verifyShop())).id !== shopId) {
    throw new WorkerError('SHOPIFY_SHOP_MISMATCH', 'The discovery connection returned a different Shopify shop.');
  }
  const initial = await stage('SHOPIFY_INITIAL_INDEX', () => shopify.catalog((pages, count) => {
    coverage.initialPages = pages;
    coverage.catalogProducts = count;
  }));
  let indexed = initial;
  let byId = new Map(indexed.map(product => [product.id, product.updatedAt]));
  const known = new Set(knownIds);
  const observations = new Map<string, ReadProduct>();
  const inspect = async (productId: string, initialRead: boolean) => {
    const listed = byId.has(productId);
    if (initialRead && !listed) coverage.knownProductsOutsideCatalog += 1;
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
    } else if (initialRead && listed) {
      coverage.inspectedProducts += 1;
    }
    observations.set(productId, { productId, snapshot, lastError, observedAt: clock(), digest: snapshot && mockupifyDigest(snapshot),
      title: snapshot?.title ?? null, hasExactAdjustTag: snapshot ? snapshot.tags.includes(adjustTag) : null });
  };
  const inspectDetails = async (productIds: string[], initialRead: boolean, signal: AbortSignal) => {
    let nextProduct = 0;
    let stopped = false;
    const readDetails = async () => {
      try {
        while (!stopped && !signal.aborted && nextProduct < productIds.length) {
          await inspect(productIds[nextProduct++]!, initialRead);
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
  };
  const verifyIndex = () => {
    coverage.verificationPages = 0;
    coverage.verificationProducts = 0;
    return shopify.catalog((pages, count) => {
      coverage.verificationPages = pages;
      coverage.verificationProducts = count;
    });
  };
  await stage('SHOPIFY_PRODUCT_DETAILS', signal => inspectDetails([...new Set([...byId.keys(), ...known])], true, signal));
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
    await stage('SHOPIFY_RECONCILIATION_DETAILS', signal => inspectDetails(changedIds, false, signal));
    verified = await stage('SHOPIFY_VERIFICATION_INDEX', verifyIndex);
  }

  let verifiedProducts = 0;
  for (const [id, observation] of observations) {
    if (byId.has(id)) {
      if (observation.snapshot?.updatedAt === byId.get(id)) verifiedProducts += 1;
      else coverage.issue ??= observation.lastError ?? 'SHOPIFY_CATALOG_CHANGED';
    } else if (observation.lastError !== 'SHOPIFY_PRODUCT_NOT_FOUND') {
      coverage.issue ??= observation.lastError ?? 'SHOPIFY_CATALOG_CHANGED';
    }
  }
  if (coverage.reconciliation) coverage.reconciliation.verifiedProducts = verifiedProducts;
  coverage.knownProductsOutsideCatalog = [...known].filter(id => !byId.has(id)).length;
  const products = new Map<string, ReadProduct>();
  for (const id of new Set([...byId.keys(), ...known])) {
    products.set(id, observations.get(id)!);
  }
  if (coverage.reconciliation && coverage.issue) {
    throw new WorkerError('SHOPIFY_CATALOG_CHANGED', 'Shopify catalog details still conflict after reconciliation.');
  }
  coverage.complete = coverage.issue === null && verifiedProducts === indexed.length;
  return products;
}
