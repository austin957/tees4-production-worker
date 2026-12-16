import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import test from 'node:test';
import { advanceAuthorizedPhaseC, continuousBacklog, parseAuthorizedCyclePolicy, productionCycleMetrics, selectStandingJournal } from '../src/production-mockupify-authorized-cycle.js';
import { mockupifyDigest, phaseCRegistrationScope, standingRegistrationScope, unclaimedMockupifyJournal } from '../src/mockupify-writer-model.js';
import type { MockupifyClaim, MockupifyJournal, StarsProviderObservation, SupervisedMockupifyPlan } from '../src/mockupify-writer-model.js';
import { WorkerError } from '../src/model.js';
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
