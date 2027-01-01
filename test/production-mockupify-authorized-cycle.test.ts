import { completedArchive } from '../src/completed-export-archive.js';
import { masterInput } from '../src/sheets.js';
import { assignedSource } from '../src/production-pipeline-verification.js';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import test from 'node:test';
import { drainVerifiedQueue, scheduledTelemetry, spreadsheetCompletionContext, pendingPollScope, runScheduledPasses, assertScheduledPreparationWindow, isSkippableAdmissionIssue, orderStandingCandidates, advanceAuthorizedPhaseC, advanceBoundedPhaseCCreation, continuousBacklog, parseAuthorizedCyclePolicy, productionCycleMetrics, selectStandingJournal } from '../src/production-mockupify-authorized-cycle.js';
import { mockupifyDigest, mockupifyRequestDigest, phaseCRegistrationScope, standingRegistrationScope, unclaimedMockupifyJournal } from '../src/mockupify-writer-model.js';
import type { MockupifyClaim, MockupifyJournal, MockupifyOperation, StarsProviderObservation, SupervisedMockupifyPlan } from '../src/mockupify-writer-model.js';
import { WorkerError } from '../src/model.js';
import { nextProductionMockupifyOperation } from '../src/production-mockupify-operation-sequencer.js';
import type { PhaseCCreationStep, ProductionCycleRow } from '../src/production-mockupify-authorized-cycle.js';
import { assertStarsObservation, parseStarsObservation } from '../src/stars-supervised.js';
import { initialTime, review, shop } from './mockupify-writer-fixture.js';

function fixture() {
  const sku = '7216454957-202LS';
  const plan = {
    mode: 'production', review, productionRow: { registrationScope: phaseCRegistrationScope, mockupAsset: {} },
    correlation: { correlationId: 'fixture', productSku: sku, batchName: 'fixture-batch', designReference: 'fixture-design' },
  } as unknown as SupervisedMockupifyPlan;
  const raw = { schemaVersion: 1, enabled: true, owner: 'Fixture owner', evidence: 'Fixture policy evidence',
    shopId: shop.id, approvedAt: initialTime - 1000, expiresAt: initialTime + 5000,
    pilot: { productSku: '7216454957-320', exportId: 20, productGid: 'gid://shopify/Product/10' },
    targets: [{ productSku: sku, planDigest: mockupifyDigest(plan), observation: resolve('observation.json') }],
  };
  const policy = parseAuthorizedCyclePolicy(raw, initialTime);
  const journal = { ...unclaimedMockupifyJournal(plan), registrationState: 'finalized' as const,
    phaseCOperationReview: { registeredPlanDigest: 'fixture', evidenceDigest: 'fixture', by: 'Fixture', evidence: 'Fixture', observedAt: initialTime } };
  const observation: StarsProviderObservation = {
    correlationId: 'fixture', shopId: shop.id, shopDomain: shop.domain, batchId: null, designId: null,
    observedAt: initialTime, connectionEvidence: 'Fixture current connection', exclusiveBatchControlEvidence: 'Fixture current isolation',
  };
  return { raw, policy, journal, observation, sku };
}

function completionFixture() {
  const { journal, policy, sku } = fixture();
  const plan = { ...journal.plan, source: { ...journal.plan.source, productSku: sku },
    correlation: { ...journal.plan.correlation, mockupifyColorIds: [101] },
    productionRow: { ...journal.plan.productionRow!, continuousCreation: true as const } };
  policy.targets[0]!.planDigest = mockupifyDigest(plan);
  const request: MockupifyClaim['request'] = { operation: 'start_export', path: '/api/exports/', json: { batch: 1, colors: [101] } };
  const claim: MockupifyClaim = { request, requestDigest: mockupifyRequestDigest(request), designId: 2,
    claimedAt: initialTime - 1000, state: 'acknowledged',
    approval: { operation: 'start_export', digest: 'fixture', by: 'Fixture', evidence: 'Fixture', expiresAt: initialTime + 1000 } };
  const history = [
    { event: 'claim', ...claim, state: 'dispatching', budgetSequence: 3 },
    { event: 'acknowledged', operation: 'start_export', at: initialTime, batchId: 1, designId: 2, exportId: 3 },
  ];
  const pending: MockupifyJournal = { ...journal, plan, batchId: 1, designId: 2, exportId: 3, exportStatus: 'pending',
    claims: { start_export: claim } };
  let current = pending;
  const calls: string[] = [];
  const forbidden = () => assert.fail('Completion-only tried to prepare or dispatch a Mockupify mutation');
  const options: Parameters<typeof advanceAuthorizedPhaseC>[1] = {
    policy, execute: true, clock: () => initialTime, guard() {}, verifyPilot: forbidden,
    readObservation: forbidden, verifyArtwork: forbidden,
    completionOnly: { sku, correlationId: plan.correlation.correlationId, exportId: 3,
      read: () => ({ journal: current, history }) },
    writer: () => ({ dispatch: forbidden, reconcile: async () => { calls.push('reconcile'); return current; } }),
    verifyCompletion: async () => ({ baseVerified: false, hextomVerified: false, finalSkuVerified: true, digest: 'final' }),
    directSku: async () => { calls.push('sku'); },
    complete: async () => { calls.push('sheets'); },
  };
  return { options, pending, calls, history, setJournal: (value: MockupifyJournal) => { current = value; } };
}

test('completion-only rejects pre-export, uncertain, mismatched and missing receipt evidence without a claim', async () => {
  const { options, pending, history, calls, setJournal } = completionFixture();
  const preExport = { ...pending, exportId: null, claims: {} };
  const uncertain = { ...pending, claims: { start_export: { ...pending.claims.start_export!, state: 'uncertain' as const } } };
  for (const invalid of [preExport, uncertain, { ...pending, exportId: 4 }]) {
    setJournal(invalid);
    await assert.rejects(advanceAuthorizedPhaseC(invalid, options), { code: 'PHASE_C_COMPLETION_EXPORT_REQUIRED' });
  }
  setJournal(pending);
  history.pop();
  await assert.rejects(advanceAuthorizedPhaseC(pending, options), { code: 'PHASE_C_COMPLETION_EXPORT_REQUIRED' });
  assert.deepEqual(calls, []);
});

test('completion-only reconciles an acknowledged export and never redispatches it', async () => {
  const { options, pending, calls, setJournal } = completionFixture();
  const handoff = { ...pending, exportTerminal: true, exportStatus: 'validated_for_binding_review' as const,
    skuHandoff: { assignment: { productId: 'gid://shopify/Product/1234' } } as NonNullable<MockupifyJournal['skuHandoff']> };
  assert.equal((await advanceAuthorizedPhaseC(pending, options)).state, 'pending');
  let verified = false;
  options.writer = () => ({
    dispatch: () => assert.fail('Completion-only called dispatch'),
    reconcile: async () => { calls.push('reconcile'); setJournal(handoff); return handoff; },
  });
  options.verifyCompletion = async () => ({ baseVerified: false, hextomVerified: false, finalSkuVerified: verified, digest: 'final' });
  options.directSku = async () => { calls.push('sku'); verified = true; };
  assert.equal((await advanceAuthorizedPhaseC(pending, options)).state, 'complete');
  assert.deepEqual(calls, ['reconcile', 'reconcile', 'sku', 'sheets']);
});

test('completion-only rechecks an already completed export and stops on changed source without writes', async () => {
  const { options, pending, calls, setJournal } = completionFixture();
  const completed = { ...pending,
    skuHandoff: { assignment: { productId: 'gid://shopify/Product/1234' } } as NonNullable<MockupifyJournal['skuHandoff']>,
    trackedCompletion: { key: 'fixture', verificationDigest: 'final', firstVerifiedAt: initialTime,
      backlogVerifiedAt: initialTime, completedAt: initialTime } };
  setJournal(completed);
  assert.equal((await advanceAuthorizedPhaseC(completed, options)).state, 'complete');
  options.verifyCompletion = async () => { throw new WorkerError('PIPELINE_SOURCE_CHANGED', 'Fixture source changed'); };
  await assert.rejects(advanceAuthorizedPhaseC(completed, options), { code: 'PIPELINE_SOURCE_CHANGED' });
  assert.deepEqual(calls, []);
});

test('continuous creation rotates pre-export holds and fences unresolved exports ahead of new work', () => {
  const { journal } = fixture();
  const make = (sku: string, sourceRow: number) => ({ ...journal, plan: { ...journal.plan, source: { ...journal.plan.source, sourceRow },
    correlation: { ...journal.plan.correlation, productSku: sku } } });
  const held = make('fixture-pre-export-hold', 20);
  const healthy = make('fixture-in-progress', 21);
  const complete = { ...make('fixture-created-with-review', 19), creationQualityReview: { productGid: 'fixture', issues: ['TITLE'] } };
  const attempts = new Map([[held.plan.correlation.productSku, { at: 10, issue: 'ARTWORK_SOURCE_APPROVAL_REQUIRED' }]]);
  assert.deepEqual(continuousBacklog([complete, held], attempts), { priority: undefined, deferred: held });
  assert.equal(continuousBacklog([complete, held, healthy], attempts).priority, healthy);
  const ambiguous = { ...held, claims: { start_export: { state: 'uncertain' } as MockupifyClaim } };
  assert.equal(continuousBacklog([complete, healthy, ambiguous], attempts).priority, ambiguous);
  assert.deepEqual(continuousBacklog([complete], attempts), { priority: undefined, deferred: undefined });
});

test('continuous creation resumes a staged export held by the safety margin when the window reopens', () => {
  const { journal, sku } = fixture();
  const held = { ...journal, batchId: 11, designId: 12, claims: {
    create_batch: { state: 'acknowledged' } as MockupifyClaim,
    upload_design: { state: 'acknowledged' } as MockupifyClaim,
  } };
  const fresh = { ...journal, plan: { ...journal.plan, source: { ...journal.plan.source, sourceRow: 22 },
    correlation: { ...journal.plan.correlation, productSku: 'fixture-fresh-sku' } } };
  const attempts = new Map([[sku, { at: 10, issue: 'EXPORT_SAFETY_MARGIN' }]]);
  const select = (time: string, journals = [fresh, held], marginMinutes: number | undefined = 60) =>
    continuousBacklog(journals, attempts, { now: Date.parse(time), marginMinutes }).priority;
  assert.equal(select('2026-12-15T15:14:00-06:00'), held);
  assert.equal(select('2026-12-15T15:15:00-06:00'), fresh);
  assert.equal(select('2026-12-15T21:59:59-06:00'), fresh);
  assert.equal(select('2026-12-15T22:00:00-06:00'), held);
  assert.equal(select('2026-12-16T07:45:00-06:00', [held, fresh]), held);
  assert.equal(select('2026-12-16T07:45:00-06:00', [held, fresh], 0), fresh);
  const pending = { ...fresh, claims: { start_export: { state: 'uncertain' } as MockupifyClaim } };
  assert.equal(select('2026-12-16T07:45:00-06:00', [held, pending]), pending);
  const uncertainUpload = { ...held, claims: { ...held.claims, upload_design: { state: 'uncertain' } as MockupifyClaim } };
  assert.equal(select('2026-12-16T07:45:00-06:00', [uncertainUpload, fresh]), fresh);
});

test('supervised selection resumes the exact journal and preserves another pending export', () => {
  const { journal, sku } = fixture();
  const other = { ...journal, plan: { ...journal.plan, correlation: { ...journal.plan.correlation, productSku: 'other-sku' } },
    claims: { start_export: { state: 'uncertain' } as MockupifyClaim } };
  assert.equal(selectStandingJournal([journal], sku), journal);
  assert.equal(selectStandingJournal([journal], 'new-sku'), undefined);
  assert.throws(() => selectStandingJournal([journal, other], sku), { code: 'PHASE_C_CANDIDATE_UNAVAILABLE' });
  assert.equal(selectStandingJournal([journal, other], 'other-sku'), other);
  const verified = { ...other, shopifyCreationVerification: { productGid: 'gid://shopify/Product/5',
    exportId: 4, verifiedAt: initialTime, journalRevision: 5 } };
  assert.equal(selectStandingJournal([journal, verified], sku), journal);
});

test('creation isolation is exact, current and does not bypass the daily export window', () => {
  const { journal, observation } = fixture();
  const now = Date.parse('2026-12-10T17:00:00Z');
  const checked: MockupifyJournal = { ...journal, plan: { ...journal.plan, correlation: { ...journal.plan.correlation, mockupifyTemplateId: 10681 },
    productionRow: { ...journal.plan.productionRow!, registrationScope: standingRegistrationScope, continuousCreation: true as const } } };
  const raw = { ...observation, observedAt: now - 86_400_000,
    publication: { verifiedAt: now - 86_400_000, evidence: 'Fixture zero publications', livePublications: 0, stagedPublications: 0 },
    creationIsolation: { verifiedAt: now - 86_400_000, validUntil: now + 12 * 60 * 60_000, templateIds: [10681],
      evidence: 'Fixture independent conditions', verifiedBy: 'Fixture verifier', publicationTasksExcluded: true,
      skuAndTagTasksExcluded: true, noPendingWork: true, noInFlightWork: true } };
  const verified = parseStarsObservation(raw);
  assert.doesNotThrow(() => assertStarsObservation(checked, 'start_export', verified, now, 60));
  assert.throws(() => assertStarsObservation(checked, 'start_export', verified, Date.parse('2026-12-10T22:15:00Z'), 60),
    { code: 'MOCKUPIFY_WINDOW' });
  assert.throws(() => assertStarsObservation(checked, 'start_export', parseStarsObservation({ ...raw,
    creationIsolation: { ...raw.creationIsolation, templateIds: [10682] } }), now, 60), { code: 'PHASE_C_CREATION_ISOLATION_REQUIRED' });
  assert.throws(() => assertStarsObservation(checked, 'start_export', parseStarsObservation({ ...raw,
    creationIsolation: { ...raw.creationIsolation, validUntil: now } }), now, 60), { code: 'PHASE_C_CREATION_ISOLATION_REQUIRED' });
  assert.throws(() => parseStarsObservation({ ...raw, creationIsolation: { ...raw.creationIsolation, noInFlightWork: false } }),
    { code: 'PHASE_C_CREATION_ISOLATION_REQUIRED' });
});

test('explicit v3 owner window needs no Hextom claim and enforces publication proof and export margin', () => {
  const { journal, observation } = fixture();
  const now = Date.parse('2026-12-10T17:00:00Z');
  const { hextom: _hextom, creationIsolation: _isolation, ...base } = observation;
  const checked: MockupifyJournal = { ...journal, plan: { ...journal.plan,
    correlation: { ...journal.plan.correlation, mockupifyTemplateId: 10681 },
    productionRow: { ...journal.plan.productionRow!, registrationScope: standingRegistrationScope, continuousCreation: true } } };
  const proof = { ...base, observedAt: now - 86_400_000,
    publication: { verifiedAt: now - 86_400_000, evidence: 'Fixture route evidence', livePublications: 0 as const, stagedPublications: 0 as const },
    creationWindow: { approvedAt: now - 86_400_000, expiresAt: Number.MAX_SAFE_INTEGER, templateIds: [10681],
      owner: 'Fixture owner', evidence: 'Owner-authorized daily window' } };
  assert.doesNotThrow(() => assertStarsObservation(checked, 'start_export', proof, now, 60));
  assert.throws(() => assertStarsObservation(checked, 'start_export', proof, Date.parse('2026-12-10T21:15:00Z'), 60),
    { code: 'EXPORT_SAFETY_MARGIN' });
  assert.throws(() => assertStarsObservation(checked, 'create_batch', proof, Date.parse('2026-12-10T22:15:00Z'), 60),
    { code: 'MOCKUPIFY_WINDOW' });
  const { publication: _publication, ...noPublication } = proof;
  assert.throws(() => assertStarsObservation(checked, 'start_export', noPublication, now, 60),
    { code: 'PHASE_C_CREATION_WINDOW_EVIDENCE_REQUIRED' });
  assert.throws(() => parseStarsObservation(proof), { code: 'INVALID_INPUT' });
});

test('policy preview cannot dispatch and expiry, repeated SKUs and the first product fail closed', async () => {
  const { raw, policy, journal } = fixture();
  assert.throws(() => parseAuthorizedCyclePolicy(raw, raw.expiresAt), { code: 'INVALID_INPUT' });
  assert.throws(() => parseAuthorizedCyclePolicy({ ...raw, enabled: false }, initialTime), { code: 'PHASE_C_POLICY_INVALID' });
  assert.throws(() => parseAuthorizedCyclePolicy({ ...raw, targets: [raw.targets[0], raw.targets[0]] }, initialTime),
    { code: 'PHASE_C_POLICY_INVALID' });
  assert.throws(() => parseAuthorizedCyclePolicy({ ...raw, targets: [{ ...raw.targets[0], productSku: raw.pilot.productSku }] }, initialTime),
    { code: 'PHASE_C_POLICY_INVALID' });
  const unexpected = () => assert.fail('Preview tried to access the provider writer or approval evidence');
  const result = await advanceAuthorizedPhaseC(journal, { execute: false, policy, clock: () => initialTime,
    guard: unexpected, writer: unexpected, verifyPilot: unexpected, readObservation: unexpected,
    verifyArtwork: unexpected, verifyCompletion: unexpected });
  assert.equal(result.state, 'preview');
  assert.equal('operation' in result && result.operation, 'create_batch');
});

test('authorized cycles bind the live pilot and reviewed plan and reconcile instead of replaying a claimed operation', async () => {
  const { policy, journal, observation } = fixture();
  let pilotVerified = false;
  let revoked = false;
  let posts = 0;
  let reads = 0;
  const options: Parameters<typeof advanceAuthorizedPhaseC>[1] = {
    execute: true, policy, clock: () => initialTime,
    guard: () => { if (revoked) throw new WorkerError('PHASE_C_POLICY_CHANGED', 'Fixture policy revoked'); },
    verifyPilot: async () => {
      if (!pilotVerified) throw new WorkerError('PHASE_C_SUPERVISED_PILOT_REQUIRED', 'Fixture pilot unverified');
    },
    readObservation: () => observation, verifyArtwork: () => assert.fail('Batch creation does not send artwork bytes'),
    verifyCompletion: async () => ({ baseVerified: true, hextomVerified: true }),
    writer: () => ({
      async dispatch(id, operation, approval) {
        posts++;
        assert.equal(id, 'fixture');
        assert.equal(operation, 'create_batch');
        assert.equal(approval?.by, policy.owner);
        assert.match(approval!.digest, /^[a-f0-9]{64}$/u);
        return { ...journal, claims: { create_batch: { state: 'uncertain' } as MockupifyClaim } };
      },
      async reconcile() { reads++; return journal; },
    }),
  };
  await assert.rejects(advanceAuthorizedPhaseC(journal, options), { code: 'PHASE_C_SUPERVISED_PILOT_REQUIRED' });
  pilotVerified = true;
  const edited = { ...journal, plan: { ...journal.plan, sourceEvidence: 'new revision' } };
  assert.equal((await advanceAuthorizedPhaseC(edited, options)).issue, 'PHASE_C_POLICY_PLAN_MISMATCH');
  const observed = options.readObservation;
  options.readObservation = () => { revoked = true; return observed(); };
  await assert.rejects(advanceAuthorizedPhaseC(journal, options), { code: 'PHASE_C_POLICY_CHANGED' });
  assert.equal(posts, 0);
  revoked = false;
  options.readObservation = observed;
  assert.equal((await advanceAuthorizedPhaseC(journal, options)).issue, 'PIPELINE_RECONCILE_REQUIRED');
  const uncertain = { ...journal, claims: { create_batch: { state: 'uncertain' } as MockupifyClaim } };
  assert.equal((await advanceAuthorizedPhaseC(uncertain, options)).issue, 'PIPELINE_RECONCILE_REQUIRED');
  assert.equal(posts, 1);
  assert.equal(reads, 1);
  const completed = { ...journal, skuHandoff: { assignment: { productId: 'gid://shopify/Product/1234' } } as NonNullable<typeof journal.skuHandoff> };
  assert.equal((await advanceAuthorizedPhaseC(completed, options)).state, 'ready_completion');
  assert.equal(posts, 1);
});

test('a verified Shopify handoff reaches the automatic SKU writer only under live policy and never declares downstream complete', async () => {
  const { policy, journal } = fixture();
  const handoff = { ...journal, skuHandoff: { assignment: { productId: 'gid://shopify/Product/1234' } } as NonNullable<typeof journal.skuHandoff> };
  let baseVerified = false;
  let hextomVerified = false;
  let writes = 0;
  let authorized = false;
  const unexpected = () => assert.fail('Shopify handoff tried to use a Mockupify write path');
  const options: Parameters<typeof advanceAuthorizedPhaseC>[1] = {
    execute: true, policy, clock: () => initialTime, writer: unexpected, readObservation: unexpected, verifyArtwork: unexpected,
    guard: () => { if (!authorized) throw new WorkerError('PHASE_C_POLICY_CHANGED', 'Fixture policy revoked'); },
    verifyPilot: async () => {},
    verifyCompletion: async () => ({ baseVerified, hextomVerified }),
    automaticSku: {
      verifyAuthority: () => {},
      advance: async () => {
        writes++;
        return { status: 'AWAITING_HEXTOM' };
      },
    },
  };
  assert.equal((await advanceAuthorizedPhaseC(handoff, { ...options, execute: false })).issue, 'PIPELINE_BASE_SKU_APPROVAL_REQUIRED');
  await assert.rejects(advanceAuthorizedPhaseC(handoff, options), { code: 'PHASE_C_POLICY_CHANGED' });
  assert.equal(writes, 0);
  authorized = true;
  assert.equal((await advanceAuthorizedPhaseC(handoff, options)).state, 'waiting_hextom');
  baseVerified = true;
  assert.equal((await advanceAuthorizedPhaseC(handoff, options)).state, 'waiting_hextom');
  hextomVerified = true;
  assert.equal((await advanceAuthorizedPhaseC(handoff, options)).issue, 'MASTER_INPUT_COMPLETION_APPROVAL_REQUIRED');
  assert.equal(writes, 1);
});

test('an acknowledged continuous export gets read back, waits for Hextom, and reports only independently verified completion', async () => {
  const { policy, journal } = fixture();
  const plan = { ...journal.plan, productionRow: { ...journal.plan.productionRow!, continuousCreation: true as const } };
  const registered = { ...journal, plan };
  policy.targets[0]!.planDigest = mockupifyDigest(plan);
  const productGid = 'gid://shopify/Product/1234';
  const exported = { ...registered, batchId: 1, designId: 2, exportId: 3, exportStatus: 'pending' as const,
    claims: { start_export: { state: 'acknowledged' } as MockupifyClaim } };
  const handoff = { ...exported, skuHandoff: { assignment: { productId: productGid } } as NonNullable<MockupifyJournal['skuHandoff']> };
  const unexpected = () => assert.fail('Tried to dispatch an already acknowledged export');
  let hextomVerified = false;
  const options: Parameters<typeof advanceAuthorizedPhaseC>[1] = {
    execute: true, policy, clock: () => initialTime, guard: () => {}, verifyPilot: unexpected,
    readObservation: unexpected, verifyArtwork: unexpected,
    writer: () => ({ dispatch: unexpected, reconcile: async () => handoff }),
    verifyCompletion: async () => ({ baseVerified: true, hextomVerified, digest: 'independent-final-readback' }),
  };
  const initial = await advanceAuthorizedPhaseC(exported, options);
  assert.equal(initial.state, 'waiting_dependency');
  assert.equal(initial.productGid, productGid);
  assert.equal(initial.shopifyVerified, true);
  const created = productionCycleMetrics(new Set([plan.correlation.productSku]), [initial],
    new Map([[plan.correlation.productSku, exported]]), new Map([[plan.correlation.productSku, handoff]]));
  assert.equal(created.productsExported, 1);
  assert.equal(created.productsVerifiedInShopify, 1);
  assert.equal(created.productsVerifiedCompleteInShopify, 0);
  const waiting = await advanceAuthorizedPhaseC(handoff, options);
  assert.equal(waiting.state, 'waiting_hextom');
  const sku = plan.correlation.productSku;
  const evaluated = new Set([sku, 'missing-source']);
  const hold = { sku: 'missing-source', state: 'held', issue: 'ARTWORK_ORIGINAL_NOT_FOUND' };
  const progress = productionCycleMetrics(evaluated, [waiting, hold], new Map([[sku, registered]]), new Map([[sku, exported]]));
  assert.equal(progress.productsCreatedInMockupify, 1);
  assert.equal(progress.exportsAcknowledged, 1);
  assert.equal(progress.productsExported, 0);
  assert.equal(progress.productsVerifiedCompleteInShopify, 0);
  assert.deepEqual(progress.awaitingByReason, { PIPELINE_HEXTOM_PENDING: 1 });
  assert.deepEqual(progress.holdsByReason, { ARTWORK_ORIGINAL_NOT_FOUND: 1 });

  hextomVerified = true;
  const awaitingTracking = await advanceAuthorizedPhaseC(handoff, options);
  assert.equal(awaitingTracking.state, 'ready_completion');
  assert.equal(awaitingTracking.issue, 'MASTER_INPUT_COMPLETION_APPROVAL_REQUIRED');
  let completionWrites = 0;
  const completeTracking = async () => { completionWrites++; };
  const preview = await advanceAuthorizedPhaseC(handoff, { ...options, execute: false, complete: completeTracking });
  assert.equal(preview.state, 'ready_completion');
  assert.equal(completionWrites, 0);
  const complete = await advanceAuthorizedPhaseC(handoff, { ...options, complete: completeTracking });
  assert.equal(complete.state, 'complete');
  assert.equal(completionWrites, 1);
  const summary = productionCycleMetrics(new Set([sku]), [complete], new Map([[sku, handoff]]), new Map([[sku, handoff]]));
  assert.equal(summary.productsExported, 0);
  assert.equal(summary.productsVerifiedCompleteInShopify, 1);
  assert.deepEqual(summary.verifiedProducts, [{ productSku: sku, productGid,
    productUrl: `https://${shop.domain}/admin/products/1234` }]);
});

test('direct Shopify finalization verifies again before completing in the same cycle without legacy SKU processing', async () => {
  const { policy, journal } = fixture();
  journal.skuHandoff = { assignment: { productId: 'gid://shopify/Product/1234' } } as NonNullable<typeof journal.skuHandoff>;
  const calls: string[] = [];
  let verified = false;
  const unused = () => assert.fail('Direct finalization must not call legacy or Mockupify writers');
  const result = await advanceAuthorizedPhaseC(journal, {
    execute: true, policy, clock: () => initialTime, guard() {}, writer: unused, readObservation: unused,
    verifyArtwork: unused, verifyPilot: unused, automaticSku: { verifyAuthority: unused, advance: unused },
    verifyCompletion: async () => {
      calls.push('read');
      return { finalSkuVerified: verified, hextomVerified: false, baseVerified: false, digest: 'final-evidence' };
    },
    directSku: async () => { calls.push('write'); verified = true; },
    complete: async () => { assert.ok(verified); calls.push('sheets'); },
  });
  assert.deepEqual(calls, ['read', 'write', 'read', 'sheets']);
  assert.equal(result.state, 'complete');
  assert.equal(result.verificationDigest, 'final-evidence');
});

test('scheduled direct completion uses the reconciled handoff in the same cycle and recovers only once', async () => {
  const { policy, journal } = fixture();
  const plan = { ...journal.plan, productionRow: { ...journal.plan.productionRow!, continuousCreation: true as const } };
  policy.targets[0]!.planDigest = mockupifyDigest(plan);
  const productGid = 'gid://shopify/Product/1234';
  const pending = { ...journal, plan, batchId: 1, designId: 2, exportId: 3, exportStatus: 'pending' as const,
    claims: { start_export: { state: 'uncertain' } as MockupifyClaim } };
  const handoff = { ...pending, skuHandoff: { assignment: { productId: productGid } } as NonNullable<typeof journal.skuHandoff> };
  const unexpected = () => assert.fail('Unexpected export dispatch or legacy write');
  const calls: string[] = [];
  let shopifyReady = false;
  let finalSkus = false;
  let reconciled = false;
  let now = Date.parse('2026-12-16T15:00:00-06:00');
  const options: Parameters<typeof advanceAuthorizedPhaseC>[1] = {
    execute: true, policy, clock: () => now, guard: () => {}, verifyPilot: unexpected,
    readObservation: unexpected, verifyArtwork: unexpected,
    writer: () => ({ dispatch: unexpected, reconcile: async () => {
      calls.push('reconcile');
      reconciled = shopifyReady;
      return shopifyReady ? handoff : pending;
    } }),
    verifyCompletion: async () => {
      assert.equal(reconciled, true);
      calls.push('read');
      return { baseVerified: false, hextomVerified: false, finalSkuVerified: finalSkus, digest: 'final-evidence' };
    },
    directSku: async () => { calls.push('sku'); finalSkus = true; },
    complete: async () => { assert.ok(finalSkus); calls.push('sheets'); },
  };
  assert.equal((await advanceAuthorizedPhaseC(pending, options)).state, 'pending');
  assert.deepEqual(calls.splice(0), ['reconcile']);
  shopifyReady = true;
  now = Date.parse('2026-12-16T16:13:01-06:00');
  const parked = await advanceAuthorizedPhaseC(pending, options);
  assert.equal(parked.state, 'waiting_dependency');
  assert.equal(parked.productGid, productGid);
  assert.deepEqual(calls.splice(0), ['reconcile']);
  now = Date.parse('2026-12-16T22:00:00-06:00');
  const completed = await advanceAuthorizedPhaseC(handoff, options);
  assert.equal(completed.state, 'complete');
  assert.deepEqual(calls.splice(0), ['read', 'sku', 'read', 'sheets']);
  finalSkus = false;
  const sameCycle = await advanceAuthorizedPhaseC(pending, options);
  assert.equal(sameCycle.state, 'complete');
  assert.equal(sameCycle.productGid, productGid);
  assert.deepEqual(calls, ['reconcile', 'read', 'sku', 'read', 'sheets']);
});


function boundedFixture() {
  const { journal, sku } = fixture();
  const operations: (MockupifyOperation | null)[] = [];
  const steps: PhaseCCreationStep[] = [];
  const remoteId = { create_batch: 'batchId', upload_design: 'designId', start_export: 'exportId' } as const;
  const start = Date.parse('2026-12-18T06:00:00-06:00');
  let time = start;
  let saved = journal as MockupifyJournal;
  const run = (action: (operation: MockupifyOperation | null, guard?: () => void) => ProductionCycleRow) =>
    advanceBoundedPhaseCCreation(saved, {
      readJournal: () => structuredClone(saved), clock: () => time, deadline: start + 600_000, exportMarginMinutes: 60,
      record: step => steps.push(step),
      advance: async (current, guard) => {
        assert.deepEqual(current, saved);
        const { operation } = nextProductionMockupifyOperation(current);
        operations.push(operation);
        time += 1000;
        return action(operation, guard);
      },
    });
  const ack = (operation: MockupifyOperation | null): ProductionCycleRow => {
    assert.ok(operation);
    saved = { ...saved, revision: saved.revision + 1, [remoteId[operation]]: 100 + operations.length,
      claims: { ...saved.claims, [operation]: { state: 'acknowledged' } as MockupifyClaim } };
    return { sku, state: 'advanced', issue: null, operation };
  };
  return { sku, operations, steps, run, ack, time: (value: number) => { time = value; },
    journal: () => saved, save: (value: MockupifyJournal) => { saved = value; } };
}

test('bounded scheduled progression requires a persisted acknowledgment at each step and stops at a single export', async () => {
  const f = boundedFixture();
  const result = await f.run((operation, guard) => {
    guard!();
    return f.ack(operation);
  });
  assert.equal(result.operation, 'start_export');
  assert.deepEqual(f.operations, ['create_batch', 'upload_design', 'start_export']);
  assert.equal(f.journal().exportId, 103);
  assert.deepEqual(f.steps.map(step => [step.operation, step.elapsedMs, step.acknowledged]),
    [['create_batch', 1000, true], ['upload_design', 1000, true], ['start_export', 1000, true]]);
});

test('bounded progression leaves a lost design acknowledgment and later reconciliation on separate invocations', async () => {
  const f = boundedFixture();
  const result = await f.run(operation => {
    if (operation === 'create_batch') return f.ack(operation);
    const journal = f.journal();
    f.save({ ...journal, revision: journal.revision + 1,
      claims: { ...journal.claims, upload_design: { state: 'uncertain' } as MockupifyClaim } });
    return { sku: f.sku, state: 'held', issue: 'PIPELINE_RECONCILE_REQUIRED' };
  });
  assert.equal(result.issue, 'PIPELINE_RECONCILE_REQUIRED');
  assert.deepEqual(f.operations, ['create_batch', 'upload_design']);
  assert.equal(f.steps[1]?.acknowledged, false);
  const reconciled = await f.run((operation, guard) => {
    assert.equal(operation, 'upload_design');
    assert.equal(guard, undefined);
    f.ack(operation);
    return { sku: f.sku, state: 'held', issue: 'PIPELINE_RECONCILE_REQUIRED' };
  });
  assert.equal(reconciled.issue, 'PIPELINE_RECONCILE_REQUIRED');
  assert.equal(f.journal().claims.start_export, undefined);
  assert.deepEqual(f.operations, ['create_batch', 'upload_design', 'upload_design']);
});

test('bounded progression stops on fresh source changes and provider-wide reconciliation', async () => {
  for (const code of ['PRODUCTION_SOURCE_CHANGED', 'MOCKUPIFY_RECONCILIATION_REQUIRED']) {
    const f = boundedFixture();
    await assert.rejects(f.run(operation => {
      if (operation === 'create_batch') return f.ack(operation);
      throw new WorkerError(code, 'Fixture failed an existing fresh provider or source guard.');
    }), { code });
    assert.deepEqual(f.operations, ['create_batch', 'upload_design']);
    assert.equal(f.journal().claims.start_export, undefined);
  }
});

test('bounded progression will not treat a response without a journal update as progress', async () => {
  const f = boundedFixture();
  await assert.rejects(f.run(operation => ({ sku: f.sku, state: 'advanced', issue: null, operation })),
    { code: 'PHASE_C_PROGRESS_CHANGED' });
  assert.deepEqual(f.operations, ['create_batch']);
});

test('bounded progression yields before a new step at deadline or export margin and guards the dispatch boundary', async () => {
  const f = boundedFixture();
  const result = await f.run(operation => {
    f.time(Date.parse('2026-12-18T06:10:00-06:00'));
    return f.ack(operation);
  });
  assert.equal(result.issue, 'PHASE_C_PROGRESSION_BUDGET');
  assert.deepEqual(f.operations, ['create_batch']);
  const afterRead = boundedFixture();
  await assert.rejects(afterRead.run((operation, guard) => {
    afterRead.time(Date.parse('2026-12-18T06:10:00-06:00'));
    guard!();
    return afterRead.ack(operation);
  }), { code: 'PHASE_C_PROGRESSION_BUDGET' });
  assert.deepEqual(afterRead.journal().claims, {});
  const late = boundedFixture();
  late.time(Date.parse('2026-12-18T15:15:00-06:00'));
  // A new invocation near cutoff still has time budget but cannot spend the export safety margin.
  const initial = late.journal();
  await assert.rejects(advanceBoundedPhaseCCreation(initial, {
    readJournal: () => initial, advance: async () => assert.fail('operation must not begin'),
    clock: () => Date.parse('2026-12-18T15:15:00-06:00'), deadline: Date.parse('2026-12-18T15:25:00-06:00'),
    exportMarginMinutes: 60, record: () => assert.fail('no stage ran'),
  }), { code: 'EXPORT_SAFETY_MARGIN' });
});

test('bounded progression preserves a pending export and rejects an unacknowledged prior batch identity', async () => {
  const pending = boundedFixture();
  pending.save({ ...pending.journal(), batchId: 11, designId: 12, exportId: 13, exportStatus: 'pending',
    claims: { start_export: { state: 'acknowledged' } as MockupifyClaim } });
  const status = await pending.run((operation, guard) => {
    assert.equal(operation, null);
    assert.equal(guard, undefined);
    return { sku: pending.sku, state: 'pending', issue: 'EXPORT_AND_SHOPIFY_READBACK_PENDING' };
  });
  assert.equal(status.state, 'pending');
  assert.equal(pending.operations.length, 1);
  const missing = boundedFixture();
  missing.save({ ...missing.journal(), batchId: 11 });
  const held = await missing.run(() => assert.fail('No design upload without the prior durable acknowledgment'));
  assert.equal(held.issue, 'PIPELINE_RECONCILE_REQUIRED');
});

test('scheduled row 543 replay reserves future single-step ticks and resumes only export at 22:00 Central', () => {
  const { journal, sku } = fixture();
  const ack = { state: 'acknowledged' } as MockupifyClaim;
  const batch = { ...journal, batchId: 6251, claims: { create_batch: ack } };
  const design = { ...batch, designId: 70526, claims: { ...batch.claims, upload_design: ack } };
  const ct = (time: string) => Date.parse('2026-12-24T' + time + '-06:00');
  const check = (entry: MockupifyJournal | undefined, time: string, bounded = false) =>
    assertScheduledPreparationWindow(entry, ct(time), 60, bounded);
  check(undefined, '14:29:59');
  for (const [entry, time] of [[undefined, '14:49:11.436'], [journal, '15:00:51.308'],
    [batch, '15:16:00.252'], [design, '15:15:00'], [design, '15:30:04.006']] as const) {
    assert.throws(() => check(entry, time), { code: 'EXPORT_SAFETY_MARGIN', retryAt: ct('22:00:00') });
  }
  check(batch, '14:59:59');
  assert.throws(() => check(batch, '15:00:00'), { code: 'EXPORT_SAFETY_MARGIN' });
  check(design, '15:14:59');
  check(undefined, '14:49:11', true);
  assert.throws(() => check(undefined, '15:15:00', true), { code: 'EXPORT_SAFETY_MARGIN' });
  assert.throws(() => check(design, '16:15:00'), { code: 'MOCKUPIFY_WINDOW' });
  assert.throws(() => assertScheduledPreparationWindow(batch, ct('10:00:00'), undefined, false), { code: 'EXPORT_MARGIN_REQUIRED' });
  for (const current of [batch, design]) {
    check(current, '22:00:00');
    const attempts = new Map([[sku, { at: 1, issue: 'EXPORT_SAFETY_MARGIN' }]]);
    assert.equal(continuousBacklog([current], attempts, { now: ct('22:00:00'), marginMinutes: 60 }).priority, current);
  }
  assert.equal(nextProductionMockupifyOperation(design).operation, 'start_export');
  assert.equal(design.batchId, 6251);
  assert.equal(design.designId, 70526);
  const uncertain = { ...design, claims: { ...design.claims, start_export: { state: 'uncertain' } as MockupifyClaim } };
  check(uncertain, '15:30:00');
  assert.equal(nextProductionMockupifyOperation(uncertain).stage, 'RECONCILE_REMOTE_OPERATION');
});

test('bounded row-local holds can advance, global failures still stop and ranking probes each row once', () => {
  for (const issue of ['PHASE_C_DESCRIPTION_REQUIRED', 'ARTWORK_APPROVED_REVISION_MISMATCH',
    'ARTWORK_UPLOAD_SIZE_LIMIT', 'PHASE_C_TEMPLATE_REVIEW_EXPIRED']) assert.ok(isSkippableAdmissionIssue(issue));
  for (const issue of ['MOCKUPIFY_HTTP_ERROR', 'QUARANTINED_UNSETTLED', 'PIPELINE_RECONCILE_REQUIRED',
    'EXPORT_SAFETY_MARGIN', 'PHASE_C_TEMPLATE_EVIDENCE_INVALID']) assert.equal(isSkippableAdmissionIssue(issue), false);
  const rows = Array.from({ length: 100 }, (_, n) => ({ sourceRow: n + 2, productSku: 'fixture-' + n })) as SupervisedMockupifyPlan['source'][];
  let probes = 0;
  assert.equal(orderStandingCandidates(rows, new Map(), row => { probes++; return row.sourceRow === 101; })[0], rows.at(-1));
  assert.equal(probes, rows.length);
});

test('bounded polling yields both locks, reconciles only the acknowledged ID and finishes SKU and sheets in the ready pass', async () => {
  const { pending, history, options, calls, setJournal } = completionFixture();
  const sku = pending.plan.correlation.productSku;
  const handoff = { ...pending, exportTerminal: true, exportStatus: 'validated_for_binding_review' as const,
    skuHandoff: { assignment: { productId: 'gid://shopify/Product/1234' } } as NonNullable<MockupifyJournal['skuHandoff']> };
  let now = initialTime;
  let owned = false;
  const waits: number[] = [];
  let verified = false;
  options.verifyCompletion = async () => ({ baseVerified: false, hextomVerified: false, finalSkuVerified: verified, digest: 'final' });
  options.directSku = async () => { calls.push('sku'); verified = true; };
  options.writer = () => ({
    dispatch: () => assert.fail('never redispatch'),
    reconcile: async () => {
      calls.push('read');
      if (waits.length < 3) return pending;
      setJournal(handoff);
      return handoff;
    },
  });
  const result = await runScheduledPasses(async (scope, arm) => {
    assert.equal(owned, false);
    owned = true;
    try {
      if (scope) {
        assert.equal(scope.journalDigest, mockupifyDigest(pending));
        assert.equal(scope.exportId, 3);
      }
      const row: ProductionCycleRow = scope ? await advanceAuthorizedPhaseC(pending, options) :
        { sku, state: 'advanced', issue: null, operation: 'start_export' };
      const next = pendingPollScope({ ...row, exportId: 3 }, pending, history, 'policy');
      if (next) arm(next);
      return row.state;
    } finally { owned = false; }
  }, () => now, async ms => { assert.equal(owned, false); waits.push(ms); now += ms; }, () => {});
  assert.equal(result, 'complete');
  assert.deepEqual(waits, [60_000, 60_000, 60_000]);
  assert.deepEqual(calls, ['read', 'read', 'read', 'sku', 'sheets']);
});

test('polling stops on ambiguous evidence, quarantine, rate limits, contention, clock jumps and deadline', async () => {
  const { pending, history } = completionFixture();
  const row = { sku: pending.plan.correlation.productSku, exportId: 3, state: 'pending', issue: 'EXPORT_AND_SHOPIFY_READBACK_PENDING' };
  const poll = (journal: MockupifyJournal) => pendingPollScope(row, journal, history, 'policy');
  const scope = poll(pending)!;
  assert.ok(scope);
  assert.throws(() => poll({ ...pending, claims: { start_export: { ...pending.claims.start_export!, state: 'uncertain' } } }));
  assert.throws(() => pendingPollScope(row, pending, [], 'policy'));
  for (const journal of [{ ...pending, batchId: 6240 }, { ...pending, exportTerminal: true },
    { ...pending, observedProductGids: ['gid://shopify/Product/88'] }, { ...pending, exportId: 4 }]) {
    assert.equal(poll(journal), undefined);
  }
  for (const scenario of ['busy', 'rate', 'late', 'rollback', 'deadline', 'changed', 'cutoff']) {
    let now = scenario === 'cutoff' ? Date.parse('2026-12-24T16:12:50-06:00') : initialTime;
    const delays: number[] = [];
    let passes = 0;
    const run = () => runScheduledPasses(async (current, arm) => {
      passes++;
      if (current && scenario === 'rate') throw new WorkerError('MOCKUPIFY_RATE_LIMITED', 'fixture');
      if (current && scenario === 'busy') return 'busy';
      arm(current && scenario === 'changed' ? { ...scope, exportId: 7 } : scope);
      return 'pending';
    }, () => now, async ms => {
      delays.push(ms);
      now += scenario === 'late' ? 800_000 : scenario === 'rollback' ? -1 : ms;
    }, () => {});
    if (scenario === 'rate' || scenario === 'changed') {
      await assert.rejects(run(), { code: scenario === 'rate' ? 'MOCKUPIFY_RATE_LIMITED' : 'PHASE_C_COMPLETION_EXPORT_CHANGED' });
      assert.equal(passes, 2);
    } else {
      await run();
      if (scenario === 'deadline') {
        assert.ok(delays.length <= 10 && delays.length > 3);
        assert.ok(now - initialTime < 720_000);
        assert.ok(Math.max(...delays) <= 90_000);
        assert.deepEqual(delays.slice(-2), [60_000, 60_000]);
        assert.equal(now - initialTime, 600_000);
      } else assert.equal(passes, scenario === 'busy' ? 2 : 1);
    }
  }
});

test('an exact scheduled poll follows a unique moved assignment and rejects edits or duplicates', async () => {
  const { pending, history } = completionFixture();
  const sku = pending.plan.correlation.productSku;
  const source = { ...pending.plan.source, sourceRow: 40, artworkSku: 'fixture', completion: null };
  const moved = { ...source, sourceRow: 55 };
  const plan = { ...pending.plan, source, sourceEvidence: mockupifyDigest([masterInput, [source]]),
    correlation: { ...pending.plan.correlation, artworkSku: source.artworkSku, spreadsheetId: masterInput.spreadsheetId } };
  const journal = { ...pending, plan, skuHandoff: { assignment: { productSku: sku,
    artworkSku: source.artworkSku, rowNumber: source.sourceRow } } } as MockupifyJournal;
  let now = initialTime;
  const result = await runScheduledPasses(async (scope, arm) => {
    if (!scope) {
      arm(pendingPollScope({ sku, state: 'advanced', issue: null, operation: 'start_export', exportId: 3 },
        { ...pending, plan }, history, 'policy')!);
      return source.sourceRow;
    }
    const allow = spreadsheetCompletionContext(false, scope);
    assert.throws(() => assignedSource([moved], journal, spreadsheetCompletionContext(false, undefined)));
    for (const rows of [[source, moved], [{ ...moved, artworkSku: 'different' }], [{ ...moved, rawColors: 'changed' }],
      [moved, { ...moved, productSku: 'other' }]]) {
      assert.throws(() => assignedSource(rows, journal, allow), { code: 'PIPELINE_SOURCE_CHANGED' });
    }
    return assignedSource([moved], journal, allow).sourceRow;
  }, () => now, async ms => { now += ms; }, () => {});
  assert.equal(result, 55);
});

test('scheduled stdout retains creation timings and acknowledgments through pending and completion polls', async () => {
  const { pending, history } = completionFixture();
  const sku = pending.plan.correlation.productSku;
  const row = { sku, state: 'advanced', issue: null, operation: 'start_export' as const, exportId: 3 };
  const next = pendingPollScope(row, pending, history, 'policy')!;
  const accumulate = scheduledTelemetry();
  const receipt = { sku, productGid: 'gid://shopify/Product/99', completedAt: initialTime };
  const steps = (['admission','create_batch','upload_design','start_export'] as const)
    .map((operation, i) => ({ sku, operation, elapsedMs: i + 1, acknowledged: true }));
  let now = initialTime, n = 0;
  const result = await runScheduledPasses(async (scope, arm) => {
    const finished = ++n === 3;
    if (!finished) arm(next);
    const results = finished ? [{ sku, state: 'complete', issue: null, productGid: receipt.productGid,
      productUrl: 'fixture', shopifyVerified: true, verificationDigest: 'fixture' }] :
      scope ? [{ sku, state: 'pending', issue: null }] : [row];
    const after = new Map([[sku, pending]]);
    const metrics = productionCycleMetrics(new Set(scope ? [sku] : [sku, 'screened']), results, scope ? after : new Map(), after);
    return accumulate({ mode: 'scheduled', results, metrics, throughput: { observedAt: now,
      productiveSteps: scope ? [] : steps, verifiedCompletions: finished ? [receipt, receipt] : [], lockDeferrals: 0 } }, now);
  }, () => now, async ms => { now += ms; }, () => {});
  assert.equal(result.results[0]?.state, 'complete');
  assert.equal(result.metrics.productsEvaluated, 2);
  assert.equal(result.metrics.productsCreatedInMockupify, 1);
  assert.equal(result.metrics.exportsAcknowledged, 1);
  assert.equal(result.metrics.productsAwaitingDependencies, 0);
  assert.equal(result.metrics.productsVerifiedCompleteInShopify, 1);
  assert.deepEqual(result.throughput.productiveSteps, steps);
  assert.deepEqual(result.throughput.verifiedCompletions, [receipt]);
  const busy = accumulate({ mode: 'busy', throughput: { observedAt: now, productiveSteps: [],
    verifiedCompletions: [receipt], lockDeferrals: 1 } }, now);
  assert.equal(busy.throughput.lockDeferrals, 1);
  assert.deepEqual(busy.throughput.productiveSteps, steps);
  assert.deepEqual(busy.throughput.verifiedCompletions, [receipt]);
});

test('retention rejects self-consistent substitute evidence and quarantine collisions', () => {
  const { journal, sku } = fixture();
  for (const id of [20275, 20290, 20291, 20292, 20293, 20294, 20295, 20298, 20299, 20300, 20301]) {
    const productId = 'gid://shopify/Product/100';
    const snapshot = { detail: { id, batch: { id: 101 }, status: 'finished' }, productId,
      correlationId: journal.plan.correlation.correlationId, verificationDigest: 'fixture' };
    const synthetic = { ...journal, batchId: 101, designId: 102, exportId: id, shopifyProductGid: productId,
      trackedCompletion: { completedAt: initialTime, verificationDigest: 'fixture' },
      exportCleanup: { state: 'confirmed', batchId: 101, exportId: id, snapshot, digest: mockupifyDigest(snapshot) } };
    for (const change of [{}, { batchId: 6240 }, { designId: 70493 }, { exportId: 20275 },
      { trackedCompletion: undefined }, { shopifyProductGid: 'gid://shopify/Product/10537620439331' },
      { plan: { ...journal.plan, correlation: { ...journal.plan.correlation, productSku: '3596288524-320' } } },
      { exportCleanup: { ...synthetic.exportCleanup, state: 'pending' } }]) {
      assert.equal(completedArchive({ ...synthetic, ...change } as unknown as MockupifyJournal, id), undefined);
    }
    assert.equal(journal.plan.correlation.productSku, sku);
  }
});

test('continuous selection requires a new independent receipt and stops on replay or cutoff', async () => {
  const now = Date.parse('2026-12-26T15:00:00-06:00');
  let n = 0;
  assert.equal(await drainVerifiedQueue(done => {
    done(String(Math.min(++n, 8)));
    return Promise.resolve(n);
  }, () => now), 9);
  let clock = now;
  assert.equal(await drainVerifiedQueue(done => {
    done(String(++n));
    clock = Date.parse('2026-12-26T16:15:00-06:00');
    return Promise.resolve(n);
  }, () => clock), 10);
  assert.ok(isSkippableAdmissionIssue('ARTWORK_LEGACY_UNAVAILABLE'));
});

test('bounded polling rejects group substitution even when export and child match', async () => {
  let now = Date.parse('2026-01-02T15:00:00Z');
  await assert.rejects(runScheduledPasses(async (prior, arm) => {
    arm({ sku: 'fixture', correlationId: 'parent', exportId: 1, policyDigest: 'policy',
      groupId: prior ? 'other' : 'parent', journalDigest: 'journal' });
  }, () => now, async ms => { now += ms; }, () => {}), { code: 'PHASE_C_COMPLETION_EXPORT_CHANGED' });
});

test('later pending group does not erase an earlier durable completion or count it twice', () => {
  const accumulate = scheduledTelemetry();
  const receipt = { sku: 'test', productGid: 'gid://shopify/Product/99', completedAt: initialTime };
  const pass = (verifiedCompletions: typeof receipt[]) => accumulate({ mode: 'shared_artwork', outcome: 'ZERO_SHOPIFY_COMPLETIONS',
    throughput: { observedAt: initialTime, verifiedCompletions, productiveSteps: [], lockDeferrals: 0 } }, initialTime);
  assert.equal(pass([]).outcome, 'ZERO_SHOPIFY_COMPLETIONS');
  pass([receipt, receipt]);
  const result = pass([]);
  assert.equal(result.outcome, 'SHOPIFY_COMPLETION_VERIFIED');
  assert.deepEqual(result.throughput.verifiedCompletions, [receipt]);
});

test('group readback starts promptly and backs off within the same bounded polling budget', async () => {
  let now = initialTime;
  const waits: number[] = [];
  await runScheduledPasses(async (_, arm) => {
    arm({ groupId: 'group', sku: 'test', exportId: 1, correlationId: 'group', policyDigest: 'policy', journalDigest: 'journal' });
  }, () => now, async ms => { waits.push(ms); now += ms; }, () => {});
  assert.deepEqual(waits.slice(0, 3), [15000, 30000, 60000]);
  assert.equal(waits.length, 10);
  assert.ok(now - initialTime < 720000);
});
