import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {checkReceipt} from '../scripts/live-observer.mjs';

const rows = ['worker','workerQueue','artworkJournal','sheetCheckpoint','shopifyIdentity']
  .map(name=>({name,file:name+'.sqlite',bytes:128,sha256:'a'.repeat(64)}));
const proof={backups:rows,restores:{ok:true,restoredFiles:5,integrity:'ok',destination:'disposable'}};
test('requires all five distinct hash-bound restore receipts',()=>{
  checkReceipt(rows,proof);
  for(const invalid of [rows.slice(1),[rows[1],...rows.slice(1)],...['file','bytes','sha256'].map(field=>
    [{...rows[0],[field]:field==='bytes'?1:field==='file'?'../other':'b'.repeat(64)},...rows.slice(1)])])
    assert.throws(()=>checkReceipt(invalid,proof));
});
test('missing, partial or failed restore is not clearance',()=>{
  for(const invalid of [undefined,{},...Object.entries({ok:false,restoredFiles:4,integrity:'failed',destination:'live'}).map(
    ([key,value])=>({...proof,restores:{...proof.restores,[key]:value}}))]) assert.throws(()=>checkReceipt(rows,invalid));
});
test('observer has no raw Mockupify fetch, backup destination or SQLite mutation path',()=>{
  const src=readFileSync(new URL('../scripts/live-observer.mjs',import.meta.url),'utf8');
  assert.doesNotMatch(src,/\b(?:fetch|accountFetch|writeFileSync|mkdirSync|backup|exec|run|spawn|unlinkSync)\s*\(/);
  assert.equal(src.match(/new DatabaseSync/g).length,1);
  assert.match(src,/new DatabaseSync\(url,\{readOnly:true/);
  assert.deepEqual(src.match(/api\.checkDatabases\([^\n]+/g),['api.checkDatabases(files,undefined,undefined,true);']);
  assert.match(src,/method:'GET'/);
  assert.doesNotMatch(src,/mutation\s|method:'(?:PUT|DELETE|POST|PATCH)'/i);
});
