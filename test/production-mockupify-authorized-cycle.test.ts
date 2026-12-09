import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import test from 'node:test';
import { advanceAuthorizedPhaseC, parseAuthorizedCyclePolicy } from '../src/production-mockupify-authorized-cycle.js';
import { mockupifyDigest, phaseCRegistrationScope, unclaimedMockupifyJournal } from '../src/mockupify-writer-model.js';
import type { MockupifyClaim, StarsProviderObservation, SupervisedMockupifyPlan } from '../src/mockupify-writer-model.js';
import { WorkerError } from '../src/model.js';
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
  const completed = { ...journal, skuHandoff: {} as NonNullable<typeof journal.skuHandoff> };
  assert.equal((await advanceAuthorizedPhaseC(completed, options)).state, 'ready_completion');
  assert.equal(posts, 1);
});

test('a verified Shopify handoff reaches the automatic SKU writer only under live policy and never declares downstream complete', async () => {
  const { policy, journal } = fixture();
  const handoff = { ...journal, skuHandoff: {} as NonNullable<typeof journal.skuHandoff> };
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
