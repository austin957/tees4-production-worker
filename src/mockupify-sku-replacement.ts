import { isDeepStrictEqual } from 'node:util';
import type { MasterInputSkuRow } from './google-sheets.js';
import { mockupifyCorrelation } from './mockupify-preparation.js';
import type { parseExportDetail } from './mockupify-readonly.js';
import { assertElectricianExportIdentity, mockupifyDigest, mockupifyInitialSku, mockupifyRequestDigest, electricianExportRequestDigest, electricianExportRiskAcceptance } from './mockupify-writer-model.js';
import type { MockupifyClaim, MockupifyJournal, PostExportSkuHandoff } from './mockupify-writer-model.js';
import { WorkerError } from './model.js';
import { sameBindingProductSnapshot } from './product-bindings.js';
import type { BindingAssignment, ProductBinding } from './product-bindings.js';
import { starsRow15 } from './stars-supervised.js';
import { skuWriteDeferredUntil } from './production-schedule.js';
import { masterInput } from './sheets.js';
import { adjustTag, readStableShopifyProduct, shopifyGid } from './shopify-readonly.js';
import type { ProductRead, ShopifyReadonlyClient } from './shopify-readonly.js';
import { findMasterInputSkuRow } from './shopify-reconciliation.js';
import { maxSkuBulkVariants, skuBulkUpdateRequest } from './shopify-sku-write-adapter.js';
import type { Store } from './store.js';

type ExportDetail = ReturnType<typeof parseExportDetail>;

function settled(claim: MockupifyClaim | undefined) {
  return claim?.state === 'acknowledged' || claim?.state === 'recovered';
}

export function verifiedExport(binding: BindingAssignment, { journal, history }: ReturnType<Store['inspectMockupifyJournal']>,
  { batchName, designReference, correlationId }: ReturnType<typeof mockupifyCorrelation>) {
  const { plan, claims, batchId, designId, exportId } = journal;
  const { correlation, source, review } = plan;
  const batch = claims.create_batch?.request;
  const upload = claims.upload_design?.request;
  const start = claims.start_export?.request;
  const pilot = !!plan.electricianBatch && !!claims.start_export?.electricianExportPilot;
  if (pilot) assertElectricianExportIdentity(journal);
  const sourceMatches = correlation.correlationId === correlationId && correlation.batchName === batchName &&
    correlation.designReference === designReference && correlation.spreadsheetId === binding.spreadsheetId &&
    correlation.sourceRow === binding.rowNumber && correlation.productSku === binding.productSku &&
    correlation.artworkSku === binding.artworkSku && source.sourceRow === binding.rowNumber &&
    source.productSku === binding.productSku && source.artworkSku === binding.artworkSku && review.shop.id === binding.shopId;
  const claimsMatch = settled(claims.create_batch) && settled(claims.upload_design) && settled(claims.start_export) &&
    batch?.operation === 'create_batch' && batch.json.name === batchName &&
    upload?.operation === 'upload_design' && upload.fields.batch === batchId && upload.fields.design_id === designReference &&
    start?.operation === 'start_export' && start.json.batch === batchId && claims.start_export?.designId === designId &&
    isDeepStrictEqual(start.json.colors, correlation.mockupifyColorIds) &&
    [claims.create_batch, claims.upload_design, claims.start_export].every(claim => claim &&
      claim.requestDigest === mockupifyRequestDigest(claim.request));
  const observation = history.findLast(event => event && typeof event === 'object' && 'event' in event &&
    event.event === 'mockupify_export_read' && 'detail' in event) as { detail: ExportDetail } | undefined;
  const matchesExport = (detail: ExportDetail | undefined) => {
    const product = detail?.products?.[0];
    return detail?.id === exportId && detail?.status === 'finished' && detail.errors?.length === 0 &&
      Date.parse(detail.created) >= (claims.start_export?.claimedAt ?? Infinity) - 1000 &&
      detail.batch?.id === batchId && detail.batch?.name === batchName && detail.products?.length === 1 &&
      product?.status === 'created' && product.shopifyProductGid === binding.productId && product.design?.id === designId &&
      product.design.designReference === designReference && product.product?.id === correlation.mockupifyTemplateId &&
      Array.isArray(product.colorIds) && isDeepStrictEqual([...product.colorIds].sort(), [...correlation.mockupifyColorIds].sort());
  };
  const approvedResult = pilot ? journal.exportStatus === 'held' && claims.start_export?.requestDigest === electricianExportRequestDigest &&
    start && mockupifyRequestDigest(start) === electricianExportRequestDigest &&
    claims.start_export.approval.riskAcceptance === electricianExportRiskAcceptance :
    journal.registrationState !== 'pending_review' && journal.exportStatus === 'validated_for_binding_review' && journal.shopifyProductGid === binding.productId;
  if (plan.mode !== 'production' || !journal.exportTerminal || !approvedResult || journal.publicationObserved ||
    !isDeepStrictEqual(journal.observedProductGids, [binding.productId]) ||
    batchId === null || designId === null || exportId === null || !sourceMatches || !claimsMatch || !matchesExport(observation?.detail)) {
    throw new WorkerError('MOCKUPIFY_PROVENANCE_REQUIRED', 'The binding must match a verified, finished Mockupify export and its settled operation claims.');
  }
  const expectedVariants = pilot ? plan.catalogColors.flatMap(color => color.sizes.map(size => ({
    options: { Color: color.name, Size: size }, price: color.price,
  }))) : plan.review.product.variants;
  return { provenance: { correlationId, batchId, designId, exportId }, matchesExport, expectedVariants, pilot };
}

function optionPair(options: Record<string, string>) {
  const { Color, Size } = options;
  if (Object.keys(options).length !== 2 || !Color?.trim() || !Size?.trim()) {
    throw new WorkerError('SKU_REPLACEMENT_OPTIONS', 'Every variant must have exactly one Color and one Size with nonblank values.');
  }
  return { color: Color, size: Size, key: JSON.stringify([Color, Size]) };
}

export function mapVariants(product: ProductRead, expected: MockupifyJournal['plan']['review']['product']['variants'],
  designId: number, targetSku: string) {
  const colorOption = product.options.find(option => option.position === 1 && option.name === 'Color');
  const sizeOption = product.options.find(option => option.position === 2 && option.name === 'Size');
  if (product.options.length !== 2 || !colorOption || !sizeOption) {
    throw new WorkerError('SKU_REPLACEMENT_OPTIONS', 'Shopify must have Color at option position 1 and Size at position 2.');
  }
  const pairs = new Set(expected?.map(variant => optionPair(variant.options).key));
  if (!expected?.length || pairs.size !== expected.length || product.variants.length !== expected.length) {
    throw new WorkerError('SKU_REPLACEMENT_VARIANTS', 'The live product must contain the complete reviewed set of variants.');
  }
  const ids = new Set<string>();
  const skus = new Set<string>();
  return product.variants.map(variant => {
    const variantId = shopifyGid(variant.id, 'ProductVariant');
    const { color, size, key } = optionPair(Object.fromEntries(variant.selectedOptions.map(option => [option.name, option.value])));
    if (variant.selectedOptions.length !== 2 || !colorOption.values.includes(color) || !sizeOption.values.includes(size) ||
      ids.has(variantId) || !pairs.delete(key) || (variant.sku !== null && skus.has(variant.sku))) {
      throw new WorkerError('SKU_REPLACEMENT_VARIANTS', 'The product has duplicate or unexpected variant IDs, options, or SKUs.');
    }
    const expectedSku = mockupifyInitialSku(designId, color, size);
    if (variant.sku === targetSku || variant.sku === `${targetSku}-${color}-${size}`) {
      throw new WorkerError('SKU_REPLACEMENT_STAGE_CHANGED', 'A variant already has the base SKU or its Hextom-transformed SKU.');
    }
    if (variant.sku !== expectedSku) {
      throw new WorkerError('SKU_REPLACEMENT_UNEXPECTED_SKU', 'Every current SKU must exactly match its verified Mockupify design, Color, and Size.');
    }
    ids.add(variantId);
    skus.add(variant.sku);
    return { variantId, color, size, currentSku: variant.sku, targetSku };
  });
}

export function postExportSkuHandoff(journal: MockupifyJournal, product: ProductRead, exportId: number): PostExportSkuHandoff {
  if (product.variants.length > maxSkuBulkVariants) {
    throw new WorkerError('SKU_REPLACEMENT_BATCH_SIZE', 'The full variant set must fit in one Shopify mutation.');
  }
  if (product.status !== 'ACTIVE' || product.publishedAt !== null || product.hasSalesChannelPublication !== false || !product.tags.includes(adjustTag)) {
    throw new WorkerError('SKU_HANDOFF_STAGE_CHANGED', 'The exported product must be Active, unpublished, and tagged adjust.');
  }
  const { correlation, review } = journal.plan;
  const { spreadsheetId, sourceRow: rowNumber, productSku, artworkSku } = correlation;
  const assignment = { spreadsheetId, rowNumber, productSku, artworkSku, shopId: review.shop.id, productId: shopifyGid(product.id, 'Product') };
  const priceReview = journal.plan.stars && productSku === starsRow15.productSku ? 'owner' as const : undefined;
  return { exportId, assignment, ...(priceReview ? { priceReview } : {}), productSnapshotDigest: handoffSnapshotDigest(product, priceReview),
    ...(journal.claims.start_export?.starsObservation?.creationWindow && product.descriptionHtml ? {
      completionIdentityDigest: completionIdentityDigest(product),
      completionDescriptionPrefix: { length: product.descriptionHtml.length, digest: mockupifyDigest(product.descriptionHtml) },
    } : {}),
    variants: mapVariants(product, review.product.variants, journal.designId!, productSku)
    .sort((a, b) => a.variantId.localeCompare(b.variantId)) };
}

export function completionIdentityDigest(product: ProductRead) {
  const { id, title, vendor, productType, handle, createdAt, options, variants } = product;
  return mockupifyDigest({ id, title, vendor, productType, handle, createdAt,
    tags: product.tags.filter(tag => tag !== adjustTag).sort(),
    options: options.map(option => ({ ...option, values: [...option.values].sort() })).sort((a, b) => a.position - b.position),
    variants: variants.map(({ id, selectedOptions }) => ({ id,
      selectedOptions: [...selectedOptions].sort((a, b) => a.name.localeCompare(b.name)) }))
      .sort((a, b) => (a.id ?? '').localeCompare(b.id ?? '')) });
}

export function handoffSnapshotDigest({ updatedAt: _timestamp, ...product }: ProductRead,
  priceReview?: PostExportSkuHandoff['priceReview']) {
  const variants = [...product.variants].sort((a, b) => (a.id ?? '').localeCompare(b.id ?? ''));
  return mockupifyDigest({ ...product, variants: priceReview === 'owner' ? variants.map(({ price: _price, ...variant }) => variant) : variants });
}

export function sameHandoffVariants(before: PostExportSkuHandoff['variants'], after: PostExportSkuHandoff['variants']) {
  const keyed = (variants: PostExportSkuHandoff['variants']) => [...variants].sort((a, b) => a.variantId.localeCompare(b.variantId));
  return isDeepStrictEqual(keyed(before), keyed(after));
}

export type SkuReplacementEvidence = {
  shopId: string;
  shopify: Pick<ShopifyReadonlyClient, 'product'>;
  readMasterInput: () => Promise<MasterInputSkuRow[]>;
  readPublicationProduct?: ShopifyReadonlyClient['productForExport'];
};
type EvidenceStore = Pick<Store, 'getProductBinding' | 'inspectMockupifyJournal'>;

export function skuEvidenceDigest(binding: ProductBinding, record: ReturnType<Store['inspectMockupifyJournal']>) {
  return mockupifyDigest(JSON.stringify({ binding, record }));
}

export async function readUnpublishedSkuProduct(evidence: Pick<SkuReplacementEvidence, 'readPublicationProduct'>, productId: string) {
  if (!evidence.readPublicationProduct) {
    throw new WorkerError('SKU_REPLACEMENT_PUBLICATION_REQUIRED', 'Shopify sales-channel publication read access is required.');
  }
  const product = await readStableShopifyProduct({ product: evidence.readPublicationProduct }, productId);
  if (!product || product.id !== productId) throw new WorkerError('SHOPIFY_PRODUCT_CHANGED', 'A stable read of the exact Shopify product is required.');
  if (product.publishedAt !== null || product.hasSalesChannelPublication !== false) {
    throw new WorkerError('SKU_REPLACEMENT_PUBLICATION_REQUIRED', 'The Shopify product must have zero live or staged sales-channel publications.');
  }
  return product;
}

export async function verifySkuSource(evidence: Pick<SkuReplacementEvidence, 'readMasterInput'>, assignment: BindingAssignment) {
  const rows = await evidence.readMasterInput();
  const finding = findMasterInputSkuRow({ kind: 'live', rows }, assignment, assignment.rowNumber);
  const physicalRows = rows.filter(row => row.rowNumber === assignment.rowNumber);
  const targetSku = physicalRows[0]?.productSku;
  if (finding.status !== 'MATCHED' || physicalRows.length !== 1 || !targetSku || targetSku !== assignment.productSku) {
    throw new WorkerError('SKU_REPLACEMENT_SOURCE_CHANGED', 'The exact Product SKU and Artwork SKU must still match one live Master Input row.');
  }
  return { finding, targetSku };
}

export async function previewExportSkuReplacement(store: Pick<Store, 'inspectMockupifyJournal'>, target: {
  productSku: string; productId: string; exportId: number;
}, evidence: SkuReplacementEvidence, readExport: (id: number) => Promise<ExportDetail>, clock = Date.now) {
  const correlation = mockupifyCorrelation(masterInput.spreadsheetId, target.productSku);
  const record = store.inspectMockupifyJournal(correlation.correlationId);
  const { sourceRow: rowNumber, artworkSku } = record.journal.plan.correlation;
  const bindingAssignment = { spreadsheetId: masterInput.spreadsheetId, rowNumber, artworkSku, productSku: target.productSku,
    shopId: evidence.shopId, productId: target.productId };
  const { provenance, expectedVariants, matchesExport } = verifiedExport(bindingAssignment, record, correlation);
  if (target.exportId !== provenance.exportId || !matchesExport(await readExport(provenance.exportId))) {
    throw new WorkerError('MOCKUPIFY_PROVENANCE_REQUIRED', 'The requested live export must match its recorded Shopify product association.');
  }
  const source = await verifySkuSource(evidence, bindingAssignment);
  const product = await readUnpublishedSkuProduct(evidence, target.productId);
  if (product.status !== 'ACTIVE' || !product.tags.includes(adjustTag)) {
    throw new WorkerError('SKU_REPLACEMENT_STAGE_CHANGED', 'An Active product with the exact lowercase adjust tag is required.');
  }
  const variants = mapVariants(product, expectedVariants, provenance.designId, source.targetSku);
  if (!isDeepStrictEqual(source, await verifySkuSource(evidence, bindingAssignment)) ||
      !isDeepStrictEqual(record, store.inspectMockupifyJournal(correlation.correlationId))) {
    throw new WorkerError('SKU_REPLACEMENT_SOURCE_CHANGED', 'The source or export journal changed during preview.');
  }
  const until = skuWriteDeferredUntil(clock());
  return { mode: 'read_only', executionAuthorized: false, bindingAssignment, provenance, variantCount: variants.length, variants,
    request: skuBulkUpdateRequest(target.productId, variants),
    status: until === undefined ? 'ELIGIBLE_FOR_BINDING_REVIEW' : 'DEFERRED_PROTECTED_WINDOW',
    futureWritesProtectedUntil: until === undefined ? null : new Date(until).toISOString() };
}

export async function validateMockupifySkuReplacement(
  store: EvidenceStore, bindingId: string, evidence: SkuReplacementEvidence, shopifyLast = false,
  readExport?: (id: number) => Promise<ExportDetail>,
) {
  const binding = store.getProductBinding(bindingId);
  if (binding.status !== 'approved' || !binding.confirmation) {
    throw new WorkerError('SKU_REPLACEMENT_APPROVAL_REQUIRED', 'An approved product binding with recorded owner confirmation is required.');
  }
  if (evidence.shopId !== binding.shopId) throw new WorkerError('SHOPIFY_SHOP_MISMATCH', 'The binding is for a different Shopify shop.');
  if (binding.spreadsheetId !== masterInput.spreadsheetId) {
    throw new WorkerError('SOURCE_SHEET_MISMATCH', 'The binding must refer to Design Input Master.');
  }
  const correlation = mockupifyCorrelation(binding.spreadsheetId, binding.productSku);
  const { correlationId } = correlation;
  const record = store.inspectMockupifyJournal(correlationId);
  const { journal } = record;
  const evidenceDigest = skuEvidenceDigest(binding, record);
  const { provenance, matchesExport, expectedVariants, pilot } = verifiedExport(binding, record, correlation);
  if (readExport && !matchesExport(await readExport(provenance.exportId))) {
    throw new WorkerError('MOCKUPIFY_PROVENANCE_REQUIRED', 'The live Mockupify export differs from the verified finished export.');
  }
  const checkSource = () => verifySkuSource(evidence, binding);
  const source = await checkSource();
  if (shopifyLast && !isDeepStrictEqual(source, await checkSource())) {
    throw new WorkerError('SKU_REPLACEMENT_SOURCE_CHANGED', 'Relevant Master Input rows changed during verification.');
  }
  const publicationProduct = pilot || evidence.readPublicationProduct ? await readUnpublishedSkuProduct(evidence, binding.productId) : undefined;
  const product = publicationProduct ? bindingProductSnapshot(publicationProduct) : await readStableShopifyProduct(evidence.shopify, binding.productId);
  if (!product) throw new WorkerError('SHOPIFY_PRODUCT_CHANGED', 'Shopify changed during the complete product reads.');
  if (product.id !== binding.productId) throw new WorkerError('SHOPIFY_PRODUCT_MISMATCH', 'Shopify returned a different product GID.');
  if (product.status !== 'ACTIVE' || !product.tags.includes(adjustTag)) {
    throw new WorkerError('SKU_REPLACEMENT_STAGE_CHANGED', 'An Active product with the exact lowercase adjust tag is required.');
  }
  const variants = mapVariants(product, expectedVariants, provenance.designId, source.targetSku);
  if (journal.skuHandoff && (!publicationProduct || journal.skuHandoff.exportId !== provenance.exportId ||
      handoffSnapshotDigest(publicationProduct, journal.skuHandoff.priceReview) !== journal.skuHandoff.productSnapshotDigest ||
      !sameHandoffVariants(journal.skuHandoff.variants, variants))) {
    throw new WorkerError('SKU_HANDOFF_CHANGED', 'The product or variants changed after the verified export.');
  }
  if (!sameBindingProductSnapshot(binding.shopifySnapshot, product)) {
    throw new WorkerError('SKU_REPLACEMENT_BINDING_DRIFT', 'The live Shopify product differs from the approved binding snapshot.');
  }
  if (!shopifyLast && !isDeepStrictEqual(source, await checkSource())) {
    throw new WorkerError('SKU_REPLACEMENT_SOURCE_CHANGED', 'Relevant Master Input rows changed during verification.');
  }
  if (skuEvidenceDigest(store.getProductBinding(bindingId), store.inspectMockupifyJournal(correlationId)) !== evidenceDigest) {
    throw new WorkerError('SKU_REPLACEMENT_BINDING_DRIFT', 'The binding or export journal changed during the preview.');
  }
  return { binding, provenance, variants, evidenceDigest, source: source.finding, publicationProduct,
    postExportHandoff: journal.skuHandoff !== undefined };
}

function bindingProductSnapshot(product: ProductRead): ProductRead {
  const { descriptionHtml: _description, hasSalesChannelPublication: _publication, variants, ...base } = product;
  return { ...base, variants: variants.map(({ price: _price, ...variant }) => variant) };
}

export async function previewMockupifySkuReplacement(
  store: EvidenceStore, bindingId: string, evidence: SkuReplacementEvidence, clock = Date.now,
) {
  const { binding, provenance, variants } = await validateMockupifySkuReplacement(store, bindingId, evidence);
  const checkedAt = clock();
  const until = skuWriteDeferredUntil(checkedAt);
  const eligibility = until === undefined ? 'ELIGIBLE_FOR_REVIEW' : 'DEFERRED_PROTECTED_WINDOW';
  return {
    mode: 'read_only', executionAuthorized: false, status: eligibility, checkedAt,
    futureWritesProtectedUntil: until === undefined ? null : new Date(until).toISOString(),
    bindingId, shopId: binding.shopId, productId: binding.productId, rowNumber: binding.rowNumber,
    productSku: binding.productSku, artworkSku: binding.artworkSku, provenance,
    variantCount: variants.length, variants: variants.map(variant => ({ ...variant, eligibility })),
  };
}
