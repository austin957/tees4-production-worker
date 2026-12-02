import { isDeepStrictEqual } from 'node:util';
import type { RunBatchStage } from './batch-stages.js';
import { electricianPilot } from './electrician-mockupify-pilot.js';
import { readApprovedMockupifyConfig } from './mockupify-preparation.js';
import { electricianExportDesignId, mockupifyDigest } from './mockupify-writer-model.js';
import type { SupervisedMockupifyPlan, SupervisedSourceRow } from './mockupify-writer-model.js';
import { WorkerError } from './model.js';
import { emptyCoverage, scanCatalog } from './production-catalog.js';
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

export async function inspectElectricianShopifyDuplicates(plan: SupervisedMockupifyPlan, shopify: CatalogReader,
  clock: () => number, stage: RunBatchStage) {
  const pilot = electricianPilot;
  const template = readApprovedMockupifyConfig().config.mappings.find(mapping => mapping.templateId === pilot.templateId);
  if (!template) throw new WorkerError('MOCKUPIFY_CATALOG_CHANGED', 'The approved electrician template is unavailable.');
  const composedTitle = [plan.review.design.title, template.templateTitle, plan.review.design.extra_title].filter(Boolean).join(' ');
  const match = indexProductionSources(new Map([[pilot.productSku, { rows: [
    plan.source, { ...plan.source, title: composedTitle },
    ...(plan.review.product.title ? [{ ...plan.source, title: plan.review.product.title }] : []),
  ] }]]), new Set([pilot.productSku]));
  const identifiers = [pilot.productSku, pilot.artworkSku, String(electricianExportDesignId)];
  const coverage = emptyCoverage();
  const products = await scanCatalog(shopify, plan.review.shop.id, [], new Set(), coverage, clock, product => {
    const reasons = new Set(match(product, false).get(pilot.productSku)?.reasons);
    if (product.variants.some(variant => identifiers.some(id => variant.sku === id || variant.sku?.startsWith(id + '-')))) {
      reasons.add('ELECTRICIAN_SKU_OR_DESIGN_PREFIX');
    }
    return [...reasons].sort();
  }, stage);
  const candidates = [...products.values()].flatMap(product =>
    product.snapshot?.length ? [{ productId: product.productId, reasons: product.snapshot }] : []);
  return { checkedAt: clock(), coverage, candidateCount: candidates.length, candidates: candidates.slice(0, 20) };
}
