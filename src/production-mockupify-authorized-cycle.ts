import { productionStage } from './process-diagnostics.js';
import { quarantine6240, reserved6240 } from './quarantine-6240.mjs';
import { isAbsolute } from 'node:path';
import { integer, object, onlyKeys, requiredText } from './config.js';
import { mockupifyDigest, mockupifyRequestDigest } from './mockupify-writer-model.js';
import type { MockupifyJournal, MockupifyOperation } from './mockupify-writer-model.js';
import { previewMockupifyOperation } from './mockupify-writer.js';
import type { SupervisedMockupifyWriter } from './mockupify-writer.js';
import { WorkerError } from './model.js';
import { nextProductionMockupifyOperation } from './production-mockupify-operation-sequencer.js';
import { isRegistrationPilotSku } from './production-mockupify-registration.js';
import type { StarsProviderObservation, SupervisedSourceRow } from './mockupify-writer-model.js';
import type { PipelineEntry } from './production-pipeline.js';
import { assertExportWindow, ProductionWriteDeferred, sameProductionWindow, unattendedDeferredUntil } from './production-schedule.js';

const firstPilotSku = '7216454957-320';
const week = 7 * 24 * 60 * 60_000;
const digest = (value: unknown, name: string) => {
  const text = requiredText(value, name);
  if (!/^[a-f0-9]{64}$/u.test(text)) throw new WorkerError('PHASE_C_POLICY_INVALID', 'Supply a reviewed SHA-256 digest.');
  return text;
};

export function parseAuthorizedCyclePolicy(value: unknown, now: number) {
  const row = object(value, 'Owner Phase C automation policy');
  onlyKeys(row, ['schemaVersion', 'enabled', 'owner', 'evidence', 'shopId', 'approvedAt', 'expiresAt', 'pilot', 'targets'], 'Owner Phase C automation policy');
  const approvedAt = integer(row.approvedAt, 'Policy approval time', 1, now);
  const expiresAt = integer(row.expiresAt, 'Policy expiration', now + 1, approvedAt + week);
  if (row.schemaVersion !== 1 || row.enabled !== true || !Array.isArray(row.targets) || !row.targets.length || row.targets.length > 3) {
    throw new WorkerError('PHASE_C_POLICY_INVALID', 'Enable an exact, time-limited policy for up to three reviewed follow-up products.');
  }
  const pilot = object(row.pilot, 'Verified supervised pilot');
  onlyKeys(pilot, ['productSku', 'exportId', 'productGid'], 'Verified supervised pilot');
  if (pilot.productSku !== firstPilotSku) throw new WorkerError('PHASE_C_POLICY_INVALID', 'Bind the verified Christmas Kittens Adult Hoodie pilot.');
  const targets = row.targets.map(value => {
    const target = object(value, 'Exact reviewed Phase C target');
    onlyKeys(target, ['productSku', 'planDigest', 'observation'], 'Exact reviewed Phase C target');
    const productSku = requiredText(target.productSku, 'Exact Product SKU');
    const observation = requiredText(target.observation, 'Absolute current provider observation path');
    if (!isRegistrationPilotSku(productSku) || productSku === firstPilotSku || !isAbsolute(observation)) {
      throw new WorkerError('PHASE_C_POLICY_INVALID', 'Authorize distinct follow-up pilot products with an absolute independent observation path.');
    }
    return { productSku, planDigest: digest(target.planDigest, 'Finalized execution plan digest'), observation };
  });
  if (new Set(targets.map(target => target.productSku)).size !== targets.length) {
    throw new WorkerError('PHASE_C_POLICY_INVALID', 'The same Product SKU cannot appear twice in the policy.');
  }
  return { approvedAt, expiresAt, owner: requiredText(row.owner, 'Approving owner'),
    evidence: requiredText(row.evidence, 'Owner authorization reference'), shopId: requiredText(row.shopId, 'Exact Shopify shop GID'),
    pilot: { productSku: firstPilotSku, exportId: integer(pilot.exportId, 'Verified export ID', 1, Number.MAX_SAFE_INTEGER),
      productGid: requiredText(pilot.productGid, 'Verified Shopify Product GID') }, targets };
}

export type AuthorizedCyclePolicy = ReturnType<typeof parseAuthorizedCyclePolicy>;

export function isSkippableAdmissionIssue(issue: string | null) {
  return issue !== null && rowAdmissionHolds.has(issue);
}

const rowAdmissionHolds = new Set([
  'ARTWORK_GARMENT_MAPPING_REQUIRED', 'ARTWORK_ANIMATED_PNG', 'ARTWORK_PNG_INVALID', 'ARTWORK_PNG_INSPECTION_LIMIT', 'ARTWORK_LOSSY_PALETTE_REQUIRED',
  'MOCKUPIFY_PREPARATION_INVALID', 'MOCKUPIFY_PNG_EVIDENCE_MISMATCH', 'MOCKUPIFY_PREVIEW_PIXEL_LIMIT',
  'MOCKUPIFY_PREVIEW_DENSITY_REQUIRED',
  'MOCKUPIFY_PREVIEW_ENCODING', 'MOCKUPIFY_PREVIEW_VERIFICATION', 'MOCKUPIFY_PREVIEW_TRANSPARENCY',
  'ARTWORK_LEGACY_UNAVAILABLE', 'PHASE_C_10681_BASELINE_REQUIRED', 'ARTWORK_ORIGINAL_NOT_FOUND', 'PHASE_C_ARTWORK_RECEIPT_REQUIRED', 'ARTWORK_ORIGINAL_AMBIGUOUS',
  'ARTWORK_SOURCE_APPROVAL_REQUIRED', 'ARTWORK_UPSCALE_APPROVAL_REQUIRED', 'ARTWORK_ATTRIBUTION_APPROVAL_REQUIRED',
  'ARTWORK_ATTRIBUTION_MISMATCH', 'ARTWORK_SHEET_REFERENCE_CONFLICT', 'ARTWORK_LOCAL_METADATA_CONFLICT',
  'ARTWORK_REVISION_CHANGED', 'ARTWORK_SOURCE_CHANGED_SINCE_DISCOVERY', 'ARTWORK_UNSUPPORTED_TYPE',
  'ARTWORK_DESTINATION_CONFLICT', 'ARTWORK_FILENAME_VARIATION_COLLISION', 'ARTWORK_LEGACY_OUTPUT_REVIEW_REQUIRED',
  'ARTWORK_EXISTING_PRODUCT_OR_DISPATCH', 'MOCKUP_ASSET_REVIEW_REQUIRED',
  'PREPARATION_COLOR_EVIDENCE', 'SUPPLIER_COLOR_CODE_MAPPING_REQUIRED', 'SUPPLIER_COLOR_UNAVAILABLE',
  'PHASE_C_TEMPLATE_REVIEW_EXPIRED', 'PHASE_C_10681_REFERENCE_UNAVAILABLE',
  'PREPARATION_COMPLETED_TITLE_MATCH', 'PHASE_C_DESCRIPTION_REQUIRED',
  'ARTWORK_APPROVED_REVISION_MISMATCH', 'ARTWORK_UPLOAD_SIZE_LIMIT',
  'SHOPIFY_CANDIDATE_SKU_CONFLICT',
]);

export type ProductionCycleRow = {
  sku: string | null;
  state: string;
  issue: string | null;
  productGid?: string;
  productUrl?: string;
  shopifyVerified?: boolean;
  batchId?: number;
  designId?: number;
  exportId?: number;
  exportStatus?: MockupifyJournal['exportStatus'];
  operation?: string | null;
  verificationDigest?: string;
  baseVerified?: boolean;
  issues?: string[];
  preview?: unknown;
  sourceRows?: number[];
  retryAt?: number;
};

export function productionCycleMetrics(evaluated: Set<string>, results: ProductionCycleRow[], before: Map<string, MockupifyJournal>,
  after: Map<string, MockupifyJournal>) {
  const totals = { productsEvaluated: evaluated.size, productsCreatedInMockupify: 0, exportsAcknowledged: 0,
    productsExported: 0, productsVerifiedInShopify: 0,
    productsVerifiedCompleteInShopify: 0, productsHeld: 0, productsAwaitingDependencies: 0 };
  const holdsByReason: Record<string, number> = {};
  const awaitingByReason: Record<string, number> = {};
  const verifiedProducts = [];
  const shopifyVerifiedProducts = [];
  const createdProducts = [];
  const exportedProducts = [];
  const heldProducts = [];
  const exportConfirmed = (journal?: MockupifyJournal) => journal?.skuHandoff || journal?.creationQualityReview || journal?.shopifyCreationVerification;
  for (const [sku, journal] of after) {
    const previous = before.get(sku);
    if (journal.designId !== null && previous?.designId == null) {
      totals.productsCreatedInMockupify++;
      createdProducts.push({ productSku: sku, batchId: journal.batchId, designId: journal.designId });
    }
    if (journal.exportId !== null && previous?.exportId == null) totals.exportsAcknowledged++;
    if (journal.exportId !== null && exportConfirmed(journal) && !exportConfirmed(previous)) {
      totals.productsExported++;
      exportedProducts.push({ productSku: sku, exportId: journal.exportId });
    }
  }
  const count = (counts: Record<string, number>, reason: string) => { counts[reason] = (counts[reason] ?? 0) + 1; };
  const reportedShopify = new Set<string>();
  for (const row of results) {
    if (row.shopifyVerified && row.productGid && row.productUrl && !reportedShopify.has(row.productGid)) {
      reportedShopify.add(row.productGid);
      totals.productsVerifiedInShopify++;
      shopifyVerifiedProducts.push({ productSku: row.sku, productGid: row.productGid, productUrl: row.productUrl });
    }
    if (row.verificationDigest && row.productGid && row.productUrl) {
      totals.productsVerifiedCompleteInShopify++;
      verifiedProducts.push({ productSku: row.sku, productGid: row.productGid, productUrl: row.productUrl });
    }
    if (row.state === 'held' || row.state === 'failed' || row.state === 'created_needs_review') {
      totals.productsHeld++;
      const issue = row.issue ?? 'PIPELINE_RECONCILE_REQUIRED';
      count(holdsByReason, issue);
      heldProducts.push({ productSku: row.sku, issue });
    }
    if (['waiting_hextom', 'waiting_dependency', 'pending', 'deferred', 'ready_completion'].includes(row.state)) {
      totals.productsAwaitingDependencies++;
      count(awaitingByReason, row.issue ?? 'EXPORT_AND_SHOPIFY_READBACK_PENDING');
    }
  }
  return { ...totals, holdsByReason, awaitingByReason, createdProducts, exportedProducts, shopifyVerifiedProducts,
    verifiedProducts, heldProducts };
}

export function orderStandingCandidates(rows: SupervisedSourceRow[], attempts: ReadonlyMap<string, Pick<PipelineEntry, 'at'>>,
  artworkReady: (row: SupervisedSourceRow) => boolean = () => false) {
  const ready = new Set(rows.filter(row => artworkReady(row)));
  return [...rows].sort((a, b) => Number(ready.has(b)) - Number(ready.has(a)) ||
    (attempts.get(a.productSku!)?.at ?? 0) - (attempts.get(b.productSku!)?.at ?? 0) ||
    a.sourceRow - b.sourceRow);
}

// Scheduled single-step cycles consume a separate PT15M invocation per remaining
// operation. Forecast conservatively. This never authorizes an actual dispatch.
export function assertScheduledPreparationWindow(journal: MockupifyJournal | undefined,
  now: number, margin: number | undefined, bounded: boolean) {
  const next = journal && nextProductionMockupifyOperation(journal);
  if (journal && (journal.skuHandoff || journal.claims.start_export || journal.exportId !== null ||
      next?.stage === 'RECONCILE_REMOTE_OPERATION' || (next?.stage === 'HOLD' && journal.registrationState !== 'pending_review'))) return;
  const ticks = bounded ? 0 : !journal || journal.registrationState === 'pending_review' ? 3 :
    next?.operation === 'create_batch' ? 2 : next?.operation === 'upload_design' ? 1 : 0;
  assertExportWindow(now, margin);
  if (margin !== undefined) assertExportWindow(now, Math.max(60, margin) + ticks * 15);
}

export function continuousBacklog(journals: MockupifyJournal[],
  attempts: ReadonlyMap<string, Pick<PipelineEntry, 'issue' | 'at'>>,
  exportWindow?: { now: number; marginMinutes: number | undefined }) {
  const unfinished = journals.filter(journal => !journal.skuHandoff && !journal.creationQualityReview)
    .sort((a, b) => (attempts.get(a.plan.correlation.productSku)?.at ?? 0) - (attempts.get(b.plan.correlation.productSku)?.at ?? 0) ||
      a.plan.source.sourceRow - b.plan.source.sourceRow);
  const pendingExport = unfinished.find(journal => journal.claims.start_export);
  if (!pendingExport && exportWindow) {
    const windowDeferred = unfinished.find(journal =>
      attempts.get(journal.plan.correlation.productSku)?.issue === 'EXPORT_SAFETY_MARGIN' &&
      ['CREATE_ISOLATED_BATCH', 'UPLOAD_APPROVED_MOCKUP', 'EXPORT_WINDOW_PREFLIGHT'].includes(nextProductionMockupifyOperation(journal).stage));
    if (windowDeferred) {
      try {
        assertExportWindow(exportWindow.now, exportWindow.marginMinutes);
        return { priority: windowDeferred, deferred: unfinished[0] };
      } catch (error) {
        if (!(error instanceof ProductionWriteDeferred)) throw error;
      }
    }
  }
  return { priority: pendingExport ??
    unfinished.find(journal => !attempts.get(journal.plan.correlation.productSku)?.issue), deferred: unfinished[0] };
}

export function selectStandingJournal(journals: MockupifyJournal[], productSku: string) {
  if (productSku === quarantine6240.sku) {
    throw new WorkerError('QUARANTINED_UNSETTLED', 'Historical assignment cannot be selected.');
  }
  const selected = journals.find(journal => journal.plan.correlation.productSku === productSku);
  const pendingExport = journals.some(journal => journal !== selected && journal.claims.start_export &&
    !journal.skuHandoff && !journal.creationQualityReview && !journal.shopifyCreationVerification);
  if (pendingExport) {
    throw new WorkerError('PHASE_C_CANDIDATE_UNAVAILABLE', 'Reconcile the other pending export before advancing this product.');
  }
  return selected;
}

const creationOperations = ['create_batch', 'upload_design', 'start_export'] as const;
const operationId = { create_batch: 'batchId', upload_design: 'designId', start_export: 'exportId' } as const;

export type PhaseCCreationStep = { operation: MockupifyOperation; elapsedMs: number; acknowledged: boolean };

// The ordinary writer owns operation approval, claims, fresh source checks and remote readback.
export async function advanceBoundedPhaseCCreation(initial: MockupifyJournal, options: {
  readJournal: () => MockupifyJournal;
  advance: (journal: MockupifyJournal, guard?: () => void) => Promise<ProductionCycleRow>;
  clock: () => number;
  deadline: number;
  exportMarginMinutes: number;
  record: (step: PhaseCCreationStep) => void;
}): Promise<ProductionCycleRow> {
  const planDigest = mockupifyDigest(initial.plan);
  const sku = initial.plan.correlation.productSku;
  const next = nextProductionMockupifyOperation(initial);
  // Observe existing exports and uncertain claims using the original single-step path.
  if (initial.skuHandoff || next.stage === 'RECONCILE_REMOTE_OPERATION' || !next.operation) {
    return options.advance(initial);
  }
  const guard = () => {
    const now = options.clock();
    if (now >= options.deadline) {
      throw new WorkerError('PHASE_C_PROGRESSION_BUDGET', 'Leave the next stage for the next scheduled invocation.');
    }
    assertExportWindow(now, options.exportMarginMinutes);
  };
  const first = creationOperations.indexOf(next.operation);
  const settled = (journal: MockupifyJournal, operation: MockupifyOperation) => {
    const state = journal.claims[operation]?.state;
    const remoteId = journal[operationId[operation]];
    return (state === 'acknowledged' || state === 'recovered') && remoteId !== null && Number.isSafeInteger(remoteId) && remoteId > 0;
  };
  if (!creationOperations.slice(0, first).every(operation => settled(initial, operation))) {
    return { sku, state: 'held', issue: 'PIPELINE_RECONCILE_REQUIRED' };
  }
  let journal = initial;
  for (const operation of creationOperations.slice(first)) {
    const started = options.clock();
    if (started >= options.deadline) return { sku, state: 'waiting_dependency', issue: 'PHASE_C_PROGRESSION_BUDGET' };
    guard();
    let acknowledged = false;
    try {
      const result = await options.advance(journal, guard);
      if (result.state !== 'advanced') return result;
      const current = options.readJournal();
      if (result.operation !== operation || current.revision <= journal.revision ||
          mockupifyDigest(current.plan) !== planDigest) {
        throw new WorkerError('PHASE_C_PROGRESS_CHANGED', 'Reconcile the current journal before advancing the next operation.');
      }
      acknowledged = current.claims[operation]?.state === 'acknowledged' && settled(current, operation);
      if (!acknowledged) return { sku, state: 'held', issue: 'PIPELINE_RECONCILE_REQUIRED', operation };
      if (operation === 'start_export') return result;
      journal = current;
      const nextOperation = creationOperations[creationOperations.indexOf(operation) + 1];
      const decision = nextProductionMockupifyOperation(journal);
      if (decision.operation !== nextOperation || decision.stage === 'RECONCILE_REMOTE_OPERATION') {
        return { sku, state: 'held', issue: 'PIPELINE_RECONCILE_REQUIRED', operation };
      }
    } finally {
      options.record({ operation, elapsedMs: options.clock() - started, acknowledged });
    }
  }
  throw new WorkerError('PHASE_C_PROGRESS_CHANGED', 'The next production operation was not recognized.');
}

export type CompletionOnlyExport = { sku: string; correlationId: string; exportId: number };

export function assertCompletionOnlyExport(scope: CompletionOnlyExport, journal: MockupifyJournal, history: unknown[]) {
  const { plan, batchId, designId, exportId } = journal;
  const claim = journal.claims.start_export;
  const expected = { operation: 'start_export', path: '/api/exports/',
    json: { batch: batchId, colors: plan.correlation.mockupifyColorIds } };
  const events = history.filter((event): event is Record<string, unknown> => !!event && typeof event === 'object');
  const receipts = events.filter(event => event.event === 'acknowledged' && event.operation === 'start_export');
  const receipt = receipts[0];
  const claims = events.filter(event => event.event === 'claim' && event.request && mockupifyDigest(event.request) === mockupifyDigest(expected) &&
    event.claimedAt === claim?.claimedAt);
  const recordedClaim = claims[0];
  if (!plan.productionRow?.continuousCreation || plan.mode !== 'production' || journal.registrationState !== 'finalized' ||
      !journal.phaseCOperationReview || plan.correlation.correlationId !== scope.correlationId ||
      plan.correlation.productSku !== scope.sku || plan.source.productSku !== scope.sku ||
      exportId !== scope.exportId || !Number.isSafeInteger(exportId) || exportId <= 0 ||
      batchId === null || !Number.isSafeInteger(batchId) || batchId <= 0 ||
      designId === null || !Number.isSafeInteger(designId) || designId <= 0 ||
      claim?.state !== 'acknowledged' || claim.designId !== designId || claim.request.operation !== 'start_export' ||
      !Number.isSafeInteger(claim.claimedAt) || claim.requestDigest !== mockupifyDigest({ method: 'POST', request: expected }) ||
      claim.requestDigest !== mockupifyRequestDigest(claim.request) || claims.length !== 1 || !recordedClaim ||
      mockupifyDigest(recordedClaim) !== mockupifyDigest({ event: 'claim', ...claim,
        budgetSequence: recordedClaim.budgetSequence, state: 'dispatching' }) ||
      receipts.length !== 1 || !receipt || receipt.exportId !== exportId || receipt.batchId !== batchId ||
      receipt.designId !== designId || typeof receipt.at !== 'number' || !Number.isSafeInteger(receipt.at) ||
      receipt.at < claim.claimedAt || journal.publicationObserved || journal.creationQualityReview || journal.automaticSkuClaim ||
      Object.values(journal.claims).some(entry => entry.state !== 'acknowledged' && entry.state !== 'recovered')) {
    throw new WorkerError('PHASE_C_COMPLETION_EXPORT_REQUIRED', 'Require the exact acknowledged export claim and durable acknowledgment under the existing journal.');
  }
}

export type PollScope = CompletionOnlyExport & { groupId?: string; journalDigest: string; policyDigest: string };

export function spreadsheetCompletionContext(spreadsheetFirst: boolean, validatedPoll: PollScope | undefined) {
  // Only the scheduled spreadsheet-first caller supplies a poll, after checking
  // the current policy, exact assignment and journal under the reacquired lease.
  return spreadsheetFirst || validatedPoll !== undefined;
}

type CycleMetrics = ReturnType<typeof productionCycleMetrics>;
type Throughput = {
  observedAt: number;
  productiveSteps: { sku: string; operation: 'admission' | MockupifyOperation; elapsedMs: number; acknowledged: boolean }[];
  verifiedCompletions: { sku: string; completedAt: number; productGid: string }[];
  lockDeferrals: number;
};

export function scheduledTelemetry() {
  let totals: CycleMetrics | undefined;
  const steps: Throughput['productiveSteps'] = [];
  const receipts = new Map<string, Throughput['verifiedCompletions'][number]>();
  let lockDeferrals = 0;
  return <T extends { mode: string; metrics?: CycleMetrics; throughput?: Throughput }>(pass: T, now: number) => {
    const sample = pass.throughput;
    if (!sample && !totals) return pass;
    if (sample) {
      steps.push(...sample.productiveSteps);
      for (const receipt of sample.verifiedCompletions) receipts.set(receipt.productGid, receipt);
      lockDeferrals += sample.lockDeferrals;
    }
    // Follow-ups can only revisit the first pass's single acknowledged SKU.
    // Holds and waiting counts describe the last pass, never historical polls.
    const current = pass.metrics ?? productionCycleMetrics(new Set(), [], new Map(), new Map());
    if (totals) {
      const createdProducts = [...totals.createdProducts, ...current.createdProducts];
      const exportedProducts = [...totals.exportedProducts, ...current.exportedProducts];
      const unique = (rows: CycleMetrics['verifiedProducts']) =>
        [...new Map(rows.map(row => [row.productGid, row])).values()];
      const verifiedProducts = unique([...totals.verifiedProducts, ...current.verifiedProducts]);
      const shopifyVerifiedProducts = unique([...totals.shopifyVerifiedProducts, ...current.shopifyVerifiedProducts]);
      totals = { ...current, productsEvaluated: totals.productsEvaluated,
        exportsAcknowledged: totals.exportsAcknowledged + current.exportsAcknowledged,
        createdProducts, productsCreatedInMockupify: createdProducts.length,
        exportedProducts, productsExported: exportedProducts.length,
        verifiedProducts, productsVerifiedCompleteInShopify: verifiedProducts.length,
        shopifyVerifiedProducts, productsVerifiedInShopify: shopifyVerifiedProducts.length };
    } else totals = current;
    return { ...pass, ...('outcome' in pass && pass.outcome === 'ZERO_SHOPIFY_COMPLETIONS' && receipts.size
      ? { outcome: 'SHOPIFY_COMPLETION_VERIFIED' } : {}), metrics: totals, throughput: { observedAt: sample?.observedAt ?? now,
      productiveSteps: [...steps], verifiedCompletions: [...receipts.values()], lockDeferrals } };
  };
}

export function pendingPollScope(row: ProductionCycleRow, journal: MockupifyJournal,
  history: unknown[], policyDigest: string): PollScope | undefined {
  if (!row.sku || reserved6240(journal) || row.sku === quarantine6240.sku || !journal.exportId ||
      row.exportId !== journal.exportId || journal.exportTerminal || journal.exportStatus !== 'pending' ||
      journal.skuHandoff || journal.directFinalization || journal.trackedCompletion ||
      journal.observedProductGids.length || journal.shopifyProductGid ||
      !(row.state === 'advanced' && row.operation === 'start_export' && row.issue === null ||
        row.state === 'pending' && row.issue === 'EXPORT_AND_SHOPIFY_READBACK_PENDING')) return;
  const scope = { sku: row.sku, correlationId: journal.plan.correlation.correlationId, exportId: journal.exportId };
  assertCompletionOnlyExport(scope, journal, history);
  return { ...scope, journalDigest: mockupifyDigest(journal), policyDigest };
}

// The caller must finish releasing the workbook and SQLite lease before returning
// from each pass. No retry after errors, uncertain claims, holds or contention.
export async function runScheduledPasses<T>(
  pass: (scope: PollScope | undefined, arm: (next: PollScope) => void) => Promise<T>,
  clock: () => number, sleep: (ms: number) => Promise<void>, record: (event: object) => void,
) {
  const start = clock();
  let scope: PollScope | undefined;
  for (let index = 0; ; index++) {
    const armed: PollScope[] = [];
    const result = await pass(scope, next => armed.push(next));
    const next = armed[0];
    if (!next || armed.length !== 1 || index >= 10) return result;
    if (scope && (next.groupId !== scope.groupId || next.sku !== scope.sku || next.correlationId !== scope.correlationId ||
        next.exportId !== scope.exportId || next.policyDigest !== scope.policyDigest)) {
      throw new WorkerError('PHASE_C_COMPLETION_EXPORT_CHANGED', 'Stop polling a changed assignment.');
    }
    const delay = next.groupId && index < 2 ? 15_000 * (index + 1) : 60_000;
    const before = clock();
    const allowed = (at: number) => sameProductionWindow(start, at) && at - start < 12 * 60_000 &&
      unattendedDeferredUntil(at) === undefined;
    if (!allowed(before) || !allowed(before + delay)) return result;
    await sleep(delay);
    const now = clock();
    record({ event: 'phase_c_poll_wait', stage: 'POLL_WAIT', state: 'completed', exportId: next.exportId, poll: index + 1, elapsedMs: now - before });
    if (now < before + delay || !allowed(now)) return result;
    scope = next;
  }
}

export async function advanceAuthorizedPhaseC(journal: MockupifyJournal, options: {
  execute: boolean;
  policy: Omit<AuthorizedCyclePolicy, 'pilot'> & Partial<Pick<AuthorizedCyclePolicy, 'pilot'>>;
  guard: () => void;
  verifyPilot: () => Promise<void>;
  readObservation: () => StarsProviderObservation;
  writer: (observation?: StarsProviderObservation) => Pick<SupervisedMockupifyWriter, 'dispatch' | 'reconcile'>;
  verifyArtwork: () => Promise<Uint8Array>;
  exportMarginMinutes?: number;
  verifyCompletion: () => Promise<{ baseVerified: boolean; hextomVerified: boolean; finalSkuVerified?: boolean; digest?: string; skuStage?: string; shopifyVerified?: boolean }>;
  complete?: () => Promise<unknown>;
  directSku?: () => Promise<unknown>;
  completionOnly?: CompletionOnlyExport & { read: () => { journal: MockupifyJournal; history: unknown[] } };
  automaticSku?: {
    verifyAuthority: () => void;
    advance: () => Promise<{ status: string; issue?: string }>;
  };
  clock: () => number;
}) {
  const { plan } = journal;
  const id = plan.correlation.correlationId;
  const sku = plan.correlation.productSku;
  const report = (state: string, issue: string | null = null): ProductionCycleRow => ({ sku, state, issue });
  const shopifyIdentity = (productGid: string) => ({ productGid,
    productUrl: `https://${plan.review.shop.domain}/admin/products/${productGid.split('/').at(-1)}` });
  const handoffResult = (current: MockupifyJournal) => ({
    ...report('waiting_dependency', 'PIPELINE_SKU_VERIFICATION_PENDING'),
    ...shopifyIdentity(current.skuHandoff!.assignment.productId), shopifyVerified: true,
  });
  if (journal.registrationState !== 'finalized' || !journal.phaseCOperationReview) {
    return report('held', 'PHASE_C_REGISTERED_PENDING_OPERATION_REVIEW');
  }
  const target = options.policy.targets.find(target => target.productSku === sku);
  if (!target || plan.review.shop.id !== options.policy.shopId || target.planDigest !== mockupifyDigest(plan)) {
    return report('held', 'PHASE_C_POLICY_PLAN_MISMATCH');
  }
  const next = nextProductionMockupifyOperation(journal);
  if (journal.publicationObserved) return report('held', 'SHOPIFY_EXPORT_REQUIRES_RECONCILIATION');
  if (plan.productionRow?.continuousCreation && journal.creationQualityReview) {
    return { ...report('created_needs_review', 'SHOPIFY_CREATION_QUALITY_REVIEW'), ...journal.creationQualityReview,
      ...shopifyIdentity(journal.creationQualityReview.productGid) };
  }
  const finishHandoff = async (current: MockupifyJournal) => {
    const continuous = plan.productionRow?.continuousCreation === true;
    const productIdentity = shopifyIdentity(current.skuHandoff!.assignment.productId);
    if (current.trackedCompletion?.completedAt !== undefined) {
      if (options.completionOnly) {
        const verified = await productionStage('VERIFY_COMPLETION', options.verifyCompletion);
        if (!verified.finalSkuVerified || verified.digest !== current.trackedCompletion.verificationDigest) {
          return report('held', 'PIPELINE_FINAL_SKUS_UNVERIFIED');
        }
      }
      return { ...report('complete'), ...productIdentity };
    }
    let result = await productionStage('VERIFY_COMPLETION', options.verifyCompletion);
    if (result.finalSkuVerified === false) {
      if (!options.execute || !options.directSku) {
        return { ...report('waiting_dependency', 'PIPELINE_FINAL_SKUS_PENDING'), ...productIdentity, shopifyVerified: true };
      }
      options.guard();
      await productionStage('SHOPIFY_FINALIZATION', options.directSku);
      result = await productionStage('VERIFY_COMPLETION', options.verifyCompletion);
      if (!result.finalSkuVerified) return { ...report('held', 'PIPELINE_FINAL_SKUS_UNVERIFIED'), ...productIdentity, shopifyVerified: true };
    }
    const identity = { ...productIdentity, ...(result.shopifyVerified || result.hextomVerified || result.finalSkuVerified ? { shopifyVerified: true } : {}) };
    if (options.completionOnly && !result.finalSkuVerified) return report('held', 'PIPELINE_FINAL_SKUS_UNVERIFIED');
    if (result.finalSkuVerified || result.hextomVerified) {
      const finalSkuEvidence = result.digest && options.execute ? { verificationDigest: result.digest } : {};
      if (!options.execute || !options.complete) {
        return { ...report('ready_completion', 'MASTER_INPUT_COMPLETION_APPROVAL_REQUIRED'), ...identity,
          ...(continuous ? finalSkuEvidence : {}) };
      }
      options.guard();
      await productionStage('TRACKED_COMPLETION', options.complete);
      return { ...report('complete'), ...identity, ...finalSkuEvidence };
    }
    if (result.baseVerified) return { ...report('waiting_hextom', 'PIPELINE_HEXTOM_PENDING'), ...identity, baseVerified: true };
    if (continuous && result.skuStage === 'hextom') {
      return { ...report('waiting_dependency', 'PIPELINE_BASE_SKU_READBACK_REQUIRED'), ...identity };
    }
    if (!options.execute || !options.automaticSku) {
      return { ...report(continuous ? 'waiting_dependency' : 'held', 'PIPELINE_BASE_SKU_APPROVAL_REQUIRED'), ...identity };
    }
    options.guard();
    await options.verifyPilot();
    options.guard();
    const outcome = await options.automaticSku.advance();
    if (outcome.status === 'AWAITING_HEXTOM') {
      return { ...report('waiting_hextom', 'PIPELINE_HEXTOM_PENDING'), ...identity, baseVerified: true };
    }
    const issue = outcome.issue ?? outcome.status;
    return { ...report(continuous && ['SKU_EXECUTION_HEXTOM_HOLD', 'AUTOMATIC_SKU_DISABLED'].includes(issue) ?
      'waiting_dependency' : 'held', issue), ...identity };
  };
  if (options.completionOnly) {
    const scope = options.completionOnly;
    if (!options.execute || !options.directSku || !options.complete) return report('held', 'PHASE_C_COMPLETION_MODE_REQUIRED');
    const read = (expected: MockupifyJournal) => {
      options.guard();
      const current = scope.read();
      assertCompletionOnlyExport(scope, current.journal, current.history);
      if (mockupifyDigest(current.journal) !== mockupifyDigest(expected)) {
        throw new WorkerError('PHASE_C_COMPLETION_EXPORT_CHANGED', 'The exact export journal changed during completion.');
      }
      return current.journal;
    };
    const current = read(journal);
    const verified = current.skuHandoff ? current : read(await productionStage('RECONCILE_EXPORT_OR_CLAIM', () => options.writer().reconcile(id)));
    if (verified.skuHandoff) return finishHandoff(verified);
    return verified.exportStatus === 'pending' ? report('pending', 'EXPORT_AND_SHOPIFY_READBACK_PENDING') :
      report('held', 'PIPELINE_RECONCILE_REQUIRED');
  }
  if (journal.skuHandoff) return finishHandoff(journal);

  if (!options.execute) return { ...report('preview', next.blockers[0] ?? null), next: next.stage, operation: next.operation };
  options.guard();
  if (journal.claims.start_export || next.stage === 'RECONCILE_REMOTE_OPERATION') {
    const holdUntil = journal.claims.start_export?.starsObservation?.hextom?.holdUntil;
    if (!plan.productionRow?.continuousCreation && holdUntil !== undefined && options.clock() >= holdUntil) {
      return report('held', 'MOCKUPIFY_PUBLICATION_WINDOW');
    }
    const result = await productionStage('RECONCILE_EXPORT_OR_CLAIM', () => options.writer().reconcile(id));
    if (plan.productionRow?.continuousCreation && result.publicationObserved) return report('held', 'PHASE_C_UNEXPECTED_PUBLICATION');
    if (plan.productionRow?.continuousCreation && result.creationQualityReview) {
      return { ...report('created_needs_review', 'SHOPIFY_CREATION_QUALITY_REVIEW'), ...result.creationQualityReview,
        ...shopifyIdentity(result.creationQualityReview.productGid) };
    }
    if (result.skuHandoff) {
      if (plan.productionRow?.continuousCreation && options.directSku && unattendedDeferredUntil(options.clock()) === undefined) {
        return finishHandoff(result);
      }
      return plan.productionRow?.continuousCreation ? handoffResult(result) :
        { ...report('created'), ...shopifyIdentity(result.skuHandoff.assignment.productId), shopifyVerified: true };
    }
    if (result.shopifyCreationVerification?.journalRevision === result.revision && result.revision !== journal.revision) {
      return { ...report('held', 'PIPELINE_SKU_HANDOFF_REVIEW_REQUIRED'),
        ...shopifyIdentity(result.shopifyCreationVerification.productGid), shopifyVerified: true };
    }
    return result.exportStatus === 'pending' ? report('pending', 'EXPORT_AND_SHOPIFY_READBACK_PENDING') :
      report('held', 'PIPELINE_RECONCILE_REQUIRED');
  }
  if (!next.operation || next.stage === 'HOLD') return report('held', next.blockers[0] ?? 'PIPELINE_RECONCILE_REQUIRED');

  if (!plan.productionRow?.continuousCreation) await options.verifyPilot();
  const observation = options.readObservation();
  const operation = next.operation;
  if (operation === 'start_export') options.automaticSku?.verifyAuthority();
  const candidate = previewMockupifyOperation(journal, operation, undefined, observation, options.exportMarginMinutes);
  const png = operation === 'upload_design' ? await options.verifyArtwork() : undefined;
  options.guard();
  const result = await options.writer(observation).dispatch(id, operation, {
    operation, digest: candidate.approvalDigest, by: options.policy.owner, evidence: `${options.policy.evidence} (policy ${mockupifyDigest(options.policy)})`,
    expiresAt: options.policy.expiresAt,
  }, png);
  if (result.claims[operation]?.state === 'uncertain') return report('held', 'PIPELINE_RECONCILE_REQUIRED');
  return { ...report('advanced'), operation };
}

// Reacquire both fences for each pass. Only new independent receipts permit another selection.
export async function drainVerifiedQueue<T>(run: (completed: (gid: string) => void) => Promise<T>, clock: () => number) {
  const start = clock();
  const seen = new Set<string>();
  for (;;) {
    const before = seen.size;
    const result = await run(id => seen.add(id));
    const now = clock();
    if (seen.size === before || now < start || !sameProductionWindow(start, now) ||
        unattendedDeferredUntil(now) !== undefined) return result;
  }
}
