import { requiresPhaseCReview, unresolvedMockupifyReview } from './mockupify-writer-model.js';
import type { MockupifyJournal, MockupifyOperation } from './mockupify-writer-model.js';

/**
 * Read-only operation controller for generalized production rows.
 * A decision is a next-step recommendation, never provider authorization.
 */
export function nextProductionMockupifyOperation(journal: MockupifyJournal | null) {
  if (!journal) return {
    stage: 'REGISTER_BATCH_PLAN' as const, operation: null,
    blockers: ['VERIFIED_PHASE_C_AND_DURABLE_JOURNAL_REQUIRED'], executionAuthorized: false,
  };
  const { plan, claims } = journal;
  if (!plan.productionRow?.mockupAsset || plan.mode !== 'production' || plan.electricianBatch || plan.stars) {
    return { stage: 'HOLD' as const, operation: null,
      blockers: ['GENERAL_PRODUCTION_ROW_PLAN_REQUIRED'], executionAuthorized: false };
  }
  if (plan.productionRow.continuousCreation && journal.publicationObserved) return {
    stage: 'HOLD' as const, operation: null,
    blockers: ['PHASE_C_UNEXPECTED_PUBLICATION'], executionAuthorized: false,
  };
  if (plan.productionRow.continuousCreation && journal.creationQualityReview) return {
    stage: 'CREATED_NEEDS_REVIEW' as const, operation: null,
    blockers: ['SHOPIFY_CREATION_QUALITY_REVIEW'], ...journal.creationQualityReview, executionAuthorized: false,
  };
  const unsettled = (Object.keys(claims) as MockupifyOperation[]).find(key =>
    claims[key] && claims[key]!.state !== 'acknowledged' && claims[key]!.state !== 'recovered');
  if (unsettled) return {
    stage: 'RECONCILE_REMOTE_OPERATION' as const, operation: unsettled,
    blockers: ['DURABLE_CLAIM_UNCERTAIN_OR_IN_FLIGHT'], executionAuthorized: false,
  };
  if (journal.publicationObserved || journal.exportStatus === 'held') return {
    stage: 'HOLD' as const, operation: null,
    blockers: ['SHOPIFY_EXPORT_REQUIRES_RECONCILIATION'], executionAuthorized: false,
  };
  if (journal.exportId !== null) return {
    stage: journal.exportTerminal && journal.skuHandoff ? 'COMPLETE_OR_HANDOFF_REVIEW' as const : 'VERIFY_SHOPIFY_EXPORT' as const,
    operation: null, blockers: journal.exportTerminal && journal.skuHandoff ? [] :
      ['EXPORT_AND_SHOPIFY_READBACK_PENDING'], executionAuthorized: false,
  };
  if (requiresPhaseCReview(plan) &&
      (journal.registrationState !== 'finalized' || !journal.phaseCOperationReview)) {
    return { stage: 'HOLD' as const, operation: null,
      blockers: ['PHASE_C_REGISTERED_PENDING_OPERATION_REVIEW'], unresolvedReview: [
        'shop.connectionEvidence', ...unresolvedMockupifyReview(plan.review),
      ], executionAuthorized: false };
  }
  if (journal.batchId === null) return {
    stage: claims.create_batch ? 'HOLD' as const : 'CREATE_ISOLATED_BATCH' as const,
    operation: claims.create_batch ? null : 'create_batch' as const,
    blockers: claims.create_batch ? ['BATCH_CLAIM_ACK_WITHOUT_BATCH_ID'] :
      ['FRESH_PREPOST_CHECKS_AND_OPERATION_APPROVAL_REQUIRED'],
    executionAuthorized: false,
  };
  if (journal.designId === null) return {
    stage: claims.upload_design ? 'HOLD' as const : 'UPLOAD_APPROVED_MOCKUP' as const,
    operation: claims.upload_design ? null : 'upload_design' as const,
    blockers: claims.upload_design ? ['UPLOAD_CLAIM_ACK_WITHOUT_DESIGN_ID'] :
      ['VERIFY_EMPTY_ISOLATED_BATCH_AND_APPROVED_PNG'],
    executionAuthorized: false,
  };
  if (claims.start_export) return {
    stage: 'HOLD' as const, operation: null,
    blockers: ['EXPORT_CLAIM_ACK_WITHOUT_EXPORT_ID'], executionAuthorized: false,
  };
  return { stage: 'EXPORT_WINDOW_PREFLIGHT' as const, operation: 'start_export' as const,
    blockers: [plan.productionRow.continuousCreation ? 'CURRENT_CREATION_WINDOW_AND_PUBLICATION_EVIDENCE' : 'CURRENT_HEXTOM_SAFE_INTERVAL',
      'FRESH_SHOPIFY_DUPLICATE_SCAN',
      'VERIFY_PRICE_VARIANTS_PUBLICATION_AND_OPERATION_APPROVAL'],
    executionAuthorized: false,
  };
}
