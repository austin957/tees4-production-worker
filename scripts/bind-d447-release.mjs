// Offline rebinding only. Never edit an existing package or import its provider entry point.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync,lstatSync,mkdirSync,readdirSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';

const repo=fileURLToPath(new URL('../',import.meta.url));
const coverage=join(repo,'coverage');
const source=join(coverage,'native-release-d447e96');
const target=join(coverage,'native-release-d447e96-r2');
const sha=data=>createHash('sha256').update(data).digest('hex').toUpperCase();
const read=(root,name)=>{
  const path=join(root,name);
  assert(lstatSync(path).isFile(),name);
  return readFileSync(path);
};
const text=name=>read(repo,'scripts/'+name).toString('utf8').replaceAll('\r\n','\n');
const original=(name,pin)=>{
  const data=read(source,name);
  assert.equal(sha(data),pin,name);
  return data.toString('utf8');
};
const replace=(data,match,next,count=1)=>{
  assert.equal(data.split(match).length,count+1,match);
  return data.replaceAll(match,next);
};
const previous='1E4014341547F66184F4FCA7566E60AFE58C7AE4927AF4395D0D68443C1F641B';
const helper='E54822D797A1691334AD84A800E4E64C34DD23F181545C0F34B71BC1EF732A8A';
const provider='D32B64E8F312BA10E22F12129B11B1442D99B0736147CFCD18B41D688BE2BB51';
const candidate='d447e96397f29651e9f788e84af9cd4c1c10d72e';
const rollback='1769d6f2414689cd1a37c7d78278b15190c2e874';
const base=original('Install-Maintenance.ps1',previous);
const probe='candidate-src/scripts/pr35-release-preflight.mjs';
const reader='candidate-src/scripts/read-pr35-provider-diagnostic.mjs';
const frozen=original(probe,helper).replaceAll('\r\n','\n');
const corrected=text('pr35-release-preflight.mjs');
const section=(body,start,end)=>{
  const a=body.indexOf(start), b=body.indexOf(end,a);
  assert(a>=0 && b>a);
  return body.slice(a,b);
};
let db=replace(frozen,section(frozen,'function readOnlyDatabase','function databaseIdentity'),
  section(corrected,'function requireStandalone','function databaseIdentity'));
db=replace(db,'const copied = readOnlyDatabase(file);','const copied = readOnlyDatabase(file, true);');
db=replace(db,'} finally { copied.close(); }','} finally { copied.close(); }\n        requireStandalone(file);');
db=replace(db,'const source = ordinaryPath(join(dir, receipt.file), false);',
  'const source = ordinaryPath(join(dir, receipt.file), false);\n      requireStandalone(source);');
db=replace(db,'const database = readOnlyDatabase(restored);','const database = readOnlyDatabase(restored, true);');
db=replace(db,'finally { database.close(); }','finally { database.close(); }\n      requireStandalone(restored);\n      requireStandalone(source);');
assert(db.includes('MAINTENANCE_GRANT_MISMATCH') && db.includes(candidate) && db.includes(rollback));
let limited=replace(original(reader,provider),'  const pages = [];','  const pages = [];\n  let attempts = 0;');
limited=replace(limited,'    const response = await accountFetch(url, options);',
  "    assert(new URL(url).origin === 'https://mockupify.io' && ++attempts <= 2, 'MOCKUPIFY_RESERVATION_SCOPE');\n    const response = await accountFetch(url, options);");
const bind=body=>replace(replace(body,helper,sha(db)),provider,sha(limited));
const installer=bind(base);
const observer=replace(text('live-observer.mjs'),previous,sha(installer),2);
const preflight=replace(replace(bind(text('Invoke-ReleasePreflight.ps1')),previous,sha(installer)),
  sha(text('live-observer.mjs')),sha(observer));
const wrapper=replace(replace(text('Install-Maintenance.v2.ps1'),previous,sha(installer)),
  sha(text('Invoke-ReleasePreflight.ps1')),sha(preflight));
const generated={[probe]:db,[reader]:limited,'Install-Maintenance.ps1':installer,
  'live-observer.mjs':observer,'Invoke-ReleasePreflight.ps1':preflight,'Install-Maintenance.v2.ps1':wrapper};
const payload={...generated};
function include(file,pins=base){
  const bytes=read(source,file);
  assert(pins.includes(sha(bytes)),file);
  payload[file]=bytes;
}
for(const f of ['candidate.zip','rollback.zip','candidate.json','rollback.json','test.ps1','swap.ps1',
  'launchers/production-worker-cycle.mjs','launchers/invoke-production-cycle.ps1','candidate-src/reviewed.json',
  'candidate-src/scripts/production-worker-idle.ps1','candidate-src/scripts/pr35-legacy-artwork-settlement.mjs',
  'candidate-src/src/export-group-inventory.mjs','candidate-src/src/quarantine-6240.mjs','candidate-src/src/pr35-legacy-artwork-settlement.mjs']) include(f);
for(const f of ['portal-owner.ps1','owner-pins.json']) include(f,preflight);
for(const [name,revision,dir] of [['candidate',candidate,'candidate-src/dist'],['rollback',rollback,'rollback-check']]){
  const manifest=JSON.parse(payload[name+'.json'].toString().replace(/^\uFEFF/,''));
  assert.equal(manifest.revision,revision);
  assert.equal(manifest.files.length,215);
  assert.equal(new Set(manifest.files.map(f=>f.file.toLowerCase())).size,215);
  for(const row of manifest.files){
    assert(!row.file.startsWith('/') && !row.file.includes('..') && !row.file.includes(':'));
    const path=dir+'/'+row.file;
    const bytes=read(source,path);
    assert.equal(sha(bytes),row.sha256.toUpperCase(),path);
    payload[path]=bytes;
  }
}
assert(lstatSync(coverage).isDirectory() && lstatSync(source).isDirectory());
const check=process.argv[2]==='--check';
assert(check || process.argv.length===2);
if(!check) mkdirSync(target);
const hashes={};
for(const [name,bytes] of Object.entries(payload)){
  const path=join(target,name);
  if(!check){
    mkdirSync(dirname(path),{recursive:true});
    writeFileSync(path,bytes,{flag:'wx'});
  }
  hashes[name]=sha(bytes);
  assert.equal(sha(read(target,name)),hashes[name],name);
}
const receipt=JSON.stringify({candidate,rollback,hashes},null,2)+'\n';
if(!check) writeFileSync(join(target,'package-sha256.json'),receipt,{flag:'wx'});
assert.equal(read(target,'package-sha256.json').toString(),receipt);
assert.deepEqual(readdirSync(target,{recursive:true}).filter(n=>lstatSync(join(target,n)).isFile()).map(n=>n.replaceAll('\\','/')).sort(),
  [...Object.keys(payload),'package-sha256.json'].sort());
console.log({candidate,rollback,filesEach:215,launchers:2,installer:sha(installer),wrapper:sha(wrapper),probe:sha(db),reader:sha(limited),receipt:sha(receipt)});
