import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { mockupifyCorrelation } from '../src/mockupify-preparation.js';
import { mockupifyDigest, standingRegistrationScope } from '../src/mockupify-writer-model.js';
import type { MockupifyClaim, SupervisedMockupifyPlan } from '../src/mockupify-writer-model.js';
import { parseAdmissionPolicy } from '../src/production-admission-policy.js';
import { assertFestiveRecovery, assertFestiveRecoveryHold, festiveRecoveryDatabase, festiveRecoverySku,
  festiveRegistrationEvidence, parseFestiveRecovery } from '../src/production-festive-recovery.js';
import { advanceAuthorizedPhaseC } from '../src/production-mockupify-authorized-cycle.js';
import { masterInput } from '../src/sheets.js';
import { Store } from '../src/store.js';
import { review } from './mockupify-writer-fixture.js';

const now = Date.parse('2026-12-10T17:00:00Z');
const shopId = 'gid://shopify/Shop/76973965603';
const shopDomain = '64c645.myshopify.com';
const sourceRow = 245;
const policy = parseAdmissionPolicy({ schemaVersion: 2, enabled: true, shopId, shopDomain, spreadsheetId: masterInput.spreadsheetId,
  owner: 'Fixture owner', evidence: 'Fixture policy', approvedAt: now - 5000, expiresAt: now + 7200_000, maxProducts: 1,
  observation: resolve('fixture-observation.json'), templates: [{ id: 10681, garment: 'Adult Sweatshirt', price: '33.99', metadataDigest: 'a'.repeat(64) }] }, now);
const identity = mockupifyCorrelation(masterInput.spreadsheetId, festiveRecoverySku);
const { correlationId } = identity;
const plan = {
  mode: 'production', source: { sourceRow, productSku: festiveRecoverySku, artworkSku: '7447331645', garment: 'Adult Sweatshirt' },
  correlation: { ...identity, spreadsheetId: masterInput.spreadsheetId, sourceRow, productSku: festiveRecoverySku, mockupifyTemplateId: 10681 },
  review: { ...review, shop: { ...review.shop, id: shopId, domain: shopDomain }, product: { ...review.product,
    variants: Array.from({ length: 18 }, (_, size) => ({ options: { Color: 'Fixture', Size: String(size) }, price: '33.99' })) } },
  artwork: { originalRef: 'drive:11QE5HiFd_Jtw_01gpO-BF6sP7jpf_OeM@revision:fixture' },
  productionRow: { registrationScope: standingRegistrationScope, standingPolicyDigest: policy.digest, mockupAsset: {} },
} as unknown as SupervisedMockupifyPlan;
const planDigest = mockupifyDigest(plan);
const rawApproval = (database: string) => ({ schemaVersion: 1, scope: 'festive_replacement_pilot', productSku: festiveRecoverySku,
  database, planDigest, approvedBy: policy.owner, evidence: 'Fixture separate authorization', approvedAt: now - 2000, expiresAt: now + 4000_000 });

const pause = { shopId, paused: true, noPendingWork: true, noInFlightWork: true, verifiedBy: 'Fixture observer',
  source: 'Fixture Hextom account record', heldSince: now - 4000, verifiedAt: now - 1000, holdUntil: now + 840_000 };

test('Festive recovery needs a separate current owner approval bound to the exact plan, SKU and database', () => {
  const raw = rawApproval('fixture-database');
  const approval = parseFestiveRecovery(raw, policy, raw.database, now);
  assert.doesNotThrow(() => assertFestiveRecovery(approval, plan));
  for (const altered of [{ ...raw, productSku: 'another-product' }, { ...raw, approvedBy: 'other' }, { ...raw, database: 'another-database' }]) {
    assert.throws(() => parseFestiveRecovery(altered, policy, raw.database, now), { code: 'FESTIVE_RECOVERY_AUTHORIZATION' });
  }
  assert.throws(() => parseFestiveRecovery(raw, policy, raw.database, raw.expiresAt), { code: 'INVALID_INPUT' });
  assert.throws(() => assertFestiveRecovery(approval, { ...plan, sourceEvidence: 'changed' }), { code: 'FESTIVE_RECOVERY_PLAN' });
});

test('Festive registration consumes the owner approval exactly once and cannot adopt a preexisting duplicate', t => {
  const root = mkdtempSync(join(tmpdir(), 'tees4-festive-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'worker.sqlite');
  const store = new Store(path);
  try {
    const database = festiveRecoveryDatabase(path);
    const approval = parseFestiveRecovery(rawApproval(database), policy, database, now);
    const duplicate = { ...plan, correlation: { ...plan.correlation, correlationId: 'conflicting-registration' } };
    store.registerMockupifyPlan(duplicate);
    const registration = { scope: 'local_registration_only' as const, planDigest, approvedBy: approval.approvedBy,
      evidence: festiveRegistrationEvidence(approval), at: now };
    assert.throws(() => store.registerMockupifyPlan(plan, now, registration), { code: 'MOCKUPIFY_JOURNAL_CONFLICT' });
    assert.throws(() => assertFestiveRecovery(approval, plan, store.inspectMockupifyJournal('conflicting-registration')),
      { code: 'FESTIVE_RECOVERY_REPLAY' });
  } finally { store.close(); }
});

test('Festive recovers a crashed dispatch from the same durable registration instead of replaying the export', async t => {
  const root = mkdtempSync(join(tmpdir(), 'tees4-festive-crash-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'worker.sqlite');
  let store = new Store(path);
  const database = festiveRecoveryDatabase(path);
  const approval = parseFestiveRecovery(rawApproval(database), policy, database, now);
  const registration = { scope: 'local_registration_only' as const, planDigest, approvedBy: approval.approvedBy,
    evidence: festiveRegistrationEvidence(approval), at: now };
  store.registerMockupifyPlan(plan, now, registration);
  store.registerMockupifyPlan(plan, now + 1, registration);
  const finalized = store.finalizeMockupifyPlan(plan, now + 2, 0, { registeredPlanDigest: planDigest, evidenceDigest: 'fixture',
    by: approval.approvedBy, evidence: 'Fixture independent provider review', observedAt: now });
  store.updateMockupifyJournal({ ...finalized, claims: { start_export: { state: 'dispatching' } as MockupifyClaim } }, { event: 'fixture-crash' });
  store.close();
  store = new Store(path, { existing: true });
  try {
    assert.equal(festiveRecoveryDatabase(path), database);
    const record = store.inspectMockupifyJournal(correlationId);
    assert.equal(assertFestiveRecovery(approval, record.journal.plan, record)?.at, now);
    assert.throws(() => assertFestiveRecovery({ ...approval, evidence: 'different owner authorization' }, record.journal.plan, record),
      { code: 'FESTIVE_RECOVERY_REPLAY' });
    const unexpected = () => assert.fail('Crash recovery attempted a second provider POST');
    let reads = 0;
    const result = await advanceAuthorizedPhaseC(record.journal, {
      execute: true, policy: { ...policy, pilot: { productSku: 'fixture', productGid: 'fixture', exportId: 1 },
        targets: [{ productSku: festiveRecoverySku, planDigest, observation: policy.observation }] }, clock: () => now + 3,
      guard: () => { assertFestiveRecovery(approval, record.journal.plan, record); assertFestiveRecoveryHold(pause, () => now + 3, now); },
      readObservation: unexpected, verifyPilot: unexpected, verifyArtwork: unexpected, verifyCompletion: unexpected,
      writer: () => ({ dispatch: unexpected, async reconcile() { reads++; return record.journal; } }),
    });
    assert.equal(result.issue, 'PIPELINE_RECONCILE_REQUIRED');
    assert.equal(reads, 1);
  } finally { store.close(); }
});

test('Festive rejects unresolved, interrupted, withdrawn or expired Hextom holds', () => {
  assert.doesNotThrow(() => assertFestiveRecoveryHold(pause, () => now, now));
  for (const unsafe of [{ ...pause, noPendingWork: false }, { ...pause, noInFlightWork: false }, { ...pause, paused: false },
    { ...pause, holdUntil: now }, { ...pause, heldSince: now + 1 }]) {
    assert.throws(() => assertFestiveRecoveryHold(unsafe, () => now, now), { code: 'SKU_EXECUTION_HEXTOM_HOLD' });
  }
});
