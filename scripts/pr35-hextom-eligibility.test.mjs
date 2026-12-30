import { test } from 'node:test';
import assert from 'node:assert/strict';
import { marker, tasks, verifyLegacyPreview } from './pr35-hextom-eligibility.mjs';
const [legacy, other, pending, completed, unknown] = [1,2,3,4,5].map(n => 'gid://shopify/Product/' + n);
function fixture() {
  return { shop: 'gid://shopify/Shop/76973965603', complete: true, skuTaskPaused:true,
    approvedLegacy: [legacy, other], markerMatches: [other, legacy], workerOwned: [pending, completed],
    previews: Object.fromEntries(tasks.map((task,i) => [task, { complete: true,
      originalHash:String(i+1).padStart(64,'0'), retainedHash:String(i+1).padStart(64,'0'), addedAll:[['Tag','is',marker]],
      before: [legacy, pending, completed], after: [legacy] }])) };
}
test('preserve only originally eligible opted-in legacy IDs for each task', () => {
  assert.equal(new Set(tasks).size, 26);
  assert.deepEqual(verifyLegacyPreview(fixture()).map(r => r.eligible), Array(26).fill(1));
});
for (const task of tasks) test(task + ' rejects broadened scope, lost legacy and incomplete reads', () => {
  for (const patch of [{retainedHash:'b'.repeat(64)}, {addedAll:[]}, {addedAll:[['Tag','is','adjust']]}]) {
    const changed = fixture();
    Object.assign(changed.previews[task], patch);
    assert.throws(() => verifyLegacyPreview(changed));
  }
  for (const after of [[],[legacy,legacy],[legacy,pending],[legacy,completed],[legacy,unknown],[legacy,other]]) {
    const input = fixture();
    input.previews[task].after = after;
    assert.throws(() => verifyLegacyPreview(input));
  }
  const input = fixture();
  input.previews[task].before.push(unknown);
  assert.throws(() => verifyLegacyPreview(input), /unclassified/);
  input.previews[task].before.pop();
  input.previews[task].complete = false;
  assert.throws(() => verifyLegacyPreview(input));
});
test('reject ambiguous opt-in authority or scope', () => {
  for (const patch of [{ shop:'wrong' }, { complete:false }, { workerOwned:[legacy] }, {workerOwned:[]}, {skuTaskPaused:false},
    { markerMatches:[legacy] }, { markerMatches:[legacy,other,unknown] }, { approvedLegacy:['adjust'] }, { previews:{} }]) {
    assert.throws(() => verifyLegacyPreview({ ...fixture(), ...patch }));
  }
});
