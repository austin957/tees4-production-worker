// Offline 2026-12-30 08:15 Central. Only timings, index size and watermark are historical.
// Cursors, product data and variants are synthetic. No network or production state.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ShopifyReadonlyClient } from '../dist/src/shopify-readonly.js';
import { inspectMockupifyShopifyDuplicates } from '../dist/src/mockupify-export-preflight.js';
import { readApprovedMockupifyConfig } from '../dist/src/mockupify-preparation.js';
import { batchStages } from '../dist/src/batch-stages.js';

const config = { shopId: 'gid://shopify/Shop/9', domain: 'fixture.myshopify.com',
  clientId: 'fixture', clientSecret: 'fixture', version: '2026-10' };
const startedAt = 1798578319703;
const now = () => 1798640129353;
const updatedAt = new Date(startedAt).toISOString();
const index = Array.from({length:4358}, (_, i) => ({id:'gid://shopify/Product/' + (i+1), updatedAt}));
const source = { productSku:'1234567890-TEST', artworkSku:'1234567890', title:'Unique synthetic match',
  garment:'Test', vendor:'Fixture', rawColors:'Black', tags:'fixture' };
const plan = { source, productionRow:{standingPolicyDigest:'fixture'},
  correlation:{...source, mockupifyTemplateId:readApprovedMockupifyConfig().config.mappings[0].templateId},
  review:{shop:{id:config.shopId}, design:{title:source.title}, product:{title:source.title}} };

function reproduce(fault, finalDelta = false, failFull = false) {
  let pages = 0, delta = 0, indexes = 0;
  const details = new Set(), stages = [];
  const client = new ShopifyReadonlyClient(config, async (url, init) => {
    if (String(url).includes('/oauth/access_token')) return Response.json({access_token:'fixture',expires_in:86400});
    const headers = {'X-Shopify-API-Version':config.version};
    const { query, variables } = JSON.parse(init.body);
    if (query.includes('Tees4ReadIdentity')) return Response.json({data:{
      shop:{id:config.shopId,myshopifyDomain:config.domain},
      currentAppInstallation:{accessScopes:[{handle:'read_products'}]}}},{headers});
    assert.match(query,/Tees4ChangedVariantOwners/);
    assert.equal(variables.search,"updated_at:>='2026-12-29T21:05:17.703Z'");
    if (variables.after === null) { delta++; pages = 0; }
    assert.equal(variables.after, pages ? 'cursor-' + pages : null);
    const firstClean = finalDelta && delta === 1;
    const nodes = firstClean ? [] : Array.from({length:100},(_,i)=>({
      id:'gid://shopify/ProductVariant/' + (pages*100+i+1), updatedAt, product:{id:index[0].id}}));
    pages++;
    const pageInfo = {hasNextPage:!firstClean,endCursor:'cursor-' + pages};
    if (pages === 2 && fault === 'repeat') pageInfo.endCursor = 'cursor-1';
    if (pages === 2 && fault === 'missing') delete pageInfo.endCursor;
    if (pages === 2 && fault === 'flag') delete pageInfo.hasNextPage;
    return Response.json({data:{productVariants:{nodes,pageInfo}},extensions:{search:[{warnings:[]}]}},{headers});
  });
  const shopify = {
    verifyShop:()=>client.verifyShop(),
    catalog:async progress=>{ indexes++; progress(44,index.length); return index; },
    changedVariantOwners:client.changedVariantOwners.bind(client),
    variantSkuPrefixOwners:async()=>{assert(finalDelta && delta === 1);return [];},
    product:async id=>{
      details.add(id);
      const last = id === index.at(-1).id;
      return {id,updatedAt,title:last?source.title:'Unrelated',handle:last?'unique-synthetic-match':'other',
        productType:'Other',vendor:'Other',tags:[],options:[],
        variants:last && failFull ? [] : [{id:'gid://shopify/ProductVariant/'+id.split('/').at(-1),sku:null}]};
    },
  };
  const failures = [];
  const stage = batchStages(event => {
    if (event.state === "started") stages.push(event.stage);
    if (event.state === "failed") failures.push([event.stage,event.code,event.timeoutMs]);
  }, name => name === "SHOPIFY_PRODUCT_DETAILS" ? 15 * 60_000 : 180_000);
  const run = ()=>inspectMockupifyShopifyDuplicates(plan,null,shopify,now,stage,undefined,
    {scan:()=>assert.fail('fallback reused cache')},
    {shopify,catalog:{snapshot:()=>({startedAt,index,hits:[]})}});
  return {run,stages,failures,details,stats:()=>({pages,delta,indexes})};
}

for (const [fault,finalDelta] of [['cap',false],['repeat',false],['missing',false],['flag',false],['cap',true]]) {
  test('08:15 incomplete '+(finalDelta?'final':'initial')+' delta '+fault+' requires fresh full duplicate scan',async()=>{
    const f=reproduce(fault,finalDelta);
    const result=await f.run();
    assert.deepEqual(f.stages.slice(0,3),['CANDIDATE_CATALOG_SHOP','CANDIDATE_CATALOG_INITIAL_INDEX','CANDIDATE_CATALOG_VARIANT_CHANGES']);
    assert.deepEqual(f.failures,[["CANDIDATE_CATALOG_VARIANT_CHANGES","SHOPIFY_PAGINATION",180000]]);
    assert.deepEqual(f.stats(),{pages:fault==='cap'?25:2,delta:finalDelta?2:1,indexes:finalDelta?4:3});
    assert.equal(f.details.size,index.length);
    assert.equal(result.coverage.complete,true);
    assert.equal(result.coverage.inspectedProducts,index.length);
    assert.equal(result.coverage.verificationProducts,index.length);
    assert.equal(result.candidateCount,1);
    assert.equal(result.candidates[0].productId,index.at(-1).id);
  });
}
test('08:15 incomplete fallback cannot certify absence',async()=>{
  const f=reproduce('cap',false,true);
  const result=await f.run();
  assert.equal(result.coverage.complete,false);
});
