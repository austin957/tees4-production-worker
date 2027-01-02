// Offline review only. Inputs are independently verified shop-scoped GID sets,
// never inferred from titles, SKUs, tags or the absence of a Worker claim.
import assert from 'node:assert/strict';
export const marker = 'tees4-hextom-legacy-v1';
// Local review keys, not provider IDs. See the schedule inventory in the runbook.
export const tasks = Object.freeze([
  'priceS105_3X', 'priceS105_2X', 'descriptionS105', 'spangle', 'price202ls_4X',
  'sortVariants', 'removeAdjust', 'compareAt', 'price320_5X', 'price320_4X',
  'price320_3X', 'price320_2X', 'price202ls_2X_AND_3X', 'price213_3X', 'price213_2X',
  'price202_5X', 'price202_4X', 'price202_3X', 'price202_2X', 'description320Y',
  'sixChannels', 'description320', 'description202ls', 'description235',
  'description202', 'description213',
]);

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
  assert.equal(input.skuTaskPaused, true, 'SKU task must remain paused');
  const legacy = ids(input.approvedLegacy);
  const worker = ids(input.workerOwned);
  assert(worker.size > 0, 'missing known Worker ownership');
  const marked = ids(input.markerMatches);
  assert.deepEqual(marked, legacy, 'marker must cover exactly the approved roster');
  for (const id of legacy) assert(!worker.has(id), 'Worker ownership conflict');
  assert.deepEqual(Object.keys(input.previews).sort(), [...tasks].sort());
  const seen = new Set();
  return tasks.map(task => {
    const { before, after, complete } = input.previews[task];
    assert.equal(complete, true, 'partial task preview');
    // Canonical hashes supplied by the reviewer cover the same provider task ID,
    // schedule, status, original predicates, variant filters and exact action.
    // Remove only the separately verified new conjunct for the after hash.
    const { originalHash, retainedHash, addedAll } = input.previews[task];
    assert.equal(typeof originalHash, 'string');
    assert.match(originalHash, /^[a-f0-9]{64}$/);
    assert(!seen.has(originalHash), 'duplicate task definition');
    seen.add(originalHash);
    assert.equal(retainedHash, originalHash, 'original rule changed');
    assert.deepEqual(addedAll, [['Tag', 'is', marker]], 'incorrect product filter');
    const original = ids(before);
    for (const id of original) assert(legacy.has(id) || worker.has(id), "unclassified original product");
    const expected = new Set([...original].filter(id => legacy.has(id)));
    assert.deepEqual(ids(after), expected, 'missing legacy or extra product');
    return { task, additionalAllCondition: ['Tag', 'is', marker], eligible: expected.size };
  });
}
