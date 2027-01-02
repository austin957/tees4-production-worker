// Policy for one read-only assessment. No CLI, receipt import, deployment or production switch.
// Only a separately reviewed host may supply trusted live readers, signer keys and audit storage.
import {createHash, randomUUID, verify} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {performance} from 'node:perf_hooks';

export const fixed = Object.freeze({
  policyVersion:'TEES4-R2-ANCESTRY-1', classification:'OWNER_ACCEPTED_RESIDUAL_RISK', historicalAncestry:'UNVERIFIED',
  excludedEdges:'640->784,784->992', reason:'Expired Security 4688 records may conceal an unrelated-writer misclassification',
  purpose:'R2_READ_ONLY_ASSESSMENT', host:'PRINTHOST', session:1,
  packet:'DD8AEB392EEC24B67787F7F7EFC4324C412B28CCCA45E2BC9B714070C27E8FAD',
  implementationRecord:'51FF5C7DCFF83854949FFF7B0EE3DBADF113269AE85F6CFEC8FFF0716EB0D07C',
  sourceReceipt:'B47A33A5F15C83306D2B7BECBCA7C9A1BC64F60B86BA2BC4414823532BD1167A',
  packageManifest:'F55E64DD66D0B667EAC95E245257D8B2E6C92421360F16290B30E751FFFC7FF6',
  baseline:'fa6aea85fadfde2ca0120611146911f364ac230a',
  candidate:'d447e96397f29651e9f788e84af9cd4c1c10d72e',
  rollback:'1769d6f2414689cd1a37c7d78278b15190c2e874',
  bootFileTime:'134420166499898872', owner:'Austin Schoen', reviewer:'Emilee Hoehnecker',
  installationAuthorized:false
});
const pinsHash='1624A948BB2715F71E3BD0BB09BBAB55682E747DC920376C140BB41950C86C2A';
const sha = data => createHash('sha256').update(data).digest('hex').toUpperCase();
const digest = obj => sha(JSON.stringify(obj));
const requireThat = (condition, code) => { if(!condition) throw Error(code); };
const hex = value => typeof value==='string' && /^[0-9a-f]{64}$/i.test(value);
const exact = (a,b,code) => requireThat(isDeepStrictEqual(a,b),code);
const ms = utc => {
  const time=Date.parse(utc);
  requireThat(Number.isFinite(time) && new Date(time).toISOString()===utc,'INVALID_UTC');
  return time;
};
function identity(sample,pins,expected){
  const {operator,chain,targets}=sample;
  requireThat(operator.name==='PRINTHOST\\austi' && operator.sid===pins.operatorSid &&
    operator.computer==='PRINTHOST' && operator.session===1 && operator.admin===true &&
    operator.high===true && operator.integrity===12288 && operator.interactive===true &&
    operator.console==='ConsoleHost' && operator.version==='5.1' &&
    operator.shell.toLowerCase()==='c:\\windows\\system32\\windowspowershell\\v1.0\\powershell.exe' &&
    Number.isSafeInteger(operator.pid) && operator.pid>0 && Number.isFinite(Date.parse(operator.created)),'OPERATOR');
  exact(sample.history,{sourceReceipt:fixed.sourceReceipt,reason:'WINDOW_START_BEFORE_OLDEST_RECORD',
    events:[],conflicts:[],query:'NO_MATCHING_EVENTS',oldestRecord:15372718},'HISTORY');
  exact(sample.controls,{allChildrenReviewed:true,writerFree:true,processesIdle:true,
    allOtherChecksPassed:true,packageVerified:true},'CONTROLS');
  exact(chain.map(x=>x.pid),[2168,736,992,640,4],'CHAIN');
  for(const ref of pins.chain){
    const x=chain.find(item=>item.pid===ref.pid);
    requireThat(x.parent===ref.parent && x.start===ref.start && x.name===ref.name,'CHAIN_DRIFT');
    if(ref.pid!==4) requireThat(x.imageSha256===ref.sha && x.signature==='Valid' &&
      x.executable.toLowerCase()==='c:\\windows\\system32\\'+ref.name+'.exe' &&
      x.ownerSid==='S-1-5-18' && x.session===0 && x.signer && /^[a-f0-9]{40}$/i.test(x.thumbprint) &&
      hex(x.identitySha256) && x.workerPattern===false,'CHAIN_IDENTITY');
  }
  exact(chain,expected,'UNREVIEWED_CHAIN');
  exact(targets,pins.targets,'PORTAL_DRIFT');
  requireThat(targets.length===3 && [19120,20764,2696].every(pid=>targets.some(t=>
    t.pid===pid && t.signature==='Valid' && t.workerPattern===false && hex(t.identitySha256))),'TARGETS');
  requireThat(hex(sample.inventorySha256),'INVENTORY');
  return digest({operator,chain,targets,inventorySha256:sample.inventorySha256});
}

// audit.appendOnce must atomically reject duplicate keys across invocations and persist
// independent immutable copies before signing the exact acknowledgement. No file fallback.
export async function assessAncestry(host){
  const {readLive,approve,audit,keys,pinsBytes,enforcementCommit,policySha256}=host;
  requireThat(sha(pinsBytes)===pinsHash && /^[a-f0-9]{40}$/.test(enforcementCommit) &&
    hex(policySha256) && audit?.appendOnce && keys,'UNBOUND_POLICY');
  const pins=JSON.parse(pinsBytes.toString('utf8').replace(/^\uFEFF/,''));
  const roles=['owner','reviewer','audit'];
  const keyIds=roles.map(role=>{
    const key=keys[role];
    requireThat(key.type==='public' && key.asymmetricKeyType==='ed25519','SIGNER');
    return sha(key.export({type:'spki',format:'der'}));
  });
  requireThat(new Set(keyIds).size===3,'INDEPENDENCE');
  // Additional signer/command pins are separate from, and cannot override, the R2 pins.
  const expected=structuredClone(host.reviewedChain);
  const pinRecord={purpose:'PIN_SURVIVING_CHAIN',policy:fixed,policySha256,enforcementCommit,
    pinsHash,chainDigest:digest(expected)};
  requireThat(verify(null,Buffer.from(JSON.stringify(pinRecord)),keys.reviewer,host.chainSignature),'CHAIN_SIGNATURE');
  const nonce=randomUUID();
  const start=Date.now(), tick=performance.now();
  const assertTime=()=>{
    const elapsed=Date.now()-start;
    requireThat(elapsed>=0 && Math.max(elapsed,performance.now()-tick)<300000,'EXPIRED');
  };
  const first=await readLive();
  assertTime();
  const snapshot=identity(first,pins,expected);
  const binding={...fixed,nonce,chainDigest:pinRecord.chainDigest,chainSignature:host.chainSignature.toString('base64'),enforcementCommit,policySha256,signerIds:keyIds,
    operatorSid:pins.operatorSid,identitySha256:snapshot,
    targetDigests:pins.targets.map(t=>({pid:t.pid,sha256:t.identitySha256})),
    controls:structuredClone(first.controls),observedAt:first.utc,started:new Date(start).toISOString(),
    expires:new Date(start+300000).toISOString()};
  requireThat(ms(first.utc)>=start && ms(first.utc)<=Date.now(),'STALE_SAMPLE');
  const signatures=[];
  const samples=[first.utc];
  async function retain(stage){
    const record=structuredClone({...binding,stage,stageUtc:new Date().toISOString(),signatures,samples});
    const receipt={nonce,stage,sha256:digest(record),permanent:true,independentCopy:true};
    const ack=await audit.appendOnce(nonce+'/'+stage,record);
    requireThat(verify(null,Buffer.from(JSON.stringify(receipt)),keys.audit,ack),'AUDIT_UNCONFIRMED');
    return receipt.sha256;
  }
  async function recheck(){
    const requested=Date.now();
    const fresh=await readLive();
    assertTime();
    requireThat(ms(fresh.utc)>=requested && ms(fresh.utc)>ms(samples.at(-1)) && ms(fresh.utc)<=Date.now() &&
      identity(fresh,pins,expected)===snapshot,'LIVE_DRIFT');
    samples.push(fresh.utc);
  }
  // Reserve the nonce before any approval. Failure or interruption can never resume it.
  await retain('OPEN');
  try {
    for(const role of ['reviewer','owner']){
      assertTime();
      const request={binding,role,decision:'APPROVE_ONE_ASSESSMENT',prior:digest(signatures)};
      const requested=Date.now();
      const {utc,signature}=await approve(structuredClone(request));
      assertTime();
      requireThat(ms(utc)>=requested && ms(utc)>=ms(samples.at(-1)) && ms(utc)<=Date.now() &&
        verify(null,Buffer.from(JSON.stringify({...request,utc})),keys[role],signature),'APPROVAL');
      signatures.push({role,utc,signature:signature.toString('base64')});
      await recheck();
    }
    await retain('CONSUMED');
    await recheck();
    const receiptSha256=await retain('CHECKED');
    assertTime();
    // Diagnostic result only. Never return an owner receipt or a reusable grant.
    return Object.freeze({classification:fixed.classification,historicalAncestry:'UNVERIFIED',
      nonce,receiptSha256,installationAuthorized:false});
  } catch(error) {
    await retain('ABORTED');
    throw error;
  }
}
