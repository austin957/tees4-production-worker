import type { ShopifyCatalogCache } from './shopify-catalog-cache.js';
import { isDeepStrictEqual } from 'node:util';
import type { RunBatchStage } from './batch-stages.js';
import { electricianPilot } from './electrician-mockupify-pilot.js';
import { readApprovedMockupifyConfig } from './mockupify-preparation.js';
import { mockupifyDigest } from './mockupify-writer-model.js';
import type { SupervisedMockupifyPlan, SupervisedSourceRow } from './mockupify-writer-model.js';
import { WorkerError } from './model.js';
import { emptyCoverage, scanCatalog } from './production-catalog.js';
import { candidateIdentityKeys, scanCandidateIdentity } from './shopify-candidate-catalog.js';
import type { ScopedIdentityCatalog } from './shopify-candidate-catalog.js';
import type { ProductRead } from './shopify-readonly.js';
import type { CatalogReader } from './production-catalog.js';
import { indexProductionSources } from './production-matching.js';
import { masterInput } from './sheets.js';

export async function verifyElectricianExportSource(plan: SupervisedMockupifyPlan, read: () => Promise<SupervisedSourceRow[]>) {
  const rows = await read();
  const matching = rows.filter(row => row.productSku === electricianPilot.productSku);
  if (matching.length !== 1 || rows.filter(row => row.sourceRow === electricianPilot.row).length !== 1 ||
      !isDeepStrictEqual(matching[0], plan.source) ||
      mockupifyDigest([masterInput, matching]) !== plan.sourceEvidence) {
    throw new WorkerError('MOCKUPIFY_SOURCE_CHANGED', 'The current Master Input row must match the exact acknowledged electrician plan.');
  }
}

export function matchesVerifiedSiblingSnapshot(product: ProductRead, sibling: ProductRead) {
  return product.updatedAt === sibling.updatedAt && product.title === sibling.title && product.vendor === sibling.vendor &&
    isDeepStrictEqual(product.tags, sibling.tags) &&
    isDeepStrictEqual(product.variants.map(({ price: _price, ...variant }) => variant),
      sibling.variants.map(({ price: _price, ...variant }) => variant));
}

export async function inspectMockupifyShopifyDuplicates(plan: SupervisedMockupifyPlan, designId: number | null, shopify: CatalogReader,
  clock: () => number, stage: RunBatchStage, siblings?: ReadonlyMap<string, ProductRead>, cache?: ShopifyCatalogCache,
  identityCatalog?: ScopedIdentityCatalog) {
  const { productSku, artworkSku, mockupifyTemplateId } = plan.correlation;
  const template = readApprovedMockupifyConfig().config.mappings.find(mapping => mapping.templateId === mockupifyTemplateId);
  if (!template) throw new WorkerError('MOCKUPIFY_CATALOG_CHANGED', 'The approved export template is unavailable.');
  const composedTitle = [plan.review.design.title, template.templateTitle, plan.review.design.extra_title].filter(Boolean).join(' ');
  const rows = [
    plan.source, { ...plan.source, title: composedTitle },
    ...(plan.review.product.title ? [{ ...plan.source, title: plan.review.product.title }] : []),
  ];
  const match = indexProductionSources(new Map([[productSku, { rows }]]), new Set([productSku]));
  const identifiers = [productSku, ...(designId !== null ? [String(designId)] : [])];
  const inspect = (product: ProductRead) => {
    if (plan.productionRow?.standingPolicyDigest && identityCatalog) {
      const sibling = siblings?.get(product.id);
      if (sibling && matchesVerifiedSiblingSnapshot(product, sibling)) return [];
      // Recompute independently. SKU matches otherwise short-circuit title, handle and artwork evidence.
      const neutral = { ...product, variants: product.variants.map(v => ({ ...v, sku: null })) };
      return [...(match(neutral, false).get(productSku)?.reasons ?? [])].sort();
    }
    const reasons = new Set(match(product, false).get(productSku)?.reasons);
    const directMatch = product.variants.some(variant => identifiers.some(id => variant.sku === id || variant.sku?.startsWith(id + '-')));
    const sibling = siblings?.get(product.id);
    if (!directMatch && sibling && matchesVerifiedSiblingSnapshot(product, sibling)) return [];
    if (directMatch || product.variants.some(variant => variant.sku === artworkSku || variant.sku?.startsWith(artworkSku + '-'))) {
      reasons.add('MOCKUPIFY_SKU_OR_DESIGN_PREFIX');
    }
    return [...reasons].sort();
  };
  const scoped = identityCatalog && await scanCandidateIdentity(identityCatalog.catalog, identityCatalog.shopify, plan.review.shop.id,
    candidateIdentityKeys(rows, identifiers), clock, stage, inspect, [...(siblings?.keys() ?? [])]);
  const coverage = scoped?.coverage ?? emptyCoverage();
  const products = scoped?.products ?? await scanCatalog(shopify, plan.review.shop.id, [], new Set(), coverage, clock, inspect,
    stage, identityCatalog ? undefined : cache);
  const candidates = [...products.values()].flatMap(product =>
    product.snapshot?.length ? [{ productId: product.productId, reasons: product.snapshot }] : []);
  return { checkedAt: clock(), coverage, candidateCount: candidates.length, candidates: candidates.slice(0, 20) };
}
