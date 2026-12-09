import { completeMasterInputRow } from './master-input-completion.js';
import type { CompletionValues } from './master-input-completion.js';
import { integer, object, onlyKeys, requiredText } from './config.js';
import { mockupifyCorrelation } from './mockupify-preparation.js';
import { generalPhaseCScope, mockupifyDigest } from './mockupify-writer-model.js';
import type { MockupifyJournal, StarsProviderObservation, SupervisedMockupifyPlan, SupervisedSourceRow } from './mockupify-writer-model.js';
import { previewMockupifyOperation } from './mockupify-writer.js';
import type { SupervisedMockupifyWriter } from './mockupify-writer.js';
import { WorkerError, asWorkerError } from './model.js';
import { generalScopeDigest } from './production-general-policy.js';
import type { GeneralPolicy, GeneralProductRule } from './production-general-policy.js';
import { nextProductionMockupifyOperation } from './production-mockupify-operation-sequencer.js';
import { isRegistrationPilotSku } from './production-mockupify-registration.js';
import { eligiblePipelineRow } from './production-pipeline.js';
import type { PipelineEntry, PipelineEvidence, PipelineRow } from './production-pipeline.js';
import { discoveryIssue } from './production-preparation.js';
import type { ProductionQueue } from './production-queue.js';
import { masterInput } from './sheets.js';
import type { verifyPipelineCompletion } from './production-pipeline-verification.js';
import { assertStarsObservation } from './stars-supervised.js';

const idFor = (sku: string) => mockupifyCorrelation(masterInput.spreadsheetId, sku).correlationId;
const blocked = (code: string, message: string): never => { throw new WorkerError(code, message); };

function reviewFor(journal: MockupifyJournal, rule: GeneralProductRule, observation: StarsProviderObservation) {
  const { plan } = journal;
  const { review } = plan;
  const title = [review.design.title, rule.titleSuffix].filter(Boolean).join(' ');
  const description = review.design.description.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;');
  const publication = observation.publication!;
  const hextom = observation.hextom!;
  return {
    registeredPlanDigest: mockupifyDigest(plan), by: hextom.verifiedBy, evidence: rule.evidence,
    observedAt: observation.observedAt, templateId: rule.templateId, colorIds: plan.correlation.mockupifyColorIds,
    livePublications: publication.livePublications, stagedPublications: publication.stagedPublications,
    remainsUnpublishedUntilReview: true,
    review: {
      ...review, shop: { ...review.shop, connectionEvidence: observation.connectionEvidence },
      product: { ...review.product, title, descriptionHtml: `<p>${description}</p>`,
        tags: [...new Set([...review.product.tags, ...rule.templateTags])] },
      initialDescriptionEvidence: rule.evidence,
      exclusiveBatchControlEvidence: observation.exclusiveBatchControlEvidence,
      publicationSafety: { evidence: publication.evidence, startsAt: hextom.verifiedAt, endsAt: hextom.holdUntil, minimumMinutes: 60,
        hextomHold: { source: hextom.evidence, verifiedAt: hextom.verifiedAt, noPendingWork: true, noInFlightWork: true } },
    },
  };
}

type Writer = Pick<SupervisedMockupifyWriter, 'registerProductionRow' | 'finalizePhaseCOperationReview' | 'dispatch' | 'reconcile'>;
type Completion = Awaited<ReturnType<typeof verifyPipelineCompletion>>;
type Dependencies = {
  snapshot: ReturnType<ProductionQueue['snapshot']>;
  rows: SupervisedSourceRow[];
  existingGeneralJournals: MockupifyJournal[];
  policy: GeneralPolicy;
  execute: boolean;
  clock: () => number;
  guard: () => void;
  verifyRollout: () => Promise<void>;
  journal: (id: string) => MockupifyJournal | undefined;
  previous: (sku: string) => PipelineEntry | undefined;
  record: (row: PipelineRow, evidence: PipelineEvidence, issue: string | null, attempted: boolean) => void;
  prepare: (sku: string, rule: GeneralProductRule) => Promise<{ plan: SupervisedMockupifyPlan; png: Uint8Array }>;
  art: (plan: SupervisedMockupifyPlan) => Promise<Uint8Array>;
  observation: (journal: MockupifyJournal) => StarsProviderObservation;
  writer: (observation?: StarsProviderObservation) => Writer;
  completion: (id: string) => Promise<Completion>;
  margin: number;
};

export async function runGeneralProductCycle(options: Dependencies) {
  const { snapshot, policy, rows, execute } = options;
  const scanIssue = discoveryIssue(snapshot, options.clock());
  if (snapshot.scan?.shopId !== policy.shopId) blocked('GENERAL_DISCOVERY_SHOP_MISMATCH', 'Verify the authoritative discovery queue for the approved shop.');
  const policyDigest = mockupifyDigest(policy);
  if (execute) {
    options.guard();
    await options.verifyRollout();
  }
  const bySku = new Map<string, SupervisedSourceRow[]>();
  const rowCounts = new Map<number, number>();
  for (const row of rows) {
    rowCounts.set(row.sourceRow, (rowCounts.get(row.sourceRow) ?? 0) + 1);
    if (!row.productSku) continue;
    const current = bySku.get(row.productSku) ?? [];
    current.push(row);
    bySku.set(row.productSku, current);
  }
  const journalBySku = new Map([...bySku.keys()].map(sku => [sku, options.journal(idFor(sku))]));
  // Include journals whose source is no longer visible, without charging other workflows against this policy.
  let outstanding = options.existingGeneralJournals.filter(journal =>
    !options.previous(journal.plan.correlation.productSku)?.stages.completed).length;
  const itemsBySku = new Map(snapshot.items.filter(item => item.productSku).map(item => [item.productSku, item]));
  let admit = 0;
  let attemptedAdmissions = 0;
  let operations = 0;
  const totals = { discovered: 0, eligible: 0, admitted: 0, artworkReady: 0, operationsCompleted: 0, shopifyVerified: 0,
    skuHandoffReady: 0, completed: 0, outsideScope: 0, held: 0, failed: 0, duplicatesPrevented: 0 };
  const results: { sku: string; state: string; issue?: string; operation?: string; completionDigest?: string }[] = [];
  const ordered = [...bySku].sort(([a], [b]) => Number(!!journalBySku.get(b)) - Number(!!journalBySku.get(a)) ||
    (options.previous(a)?.at ?? 0) - (options.previous(b)?.at ?? 0));
  for (const [sku, matches] of ordered) {
    const row = matches[0]!;
    const rule = policy.products.find(rule => rule.garment === row.garment);
    const journal = journalBySku.get(sku);
    if (isRegistrationPilotSku(sku) || row.sourceRow < 12 || row.sourceRow === 15 || !rule ||
        (journal && journal.plan.productionRow?.registrationScope !== generalPhaseCScope)) {
      totals.outsideScope++;
      continue;
    }
    if (!journal) totals.discovered++;
    if (options.previous(sku)?.stages.completed) { totals.completed++; continue; }
    if (!journal && row.completion === 'Yes') { totals.completed++; continue; }
    const sourceDigest = mockupifyDigest([masterInput, [{ ...row, completion: null }]]);
    const pipelineRow = row.artworkSku && { row: row.sourceRow, productSku: sku, artworkSku: row.artworkSku, sourceDigest };
    const stages: PipelineEvidence = { discovered: sourceDigest };
    const prior = options.previous(sku);
    if (journal) {
      stages.source_verified = sourceDigest;
      stages.artwork_ready = journal.plan.productionRow!.artworkApprovalDigest;
      stages.phase_c_ready = journal.plan.productionRow!.phaseCPlanDigest;
      stages.registered = journal.plan.correlation.correlationId;
      if (journal.batchId !== null) stages.batch_created = String(journal.batchId);
      if (journal.designId !== null) stages.design_uploaded = String(journal.designId);
      if (journal.exportId !== null) stages.export_started = String(journal.exportId);
    }
    let attempted = false;
    const remember = (issue: string | null) => {
      if (execute && issue !== 'GENERAL_CYCLE_LIMIT' && pipelineRow && matches.length === 1 && rowCounts.get(row.sourceRow) === 1) {
        options.record(pipelineRow, stages, issue, attempted);
      }
    };
    try {
      if (matches.length !== 1 || rowCounts.get(row.sourceRow) !== 1 || !pipelineRow || (row.completion !== null && row.completion !== 'Yes') ||
          (prior && prior.row.sourceDigest !== sourceDigest) ||
          (journal && (journal.plan.sourceEvidence !== sourceDigest || journal.plan.correlation.sourceRow !== row.sourceRow))) {
        blocked('GENERAL_SOURCE_CONFLICT', 'Verify the unique current source row, completion marker, and both SKUs.');
      }
      const catalogItem = itemsBySku.get(sku);
      if (journal ? journal.plan.productionRow?.generalPolicyScopeDigest !== generalScopeDigest(policy, rule) :
          !catalogItem || !eligiblePipelineRow(catalogItem)) {
        if (catalogItem?.potentialDuplicate || catalogItem?.shopifyProductId || catalogItem?.candidates?.length ||
            catalogItem?.exportAssessment === 'POSSIBLE_EXISTING_PRODUCT') {
          blocked('SHOPIFY_EXPORT_DUPLICATE_CANDIDATES', 'Existing catalog evidence prevents new enrollment.');
        }
        blocked('GENERAL_SOURCE_OUTSIDE_SCOPE', 'The registered plan or discovery evidence does not authorize this product.');
      }
      totals.eligible++;
      if (!journal) {
        if (scanIssue) blocked(scanIssue, 'Refresh the existing production discovery snapshot before enrolling new assignments.');
        if (attemptedAdmissions >= policy.limits.admit || outstanding >= policy.limits.outstanding) {
          blocked('GENERAL_CYCLE_LIMIT', 'This cycle or outstanding-product limit has been reached.');
        }
        attemptedAdmissions++;
        attempted = true;
        const prepared = await options.prepare(sku, rule);
        stages.source_verified = sourceDigest;
        stages.artwork_ready = prepared.plan.productionRow!.artworkApprovalDigest;
        stages.phase_c_ready = prepared.plan.productionRow!.phaseCPlanDigest;
        totals.artworkReady++;
        if (!execute) {
          results.push({ sku, state: 'phase_c_ready' });
          continue;
        }
        options.guard();
        await options.writer().registerProductionRow(prepared.plan, prepared.png, { scope: 'local_registration_only',
          planDigest: mockupifyDigest(prepared.plan), approvedBy: policy.owner, evidence: `${policy.evidence} (policy ${policyDigest})`,
        }, async () => (await options.prepare(sku, rule)).plan);
        stages.registered = prepared.plan.correlation.correlationId;
        admit++;
        outstanding++;
        remember(null);
        results.push({ sku, state: 'registered' });
        continue;
      }
      const next = nextProductionMockupifyOperation(journal);
      if (journal.publicationObserved) blocked('SHOPIFY_EXPORT_REQUIRES_RECONCILIATION', 'Unexpected publication requires operator review.');
      if (journal.skuHandoff) {
        const verified = await options.completion(idFor(sku));
        totals.skuHandoffReady++;
        stages.shopify_verified = verified.assignment.productId;
        if (verified.baseVerified) stages.base_sku_verified = String(journal.skuHandoff.exportId);
        if (verified.hextomVerified) stages.hextom_verified = verified.digest;
        if (verified.hextomVerified && verified.source.completion === 'Yes') {
          stages.completed = verified.digest;
          remember(null);
          totals.completed++;
          outstanding--;
          results.push({ sku, state: 'completed' });
        } else {
          const issue = verified.hextomVerified ? 'PIPELINE_COMPLETION_APPROVAL_REQUIRED' :
            verified.baseVerified ? 'PIPELINE_HEXTOM_PENDING' : 'PIPELINE_BASE_SKU_APPROVAL_REQUIRED';
          remember(issue);
          results.push({ sku, state: 'sku_handoff_ready', issue, ...(verified.hextomVerified ? { completionDigest: verified.digest } : {}) });
        }
        continue;
      }
      if (row.completion !== null) blocked('GENERAL_SOURCE_CONFLICT', 'A completed row cannot dispatch a product operation.');
      if (!execute) { results.push({ sku, state: next.stage }); continue; }
      if (operations >= policy.limits.operations) blocked('GENERAL_CYCLE_LIMIT', 'This cycle has reached the maximum provider operations.');
      operations++;
      attempted = true;
      options.guard();
      if (journal.claims.start_export || next.stage === 'RECONCILE_REMOTE_OPERATION') {
        const result = await options.writer().reconcile(idFor(sku));
        if (result.skuHandoff) {
          totals.shopifyVerified++;
          stages.shopify_verified = result.skuHandoff.assignment.productId;
        }
        const issue = result.skuHandoff || result.exportStatus === 'pending' ? null : 'PIPELINE_RECONCILE_REQUIRED';
        remember(issue);
        results.push({ sku, state: result.skuHandoff ? 'shopify_verified' : issue ? 'held' : 'export_pending', ...(issue ? { issue } : {}) });
        if (issue) totals.held++;
        continue;
      }
      const observation = options.observation(journal);
      if (journal.registrationState === 'pending_review') {
        await options.writer(observation).finalizePhaseCOperationReview(idFor(sku), reviewFor(journal, rule, observation), options.art);
        remember(null);
        results.push({ sku, state: 'provider_reviewed' });
        continue;
      }
      const operation = next.operation;
      if (!operation || next.stage === 'HOLD') throw new WorkerError(next.blockers[0] ?? 'PIPELINE_RECONCILE_REQUIRED', 'Review the provider journal.');
      assertStarsObservation(journal, operation, observation, options.clock(), options.margin);
      const preview = previewMockupifyOperation(journal, operation, undefined, observation, options.margin);
      const png = operation === 'upload_design' ? await options.art(journal.plan) : undefined;
      const result = await options.writer(observation).dispatch(idFor(sku), operation, {
        operation, digest: preview.approvalDigest, by: policy.owner, expiresAt: policy.expiresAt,
        evidence: `${policy.evidence} (policy ${policyDigest})`,
      }, png);
      if (result.batchId !== null) stages.batch_created = String(result.batchId);
      if (result.designId !== null) stages.design_uploaded = String(result.designId);
      if (result.exportId !== null) stages.export_started = String(result.exportId);
      const issue = result.claims[operation]?.state === 'uncertain' ? 'PIPELINE_RECONCILE_REQUIRED' : null;
      if (issue) totals.held++;
      else totals.operationsCompleted++;
      remember(issue);
      results.push({ sku, state: issue ? 'held' : 'advanced', operation, ...(issue ? { issue } : {}) });
    } catch (error) {
      const issue = asWorkerError(error).code;
      const state = error instanceof WorkerError ? 'held' : 'failed';
      totals[state]++;
      if (issue === 'SHOPIFY_EXPORT_DUPLICATE_CANDIDATES' || issue === 'PREPARATION_SHOPIFY_DUPLICATE' ||
          issue === 'PREPARATION_SHOPIFY_CONFLICT') totals.duplicatesPrevented++;
      remember(issue);
      results.push({ sku, state, issue });
    }
  }
  return { mode: execute ? 'owner_policy' : 'read_only', policyDigest, expiresAt: policy.expiresAt,
    ...totals, admitted: admit, results };
}

export async function generalCompletion(options: {
  journal: MockupifyJournal;
  verify: () => Promise<Completion>;
  approve?: unknown;
  clock: () => number;
  guard: () => void;
  claim: (claim: { digest: string; owner: string; evidence: string; at: number }) => void;
  adapter: () => CompletionValues;
}) {
  const { journal } = options;
  if (journal.plan.productionRow?.registrationScope !== generalPhaseCScope || !journal.skuHandoff) {
    throw new WorkerError('GENERAL_COMPLETION_UNVERIFIED', 'Require the independently verified general product handoff.');
  }
  const verified = await options.verify();
  if (!verified.hextomVerified) throw new WorkerError('GENERAL_COMPLETION_UNVERIFIED', 'Verify the complete downstream SKU and Hextom result first.');
  const { assignment, digest, verifiedVariants } = verified;
  const audit = {
    digest, assignment, verifiedVariants, variantIds: journal.skuHandoff.variants.map(variant => variant.variantId),
    completion: verified.source.completion ?? null,
  };
  if (options.approve === undefined || verified.source.completion === 'Yes') {
    return { ...audit, status: verified.source.completion === 'Yes' ? 'already_complete' : 'ready_for_owner_approval' };
  }
  const approval = object(options.approve, 'Owner completion approval');
  onlyKeys(approval, ['owner', 'evidence', 'digest', 'expiresAt'], 'Owner completion approval');
  const owner = requiredText(approval.owner, 'Approving owner');
  const evidence = requiredText(approval.evidence, 'Owner approval of the exact completion evidence');
  const expiresAt = integer(approval.expiresAt, 'Approval expiration', options.clock() + 1, Number.MAX_SAFE_INTEGER);
  if (approval.digest !== digest) throw new WorkerError('GENERAL_COMPLETION_APPROVAL_MISMATCH', 'Approve the current exact completion digest.');
  const guard = () => {
    options.guard();
    if (options.clock() >= expiresAt) throw new WorkerError('PIPELINE_COMPLETION_APPROVAL_EXPIRED', 'Refresh the exact completion approval.');
  };
  guard();
  const values = options.adapter();
  const status = await completeMasterInputRow({
    sourceRow: assignment.rowNumber, productSku: assignment.productSku, artworkSku: assignment.artworkSku,
    shopifyProductGid: assignment.productId, verificationReference: digest, verifiedVariants, unpublished: true,
  }, { get: values.get, put: async (range, value) => {
    const current = await options.verify();
    if (!current.hextomVerified || current.digest !== digest || current.source.completion) {
      throw new WorkerError('PIPELINE_COMPLETION_CHANGED', 'The source or verified Shopify SKU result changed before completion.');
    }
    guard();
    options.claim({ digest, owner, evidence, at: options.clock() });
    guard();
    await values.put(range, value);
  } });
  return { ...audit, status };
}
