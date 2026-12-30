// Offline review only. Inputs are independently verified shop-scoped GID sets,
// never inferred from titles, SKUs, tags or the absence of a Worker claim.
import assert from 'node:assert/strict';
export const marker = 'tees4-hextom-legacy-v1';
export const tasks = ['description320Y', 'sixChannels', 'removeAdjust'];

function ids(values) {
  assert(Array.isArray(values), 'missing roster');
  for (const id of values) assert(typeof id === 'string' && /^gid:\/\/shopify\/Product\/[1-9]\d*$/.test(id), 'invalid GID');
  const set = new Set(values);
  assert.equal(set.size, values.length, 'duplicate GID');
  return set;
}

// Compare actual Hextom previews, preserving its native case and channel semantics.
// Empty approved sets are allowed only with explicit, complete evidence.
export function verifyLegacyPreview(input) {
  assert.equal(input.shop, 'gid://shopify/Shop/76973965603');
  assert.equal(input.complete, true, 'incomplete inventory');
  const legacy = ids(input.approvedLegacy);
  const worker = ids(input.workerOwned);
  const marked = ids(input.markerMatches);
  assert.deepEqual(marked, legacy, 'marker must cover exactly the approved roster');
  for (const id of legacy) assert(!worker.has(id), 'Worker ownership conflict');
  assert.deepEqual(Object.keys(input.previews).sort(), [...tasks].sort());
  return tasks.map(task => {
    const { before, after, complete } = input.previews[task];
    assert.equal(complete, true, 'partial task preview');
    const original = ids(before);
    for (const id of original) assert(legacy.has(id) || worker.has(id), "unclassified original product");
    const expected = new Set([...original].filter(id => legacy.has(id)));
    assert.deepEqual(ids(after), expected, 'missing legacy or extra product');
    return { task, additionalAllCondition: ['Tag', 'is', marker], eligible: expected.size };
  });
}
