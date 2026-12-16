import type { SupervisedSourceRow } from './mockupify-writer-model.js';
import { integer, object, onlyKeys, requiredText } from './config.js';
import { matchesInitialDescription } from './mockupify-description.js';
import { parseMockupifyReview } from './mockupify-pilot.js';
import { mockupifyDigest, requiresPhaseCReview, standingRegistrationScope } from './mockupify-writer-model.js';
import type { MockupifyJournal, SupervisedMockupifyPlan } from './mockupify-writer-model.js';
import { WorkerError } from './model.js';
import { isRegistrationPilotSku } from './production-mockupify-registration.js';
import { assertCurrentMockupHandoff, assertProductionMockupPreview } from './production-mockupify-upload-policy.js';
import type { PreparationEvidence } from './production-preparation-input.js';
import { assertProductionRowPlan, starsRow15 } from './stars-supervised.js';

export function assertSupervisedPhaseC(plan: SupervisedMockupifyPlan) {
  if (plan.mode !== 'production' || !requiresPhaseCReview(plan) ||
      (isRegistrationPilotSku(plan.correlation.productSku) === (plan.productionRow?.registrationScope === standingRegistrationScope)) || plan.source.sourceRow < 12 || plan.correlation.productSku === starsRow15.productSku) {
    throw new WorkerError('PHASE_C_REGISTRATION_SCOPE', 'Use a registered, unprotected Phase C pilot assignment.');
  }
}

export function reviewedPhaseCPlan(journal: MockupifyJournal, value: unknown, now: number) {
  const current = journal.plan;
  assertSupervisedPhaseC(current);
  assertProductionRowPlan(current, true);
  const input = object(value, 'Independent provider review');
  onlyKeys(input, ['registeredPlanDigest', 'by', 'evidence', 'observedAt', 'templateId', 'colorIds',
    'livePublications', 'stagedPublications', 'remainsUnpublishedUntilReview', 'review'], 'Independent provider review');
  const registeredPlanDigest = mockupifyDigest(current);
  const observedAt = integer(input.observedAt, 'Provider review time (Unix milliseconds)', 1, now);
  if (now - observedAt > 30 * 60_000) {
    throw new WorkerError('PHASE_C_PROVIDER_REVIEW_EXPIRED', 'Refresh independent provider output observations within 30 minutes of recording review.');
  }
  const review = parseMockupifyReview(input.review);
  const recorded = current.review;
  const tags = review.product.tags;
  const unchanged = { ...review, shop: { ...review.shop, connectionEvidence: recorded.shop.connectionEvidence },
    product: { ...review.product, tags: recorded.product.tags, title: recorded.product.title,
      descriptionHtml: recorded.product.descriptionHtml }, publicationSafety: recorded.publicationSafety };
  unchanged.exclusiveBatchControlEvidence = recorded.exclusiveBatchControlEvidence;
  delete unchanged.initialDescriptionEvidence;
  if (journal.registrationState !== 'pending_review' || input.registeredPlanDigest !== registeredPlanDigest ||
      input.templateId !== current.correlation.mockupifyTemplateId ||
      mockupifyDigest(input.colorIds) !== mockupifyDigest(current.correlation.mockupifyColorIds) ||
      input.livePublications !== 0 || input.stagedPublications !== 0 || input.remainsUnpublishedUntilReview !== true ||
      mockupifyDigest(unchanged) !== mockupifyDigest(recorded) || !recorded.product.tags.every(tag => tags.includes(tag)) ||
      new Set(tags).size !== tags.length || !review.initialDescriptionEvidence ||
      !matchesInitialDescription(review.product.descriptionHtml!, recorded.design.description)) {
    throw new WorkerError('PHASE_C_PROVIDER_REVIEW_MISMATCH',
      'Verify the exact registered design, variant and retail matrix, provider template and unpublished Shopify output.');
  }
  const plan = { ...current, review };
  assertProductionRowPlan(plan);
  return { plan, attestation: { registeredPlanDigest, evidenceDigest: mockupifyDigest(input), by: requiredText(input.by, 'Reviewing operator'),
    evidence: requiredText(input.evidence, 'Independent output review evidence'), observedAt } };
}

export function verifyRegisteredMockup(plan: SupervisedMockupifyPlan, input: PreparationEvidence, journalPath: string) {
  const staged = input.stagedMockup;
  const asset = plan.productionRow?.mockupAsset;
  if (!staged || !asset || staged.sourceDigest !== plan.sourceEvidence ||
      input.designerAttribution !== plan.review.designerAttribution ||
      staged.originalRef !== plan.artwork.originalRef || staged.originalSha256 !== plan.artwork.originalSha256 ||
      staged.preparedSha256 !== plan.artwork.preparedSha256 || staged.variation !== asset.variation ||
      staged.provenance.productionDriveFileId !== asset.driveFileId || staged.provenance.productionSha256 !== asset.productionSha256 ||
      mockupifyDigest(input.supplierColors) !== mockupifyDigest(plan.colors) ||
      input.stagedCatalogDigest !== mockupifyDigest(plan.catalogColors) ||
      mockupifyDigest({ ...plan.artwork, mockupOnlyApproval: {
        scope: staged.scope, policy: staged.policy, executionAuthorized: staged.executionAuthorized, variation: staged.variation,
        original: staged.realizedSource, provenance: staged.provenance,
      } }) !== plan.productionRow?.artworkApprovalDigest) {
    throw new WorkerError('PHASE_C_REGISTERED_EVIDENCE_CHANGED', 'The current staged artwork, source identity, or reviewed catalog differs from registration.');
  }
  assertProductionMockupPreview(plan, staged.png);
  assertCurrentMockupHandoff(plan, journalPath);
  return staged.png;
}

export type SupervisedSourceIdentity = Pick<SupervisedSourceRow, 'sourceRow' | 'productSku' | 'artworkSku' | 'garment'>;

export function inspectSupervisedSource(rows: readonly SupervisedSourceRow[], expected: SupervisedSourceIdentity) {
  const skuMatches = rows.filter(row => row.productSku === expected.productSku);
  const physicalMatches = rows.filter(row => row.sourceRow === expected.sourceRow);
  const source = skuMatches[0];
  const identityMatches = skuMatches.length === 1 && physicalMatches.length === 1 && !!source &&
    [expected.productSku, expected.artworkSku, expected.garment].every(value => typeof value === 'string' && value.trim().length > 0) &&
    Number.isSafeInteger(expected.sourceRow) && expected.sourceRow >= 2 &&
    source.sourceRow === expected.sourceRow && source.artworkSku === expected.artworkSku && source.garment === expected.garment;
  return { skuMatches, physicalMatches, source: identityMatches ? source : undefined };
}
