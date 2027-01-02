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

import {collect,splitChecks} from '../scripts/live-observer.mjs';
test('unavailable reader and failed proof never skip independent gates or leak exception text',async()=>{
  const out={};
  await collect(out,'provider',()=>{throw Error('token=private')});
  await collect(out,'backups',()=>{throw Error('RESTORE_PROOF')});
  await collect(out,'workbook',async()=>({status:'PASS',state:'clear'}));
  await collect(out,'invalid',()=>({status:'OK'}));
  assert.deepEqual(Object.values(out).map(r=>r.status),['NOT VERIFIED','FAIL','PASS','NOT VERIFIED']);
  assert.ok(Object.values(out).every(r=>Number.isFinite(Date.parse(r.at))));
  assert.doesNotMatch(JSON.stringify(out),/private/);
});
test('separate counts distinguish a live lease from missing evidence and clear writes',()=>{
  const worker={blockers:{pipelineLease:0,pipelinePaused:0,jobLeases:0,unsettledWorkbook:0,unsettledShopify:0,unsettledShopifyRecovery:0}};
  const workerQueue={blockers:{discoveryRunning:0,discoveryOwners:0}};
  const checks={worker,artworkWorker:structuredClone(worker),workerQueue,artworkQueue:structuredClone(workerQueue),
    artworkJournal:{blockers:{workbookUploads:0,pendingDrive:0}}};
  assert.ok(Object.values(splitChecks(checks)).every(r=>r.status==='PASS'));
  checks.artworkQueue.blockers.discoveryOwners=1;
  delete checks.worker.blockers.jobLeases;
  delete checks.artworkJournal.blockers.pendingDrive;
  checks.artworkWorker.blockers.unsettledShopifyRecovery=1;
  const out=splitChecks(checks);
  assert.equal(out.leases.status,'FAIL');
  assert.equal(out.leases.reason,'artworkQueue.discoveryOwners');
  assert.equal(out.driveUploads.status,'BLOCKED BY DEPENDENCY');
  assert.equal(out.shopifyWrites.status,'FAIL');
  assert.equal(out.spreadsheetWrites.status,'PASS');
  assert.ok(Object.values(splitChecks()).every(r=>r.status==='BLOCKED BY DEPENDENCY'));
});

import {currentSources} from '../scripts/live-observer.mjs';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
test('backup comparison requires every primary path even if both receipt and inputs omit it',()=>{
  const dir=mkdtempSync(join(tmpdir(),'release-source-'));
  try {
    const files=Object.fromEntries([...rows.map(r=>r.name),'artworkWorker','artworkQueue'].map(k=>[k,join(dir,k)]));
    const cutoff=Date.now()+10000;
    assert.equal(currentSources(files,files,cutoff),false);
    for(const path of Object.values(files)) writeFileSync(path,'fixture');
    assert.equal(currentSources(files,files,cutoff),true);
    assert.equal(currentSources(files,files,0),false);
    delete files.artworkQueue;
    assert.equal(currentSources(files,files,cutoff),false);
  } finally {rmSync(dir,{recursive:true,force:true});}
});

import {createHash} from 'node:crypto';
import {inspectArchive,verifyArchive,unboundProvider} from '../scripts/live-observer.mjs';
test('unchanged primary with zero WAL and shared memory remains held, distinct from hash or length failure',()=>{
  const dir=mkdtempSync(join(tmpdir(),'release-sidecars-'));
  try {
    const file=join(dir,'worker.sqlite');
    const row={name:'worker',bytes:3,sha256:createHash('sha256').update('abc').digest('hex')};
    writeFileSync(file,'abc');
    assert.equal(inspectArchive(file,row).reason,undefined);
    assert.equal(verifyArchive(file,row,()=>writeFileSync(file,'xyz')).reason,'BACKUP_HASH');
    writeFileSync(file,'abc');
    assert.equal(verifyArchive(file,row,()=>writeFileSync(file+'-wal','')).reason,'BACKUP_SIDECARS');
    assert.equal(verifyArchive(file,row,()=>assert.fail('sidecar present')).reason,'BACKUP_SIDECARS');
    writeFileSync(file+'-shm',Buffer.alloc(32768));
    const actual=inspectArchive(file,row);
    assert.equal(actual.reason,'BACKUP_SIDECARS');
    assert.equal(actual.sha256,row.sha256);
    assert.deepEqual(actual.sidecars,[{suffix:'-wal',bytes:0},{suffix:'-shm',bytes:32768}]);
    writeFileSync(file,'xyz');
    assert.equal(inspectArchive(file,row).reason,'BACKUP_HASH');
    writeFileSync(file,'x');
    assert.equal(inspectArchive(file,row).reason,'BACKUP_SIZE');
  }finally{rmSync(dir,{recursive:true,force:true});}
});
test('unbound provider data never passes even when fresh, and reports stale or wrong release independently',()=>{
  const value={observedAt:new Date(0).toISOString(),revision:'old'};
  for(const age of [-1,0,299999,300000]){
    const r=unboundProvider(value,'hash','old',age);
    assert.equal(r.status,'NOT VERIFIED');
    assert.equal(r.timeWithinWindow,age>=0 && age<300000);
  }
  assert.equal(unboundProvider(value,'hash','new',0).revisionMatches,false);
});
