import assert from 'node:assert/strict';
import test from 'node:test';
import { decide, initialState, trial } from '../scripts/completion-only-trial-policy.mjs';

const now = slot => Date.parse(trial.start) + slot * 900_000;
const ready = (slot, facts = {}) => ({ slot, now: now(slot), approval: true, workerRevision: trial.workerRevision,
  taskMatches: true, freshPreflight: true, exportMarginMinutes: 60, lock: 'clear', claims: [], activeExportIds: [], ...facts });
const exportClaim = { sku: 'fixture-sku', exportId: 17, state: 'acknowledged', exactJournalBinding: true, terminal: true };

test('provider terminal state keeps the cap occupied until both spreadsheet receipts and final SKUs are present', () => {
  const create = decide(initialState(), ready(0));
  assert.equal(create.action, 'bounded_progression');
  for (const incomplete of [{}, { finalSkus: true }, { finalSkus: true, masterInput: true }]) {
    const drain = decide(create.state, ready(1, { claims: [{ ...exportClaim, ...incomplete }] }));
    assert.equal(drain.action, 'completion_only');
    assert.equal(drain.exportId, 17);
  }
  assert.equal(decide(create.state, ready(1, { claims: [{ ...exportClaim, finalSkus: true, masterInput: true,
    pendingIntegrations: true }] })).action, 'bounded_progression');
});

test('missed and deferred slots are consumed, and 11 AM expires the window', () => {
  const blocked = decide(initialState(), ready(2, { lock: 'busy' }));
  assert.equal(blocked.action, 'defer');
  for (const slot of [0, 1, 2, 4]) assert.equal(decide(blocked.state, ready(slot)).action, 'no_launch');
  const pending = decide(blocked.state, ready(3, { claims: [exportClaim], activeExportIds: [17] }));
  assert.equal(pending.action, 'defer');
});

test('uncertain, recovered-only and wrongly bound claims stop without fallback', () => {
  for (const claim of [{ ...exportClaim, state: 'uncertain' }, { ...exportClaim, state: 'recovered' },
    { ...exportClaim, exactJournalBinding: false }, { ...exportClaim, exportId: 0 }]) {
    const stopped = decide(initialState(), ready(0, { claims: [claim] }));
    assert.equal(stopped.action, 'stop');
    assert.equal(decide(stopped.state, ready(1)).action, 'no_launch');
  }
});

test('missing fresh approval, revision or task mismatch, cap breach and unknown lock stop', () => {
  for (const facts of [{ approval: false }, { freshPreflight: false }, { workerRevision: '' }, { taskMatches: false },
    { exportMarginMinutes: 59 }, { claims: [exportClaim, { ...exportClaim, exportId: 19 }] },
    { activeExportIds: [99] }, { lock: 'unknown' }]) assert.equal(decide(initialState(), ready(0, facts)).action, 'stop');
});
