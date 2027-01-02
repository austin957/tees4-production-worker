import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createDatabaseFixtures} from './pr35-preflight-fixture.mjs';

const helper=new URL('../coverage/native-release-d447e96-r2/candidate-src/scripts/pr35-release-preflight.mjs',import.meta.url);
const digest=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
assert.equal(digest(helper),'651a9202a42fcc376822821ade5994e711deb4659f097116bc2d7a8b5cd65728');
const api=await import(helper.href);
const home=fs.mkdtempSync(join(fs.realpathSync.native(tmpdir()),'tees4-d447-offline-'));
try {
  const files=createDatabaseFixtures(home);
  for(const kind of ['worker','workerQueue']){
    const role=kind==='worker'?'artworkWorker':'artworkQueue';
    files[role]=join(home,role+'.sqlite');
    fs.copyFileSync(files[kind],files[role]);
  }
  using source=new DatabaseSync(files.worker);
  source.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; PRAGMA user_version=17');
  const path=join(home,'new');
  const result=await api.checkDatabases(files,path);
  assert.equal(result.ok,true);
  assert.equal(result.checks.worker.userVersion,17);
  assert.equal(Object.keys(result.checks).length,7);
  assert.equal(result.receipts.length,5);
  assert.deepEqual(result.restore,{ok:true,restoredFiles:5,integrity:'ok',destination:'disposable'});
  assert.deepEqual(fs.readdirSync(path).sort(),result.receipts.map(r=>r.file).sort());
  for(const row of result.receipts) assert.equal(digest(join(path,row.file)),row.sha256);
  console.log('PASS seven fixture sources, live WAL visible, five detached hashes and five disposable restores');
  for(const suffix of ['-wal','-shm','-journal']){
    const dir=join(home,'reject'+suffix);
    const sibling=join(dir,'worker.sqlite'+suffix);
    const original=fs.fsyncSync;
    try{
      fs.fsyncSync=fd=>{
        original(fd);
        fs.writeFileSync(sibling,'',{flag:'wx'});
      };
      syncBuiltinESMExports();
      await assert.rejects(api.checkDatabases(files,dir),/BACKUP_SIDECAR_PRESENT/);
      assert(fs.existsSync(join(dir,'NOT-VERIFIED.txt')));
      assert(fs.existsSync(sibling));
      console.log('PASS rejected and retained fixture '+suffix);
    }finally{fs.fsyncSync=original;syncBuiltinESMExports();}
  }
}finally{fs.rmSync(home,{recursive:true,force:true});}
