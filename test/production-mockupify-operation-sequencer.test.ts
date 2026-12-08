import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nextProductionMockupifyOperation } from '../src/production-mockupify-operation-sequencer.js';
import { unclaimedMockupifyJournal } from '../src/mockupify-writer-model.js';
import type { MockupifyClaim, MockupifyOperation, SupervisedMockupifyPlan } from '../src/mockupify-writer-model.js';

const plan = { mode: 'production', productionRow: { mockupAsset: {
  status: 'MOCKUP_ASSET_METHOD_APPROVED',
} } } as unknown as SupervisedMockupifyPlan;
const base = () => unclaimedMockupifyJournal(plan);
function settled(operation: MockupifyOperation): MockupifyClaim {
  return { state: 'acknowledged', request: { operation: 'create_batch', path: '/api/batches/', json: { name: 'test' } },
    requestDigest: 'a'.repeat(64), approval: { operation, digest: 'b'.repeat(64), by: 'test',
      evidence: 'test', expiresAt: Date.now() + 60_000 }, claimedAt: 1, designId: null };
}

test('new products require locally registered Phase C before any remote work', () => {
  const decision = nextProductionMockupifyOperation(null);
  assert.equal(decision.stage, 'REGISTER_BATCH_PLAN');
  assert.equal(decision.executionAuthorized, false);
});

test('batch, upload, export and Shopify verification are ordered without external permission', () => {
  const journal = base();
  assert.equal(nextProductionMockupifyOperation(journal).stage, 'CREATE_ISOLATED_BATCH');
  journal.batchId = 12;
  journal.claims.create_batch = settled('create_batch');
  assert.equal(nextProductionMockupifyOperation(journal).stage, 'UPLOAD_APPROVED_MOCKUP');
  journal.designId = 34;
  journal.claims.upload_design = settled('upload_design');
  assert.equal(nextProductionMockupifyOperation(journal).stage, 'EXPORT_WINDOW_PREFLIGHT');
  journal.exportId = 56;
  journal.claims.start_export = settled('start_export');
  assert.equal(nextProductionMockupifyOperation(journal).stage, 'VERIFY_SHOPIFY_EXPORT');
});

test('uncertain or already-claimed operations require reconciliation and never resend', () => {
  const journal = base();
  journal.claims.create_batch = { ...settled('create_batch'), state: 'uncertain' };
  assert.equal(nextProductionMockupifyOperation(journal).stage, 'RECONCILE_REMOTE_OPERATION');
  assert.equal(nextProductionMockupifyOperation(journal).executionAuthorized, false);
  journal.claims.create_batch.state = 'acknowledged';
  assert.equal(nextProductionMockupifyOperation(journal).stage, 'HOLD');
  journal.batchId = 12;
  journal.claims.upload_design = { ...settled('upload_design'), state: 'dispatching' };
  assert.equal(nextProductionMockupifyOperation(journal).operation, 'upload_design');
  journal.claims.upload_design.state = 'acknowledged';
  assert.equal(nextProductionMockupifyOperation(journal).stage, 'HOLD');
});

test('export holds and incomplete Shopify evidence never lead to duplicate products', () => {
  const journal = base();
  journal.batchId = 12;
  journal.designId = 34;
  journal.exportStatus = 'held';
  assert.equal(nextProductionMockupifyOperation(journal).stage, 'HOLD');
  journal.exportStatus = 'pending';
  journal.publicationObserved = true;
  assert.equal(nextProductionMockupifyOperation(journal).stage, 'HOLD');
});
