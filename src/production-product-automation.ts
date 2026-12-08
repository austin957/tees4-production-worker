import type { ArtworkUploadHandoff } from './production-artwork-handoff.js';
/**
 * Phase 1 of product-creation automation: convert the evidence-rich production
 * queue planner into deterministic, fail-closed work-item admissions.
 *
 * IMPORTANT: This is a read-only admission plan. It never creates Mockupify
 * batches or exports, and must not be confused with enabling product writes.
 */
type Candidate = {
  productSku: string | null;
  artworkSku: string | null;
  status: string;
  queueState: string;
  artwork?: { variation?: string | null };
  source: { kind: string } | null;
  blockers: string[];
  shopify: {
    productId: string | null;
    bindingId: string | null;
    assessment: string | null;
    potentialDuplicate: boolean;
    candidates: unknown[];
    observations: unknown[];
  };
  claims: {
    sku: unknown[];
    mockupify: unknown[];
  };
};

type QueuePlan = {
  scan: { status?: string } | null;
  coverage: { complete?: boolean } | null;
  discoveryIssue: string | null;
  registry: string;
  diagnostics: { input: string; code: string }[];
  results?: Candidate[];
  truncated?: boolean;
};

function reason(item: Candidate): string | null {
  if (!item.productSku || !item.artworkSku) return 'MISSING_EXACT_SKUS';
  if (item.status !== 'READY_FOR_PHASE_C') return item.status;
  if (item.blockers.length) return 'UNRESOLVED_BLOCKERS';
  if (item.queueState === 'COMPLETED') return 'PRODUCT_ALREADY_COMPLETED';
  if (item.source?.kind !== 'live') return 'SOURCE_NOT_CURRENT';
  if (item.shopify.productId || item.shopify.bindingId || item.shopify.potentialDuplicate ||
      item.shopify.candidates.length || item.shopify.observations.length ||
      item.shopify.assessment !== 'NO_MATCH_IN_COMPLETE_SCAN') return 'SHOPIFY_DUPLICATE_OR_UNVERIFIED';
  if (item.claims.sku.length || item.claims.mockupify.length) return 'EXISTING_CLAIM_REQUIRES_RECONCILIATION';
  return null;
}

export function planProductCreationAutomation(plan: QueuePlan, handoffs: ArtworkUploadHandoff[] = []) {
  const verified = new Map(handoffs.map(item => [item.artworkSku + '\u0000' + item.variation, item]));
  const safeScan = plan.scan?.status === 'complete' && plan.coverage?.complete === true &&
    plan.discoveryIssue === null && plan.registry === 'read' && plan.diagnostics.length === 0 &&
    Array.isArray(plan.results) && !plan.truncated;
  const items = (plan.results ?? []).map(item => {
    const hold = safeScan ? reason(item) : 'INCOMPLETE_PRODUCTION_EVIDENCE';
    const handoff = item.artwork?.variation && item.artworkSku ?
      verified.get(item.artworkSku + '\u0000' + item.artwork.variation) : undefined;
    // A verified Drive upload is only a staging lead: source revisions, garment mappings,
    // compression size, Phase C inputs and Mockupify dispatch still need fresh verification.
    const stagingLead = hold === 'ARTWORK_DISCOVERY_REQUIRED' && !!handoff &&
      item.shopify.assessment === 'NO_MATCH_IN_COMPLETE_SCAN' &&
      !item.shopify.productId && !item.shopify.bindingId &&
      !item.shopify.potentialDuplicate && !item.shopify.candidates.length &&
      !item.shopify.observations.length && !item.claims.sku.length && !item.claims.mockupify.length;
    return {
      productSku: item.productSku,
      artworkSku: item.artworkSku,
      decision: stagingLead ? 'ARTWORK_HANDOFF_REVIEW' : hold ? 'HOLD' : 'READY_TO_PREPARE',
      reason: stagingLead ? 'VERIFIED_DRIVE_OUTPUT_REQUIRES_FRESH_PHASE_C' : hold,
      ...(stagingLead && handoff ? { handoff } : {}),
      nextStep: stagingLead ?
        'Read back the exact Drive file and original revision, verify the PNG fits Mockupify, then prepare Phase C evidence.' :
        hold ? 'Preserve current record and resolve the hold.' :
        'Create a fresh read-only Phase C packet and revalidate all evidence before any writer admission.',
    };
  });
  const duplicateSkus = new Set<string>();
  const seen = new Set<string>();
  for (const item of items) if (item.productSku) {
    if (seen.has(item.productSku)) duplicateSkus.add(item.productSku);
    seen.add(item.productSku);
  }
  for (const item of items) if (item.productSku && duplicateSkus.has(item.productSku)) {
    item.decision = 'HOLD';
    item.reason = 'DUPLICATE_PRODUCT_SKU';
    item.nextStep = 'Resolve duplicate Master Input Product SKU assignments.';
  }
  return {
    schemaVersion: 1,
    mode: 'read_only',
    executionAuthorized: false,
    stage: 'product_creation_admission',
    scanVerified: safeScan,
    summary: {
      readyToPrepare: items.filter(x => x.decision === 'READY_TO_PREPARE').length,
      artworkHandoffsToReview: items.filter(x => x.decision === 'ARTWORK_HANDOFF_REVIEW').length,
      held: items.filter(x => x.decision !== 'READY_TO_PREPARE').length,
    },
    items,
  };
}
