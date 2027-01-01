import { readFileSync, existsSync, statSync, readdirSync, lstatSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';

const names = ['worker','workerQueue','artworkJournal','sheetCheckpoint','shopifyIdentity'];
const json = file => JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const requireGate = (condition, code) => { if (!condition) throw Error(code); };
function open(file, immutable=false) {
  requireGate(!lstatSync(file).isSymbolicLink() && !existsSync(file+'-journal'), 'SQLITE_PATH_OR_RECOVERY');
  const url = pathToFileURL(file);
  url.searchParams.set('mode','ro');
  if(immutable) url.searchParams.set('immutable','1');
  return new DatabaseSync(url,{readOnly:true,timeout:3000});
}
function inventory(rows) {
  requireGate(Array.isArray(rows) && rows.length === 5 && names.every(name =>
    rows.filter(r => r.name === name && r.file === name+'.sqlite' && /^[a-f0-9]{64}$/i.test(r.sha256) &&
    Number.isSafeInteger(r.bytes) && r.bytes > 0).length === 1),'BACKUP_INVENTORY');
}
export function checkReceipt(rows, proof) {
  inventory(rows);
  requireGate(proof?.restores?.ok === true && proof.restores.restoredFiles === 5 &&
    proof.restores.integrity === 'ok' && proof.restores.destination === 'disposable' &&
    proof.backups?.length === 5 && rows.every(r => proof.backups.some(b =>
      b.name === r.name && b.file === r.file && b.bytes === r.bytes && b.sha256 === r.sha256)), 'RESTORE_PROOF');
}
function backups(dir, files, api) {
  const folder = join(dir,'online');
  requireGate(!existsSync(join(folder,'NOT-VERIFIED.txt')), 'BACKUP_REJECTED');
  const rows = json(join(dir,'verified-receipts.json'));
  inventory(rows);
  const results = [];
  for (const row of rows) {
    const file = join(folder,row.file);
    requireGate(statSync(file).size === row.bytes && !existsSync(file+'-wal') &&
      !existsSync(file+'-shm') && !existsSync(file+'-journal'), 'BACKUP_CHANGED');
    const digest = createHash('sha256').update(readFileSync(file)).digest('hex');
    requireGate(digest === row.sha256.toLowerCase(),'BACKUP_HASH');
    const db = open(file,true);
    try {
      requireGate(db.prepare('PRAGMA integrity_check').get()?.integrity_check === 'ok' &&
        db.prepare('PRAGMA foreign_key_check').all().length === 0,'BACKUP_INTEGRITY');
    } finally { db.close(); }
    results.push({name:row.name,sha256:digest,integrity:'ok'});
  }
  const path = join(dir,'live-preflight.json');
  if (!existsSync(path)) return {status:'NOT VERIFIED',reason:'NO_PAIRED_RESTORE_RECEIPT',results};
  const proof = json(path);
  checkReceipt(rows,proof);
  const at = Date.parse(proof.observed);
  const sources = json(join(dir,'inputs.json'));
  const current = proof.candidate === api.release && proof.rollback === api.rollback &&
    proof.installer === '1E4014341547F66184F4FCA7566E60AFE58C7AE4927AF4395D0D68443C1F641B' &&
    at <= Date.now() && Object.entries(files).every(([key,file]) => sources[key] === file &&
      [file,file+'-wal'].every(p => !existsSync(p) || statSync(p).mtimeMs <= Math.min(...rows.map(r=>statSync(join(folder,r.file)).mtimeMs))));
  return {status:current?'PASS':'NOT VERIFIED',reason:current?'PAIRED_RESTORE':'STALE_OR_OTHER_RELEASE',results};
}

async function observe() {
  requireGate(process.permission && !process.permission.has('fs.write') &&
    !process.permission.has('child') && !process.permission.has('addons'),'READ_ONLY_RUNTIME_REQUIRED');
  const env = process.env;
  const base = join(env.LOCALAPPDATA,'Tees4-Production-Worker');
  const cfg = json(join(base,'phase-c-isolated-discovery','continuous-phase-c-activation.json'));
  const files = {worker:cfg.database,workerQueue:cfg.queueDatabase,artworkJournal:cfg.artworkJournal,
    sheetCheckpoint:cfg.queueDatabase+'.sheet-checkpoint.sqlite',shopifyIdentity:cfg.queueDatabase+'.shopify-identity.sqlite',
    artworkWorker:env.artworkWorker,artworkQueue:env.artworkQueue};
  const api = await import('./candidate-src/scripts/pr35-release-preflight.mjs');
  const out = {};
  async function gate(name, read) {
    try { out[name] = await read(); }
    catch (e) { out[name] = {status:'NOT VERIFIED',reason:/^[A-Z_]{3,50}$/.test(e.message)?e.message:'READ_FAILED'}; }
  }
  await gate('databases',async()=>{
    const result = await api.checkDatabases(files,undefined,undefined,true);
    const groups = result.checks.worker.isolatedGroups;
    const isolated = groups?.length === 1 && groups[0].batch === 6268 && groups[0].children === 2 &&
      groups[0].artwork === '8092475544' && groups[0].id === '459f1958ab4435c55f54df176139f061e5c0eac56de4839c5ce06101722e78df';
    return {status:result.ok && isolated && Object.keys(result.checks).length===7?'PASS':'FAIL',
      quarantine6240:!!result.checks.worker.quarantine,quarantine6268:!!isolated,
      checks:Object.fromEntries(Object.entries(result.checks).map(([k,v])=>[k,{ok:v.ok,integrity:v.integrity,blockers:v.blockers}]))};
  });
  await gate('capacity',()=>{
    const db=open(join(base,'mockupify-account-v1.sqlite'));
    try {
      const active=db.prepare('SELECT count(*) n FROM gates WHERE until_ms>?').get(Date.now()).n;
      const used=db.prepare('SELECT count(*) n FROM requests WHERE at>?').get(Date.now()-3600000).n;
      return {status:!active && used<=880?'PASS':'FAIL',active,used};
    } finally {db.close();}
  });
  const parent=join(base,'durability-backups');
  function newest(file) {
    const entries=readdirSync(parent,{withFileTypes:true}).filter(d=>d.isDirectory() && !d.isSymbolicLink())
      .map(d=>join(parent,d.name)).filter(path=>existsSync(join(path,file)))
      .sort((a,b)=>statSync(join(b,file)).mtimeMs-statSync(join(a,file)).mtimeMs);
    requireGate(entries.length,'MISSING_RECEIPT');
    return entries[0];
  }
  await gate('backups',()=>backups(newest('verified-receipts.json'),files,api));
  await gate('shopify',async()=>{
    const {ShopifyReadonlyClient,shopifyReadConfig}=await import('./candidate-src/dist/src/shopify-readonly.js');
    const config=shopifyReadConfig(env);
    requireGate(config.domain==='64c645.myshopify.com' && config.shopId==='gid://shopify/Shop/76973965603','SHOP_IDENTITY');
    const client=new ShopifyReadonlyClient(config);
    const shop=await client.verifyShop();
    const installation='gid://shopify/AppInstallation/983817847075';
    await client.verifyRecheckGrant(installation,{});
    return {status:'PASS',shop:shop.id,installation,scopes:shop.scopes};
  });
  const workbook='1UxdIY03ICu5t2G0fEo0nor6-giAEF4xdMuNEvYN_JMM';
  async function get(scope,url,fields) {
    const {GoogleAuth}=await import('google-auth-library');
    const auth=new GoogleAuth({keyFilename:env.GOOGLE_APPLICATION_CREDENTIALS,scopes:['https://www.googleapis.com/auth/'+scope]});
    const client=await auth.getClient();
    const res=await client.request({method:'GET',url,params:{fields,supportsAllDrives:scope==='drive.readonly'?true:undefined},retry:false,timeout:20000});
    requireGate(res.status===200,'GOOGLE_READ_FAILED');
    return res.data;
  }
  await gate('drive',async()=>{
    const data=await get('drive.readonly','https://www.googleapis.com/drive/v3/files/'+workbook,'id,trashed');
    requireGate(data.id===workbook && data.trashed===false,'DRIVE_ACCESS');
    return {status:'PASS',file:data.id};
  });
  await gate('workbook',async()=>{
    const lock=api.workbookLock(await get('spreadsheets.readonly','https://sheets.googleapis.com/v4/spreadsheets/'+workbook,
      'spreadsheetId,developerMetadata(metadataId,metadataKey,metadataValue,location,visibility)'));
    return {status:lock.state==='clear' && lock.owner===null?'PASS':'FAIL',metadataId:lock.metadataId,state:lock.state};
  });
  // accountFetch writes a reservation even on GET. Never bypass it with raw requests.
  await gate('provider',()=>{
    const dir=newest('provider.json');
    const file=join(dir,'provider.json');
    const bytes=readFileSync(file);
    const evidence=JSON.parse(bytes.toString('utf8'));
    const hash=createHash('sha256').update(bytes).digest('hex').toUpperCase();
    // A prior diagnostic stdout receipt can precede all backup creation.
    if(existsSync(join(dir,'live-preflight.json'))) {
      const proof=json(join(dir,'live-preflight.json'));
      requireGate(proof.candidate===api.release && proof.installer==='1E4014341547F66184F4FCA7566E60AFE58C7AE4927AF4395D0D68443C1F641B','PROVIDER_BINDING');
      requireGate(proof.providerSha256===hash,'PROVIDER_HASH');
    } else {
      requireGate(existsSync(join(dir,'provider-readback.json')),'PROVIDER_PROOF_MISSING');
      const receipt=json(join(dir,'provider-readback.json'));
      requireGate(receipt.written===true && receipt.coverageComplete===true &&
        receipt.observedAt===evidence.observedAt && receipt.path===file &&
        receipt.sha256===hash.toLowerCase(),'PROVIDER_HASH');
    }
    const checked=api.checkProviderEvidence(evidence,'gid://shopify/Shop/76973965603');
    requireGate(checked.quarantine && evidence.evidence.mockupify.pages>0,'PAGINATION');
    return {status:'PASS',sha256:hash,observedAt:checked.observedAt,pages:evidence.evidence.mockupify.pages,active:checked.activeMockupifyExports,
      claims:checked.unresolvedMockupifyClaims,writes:checked.unsettledShopifyWrites,uploads:checked.unsettledDriveUploads};
  });
  console.log(JSON.stringify(out));
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  observe().catch(()=>{process.exitCode=1;});
}
