import { createHash } from 'node:crypto';
import type { MockupifyPreparationRecord, parsePhaseCMockupifyInput } from './mockupify-preparation.js';
import { WorkerError } from './model.js';

export const electricianUploadBatchId = 6139;
export const electricianExportDesignId = 70279;
export const electricianBatchName = 'tees4-2bc2130b15f534bdaa8f7bbc78399bb3';
export const electricianBatchRequestDigest = 'd0ecf3f772f17edaa435decb703cf63577fc0967777ce8db0677517c5cf87c54';
export const electricianExportRequestDigest = '950fd8852b14ee494f837f82bf6a458c7fd56e996c4dc87178335bbec4a21f16';
export const electricianExportRiskAcceptance = 'I approve one Electrician test export. Mockupify may publish it immediately and initial Shopify retail prices are unverified.';

export interface ElectricianExportPilot {
  connectionObservedAt: number;
  connectionEvidence: string;
  exclusiveBatchControlEvidence: string;
  observationWindow: MockupifyReview['publicationSafety'];
  marginMinutes: number;
  expectedTags: string[];
}

export const mockupifyOperations = ['create_batch', 'upload_design', 'start_export'] as const;
export type MockupifyOperation = typeof mockupifyOperations[number];

export interface SupervisedDesignFields {
  title: string;
  description: string;
  extra_title: string;
  search_tags: string;
  vendor: string;
  extra_price: string;
}

export interface SupervisedSourceRow {
  sourceRow: number;
  sheetArtworkName: string | null;
  title: string | null;
  description: string | null;
  vendor: string | null;
  tags: string | null;
  garment: string | null;
  rawColors: string | null;
  productSku: string | null;
  artworkSku: string | null;
  completion: string | null;
}

export interface MockupifyReview {
  artworkRegistryName: string;
  designerAttribution: string;
  artworkNameResolution?: string;
  design: SupervisedDesignFields;
  shop: { id: string; domain: string; connectionEvidence: string };
  product: {
    title: string;
    descriptionHtml: string;
    vendor: string;
    tags: string[];
    variants: { options: Record<string, string>; price: string }[];
    status: 'ACTIVE';
  };
  exclusiveBatchControlEvidence: string;
  initialDescriptionEvidence?: string;
  expectedInitialDescription?: {
    source: 'uploaded_design_only';
    text: string;
    evidence: string;
  };
  variantOptionsEvidence?: string;
  publicationSafety: {
    evidence: string;
    startsAt: number;
    endsAt: number;
    minimumMinutes: number;
    hextomHold?: { source: string; verifiedAt: number; noPendingWork: true; noInFlightWork: true };
  };
}

export type MockupifyReviewInput = Omit<MockupifyReview, 'product' | 'publicationSafety' | 'exclusiveBatchControlEvidence'> & {
  product: Omit<MockupifyReview['product'], 'title' | 'descriptionHtml' | 'variants'> & {
    title: string | null;
    descriptionHtml: string | null;
    variants: { options: Record<string, string>; price: string | null }[] | null;
  };
  exclusiveBatchControlEvidence: string | null;
  publicationSafety: MockupifyReview['publicationSafety'] | null;
};

export interface MockupifyExportReviewInput {
  descriptionSourceEvidence: string;
  variantOptionsEvidence: string;
  publicationSafety: MockupifyReview['publicationSafety'];
}

export function hasUploadedDescriptionReview(review: MockupifyReviewInput): boolean {
  const expected = review.expectedInitialDescription;
  return expected?.source === 'uploaded_design_only' && !!expected.evidence.trim() &&
    !!expected.text.trim() && expected.text === review.design.description &&
    review.product.descriptionHtml === null && review.initialDescriptionEvidence === undefined;
}

export function unresolvedMockupifyReview(review: MockupifyReviewInput, operation: MockupifyOperation = 'start_export'): string[] {
  const missing: string[] = [];
  if (operation === 'start_export') {
    if (review.expectedInitialDescription) {
      if (!hasUploadedDescriptionReview(review)) missing.push('expectedInitialDescription');
      if (!review.variantOptionsEvidence?.trim()) missing.push('variantOptionsEvidence');
    } else {
      if (!review.product.descriptionHtml?.trim()) missing.push('product.descriptionHtml');
      if (!review.initialDescriptionEvidence?.trim()) missing.push('initialDescriptionEvidence');
    }
    if (!review.publicationSafety) missing.push('publicationSafety');
    if (!review.product.title?.trim()) missing.push('product.title');
    if (!review.product.variants?.length) missing.push('product.variants');
  }
  if (!review.exclusiveBatchControlEvidence?.trim()) missing.push('exclusiveBatchControlEvidence');
  return missing;
}

export function assertMockupifyOperationReview(journal: MockupifyJournal, operation: MockupifyOperation, pilot?: ElectricianExportPilot): void {
  assertMockupifyOperationScope(journal, operation, pilot);
  if (operation === 'start_export' && pilot) {
    assertElectricianExportIdentity(journal);
    return;
  }
  if (journal.plan.electricianBatch && operation === 'upload_design') assertElectricianUploadJournal(journal);
  const missing = unresolvedMockupifyReview(journal.plan.review, operation)
    .filter(key => key !== 'publicationSafety' || !usesRow15DispatchHold(journal.plan));
  if (missing.length) {
    throw new WorkerError('MOCKUPIFY_PENDING_REVIEW', `Supply verified evidence for ${missing.join(', ')} before ${operation}.`);
  }
  if (operation === 'start_export' && journal.registrationState === 'pending_review') {
    throw new WorkerError('MOCKUPIFY_PENDING_REVIEW', 'Finalize the Shopify export review before approving or claiming an export.');
  }
}

export function assertMockupifyOperationScope(journal: MockupifyJournal, operation: MockupifyOperation, pilot?: ElectricianExportPilot): void {
  const { plan } = journal;
  if (requiresPhaseCReview(plan) &&
      (journal.registrationState !== 'finalized' || !journal.phaseCOperationReview)) {
    throw new WorkerError('MOCKUPIFY_PENDING_REVIEW', 'Record independent Shopify output and provider review for this Phase C journal first.');
  }
  if (pilot && (!plan.electricianBatch || operation !== 'start_export') || plan.electricianBatch && operation === 'start_export' && !pilot) {
    throw new WorkerError('MOCKUPIFY_ELECTRICIAN_BATCH_ONLY', 'The electrician journal does not authorize exports.');
  }
}

export interface StarsProviderObservation {
  correlationId: string; shopId: string; shopDomain: string; batchId: number | null; designId: number | null;
  observedAt: number; connectionEvidence: string; exclusiveBatchControlEvidence: string;
  publication?: { verifiedAt: number; evidence: string; livePublications: 0; stagedPublications: 0 };
  hextom?: { verifiedAt: number; holdUntil: number; evidence: string; verifiedBy: string;
    paused: true; noPendingWork: true; noInFlightWork: true };
  creationWindow?: { approvedAt: number; expiresAt: number; owner: string; evidence: string; templateIds: number[] };
  creationIsolation?: { verifiedAt: number; validUntil: number; evidence: string; verifiedBy: string; templateIds: number[];
    publicationTasksExcluded: true; skuAndTagTasksExcluded: true; noPendingWork: true; noInFlightWork: true };
}

export const phaseCRegistrationScope = 'christmas-kittens-phase-c-v1';
export const standingRegistrationScope = 'master-input-standing-phase-c-v1';

export function requiresPhaseCReview(plan: SupervisedMockupifyPlan) {
  const scope = plan.productionRow?.registrationScope;
  return scope === phaseCRegistrationScope || scope === standingRegistrationScope;
}
export type ProductionRegistrationApproval = {
  scope: 'local_registration_only'; planDigest: string; approvedBy: string; evidence: string;
};

export interface SupervisedMockupifyPlan {
  mode: 'simulate' | 'production';
  correlation: Omit<MockupifyPreparationRecord, 'supplierStyle' | 'supplierColorCodes'> &
    Partial<Pick<MockupifyPreparationRecord, 'supplierStyle' | 'supplierColorCodes'>> &
    { namedColors?: { name: string; mockupifyColorId: number }[] };
  stars?: { phaseCPlanDigest: string; artworkApprovalDigest: string; exportEvidenceDigest: string; variation: string; namedColorEvidenceDigest?: string; ownerRetailReview?: true };
  productionRow?: { phaseCPlanDigest: string; artworkApprovalDigest: string; exportEvidenceDigest: string;
    preparationEvidenceDigest: string; variation: string; registrationScope?: typeof phaseCRegistrationScope | typeof standingRegistrationScope;
    standingPolicyDigest?: string; continuousCreation?: true; finalSkuPolicy?: 'product-color-v1'; mockupAsset?: {
      status: 'MOCKUP_ASSET_METHOD_APPROVED'; policy: 'mockup-only-resize-palette-v1';
      mockupSha256: string; productionSha256?: string; driveFileId?: string;
      preparation?: import('./mockupify-preparation-worker.js').PreparationReceipt;
      variation: string; width: number; height: number; bytes: number; originalVersion?: string;
    } };
  electricianBatch?: { phaseCPlanDigest: string; connectionObservedAt: number };
  source: SupervisedSourceRow;
  sourceEvidence?: string;
  review: MockupifyReviewInput;
  colors: ReturnType<typeof parsePhaseCMockupifyInput>['colors'];
  catalogColors: { id: number; name: string; price: string; sizes: string[] }[];
  artwork: ReturnType<typeof parsePhaseCMockupifyInput>['png'];
}

export function usesRow15DispatchHold(plan: SupervisedMockupifyPlan) {
  return !!plan.stars && plan.correlation.productSku === '9412568726-202' && plan.review.publicationSafety === null;
}

export function supervisedBatch(plan: SupervisedMockupifyPlan) {
  return plan.stars ?? plan.productionRow;
}

export type MockupifyPost =
  | { operation: 'create_batch'; path: '/api/batches/'; json: { name: string } }
  | { operation: 'upload_design'; path: '/api/designs/'; fields: SupervisedDesignFields & {
    batch: number; design_id: string }; file: { name: 'review.png'; type: 'image/png'; sha256: string } }
  | { operation: 'start_export'; path: '/api/exports/'; json: { batch: number; colors: number[] } };

export interface MockupifyApproval {
  operation: MockupifyOperation;
  digest: string;
  by: string;
  evidence: string;
  expiresAt: number;
  riskAcceptance?: string;
}

export interface MockupifyClaim {
  request: MockupifyPost;
  requestDigest: string;
  approval: MockupifyApproval;
  claimedAt: number;
  budgetSequence?: number;
  designId: number | null;
  state: 'dispatching' | 'uncertain' | 'acknowledged' | 'recovered';
  outcomeCode?: string;
  electricianExportPilot?: ElectricianExportPilot;
  starsObservation?: StarsProviderObservation;
}

export interface PostExportSkuHandoff {
  exportId: number;
  productSnapshotDigest: string;
  completionIdentityDigest?: string;
  completionDescriptionPrefix?: { length: number; digest: string };
  priceReview?: 'owner';
  assignment: { spreadsheetId: string; rowNumber: number; productSku: string; artworkSku: string; shopId: string; productId: string };
  variants: { variantId: string; color: string; size: string; currentSku: string; targetSku: string }[];
}

export type PhaseCOperationReview = { registeredPlanDigest: string; evidenceDigest: string; by: string; evidence: string; observedAt: number };

export interface MockupifyJournal {
  phaseCOperationReview?: PhaseCOperationReview;
  plan: SupervisedMockupifyPlan;
  registrationState?: 'pending_review' | 'finalized';
  revision: number;
  batchId: number | null;
  designId: number | null;
  exportId: number | null;
  exportTerminal: boolean;
  exportStatus: 'unobserved' | 'pending' | 'held' | 'validated_for_binding_review';
  observedProductGids: string[];
  shopifyProductGid: string | null;
  publicationObserved?: boolean;
  shopifyCreationVerification?: { productGid: string; exportId: number; verifiedAt: number; journalRevision: number };
  creationQualityReview?: { productGid: string; issues: string[] };
  skuHandoff?: PostExportSkuHandoff;
  trackedCompletion?: {
    key: string; verificationDigest: string; firstVerifiedAt: number; backlogVerifiedAt: number; completedAt?: number;
  };
  directFinalization?: {
    digest: string;
    claimedAt: number;
    publishedAt: string | null;
    verifiedAt?: number;
  };
  automaticSkuClaim?: { at: number; policyDigest: string; requestDigest: string; holdDigest?: string; productionWindowDigest?: string;
    owner: string; approvalReference: string; pilotPlanId: string; installationId: string };
  claims: Partial<Record<MockupifyOperation, MockupifyClaim>>;
}

export function assertElectricianBatchAcknowledged(journal: MockupifyJournal): void {
  const batch = journal.claims.create_batch;
  if (!journal.plan.electricianBatch || journal.batchId !== electricianUploadBatchId ||
      journal.plan.correlation.batchName !== electricianBatchName || batch?.state !== 'acknowledged' ||
      batch.approval.operation !== 'create_batch' || batch.requestDigest !== electricianBatchRequestDigest ||
      mockupifyRequestDigest(batch.request) !== electricianBatchRequestDigest) {
    throw new WorkerError('MOCKUPIFY_ELECTRICIAN_UPLOAD_PREREQUISITE', 'Verify the acknowledged electrician Batch 6139 and its journal.');
  }
}

export function assertElectricianUploadJournal(journal: MockupifyJournal): void {
  assertElectricianBatchAcknowledged(journal);
  if (journal.designId !== null || journal.exportId !== null || journal.claims.start_export ||
      journal.shopifyProductGid !== null || journal.observedProductGids.length) {
    throw new WorkerError('MOCKUPIFY_ELECTRICIAN_UPLOAD_PREREQUISITE', 'Verify the electrician journal has no resulting design or export.');
  }
}

export function assertElectricianExportIdentity(journal: MockupifyJournal): void {
  assertElectricianBatchAcknowledged(journal);
  const { plan } = journal;
  const upload = journal.claims.upload_design;
  const expectedUpload: MockupifyPost = { operation: 'upload_design', path: '/api/designs/',
    fields: { ...plan.review.design, batch: electricianUploadBatchId, design_id: plan.correlation.designReference },
    file: { name: 'review.png', type: 'image/png', sha256: plan.correlation.preparedArtworkSha256 } };
  const request: MockupifyPost = { operation: 'start_export', path: '/api/exports/',
    json: { batch: electricianUploadBatchId, colors: plan.correlation.mockupifyColorIds } };
  const colors = plan.catalogColors;
  if (journal.designId !== electricianExportDesignId || plan.correlation.mockupifyTemplateId !== 10679 ||
      plan.source.productSku !== '7392638536-202' || plan.source.artworkSku !== '7392638536' || plan.source.sourceRow !== 11 ||
      upload?.state !== 'acknowledged' || upload.approval.operation !== 'upload_design' ||
      upload.requestDigest !== mockupifyRequestDigest(expectedUpload) || mockupifyRequestDigest(upload.request) !== upload.requestDigest ||
      mockupifyRequestDigest(request) !== electricianExportRequestDigest || colors.length !== 18 ||
      colors.some((color, i) => color.id !== plan.correlation.mockupifyColorIds[i] || !color.sizes.length ||
        new Set(color.sizes).size !== color.sizes.length || color.sizes.some(size => !size.trim() || size.trim() !== size)) ||
      colors.reduce((count, color) => count + color.sizes.length, 0) !== 140) {
    throw new WorkerError('MOCKUPIFY_ELECTRICIAN_EXPORT_PREREQUISITE', 'The export requires the exact acknowledged electrician batch, design, request and 140-variant selection.');
  }
}

export function unclaimedMockupifyJournal(plan: SupervisedMockupifyPlan, pending = false): MockupifyJournal {
  return { plan, ...(pending ? { registrationState: 'pending_review' as const } : {}), revision: 0,
    batchId: null, designId: null, exportId: null, exportTerminal: false, exportStatus: 'unobserved',
    observedProductGids: [], shopifyProductGid: null, claims: {} };
}

export function sha256(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex');
}

export function mockupifyInitialSku(designId: number, color: string, size: string): string {
  return `${designId}-${color}-${size}`;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    return '{' + entries.map(([key, item]) => JSON.stringify(key) + ':' + canonicalJson(item)).join(',') + '}';
  }
  return JSON.stringify(value);
}

export function mockupifyDigest(value: unknown): string {
  return sha256(canonicalJson(value));
}

export function mockupifyRequestDigest(request: MockupifyPost): string {
  return mockupifyDigest({ method: 'POST', request });
}
