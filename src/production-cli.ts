import { sharedBudget } from './mockupify-account.js';
import { reviewedPhaseCPlan } from './production-mockupify-supervised.js';
import { orderGroupTurns, recoveredTurns, scheduledGroup, soloPrefix } from './production-export-group.js';
import { completedArchive } from './completed-export-archive.js';
import { quarantine6240 } from './quarantine-6240.mjs';
import { resolveRegisteredSheetSource } from './production-completion-source.js';
import { artworkDiscoverySnapshot, pendingIntegration, sharedArtworkCandidates, shouldAdvanceTarget, standingQueueRoute, assertQueueSource, selectSheetQueue } from './production-sheet-queue.js';
import type { QueuedSource } from './production-sheet-queue.js';
import { SheetQueueCheckpoint } from './production-sheet-checkpoint.js';
import { CandidateIdentityCatalog } from './shopify-candidate-catalog.js';
import { scheduledArtworkGroupBudgetMs } from './artwork-cycle-status.js';
import { isDeepStrictEqual } from 'node:util';
import { assertTemplateEvidenceGrant, projectedTemplateTags, readTemplateEvidence, verifyTemplateCatalog,
  verifyTemplateReference, verifyTemplateSupplierEvidence } from './production-template-evidence.js';
import type { TemplateReview } from './production-template-evidence.js';
import { completeTrackedProduction } from './pipeline-sheet-completion.js';
import { authenticatedTrackedCompletionSheet, syncShopifyBlockers, blockerCompletionBindings } from './pending-integrations.js';
import { withMasterInputCoordination } from './master-input-coordination.js';
import { admissionHold, admissionTemplate, standingRowAdmission, assertStandingAdmissionPlan, parseAdmissionPolicy, reviewedTemplateMetadata } from './production-admission-policy.js';
import { reconciledPreparation, verifyPreparation } from './mockupify-preparation-worker.js';
import { conditionalConfig, completionMockup, admissionMockup, verifyFinishedArtwork, originalFromPlan, originalFromRun, standingArtwork, standingArtworkPriority, standingOriginalProbe } from './production-admission-artwork.js';
import type { AdmissionPolicy } from './production-admission-policy.js';
import { assertScheduledTemplateSet, reviewTemplateReadiness } from './production-template-readiness.js';
import { eligiblePipelineRow } from './production-pipeline.js';
import { object, onlyKeys } from './config.js';
import type { ArtworkVariation } from './production-artwork-config.js';
import { diagnoseRegisteredMockupifySource } from './mockupify-source-diagnostic.js';
import { advanceAuthorizedPhaseC, advanceBoundedPhaseCCreation, assertCompletionOnlyExport, assertScheduledPreparationWindow, continuousBacklog, isSkippableAdmissionIssue, orderStandingCandidates, productionCycleMetrics,
  parseAuthorizedCyclePolicy, scheduledTelemetry, drainVerifiedQueue, spreadsheetCompletionContext, pendingPollScope, runScheduledPasses, selectStandingJournal } from './production-mockupify-authorized-cycle.js';
import type { PhaseCCreationStep, PollScope, ProductionCycleRow } from './production-mockupify-authorized-cycle.js';
import type { PipelineEntry, PipelineEvidence } from './production-pipeline.js';
import { christmasKittensPilot, verifyDirectSkuCompletion, verifyPipelineCompletion } from './production-pipeline-verification.js';
import { assertFestiveRecovery, assertFestiveRecoveryHold, festiveRecoveryDatabase, festiveRecoveryReceipt, festiveRecoverySku,
  festiveRegistrationEvidence, parseFestiveRecovery } from './production-festive-recovery.js';
import type { FestiveRecovery } from './production-festive-recovery.js';
import { processAutomaticSku, reconcileAutomaticSku, verifyAutomaticSkuAuthority } from './shopify-sku-automatic.js';
import { finalizeShopifySkus } from './shopify-direct-finalization.js';
import { shopifySkuWriter } from './shopify-sku-write-adapter.js';
import { assertSupervisedPhaseC, verifyRegisteredMockup } from './production-mockupify-supervised.js';
import { mockupifyOperation, readApproval, recoveryEvidence } from './mockupify-writer-cli.js';
import { assertStarsObservation, parseStarsObservation, starsSafety } from './stars-supervised.js';
import { batchStages } from './batch-stages.js';
import { isolatedRegistrationPaths, isRegistrationPilotSku, previewPhaseCRegistration,
  registrationApproval, writeRegistrationPreview } from './production-mockupify-registration.js';
import { phaseCRegistrationScope, standingRegistrationScope } from './mockupify-writer-model.js';
import { kittensPhaseCAssignments, resolveStagedPhaseCColors, resolveStandingPhaseCColors, verifyStagedPhaseCArtwork } from './production-phase-c-artwork-evidence.js';
import type { SupervisedSourceRow } from './mockupify-writer-model.js';
import { readPilotRetailApproval, verifyCatalogRetailPrices } from './production-retail-price-approval.js';
import { readVerifiedSupplierColors } from './production-supplier-color-mapping.js';
import type { VerifiedSupplierColors } from './production-supplier-color-mapping.js';
import { enrichMockupifyCatalogHandoffs } from './production-mockupify-catalog-enrichment.js';
import { nextProductionMockupifyOperation } from './production-mockupify-operation-sequencer.js';
import { mockupifyCorrelation } from './mockupify-preparation.js';
import { masterInput } from './sheets.js';
import { readMockupifyPng } from './mockupify-preparation.js';
import { assertCurrentMockupHandoff, assertProductionMockupPreview } from './production-mockupify-upload-policy.js';
import { assertProductionRowPlan } from './stars-supervised.js';
import { mockupifyRequestDigest } from './mockupify-writer-model.js';
import type { SupervisedMockupifyPlan } from './mockupify-writer-model.js';
import { SupervisedMockupifyWriter } from './mockupify-writer.js';
import { Store } from './store.js';
import { shopifyExportReadConfig } from './shopify-readonly.js';
import { readJson } from './config.js';
import { planMockupifyDispatchHandoffs, readMockupifyStagingManifest } from './production-mockupify-dispatch-plan.js';
import { stageMockupifyHandoff } from './production-mockupify-stage.js';
import { readArtworkUploadHandoffs } from './production-artwork-handoff.js';
import { planProductCreationAutomation } from './production-product-automation.js';
import { artworkStages } from './artwork-progress.js';
import { diagnostic, productionStage, reportWorkerStage } from './process-diagnostics.js';
import { ArtworkUploadJournal } from './artwork-upload-journal.js';
import { artworkReviewService } from './artwork-review-service.js';
import { startArtworkReviewServer } from './artwork-review-server.js';
import { assertWorkloadGoogleCredential, googleDriveArtworkWriter, renewableArtworkWrite, verifyArtworkWriterAccess } from './google-drive-artwork-upload.js';
import { runAutomaticArtwork, verifyExistingArtwork } from './production-artwork-automatic.js';
import { lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import type { RunBatchStage } from './batch-stages.js';
import { integer, requiredText, settings } from './config.js';
import { authenticatedSheetsReader, readMasterInputArtworkCreditRows, readMasterInputProductionRows, readMasterInputSupervisedRows } from './google-sheets.js';
import { asWorkerError, WorkerError } from './model.js';
import { googleDriveArtwork } from './google-drive-artwork.js';
import { previewIncomingArtwork } from './incoming-artwork.js';
import { configuredArtworkOutput, proposeArtworkDriveVersion, readCurrentArtworkInventory, readLatestArtworkReport, readQueueArtworkReview, runArtworkCommand, runArtworkInventory, runLocalArtworkApproval, runLocalArtworkOptimization, runLocalArtworkReview, runLocalLossyArtwork } from './production-artwork-cli.js';
import { runArtworkSourceReconcile } from './production-artwork-source.js';
import { reconcileObservedArtworkSource, reconcileStandingArtworkVersion } from './production-artwork-source-rebaseline.js';
import { runArtworkDiagnostic } from './production-artwork-diagnostic.js';
import { readArtworkConfig } from './production-artwork-config.js';
import { planProductionQueue } from './production-queue-plan.js';
import { mockupifyDigest, unclaimedMockupifyJournal } from './mockupify-writer-model.js';
import type { MockupifyJournal } from './mockupify-writer-model.js';
import { readApprovedMockupifyConfig } from './mockupify-preparation.js';
import { AdmissionPreview } from './production-mockupify-preview.js';
import { completionReads, MockupifyReadFailure, mockupifyReadOnly } from './mockupify-readonly.js';
import { discoverProduction, pendingProductionItems, standingVerificationDue } from './production-discovery.js';
import type { ProductionItem } from './production-discovery.js';
import { exportAssessments } from './production-matching.js';
import { readPreparationEvidence } from './production-preparation-input.js';
import { discoveryIssue, preparationEligibility, preparationDetailLimit, preparationStatus, prepareProduction } from './production-preparation.js';
import { fileIdentity, ProductionQueue } from './production-queue.js';
import { readProductionRegistry } from './production-registry.js';
import { assertExportWindow, assertProductionWindow, ProductionWriteDeferred, protectedUntil, skuWriteDeferredUntil,
  guardUnattendedRequest, runProductCycle, runInUnattendedWindow, unattendedDeferredUntil } from './production-schedule.js';
import { ShopifyReadonlyClient, shopifyReadConfig } from './shopify-readonly.js';

const stagedPhaseCOptions = {
  manifest: { type: 'string', multiple: true }, 'color-mappings': { type: 'string' }, 'retail-approvals': { type: 'string' },
} as const;
const phaseCOptions = { ...stagedPhaseCOptions, config: { type: 'string' }, 'header-row': { type: 'string' },
  'garment-header': { type: 'string' } } as const;

export const productionCommands = {
  'production-incoming-artwork-preview': {},
  'production-recover-discovery': { run: { type: 'string' }, legacy: { type: 'boolean' } },
  'production-discover': { 'header-row': { type: 'string' }, 'garment-header': { type: 'string' }, summary: { type: 'boolean' },
    'identity-projection': { type: 'boolean' } },
  'production-status': { summary: { type: 'boolean' } },
  'production-coverage': {},
  'production-candidates': {
    assessment: { type: 'string' }, sku: { type: 'string' }, limit: { type: 'string' }, duplicates: { type: 'boolean' },
  },
  'production-queue-plan': { ...stagedPhaseCOptions, sku: { type: 'string' }, 'artwork-sku': { type: 'string' }, status: { type: 'string' },
    blocker: { type: 'string' }, limit: { type: 'string' }, details: { type: 'boolean' }, json: { type: 'boolean' },
    evidence: { type: 'string' }, 'artwork-output': { type: 'string' }, 'artwork-inventory': { type: 'string' }, config: { type: 'string' },
    review: { type: 'string', multiple: true }, 'header-row': { type: 'string' }, 'garment-header': { type: 'string' } },
  'production-next': {},
  'production-product-automation-plan': {},
  'production-mockupify-artwork-stage': { 'artwork-sku': { type: 'string' }, output: { type: 'string' } },
  'production-mockupify-dispatch-plan': { manifest: { type: 'string', multiple: true } },
  'production-mockupify-catalog-plan': { manifest: { type: 'string', multiple: true }, 'color-mappings': { type: 'string' }, 'retail-approvals': { type: 'string' } },
  'production-mockupify-registration-preview': { ...phaseCOptions, output: { type: 'string' } },
  'production-mockupify-batch-register': { ...phaseCOptions, plan: { type: 'string' }, png: { type: 'string' },
    register: { type: 'boolean' }, approval: { type: 'string' } },
  'production-mockupify-template-evidence': { 'color-mappings': { type: 'string' } },
  'production-mockupify-template-readiness': { policy: { type: 'string' }, 'color-mappings': { type: 'string' } },
  'production-mockupify-authorized-cycle': { ...phaseCOptions, admit: { type: 'boolean' }, candidate: { type: 'string' }, execute: { type: 'boolean' },
    policy: { type: 'string' }, 'festive-recovery': { type: 'string' }, 'completion-only-export': { type: 'string' } },
  'production-mockupify-supervised-review': { ...phaseCOptions, review: { type: 'string' }, preview: { type: 'boolean' } },
  'production-mockupify-supervised-step': { ...phaseCOptions, operation: { type: 'string' }, observation: { type: 'string' },
    execute: { type: 'boolean' }, approval: { type: 'string' } },
  'production-mockupify-supervised-reconcile': { 'header-row': { type: 'string' }, 'garment-header': { type: 'string' }, proof: { type: 'string' } },
  'production-mockupify-source-diagnose': { 'header-row': { type: 'string' }, 'garment-header': { type: 'string' } },
  'production-mockupify-workflow-status': { 'product-sku': { type: 'string' } },
  'production-prepare': { ...phaseCOptions, evidence: { type: 'string' } },
  'production-artwork-run': { 'header-row': { type: 'string' }, 'garment-header': { type: 'string' }, config: { type: 'string' },
    'artwork-sku': { type: 'string' }, upload: { type: 'boolean' }, scheduled: { type: 'boolean' } },
  'production-artwork-discover': { 'header-row': { type: 'string' }, 'garment-header': { type: 'string' }, config: { type: 'string' }, evidence: { type: 'string' }, output: { type: 'string' }, limit: { type: 'string' } },
  'production-artwork-approval-ui': { config: { type: 'string' }, journal: { type: 'string' }, operator: { type: 'string' },
    port: { type: 'string' }, 'header-row': { type: 'string' }, 'garment-header': { type: 'string' } },
  'production-artwork-source-queue': { 'artwork-sku': { type: 'string' }, limit: { type: 'string' } },
  'production-artwork-source-rebaseline': { 'artwork-sku': { type: 'string' }, config: { type: 'string' },
    'header-row': { type: 'string' }, 'garment-header': { type: 'string' },
    approve: { type: 'boolean' }, 'expected-current-fingerprint': { type: 'string' },
    'approved-by': { type: 'string' }, reason: { type: 'string' } },
  'production-artwork-standing-version-reconcile': { 'file-id': { type: 'string' }, config: { type: 'string' },
    'header-row': { type: 'string' }, 'garment-header': { type: 'string' }, approve: { type: 'boolean' },
    'review-digest': { type: 'string' }, 'approved-by': { type: 'string' }, reason: { type: 'string' } },
  'production-artwork-source-reconcile': { config: { type: 'string' }, 'folder-id': { type: 'string' },
    'artwork-sku': { type: 'string', multiple: true }, 'header-row': { type: 'string' } },
  'production-artwork-diagnose': { config: { type: 'string' }, 'folder-id': { type: 'string' }, 'sample-limit': { type: 'string' }, 'list-files': { type: 'boolean' } },
  'production-artwork-inventory': { 'header-row': { type: 'string' }, 'garment-header': { type: 'string' }, config: { type: 'string' }, output: { type: 'string' }, 'artwork-sku': { type: 'string' } },
  'production-artwork-status': { output: { type: 'string' }, limit: { type: 'string' } },
  'production-artwork-review': { config: { type: 'string' }, output: { type: 'string' }, row: { type: 'string' },
    'product-sku': { type: 'string' }, 'artwork-sku': { type: 'string' }, 'file-id': { type: 'string' },
    'source-name': { type: 'string' }, attribution: { type: 'string' }, variation: { type: 'string' },
    'header-row': { type: 'string' }, 'garment-header': { type: 'string' } },
  'production-artwork-approve': { report: { type: 'string' }, config: { type: 'string' },
    'approved-by': { type: 'string' }, 'approved-on': { type: 'string' }, 'worker-commit': { type: 'string' }, sha256: { type: 'string' },
    'header-row': { type: 'string' }, 'garment-header': { type: 'string' } },
  'production-artwork-version-propose': { report: { type: 'string' }, config: { type: 'string' },
    'observed-version': { type: 'string' }, output: { type: 'string' } },
  'production-artwork-approval-status': { report: { type: 'string' }, config: { type: 'string' },
    'header-row': { type: 'string' }, 'garment-header': { type: 'string' } },
  'production-artwork-optimize': { report: { type: 'string' }, config: { type: 'string' }, output: { type: 'string' }, candidate: { type: 'string' },
    'header-row': { type: 'string' }, 'garment-header': { type: 'string' } },
  'production-artwork-optimization-approve': { report: { type: 'string' }, config: { type: 'string' },
    'approved-by': { type: 'string' }, 'approved-on': { type: 'string' }, 'worker-commit': { type: 'string' }, sha256: { type: 'string' },
    'header-row': { type: 'string' }, 'garment-header': { type: 'string' } },
  'production-artwork-optimization-status': { report: { type: 'string' }, config: { type: 'string' },
    'header-row': { type: 'string' }, 'garment-header': { type: 'string' } },
  'production-artwork-lossy-stage': { report: { type: 'string' }, candidate: { type: 'string' }, output: { type: 'string' },
    config: { type: 'string' }, 'header-row': { type: 'string' }, 'garment-header': { type: 'string' } },
  'production-artwork-lossy-approve': { report: { type: 'string' }, 'approved-by': { type: 'string' }, 'approved-on': { type: 'string' },
    evidence: { type: 'string' }, sha256: { type: 'string' }, 'original-sha256': { type: 'string' },
    config: { type: 'string' }, 'header-row': { type: 'string' }, 'garment-header': { type: 'string' } },
  'production-artwork-lossy-status': { report: { type: 'string' }, config: { type: 'string' },
    'header-row': { type: 'string' }, 'garment-header': { type: 'string' } },
  'production-preparation-status': { ...stagedPhaseCOptions, 'header-row': { type: 'string' }, 'garment-header': { type: 'string' }, config: { type: 'string' }, evidence: { type: 'string' }, limit: { type: 'string' }, sku: { type: 'string' } },
} as const;

type Snapshot = ReturnType<ProductionQueue['snapshot']>;

function reviewItems(snapshot: Snapshot): ProductionItem[] {
  const items = new Map(snapshot.items.map(item => [item.id, item]));
  for (const item of pendingProductionItems(snapshot.pending)) {
    if (!items.has(item.id)) items.set(item.id, item);
  }
  return [...items.values()].map(item => {
    if (!item.source && !item.productSku) return item;
    const stale = snapshot.scan?.status !== 'complete' || !snapshot.coverage || !item.exportAssessment;
    if (stale || (!snapshot.coverage?.complete && item.exportAssessment === 'NO_MATCH_IN_COMPLETE_SCAN')) {
      if (item.state === 'AWAITING_EXPORT') {
        return { ...item, state: 'MANUAL_REVIEW', exportAssessment: 'SCAN_INCOMPLETE',
          issues: [...item.issues, 'SHOPIFY_SCAN_INCOMPLETE'], requiredNextAction: 'Refresh catalog discovery before export review.' };
      }
      return { ...item, exportAssessment: 'SCAN_INCOMPLETE' };
    }
    return item;
  });
}

function productionStatus(snapshot: Snapshot, summaryOnly: boolean) {
  const { scan, coverage } = snapshot;
  const items = reviewItems(snapshot);
  const count = (...states: ProductionItem['state'][]) => items.filter(item => states.includes(item.state)).length;
  return {
    mode: 'read_only', executionAuthorized: false, scan, coverage,
    summary: {
      total: items.length,
      awaitingExport: count('AWAITING_EXPORT'),
      awaitingBinding: count('AWAITING_BINDING'),
      awaitingHextom: count('HEXTOM_PENDING'),
      readyForReview: count('PRE_HEXTOM', 'POST_HEXTOM_REVIEW'),
      recoveryRequired: count('SKU_RECOVERY_REQUIRED'),
      completed: count('COMPLETED'),
      blockedOrAmbiguous: count('AWAITING_SOURCE', 'MANUAL_REVIEW'),
    },
    ...(summaryOnly ? {} : { items }),
  };
}

function candidateReport(snapshot: Snapshot, values: Record<string, unknown>) {
  const assessment = values.assessment;
  if (assessment !== undefined && !exportAssessments.some(value => value === assessment)) {
    throw new WorkerError('CLI_USAGE', 'Supply a documented export assessment.');
  }
  const sku = values.sku === undefined ? undefined : requiredText(values.sku, 'Product SKU');
  const duplicates = values.duplicates === true;
  const detail = values.limit !== undefined || sku !== undefined || assessment !== undefined || duplicates;
  const limit = values.limit === undefined ? 25 : integer(typeof values.limit === 'string' && /^\d+$/.test(values.limit) ?
    Number(values.limit) : NaN, 'Candidate detail limit', 1, 250);
  const assignments = reviewItems(snapshot).filter(item => item.exportAssessment !== undefined);
  const counts = Object.fromEntries(exportAssessments.map(value => [value, assignments.filter(item => item.exportAssessment === value).length]));
  const selected = assignments.filter(item => (sku === undefined || item.productSku === sku) &&
    (assessment === undefined || item.exportAssessment === assessment) && (!duplicates || item.potentialDuplicate));
  return { mode: 'read_only', executionAuthorized: false, scan: snapshot.scan, coverage: snapshot.coverage, counts,
    potentialDuplicates: assignments.filter(item => item.potentialDuplicate).length, matchingAssignments: selected.length,
    ...(detail ? { results: selected.slice(0, limit).map(item => ({
      id: item.id, productSku: item.productSku, artworkSku: item.artworkSku, state: item.state, assessment: item.exportAssessment,
      source: item.source, issues: item.issues, potentialDuplicate: item.potentialDuplicate ?? false, candidates: item.candidates ?? [],
    })), truncated: selected.length > limit } : {}),
  };
}

function nextActions(snapshot: Snapshot, now: number, margin: number | undefined) {
  const { scan } = snapshot;
  const items = reviewItems(snapshot);
  const until = protectedUntil(now);
  return { mode: 'read_only', executionAuthorized: false, scan,
    protectedUntil: until === undefined ? null : new Date(until).toISOString(),
    items: items.map(({ id, productSku, artworkSku, state, shopifyProductId, bindingId, operatorApprovalRequired,
      requiredNextAction, issues, dispatches, mockupifyCorrelationId, observations, exportAssessment }) => {
      let nextAction = requiredNextAction;
      let writeDeferral: { code: string; until: string | null } | null = null;
      if (scan?.status !== 'complete' || exportAssessment === 'SCAN_INCOMPLETE') {
        nextAction = 'Refresh discovery and resolve the latest scan before acting on this snapshot.';
      } else if (state === 'MANUAL_REVIEW' && dispatches.length) {
        nextAction = 'Review the existing dispatch journal and reconcile uncertain outcomes with read-only Shopify evidence.';
      } else if (state === 'AWAITING_EXPORT') {
        nextAction = mockupifyCorrelationId ? 'Review the existing Mockupify journal and catalog evidence before preparing remaining steps.'
          : 'Review the completed catalog search and source evidence before preparing any Mockupify operation.';
        try {
          assertExportWindow(now, margin);
        } catch (error) {
          if (!(error instanceof ProductionWriteDeferred)) throw error;
          writeDeferral = { code: error.code,
            until: error.code === 'EXPORT_MARGIN_REQUIRED' ? null : new Date(error.retryAt).toISOString() };
        }
      } else if (state === 'PRE_HEXTOM' || state === 'SKU_RECOVERY_REQUIRED') {
        const skuDeferredUntil = skuWriteDeferredUntil(now);
        if (skuDeferredUntil !== undefined) {
          writeDeferral = { code: 'HEXTOM_WINDOW', until: new Date(skuDeferredUntil).toISOString() };
        }
      }
      return { id, productSku, artworkSku, state, shopifyProductId, bindingId,
        observedProductIds: observations.map(observation => observation.productId), exportAssessment, nextAction, operatorApprovalRequired, writeDeferral, issues };
    }),
  };
}

function canonicalFile(path: string): string {
  try {
    return realpathSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return join(canonicalFile(dirname(path)), basename(path));
  }
}

function sqliteFiles(path: string): string[] {
  return [path, `${path}-wal`, `${path}-shm`, `${path}-journal`];
}

export function separateQueuePath(path: string, workerPath: string): string {
  const queuePath = join(canonicalFile(dirname(path)), basename(path));
  const registryFiles = new Set([...sqliteFiles(workerPath), ...sqliteFiles(canonicalFile(workerPath))].map(canonicalFile));
  const registryIdentities = new Set([...registryFiles].map(fileIdentity).filter(Boolean));
  for (const file of sqliteFiles(queuePath)) {
    if (lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() || registryFiles.has(file) ||
        registryIdentities.has(fileIdentity(file))) {
      throw new WorkerError('PRODUCTION_QUEUE_FILE', 'Use a dedicated queue file and keep its SQLite sidecars separate from the worker database.');
    }
  }
  return queuePath;
}

export function readArtworkHistory(env: NodeJS.ProcessEnv, digest: string) {
  if (env.TEES4_PRODUCTION_QUEUE_DATABASE === undefined) return undefined;
  const workerPath = resolve(requiredText(env.TEES4_DATABASE ?? '.tees4/worker.sqlite', 'TEES4_DATABASE'));
  const path = separateQueuePath(resolve(requiredText(env.TEES4_PRODUCTION_QUEUE_DATABASE, 'TEES4_PRODUCTION_QUEUE_DATABASE')), workerPath);
  if (!fileIdentity(path)) return undefined;
  const queue = new ProductionQueue(path, true);
  try { return queue.readSourceObservations([digest]).get(digest); }
  finally { queue.close(); }
}

function configuredSourceHeaders(values: Record<string, unknown>) {
  const header = values['header-row'];
  const headerRow = header === undefined ? 1 : integer(typeof header === 'string' && /^\d+$/.test(header) ? Number(header) : NaN,
    'Header row', 1, 1_000_000);
  const garmentHeader = requiredText(values['garment-header'] ?? 'Product', 'Garment header');
  return [headerRow, garmentHeader] as const;
}

function readConfiguredSource(values: Record<string, unknown>) {
  const readSheets = authenticatedSheetsReader();
  return () => readMasterInputSupervisedRows(...configuredSourceHeaders(values), readSheets);
}

const scheduledArtworkFolders = {
  original: '1Dy_xUy5Q5Q9RZnqJyf2hCdG02bcXv8j_',
  finished: '1DaNdRijssBa00cCh0CA77F9_5EVItTFQ',
  drive: '0ANRupME4E-UlUk9PVA',
};

const priorElectricianOutput = {
  // Drive readback and the historical upload claim identify the same PNG
  // after its name was standardized. Keep the pinned file ID and checksum.
  name: '7392638536.png',
  artworkSku: '7392638536',
  variation: 'Adult' as const,
  driveFileId: '1oCD-SmZtFmFxWHzMmFylQ1zcc2yBxYRt',
  outputSha256: '5a7e38f0e695e20cd4a7de81e613d4e3ab70158020ce385ef3ded580bdbe8b80',
};

async function runArtworkOnly(values: Record<string, unknown>, env: NodeJS.ProcessEnv, clock: () => number,
  queuePath: string, workerPath: string, admission?: { live: SupervisedSourceRow; variation: ArtworkVariation; guard: () => void; creationWindow?: true;
    reconciled: MockupifyJournal; grouped: boolean }) {
  const stage = artworkStages(diagnostic);
  const base = readArtworkConfig(requiredText(values.config ?? env.TEES4_PRODUCTION_ARTWORK_CONFIG, 'Artwork configuration path'));
  const config = admission ? conditionalConfig(base) : base;
  const scope = config.automaticProduction;
  const upload = values.upload === true;
  const scheduled = values.scheduled === true;
  const groupDeadline = scheduled && upload ? clock() + scheduledArtworkGroupBudgetMs : undefined;
  if (!scope || (!admission && scope.filenameTemplate !== '{ArtworkSKU}.png')) {
    throw new WorkerError('ARTWORK_AUTOMATIC_CONFIGURATION', 'Use the authorized Tees-4 original and finished artwork folders and approved filenames.');
  }
  if (admission?.creationWindow && (scope.sourceFolderId !== scheduledArtworkFolders.original ||
      scope.destination.id !== scheduledArtworkFolders.finished || scope.destination.driveId !== scheduledArtworkFolders.drive)) {
    throw new WorkerError('ARTWORK_SCHEDULE_SCOPE', 'Use the authorized original and finished shared-drive folders.');
  }
  if (scheduled && (env.TEES4_PIPELINE_UNATTENDED_ENABLED !== 'false' || values['artwork-sku'] !== undefined ||
      scope.sourceFolderId !== scheduledArtworkFolders.original || scope.destination.id !== scheduledArtworkFolders.finished ||
      scope.destination.driveId !== scheduledArtworkFolders.drive || !scope.namingApproval)) {
    throw new WorkerError('ARTWORK_SCHEDULE_SCOPE', 'Use the approved folders and naming rules, all eligible artwork, and a disabled production pipeline.');
  }
  if (upload && (env.TEES4_ARTWORK_DRIVE_UPLOAD_ENABLED !== 'true' || !scope.namingApproval)) {
    throw new WorkerError('ARTWORK_UPLOAD_DISABLED', 'Live Drive creates require the artwork-only activation flag and naming approval.');
  }
  let writer;
  let renewableWrite;
  if (upload || scheduled) {
    const credential = env.TEES4_ARTWORK_DRIVE_WRITER_CREDENTIALS;
    if (!credential || !isAbsolute(credential) || !lstatSync(credential, { throwIfNoEntry: false })?.isFile() ||
        (env.GOOGLE_APPLICATION_CREDENTIALS && fileIdentity(credential) === fileIdentity(resolve(env.GOOGLE_APPLICATION_CREDENTIALS)))) {
      throw new WorkerError('ARTWORK_UPLOAD_CREDENTIAL_REQUIRED', 'Use a separate absolute credential file for the destination-only Drive writer.');
    }
    if (scheduled || admission?.creationWindow && upload) renewableWrite = await stage('LOAD_DRIVE_UPLOADER_CREDENTIAL', () => renewableArtworkWrite(credential));
    if (upload) {
      const driveWriter = googleDriveArtworkWriter(scope.sourceFolderId, scope.destination, credential, renewableWrite, undefined, clock);
      writer = admission ? {
        reserveId: () => { admission.guard(); return driveWriter.reserveId(); },
        create: (...args: Parameters<typeof driveWriter.create>) => {
          admission.guard();
          const source = verifyPreparation(admission.reconciled.plan).source;
          const output = args[1];
          if (output.artworkSku !== source.artworkSku || output.variation !== admission.variation ||
              output.sourceFolderId !== source.folderId || output.fileId !== source.fileId ||
              output.sourceSha256 !== source.sha256 || output.version !== source.version || output.revisionId !== source.revisionId) {
            admissionHold('ARTWORK_REVISION_CHANGED', 'Only the reconciled original may feed final artwork.');
          }
          return driveWriter.create(...args);
        },
      } : driveWriter;
    }
  }
  if ((scheduled || admission?.creationWindow && upload) && env.TEES4_ARTWORK_AUTH_MODE === 'workload') {
    const readerCredential = env.GOOGLE_APPLICATION_CREDENTIALS;
    const writerCredential = env.TEES4_ARTWORK_DRIVE_WRITER_CREDENTIALS;
    if (!readerCredential || !writerCredential) {
      throw new WorkerError('ARTWORK_WORKLOAD_CREDENTIAL_REQUIRED', 'Separate reader and writer workload credentials are required.');
    }
    assertWorkloadGoogleCredential(readerCredential, 'reader');
    assertWorkloadGoogleCredential(writerCredential, 'uploader');
  }
  const shopifyConfig = shopifyReadConfig(env);
  const selected = values['artwork-sku'] === undefined ? undefined : requiredText(values['artwork-sku'], 'Exact Artwork SKU');
  const journalPath = resolve(env.TEES4_ARTWORK_UPLOAD_JOURNAL ?? '.tees4/artwork-uploads.sqlite');
  const separateJournalPath = separateQueuePath(separateQueuePath(journalPath, workerPath), queuePath);
  if (scheduled && (!env.TEES4_ARTWORK_UPLOAD_JOURNAL || !isAbsolute(env.TEES4_ARTWORK_UPLOAD_JOURNAL) ||
      [workerPath, queuePath, separateJournalPath].some(path => !lstatSync(path, { throwIfNoEntry: false })?.isFile()))) {
    throw new WorkerError('ARTWORK_SCHEDULE_STATE', 'Use the existing registry, queue, and artwork upload journal.');
  }
  mkdirSync(dirname(separateJournalPath), { recursive: true, mode: 0o700 });
  const queue = new ProductionQueue(queuePath);
  try {
    const journal = new ArtworkUploadJournal(separateJournalPath);
    try {
      const readRegistry = () => {
        const registry = readProductionRegistry(workerPath, shopifyConfig.shopId);
        if (!admission || admission.grouped) return registry;
        // For this delivery only, distinguish the exact reconciled parent from
        // competing operations. Keep every binding, dispatch and other journal.
        const own = registry.exports.filter(e => e.journal.plan.correlation.correlationId ===
          admission.reconciled.plan.correlation.correlationId);
        if (own.length !== 1 || !isDeepStrictEqual(own[0]!.journal, admission.reconciled)) {
          admissionHold('ARTWORK_RECONCILIATION_REQUIRED', 'The reconciled journal changed during delivery.');
        }
        return { ...registry, exports: registry.exports.filter(e => e !== own[0]) };
      };
      const readSheets = authenticatedSheetsReader();
      const sourceHeaders = configuredSourceHeaders(values);
      const snapshot = admission ? queue.snapshot() : await stage('READ_ONLY_PRODUCTION_DISCOVERY', () => discoverProduction(queue, {
        shopId: shopifyConfig.shopId, shopify: new ShopifyReadonlyClient(shopifyConfig),
        readSource: () => stage('SHEETS_DISCOVERY_READ', () => readMasterInputSupervisedRows(...sourceHeaders, readSheets)),
        readRegistry,
      }, clock, stage));
      if (snapshot.scan?.status !== 'complete') {
        const report = { status: 'BLOCKED', issue: snapshot.scan?.lastError ?? 'ARTWORK_SHOPIFY_SCAN_INCOMPLETE' };
        await stage('JOURNAL_RUN_COMMIT', () => journal.recordRun(clock(), report));
        return report;
      }
      const drive = googleDriveArtwork([{ id: scope.sourceFolderId, driveId: scope.destination.driveId }, scope.destination]);
      const verifySchedule = !upload && renewableWrite ? async () => {
        await stage('VERIFY_DRIVE_UPLOADER_ACCESS', () => verifyArtworkWriterAccess(scope.destination, renewableWrite));
        await stage('DRIVE_ORIGINAL_FOLDER_LIST', () => drive.list(scope.sourceFolderId));
        const priorUpload = await stage('DESTINATION_READBACK_VERIFICATION', () => verifyExistingArtwork(drive, scope.destination, priorElectricianOutput));
        return { uploaderRefresh: 'VERIFIED', priorUpload };
      } : undefined;
      return await runAutomaticArtwork({ config, readRows: () => readMasterInputArtworkCreditRows(...sourceHeaders, readSheets),
        readiness: () => ({ snapshot: admission ? artworkDiscoverySnapshot(queue, admission.live, shopifyConfig.shopId, clock()) : queue.snapshot(), registry: readRegistry() }), drive,
        journal, clock, writer, selected, ...(admission ? { selectedVariation: admission.variation, standingAdmission: admission.creationWindow === true } : {}), knownOutput: scheduled ? priorElectricianOutput : undefined, verifySchedule, groupDeadline, progress: diagnostic });
    } finally {
      journal.close();
    }
  } finally {
    queue.close();
  }
}

function stagedPhaseCReader(values: Record<string, unknown>, env: NodeJS.ProcessEnv,
  approved = readApprovedMockupifyConfig()) {
  if (values.manifest === undefined) return undefined;
  const paths = values.manifest;
  if (!Array.isArray(paths) || !paths.length || paths.length > 4) {
    throw new WorkerError('MOCKUPIFY_DISPATCH_MANIFEST_REQUIRED', 'Supply the existing local mockup staging manifests.');
  }
  const config = readArtworkConfig(requiredText(values.config ?? env.TEES4_PRODUCTION_ARTWORK_CONFIG, 'Reviewed artwork configuration'));
  const colorPath = requiredText(values['color-mappings'], 'Existing verified supplier-color crosswalk');
  const retail = readPilotRetailApproval(values['retail-approvals'] === undefined ? undefined :
    requiredText(values['retail-approvals'], 'Pilot retail approval path'));
  const headerRow = values['header-row'] === undefined ? 1 :
    integer(Number(values['header-row']), 'Header row', 1, 1_000_000);
  const garmentHeader = requiredText(values['garment-header'] ?? 'Product', 'Garment header');
  return async (productSku: string, row: SupervisedSourceRow) => {
    const mapping = approved.config.mappings.find(entry => entry.garment === row.garment);
    if (!mapping || !productSku.startsWith(row.artworkSku + '-')) {
      throw new WorkerError('PREPARATION_GARMENT_UNMAPPED', 'The exact pilot garment needs an approved template and source SKU.');
    }
    const catalog = await mockupifyReadOnly(env).listProducts();
    const colors = resolveStagedPhaseCColors(row, mapping.templateId, catalog, readVerifiedSupplierColors(colorPath));
    const price = verifyCatalogRetailPrices(productSku, colors.map(({ color }) => ({ catalogPrice: color.price })), retail);
    if (price.status !== 'RETAIL_VERIFIED') {
      throw new WorkerError(price.status, 'The complete selected catalog must match an existing exact pilot retail approval.');
    }
    const stagedMockup = await verifyStagedPhaseCArtwork({
      row, rows: await readMasterInputArtworkCreditRows(headerRow, garmentHeader), config,
      manifests: paths.map(path => readMockupifyStagingManifest(requiredText(path, 'Mockup staging manifest'))),
      createDrive: googleDriveArtwork,
    });
    return {
      artworkSku: row.artworkSku!,
      sheetArtworkName: row.sheetArtworkName!, designerAttribution: stagedMockup.provenance.designer,
      artwork: null, stagedMockup, approvedRetailPrice: price.expected!,
      stagedCatalogDigest: mockupifyDigest(colors.map(({ color }) => color)),
      supplierColors: colors.map(({ code, color, mapping: reviewed }) => ({
        brand: 'Tultex', style: productSku.slice(row.artworkSku!.length + 1), code,
        name: color.name, mockupifyColorId: color.id, evidence: `${reviewed.approvedBy}: ${reviewed.evidence}`,
      })),
      expectedShopifyTitle: null,
    };
  };
}

async function collectStagedPhaseC(snapshot: Snapshot, registry: ReturnType<typeof readProductionRegistry>,
  sources: ReturnType<ProductionQueue['readSourceObservations']>, values: Record<string, unknown>,
  env: NodeJS.ProcessEnv, now: number, inputs: ReturnType<typeof readPreparationEvidence>,
  approved = readApprovedMockupifyConfig()) {
  const issues = new Map<string, string>();
  if (values.manifest === undefined || discoveryIssue(snapshot, now)) return issues;
  const read = stagedPhaseCReader(values, env, approved)!;
  for (const item of snapshot.items) {
    const sku = item.productSku;
    if (!sku || (values.sku && values.sku !== sku) || (values['artwork-sku'] && values['artwork-sku'] !== item.artworkSku) ||
        ![...kittensPhaseCAssignments.values()].some(candidate => candidate.artworkSku === item.artworkSku) || inputs.has(sku)) continue;
    const rows = item.source && sources.get(item.source.digest);
    if (!rows || rows.length !== 1 ||
        preparationEligibility(item, snapshot, registry, undefined, approved, now).reason !== 'PREPARATION_ARTWORK_REQUIRED') continue;
    try { inputs.set(sku, await read(sku, rows[0]!)); }
    catch (error) { issues.set(sku, asWorkerError(error).code); }
  }
  return issues;
}

async function queuePlan(snapshot: Snapshot, queue: ProductionQueue | undefined, workerPath: string,
  values: Record<string, unknown>, env: NodeJS.ProcessEnv, clock: () => number) {
  const diagnostics: { input: string; code: string }[] = [];
  const read = async <T>(label: string, operation: () => T | Promise<T>) => {
    try { return await operation(); }
    catch (error) {
      diagnostics.push({ input: label, code: asWorkerError(error).code });
      return null;
    }
  };
  const now = clock();
  const shopId = snapshot.scan?.shopId;
  const readRegistry = () => typeof shopId === 'string' ?
    read('production_registry', () => readProductionRegistry(workerPath, shopId, true)) : null;
  const registry = await readRegistry();
  const sources = queue?.readSourceObservations([...snapshot.items.flatMap(item => item.source ? [item.source.digest] : []),
    ...snapshot.pending.map(source => source.digest)]) ?? new Map();
  const configPath = values.config ?? env.TEES4_PRODUCTION_ARTWORK_CONFIG;
  const config = configPath === undefined ? null : await read('artwork_config', () =>
    readArtworkConfig(requiredText(configPath, 'Artwork configuration path')));
  const output = values['artwork-output'] ?? env.TEES4_PRODUCTION_ARTWORK_OUTPUT_DIRECTORY;
  const artworkScan = output === undefined ? null : await read('artwork_scan', () =>
    readLatestArtworkReport(configuredArtworkOutput({ output }, env), snapshot, now));
  const inventory = values['artwork-inventory'] === undefined ? undefined : await read('artwork_inventory', () =>
    readCurrentArtworkInventory(requiredText(values['artwork-inventory'], 'Inventory report path'), snapshot, config, now));
  const evidence = values.evidence ?? env.TEES4_PRODUCTION_PREPARATION_EVIDENCE ??
    (artworkScan?.status === 'complete' ? artworkScan.manifestPath : undefined);
  const preparation = await read('phase_c_evidence', () =>
    readPreparationEvidence(evidence === undefined ? undefined : requiredText(evidence, 'Phase C evidence path')));
  const reviews = [];
  for (const path of new Set((values.review ?? []) as string[])) {
    const review = await read(path, () => readQueueArtworkReview(path, values, env, readConfiguredSource(values), clock,
      googleDriveArtwork, digest => queue?.readSourceObservations([digest]).get(digest)));
    if (review) reviews.push(review);
  }
  const inputs = preparation ?? new Map();
  const stagedIssues = registry ? await collectStagedPhaseC(snapshot, registry, sources, values, env, now, inputs) : undefined;
  const result = await planProductionQueue({ snapshot, sources, registry, config, artworkScan, artworkInventory: inventory, stagedIssues,
    preparation: inputs, approved: readApprovedMockupifyConfig(), reviews, diagnostics, now }, values);
  if ((queue && mockupifyDigest(snapshot) !== mockupifyDigest(queue.snapshot())) ||
      (registry && mockupifyDigest(registry) !== mockupifyDigest(await readRegistry()))) {
    throw new WorkerError('PRODUCTION_QUEUE_PLAN_CHANGED', 'The queue or production registry changed during assessment. Run the planner again.');
  }
  return result;
}

function phaseCReads(values: Record<string, unknown>, env: NodeJS.ProcessEnv, queue: ProductionQueue, workerPath: string,
  clock: () => number, options: Pick<Parameters<typeof prepareProduction>[1],
    'inputs' | 'approved' | 'attributions' | 'electricianJournal' | 'batchStage' | 'supervisedSiblings' | 'verifyCompletedTitleMatch'>): Parameters<typeof prepareProduction>[1] {
  const { batchStage, approved } = options;
  const config = shopifyReadConfig(env);
  const readSource = readConfiguredSource(values);
  const artworkDrive: typeof googleDriveArtwork = batchStage ? folders => {
    const drive = googleDriveArtwork(folders);
    return {
      list: (...args) => batchStage('ARTWORK_DRIVE_LIST', () => drive.list(...args)),
      stat: (...args) => batchStage('ARTWORK_DRIVE_STAT', () => drive.stat(...args)),
      download: (...args) => batchStage('ARTWORK_DRIVE_DOWNLOAD', () => drive.download(...args)),
    };
  } : googleDriveArtwork;
  return {
    ...options,
    shopId: config.shopId, shopify: new ShopifyReadonlyClient(config), mockupify: () => mockupifyReadOnly(env),
    readSource, readRegistry: () => readProductionRegistry(workerPath, config.shopId, true),
    ...(values.manifest !== undefined ? { readStaged: stagedPhaseCReader(values, env, approved)! } : {}),
    readLossyApproval: path => runLocalLossyArtwork('production-artwork-lossy-status', { ...values, report: path },
      env, batchStage ? () => batchStage('ARTWORK_SHEETS', readSource) : readSource, clock, artworkDrive,
      digest => queue.readSourceObservations([digest]).get(digest)),
    readQueue: () => queue.snapshot(),
    exportMarginMinutes: settings(env).exportMarginMinutes,
  };
}

async function supervisedPhaseC(command: string, sku: string, values: Record<string, unknown>, queuePath: string,
  workerPath: string, env: NodeJS.ProcessEnv, clock: () => number) {
  if (!isRegistrationPilotSku(sku)) {
    throw new WorkerError('PHASE_C_REGISTRATION_SKU', 'Select one exact registered Phase C pilot Product SKU.');
  }
  const journalPath = isolatedRegistrationPaths(queuePath, workerPath, env);
  const reconcile = command === 'production-mockupify-supervised-reconcile';
  const review = command === 'production-mockupify-supervised-review';
  const reviewPreview = review && values.preview === true;
  const execute = values.execute === true;
  if (execute !== (values.approval !== undefined)) {
    throw new WorkerError('CLI_USAGE', 'An explicit provider write requires --execute and the exact operation approval file.');
  }
  const observation = review || reconcile ? undefined :
    parseStarsObservation(readJson(requiredText(values.observation, 'Fresh provider observation file'), 'Fresh provider observation'));
  const operation = review || reconcile ? undefined : mockupifyOperation(values.operation);
  const readStaged = reconcile ? undefined : stagedPhaseCReader(values, env);
  if (!reconcile && !readStaged) throw new WorkerError('MOCKUPIFY_DISPATCH_MANIFEST_REQUIRED', 'Supply the original Phase C staging evidence.');
  const approval = execute ? readApproval(requiredText(values.approval, 'Owner operation approval file')) : undefined;
  const reviewInput = review ? readJson(requiredText(values.review, 'Independent provider review file'), 'Independent provider review') : undefined;
  const proof = values.proof === undefined ? undefined : recoveryEvidence(requiredText(values.proof, 'Provider recovery evidence file'));
  const id = mockupifyCorrelation(masterInput.spreadsheetId, sku).correlationId;
  const readSource = readConfiguredSource(values);
  const store = new Store(workerPath, { existing: true, readOnly: !(execute || review && !reviewPreview || reconcile) });
  try {
    const current = store.getMockupifyJournal(id);
    assertSupervisedPhaseC(current.plan);
    const lock = store.readOnly ? undefined : store.productionPipeline.acquire();
    try {
      const guard = () => { if (lock) store.productionPipeline.guard(lock); };
      const verifyArtwork = async (plan: SupervisedMockupifyPlan) =>
        verifyRegisteredMockup(plan, await readStaged!(sku, plan.source), journalPath);
      const { exportMarginMinutes } = settings(env);
      const writer = new SupervisedMockupifyWriter({ store, env, clock, readSource, phaseCSupervised: true,
        mode: 'production', shopify: new ShopifyReadonlyClient(shopifyExportReadConfig(env)),
        ...(exportMarginMinutes === undefined ? {} : { exportMarginMinutes }),
        guardDispatch: guard, authorizeProductionRow: guard,
        batchStage: batchStages(undefined, name => name === 'SHOPIFY_PRODUCT_DETAILS' ? 15 * 60_000 : name === 'POST' ? 15_000 : 180_000),
        ...(observation ? { starsPreflight: { observation, verifyArtwork } } : {}),
      });
      if (reviewPreview) {
        const report = await writer.previewPhaseCOperationReview(id, reviewInput, verifyArtwork);
        return { state: 'PROVIDER_REVIEW_PREVIEW', executionAuthorized: false, correlationId: id,
          planDigest: mockupifyDigest(report.plan), ...report };
      }
      if (review) {
        const journal = await writer.finalizePhaseCOperationReview(id, reviewInput, verifyArtwork);
        return { state: 'PROVIDER_REVIEW_RECORDED', executionAuthorized: false, correlationId: id, journal };
      }
      if (reconcile) {
        guard();
        const journal = await writer.reconcile(id, proof);
        return { state: 'RECONCILIATION', correlationId: id,
          ...nextProductionMockupifyOperation(journal), journal };
      }
      const png = operation === 'upload_design' ? await verifyArtwork(current.plan) : undefined;
      if (!execute) {
        const report = await writer.reviewStarsOperation(id, operation!, png);
        return { state: 'OPERATION_REVIEW', executionAuthorized: false, productSku: sku, correlationId: id, ...report };
      }
      const journal = await writer.dispatch(id, operation!, approval, png);
      return { state: 'SUPERVISED_OPERATION', productSku: sku, correlationId: id, journal,
        reconciliationRequired: journal.claims[operation!]?.state === 'uncertain' };
    } finally { if (lock) store.productionPipeline.release(lock); }
  } finally { store.close(); }
}

function standingArtworkOptions(values: Record<string, unknown>, env: NodeJS.ProcessEnv, journalPath: string, clock: () => number, stagingDirectory: string) {
  const config = readArtworkConfig(requiredText(values.config ?? env.TEES4_PRODUCTION_ARTWORK_CONFIG, 'Reviewed artwork configuration'));
  const scope = config.automaticProduction;
  if (!scope) admissionHold('ARTWORK_AUTOMATIC_CONFIGURATION', 'Configure the approved original and finished artwork folders.');
  const readSheets = authenticatedSheetsReader();
  return { config, journalPath, clock, stagingDirectory, drive: googleDriveArtwork([
    { id: scope.sourceFolderId, driveId: scope.destination.driveId }, scope.destination,
  ]), readRows: () => readMasterInputArtworkCreditRows(...configuredSourceHeaders(values), readSheets) };
}

function standingObservation(policy: AdmissionPolicy, journal: Pick<MockupifyJournal, 'batchId' | 'designId'> & {
  plan: { correlation: { correlationId: string } };
}, evidence: unknown = readJson(policy.observation, 'Independent standing provider observation')) {
  const raw = object(evidence, 'Independent standing provider observation');
  onlyKeys(raw, ['shopId', 'shopDomain', 'observedAt', 'connectionEvidence', 'exclusiveBatchControlEvidence', 'publication',
    ...(policy.creationWindow || !policy.continuous ? ['hextom'] : ['creationIsolation'])],
    'Independent standing provider observation');
  const observation = parseStarsObservation({ ...raw, correlationId: journal.plan.correlation.correlationId,
    batchId: journal.batchId, designId: journal.designId });
  if (observation.shopId !== policy.shopId || observation.shopDomain !== policy.shopDomain) {
    admissionHold('MOCKUPIFY_WRONG_SHOP', 'The independent provider observation must describe the authorized shop.');
  }
  if (policy.continuous && !policy.creationWindow && (!observation.creationIsolation || observation.creationIsolation.validUntil > policy.expiresAt ||
      !isDeepStrictEqual([...observation.creationIsolation.templateIds].sort((a, b) => a - b), policy.templates.map(rule => rule.id).sort((a, b) => a - b)))) {
    admissionHold('PHASE_C_CREATION_ISOLATION_REQUIRED', 'The independent isolation must cover the exact authorized templates and grant interval.');
  }
  if (policy.creationWindow) return { ...observation, creationWindow: { approvedAt: policy.approvedAt,
    expiresAt: policy.expiresAt, owner: policy.owner, evidence: policy.evidence, templateIds: policy.templates.map(rule => rule.id) } };
  return observation;
}

async function standingTemplateMetadata(live: TemplateReview,
  policy: AdmissionPolicy, rule: AdmissionPolicy['templates'][number], store: Store,
  client: ReturnType<typeof mockupifyReadOnly>, now: number, colors?: VerifiedSupplierColors) {
  if (rule.metadataEvidence) {
    const evidence = readTemplateEvidence(rule.metadataEvidence, now, policy.creationWindow);
    assertTemplateEvidenceGrant(evidence, policy, rule);
    verifyTemplateCatalog(evidence, live);
    if (evidence.schemaVersion === 1 && !(policy.creationWindow && rule.id === 10681)) await verifyTemplateReference(evidence, store, client);
    else verifyTemplateSupplierEvidence(evidence, colors);
    return { ...evidence, evidenceSource: evidence.dashboard.reference };
  }
  if (policy.creationWindow) admissionHold('PHASE_C_TEMPLATE_APPROVAL_REQUIRED', 'Pin a separately documented owner approval for this template.');
  const metadata = reviewedTemplateMetadata(live, rule.id);
  if (metadata.digest !== rule.metadataDigest) {
    admissionHold('PHASE_C_TEMPLATE_METADATA_CHANGED', 'Template output metadata differs from the reviewed standing policy.');
  }
  return { ...metadata, evidenceSource: 'Authenticated Mockupify catalog' };
}

async function buildStandingReview(policy: AdmissionPolicy, journal: MockupifyJournal, store: Store, env: NodeJS.ProcessEnv, clock: () => number,
  colors: VerifiedSupplierColors) {
  const { plan } = journal;
  const rule = admissionTemplate(policy, plan.source)!;
  const observation = standingObservation(policy, journal);
  assertStarsObservation(journal, 'create_batch', observation, clock());
  const safety = starsSafety(observation);
  if (!observation.publication || !safety || !policy.continuous && (clock() - observation.publication.verifiedAt > 30 * 60_000 ||
      observation.publication.verifiedAt > clock() || safety.startsAt > clock() ||
      clock() - safety.startsAt > 30 * 60_000 || safety.endsAt <= clock() + 60 * 60_000)) {
    admissionHold('PHASE_C_PUBLICATION_EVIDENCE_REQUIRED', 'Supply current independent zero-publication and Hextom hold evidence for the connected shop.');
  }
  const client = mockupifyReadOnly(env);
  const live = await client.listProductsForExportReview(rule.id, policy.creationWindow);
  const metadata = await standingTemplateMetadata(live, policy, rule, store, client, clock(), colors);
  const text = plan.review.design.description.replace(/[&<>]/g, character =>
    character === '&' ? '&amp;' : character === '<' ? '&lt;' : '&gt;');
  return {
    registeredPlanDigest: mockupifyDigest(plan), by: policy.owner,
    evidence: `${policy.evidence} (standing grant ${policy.digest}); template metadata ${metadata.digest} from ${metadata.evidenceSource}; ${observation.publication.evidence}`,
    observedAt: policy.continuous ? clock() : Math.min(observation.observedAt, observation.publication.verifiedAt, safety.startsAt),
    templateId: rule.id, colorIds: plan.correlation.mockupifyColorIds,
    livePublications: 0, stagedPublications: 0, remainsUnpublishedUntilReview: true,
    review: { ...plan.review, shop: { ...plan.review.shop, connectionEvidence: observation.connectionEvidence },
      product: { ...plan.review.product, title: `${plan.review.design.title} ${metadata.title}`,
        descriptionHtml: '<p>' + text + '</p>', tags: projectedTemplateTags(plan.review.design.search_tags, metadata.tags) },
      initialDescriptionEvidence: 'Verified empty template description and registered designer-attributed design text.',
      exclusiveBatchControlEvidence: observation.exclusiveBatchControlEvidence, publicationSafety: safety },
  };
}

function standingCatalogReader(env: NodeJS.ProcessEnv, colorPath: unknown, policy: AdmissionPolicy,
  rule: AdmissionPolicy['templates'][number], store: Store, clock: () => number) {
  const colorMappings = readVerifiedSupplierColors(requiredText(colorPath, 'Approved supplier color crosswalk'));
  return async (row: SupervisedSourceRow) => {
    const client = mockupifyReadOnly(env);
    const live = await client.listProductsForExportReview(rule.id, policy.creationWindow);
    await standingTemplateMetadata(live, policy, rule, store, client, clock(), colorMappings);
    const colors = resolveStandingPhaseCColors(row, rule.id, live.catalog, colorMappings);
    if (colors.chosen.some(({ color }) => color.price !== rule.price)) {
      admissionHold('RETAIL_CATALOG_PRICE_MISMATCH', 'Every selected color must match the standing retail price.');
    }
    return colors;
  };
}

async function prepareStandingRow(options: {
  values: Record<string, unknown>; env: NodeJS.ProcessEnv; clock: () => number; queuePath: string; workerPath: string; journalPath: string;
  store: Store; shopify: ShopifyReadonlyClient; approved: ReturnType<typeof readApprovedMockupifyConfig>;
  readSource: ReturnType<typeof readConfiguredSource>; source: SupervisedSourceRow; policy: AdmissionPolicy;
  guard: () => void; verifyPilot: () => Promise<void>; skuEvidence?: Parameters<typeof verifyAutomaticSkuAuthority>[1];
  groupOnly?: boolean; profile?: string;
  preview?: AdmissionPreview;
  recovery?: FestiveRecovery;
  queued?: { entry: QueuedSource; checkpoint: SheetQueueCheckpoint };
  identityCatalog?: CandidateIdentityCatalog;
}) {
  const { values, env, clock, queuePath, workerPath, journalPath, store, shopify, approved, readSource, source, policy, guard } = options;
  const sku = source.productSku!;
  if (!store.hasVerifiedMockupifyDurability()) admissionHold('MOCKUPIFY_DURABLE_STORAGE_REQUIRED', 'Verify restorable SQLite storage before standing admission.');
  if (!policy.continuous || policy.creationWindow) {
    if (!options.skuEvidence) admissionHold('PHASE_C_SKU_POLICY_REQUIRED', 'Supply the separate Shopify SKU authorization for this production route.');
    verifyAutomaticSkuAuthority(store, options.skuEvidence, clock());
  }
  await options.verifyPilot();
  const rule = admissionTemplate(policy, source)!;
  const mapping = approved.config.mappings.find(entry => entry.garment === source.garment && entry.templateId === rule.id);
  if (!mapping) admissionHold('PREPARATION_GARMENT_UNMAPPED', 'The standing template must match the independently approved garment mapping.');
  const correlationId = mockupifyCorrelation(masterInput.spreadsheetId, sku).correlationId;
  const observation = standingObservation(policy, {
    plan: { correlation: { correlationId } }, batchId: null, designId: null,
  });
  if (observation.observedAt > clock() || !policy.continuous && clock() - observation.observedAt > 30 * 60_000) {
    admissionHold('STARS_PROVIDER_OBSERVATION_REQUIRED', 'Refresh the independent account and exclusive batch-control observation.');
  }
  const identity = await shopify.verifyShop();
  if (identity.id !== policy.shopId || identity.domain !== policy.shopDomain) {
    admissionHold('MOCKUPIFY_WRONG_SHOP', 'Verify the connected Shopify identity before artwork and product admission.');
  }
  const stage = batchStages(event => reportWorkerStage({ ...event, event: 'phase_c_admission_stage', sku }),
    name => name === 'REGISTRATION_PHASE_C' ? 24 * 60_000 : name === 'SHOPIFY_PRODUCT_DETAILS' ? 15 * 60_000 : 180_000);
  const artwork = { ...standingArtworkOptions(values, env, journalPath, clock, dirname(workerPath)),
    admissionPreview: options.preview ?? new AdmissionPreview(), reportMissingOriginal: policy.continuous };
  const variation = artwork.config.garmentVariations.get(source.garment ?? '');
  if (!variation) admissionHold('ARTWORK_GARMENT_MAPPING_REQUIRED', 'Configure the verified production artwork variation.');
  const verifyCatalog = standingCatalogReader(env, values['color-mappings'], policy, rule, store, clock);
  const verifiedHandoff = () => {
    const handoffs = readArtworkUploadHandoffs(journalPath, true).filter(item =>
      item.artworkSku === source.artworkSku && item.variation === variation);
    return handoffs.length === 1 ? handoffs[0]?.sourcePin : undefined;
  };
  if (options.queued) {
    const { entry, checkpoint } = options.queued;
    const fresh = assertQueueSource(entry.row, await readSource());
    if (fresh.sourceRow !== entry.row.sourceRow) admissionHold('PREPARATION_SOURCE_CHANGED', 'Rebind the moved row on the next cycle.');
    await stage('STANDING_TEMPLATE_EVIDENCE', () => verifyCatalog(fresh));
    checkpoint.record(entry, clock(), undefined, undefined, true);
  }
  // A recovery may only consume its existing historical handoff. New admission
  // must never generate a finished print file as a side effect of discovery.
  const pin = options.recovery ? verifiedHandoff() : undefined;
  if (options.recovery && !pin) admissionHold('PHASE_C_ARTWORK_RECEIPT_REQUIRED', 'Recover the original handoff first.');
  if (!pin && (!policy.continuous || !policy.creationWindow)) {
    admissionHold('PHASE_C_CREATION_SCOPE', 'Require standing creation authority for original-first preparation.');
  }
  if (!pin && env.TEES4_ARTWORK_DRIVE_UPLOAD_ENABLED !== 'true') {
    admissionHold('ARTWORK_UPLOAD_DISABLED', 'Require the approved final artwork route before accepting new work.');
  }
  const queue = new ProductionQueue(queuePath, true);
  let candidate: Awaited<ReturnType<typeof standingArtwork>> | undefined;
  try {
    const preview = () => previewPhaseCRegistration(sku, {
      ...phaseCReads(values, env, queue, workerPath, clock, {
        inputs: new Map(), approved, batchStage: stage,
        ...(policy.continuous && policy.creationWindow ? { verifyCompletedTitleMatch: completedTitleMatchVerifier(store, env, readSource) } : {}),
      }),
      ...(options.groupOnly ? { readQueue: () => artworkDiscoverySnapshot(queue, source, policy.shopId, clock()) } :
        options.queued ? { readQueue: () => {
        const snapshot = queue.snapshot();
        const entry = options.queued!.entry;
        const item = entry.item!;
        const matches = snapshot.items.filter(current => current.productSku === entry.productSku);
        if (!entry.maintenanceDigest || matches.length !== 1 || matches[0]!.id !== item.id || mockupifyDigest(matches[0]) !== entry.maintenanceDigest) {
          admissionHold('PREPARATION_QUEUE_CHANGED', 'The periodic reconciliation evidence changed during admission.');
        }
        return { ...snapshot, items: snapshot.items.map(current => current.id === item.id ? item : current) };
      } } : {}),
      catalogCache: store.shopifyCatalogCache,
      ...(options.identityCatalog ? { identityCatalog: { catalog: options.identityCatalog, shopify } } : {}),
      readStaged: async (_sku, row) => {
        const colors = await verifyCatalog(row);
        guard();
        candidate = pin ? await standingArtwork(row, pin, artwork) :
          await stage('MOCKUPIFY_PREPARATION', () => admissionMockup(row, { ...artwork, profile: options.profile }));
        return { artworkSku: row.artworkSku!, sheetArtworkName: row.sheetArtworkName!,
          designerAttribution: candidate.provenance.designer, artwork: null, stagedMockup: candidate,
          approvedRetailPrice: rule.price, stagedCatalogDigest: mockupifyDigest(colors.chosen.map(({ color }) => color)),
          ...colors.evidence, expectedShopifyTitle: null };
      },
    }, journalPath, clock, { digest: policy.digest, price: rule.price, continuous: policy.continuous });
    const { plan, planDigest } = await preview();
    if (policy.continuous) assertStarsObservation(unclaimedMockupifyJournal(plan), 'create_batch', observation, clock());
    if (options.recovery) assertFestiveRecovery(options.recovery, plan);
    if (options.groupOnly) {
      const pending = unclaimedMockupifyJournal(plan, true);
      const review = await buildStandingReview(policy, pending, store, env, clock,
        readVerifiedSupplierColors(requiredText(values['color-mappings'], 'Supplier evidence')));
      return reviewedPhaseCPlan(pending, review, clock()).plan;
    }
    const writer = new SupervisedMockupifyWriter({ store, env, clock, readSource, shopify,
      mode: 'production', phaseCSupervised: true, batchStage: stage, catalogCache: store.shopifyCatalogCache,
      ...(options.identityCatalog ? { identityCatalog: { catalog: options.identityCatalog, shopify } } : {}),
      authorizeStandingPlan: plan => {
        guard();
        assertStandingAdmissionPlan(policy, plan);
      } });
    return await writer.registerProductionRow(plan, candidate!.png, {
      scope: 'local_registration_only', planDigest, approvedBy: policy.owner,
      evidence: options.recovery ? festiveRegistrationEvidence(options.recovery) : `${policy.evidence} (standing grant ${policy.digest})`,
    }, async () => (await preview()).plan);
  } finally { queue.close(); }
}

async function admitStandingRow(options: Parameters<typeof prepareStandingRow>[0]) {
  const journal = await prepareStandingRow(options);
  if (!('plan' in journal)) admissionHold('EXPORT_GROUP_SCOPE', 'Require a registered individual journal.');
  return journal;
}

function completedTitleMatchVerifier(store: Store, env: NodeJS.ProcessEnv, readSource: () => Promise<SupervisedSourceRow[]>) {
  return async (journal: MockupifyJournal) => {
    try {
      const config = shopifyExportReadConfig(env);
      const shopify = new ShopifyReadonlyClient(config);
      const verify = journal.directFinalization ? verifyDirectSkuCompletion : verifyPipelineCompletion;
      const verified = await verify(store, journal.plan.correlation.correlationId, {
        shopId: config.shopId, readSource, readPublicationProduct: id => shopify.productForExport(id),
        readExport: async id => completedArchive(journal, id) ?? mockupifyReadOnly(env).getExport(id),
      });
      const finalSkus = 'finalSkuVerified' in verified ? verified.finalSkuVerified : verified.hextomVerified;
      return finalSkus && verified.source.completion === 'Yes' &&
        verified.assignment.productId === journal.shopifyProductGid &&
        verified.assignment.productSku === journal.plan.correlation.productSku &&
        verified.digest === journal.trackedCompletion?.verificationDigest;
    } catch (error) {
      if (!(error instanceof WorkerError)) throw error;
      return false;
    }
  };
}

async function previewStandingRow(options: {
  values: Record<string, unknown>; env: NodeJS.ProcessEnv; clock: () => number; queuePath: string; workerPath: string;
  journalPath: string; store: Store; approved: ReturnType<typeof readApprovedMockupifyConfig>; source: SupervisedSourceRow; policy: AdmissionPolicy;
}) {
  const { values, env, clock, queuePath, workerPath, journalPath, store, approved, source, policy } = options;
  const sku = source.productSku!;
  const rule = admissionTemplate(policy, source);
  if (!rule || !approved.config.mappings.some(entry => entry.garment === source.garment && entry.templateId === rule.id)) {
    admissionHold('PREPARATION_GARMENT_UNMAPPED', 'Match the standing template to the approved garment mapping.');
  }
  const artwork = { ...standingArtworkOptions(values, env, journalPath, clock, dirname(workerPath)), reportMissingOriginal: policy.continuous };
  const variation = artwork.config.garmentVariations.get(source.garment ?? '');
  if (!variation) admissionHold('ARTWORK_GARMENT_MAPPING_REQUIRED', 'Configure the verified artwork variation.');
  const stage = batchStages(event => diagnostic({ ...event, event: 'phase_c_preview_stage', sku }));
  const readColors = standingCatalogReader(env, values['color-mappings'], policy, rule, store, clock);
  const colors = await stage('STANDING_TEMPLATE_EVIDENCE', () => readColors(source));
  const { correlationId, batchName, designReference } = mockupifyCorrelation(masterInput.spreadsheetId, sku);
  const summary = {
    sourceRow: source.sourceRow, productSku: sku, artworkSku: source.artworkSku,
    title: source.title, garment: source.garment, templateId: rule.id, variation, correlationId, batchName, designReference,
    sourceDigest: mockupifyDigest([masterInput, [source]]), templateMetadataDigest: rule.metadataDigest,
    colors: colors.chosen.map(({ selection, color }) => ({
      ...(/^\d{2}$/u.test(selection) ? { code: selection } : {}), ...color,
    })), variantCount: colors.chosen.reduce((total, { color }) => total + color.sizes.length, 0),
    executionAuthorized: false,
  };
  const handoff = readArtworkUploadHandoffs(journalPath, true).find(item =>
    item.artworkSku === source.artworkSku && item.variation === variation);
  const conditional = policy.continuous && policy.creationWindow && sku !== festiveRecoverySku;
  if (!conditional && !handoff?.sourcePin) {
    if (policy.creationWindow) await standingOriginalProbe(artwork)(source);
    return { ...summary, issue: 'PHASE_C_ARTWORK_RECEIPT_REQUIRED', artwork: null, planDigest: null };
  }
  const pin = handoff?.sourcePin;
  const queue = new ProductionQueue(queuePath, true);
  try {
    const report = await previewPhaseCRegistration(sku, {
      ...phaseCReads(values, env, queue, workerPath, clock, {
        inputs: new Map(), approved, batchStage: stage,
        ...(policy.continuous && policy.creationWindow ? {
          verifyCompletedTitleMatch: completedTitleMatchVerifier(store, env, readConfiguredSource(values)),
        } : {}),
      }),
      readStaged: async (_sku, row) => {
        const reviewedColors = await readColors(row);
        const candidate = conditional ? await admissionMockup(row, artwork, undefined, true) :
          await standingArtwork(row, pin!, artwork, undefined, true);
        return { artworkSku: row.artworkSku!, sheetArtworkName: row.sheetArtworkName!,
          designerAttribution: candidate.provenance.designer, artwork: null, stagedMockup: candidate,
          approvedRetailPrice: rule.price, stagedCatalogDigest: mockupifyDigest(reviewedColors.chosen.map(({ color }) => color)),
          ...reviewedColors.evidence, expectedShopifyTitle: null };
      },
    }, journalPath, clock, { digest: policy.digest, price: rule.price, readOnly: true, continuous: policy.continuous });
    if (policy.continuous) {
      const journal = unclaimedMockupifyJournal(report.plan);
      assertStarsObservation(journal, 'create_batch', standingObservation(policy, journal), clock());
    }
  return { ...summary, issue: null, artwork: report.plan.artwork, planDigest: report.planDigest,
      ...(sku === festiveRecoverySku ? { recoveryDatabase: festiveRecoveryDatabase(workerPath) } : {}),
      coverage: report.coverage, writeDeferral: report.writeDeferral, unresolvedReview: report.unresolvedReview };
  } finally { queue.close(); }
}

async function authorizedPhaseCCycle(values: Record<string, unknown>, queuePath: string, workerPath: string,
  env: NodeJS.ProcessEnv, clock: () => number, preparedRows?: SupervisedSourceRow[],
  polling?: { expected: PollScope | undefined; arm: (scope: PollScope) => void }) {
  const invocationStarted = clock();
  const execute = values.execute === true;
  const recoveryPath = values['festive-recovery'] === undefined ? undefined : requiredText(values['festive-recovery'], 'Festive recovery approval path');
  if (recoveryPath && (!isAbsolute(recoveryPath) || !execute || values.admit !== true || values.candidate !== festiveRecoverySku ||
      env.TEES4_PIPELINE_UNATTENDED_ENABLED !== 'false' || env.TEES4_ARTWORK_DRIVE_UPLOAD_ENABLED === 'true' ||
      env.TEES4_MASTER_INPUT_COMPLETION_WRITE_ENABLED === 'true')) {
    admissionHold('FESTIVE_RECOVERY_AUTHORIZATION', 'Use a manual exact-SKU cycle with unattended production, artwork uploads and sheet writes disabled.');
  }
  if (execute && !recoveryPath && env.TEES4_PIPELINE_UNATTENDED_ENABLED !== 'true') {
    throw new WorkerError('PHASE_C_AUTOMATION_DISABLED', 'Enable the authorized product runner explicitly.');
  }
  const policyPath = requiredText(values.policy, 'Owner Phase C automation policy path');
  if (!isAbsolute(policyPath)) throw new WorkerError('PHASE_C_POLICY_INVALID', 'Use an absolute owner policy path.');
  const loadPolicy = () => {
    const raw = readJson(policyPath, 'Owner Phase C automation policy');
    if (values.admit !== true) return parseAuthorizedCyclePolicy(raw, clock());
    const policy = parseAdmissionPolicy(raw, clock());
    for (const rule of policy.continuous ? [] : policy.templates) {
      if (rule.metadataEvidence) assertTemplateEvidenceGrant(readTemplateEvidence(rule.metadataEvidence, clock()), policy, rule);
    }
    return policy;
  };
  const policy = loadPolicy();
  const policyDigest = mockupifyDigest(policy);
  const journalPath = isolatedRegistrationPaths(queuePath, workerPath, env, 'creationWindow' in policy && policy.creationWindow);
  const readSource = readConfiguredSource(values);
  const standing = 'templates' in policy ? policy : undefined;
  if (execute && standing?.continuous && env.TEES4_SCHEDULED_PRODUCT_CYCLE === 'true') assertScheduledTemplateSet(standing);
  const selectedSku = values.candidate === undefined ? undefined : requiredText(values.candidate, 'Exact candidate Product SKU');
  if (selectedSku && !standing) admissionHold('CLI_USAGE', 'Candidate selection requires the standing admission policy.');
  const completionWriteEnabled = execute && env.TEES4_MASTER_INPUT_COMPLETION_WRITE_ENABLED === 'true';
  const completionExport = values['completion-only-export'];
  const completionExportId = completionExport === undefined ? undefined : integer(
    typeof completionExport === 'string' && /^[1-9]\d*$/u.test(completionExport) ? Number(completionExport) : NaN,
    'Exact acknowledged export ID', 1, Number.MAX_SAFE_INTEGER);
  if (completionExportId !== undefined && (!selectedSku || !standing?.creationWindow || !standing.continuous ||
      !completionWriteEnabled || recoveryPath || env.TEES4_SCHEDULED_PRODUCT_CYCLE !== 'true')) {
    admissionHold('PHASE_C_COMPLETION_MODE_REQUIRED', 'Use the scheduled direct-completion route with the exact SKU and acknowledged export ID.');
  }
  if (execute && standing?.continuous && !standing.creationWindow &&
      (completionWriteEnabled || env.TEES4_ARTWORK_DRIVE_UPLOAD_ENABLED === 'true')) {
    admissionHold('PHASE_C_CREATION_SCOPE', 'Use standing row selection and the authorized creation window for live artwork handoff.');
  }
  const deferredUntil = standing?.continuous && (execute || env.TEES4_SCHEDULED_PRODUCT_CYCLE === 'true') ? unattendedDeferredUntil(clock()) : undefined;
  if (deferredUntil !== undefined) return { mode: 'continuous_creation', summary: { deferred: 1 },
    results: [{ sku: null, state: 'deferred', issue: 'PRODUCTION_WINDOW', retryAt: deferredUntil }] };
  if (standing?.creationWindow && completionWriteEnabled) {
    assertWorkloadGoogleCredential(requiredText(env.GOOGLE_APPLICATION_CREDENTIALS, 'Sheets workload credentials'), 'reader');
  }

  if (standing && values.manifest !== undefined) admissionHold('PHASE_C_POLICY_INVALID', 'Standing admission uses automatic artwork evidence, not a per-row manifest.');
  const readStaged = standing ? undefined : stagedPhaseCReader(values, env);
  const { exportMarginMinutes } = settings(env);
  const loadRecovery = recoveryPath && standing ? () => parseFestiveRecovery(readJson(recoveryPath, 'Owner Festive recovery approval'),
    standing, festiveRecoveryDatabase(workerPath), clock()) : undefined;
  const recovery = loadRecovery?.();
  if (recovery && (exportMarginMinutes === undefined || exportMarginMinutes < 60)) {
    admissionHold('STARS_EXPORT_MARGIN_REQUIRED', 'Configure a reviewed export margin of at least 60 minutes.');
  }
  const shopify = new ShopifyReadonlyClient(shopifyExportReadConfig(env));
  let operationObservationDigest = standing?.continuous && execute ?
    mockupifyDigest(readJson(standing.observation, 'Independent standing provider observation')) : undefined;
  const store = new Store(workerPath, { existing: true, readOnly: !execute });
  const id = (sku: string) => mockupifyCorrelation(masterInput.spreadsheetId, sku).correlationId;
  const spreadsheetFirst = !!preparedRows && !!standing?.creationWindow && standing.continuous && execute && !selectedSku && !recovery;
  const artworkWorkerPath = env.TEES4_LEGACY_ARTWORK_WORKER_DATABASE;
  const readStandingRegistry = (shopId: string) => readProductionRegistry(workerPath, shopId, true,
    artworkWorkerPath ? { artworkWorkerPath } : {});
  const completionScope = (sku: string, exportId: number) => ({
    sku, correlationId: id(sku), exportId,
    read() {
      if (standing) {
        const { outstanding } = standingQueueRoute(readStandingRegistry(standing.shopId), standing.shopId, standing.digest, sku);
        if (outstanding && outstanding.plan.correlation.correlationId !== this.correlationId) {
          admissionHold('PHASE_C_COMPLETION_EXPORT_REQUIRED', 'A different journal owns the completion slot.');
        }
      }
      const entries = store.mockupifyJournalsForExport(this.exportId);
      if (entries.length !== 1 || entries[0]?.plan.correlation.correlationId !== this.correlationId) {
        admissionHold('PHASE_C_COMPLETION_EXPORT_REQUIRED', 'The export must belong to exactly one journal for the specified SKU.');
      }
      const record = store.inspectMockupifyJournal(this.correlationId);
      assertCompletionOnlyExport(this, record.journal, record.history);
      return record;
    },
  });
  let completionOnly = completionExportId !== undefined && selectedSku ? completionScope(selectedSku, completionExportId) : undefined;
  let checkpoint: SheetQueueCheckpoint | undefined;
  let identityCatalog: CandidateIdentityCatalog | undefined;
  let lock: string | undefined;
  try {
    if (execute) lock = store.productionPipeline.acquire();
    if (polling?.expected) {
      const prior = polling.expected;
      if (prior.groupId) {
        const pending = store.productionExportGroups().pending();
        if (!spreadsheetFirst || env.TEES4_SHARED_ARTWORK_EXPORT !== 'true' || !pending ||
            pending.group.id !== prior.groupId || prior.groupId !== prior.correlationId ||
            pending.children[0]?.journal.plan.correlation.productSku !== prior.sku ||
            pending.group.terminal || pending.group.exportId !== prior.exportId ||
            pending.group.claims.start_export?.state !== 'acknowledged' ||
            mockupifyDigest(pending.group) !== prior.journalDigest || policyDigest !== prior.policyDigest) {
          admissionHold('PHASE_C_COMPLETION_EXPORT_CHANGED', 'The grouped export changed between polls.');
        }
      } else if (!completionOnly || policyDigest !== prior.policyDigest || completionOnly.correlationId !== prior.correlationId ||
          completionOnly.exportId !== prior.exportId || completionOnly.sku !== prior.sku ||
          mockupifyDigest(completionOnly.read().journal) !== prior.journalDigest) {
        admissionHold('PHASE_C_COMPLETION_EXPORT_CHANGED', 'The acknowledged journal or policy changed between polls.');
      }
    }
    const completionSource = spreadsheetCompletionContext(spreadsheetFirst, polling?.expected);
    if (execute && standing?.continuous) store.assertContinuousPublicationClear(standing.shopId);
    const inspectIfPresent = (sku: string) => {
      try { return store.inspectMockupifyJournal(id(sku)); }
      catch (error) {
        if (!(error instanceof WorkerError) || error.code !== 'MOCKUPIFY_JOURNAL_NOT_FOUND') throw error;
        return undefined;
      }
    };
    const getJournalIfPresent = (sku: string) => {
      try { return store.getMockupifyJournal(id(sku)); }
      catch (error) {
        if (!(error instanceof WorkerError) || error.code !== 'MOCKUPIFY_JOURNAL_NOT_FOUND') throw error;
        return undefined;
      }
    };
    const originalRecoveryRecord = recovery ? inspectIfPresent(festiveRecoverySku) : undefined;
    if (recovery && originalRecoveryRecord) assertFestiveRecovery(recovery, originalRecoveryRecord.journal.plan, originalRecoveryRecord);
    const recoveryObservation = recovery && standing ? readJson(standing.observation, 'Independent Festive provider observation') : undefined;
    const guard = () => {
      guardUnattendedRequest();
      if (lock) store.productionPipeline.guard(lock);
      completionOnly?.read();
      if (execute && standing?.continuous) store.assertContinuousPublicationClear(standing.shopId);
      if (mockupifyDigest(loadPolicy()) !== policyDigest) {
        throw new WorkerError('PHASE_C_POLICY_CHANGED', 'The owner authorization changed during the cycle.');
      }
      if (standing && operationObservationDigest &&
          mockupifyDigest(readJson(standing.observation, 'Independent standing provider observation')) !== operationObservationDigest) {
        admissionHold('PHASE_C_PROVIDER_OBSERVATION_CHANGED', 'The independent shop observation changed. Re-evaluate the operation before dispatch.');
      }
      if (recovery && standing) {
        const now = clock();
        if (mockupifyDigest(loadRecovery!()) !== mockupifyDigest(recovery) ||
            mockupifyDigest(readJson(standing.observation, 'Independent Festive provider observation')) !== mockupifyDigest(recoveryObservation)) {
          admissionHold('FESTIVE_RECOVERY_AUTHORIZATION', 'The owner approval or independent observation changed during the manual cycle.');
        }
        const record = inspectIfPresent(festiveRecoverySku);
        const receipt = record && assertFestiveRecovery(recovery, record.journal.plan, record);
        const observation = standingObservation(standing, { batchId: record?.journal.batchId ?? null,
          designId: record?.journal.designId ?? null, plan: { correlation: { correlationId: id(festiveRecoverySku) } } }, recoveryObservation);
        if (!observation.publication || observation.publication.verifiedAt > now || now - observation.publication.verifiedAt > 30 * 60_000 ||
            !observation.hextom || observation.hextom.verifiedAt > now || now - observation.hextom.verifiedAt > 30 * 60_000 ||
            observation.hextom.holdUntil <= now) {
          admissionHold('STARS_HEXTOM_HOLD_UNVERIFIED', 'Refresh the independent zero-publication and Hextom hold evidence.');
        }
        const holdPath = requiredText(env.TEES4_AUTOMATIC_SKU_HEXTOM_FILE, 'Independent Hextom shop hold path');
        if (!isAbsolute(holdPath)) admissionHold('SKU_EXECUTION_HEXTOM_HOLD', 'Use the protected absolute Hextom shop-hold path.');
        assertFestiveRecoveryHold(readJson(holdPath, 'Current independent Hextom shop hold'), clock, receipt?.at ?? now);
        if (!record) assertExportWindow(now, exportMarginMinutes);
      }
    };
    if (execute && standing?.creationWindow && env.TEES4_SCHEDULED_PRODUCT_CYCLE === 'true') {
      const directory = requiredText(env.TEES4_MOCKUPIFY_DURABILITY_BACKUP_DIRECTORY, 'Existing verified durability backup directory');
      if (!isAbsolute(directory)) admissionHold('MOCKUPIFY_DURABILITY_VERIFICATION', 'Use the absolute existing verified backup directory.');
      const status = await store.renewMockupifyDurability(directory, () => {
        guard();
        assertProductionWindow(clock(), 5 * 60_000);
      });
      if (status.renewed) diagnostic({ event: 'phase_c_durability_renewed', expiresAt: status.expiresAt });
    }
    const evidence = {
      shopId: policy.shopId, shopify, readExport: (exportId: number) =>
        (completionOnly ? completionReads(env, store, clock) : mockupifyReadOnly(env)).getExport(exportId),
      readMasterInput: () => readMasterInputProductionRows(configuredSourceHeaders(values)[0], authenticatedSheetsReader()),
      readPublicationProduct: (gid: string) => shopify.productForExport(gid),
    };
    const finishArtwork = async (current: MockupifyJournal, check: () => void, grouped: boolean) => {
      const plan = current.plan;
      const { artworkSku, productSku } = plan.correlation;
      if (!execute || !lock || !standing?.continuous || !standing.creationWindow || plan.review.shop.id !== standing.shopId ||
          current.batchId === 6240 || productSku === quarantine6240.sku || plan.productionRow?.standingPolicyDigest !== standing.digest) {
        admissionHold('ARTWORK_RECONCILIATION_REQUIRED', 'Require a terminal export and exact reconciled garment identity.');
      }
      const protect = () => { check(); guard(); assertProductionWindow(clock(), 90_000); };
      protect();
      const receipt = reconciledPreparation(current);
      const options = standingArtworkOptions(values, env, journalPath, clock, dirname(workerPath));
      const variation = options.config.garmentVariations.get(plan.source.garment ?? '');
      if (!variation || variation !== plan.productionRow.variation) admissionHold('ARTWORK_GARMENT_MAPPING_REQUIRED', 'Verify the pinned variation.');
      const latest = () => readArtworkUploadHandoffs(journalPath, true).filter(item =>
        item.artworkSku === artworkSku && item.variation === variation);
      // Group admission already revalidated this original under its coordinated lease.
      // For a single, verify it again even if a prior final upload can be reused.
      if (!grouped) {
        await completionMockup(plan, options, !!current.trackedCompletion);
      }
      if (!latest().length) {
        if (current.directFinalization || current.trackedCompletion || env.TEES4_ARTWORK_DRIVE_UPLOAD_ENABLED !== 'true') {
          admissionHold('PHASE_C_ARTWORK_RECEIPT_REQUIRED', 'Recover the verified finished artwork before continuing.');
        }
        protect();
        const run = await runArtworkOnly({ ...values, 'artwork-sku': artworkSku, upload: true }, env, clock, queuePath, workerPath,
          { live: resolveRegisteredSheetSource(plan, await readSource()), variation, guard: protect, creationWindow: true, reconciled: current, grouped });
        if (!('results' in run)) admissionHold('ARTWORK_SHOPIFY_SCAN_INCOMPLETE', 'Require the current source scan.');
        const pin = originalFromRun(run, artworkSku, variation, productSku);
        if (pin.sha256 !== receipt.source.sha256 || pin.fileId !== receipt.source.fileId ||
            pin.version !== receipt.source.version || pin.revisionId !== receipt.source.revisionId) {
          admissionHold('ARTWORK_REVISION_CHANGED', 'The final artwork used a different original.');
        }
      }
      const output = assertCurrentMockupHandoff(plan, journalPath);
      const handoff = latest()[0];
      if (!handoff || handoff.driveFileId !== output.driveFileId || handoff.outputSha256 !== output.currentProductionSha256) {
        admissionHold('MOCKUPIFY_HANDOFF_SUPERSEDED', 'Reconcile the exact finished output.');
      }
      await verifyFinishedArtwork(options, artworkSku, variation, handoff);
      protect();
      return { driveFileId: output.driveFileId, productionSha256: output.currentProductionSha256 };
    };
    const useDirectSkus = !!standing?.creationWindow && !recovery;
    const verify = (sku: string) => (useDirectSkus ? verifyDirectSkuCompletion : verifyPipelineCompletion)(
      store, id(sku), { ...evidence, readSource, allowMovedCompletionSource: completionSource && !!completionOnly });
    const skuPolicy = env.TEES4_AUTOMATIC_SKU_POLICY_FILE;
    const skuHold = useDirectSkus ? undefined : env.TEES4_AUTOMATIC_SKU_HEXTOM_FILE;
    if (execute && (!standing?.continuous || standing.creationWindow) && (skuPolicy || skuHold) &&
        (!skuPolicy || !isAbsolute(skuPolicy) || (skuHold ? !isAbsolute(skuHold) : !standing?.creationWindow))) {
      throw new WorkerError('PHASE_C_SKU_POLICY_REQUIRED', 'Use absolute paths for the SKU policy and any hold required by the production route.');
    }
    const skuEvidence = execute && (!standing?.continuous || standing.creationWindow) && skuPolicy && (skuHold || standing?.creationWindow) ? {
      ...evidence, guard,
      readPolicy: () => readJson(skuPolicy, 'Owner automatic SKU policy'),
      ...(skuHold ? { readShopHold: () => readJson(skuHold, 'Current independent Hextom shop hold') } : {}),
    } : undefined;
    const deferredGroup = new Map<string, string>();
    const deferredSource = new Map<string, QueuedSource>();
    if (execute && env.TEES4_SHARED_ARTWORK_EXPORT === 'true' && spreadsheetFirst && !completionOnly) {
      if (!lock || !standing?.continuous || !standing.creationWindow || !completionWriteEnabled || !skuEvidence ||
          env.TEES4_SCHEDULED_PRODUCT_CYCLE !== 'true' || env.TEES4_PHASE_C_BOUNDED_PROGRESSION !== 'true' ||
          exportMarginMinutes === undefined || exportMarginMinutes < 60 || configuredSourceHeaders(values)[0] !== 1) {
        admissionHold('EXPORT_GROUP_SCOPE', 'Require the scheduled standing one-slot direct completion route.');
      }
      const catalog = new CandidateIdentityCatalog(queuePath + '.shopify-identity.sqlite');
      try {
        const preview = new AdmissionPreview();
        const outcome = await scheduledGroup({ preview,
          finishArtwork: (journal, check) => finishArtwork(journal, check, true),
          store, lease: lock, env, policy: standing, clock, queuePath, margin: exportMarginMinutes,
          colors: requiredText(values['color-mappings'], 'Supplier evidence'), shopify, identity: { catalog, shopify },
          readSource, readRegistry: () => readStandingRegistry(standing.shopId), readPolicy: skuEvidence.readPolicy,
          artwork: standingArtworkOptions(values, env, journalPath, clock, dirname(workerPath)), guard,
          deferGroup(group, issue) {
            for (const entry of group) {
              deferredGroup.set(entry.productSku, issue);
              deferredSource.set(entry.productSku, entry);
            }
          },
          async prepareChild(entry, profile) {
            const plan = await prepareStandingRow({ values, env, clock, queuePath, workerPath, journalPath,
              store, shopify, approved: readApprovedMockupifyConfig(), readSource, source: entry.row,
              policy: standing, guard, verifyPilot: async () => guard(), skuEvidence, identityCatalog: catalog, groupOnly: true, profile, preview });
            if ('plan' in plan) admissionHold('EXPORT_GROUP_SCOPE', 'Group children must remain unregistered.');
            return plan;
          },
          verifyRoute(plan, parent, op) {
            const row = { ...unclaimedMockupifyJournal(plan), batchId: parent.batchId, designId: parent.designId };
            const observation = standingObservation(standing, row);
            assertStarsObservation(row, op, observation, clock(), exportMarginMinutes);
            const safety = starsSafety(observation);
            if (!safety || !observation.publication || observation.publication.verifiedAt > clock()) {
              admissionHold('EXPORT_GROUP_PUBLICATION_WINDOW', 'Refresh independent route evidence.');
            }
            return safety.endsAt;
          },
        });
        if (outcome) {
          const { group, children, before: prior } = outcome;
          if (group.exportId && !group.terminal && group.claims.start_export?.state === 'acknowledged') {
            polling?.arm({ sku: children[0]!.journal.plan.correlation.productSku, groupId: group.id,
              correlationId: group.id, exportId: group.exportId, policyDigest, journalDigest: mockupifyDigest(group) });
          }
          const before = new Map(prior?.children.map(c => [c.journal.plan.correlation.productSku, c.journal]));
          const after = new Map(children.map(c => [c.journal.plan.correlation.productSku, c.journal]));
          const results: ProductionCycleRow[] = [];
          const verifiedCompletions = [];
          for (const { journal, issue } of children) {
            const sku = journal.plan.correlation.productSku;
            if (before.get(sku)?.trackedCompletion?.completedAt) continue;
            const gid = journal.shopifyProductGid;
            const receipt = journal.trackedCompletion;
            if (receipt?.completedAt && gid) {
              verifiedCompletions.push({ sku, productGid: gid, completedAt: receipt.completedAt });
              results.push({ sku, state: 'completed', issue: null, shopifyVerified: true, productGid: gid,
                productUrl: 'https://' + standing.shopDomain + '/admin/products/' + gid.split('/').at(-1),
                verificationDigest: receipt.verificationDigest });
            } else results.push({ sku, state: issue === 'HEXTOM_PRODUCT_CONFLICT' ? 'deferred' : issue ? 'held' : 'pending', issue: issue ?? 'EXPORT_AND_SHOPIFY_READBACK_PENDING' });
          }
          const metrics = productionCycleMetrics(new Set(after.keys()), results, before, after);
          metrics.exportsAcknowledged = Number(!!group.exportId && !prior?.group.exportId);
          const summary: Record<string, number> = {};
          for (const row of results) summary[row.state] = (summary[row.state] ?? 0) + 1;
          return { mode: 'shared_artwork', summary, results, metrics, exportId: group.exportId,
            throughput: { observedAt: clock(), verifiedCompletions, productiveSteps: [], lockDeferrals: 0 },
            outcome: verifiedCompletions.length ? 'SHOPIFY_COMPLETION_VERIFIED' : 'ZERO_SHOPIFY_COMPLETIONS' };
        }
      } finally { catalog.close(); }
    }
    const replacement = standing && !standing.continuous && !recovery ? inspectIfPresent(festiveRecoverySku) : undefined;
    const completedReplacement = replacement?.journal.trackedCompletion;
    const replacementHandoff = replacement?.journal.skuHandoff;
    const priorReplacement = replacement && completedReplacement?.completedAt !== undefined && replacementHandoff &&
      festiveRecoveryReceipt(replacement) ? {
        productSku: festiveRecoverySku, exportId: replacementHandoff.exportId, productGid: replacementHandoff.assignment.productId,
      } : undefined;
    const pilotIdentity = 'pilot' in policy ? policy.pilot : priorReplacement ?? christmasKittensPilot;
    let pilotVerified = false;
    const verifyPilot = async () => {
      if (standing?.continuous) return;
      if (recovery) { guard(); return; }
      if (pilotVerified) return;
      const pilot = store.getMockupifyJournal(id(pilotIdentity.productSku));
      assertSupervisedPhaseC(pilot.plan);
      if (!pilot.phaseCOperationReview || pilot.registrationState !== 'finalized' ||
          !pilot.claims.start_export || pilot.exportStatus !== 'validated_for_binding_review') {
        admissionHold('PHASE_C_SUPERVISED_PILOT_REQUIRED', 'A verified supervised pilot is required before policy dispatch.');
      }
      const result = await verify(pilotIdentity.productSku);
      if (pilot.exportId !== pilotIdentity.exportId || result.assignment.productId !== pilotIdentity.productGid ||
          !result.hextomVerified || result.verifiedVariants !== 18 ||
          (priorReplacement && (result.digest !== completedReplacement?.verificationDigest ||
            !replacement!.history.some(event => typeof event === 'object' && event !== null && 'event' in event &&
              event.event === 'tracked_master_input_completion' && 'verificationDigest' in event && event.verificationDigest === result.digest &&
              'productGid' in event && event.productGid === result.assignment.productId && 'completedAt' in event &&
              event.completedAt === completedReplacement?.completedAt)))) {
        admissionHold('PHASE_C_SUPERVISED_PILOT_REQUIRED', 'Verify the first unpublished Adult Hoodie export and completed SKU processing.');
      }
      pilotVerified = true;
    };
    const results: ProductionCycleRow[] = [];
    const evaluated = new Set<string>();
    const before = new Map<string, MockupifyJournal>();
    const after = new Map<string, MockupifyJournal>();
    const finishTargets: { productSku: string; planDigest: string; observation: string }[] = [];
    let previousAttempts: ReturnType<typeof store.productionPipeline.status>['rows'] = [];
    const approved = readApprovedMockupifyConfig();
    const pendingSources = new Map<string, SupervisedSourceRow>();
    const sheetCandidates = new Map<string, QueuedSource>();
    let registryReported6240 = false;
    let targets = 'targets' in policy ? policy.targets : [];
    if (spreadsheetFirst && standing) {
      const registry = readStandingRegistry(standing.shopId);
      for (const { journal } of registry.exports) {
        if (registry.historicalSheetHolds?.includes(journal.plan.correlation.correlationId) &&
            journal.trackedCompletion?.completedAt === undefined) {
          results.push({ sku: journal.plan.correlation.productSku, state: 'held', issue: 'HISTORICAL_SHEET_COMPLETION_REQUIRED' });
        }
      }
      registryReported6240 = !!registry.quarantine;
      if (registryReported6240) results.push({ sku: quarantine6240.sku, state: 'held', issue: quarantine6240.status });
      const route = standingQueueRoute(registry, standing.shopId, standing.digest);
      const retryTimes = new Map(store.productionPipeline.status().rows.map(r => [r.row.productSku, r.at]));
      const integrations = route.actionable.filter(pendingIntegration);
      for (const item of integrations) {
        const { history } = store.inspectMockupifyJournal(item.plan.correlation.correlationId);
        assertCompletionOnlyExport({ sku: item.plan.correlation.productSku, correlationId: item.plan.correlation.correlationId,
          exportId: item.exportId! }, item, history);
      }
      const attempted = (item: MockupifyJournal) => retryTimes.get(item.plan.correlation.productSku) ?? 0;
      const journal = route.outstanding ?? integrations.filter(j => clock() - attempted(j) >= 15 * 60_000)
        .sort((a, b) => attempted(a) - attempted(b))[0];
      if (journal) {
        if (!useDirectSkus || !completionWriteEnabled || journal.exportId === null ||
            journal.plan.productionRow?.standingPolicyDigest !== standing.digest) {
          admissionHold('PHASE_C_COMPLETION_EXPORT_REQUIRED', 'Require the approved completion route and exact durable export ID.');
        }
        completionOnly = completionScope(journal.plan.correlation.productSku, journal.exportId);
      } else {
        identityCatalog = new CandidateIdentityCatalog(queuePath + '.shopify-identity.sqlite');
      }
    }
    const boundedProgression = execute && !completionOnly && standing?.creationWindow && !selectedSku &&
      env.TEES4_SCHEDULED_PRODUCT_CYCLE === 'true' && env.TEES4_PHASE_C_BOUNDED_PROGRESSION === 'true' &&
      exportMarginMinutes !== undefined && exportMarginMinutes >= 60;
    const scheduledCreation = execute && standing?.creationWindow && env.TEES4_SCHEDULED_PRODUCT_CYCLE === 'true';
    if (completionOnly && standing) {
      guard();
      const { journal } = completionOnly.read();
      targets = [{ productSku: completionOnly.sku, planDigest: mockupifyDigest(journal.plan), observation: standing.observation }];
    } else if (standing) {
      const records = readStandingRegistry(policy.shopId);
      const journals = records.exports.map(entry => entry.journal);
      const route = execute && standing.continuous
        ? standingQueueRoute(records, standing.shopId, standing.digest, selectedSku) : undefined;
      const actionable = route?.actionable ?? journals;
      const owned = actionable.filter(journal => journal.plan.productionRow?.standingPolicyDigest === standing.digest);
      const active = owned.filter(journal => !journal.skuHandoff && journal.plan.correlation.correlationId !== quarantine6240.correlation);
      previousAttempts = store.productionPipeline.status().rows;
      const attempts = new Map(previousAttempts.map(entry => [entry.row.productSku, entry]));
      const backlog = standing.continuous ? continuousBacklog(active, attempts,
        standing.creationWindow ? { now: clock(), marginMinutes: exportMarginMinutes } : undefined) : undefined;
      const journalTarget = (journal: MockupifyJournal) => ({ productSku: journal.plan.correlation.productSku,
        planDigest: mockupifyDigest(journal.plan), observation: standing.observation });
      if (!standing.continuous && active.length > 1) admissionHold('PHASE_C_ADMISSION_CONFLICT', 'Reconcile the active standing registrations before admitting another row.');
      // Completion verification remains available even when the lifetime quota has been used.
      const waiting = owned.filter(journal => !(spreadsheetFirst && pendingIntegration(journal)) && journal.skuHandoff && journal.trackedCompletion?.completedAt === undefined &&
        (useDirectSkus || completionWriteEnabled || !attempts.get(journal.plan.correlation.productSku)?.stages.hextom_verified));
      if (standing.continuous) {
        const sortedWaiting = waiting.sort((a, b) =>
          (attempts.get(a.plan.correlation.productSku)?.at ?? 0) - (attempts.get(b.plan.correlation.productSku)?.at ?? 0));
        const selectedWaiting = selectedSku ? sortedWaiting.find(journal => journal.plan.correlation.productSku === selectedSku) : sortedWaiting[0];
        if (selectedWaiting) finishTargets.push(journalTarget(selectedWaiting));
        for (const journal of sortedWaiting.filter(entry => entry !== selectedWaiting)) {
          const sku = journal.plan.correlation.productSku;
          const attempt = attempts.get(sku);
          results.push({ sku, state: !useDirectSkus && attempt?.issue === 'PIPELINE_HEXTOM_PENDING' ? 'waiting_hextom' : 'waiting_dependency',
            issue: useDirectSkus && attempt?.issue === 'PIPELINE_HEXTOM_PENDING' ? 'PIPELINE_FINAL_SKUS_PENDING' :
              attempt?.issue ?? 'PIPELINE_SKU_VERIFICATION_PENDING' });
        }
        for (const journal of owned.filter(entry => entry.creationQualityReview)) {
          results.push({ sku: journal.plan.correlation.productSku, state: 'created_needs_review',
            issue: 'SHOPIFY_CREATION_QUALITY_REVIEW', ...journal.creationQualityReview! });
        }
        if (selectedSku && execute) {
          const selected = selectStandingJournal(owned, selectedSku);
          if (selected && active.includes(selected)) targets = [journalTarget(selected)];
          else if (!selected && backlog?.priority) {
            admissionHold('PHASE_C_CANDIDATE_UNAVAILABLE', 'Finish the currently advancing product before starting an exact-SKU admission.');
          }
        } else if (backlog?.priority && (!selectedSku || backlog.priority.plan.correlation.productSku === selectedSku)) {
          targets = [journalTarget(backlog.priority)];
        }
      } else if (active.length) {
        targets = active.map(journalTarget);
      } else if (waiting.length) {
        // Resume SKU or sheet work from the existing product journal first.
        const journal = waiting[0]!;
        targets = [{ productSku: journal.plan.correlation.productSku,
          planDigest: mockupifyDigest(journal.plan), observation: standing.observation }];
      }
      if (!standing.continuous && !targets.length && owned.length >= standing.maxProducts) {
        results.push({ sku: null, state: 'held', issue: 'PHASE_C_POLICY_ADMISSION_LIMIT' });
      }
      // Avoid two full Shopify indexes solely to find a row we cannot start.
      // Existing claims, held journals, targeted recovery and completion stay on their normal paths.
      let admissionDeferred = false;
      if (scheduledCreation && !selectedSku && !recovery && !targets.length && !finishTargets.length &&
          route?.allowAdmission && !backlog?.deferred) {
        try {
          assertScheduledPreparationWindow(undefined, clock(), exportMarginMinutes, !!boundedProgression);
        } catch (error) {
          if (!(error instanceof ProductionWriteDeferred)) throw error;
          admissionDeferred = true;
          results.push({ sku: null, state: 'deferred', issue: error.code, retryAt: error.retryAt });
          diagnostic({ event: 'phase_c_admission_deferred', issue: error.code, retryAt: error.retryAt });
        }
      }
      if (!admissionDeferred &&
          route?.allowAdmission !== false && !targets.length && !finishTargets.length &&
          (standing.continuous || owned.length < standing.maxProducts)) {
        if (execute) {
          await verifyPilot();
          guard();
        }
        const queue = new ProductionQueue(queuePath, !execute);
        try {
          const registry = () => spreadsheetFirst ? readStandingRegistry(standing.shopId) :
            readProductionRegistry(workerPath, standing.shopId, true);
          const last = queue.snapshot();
          const maintenanceDue = identityCatalog && (!identityCatalog.snapshot(standing.shopId, clock(), []) ||
            discoveryIssue(last, clock()) || standingVerificationDue(last.items, records, standing));
          const snapshot = execute && !recovery && (!spreadsheetFirst || maintenanceDue) ? await discoverProduction(queue, {
            shopId: standing.shopId, shopify, readSource, readRegistry: registry, catalogCache: store.shopifyCatalogCache,
            ...(identityCatalog ? { identityCatalog } : {}),
            ...(spreadsheetFirst ? { standing: { policy: standing, store, guard, reader: shopify, readExport: evidence.readExport } } : {}),
          }, clock, batchStages(reportWorkerStage)) : last;
          const issue = discoveryIssue(snapshot, clock());
          if (issue || snapshot.scan?.shopId !== standing.shopId) {
            admissionHold(issue ?? 'PREPARATION_SHOP_MISMATCH', 'Refresh a complete Shopify and Master Input discovery scan.');
          }
          const sources = await readSource();
          const attemptedAt = (sku: string) => attempts.get(sku)?.at ?? 0;
          const ownedSkus = new Set(owned.map(journal => journal.plan.correlation.productSku));
          const registeredSkus = new Set(journals.map(journal => journal.plan.correlation.productSku));
          const registeredRows = new Set(journals.map(journal => journal.plan.source.sourceRow));
          const artworkReady = standing.creationWindow && !selectedSku ? standingArtworkPriority(
            standingArtworkOptions(values, env, journalPath, clock, dirname(workerPath)).config, journalPath) : undefined;
          let sheetRows: SupervisedSourceRow[] | undefined;
          if (spreadsheetFirst) {
            const started = clock();
            const selected = selectSheetQueue(sources, snapshot.items, digests => queue.readSourceObservations(digests),
              records, standing, attempts, artworkReady);
            checkpoint = new SheetQueueCheckpoint(queuePath + '.sheet-checkpoint.sqlite');
            const before = new Map(preparedRows.map(row => [row.productSku, row]));
            for (const entry of selected.entries.values()) {
              if (entry.state === 'candidate') {
                const prior = before.get(entry.productSku);
                if (!prior) admissionHold('PREPARATION_SOURCE_CHANGED', 'A candidate appeared after acquiring the workbook fence.');
                assertQueueSource(prior, sources);
                sheetCandidates.set(entry.productSku, entry);
              }
              checkpoint.record(entry, clock());
              if (entry.state === 'held' && !(registryReported6240 && entry.productSku === quarantine6240.sku)) {
                evaluated.add(entry.productSku);
                results.push({ sku: entry.productSku, sourceRows: [entry.row.sourceRow], state: 'held', issue: entry.issue });
              }
            }
            const recoveredAttempts = recoveredTurns(selected.ordered, attempts, checkpoint, clock());
            const holds: Record<string, number> = {};
            for (const entry of selected.entries.values()) {
              if (entry.state !== 'held') continue;
              const issue = entry.issue ?? 'UNCLASSIFIED';
              holds[issue] = (holds[issue] ?? 0) + 1;
            }
            const shared = env.TEES4_SHARED_ARTWORK_EXPORT === 'true';
            for (const [sku, prior] of deferredSource) {
              const fresh = selected.entries.get(sku);
              if (!fresh || fresh.fingerprint !== prior.fingerprint || fresh.identity !== prior.identity ||
                  prior.row.sourceRow !== fresh.row.sourceRow) admissionHold('PREPARATION_SOURCE_CHANGED', 'Recheck the deferred family.');
            }
            const ordered = selected.ordered.filter(e => !deferredGroup.has(e.productSku));
            const groups = shared ? sharedArtworkCandidates({ ...selected, ordered }) : [];
            if (shared) orderGroupTurns(ordered, groups, recoveredAttempts);
            const groupRouteAvailable = !route?.actionable.some(j => !j.trackedCompletion?.completedAt);
            const candidates = soloPrefix(ordered, groups, deferredGroup, groupRouteAvailable);
            for (const [sku, issue] of deferredGroup) {
              evaluated.add(sku);
              results.push({ sku, state: 'held', issue });
            }
            sheetRows = shared ? candidates :
              orderStandingCandidates(candidates, recoveredAttempts, artworkReady);
            // Reconsider a reviewed, superseded hold once, after normal candidate
            // filtering and checkpoint recovery. Never clear holds or select a journal.
            if (!shared && boundedProgression && standing.continuous && !backlog?.deferred) {
              const index = sheetRows.findIndex(row => {
                if (!row.productSku) return false;
                const prior = attempts.get(row.productSku);
                const entry = sheetCandidates.get(row.productSku);
                // PR 35 row 198. The prior attempt and checkpoint identify this
                // incident only. Any new attempt retires the priority automatically.
                return prior?.issue === 'PREPARATION_MOCKUPIFY_RECONCILIATION_REQUIRED' &&
                  prior.at === 1798475455278 && entry?.state === 'candidate' &&
                  entry.identity === 'f6434ffb05ce763bcd1fc0720e5c32f82ea599363d0f838e61bdf0c142bcc9c3' &&
                  row.sourceRow === 198 && prior.row.sourceDigest === 'e6007772e541010564b52207c90ae96a3719c565ca1a4caa4713a7064d378c80' &&
                  mockupifyDigest([masterInput, [row]]) === prior.row.sourceDigest &&
                  checkpoint?.lastAttempt(entry, clock()) === 1798475455275;
              });
              if (index > 0) sheetRows.unshift(...sheetRows.splice(index, 1));
            }
            diagnostic({ event: 'phase_c_sheet_queue', rows: sources.length, candidates: sheetRows.length, holds,
              sharedArtworkGroups: sharedArtworkCandidates(selected).length, elapsedMs: clock() - started });
          }
          const rows = sheetRows ?? orderStandingCandidates(snapshot.items.flatMap(item => {
            if (selectedSku && item.productSku !== selectedSku || item.source?.kind !== 'live' || item.source.columnI === 'Yes') return [];
            evaluated.add(item.productSku ?? item.id);
            const candidate = eligiblePipelineRow(item);
            if (!candidate) {
              if (standing.continuous && (!item.productSku || !ownedSkus.has(item.productSku)) && item.state !== 'COMPLETED') {
                results.push({ sku: item.productSku, sourceRows: item.source.rowNumbers,
                  state: item.state === 'HEXTOM_PENDING' ? 'waiting_hextom' : 'held',
                  issue: item.lastError ?? item.issues[0] ?? 'PHASE_C_' + item.state, issues: item.issues });
              }
              return [];
            }
            if (registeredSkus.has(candidate.productSku) || !standing.creationWindow && registeredRows.has(candidate.row)) {
              if (!ownedSkus.has(candidate.productSku)) {
                results.push({ sku: candidate.productSku, state: 'held', issue: 'PREPARATION_EXISTING_MOCKUPIFY_OPERATION' });
              }
              return [];
            }
            const source = sources.find(row => row.sourceRow === candidate.row && row.productSku === candidate.productSku);
            const issue = source ? standingRowAdmission(standing, source).issue : 'PREPARATION_SOURCE_CHANGED';
            if (!source || issue) {
              results.push({ sku: candidate.productSku, state: 'held', issue: issue ?? 'PREPARATION_SOURCE_CHANGED' });
              return [];
            }
            return [source];
          }), attempts, artworkReady);
          const pendingSource = selectedSku ? rows.find(row => row.productSku === selectedSku) : rows[0];
          if (!selectedSku && backlog?.deferred && (!pendingSource ||
              attemptedAt(backlog.deferred.plan.correlation.productSku) < attemptedAt(pendingSource.productSku!))) {
            targets = [journalTarget(backlog.deferred)];
          } else if (pendingSource) {
            // Continue past row-specific artwork holds, while keeping a bounded cycle
            // and advancing at most one product past admission.
            const candidates = execute && standing.continuous ? rows : [pendingSource];
            targets = candidates.map(source => {
              pendingSources.set(source.productSku!, source);
              return { productSku: source.productSku!, planDigest: '', observation: standing.observation };
            });
          }
          if (execute && standing.continuous && !selectedSku) {
            for (const row of rows.filter(candidate => !pendingSources.has(candidate.productSku!))) {
              const prior = attempts.get(row.productSku!);
              results.push({ sku: row.productSku, state: prior?.issue ? 'held' : 'waiting_dependency',
                issue: prior?.issue ?? 'PHASE_C_CYCLE_CANDIDATE_LIMIT' });
            }
          }
        } finally { queue.close(); }
      }
    }
    if (selectedSku && ![...targets, ...finishTargets].some(target => target.productSku === selectedSku)) {
      admissionHold('PHASE_C_CANDIDATE_UNAVAILABLE', 'The requested SKU is out of scope, has conflicting provider evidence, or another target already owns the cycle.');
    }
    const productiveSteps: ({ sku: string; operation: 'admission'; elapsedMs: number; acknowledged: true } |
      ({ sku: string } & PhaseCCreationStep))[] = [];
    let advanceCreation = true;
    for (const target of [...targets, ...finishTargets]) {
      const sku = target.productSku;
      const pendingSource = pendingSources.get(sku);
      // Bound only new admission screening. Recovery and completion keep their slots.
      if (pendingSource && boundedProgression && clock() >= invocationStarted + 10 * 60_000) advanceCreation = false;
      if (!shouldAdvanceTarget(!!pendingSource, advanceCreation, () => {
        if (execute && standing?.continuous) {
          standingQueueRoute(readStandingRegistry(standing.shopId), standing.shopId, standing.digest, sku);
        }
      })) {
        const prior = previousAttempts.find(entry => entry.row.productSku === sku);
        results.push({ sku, state: prior?.issue ? 'held' : 'waiting_dependency',
          issue: prior?.issue ?? 'PHASE_C_CYCLE_CANDIDATE_LIMIT' });
        continue;
      }
      evaluated.add(sku);
      const initial = pendingSource ? undefined : store.getMockupifyJournal(id(sku));
      if (initial) before.set(sku, initial);
      const started = Date.now();
      let observedJournal: MockupifyJournal | undefined;
      diagnostic({ event: 'phase_c_target', state: 'started', sku });
      try {
        const checkSchedule = (current?: MockupifyJournal) => {
          if (scheduledCreation && !completionOnly) {
            assertScheduledPreparationWindow(current, clock(), exportMarginMinutes, !!boundedProgression);
          }
        };
        checkSchedule(initial);
        // Reject expired local evidence before a shop read or any artwork work.
        // The normal live catalog, grant and dispatch checks still run independently.
        if (execute && standing?.creationWindow && pendingSource) {
          const rule = admissionTemplate(standing, pendingSource)!;
          if (rule.metadataEvidence) {
            assertTemplateEvidenceGrant(readTemplateEvidence(rule.metadataEvidence, clock(), true), standing, rule);
          }
        }
        if (standing && pendingSource && !execute) {
          const preview = await previewStandingRow({ values, env, clock, queuePath, workerPath, journalPath, store, approved, source: pendingSource, policy: standing });
          results.push({ sku, state: 'preview', issue: preview.issue, preview });
          continue;
        }
        const authorizeStandingPlan = standing ? (plan: SupervisedMockupifyPlan) => {
          guard();
          assertStandingAdmissionPlan(standing, plan);
          const rule = admissionTemplate(standing, plan.source)!;
          if (rule.metadataEvidence) {
            const evidence = readTemplateEvidence(rule.metadataEvidence, clock(), standing.creationWindow);
            assertTemplateEvidenceGrant(evidence, standing, rule);
            if (evidence.schemaVersion === 2 || standing.creationWindow && rule.id === 10681) verifyTemplateSupplierEvidence(evidence,
              readVerifiedSupplierColors(requiredText(values['color-mappings'], 'Verified supplier colors')));
          }
        } : undefined;
        const admissionStarted = clock();
        let journal = pendingSource && standing ? await admitStandingRow({
          values, env, clock, queuePath, workerPath, journalPath, store, shopify, approved, readSource,
          source: pendingSource, policy: standing, guard, verifyPilot, ...(skuEvidence ? { skuEvidence } : {}),
          ...(recovery ? { recovery } : {}),
          ...(sheetCandidates.has(sku) && checkpoint ? { queued: { entry: sheetCandidates.get(sku)!, checkpoint } } : {}),
          ...(identityCatalog ? { identityCatalog } : {}),
        }) : store.getMockupifyJournal(id(sku));
        if (execute && sku === festiveRecoverySku && !recovery && festiveRecoveryReceipt(store.inspectMockupifyJournal(id(sku)))) {
          admissionHold('FESTIVE_RECOVERY_AUTHORIZATION', 'Advance the replacement pilot only through its original one-time approval.');
        }
        observedJournal = journal;
        assertSupervisedPhaseC(journal.plan);
        if (standing) assertStandingAdmissionPlan(standing, journal.plan);
        const dispatchPreview = new AdmissionPreview();
        const verifyArtwork = async (plan: SupervisedMockupifyPlan) => {
          if (standing) {
            if (plan.productionRow?.mockupAsset?.preparation) {
              const discovery = new ProductionQueue(queuePath, true);
              try { artworkDiscoverySnapshot(discovery, plan.source, standing.shopId, clock()); }
              finally { discovery.close(); }
            }
            const rule = admissionTemplate(standing, plan.source)!;
            const client = mockupifyReadOnly(env);
            const live = await client.listProductsForExportReview(rule.id, standing.creationWindow);
            const metadata = await standingTemplateMetadata(live, standing, rule, store, client, clock(),
              readVerifiedSupplierColors(requiredText(values['color-mappings'], 'Verified supplier colors')));
            const { design, product } = plan.review;
            if (product.title !== null && (product.title !== `${design.title} ${metadata.title}` ||
                !isDeepStrictEqual([...product.tags].sort(), projectedTemplateTags(design.search_tags, metadata.tags)))) {
              admissionHold('PHASE_C_TEMPLATE_METADATA_CHANGED', 'The refreshed template projection differs from the finalized journal.');
            }
            return (await standingArtwork(plan.source, originalFromPlan(plan), {
              ...standingArtworkOptions(values, env, journalPath, clock, dirname(workerPath)), admissionPreview: dispatchPreview, reportMissingOriginal: standing.continuous,
            }, plan)).png;
          }
          if (!readStaged) throw new WorkerError('MOCKUPIFY_DISPATCH_MANIFEST_REQUIRED', 'Supply the verified Phase C staging evidence.');
          return verifyRegisteredMockup(plan, await readStaged(sku, plan.source), journalPath);
        };
        const writer = (operationGuard: () => void): Parameters<typeof advanceAuthorizedPhaseC>[1]['writer'] => observation =>
          new SupervisedMockupifyWriter({ store, env, clock, readSource, shopify, phaseCSupervised: true,
            mode: 'production', guardDispatch: operationGuard, authorizeProductionRow: operationGuard, batchStage: batchStages(reportWorkerStage),
            ...(completionOnly ? { completionOnly } : {}),
            ...(completionSource && completionOnly ? { allowMovedCompletionSource: true } : {}),
            ...(spreadsheetFirst && standing ? { beforeNewExport: async (current: MockupifyJournal) => {
              const readRegistry = () => readStandingRegistry(standing.shopId);
              const registry = readRegistry();
              if (standingQueueRoute(registry, standing.shopId, standing.digest, sku).outstanding) {
                admissionHold('PHASE_C_OUTSTANDING_EXPORT_LIMIT', 'An existing export must finish before another export claim.');
              }
              if (current.designId === null) admissionHold('PHASE_C_CANDIDATE_UNAVAILABLE', 'Require the acknowledged design before export.');
              // SKU strings are not product identity. Keep the independent row and registry fence.
              const fresh = assertQueueSource(current.plan.source, await readSource());
              if (fresh.sourceRow !== current.plan.source.sourceRow || mockupifyDigest(registry) !== mockupifyDigest(readRegistry())) {
                admissionHold('PREPARATION_SOURCE_CHANGED', 'The current source binding or journal changed before claiming the export.');
              }
              operationGuard();
            } } : {}),
            ...(execute ? { catalogCache: store.shopifyCatalogCache } : {}),
            ...(identityCatalog ? { identityCatalog: { catalog: identityCatalog, shopify } } : {}),
            ...(authorizeStandingPlan ? { authorizeStandingPlan } : {}),
            ...(exportMarginMinutes === undefined ? {} : { exportMarginMinutes }),
            ...(observation ? { starsPreflight: { observation, verifyArtwork } } : {}),
          });
        if (standing && execute && journal.registrationState === 'pending_review') {
          await verifyPilot();
          const review = await buildStandingReview(standing, journal, store, env, clock,
            readVerifiedSupplierColors(requiredText(values['color-mappings'], 'Verified supplier colors')));
          const finalizer = new SupervisedMockupifyWriter({ store, env, clock, readSource, shopify, phaseCSupervised: true,
            mode: 'production', guardDispatch: guard, authorizeStandingPlan: authorizeStandingPlan!, batchStage: batchStages(reportWorkerStage),
            catalogCache: store.shopifyCatalogCache,
            ...(identityCatalog ? { identityCatalog: { catalog: identityCatalog, shopify } } : {}) });
          journal = await finalizer.finalizePhaseCOperationReview(id(sku), review, verifyArtwork);
          observedJournal = journal;
          productiveSteps.push({ sku, operation: 'admission', elapsedMs: clock() - admissionStarted, acknowledged: true });
          if (standing.continuous) advanceCreation = false;
          if (!boundedProgression) {
            results.push({ sku, state: 'admitted', issue: null });
            continue;
          }
        }
        if (!standing?.continuous) operationObservationDigest = undefined;
        const cyclePolicy = 'targets' in policy ? policy : { ...policy, ...(!standing?.continuous ? { pilot: pilotIdentity } : {}),
          ...(recovery ? { evidence: recovery.evidence, expiresAt: recovery.expiresAt } : {}),
          targets: [{ ...target, planDigest: mockupifyDigest(journal.plan) }] };
        if (standing && (!standing.continuous || standing.creationWindow) && execute && !skuEvidence && !journal.skuHandoff &&
            !journal.claims.start_export) {
          admissionHold('PHASE_C_SKU_POLICY_REQUIRED', 'Configure the separately authorized Shopify SKU writer before dispatch.');
        }
        const advance = (journal: MockupifyJournal, checkProgression?: () => void) => {
          const operationGuard = () => {
            guard();
            checkProgression?.();
            checkSchedule(journal);
          };
          return advanceAuthorizedPhaseC(journal, {
            execute, policy: cyclePolicy, guard: operationGuard, writer: writer(operationGuard), clock,
            ...(completionOnly ? { completionOnly } : {}),
            ...(exportMarginMinutes === undefined ? {} : { exportMarginMinutes }),
            readObservation: () => {
              if (!standing) return parseStarsObservation(readJson(target.observation, 'Current independent provider observation'));
              const raw = readJson(standing.observation, 'Independent standing provider observation');
              const observation = standingObservation(standing, journal, raw);
              if (!standing.continuous) operationObservationDigest = mockupifyDigest(raw);
              return observation;
            },
            verifyArtwork: () => verifyArtwork(journal.plan),
            verifyPilot,
            verifyCompletion: async () => {
              const result = await verify(sku);
              if (execute && journal.plan.productionRow?.mockupAsset?.preparation) {
                if (!useDirectSkus || !result.shopifyVerified) admissionHold('ARTWORK_RECONCILIATION_REQUIRED', 'Verify the export first.');
                await finishArtwork(store.getMockupifyJournal(id(sku)), operationGuard, false);
              }
              return result;
            },
            ...(completionWriteEnabled ? {
              complete: async () => {
                const latest = store.getMockupifyJournal(id(sku));
                if (latest.plan.productionRow?.finalSkuPolicy === 'product-color-v1') {
                  const gid = latest.skuHandoff?.assignment.productId;
                  if (!gid || latest.shopifyProductGid !== gid || !latest.designId || !latest.exportId) {
                    admissionHold('SHOPIFY_ARTWORK_PENDING', 'Require the exact exported product and design.');
                  }
                  const media = await shopify.exportFeaturedMedia(gid);
                  if (media?.status !== 'READY' || media.mediaContentType !== 'IMAGE') {
                    admissionHold('SHOPIFY_ARTWORK_PENDING', 'Await a ready image on the linked product.');
                  }
                  guard();
                  store.updateMockupifyJournal(latest, { event: 'export_product_media_ready', at: clock(),
                    gid, media, designId: latest.designId, exportId: latest.exportId, preparedSha256: latest.plan.artwork.preparedSha256,
                    renderedArtworkBytesVerified: false });
                }
                return completeTrackedProduction(store, id(sku), {
                  verify: () => verify(sku), guard: () => {
                    guard();
                    if (env.TEES4_MASTER_INPUT_COMPLETION_WRITE_ENABLED !== 'true') {
                      admissionHold('MASTER_INPUT_COMPLETION_APPROVAL_REQUIRED', 'Completion write authorization was disabled.');
                    }
                  },
                  sheet: authenticatedTrackedCompletionSheet(), artworkJournal: journalPath,
                  ...(completionSource && completionOnly ? { readCurrentSource: readSource } : {}),
                  headerRow: configuredSourceHeaders(values)[0], clock,
                });
              },
            } : {}),
            ...(useDirectSkus && skuEvidence ? { directSku: () => finalizeShopifySkus(store, id(sku), {
              ...skuEvidence, readSource, ...(completionOnly ? { completionOnly: true, allowMovedCompletionSource: completionSource } : {}),
              assertSkuOwners: (productId, targets) => shopify.assertFinalSkuOwners(productId, targets),
            }, () => shopifySkuWriter(env, fetch, clock), clock) } : {}),
            ...(skuEvidence ? { automaticSku: {
              verifyAuthority: () => {
                if (standing?.creationWindow && !useDirectSkus) {
                  const observation = standingObservation(standing, journal);
                  const safety = starsSafety(observation);
                  if (Boolean(skuEvidence.readShopHold) !== Boolean(safety?.hextomHold)) {
                    admissionHold('SKU_EXECUTION_HEXTOM_HOLD', 'Use consistent hold evidence for the configured SKU route.');
                  }
                }
                const authority = verifyAutomaticSkuAuthority(store, skuEvidence, clock());
                if (Math.min(authority.expiresAt, recovery?.expiresAt ?? Infinity) <= clock() + (exportMarginMinutes ?? 60) * 60_000) {
                  throw new WorkerError('PHASE_C_SKU_POLICY_EXPIRING', 'The SKU policy must cover the export and verification margin.');
                }
              },
              advance: async () => {
                if (useDirectSkus) return { status: 'PIPELINE_FINAL_SKUS_PENDING' };
                const handoff = journal.skuHandoff!;
                if (journal.automaticSkuClaim) return reconcileAutomaticSku(store, journal, skuEvidence, clock);
                if (store.shopifySkuJournal.hasProductDispatch(handoff.assignment.shopId, handoff.assignment.productId)) {
                  return { status: 'PIPELINE_SKU_RECONCILE_REQUIRED' };
                }
                return processAutomaticSku(store, journal, skuEvidence, () => shopifySkuWriter(env), clock);
              },
            } } : {}),
          });
        };
        if (boundedProgression && targets.includes(target)) {
          // A partial admission or dispatch always reserves this invocation's creation slot.
          advanceCreation = false;
          results.push(await advanceBoundedPhaseCCreation(journal, {
            advance, clock, deadline: invocationStarted + 10 * 60_000, exportMarginMinutes: exportMarginMinutes!,
            readJournal: () => store.getMockupifyJournal(id(sku)),
            record: step => {
              productiveSteps.push({ sku, ...step });
              diagnostic({ event: 'phase_c_creation_step', sku, ...step });
            },
          }));
        } else {
          results.push(await advance(journal));
        }
      } catch (error) {
        if (error instanceof MockupifyReadFailure) {
          const saved = getJournalIfPresent(sku);
          diagnostic({ event: 'phase_c_provider_read_failed', sku, ...error.diagnostic(),
            phase: !saved ? 'pre_journal' : saved.claims.start_export ? 'export_claim_present' : 'registered',
            batchId: saved?.batchId ?? null, designId: saved?.designId ?? null });
        }
        const issue = asWorkerError(error).code;
        const state = error instanceof ProductionWriteDeferred ? 'deferred' : error instanceof WorkerError ? 'held' : 'failed';
        results.push({ sku, state, issue, ...(error instanceof ProductionWriteDeferred ? { retryAt: error.retryAt } : {}) });
        const queued = sheetCandidates.get(sku);
        if (queued && checkpoint && !(error instanceof ProductionWriteDeferred)) checkpoint.record(queued, clock(), undefined, issue, true);
      } finally {
        const result = results.at(-1);
        const current = getJournalIfPresent(sku);
        if (current) {
          if (boundedProgression && pendingSource) advanceCreation = false;
          after.set(sku, current);
          if (result?.sku === sku) {
            if (current.batchId !== null) result.batchId = current.batchId;
            if (current.designId !== null) result.designId = current.designId;
            if (current.exportId !== null) result.exportId = current.exportId;
            result.exportStatus = current.exportStatus;
          }
        }
        diagnostic({ event: 'phase_c_target', elapsedMs: Date.now() - started, ...result });
        const source = current?.plan.source ?? observedJournal?.plan.source ?? pendingSource;
        if (standing && lock && source?.artworkSku && result?.sku === sku) {
          const sourceDigest = mockupifyDigest([masterInput, [source]]);
          const stages: PipelineEvidence = { discovered: sourceDigest };
          if (current?.batchId) stages.batch_created = String(current.batchId);
          if (current?.designId) stages.design_uploaded = String(current.designId);
          if (current?.exportId) stages.export_started = String(current.exportId);
          if (current?.skuHandoff) stages.shopify_verified = current.skuHandoff.assignment.productId;
          else if (result.shopifyVerified && result.productGid) stages.shopify_verified = result.productGid;
          if (result.baseVerified && current?.skuHandoff) stages.base_sku_verified = current.skuHandoff.assignment.productId;
          if (result.verificationDigest) {
            stages[useDirectSkus ? 'final_skus_verified' : 'hextom_verified'] = result.verificationDigest;
            stages.base_sku_verified = result.verificationDigest;
            if (useDirectSkus && current?.trackedCompletion?.completedAt !== undefined) stages.completed = result.verificationDigest;
          }
          const entry = store.productionPipeline.record(lock,
            { productSku: sku, artworkSku: source.artworkSku, row: source.sourceRow, sourceDigest },
            stages, result.issue, clock(), standing.continuous);
          if (result.verificationDigest && entry.stages[useDirectSkus ? 'final_skus_verified' : 'hextom_verified'] !== result.verificationDigest) {
            result.state = 'held';
            result.issue = entry.issue;
            delete result.verificationDigest;
          }
        }
      }
      if (standing?.continuous && (!pendingSource || after.has(sku) ||
          !isSkippableAdmissionIssue(results.at(-1)?.issue ?? null))) advanceCreation = false;
    }
    // Screen past local holds. Only one may have advanced its journal.
    if (polling && useDirectSkus && completionWriteEnabled && after.size === 1 && !finishTargets.length) {
      const sku = [...after.keys()][0]!;
      const row = results.find(r => r.sku === sku);
      const current = after.get(sku);
      if (row && current?.exportId && current.exportStatus === 'pending' &&
          (row.state === 'advanced' || row.state === 'pending')) {
        const record = completionScope(sku, current.exportId).read();
        if (mockupifyDigest(record.journal) === mockupifyDigest(current)) {
          const scope = pendingPollScope(row, current, record.history, policyDigest);
          if (scope) polling.arm(scope);
        }
      }
    }
    const summary: Record<string, number> = {};
    for (const row of results) summary[row.state] = (summary[row.state] ?? 0) + 1;
    const metrics = productionCycleMetrics(evaluated, results, before, after);
    const verifiedCompletions = [...after].flatMap(([sku, journal]) => {
      const completedAt = journal.trackedCompletion?.completedAt;
      return completedAt === undefined || before.get(sku)?.trackedCompletion?.completedAt !== undefined || !journal.shopifyProductGid
        ? [] : [{ sku, completedAt, productGid: journal.shopifyProductGid }];
    });
    if (lock && completionWriteEnabled && standing?.continuous && env.TEES4_SCHEDULED_PRODUCT_CYCLE === 'true') {
      try {
        guard();
        const scope = !selectedSku && !completionOnly && !recovery && scheduledCreation ? undefined :
          new Set(verifiedCompletions.map(c => c.sku));
        const blockerReceipts = blockerCompletionBindings(
          readStandingRegistry(standing.shopId).exports.map(entry => entry.journal),
          id => store.inspectMockupifyJournal(id).history, standing, scope, clock());
        const updated = await syncShopifyBlockers(authenticatedTrackedCompletionSheet(), results,
          blockerReceipts, guard);
        diagnostic({ event: 'shopify_blockers_synced', updated });
      } catch {
        diagnostic({ event: 'shopify_blockers_sync_failed', issue: 'SHOPIFY_BLOCKER_WRITE_UNVERIFIED' });
        throw new WorkerError('SHOPIFY_BLOCKER_WRITE_UNVERIFIED', 'Review Shopify blocker synchronization.');
      }
    }
    for (const completion of verifiedCompletions) {
      const journal = after.get(completion.sku)!;
      const registered = journal.plan.productionRow && journal.claims.create_batch?.claimedAt;
      // Timing is observational only. Never let missing telemetry change a receipt.
      try {
        const events = store.inspectMockupifyJournal(journal.plan.correlation.correlationId).history;
        const admission = events.find(e => typeof e === 'object' && e !== null && 'event' in e &&
          e.event === 'production_local_registration_approved');
        if (admission && typeof admission === 'object' && 'at' in admission && typeof admission.at === 'number' &&
            registered && admission.at <= registered && registered <= completion.completedAt) {
          diagnostic({ event: 'phase_c_timing', stage: 'ADMISSION_TO_BOTH_RECEIPTS', state: 'completed',
            exportId: journal.exportId, elapsedMs: completion.completedAt - admission.at });
        }
      } catch { diagnostic({ event: 'phase_c_timing_unavailable' }); }
    }
    return { mode: completionOnly ? 'completion_only' : execute ? standing?.continuous ? 'continuous_creation' : 'owner_policy' : 'read_only', summary, metrics,
      throughput: { observedAt: clock(), productiveSteps, verifiedCompletions, lockDeferrals: 0 },
      outcome: metrics.productsVerifiedCompleteInShopify ? 'SHOPIFY_COMPLETION_VERIFIED' :
        metrics.productsVerifiedInShopify ? 'SHOPIFY_PRODUCT_VERIFIED' : 'ZERO_SHOPIFY_COMPLETIONS', results };
  } finally {
    try {
      try { checkpoint?.close(); }
      finally { identityCatalog?.close(); }
    } finally {
      try { if (lock) store.productionPipeline.release(lock); }
      finally { store.close(); }
    }
  }
}

export async function runProductionCommand(command: string, positionals: string[], values: Record<string, unknown>,
  env = process.env, clock = Date.now, electricianJournal?: MockupifyJournal, batchStage?: RunBatchStage,
  supervisedSiblings?: Parameters<typeof prepareProduction>[1]['supervisedSiblings']) {
  if (command === 'production-incoming-artwork-preview') {
    if (positionals.length !== 0) throw new WorkerError('CLI_USAGE', 'No positional arguments expected.');
    return previewIncomingArtwork();
  }
  if (command === 'production-mockupify-template-evidence') {
    if (positionals.length !== 1) throw new WorkerError('CLI_USAGE', 'Supply the reviewed template-evidence JSON file.');
    const evidence = readTemplateEvidence(positionals[0]!, clock(), true);
    const path = resolve(requiredText(env.TEES4_DATABASE, 'Existing worker journal database'));
    const store = new Store(path, { existing: true, readOnly: true });
    try {
      const client = mockupifyReadOnly(env);
      const shopify = new ShopifyReadonlyClient(shopifyExportReadConfig(env));
      const shop = await shopify.verifyShop();
      if (shop.id !== evidence.shopId || shop.domain !== evidence.shopDomain) {
        admissionHold('MOCKUPIFY_WRONG_SHOP', 'Verify the exact connected Shopify shop for this template evidence.');
      }
      verifyTemplateCatalog(evidence, await client.listProductsForExportReview(evidence.templateId, evidence.schemaVersion === 2 || evidence.templateId === 10681));
      if (evidence.schemaVersion === 1 && evidence.templateId !== 10681) await verifyTemplateReference(evidence, store, client);
      else {
        await shopify.verifyExportPublicationAccess();
        verifyTemplateSupplierEvidence(evidence, readVerifiedSupplierColors(requiredText(values['color-mappings'], 'Verified supplier colors')));
      }
      return { mode: 'read_only', executionAuthorized: false, templateId: evidence.templateId,
        metadataDigest: evidence.digest, catalogDigest: evidence.catalogDigest,
        ...(evidence.schemaVersion === 1 && evidence.templateId !== 10681 ? { reference: evidence.reference } : { dashboard: evidence.dashboard }) };
    } finally { store.close(); }
  }
  if (command === 'production-mockupify-template-readiness') {
    if (positionals.length) admissionHold('CLI_USAGE', 'Supply the existing standing policy and verified color mapping paths.');
    const policy = parseAdmissionPolicy(readJson(requiredText(values.policy, 'Owner standing policy'), 'Owner standing policy'), clock());
    const colors = readVerifiedSupplierColors(requiredText(values['color-mappings'], 'Verified supplier colors'));
    const path = resolve(requiredText(env.TEES4_DATABASE, 'Existing worker journal database'));
    const store = new Store(path, { existing: true, readOnly: true });
    try {
      const client = mockupifyReadOnly(env);
      const shopify = new ShopifyReadonlyClient(shopifyExportReadConfig(env));
      const report = await reviewTemplateReadiness(policy, colors, {
        read: id => client.listProductsForExportReview(id, true),
        verifyMetadata: (live, rule) => standingTemplateMetadata(live, policy, rule, store, client, clock(), colors),
      });
      const blockers: string[] = [];
      try {
        const shop = await shopify.verifyShop();
        if (shop.id !== policy.shopId || shop.domain !== policy.shopDomain) admissionHold('MOCKUPIFY_WRONG_SHOP', 'Use the approved Shopify shop.');
        await shopify.verifyExportPublicationAccess();
        const correlationId = mockupifyDigest('readiness');
        const observation = standingObservation(policy, { plan: { correlation: { correlationId } }, batchId: null, designId: null });
        if (!observation.publication || observation.observedAt > clock() || observation.publication.verifiedAt > clock() ||
            !observation.exclusiveBatchControlEvidence.trim()) blockers.push('PHASE_C_PUBLICATION_EVIDENCE_REQUIRED');
      } catch (error) { blockers.push(asWorkerError(error).code); }
      if ((settings(env).exportMarginMinutes ?? 0) < 60) blockers.push('STARS_EXPORT_MARGIN_REQUIRED');
      const durability = store.mockupifyDurabilityStatus();
      if (!durability.admitted) blockers.push('MOCKUPIFY_DURABLE_STORAGE_REQUIRED');
      else {
        try {
          const directory = requiredText(env.TEES4_MOCKUPIFY_DURABILITY_BACKUP_DIRECTORY, 'Existing verified backup directory');
          if (!isAbsolute(directory) || realpathSync.native(directory) !== dirname(dirname(durability.backupPath))) {
            blockers.push('MOCKUPIFY_DURABILITY_BACKUP_DIRECTORY_REQUIRED');
          }
        } catch { blockers.push('MOCKUPIFY_DURABILITY_BACKUP_DIRECTORY_REQUIRED'); }
      }
      return { ...report, ready: report.ready && !blockers.length, blockers };
    } finally { store.close(); }
  }
  if (command === 'production-mockupify-source-diagnose') {
    if (positionals.length !== 1) throw new WorkerError('CLI_USAGE', 'Supply the exact registered Product SKU.');
    const sku = requiredText(positionals[0], 'Exact registered Product SKU');
    const path = resolve(requiredText(env.TEES4_DATABASE, 'Existing worker journal database'));
    return diagnoseRegisteredMockupifySource(path, sku, readConfiguredSource(values));
  }
  const prepare = command === 'production-prepare';
  const registrationPreview = command === 'production-mockupify-registration-preview';
  const supervised = command === 'production-mockupify-supervised-review' || command === 'production-mockupify-supervised-step' ||
    command === 'production-mockupify-supervised-reconcile';
  if (positionals.length !== (prepare || registrationPreview || supervised ? 1 : 0)) {
    throw new WorkerError('CLI_USAGE', 'Wrong number of arguments. Run worker help for usage.');
  }
  if (command === 'production-artwork-approval-ui') {
    const path = resolve(requiredText(values.journal ?? env.TEES4_ARTWORK_UPLOAD_JOURNAL, 'Existing artwork journal path'));
    if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) {
      throw new WorkerError('ARTWORK_SOURCE_QUEUE_UNAVAILABLE', 'Supply the existing local artwork upload journal.');
    }
    const configPath = requiredText(values.config ?? env.TEES4_PRODUCTION_ARTWORK_CONFIG, 'Artwork configuration path');
    const config = () => readArtworkConfig(configPath);
    const policy = config().automaticProduction;
    if (!policy || policy.standingSourceApproval) {
      throw new WorkerError('ARTWORK_REVIEW_SCOPE', 'Use the original artwork scope with standing approval disabled.');
    }
    const port = values.port === undefined ? 4179 : integer(typeof values.port === 'string' && /^\d+$/.test(values.port)
      ? Number(values.port) : NaN, 'Local artwork review port', 1024, 65535);
    const operator = requiredText(values.operator, 'Local operator');
    const journal = new ArtworkUploadJournal(path);
    try {
      const service = artworkReviewService({ journal, config, folderId: policy.sourceFolderId, operator, clock,
        readRows: () => readMasterInputArtworkCreditRows(...configuredSourceHeaders(values), authenticatedSheetsReader()),
        drive: googleDriveArtwork([{ id: policy.sourceFolderId, driveId: policy.destination.driveId }]) });
      const { server, url } = await startArtworkReviewServer(service, operator, port);
      server.once('close', () => journal.close());
      return { url, operator, mode: 'local_artwork_review' };
    } catch (error) {
      journal.close();
      throw error;
    }
  }
  if (command === 'production-artwork-source-queue') {
    const path = resolve(env.TEES4_ARTWORK_UPLOAD_JOURNAL ?? '.tees4/artwork-uploads.sqlite');
    const sku = values['artwork-sku'] === undefined ? null : requiredText(values['artwork-sku'], 'Exact Artwork SKU');
    const limit = values.limit === undefined ? 100 : integer(typeof values.limit === 'string' && /^\d+$/.test(values.limit)
      ? Number(values.limit) : NaN, 'Source review limit', 1, 1000);
    if (!fileIdentity(path)) throw new WorkerError('ARTWORK_SOURCE_QUEUE_UNAVAILABLE', 'Open the existing artwork upload journal.');
    const journal = new ArtworkUploadJournal(path, true);
    try { return { mode: 'read_only', reviews: journal.sourceReviews(sku, limit) }; }
    finally { journal.close(); }
  }
  if (command === 'production-artwork-source-reconcile') return runArtworkSourceReconcile(values, env);
  if (command === 'production-artwork-source-rebaseline') return reconcileObservedArtworkSource(values, env, clock);
  if (command === 'production-artwork-standing-version-reconcile') return reconcileStandingArtworkVersion(values, env, clock);
  if (command === 'production-artwork-review') {
    return runLocalArtworkReview(values, env, readConfiguredSource(values), clock);
  }
  if (command === 'production-artwork-version-propose') {
    return proposeArtworkDriveVersion(values, env, readConfiguredSource(values), clock,
      googleDriveArtwork, digest => readArtworkHistory(env, digest));
  }
  if (command === 'production-artwork-approve' || command === 'production-artwork-approval-status') {
    return runLocalArtworkApproval(command === 'production-artwork-approve', values, env, readConfiguredSource(values), clock,
      googleDriveArtwork, digest => readArtworkHistory(env, digest));
  }
  if (command === 'production-artwork-optimize' || command === 'production-artwork-optimization-approve' ||
      command === 'production-artwork-optimization-status') {
    return runLocalArtworkOptimization(command, values, env, readConfiguredSource(values), clock,
      googleDriveArtwork, digest => readArtworkHistory(env, digest));
  }
  if (command === 'production-artwork-lossy-stage' || command === 'production-artwork-lossy-approve' ||
      command === 'production-artwork-lossy-status') {
    return runLocalLossyArtwork(command, values, env, readConfiguredSource(values), clock,
      googleDriveArtwork, digest => readArtworkHistory(env, digest));
  }
  const discover = command === 'production-discover';
  if (env.TEES4_PRODUCTION_QUEUE_DATABASE === undefined) {
    throw new WorkerError('PRODUCTION_QUEUE_PATH_REQUIRED', 'Set TEES4_PRODUCTION_QUEUE_DATABASE to a dedicated production queue SQLite file.');
  }
  const configuredPath = resolve(requiredText(env.TEES4_PRODUCTION_QUEUE_DATABASE, 'TEES4_PRODUCTION_QUEUE_DATABASE'));
  const workerPath = resolve(requiredText(env.TEES4_DATABASE ?? '.tees4/worker.sqlite', 'TEES4_DATABASE'));
  const path = separateQueuePath(configuredPath, workerPath);
  if (command === 'production-mockupify-authorized-cycle') {
    const accumulate = scheduledTelemetry();
    const cycle = async (scope?: PollScope, arm?: (next: PollScope) => void) => {
      const spreadsheetFirst = values.execute === true && values.admit === true && values.candidate === undefined &&
        values['festive-recovery'] === undefined && values['completion-only-export'] === undefined &&
        env.TEES4_SCHEDULED_PRODUCT_CYCLE === 'true' && env.TEES4_SPREADSHEET_FIRST_QUEUE === 'true';
      const preparedRows = spreadsheetFirst && (!scope || scope.groupId) ? await productionStage('QUEUE_SOURCE_READ', readConfiguredSource(values)) : undefined;
      const inputs = scope && !scope.groupId ? { ...values, candidate: scope.sku, 'completion-only-export': String(scope.exportId) } : values;
      const run = () => authorizedPhaseCCycle(inputs, path, workerPath, env, clock, preparedRows,
        spreadsheetFirst && arm && env.TEES4_PHASE_C_BOUNDED_PROGRESSION === 'true' ? { expected: scope, arm } : undefined);
      if (values.execute !== true) return run();
      const started = performance.now();
      let workStarted: number | undefined;
      let workEnded: number | undefined;
      const result = await withMasterInputCoordination('worker', async () => {
        workStarted = performance.now();
        try { return await productionStage('FENCED_PASS', run); }
        finally { workEnded = performance.now(); }
      });
      if (result.acquired && 'metrics' in result.value) {
        diagnostic({ event: 'phase_c_pass', exportId: scope?.exportId ?? null,
          mode: result.value.mode, summary: result.value.summary, outcome: result.value.outcome });
      }
      if (env.TEES4_SCHEDULED_PRODUCT_CYCLE === 'true') diagnostic({ event: 'phase_c_workbook_coordination', acquired: result.acquired,
        acquisitionMs: (workStarted ?? performance.now()) - started,
        ...(workStarted !== undefined && workEnded !== undefined ?
          { fencedWorkMs: workEnded - workStarted, releaseMs: performance.now() - workEnded } : {}) });
      return result.acquired ? result.value : { mode: 'unattended', summary: { deferred: 1 },
        throughput: { observedAt: clock(), productiveSteps: [], verifiedCompletions: [], lockDeferrals: 1 },
        results: [{ sku: null, state: 'deferred', issue: 'MASTER_INPUT_BUSY', holder: result.holder, heldSince: result.heldSince }] };
    };
    if (env.TEES4_SCHEDULED_PRODUCT_CYCLE === 'true' || values.execute === true && values.admit === true && values['festive-recovery'] === undefined) {
      const productWorker = env.TEES4_SCHEDULED_PRODUCT_CYCLE === 'true' && values.execute === true;
      const retryAt = productWorker ? undefined : unattendedDeferredUntil(clock());
      if (retryAt !== undefined) return { mode: 'unattended', summary: { deferred: 1 },
        results: [{ sku: null, state: 'deferred', issue: 'PRODUCTION_WINDOW', retryAt }] };
      const scheduled = () => runInUnattendedWindow(clock, () => drainVerifiedQueue(async completed => runScheduledPasses(async (scope, arm) => {
        const pass = await cycle(scope, arm);
        if (env.TEES4_SCHEDULED_PRODUCT_CYCLE === 'true' && env.TEES4_SPREADSHEET_FIRST_QUEUE === 'true' &&
            values.execute === true && values.admit === true && values.candidate === undefined &&
            values['festive-recovery'] === undefined && values['completion-only-export'] === undefined &&
            'throughput' in pass) {
          for (const receipt of pass.throughput?.verifiedCompletions ?? []) completed(receipt.productGid);
        }
        return accumulate(pass, clock());
      }, clock,
        ms => new Promise(resolve => setTimeout(resolve, ms)), diagnostic), clock));
      const invoke = () => values.execute === true ? sharedBudget.exclusive('scheduled-cycle', scheduled) : scheduled();
      return productWorker ? runProductCycle(invoke) : invoke();
    }
    return cycle();
  }
  if (supervised) return supervisedPhaseC(command, requiredText(positionals[0], 'Exact Product SKU'), values, path, workerPath, env, clock);
  if (command === 'production-artwork-run') {
    admissionHold('ARTWORK_RECONCILIATION_REQUIRED', 'Final artwork requires the reconciled Phase C operation.');
  }
  const queueIdentity = fileIdentity(path);
  if (command === 'production-recover-discovery') {
    const run = integer(typeof values.run === 'string' && /^\d+$/u.test(values.run) ? Number(values.run) : NaN,
      'Discovery run', 1, Number.MAX_SAFE_INTEGER);
    if (!queueIdentity) throw new WorkerError('PRODUCTION_QUEUE_FILE', 'Recovery requires an existing production queue.');
    const legacy = values.legacy === true;
    const queue = new ProductionQueue(path, false, legacy ? run : undefined);
    try { return queue.recoverAbandoned(run, clock(), legacy); }
    finally { queue.close(); }
  }
  const previewRegistration = async (sku: string, stage = batchStage) => {
    const journal = isolatedRegistrationPaths(path, workerPath, env);
    const queue = new ProductionQueue(path, true);
    try {
      return await previewPhaseCRegistration(sku, phaseCReads(values, env, queue, workerPath, clock, {
        inputs: new Map(), approved: readApprovedMockupifyConfig(), batchStage: stage,
      }), journal, clock);
    } finally { queue.close(); }
  };
  if (registrationPreview) {
    const result = await previewRegistration(requiredText(positionals[0], 'Exact Product SKU'));
    const output = values.output === undefined ? undefined :
      writeRegistrationPreview(requiredText(values.output, 'New review plan JSON'), env, result.plan);
    return { ...result, ...(output ? { output } : {}) };
  }
  if (command === 'production-mockupify-batch-register') {
    const input = readJson(requiredText(values.plan, 'Reviewed general production-row plan'), 'Reviewed general production-row plan') as SupervisedMockupifyPlan;
    const phaseC = input?.productionRow?.registrationScope === phaseCRegistrationScope;
    const png = readMockupifyPng(requiredText(values.png, 'Standing-approved mockup PNG'));
    assertProductionRowPlan(input, phaseC);
    assertProductionMockupPreview(input, png);
    const request = { operation: 'create_batch' as const, path: '/api/batches/' as const,
      json: { name: input.correlation.batchName } };
    const planDigest = mockupifyDigest(input);
    const preview = { mode: 'read_only', executionAuthorized: false,
      stage: 'production_batch_registration', correlationId: input.correlation.correlationId,
      productSku: input.source.productSku, artworkSku: input.source.artworkSku, planDigest,
      batchName: input.correlation.batchName, requestDigest: mockupifyRequestDigest(request),
      mockupSha256: input.artwork.preparedSha256,
      checked: ['STANDING_MOCKUP_POLICY', 'SOURCE_PIN_IN_PLAN', 'EXACT_PHASE_C_ROW_SCOPE'],
      requirements: ['EXPLICIT_OWNER_LOCAL_REGISTRATION_APPROVAL', 'CURRENT_MASTER_INPUT_ROW', 'FRESH_SHOPIFY_DUPLICATE_SCAN',
        'FRESH_MOCKUPIFY_BATCH_AND_DESIGN_SCAN', 'DURABLE_JOURNAL_VERIFIED'] };
    if (values.register !== true) return preview;
    if (typeof values.approval !== 'string') {
      throw new WorkerError('MOCKUPIFY_REGISTRATION_APPROVAL_REQUIRED', 'Supply separate owner approval for the exact registration plan.');
    }
    const approval = registrationApproval(readJson(values.approval, 'Owner local registration approval'), input);
    if (isRegistrationPilotSku(input.correlation.productSku) !== phaseC) {
      throw new WorkerError('PHASE_C_REGISTRATION_SCOPE', 'Use the Phase C registration bridge for the four approved pilot products.');
    }
    const result = (journal: MockupifyJournal, reused = false) => ({
      ...preview, stage: 'production_batch_registered', journalRevision: journal.revision,
      registrationState: journal.registrationState ?? 'finalized', reused, externalWrites: 0, batchId: journal.batchId,
    });
    if (phaseC) {
      isolatedRegistrationPaths(path, workerPath, env);
      const store = new Store(workerPath, { readOnly: true, existing: true });
      try {
        let previous: MockupifyJournal | undefined;
        try {
          const existing = store.inspectMockupifyJournal(input.correlation.correlationId);
          previous = existing.journal;
          if (!existing.history.some(event => typeof event === 'object' && event !== null &&
              'event' in event && event.event === 'production_local_registration_approved' &&
              'planDigest' in event && event.planDigest === planDigest)) {
            throw new WorkerError('MOCKUPIFY_JOURNAL_CONFLICT', 'The existing journal has no matching owner registration receipt.');
          }
        } catch (error) {
          if (!(error instanceof WorkerError) || error.code !== 'MOCKUPIFY_JOURNAL_NOT_FOUND') throw error;
        }
        if (previous) {
          if (mockupifyDigest(previous.plan) !== planDigest || previous.registrationState !== 'pending_review' ||
              Object.keys(previous.claims).length || previous.batchId !== null || previous.designId !== null || previous.exportId !== null) {
            throw new WorkerError('MOCKUPIFY_JOURNAL_CONFLICT', 'The isolated registry already contains a different or advanced journal for this SKU.');
          }
          return result(previous, true);
        }
      } finally { store.close(); }
    }
    // The writer method reserves an unclaimed journal using provider reads and local SQLite only.
    const registrationStage = batchStage ?? batchStages(
      event => diagnostic({ ...event, event: 'production_registration_stage', productSku: input.correlation.productSku }),
      name => name === 'REGISTRATION_PHASE_C' ? 24 * 60_000 : name === 'SHOPIFY_PRODUCT_DETAILS' ? 15 * 60_000 : 180_000,
    );
    const store = new Store(workerPath, { existing: true });
    try {
      const writer = new SupervisedMockupifyWriter({
        store, env, mode: 'production',
        shopify: new ShopifyReadonlyClient(phaseC ? shopifyReadConfig(env) : shopifyExportReadConfig(env)),
        ...(phaseC ? { readSource: readConfiguredSource(values) } : {}),
        clock, batchStage: registrationStage,
      });
      return result(await writer.registerProductionRow(input, png, approval,
        phaseC ? async sku => (await previewRegistration(sku, registrationStage)).plan : undefined));
    } finally { store.close(); }
  }
  if (!discover) {
    const queue = queueIdentity ? new ProductionQueue(path, true) : undefined;
    try {
      if (command === 'production-artwork-diagnose') return await runArtworkDiagnostic(values, env, queue);
      if (command === 'production-artwork-inventory') return await runArtworkInventory(values, env, queue, clock, googleDriveArtwork, readConfiguredSource(values));
      if (command === 'production-artwork-discover' || command === 'production-artwork-status') {
        return await runArtworkCommand(command, values, env, queue, clock, googleDriveArtwork, readConfiguredSource(values));
      }
      const snapshot = queue?.snapshot() ?? { scan: null, items: [], coverage: null, pending: [] };
      if (command === 'production-mockupify-artwork-stage') {
        const sku = requiredText(values['artwork-sku'], 'Exact Artwork SKU');
        const outputDirectory = resolve(requiredText(values.output, 'New local staging directory'));
        const journal = resolve(requiredText(env.TEES4_ARTWORK_UPLOAD_JOURNAL, 'Existing verified artwork upload journal'));
        const config = readArtworkConfig(requiredText(values.config ?? env.TEES4_PRODUCTION_ARTWORK_CONFIG, 'Artwork config'));
        if (!config.automaticProduction) throw new WorkerError('MOCKUPIFY_HANDOFF_CONFIG', 'Enable the reviewed artwork source and destination configuration.');
        // Local, read-only artifact staging is deliberately independent of the Shopify
        // discovery scan: a stale scan may block product creation but cannot make a
        // checksum-verified PNG unsafe to inspect or optimize. Shopify writer admission
        // MUST still require a fresh scan, duplicate checks, and Phase C evidence.
        const handoffs = readArtworkUploadHandoffs(journal);
        return await stageMockupifyHandoff({ sku, outputDirectory, handoffs, automatic: config.automaticProduction, clock });
      }
      if (command === 'production-mockupify-workflow-status') {
        const productSku = requiredText(values['product-sku'], 'Exact Product SKU');
        const { correlationId } = mockupifyCorrelation(masterInput.spreadsheetId, productSku);
        const store = new Store(settings(env).databasePath, { readOnly: true, existing: true });
        try {
          let journal = null;
          try { journal = store.getMockupifyJournal(correlationId); }
          catch (error) {
            if (!(error instanceof WorkerError) || error.code !== 'MOCKUPIFY_JOURNAL_NOT_FOUND') throw error;
          }
          return { mode: 'read_only', productSku, correlationId,
            ...(journal ? { planDigest: mockupifyDigest(journal.plan), registrationState: journal.registrationState ?? 'finalized' } : {}),
            ...nextProductionMockupifyOperation(journal) };
        } finally { store.close(); }
      }
      if (command === 'production-mockupify-dispatch-plan' || command === 'production-mockupify-catalog-plan') {
        const paths = values.manifest;
        if (!Array.isArray(paths) || !paths.length || paths.length > 20) {
          throw new WorkerError('MOCKUPIFY_DISPATCH_MANIFEST_REQUIRED', 'Supply one or more --manifest paths to approved local mockup staging reports.');
        }
        const manifests = paths.map(path => readMockupifyStagingManifest(requiredText(path, 'Mockup staging manifest')));
        const evidencePlan = await queuePlan(snapshot, queue, workerPath, { details: true }, env, clock);
        const journalPath = resolve(requiredText(env.TEES4_ARTWORK_UPLOAD_JOURNAL, 'Verified artwork upload journal'));
        const handoffs = readArtworkUploadHandoffs(journalPath);
        const dispatch = planMockupifyDispatchHandoffs(planProductCreationAutomation(evidencePlan, handoffs), manifests);
        if (command === 'production-mockupify-dispatch-plan') return dispatch;
        const [sourceRows, templates] = await Promise.all([
          readMasterInputSupervisedRows(),
          mockupifyReadOnly(env).listProducts(),
        ]);
        const verifiedColors = values['color-mappings']
          ? readVerifiedSupplierColors(requiredText(values['color-mappings'], 'Verified supplier color mappings'))
          : new Map();
        const approvedRetail = values['retail-approvals']
          ? readPilotRetailApproval(requiredText(values['retail-approvals'], 'Pilot retail approval path'))
          : new Map();
        return enrichMockupifyCatalogHandoffs(dispatch, sourceRows, templates, verifiedColors, approvedRetail);
      }
      if (command === 'production-product-automation-plan') {
        const evidencePlan = await queuePlan(snapshot, queue, workerPath, { details: true }, env, clock);
        const journalPath = env.TEES4_ARTWORK_UPLOAD_JOURNAL;
        const handoffs = journalPath ? readArtworkUploadHandoffs(resolve(journalPath)) : [];
        return { ...planProductCreationAutomation(evidencePlan, handoffs),
          handoffJournal: journalPath ? 'read_only' : 'not_configured' };
      }
      if (command === 'production-queue-plan') return await queuePlan(snapshot, queue, workerPath, values, env, clock);
      if (prepare || command === 'production-preparation-status') {
        const evidencePath = values.evidence === undefined ? env.TEES4_PRODUCTION_PREPARATION_EVIDENCE :
          requiredText(values.evidence, 'Production preparation evidence path');
        const inputs = readPreparationEvidence(evidencePath);
        const approved = readApprovedMockupifyConfig();
        const artworkConfig = values.config ?? env.TEES4_PRODUCTION_ARTWORK_CONFIG;
        const attributions = artworkConfig === undefined ? undefined :
          readArtworkConfig(requiredText(artworkConfig, 'Artwork configuration path')).attributions;
        if (prepare) {
          const productSku = requiredText(positionals[0], 'Product SKU');
          if (!queue) throw new WorkerError('PREPARATION_SCAN_INCOMPLETE', 'Complete production discovery before preparation.');
          return await prepareProduction(productSku, phaseCReads(values, env, queue, workerPath, clock, {
            inputs, approved, attributions, electricianJournal, batchStage, supervisedSiblings,
          }), clock);
        }
        const shopId = snapshot.scan?.shopId;
        const registry = typeof shopId === 'string' ? readProductionRegistry(workerPath, shopId, true) :
          { bindings: [], exports: [], dispatches: [] };
        const sources = queue?.readSourceObservations(snapshot.items.flatMap(item => item.source?.kind === 'live' ?
          [item.source.digest] : [])) ?? new Map();
        const sku = values.sku === undefined ? undefined : requiredText(values.sku, 'Exact Product SKU');
        const now = clock();
        const stagedIssues = await collectStagedPhaseC(snapshot, registry, sources, values, env, now, inputs, approved);
        return preparationStatus(snapshot, registry, inputs, approved, now, sources, preparationDetailLimit(values.limit), sku, attributions, stagedIssues);
      }
      if (command === 'production-coverage') {
        return { mode: 'read_only', executionAuthorized: false, scan: snapshot.scan, coverage: snapshot.coverage,
          complete: snapshot.scan?.status === 'complete' && snapshot.coverage?.complete === true };
      }
      if (command === 'production-candidates') return candidateReport(snapshot, values);
      return command === 'production-status' ? productionStatus(snapshot, values.summary === true)
        : nextActions(snapshot, clock(), settings(env).exportMarginMinutes);
    } finally {
      queue?.close();
    }
  }
  const config = shopifyReadConfig(env);
  const readSource = readConfiguredSource(values);
  const queue = new ProductionQueue(path);
  let identityCatalog: CandidateIdentityCatalog | undefined;
  try {
    if (values['identity-projection'] === true) identityCatalog = new CandidateIdentityCatalog(path + '.shopify-identity.sqlite');
    const snapshot = await discoverProduction(queue, {
      shopId: config.shopId, shopify: new ShopifyReadonlyClient(config),
      readSource,
      readRegistry: () => readProductionRegistry(workerPath, config.shopId, !!identityCatalog),
      ...(identityCatalog ? { identityCatalog } : {}),
    }, clock, batchStages(reportWorkerStage));
    return productionStatus(snapshot, values.summary === true);
  } finally {
    try { identityCatalog?.close(); }
    finally { queue.close(); }
  }
}
