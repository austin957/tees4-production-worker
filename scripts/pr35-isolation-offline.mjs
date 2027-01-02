// Offline only. No credentials or network.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { strict as assert } from 'node:assert';

function check(payload, domain, shop, product) {
  const require = value => { if (!value) throw Error('hold'); };
  require(/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(domain) && /^[1-9]\d*$/.test(shop) && shop !== '76973965603');
  require(!payload.errors);
  const d = payload.data;
  require(d.shop.id === 'gid://shopify/Shop/' + shop && d.shop.myshopifyDomain === domain);
  const scopes = d.currentAppInstallation.accessScopes.map(x => x.handle).sort();
  require(scopes.length === 2 && scopes[0] === 'read_products' && scopes[1] === 'read_publications');
  function rows(c) {
    require(c.pageInfo.hasNextPage === false && Array.isArray(c.nodes));
    return c.nodes;
  }
  require(rows(d.publications).length === 0);
  const products = rows(d.products);
  if (product === 'empty') {
    require(products.length === 0);
    return 'EMPTY';
  }
  require(/^[1-9]\d*$/.test(product) && products.length === 1);
  const p = products[0];
  require(p.id === 'gid://shopify/Product/' + product && p.publishedAt === null && p.onlineStoreUrl === null);
  require(rows(p.resourcePublicationsV2).length === 0);
  require(['DRAFT','ACTIVE'].includes(p.status));
  return p.status + '_ZERO_OBSERVED';
}

function selfTest() {
  const empty = () => ({nodes:[],pageInfo:{hasNextPage:false}});
  const domain = 'fixture.myshopify.com';
  const d = {shop:{id:'gid://shopify/Shop/1',myshopifyDomain:domain},
    currentAppInstallation:{accessScopes:['read_products','read_publications'].map(handle=>({handle}))},
    publications:empty(),products:empty()};
  const run = (data, id='2') => check({data},domain,'1',id);
  assert.equal(run(d,'empty'),'EMPTY');
  const p = {id:'gid://shopify/Product/2',status:'DRAFT',publishedAt:null,onlineStoreUrl:null,resourcePublicationsV2:empty()};
  d.products.nodes.push(p);
  assert.equal(run(d),'DRAFT_ZERO_OBSERVED');
  p.status = 'ACTIVE';
  assert.equal(run(d),'ACTIVE_ZERO_OBSERVED');
  for (const change of [
    x=>x.shop.id='gid://shopify/Shop/3', x=>x.shop.myshopifyDomain='other.myshopify.com',
    x=>x.currentAppInstallation.accessScopes.push({handle:'write_products'}),
    x=>x.publications.nodes.push({id:'1'}), x=>x.publications.pageInfo.hasNextPage=true,
    x=>x.products.nodes.push(p), x=>x.products.nodes[0].publishedAt='today',
    x=>x.products.nodes[0].resourcePublicationsV2.nodes.push({isPublished:false}),
    x=>x.products.nodes[0].resourcePublicationsV2.pageInfo.hasNextPage=true,
    x=>delete x.products.nodes[0].onlineStoreUrl
  ]) { const copy=structuredClone(d); change(copy); assert.throws(()=>run(copy)); }
  assert.throws(()=>run(d,'3'));
  assert.throws(()=>run(d,'empty'));
  assert.throws(()=>check({data:d,errors:[{}]},domain,'1','2'));
  assert.throws(()=>check({data:{...d,shop:{...d.shop,id:'gid://shopify/Shop/76973965603'}}},domain,'76973965603','2'));
  console.log('3 observations and 14 rejection cases passed');
}

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--self-test') selfTest();
else {
  try {
    const [file,domain,shop,product] = args;
    if (args.length !== 4) throw Error();
    const raw = readFileSync(file);
    console.log(check(JSON.parse(raw.toString('utf8')),domain,shop,product),createHash('sha256').update(raw).digest('hex'));
  } catch { console.error('HOLD: incomplete or conflicting isolation evidence'); process.exitCode=1; }
}
