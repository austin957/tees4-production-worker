import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import {assessAncestry as productionPolicy} from '../scripts/portal-ancestry-policy.mjs';

const hash = data => createHash('sha256').update(data).digest('hex').toUpperCase();
const signObject=(key,obj)=>sign(null,Buffer.from(JSON.stringify(obj)),key);
const pins={operatorSid:'synthetic',chain:[2168,736,992,640,4].map((pid,i)=>({
  pid,parent:[736,992,784,4,0][i],name:['svchost','services','wininit','smss','system'][i],
  start:String(i),sha:hash(String(pid))})),targets:[19120,20764,2696].map(pid=>({
  pid,identitySha256:hash(String(pid)),signature:'Valid',ownerSid:'fixture',workerPattern:false}))};
const pinsBytes=Buffer.from(JSON.stringify(pins));
// Change only the private fixture pin in a memory-only copy. No switch exists in the policy.
const source=readFileSync(new URL('../scripts/portal-ancestry-policy.mjs',import.meta.url),'utf8');
const fixture=source.replace(/const pinsHash='[0-9A-F]{64}'/,"const pinsHash='"+hash(pinsBytes)+"'");
const {assessAncestry,fixed}=await import('data:text/javascript;base64,'+Buffer.from(fixture).toString('base64'));
function setup(){
  const roles=['owner','reviewer','audit'];
  const keys=Object.fromEntries(roles.map(role=>[role,generateKeyPairSync('ed25519')]));
  const sample={operator:{name:'PRINTHOST\\austi',sid:'synthetic',computer:'PRINTHOST',session:1,admin:true,
    high:true,integrity:12288,interactive:true,console:'ConsoleHost',version:'5.1',pid:15,
    shell:'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',created:'2027-01-01T12:00:00.000Z'},
    controls:{allChildrenReviewed:true,writerFree:true,processesIdle:true,allOtherChecksPassed:true,packageVerified:true},
    history:{sourceReceipt:'B47A33A5F15C83306D2B7BECBCA7C9A1BC64F60B86BA2BC4414823532BD1167A',
      reason:'WINDOW_START_BEFORE_OLDEST_RECORD',events:[],conflicts:[],query:'NO_MATCHING_EVENTS',oldestRecord:15372718},
    chain:pins.chain.map(c=>({...c,imageSha256:c.sha,signature:'Valid',signer:'fixture',thumbprint:'A'.repeat(40),
      workerPattern:false,identitySha256:c.sha,ownerSid:'S-1-5-18',session:0,executable:'C:\\Windows\\System32\\'+c.name+'.exe'})),
    targets:structuredClone(pins.targets),inventorySha256:hash('inventory')};
  const records=new Map();
  const host={pinsBytes,policySha256:hash(fixture),enforcementCommit:'c'.repeat(40),
    keys:Object.fromEntries(roles.map(r=>[r,keys[r].publicKey])),
    async readLive(){await wait(3);return {...structuredClone(sample),utc:new Date().toISOString()};},
    async approve(request){
      const utc=new Date().toISOString();
      return {utc,signature:signObject(keys[request.role].privateKey,{...request,utc})};
    },
    audit:{async appendOnce(id,record){
      assert(!records.has(id));
      records.set(id,record);
      return signObject(keys.audit.privateKey,{nonce:record.nonce,stage:record.stage,
        sha256:hash(JSON.stringify(record)),permanent:true,independentCopy:true});
    }}};
  host.reviewedChain=structuredClone(sample.chain);
  host.chainSignature=signObject(keys.reviewer.privateKey,{purpose:'PIN_SURVIVING_CHAIN',policy:fixed,
    policySha256:host.policySha256,enforcementCommit:host.enforcementCommit,pinsHash:hash(pinsBytes),
    chainDigest:hash(JSON.stringify(host.reviewedChain))});
  return {host,sample,records};
}
test('production policy cannot accept fixture pins',async()=>{
  await assert.rejects(productionPolicy(setup().host),/UNBOUND_POLICY/);
});
test('two approvals and fresh observations yield only an unverified diagnostic',async()=>{
  const {host,records}=setup();
  const result=await assessAncestry(host);
  assert.equal(result.classification,'OWNER_ACCEPTED_RESIDUAL_RISK');
  assert.equal(result.historicalAncestry,'UNVERIFIED');
  assert.equal(result.installationAuthorized,false);
  const final=records.get(result.nonce+'/CHECKED');
  assert.equal(hash(JSON.stringify(final)),result.receiptSha256);
  assert.equal(final.signatures.length,2);
  assert.equal(final.policyVersion,'TEES4-R2-ANCESTRY-1');
  assert.ok([...records.values()].every(r=>Number.isFinite(Date.parse(r.stageUtc))));
  assert.equal(final.samples.length,4);
  assert.equal(Date.parse(final.expires)-Date.parse(final.started),300000);
  assert.deepEqual([...records.values()].map(r=>r.stage),['OPEN','CONSUMED','CHECKED']);
});
for(const [name,change] of Object.entries({
  'same signer':({host})=>host.keys.owner=host.keys.reviewer,
  'partial history':({sample})=>sample.history.events.push({pid:784}),
  'conflicting evidence':({sample})=>sample.history.conflicts.push(992),
  'audit access denied':({sample})=>sample.history.query='ACCESS_DENIED',
  'wrong operator':({sample})=>sample.operator.sid='changed',
  'non elevated':({sample})=>sample.operator.high=false,
  'missing parent':({sample})=>sample.chain.pop(),
  'changed executable':({sample})=>sample.chain[0].imageSha256=hash('drift'),
  'well formed but wrong signer':({sample})=>sample.chain[1].thumbprint='B'.repeat(40),
  'well formed but wrong command':({sample})=>sample.chain[0].identitySha256=hash('other'),
  'substituted chain pins':({host})=>host.reviewedChain[0].signer='fake',
  'changed owner':({sample})=>sample.targets[2].ownerSid='changed',
  'changed creation':({sample})=>sample.chain[2].start='wrong',
  'competing writer':({sample})=>sample.controls.writerFree=false,
  'missing gate':({sample})=>delete sample.controls.packageVerified,
  'unsigned audit':({host})=>host.audit.appendOnce=async()=>Buffer.alloc(64),
  'missing signature':({host})=>host.approve=async()=>({utc:new Date().toISOString(),signature:Buffer.alloc(64)})
})){
  test('reject '+name,async()=>{const x=setup();change(x);await assert.rejects(assessAncestry(x.host));});
}
test('one-use signature cannot be replayed for another nonce',async()=>{
  const {host}=setup(), approve=host.approve, old=[];
  host.approve=async r=>{const a=await approve(r);old.push(a);return a;};
  await assessAncestry(host);
  host.approve=async()=>old.shift();
  await assert.rejects(assessAncestry(host),/APPROVAL/);
});
test('reject drift after consumption and log abort',async()=>{
  const {host,sample,records}=setup(),append=host.audit.appendOnce;
  host.audit.appendOnce=async(k,r)=>{if(r.stage==='CONSUMED')sample.chain[0].parent=123;return append(k,r);};
  await assert.rejects(assessAncestry(host),/CHAIN_DRIFT/);
  assert.equal([...records.values()].at(-1).stage,'ABORTED');
});
test('no result on loss of permanent storage',async()=>{
  const {host}=setup(),append=host.audit.appendOnce;
  host.audit.appendOnce=async(k,r)=>{if(r.stage==='CHECKED')throw Error('offline');return append(k,r);};
  await assert.rejects(assessAncestry(host),/offline/);
});
test('300 seconds is expired even during signing',async t=>{
  const {host}=setup(),approve=host.approve,now=Date.now;
  host.approve=async r=>{const a=await approve(r);t.mock.method(Date,'now',()=>now()+300000);return a;};
  await assert.rejects(assessAncestry(host),/EXPIRED/);
});
test('reject samples captured before a completed approval',async()=>{
  const {host}=setup(),read=host.readLive,approve=host.approve;
  let old;
  host.approve=async req=>{old=await read();await wait(8);return approve(req);};
  host.readLive=async()=>old??read();
  await assert.rejects(assessAncestry(host),/LIVE_DRIFT/);
});
