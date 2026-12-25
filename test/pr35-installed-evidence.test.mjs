import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { verifyInventory, verifyReceipt } from '../scripts/pr35-installed-evidence.mjs';
import { settlementDigest } from '../src/pr35-legacy-artwork-settlement.mjs';

const config = name => JSON.parse(readFileSync(new URL('../config/pr35-release/' + name + '.json',import.meta.url)));
test('modified inventory matches only the exact reviewed overlay including inactive artifacts', () => {
  const baseline = config('pr29-rollback-dist').files;
  const pins = config('as-installed-dec25');
  const map = new Map(baseline.map(x => [x.file,x]));
  assert.equal(pins.changes.filter(x => map.has(x.file)).length, 6);
  assert.equal(pins.changes.length, 24);
  for (const x of pins.changes) map.set(x.file,x);
  const actual = [...map.values()].sort((a,b) => a.file.localeCompare(b.file,'en'));
  verifyInventory(baseline, actual);
  assert.throws(() => verifyInventory(baseline, baseline));
  assert.throws(() => verifyInventory(baseline, [...actual,actual[0]]));
  for (const item of actual) {
    assert.throws(() => verifyInventory(baseline, actual.map(x => x === item ? {...x,sha256:'0'.repeat(64)} : x)));
  }
});

test('retention inventory rejects snapshot drift, missing media and quarantined identities', () => {
  const receipt = {detail:{id:1,batch:{id:2}}, media:[{digest:'fixture'}]};
  const expected = {id:1,snapshot:settlementDigest(receipt),media:['fixture']};
  verifyReceipt(receipt,expected);
  assert.throws(() => verifyReceipt({...receipt,other:true},expected));
  assert.throws(() => verifyReceipt(receipt,{...expected,media:[]}));
  for (const [id,batch] of [[20275,2],[1,6240]]) {
    const changed = {...receipt,detail:{id,batch:{id:batch}}};
    assert.throws(() => verifyReceipt(changed,{...expected,id,snapshot:settlementDigest(changed)}));
  }
});
