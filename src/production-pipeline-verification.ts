import { isDeepStrictEqual } from 'node:util';
import { mockupifyCorrelation } from './mockupify-preparation.js';
import { handoffSnapshotDigest, readUnpublishedSkuProduct, verifiedExport } from './mockupify-sku-replacement.js';
import type { SkuReplacementEvidence } from './mockupify-sku-replacement.js';
import { mockupifyDigest } from './mockupify-writer-model.js';
import { masterInput } from './sheets.js';
import type { MockupifyJournal, SupervisedSourceRow } from './mockupify-writer-model.js';
import type { parseExportDetail } from './mockupify-readonly.js';
import { WorkerError } from './model.js';
import { verifyHextom } from './shopify-hextom.js';
import { adjustTag } from './shopify-readonly.js';
import type { ProductRead } from './shopify-readonly.js';
import type { Store } from './store.js';

type Evidence = Omit<SkuReplacementEvidence, 'readMasterInput'> & {
  readSource: () => Promise<SupervisedSourceRow[]>;
  readExport: (id: number) => Promise<ReturnType<typeof parseExportDetail>>;
};

function baseVerified(store: Store, journal: MockupifyJournal, history: unknown[]) {
  const handoff = journal.skuHandoff!;
  if (journal.automaticSkuClaim && history.some(event => event && typeof event === 'object' &&
      'event' in event && event.event === 'automatic_sku_readback' && 'status' in event && event.status === 'AWAITING_HEXTOM' &&
      'verifiedCount' in event && event.verifiedCount === handoff.variants.length)) return true;
  const dispatch = store.shopifySkuJournal.dispatchForProduct(handoff.assignment.shopId, handoff.assignment.productId);
  if (!dispatch) return false;
  const { plan, events } = store.shopifySkuJournal.inspect(dispatch.planId);
  return plan.shopId === handoff.assignment.shopId && plan.productId === handoff.assignment.productId &&
    plan.rowNumber === handoff.assignment.rowNumber && plan.productSku === handoff.assignment.productSku &&
    plan.artworkSku === handoff.assignment.artworkSku && plan.provenance.exportId === handoff.exportId &&
    plan.provenance.correlationId === journal.plan.correlation.correlationId &&
    isDeepStrictEqual([...plan.variants].sort((a, b) => a.variantId.localeCompare(b.variantId)), handoff.variants) &&
    events.some(event => event.event === 'readback' && event.dispatchId === dispatch.id && event.status === 'AWAITING_HEXTOM' &&
      event.hextomPauseVerified === true && event.variants.length === plan.variants.length &&
      plan.variants.every(variant => event.variants.some(row => row.variantId === variant.variantId &&
        row.status === 'AT_TARGET' && row.observedSku === variant.targetSku)));
}

function assignedSource(rows: SupervisedSourceRow[], journal: MockupifyJournal) {
  const assignment = journal.skuHandoff!.assignment;
  const matching = rows.filter(row => row.productSku === assignment.productSku);
  const row = matching[0];
  if (!row && journal.trackedCompletion?.completedAt !== undefined) {
    return { ...journal.plan.source, completion: 'Yes' };
  }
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
  // The handoff pins the provider's tag order. Hextom may remove adjust but
  // every other field, including the relative order of the remaining tags, stays pinned.
  for (let index = 0; index <= product.tags.length; index++) {
    if (matchesHandoff([...product.tags.slice(0, index), adjustTag, ...product.tags.slice(index)])) return 'hextom';
  }
  return 'held';
}

export async function verifyPipelineCompletion(store: Store, id: string, evidence: Evidence) {
  const record = store.inspectMockupifyJournal(id);
  const { journal, history } = record;
  const handoff = journal.skuHandoff;
  if (!handoff || journal.publicationObserved || handoff.assignment.shopId !== evidence.shopId) {
    throw new WorkerError('PIPELINE_EXPORT_UNVERIFIED', 'Reconcile the exact unpublished Shopify product first.');
  }
  store.assertPostExportSkuAssignment(id, handoff);
  const { assignment } = handoff;
  const proof = verifiedExport(assignment, record, mockupifyCorrelation(assignment.spreadsheetId, assignment.productSku));
  if (!proof.matchesExport(await evidence.readExport(handoff.exportId))) {
    throw new WorkerError('PIPELINE_EXPORT_UNVERIFIED', 'The provider export must still match the journal and Shopify Product GID.');
  }
  const source = assignedSource(await evidence.readSource(), journal);
  const product = await readUnpublishedSkuProduct(evidence, assignment.productId);
  if (!isDeepStrictEqual(source, assignedSource(await evidence.readSource(), journal)) ||
      journal.revision !== store.getMockupifyJournal(id).revision) {
    throw new WorkerError('PIPELINE_VERIFICATION_CHANGED', 'The source or export journal changed during verification.');
  }
  store.assertPostExportSkuAssignment(id, handoff);
  const base = baseVerified(store, journal, history);
  const skuStage = pipelineSkuStage(product, handoff);
  const digest = mockupifyDigest({ assignment, exportId: handoff.exportId, snapshot: handoffSnapshotDigest(product) });
  return { source, product, assignment, verifiedVariants: handoff.variants.length, digest, skuStage, baseReadbackRecorded: base,
    baseVerified: base && skuStage !== 'held', hextomVerified: base && skuStage === 'hextom' };
}
