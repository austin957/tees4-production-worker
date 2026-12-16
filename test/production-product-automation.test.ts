import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planProductCreationAutomation } from '../src/production-product-automation.js';

const safe = {
  scan: { status: 'complete' }, coverage: { complete: true }, discoveryIssue: null,
  registry: 'read', diagnostics: [],
};

function candidate(sku: string) {
  return {
    productSku: sku, artworkSku: '123', status: 'READY_FOR_PHASE_C', queueState: 'AWAITING_EXPORT',
    source: { kind: 'live' }, blockers: [],
    shopify: {
      productId: null, bindingId: null, assessment: 'NO_MATCH_IN_COMPLETE_SCAN',
      potentialDuplicate: false, candidates: [], observations: [],
    },
    claims: { sku: [], mockupify: [] },
  };
}

test('admits only fully verified missing Shopify products to read-only preparation', () => {
  const plan = planProductCreationAutomation({ ...safe, results: [candidate('123-S105')] });
  assert.equal(plan.executionAuthorized, false);
  assert.equal(plan.summary.readyToPrepare, 1);
  assert.equal(plan.items[0]?.decision, 'READY_TO_PREPARE');
});

test('existing Shopify product or completed binding cannot be recreated', () => {
  for (const changed of [
    { shopify: { ...candidate('1').shopify, productId: 'gid://shopify/Product/10467506880803' } },
    { shopify: { ...candidate('1').shopify, bindingId: 'approved-binding' } },
    { status: 'COMPLETED', queueState: 'COMPLETED' },
    { claims: { sku: [], mockupify: [{ correlationId: 'existing-export' }] } },
  ]) {
    const plan = planProductCreationAutomation({ ...safe, results: [{ ...candidate('1'), ...changed }] });
    assert.equal(plan.items[0]?.decision, 'HOLD');
  }
});

test('incomplete Shopify coverage, stale source, and duplicate SKUs fail closed', () => {
  const incomplete = planProductCreationAutomation({ ...safe, coverage: { complete: false }, results: [candidate('1')] });
  assert.equal(incomplete.summary.readyToPrepare, 0);
  const stale = planProductCreationAutomation({ ...safe, results: [
    { ...candidate('1'), source: { kind: 'archived' } },
  ] });
  assert.equal(stale.summary.readyToPrepare, 0);
  const dupes = planProductCreationAutomation({ ...safe, results: [candidate('1'), candidate('1')] });
  assert.equal(dupes.summary.readyToPrepare, 0);
  assert.deepEqual(dupes.items.map(item => item.reason), ['DUPLICATE_PRODUCT_SKU', 'DUPLICATE_PRODUCT_SKU']);
});
