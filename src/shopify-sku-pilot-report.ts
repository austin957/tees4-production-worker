import { mockupifyCorrelation } from './mockupify-preparation.js';
import type { parseExportDetail } from './mockupify-readonly.js';
import { verifiedExport, verifySkuSource } from './mockupify-sku-replacement.js';
import type { SkuReplacementEvidence } from './mockupify-sku-replacement.js';
import { mockupifyDigest } from './mockupify-writer-model.js';
import { asWorkerError, WorkerError } from './model.js';
import { adjustTag, readStableShopifyProduct } from './shopify-readonly.js';
import { productShapeDigest } from './shopify-sku-execution.js';
import { skuUpdateAcknowledged } from './shopify-sku-write-adapter.js';
import type { Store } from './store.js';

export async function reportSupervisedSkuPilot(
  store: Pick<Store, 'shopifySkuJournal' | 'getProductBinding' | 'inspectMockupifyJournal'>, planId: string,
  evidence: SkuReplacementEvidence, readExport: (id: number) => Promise<ReturnType<typeof parseExportDetail>>, clock = Date.now,
) {
  const journal = store.shopifySkuJournal;
  const { plan, approvals, events } = journal.inspect(planId);
  const dispatch = journal.dispatchFor(planId);
  const binding = store.getProductBinding(plan.bindingId);
  const record = store.inspectMockupifyJournal(plan.provenance.correlationId);
  const claim = events.find(event => event.event === 'claimed' && event.dispatchId === dispatch.id);
  const response = events.findLast(event => event.event === 'shopify_response' && event.dispatchId === dispatch.id);
  const readback = events.findLast(event => event.event === 'readback' && event.dispatchId === dispatch.id);
  const installationId = claim?.event === 'claimed' ? claim.live?.installationId : undefined;
  const supervised = !!installationId && approvals.some(approval => approval.sequence === dispatch.approvalSequence && approval.forLive === true);
  const recordedPass = readback?.event === 'readback' && readback.status === 'AWAITING_HEXTOM' &&
    readback.hextomPauseVerified === true && readback.variants.length === plan.variants.length &&
    plan.variants.every(variant => readback.variants.some(row =>
      row.variantId === variant.variantId && row.observedSku === plan.productSku && row.status === 'AT_TARGET'));
  const [exportCheck, source, shopify] = await Promise.allSettled([
    (async () => {
      if (binding.status !== 'approved' || binding.shopId !== plan.shopId || binding.productId !== plan.productId ||
          binding.rowNumber !== plan.rowNumber || binding.productSku !== plan.productSku || binding.artworkSku !== plan.artworkSku ||
          !record.journal.skuHandoff || record.journal.skuHandoff.exportId !== plan.provenance.exportId) {
        throw new WorkerError('SKU_PILOT_HANDOFF_REQUIRED', 'The supervised plan must match an approved binding and verified export handoff.');
      }
      const proof = verifiedExport(binding, record, mockupifyCorrelation(binding.spreadsheetId, binding.productSku));
      if (mockupifyDigest(proof.provenance) !== mockupifyDigest(plan.provenance) ||
          !proof.matchesExport(await readExport(plan.provenance.exportId))) {
        throw new WorkerError('MOCKUPIFY_PROVENANCE_REQUIRED', 'The current Mockupify export must match the exact supervised plan.');
      }
    })(),
    verifySkuSource(evidence, binding),
    (async () => {
      if (evidence.shopId !== plan.shopId || !evidence.readPublicationProduct) {
        throw new WorkerError('SKU_REPLACEMENT_PUBLICATION_REQUIRED', 'The exact Shopify shop and publication read access are required.');
      }
      const product = await readStableShopifyProduct({ product: evidence.readPublicationProduct }, plan.productId);
      if (!product || product.id !== plan.productId) {
        throw new WorkerError('SHOPIFY_PRODUCT_CHANGED', 'A stable read of the exact Shopify product is required.');
      }
      return product;
    })(),
  ]);
  const product = shopify.status === 'fulfilled' ? shopify.value : undefined;
  const expected = new Map(plan.variants.map(variant => [variant.variantId, variant]));
  const observedCounts = new Map<string, number>();
  for (const variant of product?.variants ?? []) {
    if (variant.id !== null) observedCounts.set(variant.id, (observedCounts.get(variant.id) ?? 0) + 1);
  }
  const observed = product?.variants.map(variant => {
    const match = variant.id === null ? undefined : expected.get(variant.id);
    const options = Object.fromEntries(variant.selectedOptions.map(option => [option.name, option.value]));
    return { variantId: variant.id, color: options.Color ?? null, size: options.Size ?? null,
      expectedSku: match ? plan.productSku : null, observedSku: variant.sku,
      status: !match ? 'UNEXPECTED_VARIANT' : observedCounts.get(match.variantId) !== 1 ? 'DUPLICATE_VARIANT' :
        variant.sku === plan.productSku ? 'MATCH' : 'SKU_MISMATCH' };
  }) ?? [];
  const missing = plan.variants.filter(variant => !observedCounts.has(variant.variantId)).map(variant => ({
    variantId: variant.variantId, color: variant.color, size: variant.size, expectedSku: plan.productSku,
    observedSku: null, status: product ? 'MISSING_VARIANT' : 'NOT_OBSERVED',
  }));
  const matchedCount = observed.filter(variant => variant.status === 'MATCH').length;
  const checks = {
    verifiedExport: exportCheck.status === 'fulfilled',
    authoritativeColumnH: source.status === 'fulfilled' && source.value.targetSku === plan.productSku,
    supervisedClaim: plan.postExportHandoff === true && supervised,
    shopifyAcknowledged: response?.event === 'shopify_response' && skuUpdateAcknowledged(plan, response.response),
    verifiedHextomHoldDuringWrite: recordedPass,
    unpublished: !!product && product.publishedAt === null && product.hasSalesChannelPublication === false,
    productUnchanged: !!product && productShapeDigest(product) === plan.productShapeDigest && product.tags.includes(adjustTag),
    allSkusMatch: matchedCount === plan.variants.length && observed.length === plan.variants.length,
  };
  const status = Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL';
  const code = (result: PromiseSettledResult<unknown>) => result.status === 'rejected' ? asWorkerError(result.reason).code : null;
  return {
    status, checkedAt: clock(), executionAuthorized: false, planId, dispatchId: dispatch.id,
    productId: plan.productId, shopId: plan.shopId, exportId: plan.provenance.exportId, rowNumber: plan.rowNumber,
    expectedSku: plan.productSku, artworkSku: plan.artworkSku, checks,
    errors: { export: code(exportCheck), source: code(source), shopify: code(shopify) },
    counts: { expected: plan.variants.length, observed: observed.length, matched: matchedCount }, variants: [...observed, ...missing],
    automaticPolicyDraft: status === 'PASS' ? { enabled: false, shopId: plan.shopId, installationId,
      pilotPlanId: planId, owner: null, approvalReference: null, approvedAt: null, expiresAt: null } : null,
  };
}
