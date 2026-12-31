import { requireExclusiveProductWrite } from './production-schedule.js';
import { accountFetch, sharedBudget } from './mockupify-account.js';
import { assertStandingColorScope } from './production-supplier-color-mapping.js';
import { reserved6240 } from './quarantine-6240.mjs';
import { completedArchive } from './completed-export-archive.js';
import type { ShopifyCatalogCache } from './shopify-catalog-cache.js';
import { isDeepStrictEqual } from 'node:util';
import { batchStages, withoutBatchStages } from './batch-stages.js';
import type { RunBatchStage } from './batch-stages.js';
import { isIndexedArtworkPng } from './artwork-png.js';
import type { SupervisedSourceIdentity } from './production-mockupify-supervised.js';
import { inspectSupervisedSource, reviewedPhaseCPlan } from './production-mockupify-supervised.js';
import { assertSameRegistrationPlan, isRegistrationPilotSku, registrationApproval } from './production-mockupify-registration.js';
import { assertCurrentMockupHandoff, assertProductionMockupPreview } from './production-mockupify-upload-policy.js';
import { inspectMockupifyShopifyDuplicates, verifyElectricianExportSource } from './mockupify-export-preflight.js';
import { resolveRegisteredSheetSource } from './production-completion-source.js';
import { assertElectricianBatchPlan, assertElectricianPilotReviewOnly, electricianExportSelections, electricianPilot } from './electrician-mockupify-pilot.js';
import { WorkerError } from './model.js';
import { readMasterInputSupervisedRows } from './google-sheets.js';
import { matchesInitialDescription } from './mockupify-description.js';
import { adultHoodiePilotTagApproval, matchesAcceptedMockupifyTags, matchesAcceptedMockupifyTitle } from './mockupify-output-presentation.js';
import { assertProductionRowPlan, assertStarsObservation, assertStarsPlan, hasStarsRoyalSmall, starsRow15, starsSafety } from './stars-supervised.js';
import { postExportSkuHandoff, verifiedExport } from './mockupify-sku-replacement.js';
import { encodeMockupifyDesignMultipart, isMockupifyDesignText } from './mockupify-design-upload.js';
import { mockupifyPilot } from './mockupify-pilot.js';
import {
  completionReads, mockupifyOrigin, mockupifyReadOnly, mockupifyRetryDelay,
  parseBatch, parseDesignEvidence, parseExportDetail,
} from './mockupify-readonly.js';
import { assertMockupifyPng, mockupifyCorrelation, parseMockupifyPreparationInput, prepareMockupifyExport, readApprovedMockupifyConfig } from './mockupify-preparation.js';
import {
  assertMockupifyOperationReview, assertMockupifyOperationScope, electricianExportRiskAcceptance, hasUploadedDescriptionReview, mockupifyDigest, mockupifyInitialSku,
  mockupifyRequestDigest, phaseCRegistrationScope, requiresPhaseCReview, standingRegistrationScope, supervisedBatch, unclaimedMockupifyJournal, usesRow15DispatchHold, unresolvedMockupifyReview,
} from './mockupify-writer-model.js';
import type {
  ElectricianExportPilot, MockupifyApproval, MockupifyClaim, MockupifyExportReviewInput, MockupifyJournal, MockupifyOperation, MockupifyPost,
  MockupifyReviewInput, ProductionRegistrationApproval, StarsProviderObservation, SupervisedMockupifyPlan, SupervisedSourceRow,
} from './mockupify-writer-model.js';
import { pipelineSkuStage } from './production-pipeline-verification.js';
import { assertExportWindow, assertProductionWindow, exportVerificationMargin, hasExportVerificationTime, guardUnattendedRequest } from './production-schedule.js';
import type { CatalogReader } from './production-catalog.js';
import { readStableShopifyProduct, shopifyGid } from './shopify-readonly.js';
import type { ProductRead, ShopifyReadonlyClient } from './shopify-readonly.js';
import { maxSkuBulkVariants } from './shopify-sku-write-adapter.js';
import { masterInput } from './sheets.js';
import type { Store } from './store.js';

function assertWriterArtwork(png: Uint8Array, sha256: string,
  source: { productSku: string | null; artworkSku: string | null },
  productionPlan?: SupervisedMockupifyPlan) {
  assertMockupifyPng(png, sha256);
  if (!isIndexedArtworkPng(png)) return;
  if (productionPlan?.productionRow?.mockupAsset) {
    if (productionPlan.source.productSku !== source.productSku ||
        productionPlan.source.artworkSku !== source.artworkSku) {
      throw new WorkerError('MOCKUPIFY_MOCKUP_ASSET_PROVENANCE', 'The approved mockup belongs to a different product or artwork.');
    }
    assertProductionMockupPreview(productionPlan, png);
    return;
  }
  if (sha256 !== mockupifyPilot.pngSha256 || source.productSku !== mockupifyPilot.productSku ||
      source.artworkSku !== mockupifyPilot.artworkSku) {
    throw new WorkerError('MOCKUPIFY_LOSSY_DISPATCH_UNSUPPORTED', 'An indexed design requires its exact reviewed mockup-only provenance and production-row preflight.');
  }
}

const requestTimeout = 15_000;
const simulationOrigin = 'https://mockupify.invalid';
const simulationEnv = { TEES4_MOCKUPIFY_API_KEY: 'mockupify-simulation' };
const expectedEffects = {
  create_batch: 'Create one empty isolated Mockupify batch for this Product SKU.',
  upload_design: 'Upload one reviewed PNG and its exact design metadata into this isolated batch.',
  start_export: 'Create one Active Shopify product with the approved variants and zero sales-channel publications in the approved shop. No SKU assignment.',
} satisfies Record<MockupifyOperation, string>;
type Reader = ReturnType<typeof mockupifyReadOnly>;
type DesignEvidence = ReturnType<typeof parseDesignEvidence>;
type ExportEvidence = ReturnType<typeof parseExportDetail>;
type ShopifyReader = CatalogReader & Pick<ShopifyReadonlyClient, 'productForExport' | 'verifyExportPublicationAccess'> &
  Partial<Pick<ShopifyReadonlyClient, 'exportFeaturedMedia'>>;
export type MockupifyRecoveryEvidence = {
  operation: 'create_batch' | 'upload_design'; remoteId: number; requestDigest: string;
  by: string; evidence: string; dispatcherStoppedEvidence: string; artworkSha256?: string;
};

function stop(code: string, message: string): never {
  throw new WorkerError(code, message);
}

function nonblank(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function publicationSafety(plan: Pick<SupervisedMockupifyPlan, 'review'>) {
  const safety = plan.review.publicationSafety;
  if (!safety || !nonblank(safety.evidence) || !Number.isSafeInteger(safety.startsAt) ||
    !Number.isSafeInteger(safety.endsAt) || !Number.isSafeInteger(safety.minimumMinutes) ||
    safety.minimumMinutes < 1 || safety.endsAt - safety.startsAt <= safety.minimumMinutes * 60_000) return undefined;
  return safety;
}

function withinPublicationWindow(plan: SupervisedMockupifyPlan, now: number) {
  const safety = publicationSafety(plan);
  return !!safety && now >= safety.startsAt && now < safety.endsAt;
}

function assertFinalizationWindow(plan: SupervisedMockupifyPlan, now: number) {
  const safety = publicationSafety(plan);
  if (!safety || safety.endsAt - Math.max(now, safety.startsAt) <= safety.minimumMinutes * 60_000) {
    stop('MOCKUPIFY_PUBLICATION_WINDOW', 'The verified Hextom-safe interval has too little time left to finalize this pilot.');
  }
}

function assertReview(source: SupervisedSourceRow, review: MockupifyReviewInput, pending = false, ownerRetailReview = false, dispatchHold = false) {
  const { design, product, shop } = review;
  if (!nonblank(source.vendor) || design.vendor !== source.vendor || product.vendor !== source.vendor) {
    stop('MOCKUPIFY_VENDOR_MISMATCH', 'The design vendor and expected Shopify vendor must exactly match the nonblank Master Input Column D vendor.');
  }
  if (!nonblank(review.artworkRegistryName) || !nonblank(review.designerAttribution) ||
    (source.sheetArtworkName !== review.artworkRegistryName && !nonblank(review.artworkNameResolution)) ||
    (!(pending && review.exclusiveBatchControlEvidence === null) && !nonblank(review.exclusiveBatchControlEvidence))) {
    stop('MOCKUPIFY_REVIEW_REQUIRED', 'Record the reviewed artwork name, attribution, discrepancy resolution and exclusive batch control.');
  }
  if (!((pending || dispatchHold) && review.publicationSafety === null) && !publicationSafety({ review })) {
    stop('MOCKUPIFY_PUBLICATION_SAFETY_REQUIRED', 'Record verified Hextom publication rule evidence and a window covering the entire pilot.');
  }
  const designKeys = ['description', 'extra_price', 'extra_title', 'search_tags', 'title', 'vendor'];
  const validDesign = isDeepStrictEqual(Object.keys(design).sort(), designKeys) &&
    Object.values(design).every(isMockupifyDesignText) &&
    nonblank(design.title) && design.description.includes(review.designerAttribution) &&
    !design.search_tags.split(',').some(tag => tag.trim() === 'adjust') && /^-?\d{1,8}(?:\.\d{1,2})?$/.test(design.extra_price);
  const validDescription = review.expectedInitialDescription ? hasUploadedDescriptionReview(review) :
    pending && product.descriptionHtml === null ||
    typeof product.descriptionHtml === 'string' && (product.descriptionHtml.includes(review.designerAttribution) ||
      matchesInitialDescription(product.descriptionHtml, design.description));
  const variants = product.variants;
  const validVariants = pending && variants === null || Array.isArray(variants) && variants.length > 0 &&
    variants.every(variant => (variant.price === null ? ownerRetailReview : /^\d+(?:\.\d{1,2})?$/.test(variant.price)) &&
      Object.keys(variant.options).length > 0 && Object.entries(variant.options).every(([name, value]) => nonblank(name) && nonblank(value))) &&
    new Set(variants.map(variant => mockupifyDigest(variant.options))).size === variants.length;
  if (!validDesign || (!(pending && product.title === null) && !nonblank(product.title)) || !validDescription ||
    product.status !== 'ACTIVE' || !Array.isArray(product.tags) || !product.tags.every(nonblank) ||
    new Set(product.tags).size !== product.tags.length || !validVariants) {
    stop('MOCKUPIFY_REVIEW_REQUIRED', 'Review all design fields, exact Active product metadata, prices, options and tags before dispatch.');
  }
  shopifyGid(shop.id, 'Shop');
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.myshopify\.com$/.test(shop.domain) || !nonblank(shop.connectionEvidence)) {
    stop('MOCKUPIFY_REVIEW_REQUIRED', 'Record evidence independently linking the Mockupify account to the exact Shopify shop.');
  }
}

export function previewMockupifyOperation(journal: MockupifyJournal, operation: MockupifyOperation, pilot?: ElectricianExportPilot, starsObservation?: StarsProviderObservation, starsExportMarginMinutes?: number) {
  assertMockupifyOperationScope(journal, operation, pilot);
  const expectedSideEffects = pilot ? electricianExportRiskAcceptance : expectedEffects[operation];
  const claim = journal.claims[operation];
  if (claim) return { request: claim.request, requestDigest: claim.requestDigest,
    approvalDigest: claim.approval.digest, expectedSideEffects };
  assertMockupifyOperationReview(journal, operation, pilot);
  const { plan, batchId, designId } = journal;
  if (supervisedBatch(plan) && !starsObservation) {
    stop('STARS_PROVIDER_OBSERVATION_REQUIRED', 'Use the dedicated Stars preview with fresh provider observations.');
  }
  const { correlation } = plan;
  let request: MockupifyPost;
  switch (operation) {
    case 'create_batch':
      request = { operation, path: '/api/batches/', json: { name: correlation.batchName } };
      break;
    case 'upload_design':
      if (batchId === null) return stop('MOCKUPIFY_PREREQUISITE', 'Verify the isolated batch before approving an upload.');
      request = {
        operation, path: '/api/designs/',
        fields: { ...plan.review.design, batch: batchId, design_id: correlation.designReference },
        file: { name: 'review.png', type: 'image/png', sha256: correlation.preparedArtworkSha256 },
      };
      break;
    case 'start_export':
      if (batchId === null || designId === null) return stop('MOCKUPIFY_PREREQUISITE', 'Verify the batch and uploaded design before approving an export.');
      request = { operation, path: '/api/exports/', json: { batch: batchId, colors: correlation.mockupifyColorIds } };
      break;
    default: return stop('MOCKUPIFY_OPERATION', 'Unknown supervised Mockupify operation.');
  }
  const requestDigest = mockupifyRequestDigest(request);
  const approvalDigest = mockupifyDigest({ plan, requestDigest, batchId, designId, expectedSideEffects,
    ...(pilot ? { pilot, revision: journal.revision } : {}),
    ...(starsObservation ? { starsObservation, revision: journal.revision } : {}),
    ...(journal.phaseCOperationReview ? { phaseCOperationReview: journal.phaseCOperationReview } : {}),
    ...(starsObservation && operation === 'start_export' && (plan.productionRow || plan.correlation.productSku === starsRow15.productSku)
      ? { exportMarginMinutes: starsExportMarginMinutes } : {}) });
  return { request, requestDigest, expectedSideEffects, approvalDigest };
}

function assertApproval(approval: MockupifyApproval | undefined, operation: MockupifyOperation, digest: string, now: number): asserts approval is MockupifyApproval {
  if (!approval || approval.operation !== operation || approval.digest !== digest || !nonblank(approval.by) ||
    !nonblank(approval.evidence) || !Number.isSafeInteger(approval.expiresAt) || approval.expiresAt <= now) {
    stop('MOCKUPIFY_APPROVAL_REQUIRED', 'Supply the unexpired explicit approval for this exact operation and scope.');
  }
}

function decimal(value: string): string {
  const [whole, cents = ''] = value.split('.');
  return `${whole!.replace(/^(-?)0+(?=\d)/, '$1')}.${cents.padEnd(2, '0')}`;
}

export function assertDesign(design: DesignEvidence, plan: SupervisedMockupifyPlan, batchId: number, designId?: number) {
  const fields = plan.review.design;
  const defaults = { description: '', extra_title: '', search_tags: '', vendor: '', extra_price: '0.00' };
  const fieldsMatch = Object.keys(defaults).every(key => {
    const field = key as keyof typeof defaults;
    const actual = design[field] ?? defaults[field];
    return field === 'extra_price' ? decimal(actual) === decimal(fields[field]) : actual === fields[field];
  });
  if (design.batchId !== batchId || design.batchName !== plan.correlation.batchName ||
    design.designReference !== plan.correlation.designReference || design.title !== fields.title ||
    (designId !== undefined && design.id !== designId) || !fieldsMatch) {
    stop('MOCKUPIFY_DESIGN_MISMATCH', 'The Mockupify design does not match the isolated batch, reference, ID and approved metadata.');
  }
}

function planHasApprovedDescription(plan: SupervisedMockupifyPlan): boolean {
  return !!supervisedBatch(plan) &&
    typeof plan.review.product.descriptionHtml === 'string' &&
    matchesInitialDescription(plan.review.product.descriptionHtml, plan.review.design.description);
}

export function checkProduct(product: ProductRead | null, gid: string, plan: SupervisedMockupifyPlan, designId: number, createdAt: string,
  descriptionMatches: boolean, requireUnpublished = true): boolean {
  if (!product || product.id !== gid || product.status !== 'ACTIVE' || product.status !== plan.review.product.status ||
    requireUnpublished && (product.publishedAt !== null || product.hasSalesChannelPublication !== false)) return false;
  if (supervisedBatch(plan) && (product.options.length !== 2 || !product.options.some(option => option.name === 'Color' && option.position === 1) ||
      !product.options.some(option => option.name === 'Size' && option.position === 2))) return false;
  const expected = plan.review.product;
  if (expected.variants === null) return false;
  const skus = new Set<string>();
  const variants = product.variants.map(variant => {
    const entries = variant.selectedOptions.map(option => [option.name, option.value] as const);
    if (!variant.id || !variant.price ||
      !/^\d+(?:\.\d{1,2})?$/.test(variant.price) || new Set(entries.map(([name]) => name)).size !== entries.length) return null;
    const options = Object.fromEntries(entries);
    const { Color, Size } = options;
    if (!nonblank(Color) || !nonblank(Size) || variant.sku !== mockupifyInitialSku(designId, Color, Size) || skus.has(variant.sku)) return null;
    skus.add(variant.sku);
    return mockupifyDigest(plan.stars && plan.correlation.productSku === starsRow15.productSku
      ? options : { options, price: decimal(variant.price) });
  }).sort();
  const expectedVariants = expected.variants.map(variant =>
    mockupifyDigest(plan.stars && plan.correlation.productSku === starsRow15.productSku
      ? variant.options : { options: variant.options, price: variant.price === null ? null : decimal(variant.price) })).sort();
  return matchesAcceptedMockupifyTitle(product.title, expected.title, plan.source.garment) && descriptionMatches &&
    product.vendor === expected.vendor && matchesAcceptedMockupifyTags(product.tags, expected.tags, plan.source.garment) &&
    new Set(product.variants.map(variant => variant.id)).size === product.variants.length &&
    isDeepStrictEqual(variants, expectedVariants) && Date.parse(product.createdAt) >= Date.parse(createdAt) - 1000;
}

function productReadbackIssues(product: ProductRead | null, gid: string, plan: SupervisedMockupifyPlan,
  designId: number, createdAt: string, descriptionMatches: boolean, requireUnpublished: boolean): string[] {
  const issues: string[] = [];
  if (!product) return ['SHOPIFY_PRODUCT_READ_MISSING'];
  const expected = plan.review.product;
  if (product.id !== gid) issues.push('PRODUCT_GID');
  if (product.status !== expected.status || product.status !== 'ACTIVE') issues.push('PRODUCT_STATUS');
  if (requireUnpublished && (product.publishedAt !== null || product.hasSalesChannelPublication !== false)) {
    issues.push('PUBLICATION_NOT_VERIFIED_EMPTY');
  }
  if (!matchesAcceptedMockupifyTitle(product.title, expected.title, plan.source.garment)) issues.push('TITLE');
  if (!descriptionMatches) issues.push('DESCRIPTION');
  if (product.vendor !== expected.vendor) issues.push('VENDOR');
  if (!matchesAcceptedMockupifyTags(product.tags, expected.tags, plan.source.garment)) issues.push('TAGS');
  if (supervisedBatch(plan) && (product.options.length !== 2 ||
      !product.options.some(option => option.name === 'Color' && option.position === 1) ||
      !product.options.some(option => option.name === 'Size' && option.position === 2))) issues.push('OPTION_LAYOUT');
  if (!expected.variants || product.variants.length !== expected.variants.length) issues.push('VARIANT_COUNT');
  const seenIds = new Set<string>();
  const actualOptions = new Set<string>();
  for (const variant of product.variants) {
    if (!variant.id || seenIds.has(variant.id)) issues.push('VARIANT_ID');
    if (variant.id) seenIds.add(variant.id);
    const options = Object.fromEntries(variant.selectedOptions.map(option => [option.name, option.value]));
    if (!options.Color || !options.Size || variant.sku !== mockupifyInitialSku(designId, options.Color, options.Size)) {
      issues.push('VARIANT_INITIAL_SKU');
    }
    const signature = mockupifyDigest(options);
    if (actualOptions.has(signature)) issues.push('DUPLICATE_OPTIONS');
    actualOptions.add(signature);
  }
  if (expected.variants && !isDeepStrictEqual([...actualOptions].sort(),
      expected.variants.map(variant => mockupifyDigest(variant.options)).sort())) issues.push('OPTION_MATRIX');
  if (!Number.isFinite(Date.parse(product.createdAt)) ||
      Date.parse(product.createdAt) < Date.parse(createdAt) - 1000) issues.push('CREATION_TIMESTAMP');
  return [...new Set(issues)];
}

// Relax presentation checks only for a separately reported creation-quality result.
// The original snapshot is retained and never used to authorize a SKU handoff.
export function creationQualityIssues(product: ProductRead, gid: string, plan: SupervisedMockupifyPlan,
  designId: number, createdAt: string, descriptionMatches: boolean) {
  const expected = plan.review.product;
  const prices = new Map(expected.variants?.map(variant => [mockupifyDigest(variant.options), variant.price ?? undefined]));
  const variants = product.variants.map(variant => ({ ...variant,
    price: prices.get(mockupifyDigest(Object.fromEntries(variant.selectedOptions.map(option => [option.name, option.value])))) ?? '' }));
  if (!expected.title || !checkProduct({ ...product, title: expected.title, tags: expected.tags, vendor: expected.vendor, variants },
    gid, plan, designId, createdAt, true)) return [];
  const issues = productReadbackIssues(product, gid, plan, designId, createdAt, descriptionMatches, true);
  if (variants.some((variant, index) => {
    const actual = product.variants[index]!.price;
    return !actual || !/^\d+(?:\.\d{1,2})?$/u.test(actual) || decimal(actual) !== decimal(variant.price);
  })) issues.push('RETAIL_PRICE');
  return issues.every(issue => ['TITLE', 'DESCRIPTION', 'VENDOR', 'TAGS', 'RETAIL_PRICE'].includes(issue)) ? issues : [];
}

function relatedProduct(entry: ExportEvidence['products'][number], journal: MockupifyJournal) {
  const { correlation } = journal.plan;
  return entry.design.id === journal.designId && entry.design.designReference === correlation.designReference &&
    entry.product.id === correlation.mockupifyTemplateId;
}

function sameColors(actual: number[], expected: number[]): boolean {
  return isDeepStrictEqual([...actual].sort((a, b) => a - b), [...expected].sort((a, b) => a - b));
}

function pilotTagReadback(journal: MockupifyJournal, detail: ExportEvidence, gid: string) {
  const { plan } = journal;
  const { correlation, review } = plan;
  const approval = adultHoodiePilotTagApproval;
  const claim = journal.claims.start_export;
  const entry = detail.products[0];
  if (plan.mode !== 'production' || plan.productionRow?.registrationScope !== phaseCRegistrationScope ||
      journal.registrationState !== 'finalized' || !journal.phaseCOperationReview ||
      plan.source.garment !== 'Adult Sweatshirt' || correlation.productSku !== approval.productSku ||
      correlation.artworkSku !== approval.artworkSku || correlation.mockupifyTemplateId !== approval.templateId ||
      review.shop.id !== approval.shopId || review.shop.domain !== approval.shopDomain ||
      journal.batchId !== approval.batchId || journal.designId !== approval.designId || journal.exportId !== approval.exportId ||
      (claim?.state !== 'acknowledged' && claim?.state !== 'recovered') ||
      gid !== approval.productGid || detail.id !== approval.exportId || detail.status !== 'finished' || detail.errors.length !== 0 ||
      detail.batch?.id !== approval.batchId || detail.batch.name !== correlation.batchName ||
      detail.products.length !== 1 || !entry || entry.status !== 'created' || entry.shopifyProductGid !== approval.productGid ||
      !relatedProduct(entry, journal) || !sameColors(entry.colorIds, correlation.mockupifyColorIds)) {
    return { expectedPlan: plan };
  }
  return {
    expectedPlan: { ...plan, review: { ...review, product: { ...review.product, tags: [...approval.tags] } } },
    tagApproval: { ...approval, digest: mockupifyDigest(approval), originalExpectedTags: review.product.tags },
  };
}

export class SupervisedMockupifyWriter {
  private readonly mode: 'dry_run' | 'simulate' | 'production';
  private readonly reads: Reader;
  private readonly clock: () => number;
  private readonly transport: typeof fetch;
  private readonly origin: string;
  private readonly credential: string;

  constructor(private readonly options: {
    store: Store;
    env: NodeJS.ProcessEnv;
    shopify: ShopifyReader;
    catalogCache?: ShopifyCatalogCache;
    beforeNewExport?: (journal: MockupifyJournal) => Promise<void>;
    identityCatalog?: Parameters<typeof inspectMockupifyShopifyDuplicates>[7];
    allowMovedCompletionSource?: boolean;
    readSource?: () => Promise<SupervisedSourceRow[]>;
    mode?: 'dry_run' | 'simulate' | 'production';
    simulationFetch?: typeof fetch;
    clock?: () => number;
    sleep?: (ms: number) => Promise<void>;
    exportMarginMinutes?: number;
    validatePlan?: (plan: SupervisedMockupifyPlan) => void;
    electricianBatchPreflight?: (plan: SupervisedMockupifyPlan) => Promise<void>;
    electricianUploadPreflight?: { observedAt: number; verify: (journal: MockupifyJournal) => Promise<void> };
    batchStage?: RunBatchStage;
    guardDispatch?: (() => void) | undefined;
    authorizeProductionRow?: () => void;
    authorizeStandingPlan?: (plan: SupervisedMockupifyPlan) => void;
    phaseCSupervised?: boolean;
    completionOnly?: { correlationId: string; exportId: number };
    starsPreflight?: { observation: StarsProviderObservation; verifyArtwork: (plan: SupervisedMockupifyPlan) => Promise<unknown> };
  }) {
    this.mode = options.mode ?? 'dry_run';
    this.clock = options.clock ?? Date.now;
    if (this.mode === 'simulate' && !options.simulationFetch) {
      stop('MOCKUPIFY_SIMULATION_REQUIRED', 'Inject a fake HTTP transport for supervised simulation.');
    }
    const simulated = this.mode === 'simulate';
    const env = simulated ? simulationEnv : options.env;
    this.transport = simulated ? options.simulationFetch! : fetch;
    this.origin = simulated ? simulationOrigin : mockupifyOrigin;
    // The GET client validates the credential before the writer can be used.
    this.credential = env.TEES4_MOCKUPIFY_API_KEY ?? '';
    const transport: typeof fetch = (input, init) => {
      const url = new URL(String(input));
      return (simulated ? this.transport : accountFetch)(new URL(url.pathname + url.search, this.origin), init);
    };
    this.reads = options.completionOnly && !options.store.readOnly ?
      completionReads(env, options.store, this.clock, transport, !simulated) : mockupifyReadOnly(env, async (input, init) => {
        if (!options.store.readOnly) options.store.reserveMockupifyRead(this.clock());
        const response = await transport(input, init);
        if (response.status === 429 && !options.store.readOnly) this.recordRateLimit(response);
        return response;
      }, options.sleep, !simulated);
  }

  private recordRateLimit(response: Response) {
    const now = this.clock();
    const delay = mockupifyRetryDelay(response.headers.get('Retry-After'), 0, now);
    this.options.store.deferMockupifyRequests(Math.min(Number.MAX_SAFE_INTEGER, now + delay));
  }

  private async verifyShop(plan: SupervisedMockupifyPlan) {
    const identity = await this.options.shopify.verifyShop();
    if (identity.id !== plan.review.shop.id || identity.domain !== plan.review.shop.domain) {
      stop('MOCKUPIFY_WRONG_SHOP', 'The Shopify shop does not match the approved GID and domain.');
    }
    return identity;
  }

  private async verifySource(expected: SupervisedSourceIdentity, override?: () => Promise<SupervisedSourceRow[]>) {
    const read = override ?? (this.mode === 'production' ? readMasterInputSupervisedRows : this.options.readSource);
    const { source } = inspectSupervisedSource((await read?.()) ?? [], expected);
    if (!source) {
      return stop('MOCKUPIFY_SOURCE_CHANGED', 'Verify a unique Product SKU, the Artwork SKU and garment on the selected physical Master Input row.');
    }
    return source;
  }

  async prepare(input: unknown, review: MockupifyReviewInput, png: Uint8Array,
    registration?: 'pending_review' | 'finalize'): Promise<MockupifyJournal> {
    if (this.mode === 'dry_run') stop('MOCKUPIFY_DRY_RUN', 'Dry-run mode does not register a dispatchable plan.');
    const prepared = parseMockupifyPreparationInput(input);
    if (this.mode === 'production') assertElectricianPilotReviewOnly(prepared.source.productSku);
    assertWriterArtwork(png, prepared.png.preparedSha256, prepared.source);
    const { correlationId } = mockupifyCorrelation(prepared.source.spreadsheetId, prepared.source.productSku);
    const current = registration === 'finalize' ? this.options.store.getMockupifyJournal(correlationId) : undefined;
    if (current) {
      if (current.registrationState !== 'pending_review' || current.plan.mode !== this.mode || current.claims.start_export ||
        Object.values(current.claims).some(claim => claim.state !== 'acknowledged' && claim.state !== 'recovered')) {
        stop('MOCKUPIFY_FINALIZATION_CONFLICT', 'Only an existing pending-review plan can be finalized.');
      }
    }
    const source = await this.verifySource(prepared.source);
    const { spreadsheetId: _spreadsheet, evidence: _evidence, ...expected } = prepared.source;
    if (!Object.entries(expected).every(([key, value]) => source[key as keyof SupervisedSourceRow] === value)) {
      stop('MOCKUPIFY_SOURCE_CHANGED', 'The supplied preparation does not match the current physical row.');
    }
    const reviewed = structuredClone(review);
    if (registration !== 'pending_review') {
      const missing = unresolvedMockupifyReview(reviewed);
      if (missing.length) stop('MOCKUPIFY_FINALIZATION_EVIDENCE', `Supply the remaining evidence for ${missing.join(', ')}.`);
    }
    assertReview(source, reviewed, registration === 'pending_review');
    if (registration === 'pending_review' && reviewed.product.descriptionHtml !== null &&
      !nonblank(reviewed.initialDescriptionEvidence)) {
      stop('MOCKUPIFY_FINALIZATION_EVIDENCE', 'Record the evidence reference for the exact initial Shopify HTML.');
    }
    if (current && current.batchId !== null) await this.confirmBatch(current, current.designId === null ? 0 : 1);
    const approved = readApprovedMockupifyConfig();
    const catalog = await this.reads.listProducts();
    const batches = (await this.reads.listBatches()).filter(batch =>
      batch.id !== current?.batchId || batch.name !== current.plan.correlation.batchName);
    const designs = await this.reads.listDesigns();
    const report = prepareMockupifyExport(approved, prepared, png, {
      catalog, batches, batchDesigns: designs.filter(design => design.batchId === approved.config.observedBatch.id),
      bindings: this.options.store.listProductBindings(),
    }, designs.filter(design => design.id !== current?.designId || design.batchId !== current.batchId ||
      design.designReference !== current.plan.correlation.designReference)
      .map(design => design.designReference));
    const template = catalog.find(entry => entry.id === report.correlation.mockupifyTemplateId)!;
    const selectedColors = prepared.colors.map(color => template.colors.find(entry => entry.id === color.mockupifyColorId)!);
    const plan = { mode: this.mode, correlation: report.correlation, source, review: reviewed,
      artwork: prepared.png, colors: prepared.colors, catalogColors: selectedColors,
      ...(registration ? { sourceEvidence: prepared.source.evidence } : {}) };
    this.options.validatePlan?.(plan);
    await this.verifyShop(plan);
    const now = this.clock();
    if (current) {
      assertFinalizationWindow(plan, now);
      return this.options.store.finalizeMockupifyPlan(plan, now, current.revision);
    }
    return this.options.store.registerMockupifyPlan(plan, registration === 'pending_review' ? now : undefined);
  }

  async reviewBatch(id: string, evidence: string): Promise<MockupifyJournal> {
    if (this.mode === 'dry_run') stop('MOCKUPIFY_DRY_RUN', 'Dry-run mode does not record batch review.');
    const journal = this.options.store.getMockupifyJournal(id);
    const { plan } = journal;
    if (journal.registrationState !== 'pending_review' || plan.mode !== this.mode || Object.keys(journal.claims).length ||
      (plan.review.exclusiveBatchControlEvidence !== null && plan.review.exclusiveBatchControlEvidence !== evidence)) {
      stop('MOCKUPIFY_BATCH_REVIEW_CONFLICT', 'Batch review requires an unclaimed pending plan and preserves any recorded evidence.');
    }
    if (!nonblank(evidence)) stop('MOCKUPIFY_PENDING_REVIEW', 'Supply verified exclusive batch control evidence.');
    const review = { ...plan.review, exclusiveBatchControlEvidence: evidence };
    assertReview(plan.source, review, true);
    this.options.validatePlan?.({ ...plan, review });
    await this.verifyPlanSource(plan);
    await this.verifyCatalog(plan);
    await this.confirmNewBatch(plan);
    return this.options.store.recordMockupifyBatchReview(journal, evidence, this.clock());
  }

  async reviewExport(id: string, evidence: MockupifyExportReviewInput, projectProduct: (plan: SupervisedMockupifyPlan) =>
    { title: string; variants: NonNullable<MockupifyReviewInput['product']['variants']> }): Promise<MockupifyJournal> {
    if (this.mode === 'dry_run') stop('MOCKUPIFY_DRY_RUN', 'Dry-run mode does not record export review.');
    const journal = this.options.store.getMockupifyJournal(id);
    const settled = (claim?: MockupifyClaim) => claim?.state === 'acknowledged' || claim?.state === 'recovered';
    const { plan, claims } = journal;
    if (journal.registrationState !== 'pending_review' || plan.mode !== this.mode || claims.start_export ||
      journal.batchId === null || journal.designId === null || !settled(claims.create_batch) || !settled(claims.upload_design)) {
      stop('MOCKUPIFY_FINALIZATION_CONFLICT', 'Export review requires a pending pilot with settled batch and design claims.');
    }
    const recorded = plan.review;
    const projected = projectProduct(plan);
    const review: MockupifyReviewInput = {
      ...recorded,
      product: { ...recorded.product, title: recorded.product.title ?? projected.title,
        variants: recorded.product.variants ?? projected.variants },
      expectedInitialDescription: { source: 'uploaded_design_only', text: recorded.design.description,
        evidence: evidence.descriptionSourceEvidence },
      variantOptionsEvidence: evidence.variantOptionsEvidence,
      publicationSafety: structuredClone(evidence.publicationSafety),
    };
    const next = { ...plan, review };
    assertReview(plan.source, review);
    const missing = unresolvedMockupifyReview(review);
    if (missing.length) stop('MOCKUPIFY_FINALIZATION_EVIDENCE', `Supply the remaining evidence for ${missing.join(', ')}.`);
    this.options.validatePlan?.(next);
    assertFinalizationWindow(next, this.clock());
    await this.verifyPlanSource(plan);
    await this.verifyCatalog(plan);
    await this.options.shopify.verifyExportPublicationAccess();
    await this.confirmBatch(journal, 1);
    const now = this.clock();
    assertFinalizationWindow(next, now);
    return this.options.store.finalizeMockupifyPlan(next, now, journal.revision);
  }

  private async verifyPlanSource(plan: SupervisedMockupifyPlan, readSource?: () => Promise<SupervisedSourceRow[]>) {
    const { correlation, source } = plan;
    readSource ??= requiresPhaseCReview(plan) ? this.options.readSource : undefined;
    if (correlation.spreadsheetId !== masterInput.spreadsheetId ||
      !isDeepStrictEqual(await this.verifySource({ ...correlation, garment: source.garment }, readSource), source)) {
      stop('MOCKUPIFY_SOURCE_CHANGED', 'The physical Master Input row or exact metadata changed after approval.');
    }
  }

  private async verifyCatalog(plan: SupervisedMockupifyPlan, stage = withoutBatchStages) {
    const approved = readApprovedMockupifyConfig();
    const catalog = await stage('FINAL_TEMPLATES', this.reads.listProducts);
    const mapping = approved.config.mappings.find(entry => entry.garment === plan.source.garment);
    const template = catalog.filter(entry => entry.id === mapping?.templateId);
    if (plan.stars && plan.correlation.productSku === starsRow15.productSku && template.length === 1 &&
        !hasStarsRoyalSmall(template[0]!.colors)) {
      stop('STARS_ROYAL_SMALL_API_DISCREPANCY', 'The Mockupify API omitted Royal Small. Run the Row 15 attestation preparation to diagnose the catalog.');
    }
    if (!mapping || mapping.templateId !== plan.correlation.mockupifyTemplateId ||
      approved.approval.fingerprint !== plan.correlation.mappingFingerprint ||
      template.length !== 1 || template[0]!.library !== false || template[0]!.title !== mapping.templateTitle ||
      template[0]!.type !== mapping.templateType || plan.catalogColors.length === 0 ||
      !isDeepStrictEqual(plan.correlation.mockupifyColorIds, plan.catalogColors.map(color => color.id)) ||
      plan.catalogColors.some(approvedColor =>
        catalog.flatMap(entry => entry.colors).filter(color => color.id === approvedColor.id).length !== 1 ||
        !template[0]!.colors.some(color => isDeepStrictEqual(color, approvedColor)))) {
      stop('MOCKUPIFY_CATALOG_CHANGED', 'The plan must use the exact approved non-library template and its verified colors.');
    }
    await stage('FINAL_SHOP_IDENTITY', () => this.verifyShop(plan));
  }

  async verifiedArtworkSiblings(artworkSku: string, productSku: string, shop: { id: string; domain: string }) {
    const verified = new Map<string, ProductRead>();
    for (const journal of this.options.store.mockupifyArtworkJournals(artworkSku)) {
      const sku = journal.plan.correlation.productSku;
      if (sku === productSku || !supervisedBatch(journal.plan) ||
          journal.plan.review.shop.id !== shop.id || journal.plan.review.shop.domain !== shop.domain) continue;
      try {
        const identity = mockupifyCorrelation(masterInput.spreadsheetId, sku);
        const history = this.options.store.inspectMockupifyJournal(identity.correlationId);
        const assignment = journal.skuHandoff?.assignment;
        if (!assignment || assignment.artworkSku !== artworkSku) continue;
        const provenance = verifiedExport(assignment, history, identity);
        const detail = completedArchive(journal, provenance.provenance.exportId) ??
          await this.reads.getExport(provenance.provenance.exportId);
        if (!provenance.matchesExport(detail)) continue;
        const product = await readStableShopifyProduct({ product: id => this.options.shopify.productForExport(id) }, assignment.productId);
        if (!product) continue;
        const skuStage = pipelineSkuStage(product, journal.skuHandoff!);
        const initialSkus = new Map(journal.skuHandoff!.variants.map(variant => [variant.variantId, variant.currentSku]));
        const initialShape = skuStage === 'held' ? product : { ...product,
          tags: skuStage === 'hextom' ? [...product.tags, 'adjust'] : product.tags,
          variants: product.variants.map(variant => ({ ...variant, sku: initialSkus.get(variant.id ?? '') ?? null })),
        };
        const { expectedPlan } = pilotTagReadback(journal, detail, assignment.productId);
        if (checkProduct(initialShape, assignment.productId, expectedPlan, provenance.provenance.designId, detail.created,
          product.descriptionHtml === journal.plan.review.product.descriptionHtml)) verified.set(product.id, product);
      } catch (error) {
        if (!(error instanceof WorkerError)) throw error;
        // Unverified sibling evidence cannot suppress a duplicate candidate.
      }
    }
    return verified;
  }

  private async confirmBatch(journal: MockupifyJournal, expectedCount: number, stage = withoutBatchStages): Promise<number> {
    const { batchId, plan } = journal;
    const batches = (await stage('BATCH_READBACK', this.reads.listBatches)).filter(batch => batch.id === batchId || batch.name === plan.correlation.batchName);
    if (batchId === null || batchId === readApprovedMockupifyConfig().config.observedBatch.id || batches.length !== 1 ||
      batches[0]!.name !== plan.correlation.batchName || batches[0]!.id !== batchId || batches[0]!.designsCount !== expectedCount) {
      return stop('MOCKUPIFY_BATCH_MEMBERSHIP', 'The isolated batch ID, name or design count could not be confirmed.');
    }
    const designs = await stage('BATCH_MEMBERSHIP_READBACK', () => this.reads.listDesignEvidence(batchId));
    if (designs.length !== expectedCount) {
      stop('MOCKUPIFY_BATCH_MEMBERSHIP', 'The isolated batch has unexpected members.');
    }
    if (expectedCount === 1) assertDesign(designs[0]!, plan, batchId, journal.designId!);
    return batchId;
  }

  private isAcknowledgedStarsSiblingDesign(plan: SupervisedMockupifyPlan,
    design: Awaited<ReturnType<Reader['listDesigns']>>[number]) {
    return this.options.store.mockupifyArtworkJournals(plan.correlation.artworkSku).some(journal =>
      !!supervisedBatch(journal.plan) && journal.plan.correlation.productSku !== plan.correlation.productSku &&
      journal.plan.correlation.designReference === design.designReference && journal.plan.correlation.batchName === design.batchName &&
      journal.batchId === design.batchId && journal.designId === design.id && journal.plan.review.design.title === design.title &&
      (journal.claims.upload_design?.state === 'acknowledged' || journal.claims.upload_design?.state === 'recovered'));
  }

  private async confirmNewBatch(plan: SupervisedMockupifyPlan, stage = withoutBatchStages): Promise<void> {
    if ((await stage('FINAL_BATCH_COLLISION', this.reads.listBatches)).some(batch => batch.name === plan.correlation.batchName) ||
      (await stage('FINAL_DESIGN_COLLISION', () => this.reads.listDesigns())).some(design => design.designReference === plan.correlation.designReference ||
        design.batchName === plan.correlation.batchName ||
        !!supervisedBatch(plan) && design.title === plan.review.design.title && !this.isAcknowledgedStarsSiblingDesign(plan, design))) {
      stop('MOCKUPIFY_RECONCILIATION_REQUIRED', 'The correlation is already visible in Mockupify.');
    }
  }

  /**
   * General production-row registration, before any Mockupify POST.
   *
   * A local standing mockup approval is only an artwork-method approval.
   * Every product still needs a complete, fresh Phase C plan, Shopify/Mockupify
   * duplicate checks, exact shop identity and durable journal storage.
   */
  async registerProductionRow(plan: SupervisedMockupifyPlan, png: Uint8Array, approval?: ProductionRegistrationApproval,
    revalidatePhaseC?: (sku: string) => Promise<SupervisedMockupifyPlan>): Promise<MockupifyJournal> {
    if (this.mode !== 'production' || this.options.store.readOnly ||
        plan.mode !== 'production' || !plan.productionRow?.mockupAsset) {
      stop('PRODUCTION_ROLLOUT_DISABLED', 'General production registration requires a reviewed production-row plan and writable durable journal.');
    }
    if (!approval) stop('MOCKUPIFY_REGISTRATION_APPROVAL_REQUIRED', 'Supply separate owner approval for the exact local registration plan.');
    const reviewed = registrationApproval(approval, plan);
    const phaseC = requiresPhaseCReview(plan);
    const standing = plan.productionRow.registrationScope === standingRegistrationScope;
    if (standing) this.authorizeStandingPlan(plan);
    if (isRegistrationPilotSku(plan.correlation.productSku) !== (phaseC && !standing) || (phaseC && !revalidatePhaseC)) {
      stop('PHASE_C_REGISTRATION_SCOPE', 'Revalidate the exact pilot plan through the current Phase C registration preview.');
    }
    const stage = this.options.batchStage ?? withoutBatchStages;
    await stage('REGISTRATION_LOCAL_EVIDENCE', () => {
      assertProductionRowPlan(plan, phaseC);
      assertProductionMockupPreview(plan, png);
      if (!plan.productionRow?.mockupAsset?.preparation) assertCurrentMockupHandoff(plan, this.options.env.TEES4_ARTWORK_UPLOAD_JOURNAL);
      if (!this.options.store.hasVerifiedMockupifyDurability()) {
        stop('MOCKUPIFY_DURABLE_STORAGE_REQUIRED', 'Verify durable SQLite journal and backup recovery before production registration.');
      }
    });
    if (revalidatePhaseC) {
      await stage('REGISTRATION_PHASE_C', async () => assertSameRegistrationPlan(await revalidatePhaseC(plan.correlation.productSku), plan));
    }
    await stage('REGISTRATION_SOURCE_INITIAL', () => this.verifyPlanSource(plan, phaseC ? this.options.readSource : undefined));
    await stage('REGISTRATION_SHOP_IDENTITY', () => this.verifyShop(plan));
    await this.verifyCatalog(plan, stage);
    await this.confirmNewBatch(plan, stage);
    const duplicate = await inspectMockupifyShopifyDuplicates(plan, null, this.options.shopify, this.clock, stage, undefined,
      this.options.catalogCache, this.options.identityCatalog);
    if (!duplicate.coverage.complete || duplicate.candidateCount) {
      stop('SHOPIFY_EXPORT_DUPLICATE_CANDIDATES', 'Fresh complete Shopify scan without product candidates is required to register a production-row batch.');
    }
    const designs = await stage('REGISTRATION_DESIGN_COLLISION', () => this.reads.listDesigns());
    const exports = await stage('REGISTRATION_EXPORT_COLLISION', () => this.reads.listExports());
    if (designs.some(design => design.designReference === plan.correlation.designReference ||
        design.batchName === plan.correlation.batchName) ||
        exports.some(entry => entry.batch?.name === plan.correlation.batchName ||
          entry.status === 'generating_images' || entry.status === 'exporting')) {
      stop('MOCKUPIFY_RECONCILIATION_REQUIRED', 'Resolve existing or active Mockupify design/export operations before registering.');
    }
    // Recheck the physical Master Input row before the local durable journal
    // reservation. No external writes, even when registration succeeds.
    await stage('REGISTRATION_SOURCE_FINAL', () => this.verifyPlanSource(plan, phaseC ? this.options.readSource : undefined));
    return stage('REGISTRATION_JOURNAL_COMMIT', () => {
      if (standing) this.authorizeStandingPlan(plan);
      if (plan.productionRow?.mockupAsset?.preparation) assertProductionMockupPreview(plan, png);
      else assertCurrentMockupHandoff(plan, this.options.env.TEES4_ARTWORK_UPLOAD_JOURNAL);
      const now = this.clock();
      return this.options.store.registerMockupifyPlan(plan, phaseC ? now : undefined, { ...reviewed, at: now });
    });
  }

  private authorizeStandingPlan(plan: SupervisedMockupifyPlan) {
    if (!this.options.authorizeStandingPlan) {
      stop('PRODUCTION_ROLLOUT_DISABLED', 'Use the bounded standing-policy cycle for this plan.');
    }
    assertStandingColorScope(plan.correlation.mockupifyTemplateId, plan.catalogColors, plan.correlation.mockupifyColorIds);
    this.options.authorizeStandingPlan(plan);
  }

  private async verifyPhaseCOperationReview(id: string, evidence: unknown,
    verifyArtwork: (plan: SupervisedMockupifyPlan) => Promise<unknown>) {
    if (this.mode !== 'production' || !this.options.phaseCSupervised) {
      stop('PRODUCTION_ROLLOUT_DISABLED', 'Use the exact-SKU supervised Phase C review command.');
    }
    if (!this.options.store.hasVerifiedMockupifyDurability()) {
      stop('MOCKUPIFY_DURABLE_STORAGE_REQUIRED', 'Verify durable SQLite journal and backup recovery before reviewing.');
    }
    const current = this.options.store.getMockupifyJournal(id);
    const { plan, attestation } = reviewedPhaseCPlan(current, evidence, this.clock());
    assertReview(plan.source, plan.review);
    const stage = this.options.batchStage ?? withoutBatchStages;
    await this.verifyPlanSource(plan);
    await this.options.shopify.verifyExportPublicationAccess();
    const duplicates = await inspectMockupifyShopifyDuplicates(plan, null, this.options.shopify, this.clock, stage, undefined,
      this.options.catalogCache, this.options.identityCatalog);
    if (!duplicates.coverage.complete || duplicates.candidateCount) {
      stop('SHOPIFY_EXPORT_DUPLICATE_CANDIDATES', 'Complete Shopify coverage without duplicate candidates is required for provider review.');
    }
    await this.verifyCatalog(plan, stage);
    await this.confirmNewBatch(plan, stage);
    if ((await stage('FINAL_EXPORT_COLLISION', this.reads.listExports)).some(entry =>
      entry.batch?.name === plan.correlation.batchName || entry.status === 'generating_images' || entry.status === 'exporting')) {
      stop('MOCKUPIFY_RECONCILIATION_REQUIRED', 'Resolve matching or active exports before provider review.');
    }
    await stage('ARTWORK_FINAL', () => verifyArtwork(plan));
    await this.verifyPlanSource(plan);
    reviewedPhaseCPlan(current, evidence, this.clock());
    if (this.options.store.getMockupifyJournal(id).revision !== current.revision) {
      stop('MOCKUPIFY_FINALIZATION_CONFLICT', 'The registered plan changed during review. Inspect the current journal.');
    }
    return { plan, attestation, coverage: duplicates.coverage, revision: current.revision };
  }

  async previewPhaseCOperationReview(id: string, evidence: unknown,
    verifyArtwork: (plan: SupervisedMockupifyPlan) => Promise<unknown>) {
    if (!this.options.store.readOnly) stop('STARS_READ_ONLY_JOURNAL_REQUIRED', 'Use a read-only journal to preview the provider review.');
    return this.verifyPhaseCOperationReview(id, evidence, verifyArtwork);
  }

  async finalizePhaseCOperationReview(id: string, evidence: unknown,
    verifyArtwork: (plan: SupervisedMockupifyPlan) => Promise<unknown>) {
    if (this.options.store.readOnly) stop('PRODUCTION_ROLLOUT_DISABLED', 'Recording the provider review requires the isolated writable journal.');
    this.options.guardDispatch?.();
    const { plan, attestation, revision } = await this.verifyPhaseCOperationReview(id, evidence, verifyArtwork);
    this.options.guardDispatch?.();
    if (plan.productionRow?.registrationScope === standingRegistrationScope) this.authorizeStandingPlan(plan);
    return this.options.store.finalizeMockupifyPlan(plan, this.clock(), revision, attestation);
  }

  async dispatchElectricianBatch(plan: SupervisedMockupifyPlan, approval: MockupifyApproval): Promise<MockupifyJournal> {
    if (this.mode === 'dry_run' || this.mode !== plan.mode || !this.options.electricianBatchPreflight) {
      stop('MOCKUPIFY_ELECTRICIAN_PREFLIGHT_REQUIRED', 'Use the dedicated electrician batch workflow with a fresh execution preflight.');
    }
    assertElectricianBatchPlan(plan, this.clock());
    const unclaimed = unclaimedMockupifyJournal(plan, true);
    let existing: MockupifyJournal | undefined;
    try { existing = this.options.store.getMockupifyJournal(plan.correlation.correlationId); }
    catch (error) { if (!(error instanceof WorkerError) || error.code !== 'MOCKUPIFY_JOURNAL_NOT_FOUND') throw error; }
    if (existing?.claims.create_batch) stop('MOCKUPIFY_ALREADY_CLAIMED', 'This batch already has a durable claim. Reconcile it using reads.');
    if (existing && mockupifyDigest(existing) !== mockupifyDigest(unclaimed)) {
      stop('MOCKUPIFY_JOURNAL_CONFLICT', 'A different supervised journal already owns this assignment. Inspect it before proceeding.');
    }
    return this.dispatchOperation(unclaimed, 'create_batch', approval, undefined, !existing);
  }

  async dispatch(id: string, operation: MockupifyOperation, approval?: MockupifyApproval, png?: Uint8Array): Promise<MockupifyJournal> {
    if (this.mode === 'dry_run') stop('MOCKUPIFY_DRY_RUN', 'Dry-run mode bypasses all POST requests.');
    return this.dispatchOperation(this.options.store.getMockupifyJournal(id), operation, approval, png);
  }

  async dispatchElectricianExport(id: string, pilot: ElectricianExportPilot, approval: MockupifyApproval): Promise<MockupifyJournal> {
    if (this.mode === 'dry_run') stop('MOCKUPIFY_DRY_RUN', 'Dry-run mode bypasses all POST requests.');
    return this.dispatchOperation(this.options.store.getMockupifyJournal(id), 'start_export', approval, undefined, false, structuredClone(pilot));
  }

  async reviewStarsOperation(id: string, operation: MockupifyOperation, png?: Uint8Array) {
    if (this.mode === 'dry_run' || this.mode === 'production' && !this.options.store.readOnly) {
      stop('STARS_READ_ONLY_JOURNAL_REQUIRED', 'Use a read-only journal for a Stars operation preview.');
    }
    const journal = this.options.store.getMockupifyJournal(id);
    if (!supervisedBatch(journal.plan)) stop('STARS_PREFLIGHT_REQUIRED', 'Use an admitted Stars journal.');
    const { preview, remoteActive, checkWindow } = await this.prepareOperation(journal, operation, undefined, png, undefined, true);
    this.options.store.checkMockupifyOperationClaim(journal, operation, remoteActive, true);
    checkWindow();
    return preview;
  }

  private async prepareOperation(journal: MockupifyJournal, operation: MockupifyOperation,
    approval?: MockupifyApproval, png?: Uint8Array, pilot?: ElectricianExportPilot, previewOnly = false) {
    const { plan } = journal;
    const stage = supervisedBatch(plan) ? this.options.batchStage ?? batchStages() : plan.electricianBatch ? this.options.batchStage ?? withoutBatchStages :
      operation === 'start_export' && this.mode === 'production' ? batchStages() : withoutBatchStages;
    assertMockupifyOperationScope(journal, operation, pilot);
    const electricianUpload = !!plan.electricianBatch && operation === 'upload_design';
    const starsPreflight = supervisedBatch(plan) && this.options.starsPreflight;
    const starsObservation = starsPreflight ? structuredClone(starsPreflight.observation) : undefined;
    if (supervisedBatch(plan) && !starsObservation) stop('STARS_PREFLIGHT_REQUIRED', 'Use the dedicated Stars writer.');
    const checkStars = () => {
      if (starsObservation) assertStarsObservation(journal, operation, starsObservation, this.clock(), this.options.exportMarginMinutes);
    };
    if (plan.stars) assertStarsPlan(plan);
    if (plan.productionRow) {
      if (requiresPhaseCReview(plan) && !this.options.phaseCSupervised) {
        stop('PRODUCTION_ROLLOUT_DISABLED', 'Use the exact-SKU supervised Phase C command.');
      }
      assertProductionRowPlan(plan);
      if (plan.productionRow.registrationScope === standingRegistrationScope) this.authorizeStandingPlan(plan);
      if (!previewOnly && this.mode === 'production') {
        if (!this.options.authorizeProductionRow) stop('PRODUCTION_ROLLOUT_DISABLED', 'Use the reviewed production rollout command.');
        this.options.authorizeProductionRow();
      }
    }
    checkStars();
    const checkElectricianPlan = () => {
      if (plan.electricianBatch) {
        assertElectricianBatchPlan(plan, this.clock(), pilot?.connectionObservedAt ??
          (electricianUpload ? this.options.electricianUploadPreflight?.observedAt : undefined));
      }
    };
    if (plan.electricianBatch) {
      if (!pilot && (electricianUpload ? !this.options.electricianUploadPreflight : !this.options.electricianBatchPreflight)) {
        stop('MOCKUPIFY_ELECTRICIAN_PREFLIGHT_REQUIRED', 'Use the dedicated electrician workflow with a fresh execution preflight.');
      }
      checkElectricianPlan();
    } else if (this.mode === 'production' && !supervisedBatch(plan)) {
      assertElectricianPilotReviewOnly(journal.plan.source.productSku);
      assertElectricianPilotReviewOnly(journal.plan.correlation.productSku);
    }
    if (this.mode === 'production' && operation === 'start_export' && !journal.claims[operation]) requireExclusiveProductWrite(this.clock(), 'start_export', false);
    if (journal.claims[operation]) stop('MOCKUPIFY_ALREADY_CLAIMED', 'This operation already has a durable claim. Reconcile it using reads.');
    const preview = previewMockupifyOperation(journal, operation, pilot, starsObservation, this.options.exportMarginMinutes);
    const reviewedApproval = structuredClone(approval);
    if (!previewOnly) assertApproval(reviewedApproval, operation, preview.approvalDigest, this.clock());
    if (pilot && (reviewedApproval?.riskAcceptance !== electricianExportRiskAcceptance ||
        !this.options.shopify.exportFeaturedMedia ||
        !nonblank(pilot.connectionEvidence) || !nonblank(pilot.exclusiveBatchControlEvidence) ||
        pilot.marginMinutes !== this.options.exportMarginMinutes || !publicationSafety({ review: { ...plan.review, publicationSafety: pilot.observationWindow } }) ||
        !Array.isArray(pilot.expectedTags) || !pilot.expectedTags.every(nonblank) || new Set(pilot.expectedTags).size !== pilot.expectedTags.length ||
        journal.exportId !== null || journal.shopifyProductGid !== null || journal.observedProductGids.length ||
        journal.exportStatus !== 'unobserved' || journal.publicationObserved || journal.exportTerminal)) {
      stop('MOCKUPIFY_ELECTRICIAN_EXPORT_REVIEW', 'Reconcile any prior export and supply the exact owner risk acceptance and reviewed verification window.');
    }
    const checkDurability = () => {
      if (this.mode === 'production' && !this.options.store.hasVerifiedMockupifyDurability()) {
        stop('MOCKUPIFY_DURABLE_STORAGE_REQUIRED', 'Production requires verified durable journal and binding storage with tested restoration.');
      }
    };
    if (pilot) electricianExportSelections(plan);
    await stage('DURABILITY_INITIAL', checkDurability);
    if (plan.mode !== this.mode) stop('MOCKUPIFY_MODE_MISMATCH', 'The journal and dispatch mode must match.');
    assertReview(plan.source, plan.review, operation !== 'start_export' || !!pilot, plan.stars?.ownerRetailReview === true, usesRow15DispatchHold(plan));
    this.options.validatePlan?.(plan);
    const checkWindow = () => {
      if (!previewOnly && operation !== 'start_export') {
        assertProductionWindow(this.clock(), requestTimeout * 2, 'MOCKUPIFY_WINDOW');
      }
      if (starsObservation) return checkStars();
      if (operation !== 'start_export') return;
      const now = this.clock();
      const safety = pilot?.observationWindow ?? publicationSafety(plan);
      const margin = exportVerificationMargin(this.options.exportMarginMinutes, safety?.minimumMinutes);
      assertExportWindow(now, margin);

      if (!safety || !hasExportVerificationTime(now, safety.startsAt, safety.endsAt, margin)) {
        stop('MOCKUPIFY_PUBLICATION_WINDOW', 'The verified Hextom-safe window cannot cover the planned export and test.');
      }
      if (!pilot && this.mode === 'production' && plan.review.product.tags.includes('adjust')) {
        if ((plan.review.product.variants?.length ?? 0) > maxSkuBulkVariants) {
          stop('SKU_REPLACEMENT_BATCH_SIZE', 'The post-export variant set must fit in one Shopify mutation.');
        }
        const hold = safety.hextomHold;
        if (!hold || !nonblank(hold.source) || hold.noPendingWork !== true || hold.noInFlightWork !== true ||
          !Number.isSafeInteger(hold.verifiedAt) || hold.verifiedAt < safety.startsAt || hold.verifiedAt > now) {
          stop('SKU_HANDOFF_HEXTOM_HOLD_REQUIRED', 'Record a current provider-side Hextom hold through base-SKU verification before exporting an adjust-tagged product.');
        }
      }
    };
    checkWindow();
    const bytes = png && Buffer.from(png);
    if (operation === 'upload_design') {
      await stage('UPLOAD_ARTWORK_BYTES', () => {
        if (plan.productionRow?.mockupAsset) {
          assertProductionMockupPreview(plan, bytes ?? Buffer.alloc(0));
          if (!plan.productionRow.mockupAsset.preparation) assertCurrentMockupHandoff(plan, this.options.env.TEES4_ARTWORK_UPLOAD_JOURNAL);
        } else if (electricianUpload || starsObservation) {
          assertMockupifyPng(bytes ?? Buffer.alloc(0), plan.correlation.preparedArtworkSha256);
        } else {
          assertWriterArtwork(bytes ?? Buffer.alloc(0), plan.correlation.preparedArtworkSha256, plan.source, plan);
        }
      });
    }
    if (starsPreflight) await stage('ARTWORK_INITIAL', () => starsPreflight.verifyArtwork(plan));
    if (electricianUpload) await stage('PHASE_C', () => this.options.electricianUploadPreflight!.verify(journal));
    else if (plan.electricianBatch && !pilot) await stage('PHASE_C', () => this.options.electricianBatchPreflight!(plan));
    await stage('WRITER_SOURCE_INITIAL', () => this.verifyPlanSource(plan));
    if (starsObservation && operation !== 'start_export') {
      await this.options.shopify.verifyExportPublicationAccess();
      const siblings = await this.verifiedArtworkSiblings(plan.correlation.artworkSku, plan.correlation.productSku, plan.review.shop);
      const duplicates = await inspectMockupifyShopifyDuplicates(plan, null, this.options.shopify, this.clock, stage, siblings,
        this.options.catalogCache, this.options.identityCatalog);
      if (!duplicates.coverage.complete || duplicates.candidateCount) {
        stop('SHOPIFY_EXPORT_DUPLICATE_CANDIDATES', 'Complete Shopify coverage without duplicate candidates is required.');
      }
    }
    await this.verifyCatalog(plan, stage);
    let remoteActive: number[] = [];
    if (operation === 'create_batch') {
      await this.confirmNewBatch(plan, stage);
      if (starsObservation && (await stage('FINAL_EXPORT_COLLISION', this.reads.listExports)).some(entry =>
        entry.batch?.name === plan.correlation.batchName || entry.status === 'generating_images' || entry.status === 'exporting')) {
        stop('MOCKUPIFY_RECONCILIATION_REQUIRED', 'Reconcile the existing or active export before creating the isolated batch.');
      }
    } else if (operation === 'start_export') {
      await this.options.shopify.verifyExportPublicationAccess();
      // FINAL_EXPORT_COLLISION below always runs after the Shopify scan, before the claim.
    }

    if (operation !== 'create_batch' && !electricianUpload) await this.confirmBatch(journal, operation === 'start_export' ? 1 : 0);
    await stage('WRITER_SOURCE_FINAL', () => this.verifyPlanSource(plan));
    if (electricianUpload || starsObservation && operation === 'upload_design') {
      const designs = await stage('FINAL_DESIGN_COLLISION', () => this.reads.listDesigns());
      const exports = await stage('FINAL_EXPORT_COLLISION', this.reads.listExports);
      if (designs.some(design => design.designReference === plan.correlation.designReference ||
          (design.title === plan.review.design.title && (!starsObservation || !this.isAcknowledgedStarsSiblingDesign(plan, design))) ||
          design.batchId === journal.batchId || design.batchName === plan.correlation.batchName) ||
          exports.some(entry => entry.batch?.id === journal.batchId || entry.batch?.name === plan.correlation.batchName ||
            entry.status === 'generating_images' || entry.status === 'exporting')) {
        stop('MOCKUPIFY_RECONCILIATION_REQUIRED', 'Reconcile existing designs or exports before uploading to the isolated batch.');
      }
      await this.confirmBatch(journal, 0, stage);
    }
    if (operation === 'start_export') {
      // Require stable candidate coverage including independent variant changes.
      // A missing projection falls back to complete uncached detail verification.
      const duplicates = await inspectMockupifyShopifyDuplicates(plan, journal.designId!, this.options.shopify, this.clock, stage,
        starsObservation ? await this.verifiedArtworkSiblings(plan.correlation.artworkSku, plan.correlation.productSku, plan.review.shop) : undefined,
        undefined, this.options.identityCatalog);
      if (!duplicates.coverage.complete) stop('SHOPIFY_CATALOG_INCOMPLETE', 'Complete Shopify coverage is required immediately before claiming an export.');
      if (duplicates.candidateCount) stop('SHOPIFY_EXPORT_DUPLICATE_CANDIDATES', 'Reconcile existing Shopify candidates before claiming an export.');
      // The catalog scan can take minutes. Refresh the remote inventory and source before claiming.
      const exports = await stage('FINAL_EXPORT_COLLISION', this.reads.listExports);
      if (exports.some(entry => entry.batch?.id === journal.batchId || entry.batch?.name === plan.correlation.batchName)) {
        stop('MOCKUPIFY_RECONCILIATION_REQUIRED', 'An export already exists for the isolated batch.');
      }
      remoteActive = exports.filter(entry => entry.status === 'generating_images' || entry.status === 'exporting').map(entry => entry.id);
      await this.confirmBatch(journal, 1, stage);
      if (pilot || starsObservation) await this.verifyCatalog(plan, stage);
      await stage('WRITER_SOURCE_AFTER_DUPLICATE_SCAN', () => pilot ?
        verifyElectricianExportSource(plan, this.options.readSource ?? readMasterInputSupervisedRows) : this.verifyPlanSource(plan));
    }
    if (starsPreflight && (plan.productionRow || plan.correlation.productSku === starsRow15.productSku)) {
      await stage('ARTWORK_FINAL', () => starsPreflight.verifyArtwork(plan));
    }
    return { stage, preview, starsObservation, checkWindow, checkElectricianPlan, checkDurability,
      bytes, remoteActive, electricianUpload, reviewedApproval };
  }

  private async dispatchOperation(journal: MockupifyJournal, operation: MockupifyOperation,
    approval?: MockupifyApproval, png?: Uint8Array, register = false, pilot?: ElectricianExportPilot): Promise<MockupifyJournal> {
    if (reserved6240(journal)) stop('QUARANTINED_UNSETTLED', 'Historical operation cannot be dispatched.');
    if (this.options.completionOnly) stop('PHASE_C_COMPLETION_DISPATCH_FORBIDDEN', 'Completion-only execution cannot claim or dispatch a Mockupify mutation.');
    if (this.options.store.readOnly) stop('MOCKUPIFY_DRY_RUN', 'A read-only journal cannot dispatch.');
    const { plan } = journal;
    const { stage, preview, starsObservation, checkWindow, checkElectricianPlan, checkDurability,
      bytes, remoteActive, electricianUpload, reviewedApproval } =
      await this.prepareOperation(journal, operation, approval, png, pilot);
    if (operation === 'start_export' && this.options.beforeNewExport) {
      await stage('CANDIDATE_EXACT_EXPORT_GATE', () => this.options.beforeNewExport!(journal));
    }
    checkWindow();
    checkElectricianPlan();
    assertApproval(reviewedApproval, operation, preview.approvalDigest, this.clock());
    const claim: MockupifyClaim = {
      request: preview.request, requestDigest: preview.requestDigest, approval: reviewedApproval,
      state: 'dispatching', claimedAt: this.clock(), designId: journal.designId,
      ...(pilot ? { electricianExportPilot: pilot } : {}),
      ...(starsObservation ? { starsObservation } : {}),
    };
    const checkClaim = () => {
      this.options.guardDispatch?.();
      if (plan.productionRow && this.mode === 'production') this.options.authorizeProductionRow!();
      if (plan.productionRow?.registrationScope === standingRegistrationScope) this.authorizeStandingPlan(plan);
      checkWindow();
      if (plan.productionRow?.continuousCreation && starsObservation) {
        assertStarsObservation(journal, operation, starsObservation, this.clock(), this.options.exportMarginMinutes);
      }
      checkElectricianPlan();
      assertApproval(reviewedApproval, operation, preview.approvalDigest, this.clock());
    };
    const claimed = await stage('JOURNAL_CLAIM', () => {
      checkClaim();
      if (this.mode !== 'simulate') sharedBudget.reserve();
      if (register) this.options.store.registerMockupifyPlan(plan, this.clock());
      return this.options.store.claimMockupifyOperation(journal, claim, remoteActive, checkClaim);
    });
    let saved: MockupifyJournal;
    let exportAcknowledgment: ExportEvidence | undefined;
    try {
      await stage('DURABILITY_FINAL', checkDurability);
      if (this.mode !== 'simulate') sharedBudget.checkCooldown();
      this.options.guardDispatch?.();
      if (plan.productionRow && this.mode === 'production') this.options.authorizeProductionRow!();
      if (plan.productionRow?.registrationScope === standingRegistrationScope) this.authorizeStandingPlan(plan);
      checkWindow();
      if (plan.productionRow?.continuousCreation && starsObservation) {
        assertStarsObservation(journal, operation, starsObservation, this.clock(), this.options.exportMarginMinutes);
      }
      checkElectricianPlan();
      assertApproval(reviewedApproval, operation, preview.approvalDigest, this.clock());
    } catch (error) {
      this.options.store.abortUnsentMockupifyOperation(claimed, journal.claims, claim, this.clock());
      throw error;
    }
    try {
      const raw: unknown = await stage('POST', async signal => {
        const post = this.makePost(claim.request, bytes);
        if (starsObservation || (plan.electricianBatch && this.options.batchStage) || operation === 'start_export' && this.mode === 'production') post.signal = signal;
        guardUnattendedRequest();
        if (this.mode !== 'simulate') sharedBudget.checkCooldown();
        const response = await this.transport(new URL(claim.request.path, this.origin), post);
        if (response.status === 429) {
          if (this.mode !== 'simulate') sharedBudget.limited(response.headers.get('retry-after'));
          this.recordRateLimit(response);
        }
        if (response.status !== (operation === 'start_export' ? 202 : 201)) {
          await response.body?.cancel();
          stop('MOCKUPIFY_POST_HTTP', `Mockupify returned HTTP ${response.status}. Reconcile the claim using reads.`);
        }
        return response.json();
      });
      const outcome = { ...claimed };
      switch (operation) {
        case 'create_batch': {
          const batch = parseBatch(raw);
          if (batch.name !== plan.correlation.batchName || batch.designsCount !== 0 ||
            batch.id === readApprovedMockupifyConfig().config.observedBatch.id) {
            stop('MOCKUPIFY_BATCH_MEMBERSHIP', 'The batch acknowledgment does not establish a new isolated batch.');
          }
          outcome.batchId = batch.id;
          if (plan.electricianBatch || starsObservation) await this.confirmBatch(outcome, 0, stage);
          break;
        }
        case 'upload_design': {
          const design = parseDesignEvidence(raw);
          assertDesign(design, plan, journal.batchId!);
          outcome.designId = design.id;
          if (electricianUpload || starsObservation) await this.confirmBatch(outcome, 1, stage);
          break;
        }
        case 'start_export': {
          const detail = parseExportDetail(raw);
          if (detail.batch?.id !== journal.batchId || detail.batch?.name !== plan.correlation.batchName) {
            stop('MOCKUPIFY_EXPORT_MISMATCH', 'The export acknowledgment identifies an unexpected batch.');
          }
          exportAcknowledgment = detail;
          outcome.exportId = detail.id;
          outcome.observedProductGids = this.observedGids(detail);
          outcome.exportStatus = outcome.observedProductGids.length || detail.errors.length ||
            detail.status === 'finished' || detail.status === 'failed' ? 'held' : 'pending';
          break;
        }
      }
      saved = this.options.store.updateMockupifyJournal({
        ...outcome, claims: { ...claimed.claims, [operation]: { ...claim, state: 'acknowledged' } },
      }, { event: 'acknowledged', operation, at: this.clock(), ...this.remoteIds(outcome),
        ...(exportAcknowledgment ? { detail: exportAcknowledgment } : {}) });
    } catch (error) {
      const outcomeCode = error instanceof WorkerError ? error.code : 'MOCKUPIFY_POST_UNKNOWN';
      return this.options.store.updateMockupifyJournal({
        ...claimed, claims: { ...claimed.claims, [operation]: { ...claim, state: 'uncertain', outcomeCode } },
      }, { event: 'uncertain', operation, at: this.clock(), outcomeCode });
    }
    return saved;
  }

  private makePost(request: MockupifyPost, bytes: Buffer | undefined): RequestInit {
    const headers = new Headers({ Authorization: `Bearer ${this.credential}`, Accept: 'application/json' });
    let body: BodyInit;
    if ('json' in request) {
      headers.set('Content-Type', 'application/json');
      body = JSON.stringify(request.json);
    } else {
      const encoded = encodeMockupifyDesignMultipart(request, bytes!);
      headers.set('Content-Type', encoded.contentType);
      body = encoded.body;
    }
    return { method: 'POST', headers, body, redirect: 'error', signal: AbortSignal.timeout(requestTimeout) };
  }

  private remoteIds(journal: MockupifyJournal) {
    return { batchId: journal.batchId, designId: journal.designId, exportId: journal.exportId,
      shopifyProductGids: journal.observedProductGids };
  }

  private observedGids(detail: ExportEvidence): string[] {
    return [...new Set(detail.products.flatMap(entry => entry.shopifyProductGid ? [entry.shopifyProductGid] : []))];
  }

  async reconcile(id: string, proof?: MockupifyRecoveryEvidence): Promise<MockupifyJournal> {
    const journal = this.options.store.getMockupifyJournal(id);
    if (reserved6240(journal)) stop('QUARANTINED_UNSETTLED', 'Preserve the original uncertain claim.');
    const completion = this.options.completionOnly;
    if (completion && (id !== completion.correlationId || journal.exportId !== completion.exportId ||
        journal.claims.start_export?.state !== 'acknowledged')) {
      stop('PHASE_C_COMPLETION_EXPORT_REQUIRED', 'Reconcile only the exact acknowledged export selected for completion.');
    }
    if (journal.plan.mode === 'simulate' && this.mode !== 'simulate') {
      stop('MOCKUPIFY_MODE_MISMATCH', 'Simulation evidence requires the same fake transport.');
    }
    const { claims, plan } = journal;
    const operation = claims.start_export ? 'start_export' : claims.upload_design ? 'upload_design' : 'create_batch';
    const claim = claims[operation];
    assertMockupifyOperationScope(journal, operation, claim?.electricianExportPilot);
    if (!claim) return journal;
    if (claim.state === 'dispatching' && this.clock() - claim.claimedAt < requestTimeout) {
      stop('MOCKUPIFY_DISPATCH_IN_FLIGHT', 'Wait for the original dispatch to settle before reconciliation.');
    }
    if (operation === 'start_export') return this.reconcileExport(journal, claim);
    if (claim.state === 'acknowledged' || claim.state === 'recovered') return journal;

    const recoveringBatch = operation === 'create_batch';
    const batches = (await this.reads.listBatches()).filter(batch => batch.name === plan.correlation.batchName ||
      (!recoveringBatch && batch.id === journal.batchId));
    const batch = batches.length === 1 ? batches[0] : undefined;
    const designs = batch ? await this.reads.listDesignEvidence(batch.id) : [];
    let confirmedId: number | undefined;
    if (batch && batch.name === plan.correlation.batchName && batch.id !== readApprovedMockupifyConfig().config.observedBatch.id) {
      if (recoveringBatch && batch.designsCount === 0 && designs.length === 0) confirmedId = batch.id;
      if (!recoveringBatch && batch.id === journal.batchId && batch.designsCount === 1 && designs.length === 1) {
        try {
          assertDesign(designs[0]!, plan, batch.id);
          confirmedId = designs[0]!.id;
        } catch (error) {
          if (!(error instanceof WorkerError)) throw error;
        }
      }
    }
    const attested = proof && proof.operation === operation && confirmedId !== undefined && proof.remoteId === confirmedId &&
      proof.requestDigest === claim.requestDigest && nonblank(proof.by) && nonblank(proof.evidence) &&
      nonblank(proof.dispatcherStoppedEvidence) && (recoveringBatch || proof.artworkSha256 === plan.correlation.preparedArtworkSha256);
    const update = {
      ...journal, ...(attested && recoveringBatch ? { batchId: confirmedId! } : {}),
      ...(attested && !recoveringBatch ? { designId: confirmedId! } : {}),
      claims: { ...claims, [operation]: { ...claim, state: attested ? 'recovered' as const : claim.state } },
    };
    return this.options.store.updateMockupifyJournal(update, {
      event: attested ? 'recovered' : 'recovery_candidates', operation, at: this.clock(), batches, designs,
      ...(attested ? { proof } : {}),
    });
  }

  private async reconcileExport(journal: MockupifyJournal, claim: MockupifyClaim) {
    const assignment = journal.skuHandoff?.assignment;
    if (journal.automaticSkuClaim || assignment && this.options.store.shopifySkuJournal.hasProductDispatch(assignment.shopId, assignment.productId)) {
      // A downstream claim owns SKU and publication readback, including any uncertain result.
      return journal;
    }
    const pilot = claim.electricianExportPilot;
    const safety = supervisedBatch(journal.plan) && claim.starsObservation ? starsSafety(claim.starsObservation) : undefined;
    const windowContains = (time: number) => pilot ?
      time >= pilot.observationWindow.startsAt && time < pilot.observationWindow.endsAt :
      supervisedBatch(journal.plan) ? !!safety && time >= safety.startsAt && time < safety.endsAt : withinPublicationWindow(journal.plan, time);
    let exportId = journal.exportId;
    if (exportId === null) {
      const candidates = (await this.reads.listExports()).filter(entry => entry.batch?.id === journal.batchId);
      if (candidates.length !== 1) {
        return this.options.store.updateMockupifyJournal({ ...journal, exportStatus: 'held' },
          { event: 'export_candidates', at: this.clock(), candidates });
      }
      exportId = candidates[0]!.id;
    }
    const detail = await this.reads.getExport(exportId);
    if (this.options.completionOnly && (detail.id !== exportId || detail.batch?.id !== journal.batchId ||
        detail.batch.name !== journal.plan.correlation.batchName)) {
      stop('MOCKUPIFY_EXPORT_MISMATCH', 'The provider did not return the exact journal-bound export and batch.');
    }
    const continuous = journal.plan.productionRow?.continuousCreation === true;
    const related = detail.batch?.id === journal.batchId && detail.batch?.name === journal.plan.correlation.batchName &&
      Date.parse(detail.created) >= claim.claimedAt - 1000 && detail.products.length === 1 && relatedProduct(detail.products[0]!, journal);
    const entry = related ? detail.products[0]! : undefined;
    const selected = journal.plan.correlation.mockupifyColorIds;
    const subset = !!entry && entry.colorIds.length > 0 && new Set(entry.colorIds).size === entry.colorIds.length &&
      entry.colorIds.every(color => selected.includes(color));
    const authoritative = related && subset;
    const terminal = detail.status === 'finished' || detail.status === 'failed';
    const gids = [...new Set([...journal.observedProductGids, ...this.observedGids(detail)])];
    const observedAt = this.clock();
    const observed = this.options.store.updateMockupifyJournal({
      ...journal, exportId: authoritative ? exportId : journal.exportId,
      exportTerminal: journal.exportTerminal || (terminal && (authoritative || journal.exportId === exportId) &&
        detail.batch?.id === journal.batchId),
      exportStatus: !windowContains(observedAt) || journal.publicationObserved ||
        terminal || gids.length || detail.errors.length ||
        (detail.products.length > 0 && !authoritative) || detail.batch?.id !== journal.batchId ? 'held' : 'pending',
      shopifyProductGid: null, observedProductGids: gids,
      claims: { ...journal.claims, start_export: authoritative && journal.exportId === null ? { ...claim, state: 'recovered' } : claim },
    }, { event: 'mockupify_export_read', at: observedAt, detail });

    // Numeric IDs are lookup candidates. They never substitute for a provider-returned Product GID.
    const lookups = [...new Set(detail.products.flatMap(row => row.shopifyProductGid ? [row.shopifyProductGid] :
      row.shopifyProductId ? [`gid://shopify/Product/${row.shopifyProductId}`] : []))];
    if (!lookups.length) {
      return !pilot && terminal ? this.options.store.updateMockupifyJournal(observed, { event: 'sku_handoff_held',
        at: this.clock(), skuHandoffIssue: 'SKU_HANDOFF_EXPORT_PRODUCT_GID_MISSING' }) : observed;
    }
    const verified: { gid: string; metadataMatches: boolean; metadataIssues?: string[]; initialDescriptionMatches?: boolean;
      tagApproval?: ReturnType<typeof pilotTagReadback>['tagApproval'];
      snapshot: ProductRead | null; issue?: string; artwork?: { acknowledgedUploadSha256: string; exactExportDesign: boolean;
        featuredMedia: Awaited<ReturnType<ShopifyReadonlyClient['exportFeaturedMedia']>>; renderedArtworkBytesVerified: false } }[] = [];
    let shop;
    let publicationObserved = journal.publicationObserved ?? false;
    try {
      shop = await this.verifyShop(journal.plan);
      for (const gid of lookups) {
        try {
          const shopify = await readStableShopifyProduct({ product: async id => {
            const snapshot = await this.options.shopify.productForExport(id);
            publicationObserved ||= snapshot.hasSalesChannelPublication === true || snapshot.publishedAt !== null;
            return snapshot;
          } }, gid);
          const review = journal.plan.review;
          const html = shopify?.descriptionHtml;
          const initialDescriptionMatches = typeof html === 'string' && (pilot ? matchesInitialDescription(html, review.design.description) : review.expectedInitialDescription ?
            hasUploadedDescriptionReview(review) && matchesInitialDescription(html, review.expectedInitialDescription.text) :
            (html === review.product.descriptionHtml ||
              (planHasApprovedDescription(journal.plan) && matchesInitialDescription(html, review.design.description))));
          const linked = authoritative && entry?.shopifyProductGid === gid;
          const artwork = pilot && linked && shopify ? { acknowledgedUploadSha256: journal.plan.artwork.preparedSha256,
            exactExportDesign: true, featuredMedia: await this.options.shopify.exportFeaturedMedia?.(gid).catch(() => null) ?? null,
            renderedArtworkBytesVerified: false as const } : undefined;
          const readback = linked && !pilot ? pilotTagReadback(journal, detail, gid) : undefined;
          const expectedPlan = pilot ? { ...journal.plan, review: { ...review, product: { ...review.product, title: electricianPilot.title,
            tags: pilot.expectedTags, variants: electricianExportSelections(journal.plan).flatMap(color => color.sizes.map(size => ({
              options: { Color: color.name, Size: size }, price: color.approvedPrice }))) } } } : readback?.expectedPlan ?? journal.plan;
          verified.push({ gid, initialDescriptionMatches, snapshot: shopify,
            ...(readback?.tagApproval ? { tagApproval: readback.tagApproval } : {}),
            metadataIssues: linked ? productReadbackIssues(shopify, gid, expectedPlan, entry.design.id, detail.created,
              initialDescriptionMatches, !pilot) : ['EXPORT_PRODUCT_LINKAGE'],
            ...(artwork ? { artwork } : {}), metadataMatches: linked &&
              checkProduct(shopify, gid, expectedPlan, entry.design.id, detail.created, initialDescriptionMatches, !pilot) });
        } catch (error) {
          publicationObserved ||= error instanceof WorkerError && error.code === 'SHOPIFY_PUBLICATION_CHANGED';
          verified.push({ gid, metadataMatches: false, snapshot: null,
            issue: error instanceof WorkerError ? error.code : 'SHOPIFY_READ_FAILED' });
        }
      }
      await this.verifyShop(journal.plan);
    } catch (error) {
      const event = { event: 'shopify_reconciliation_held', at: this.clock(),
        issue: error instanceof WorkerError ? error.code : 'SHOPIFY_READ_FAILED', publicationObserved };
      return publicationObserved ? this.options.store.holdMockupifyPublication(journal.plan.correlation.correlationId, event) :
        this.options.store.updateMockupifyJournal(observed, event);
    }
    const gid = entry?.shopifyProductGid;
    const now = this.clock();
    const withinWindow = windowContains(observedAt) && windowContains(now);
    const exactProduct = !publicationObserved && authoritative && detail.status === 'finished' && detail.errors.length === 0 &&
      entry?.status === 'created' && sameColors(entry.colorIds, selected) && !!gid && gids.length === 1 &&
      verified.length === 1 && verified[0]!.gid === gid;
    const linkedProduct = withinWindow && exactProduct;
    const matches = linkedProduct && verified[0]!.metadataMatches;
    const readback = verified[0];
    // The original safety interval still controls handoff. A restarted cycle may
    // independently verify a product created inside that interval after it expires.
    const creationVerification = continuous && exactProduct && readback?.metadataMatches && readback.snapshot &&
      windowContains(claim.claimedAt) && windowContains(Date.parse(readback.snapshot.createdAt)) ?
      { productGid: gid, exportId, verifiedAt: now, journalRevision: observed.revision + 1 } : undefined;
    const ready = !pilot && matches;
    const event = { event: 'shopify_reconciliation', at: now, shop, verified, withinPublicationWindow: withinWindow,
      ...(creationVerification ? { creationVerification } : {}),
      ...(!withinWindow ? { issue: 'MOCKUPIFY_PUBLICATION_WINDOW' } : {}), publicationObserved, ready,
      ...(pilot ? { pilotReviewRequired: true, pilotReadbackMatches: matches && verified[0]?.snapshot?.hasSalesChannelPublication === false &&
        verified[0]?.artwork?.featuredMedia?.mediaContentType === 'IMAGE' && verified[0]?.artwork?.featuredMedia?.status === 'READY' } : {}) };
    if (publicationObserved) {
      return this.options.store.holdMockupifyPublication(journal.plan.correlation.correlationId, event);
    }
    const result: MockupifyJournal = {
      ...observed, shopifyProductGid: ready ? gid : null,
      exportStatus: ready ? 'validated_for_binding_review' : 'held',
      ...(creationVerification ? { shopifyCreationVerification: creationVerification } : {}),
    };
    if (!ready && linkedProduct && journal.plan.productionRow?.continuousCreation && gid && entry && readback?.snapshot) {
      const issues = creationQualityIssues(readback.snapshot, gid, journal.plan, entry.design.id, detail.created,
        readback.initialDescriptionMatches === true);
      if (issues.length) return this.options.store.updateMockupifyJournal({ ...result,
        creationQualityReview: { productGid: gid, issues } }, { ...event, creationQualityReview: { productGid: gid, issues } });
    }
    if (!ready || !verified[0]?.snapshot) return this.options.store.updateMockupifyJournal(result,
      !pilot && terminal ? { ...event, skuHandoffStatus: 'HELD_FOR_REVIEW', skuHandoffIssue: 'SKU_HANDOFF_EXPORT_READBACK_UNVERIFIED' } : event);
    let handoff;
    try {
      if (this.options.allowMovedCompletionSource && this.options.completionOnly && this.options.readSource) {
        resolveRegisteredSheetSource(journal.plan, await this.options.readSource());
      } else {
        await this.verifyPlanSource(journal.plan);
      }
      if (!windowContains(this.clock())) stop('MOCKUPIFY_PUBLICATION_WINDOW', 'The reviewed interval expired before the SKU handoff.');
      handoff = postExportSkuHandoff(result, verified[0].snapshot, exportId);
    } catch (error) {
      return this.options.store.updateMockupifyJournal({ ...result, shopifyProductGid: null, exportStatus: 'held' },
        { ...event, skuHandoffStatus: 'HELD_FOR_REVIEW', skuHandoffIssue: error instanceof WorkerError ? error.code : 'SKU_HANDOFF_READ_FAILED' });
    }
    delete result.creationQualityReview;
    return this.options.store.recordPostExportSkuHandoff(result, handoff, event);
  }
}
