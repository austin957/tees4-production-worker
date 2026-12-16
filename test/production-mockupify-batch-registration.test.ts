import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Store } from '../src/store.js';
import { FakeMockupify } from './mockupify-writer-fixture.js';
import type { SupervisedMockupifyPlan } from '../src/mockupify-writer-model.js';

test('general batch registration fails closed in simulation and performs zero provider writes', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const mockupify = new FakeMockupify();
  const writer = mockupify.writer(store, 'simulate');
  const empty = { mode: 'production', productionRow: {
    variation: 'Adult', mockupAsset: { status: 'MOCKUP_ASSET_METHOD_APPROVED' },
  } } as unknown as SupervisedMockupifyPlan;
  await assert.rejects(writer.registerProductionRow(empty, Buffer.from('test')),
    { code: 'PRODUCTION_ROLLOUT_DISABLED' });
  assert.deepEqual(mockupify.posts, []);
});

test('general batch registration fails closed without standing mockup provenance', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const mockupify = new FakeMockupify();
  const writer = mockupify.writer(store, 'simulate');
  await assert.rejects(writer.registerProductionRow({ mode: 'production' } as SupervisedMockupifyPlan, Buffer.alloc(0)),
    { code: 'PRODUCTION_ROLLOUT_DISABLED' });
  assert.deepEqual(mockupify.posts, []);
});
