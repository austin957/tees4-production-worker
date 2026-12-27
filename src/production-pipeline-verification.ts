import { productionStage } from './process-diagnostics.js';
import { isDeepStrictEqual } from 'node:util';
import { mockupifyCorrelation } from './mockupify-preparation.js';
import { completionIdentityDigest, handoffSnapshotDigest, readUnpublishedSkuProduct, verifiedExport } from './mockupify-sku-replacement.js';
import type { SkuReplacementEvidence } from './mockupify-sku-replacement.js';
import { mockupifyDigest } from './mockupify-writer-model.js';
import { masterInput } from './sheets.js';
import type { MockupifyJournal, SupervisedSourceRow } from './mockupify-writer-model.js';
import type { parseExportDetail } from './mockupify-readonly.js';
import { WorkerError } from './model.js';
import { pendingIntegrationKey } from './pending-integrations.js';
import { verifyHextom } from './shopify-hextom.js';
import { adjustTag, readStableShopifyProduct, shopifyGid } from './shopify-readonly.js';
import type { ProductRead } from './shopify-readonly.js';
import type { Store } from './store.js';
import { festiveRecoverySku } from './production-festive-recovery.js';
import { resolveRegisteredSheetSource } from './production-completion-source.js';

type Evidence = Pick<SkuReplacementEvidence, 'shopId' | 'readPublicationProduct'> & {
  readSource: () => Promise<SupervisedSourceRow[]>;
  readExport: (id: number) => Promise<ReturnType<typeof parseExportDetail>>;
  allowMovedCompletionSource?: boolean;
};

export const christmasKittensPilot = {
  productSku: '7216454957-320', exportId: 20216, productGid: 'gid://shopify/Product/10504471642403',
} as const;

function supervisedBaseReadback(store: Store, journal: MockupifyJournal, historical = false) {
  const handoff = journal.skuHandoff!;
  const dispatch = store.shopifySkuJournal.dispatchForProduct(handoff.assignment.shopId, handoff.assignment.productId);
  if (!dispatch) return undefined;
  const { plan, approvals, events } = store.shopifySkuJournal.inspect(dispatch.planId);
  if (historical && (plan.provenance.batchId !== journal.batchId || plan.provenance.designId !== journal.designId ||
      !approvals.some(approval => approval.sequence === dispatch.approvalSequence && approval.forLive &&
        approval.approvedAt <= dispatch.claimedAt && approval.expiresAt > dispatch.claimedAt) ||
      !events.some(event => event.event === 'claimed' && event.dispatchId === dispatch.id && event.live &&
        event.at === dispatch.claimedAt && event.approvalSequence === dispatch.approvalSequence))) return undefined;
  if (!(plan.shopId === handoff.assignment.shopId && plan.productId === handoff.assignment.productId &&
    plan.rowNumber === handoff.assignment.rowNumber && plan.productSku === handoff.assignment.productSku &&
    plan.artworkSku === handoff.assignment.artworkSku && plan.provenance.exportId === handoff.exportId &&
    plan.provenance.correlationId === journal.plan.correlation.correlationId &&
    isDeepStrictEqual([...plan.variants].sort((a, b) => a.variantId.localeCompare(b.variantId)), handoff.variants))) return undefined;
  return events.find(event => event.event === 'readback' && event.dispatchId === dispatch.id && event.status === 'AWAITING_HEXTOM' &&
      (!historical || (Number.isSafeInteger(event.at) && event.at >= dispatch.claimedAt)) &&
      event.hextomPauseVerified === true && event.variants.length === plan.variants.length &&
      plan.variants.every(variant => event.variants.some(row => row.variantId === variant.variantId &&
        row.status === 'AT_TARGET' && row.observedSku === variant.targetSku)));
}

function verifiedBaseReadbackAt(store: Store, journal: MockupifyJournal, history: unknown[]) {
  const automatic = journal.automaticSkuClaim && history.findLast((event): event is { at: number } =>
    !!event && typeof event === 'object' && 'event' in event && event.event === 'automatic_sku_readback' &&
    'status' in event && event.status === 'AWAITING_HEXTOM' && 'verifiedCount' in event &&
    event.verifiedCount === journal.skuHandoff!.variants.length && 'at' in event && typeof event.at === 'number' &&
    Number.isSafeInteger(event.at) && event.at >= journal.automaticSkuClaim!.at);
  return (automatic || supervisedBaseReadback(store, journal))?.at;
}

export function assignedSource(rows: SupervisedSourceRow[], journal: MockupifyJournal, allowMoved = false) {
  const assignment = journal.skuHandoff!.assignment;
  const matching = rows.filter(row => row.productSku === assignment.productSku);
  const row = matching[0];
  if (!row && journal.trackedCompletion?.completedAt !== undefined) {
    return { ...journal.plan.source, completion: 'Yes' };
  }
  if (allowMoved && journal.plan.productionRow?.continuousCreation) return resolveRegisteredSheetSource(journal.plan, rows);
  if (!row || matching.length !== 1 || rows.filter(item => item.sourceRow === assignment.rowNumber).length !== 1 ||
      row.sourceRow !== assignment.rowNumber || row.artworkSku !== assignment.artworkSku ||
      (row.completion !== null && row.completion !== 'Yes') ||
      mockupifyDigest([masterInput, [{ ...row, completion: null }]]) !== journal.plan.sourceEvidence) {
    throw new WorkerError('PIPELINE_SOURCE_CHANGED', 'The current physical row, both SKUs, and registered source fields must still match the verified export.');
  }
  return row;
}

export function pipelineSkuStage(product: ProductRead, handoff: NonNullable<MockupifyJournal['skuHandoff']>) {
  const { variants, assignment } = handoff;
  if (product.id !== assignment.productId || product.status !== 'ACTIVE' || product.publishedAt !== null ||
      product.hasSalesChannelPublication !== false || product.options.length !== 2 ||
      !product.options.some(option => option.position === 1 && option.name === 'Color') ||
      !product.options.some(option => option.position === 2 && option.name === 'Size') || product.variants.length !== variants.length) {
    return 'held';
  }
  const expected = new Map(variants.map(variant => [variant.variantId, variant]));
  const actual = product.variants.map(variant => {
    const entry = variant.id && expected.get(variant.id);
    if (!entry || variant.selectedOptions.length !== 2 ||
        !variant.selectedOptions.some(option => option.name === 'Color' && option.value === entry.color) ||
        !variant.selectedOptions.some(option => option.name === 'Size' && option.value === entry.size)) return null;
    expected.delete(entry.variantId);
    return variant.sku;
  });
  if (expected.size || actual.includes(null)) return 'held';
  const originalSkus = new Map(variants.map(variant => [variant.variantId, variant.currentSku]));
  const originalShape = { ...product, variants: product.variants.map(variant => ({
    ...variant, sku: originalSkus.get(variant.id!)!,
  })) };
  const matchesHandoff = (tags: string[]) =>
    handoffSnapshotDigest({ ...originalShape, tags }, handoff.priceReview) === handoff.productSnapshotDigest;
  if (product.tags.includes(adjustTag)) {
    return actual.every(sku => sku === assignment.productSku) && matchesHandoff(product.tags) ? 'base' : 'held';
  }
  const hextom = verifyHextom(product, assignment.productSku);
  if (hextom.status !== 'VERIFIED_COMPLETE') return 'held';
  if (handoff.completionIdentityDigest) {
    const prefix = handoff.completionDescriptionPrefix;
    return prefix && product.descriptionHtml && mockupifyDigest(product.descriptionHtml.slice(0, prefix.length)) === prefix.digest &&
      completionIdentityDigest(product) === handoff.completionIdentityDigest ? 'hextom' : 'held';
  }
  // The handoff pins the provider's tag order. Hextom may remove adjust but
  // every other field, including the relative order of the remaining tags, stays pinned.
  for (let index = 0; index <= product.tags.length; index++) {
    if (matchesHandoff([...product.tags.slice(0, index), adjustTag, ...product.tags.slice(index)])) return 'hextom';
  }
  return 'held';
}

async function readCompletionEvidence(store: Store, id: string, evidence: Evidence,
  readProduct: (evidence: Evidence, productId: string) => Promise<ProductRead>) {
  const record = store.inspectMockupifyJournal(id);
  const { journal, history } = record;
  const handoff = journal.skuHandoff;
  if (!handoff || journal.publicationObserved || handoff.assignment.shopId !== evidence.shopId) {
    throw new WorkerError('PIPELINE_EXPORT_UNVERIFIED', 'Reconcile the exact unpublished Shopify product first.');
  }
  store.assertPostExportSkuAssignment(id, handoff);
  const { assignment } = handoff;
  const proof = verifiedExport(assignment, record, mockupifyCorrelation(assignment.spreadsheetId, assignment.productSku));
  if (!proof.matchesExport(await productionStage('VERIFY_EXPORT', () => evidence.readExport(handoff.exportId)))) {
    throw new WorkerError('PIPELINE_EXPORT_UNVERIFIED', 'The provider export must still match the journal and Shopify Product GID.');
  }
  const source = assignedSource(await productionStage('VERIFY_SOURCE', () => evidence.readSource()), journal, evidence.allowMovedCompletionSource);
  const product = await productionStage('SHOPIFY_STABLE_PRODUCT', () => readProduct(evidence, assignment.productId));
  if (!isDeepStrictEqual(source, assignedSource(await productionStage('VERIFY_SOURCE', () => evidence.readSource()), journal, evidence.allowMovedCompletionSource)) ||
      journal.revision !== store.getMockupifyJournal(id).revision) {
    throw new WorkerError('PIPELINE_VERIFICATION_CHANGED', 'The source or export journal changed during verification.');
  }
  store.assertPostExportSkuAssignment(id, handoff);
  return { journal, history, handoff, assignment, source, product };
}

const publishedRecovery = {
  productId: 'gid://shopify/Product/10523012464931', exportId: 20221,
  productSku: '7578068523-213', artworkSku: '7578068523', rowNumber: 374, variants: 28,
} as const;

export function directSkuTargets(journal: MockupifyJournal, product: ProductRead, baseReadbackAt?: number, originalTags?: readonly string[]) {
  const handoff = journal.skuHandoff!;
  const { assignment, variants } = handoff;
  const published = product.publishedAt !== null || product.hasSalesChannelPublication !== false;
  const recovery = assignment.productId === publishedRecovery.productId && assignment.productSku === publishedRecovery.productSku &&
    assignment.artworkSku === publishedRecovery.artworkSku && handoff.exportId === publishedRecovery.exportId &&
    assignment.rowNumber === publishedRecovery.rowNumber && variants.length === publishedRecovery.variants;
  if (!journal.plan.productionRow?.continuousCreation || journal.exportId !== handoff.exportId ||
      journal.exportStatus !== 'validated_for_binding_review' || !journal.claims.start_export ||
      product.id !== assignment.productId || product.status !== 'ACTIVE' ||
      (published && (!recovery || !product.hasSalesChannelPublication || product.publishedAt === null ||
        baseReadbackAt === undefined || Date.parse(product.publishedAt) <= baseReadbackAt)) ||
      (journal.directFinalization && product.publishedAt !== journal.directFinalization.publishedAt)) {
    throw new WorkerError('FINAL_SKU_PRODUCT_IDENTITY', 'The Shopify product and publishing state must match the journal-backed export and recovery scope.');
  }
  if (!variants.length || product.variants.length !== variants.length || product.options.length !== 2 ||
      !product.options.some(option => option.position === 1 && option.name === 'Color') ||
      !product.options.some(option => option.position === 2 && option.name === 'Size')) {
    throw new WorkerError('FINAL_SKU_VARIANT_IDENTITY', 'The exact Shopify option positions and variant count must match the export.');
  }
  const actual = new Map(product.variants.map(variant => [variant.id, variant]));
  const assigned = new Set<string>();
  const byColor = journal.plan.productionRow.finalSkuPolicy === 'product-color-v1';
  const expectedSkus = new Set<string>();
  const targets = variants.map(({ variantId, color, size, currentSku }) => {
    const variant = actual.get(shopifyGid(variantId, 'ProductVariant'));
    const targetSku = [assignment.productSku, color, ...(byColor ? [] : [size])].join('-');
    const pair = byColor ? JSON.stringify([color, size]) : targetSku;
    if (!variant || !color.trim() || !size.trim() || assigned.has(variantId) || expectedSkus.has(pair) ||
        variant.selectedOptions.length !== 2 ||
        !variant.selectedOptions.some(option => option.name === 'Color' && option.value === color) ||
        !variant.selectedOptions.some(option => option.name === 'Size' && option.value === size)) {
      throw new WorkerError('FINAL_SKU_VARIANT_IDENTITY', 'Shopify variant IDs, options, and color/size pairs must map one to one.');
    }
    if (variant.sku !== targetSku && variant.sku !== assignment.productSku &&
        (published || variant.sku !== currentSku)) {
      throw new WorkerError('FINAL_SKU_CONFLICT', 'A variant has an independent SKU change. Reconcile it before writing.');
    }
    assigned.add(variantId);
    expectedSkus.add(pair);
    return { variantId, targetSku, observedSku: variant.sku };
  });
  const initial = new Map(variants.map(variant => [variant.variantId, variant.currentSku]));
  const shape = { ...product, publishedAt: null, hasSalesChannelPublication: false,
    variants: product.variants.map(variant => ({ ...variant, sku: initial.get(variant.id!)! })) };
  if (product.tags.some(tag => tag.toLowerCase() === adjustTag && tag !== adjustTag)) {
    throw new WorkerError('FINAL_SKU_TAG_CONFLICT', 'An unexpected variant of the adjust tag could still match Shopify automation.');
  }
  const tagPresent = product.tags.includes(adjustTag);
  const matches = (tags: string[]) => handoffSnapshotDigest({ ...shape, tags }, handoff.priceReview) === handoff.productSnapshotDigest;
  // Try the recorded tag position first. Never use the hint as evidence:
  // recompute the complete digest over current metadata and variant data.
  const preferred = originalTags?.indexOf(adjustTag) ?? -1;
  const restore = (index: number) => matches([...product.tags.slice(0, index), adjustTag, ...product.tags.slice(index)]);
  let matched = tagPresent ? matches(product.tags) : preferred >= 0 && preferred <= product.tags.length && restore(preferred);
  for (let index = 0; !tagPresent && !matched && index <= product.tags.length; index++) {
    if (index !== preferred) matched = restore(index);
  }
  if (!matched) {
    throw new WorkerError('FINAL_SKU_PRODUCT_CHANGED', 'Export metadata or approved pricing changed before finalization.');
  }
  const digest = mockupifyDigest({ assignment, exportId: handoff.exportId, publishedAt: product.publishedAt,
    targets: targets.map(({ variantId, targetSku }) => ({ variantId, targetSku })), exportSnapshot: handoff.productSnapshotDigest });
  return { targets, digest, tagPresent, finished: !tagPresent && targets.every(row => row.observedSku === row.targetSku) };
}

export async function readDirectSkuEvidence(store: Store, id: string, evidence: Evidence) {
  const result = await readCompletionEvidence(store, id, evidence, async (reader, productId) => {
    if (!reader.readPublicationProduct) throw new WorkerError('FINAL_SKU_PRODUCT_IDENTITY', 'Shopify publishing evidence is required.');
    const product = await readStableShopifyProduct({ product: reader.readPublicationProduct }, productId);
    if (!product || product.id !== productId) throw new WorkerError('FINAL_SKU_PRODUCT_IDENTITY', 'Require a stable read of the exact Shopify product.');
    return product;
  });
  const state = directSkuTargets(result.journal, result.product, verifiedBaseReadbackAt(store, result.journal, result.history),
    result.journal.plan.review.product.tags);
  return { ...result, ...state };
}

export async function verifyDirectSkuCompletion(store: Store, id: string, evidence: Evidence) {
  const { journal, source, product, assignment, targets, digest, finished } = await readDirectSkuEvidence(store, id, evidence);
  const finalSkuVerified = finished && journal.directFinalization?.verifiedAt !== undefined &&
    journal.directFinalization.digest === digest;
  return { source, product, assignment: evidence.allowMovedCompletionSource ? { ...assignment, rowNumber: source.sourceRow } : assignment,
    verifiedVariants: finalSkuVerified ? targets.length : 0,
    digest, skuStage: finalSkuVerified ? 'final' as const : 'pending_final' as const, finalSkuVerified,
    baseVerified: false, hextomVerified: false, shopifyVerified: true };
}

export async function verifyPipelineCompletion(store: Store, id: string, evidence: Evidence) {
  const { journal, history, handoff, assignment, source, product } = await readCompletionEvidence(store, id, evidence,
    async (evidence, productId) => {
      if (!store.getMockupifyJournal(id).plan.productionRow?.continuousCreation || !evidence.readPublicationProduct) {
        return readUnpublishedSkuProduct(evidence, productId);
      }
      const result = await readStableShopifyProduct({ product: evidence.readPublicationProduct }, productId);
      if (!result || result.id !== productId) {
        throw new WorkerError('SHOPIFY_PRODUCT_CHANGED', 'A stable read of the exact Shopify product is required.');
      }
      return result;
    });
  if (assignment.productSku === festiveRecoverySku && handoff.variants.length !== 18) {
    throw new WorkerError('FESTIVE_RECOVERY_PLAN', 'Require independent readback of all 18 Festive variants before completion.');
  }
  const baseAt = verifiedBaseReadbackAt(store, journal, history);
  const base = baseAt !== undefined;
  const published = product.publishedAt !== null || product.hasSalesChannelPublication !== false;
  // Only recognize publication after the independently journaled unpublished base readback.
  // Compare the final fulfillment identity and exact SKUs to the export handoff.
  const eligiblePublication = journal.plan.productionRow?.continuousCreation && baseAt !== undefined &&
    product.hasSalesChannelPublication === true && product.publishedAt !== null && Date.parse(product.publishedAt) > baseAt;
  const unpublishedShape = eligiblePublication ? { ...product, publishedAt: null, hasSalesChannelPublication: false } : product;
  const stage = pipelineSkuStage(unpublishedShape, handoff);
  if (published && (!eligiblePublication || stage !== 'hextom')) {
    throw new WorkerError('SKU_REPLACEMENT_PUBLICATION_REQUIRED', 'Verify unpublished SKU processing or journal-backed publication after the exact final Hextom transformation.');
  }
  const digest = mockupifyDigest({ assignment, exportId: handoff.exportId, snapshot: handoffSnapshotDigest(unpublishedShape) });
  return { source, product, assignment, verifiedVariants: handoff.variants.length, digest, skuStage: stage, baseReadbackRecorded: base,
    shopifyVerified: stage !== 'held' || !published && handoffSnapshotDigest(product, handoff.priceReview) === handoff.productSnapshotDigest,
    baseVerified: base && stage !== 'held', hextomVerified: base && stage === 'hextom' };
}

/** Replay the pre-publication digest for the one known pilot using its existing completion journal. */
export async function verifyChristmasKittensHistoricalCompletion(store: Store, evidence: Evidence, now = Date.now()) {
  const { productSku, productGid, exportId } = christmasKittensPilot;
  const { correlationId } = mockupifyCorrelation(masterInput.spreadsheetId, productSku);
  const { journal, history, handoff, assignment, product } = await readCompletionEvidence(store, correlationId, evidence,
    async ({ readPublicationProduct }, id) => {
      if (id !== productGid || !readPublicationProduct) historicalHold();
      const result = await readStableShopifyProduct({ product: readPublicationProduct }, id);
      if (!result || result.id !== productGid || result.hasSalesChannelPublication !== true) historicalHold();
      return result;
    });
  if (assignment.shopId !== 'gid://shopify/Shop/76973965603' || assignment.rowNumber !== 192 || assignment.artworkSku !== '7216454957' ||
      assignment.productSku !== productSku || assignment.productId !== productGid || handoff.exportId !== exportId ||
      journal.exportId !== exportId || journal.batchId !== 6156 || journal.designId !== 70333 ||
      journal.plan.correlation.mockupifyTemplateId !== 10681 || !journal.phaseCOperationReview ||
      journal.plan.review.shop.domain !== '64c645.myshopify.com' || journal.plan.source.garment !== 'Adult Sweatshirt' ||
      journal.registrationState !== 'finalized' || handoff.variants.length !== 18) historicalHold();

  const base = supervisedBaseReadback(store, journal, true);
  const receipt = journal.trackedCompletion;
  if (!base || !receipt || receipt.key !== pendingIntegrationKey(assignment) || !Number.isSafeInteger(receipt.firstVerifiedAt) ||
      base.at < (journal.claims.start_export?.claimedAt ?? Infinity) ||
      !Number.isSafeInteger(receipt.backlogVerifiedAt) || receipt.firstVerifiedAt < base.at ||
      receipt.backlogVerifiedAt < receipt.firstVerifiedAt || receipt.backlogVerifiedAt > now ||
      (product.publishedAt !== null && !(Date.parse(product.publishedAt) > receipt.firstVerifiedAt)) ||
      !history.some(event => isDeepStrictEqual(event, {
        event: 'pending_integrations_readback', key: receipt.key, verificationDigest: receipt.verificationDigest,
        firstVerifiedAt: receipt.firstVerifiedAt, backlogVerifiedAt: receipt.backlogVerifiedAt, sourceRow: assignment.rowNumber,
        artworkSku: assignment.artworkSku, productSku, productGid,
      }))) historicalHold();

  // The live read supplies current variant identities and SKUs. The historical
  // publication state comes only from matching the digest written by the strict
  // verifier before it permitted the Pending Integrations readback.
  const unpublishedShape = { ...product, publishedAt: null, hasSalesChannelPublication: false };
  const digest = mockupifyDigest({ assignment, exportId, snapshot: handoffSnapshotDigest(unpublishedShape) });
  if (digest !== receipt.verificationDigest || pipelineSkuStage(unpublishedShape, handoff) !== 'hextom') historicalHold();
  return { executionAuthorized: false, status: 'VERIFIED_HISTORICAL_COMPLETION', assignment, exportId, correlationId,
    verifiedVariants: handoff.variants.length, verifiedUnpublishedAt: receipt.firstVerifiedAt, digest };
}

function historicalHold(): never {
  throw new WorkerError('PHASE_C_PILOT_HISTORY_REQUIRED', 'Require the exact pilot and its original unpublished completion digest, Pending Integrations readback event, and all 18 verified SKUs.');
}
