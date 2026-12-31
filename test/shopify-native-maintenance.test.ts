import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { destinations, maintenanceReadback, maintenanceCutover, nativeRequest, nativeShopify, workerShop } from '../src/shopify-native-maintenance.js';
import { mockupifyDigest } from '../src/mockupify-writer-model.js';
import { maintenanceGarment, type MaintenanceRead } from '../src/group-maintenance.js';

test('template 10683 maps only the exact long sleeve suffix to its distinct maintenance tag', () => {
  assert.equal(maintenanceGarment('1851303686-202LS'), '202ls');
  for (const family of ['202ls', '202', '202Ls', '202LS ', '320Y', '320y', 'S105', '235', '213']) {
    assert.equal(maintenanceGarment('1851303686-' + family), family);
  }
});

const installation = 'gid://shopify/AppInstallation/1';
const now = Date.parse('2026-12-30T16:00:00Z');
const scopes = ['read_products', 'read_publications', 'write_products', 'write_publications'];
const env = {
  TEES4_SHOPIFY_DOMAIN: '64c645.myshopify.com', TEES4_SHOPIFY_SHOP_ID: workerShop,
  TEES4_SHOPIFY_CLIENT_ID: 'fixture', TEES4_SHOPIFY_CLIENT_SECRET: 'fixture-secret',
  TEES4_SHOPIFY_SKU_WRITE_CLIENT_ID: 'fixture', TEES4_SHOPIFY_SKU_WRITE_CLIENT_SECRET: 'fixture-secret',
  TEES4_SHOPIFY_SKU_WRITE_ALLOW_SINGLE_APP: 'true', TEES4_SHOPIFY_SKU_WRITE_INSTALLATION_ID: installation,
};
const product: MaintenanceRead = {
  id: 'gid://shopify/Product/1', title: 'Fixture', vendor: 'Fixture', status: 'ACTIVE', tags: ['adjust','202'],
  descriptionHtml: 'Fixture', updatedAt: '2026-12-30T12:00:00Z', createdAt: '2026-12-30T12:00:00Z',
  handle: 'fixture', productType: 'fixture', publishedAt: null, hasSalesChannelPublication: false,
  publicationIds: [], options: [], variants: [{ id: 'gid://shopify/ProductVariant/1', price: '24.99', sku: 'abc', selectedOptions: [] }],
};
const target = { ...product, publicationIds: [...destinations], hasSalesChannelPublication: true,
  variants: product.variants.map(v => ({ ...v, compareAtPrice: '29.99' })) };
const names = ['Online Store', 'Facebook & Instagram', 'Google & YouTube', 'Inbox', 'Shop', 'Faire: Sell Wholesale','Amazon Channel - CED'];
const connection = (nodes: unknown[]) => ({ nodes, pageInfo: { hasNextPage: false } });
const data = {
  shop: { id: workerShop, currencyCode: 'USD', myshopifyDomain: env.TEES4_SHOPIFY_DOMAIN },
  currentAppInstallation: { id: installation, accessScopes: scopes.map(handle => ({ handle })) },
  publications: connection([...destinations, 'gid://shopify/Publication/294693929251'].map((id,i) => ({ id, name: names[i] }))),
  product: { ...product, resourcePublicationsV2: connection([]),
    variants: connection(target.variants.map(v => ({ ...v, position: 1 }))) },
};

test('fixed requests isolate prices, description, order and exactly six verified destinations', () => {
  assert.deepEqual(nativeRequest('publication', target).variables, { id: product.id, input: destinations.map(publicationId => ({ publicationId })) });
  assert.deepEqual(nativeRequest('order', target).variables, { productId: product.id, positions: [{ id: product.variants[0]!.id, position: 1 }] });
  assert.deepEqual(nativeRequest('prices', target).variables, { productId: product.id, variants: [{id: product.variants[0]!.id, price:'24.99',compareAtPrice:'29.99'}] });
  assert.deepEqual(nativeRequest('description', target).variables, {product:{id:product.id, descriptionHtml:product.descriptionHtml}});
  assert.throws(() => nativeRequest('publication', { ...target, publicationIds: destinations.slice(1) }));
});

test('readback refuses partial, staged, wrong channel, changed shop, variant or installation evidence', () => {
  assert.deepEqual(maintenanceReadback(data, product, installation).variants, target.variants);
  for (const change of [
    { shop: { id: 'other' } }, { publications: connection([]) },
    { publications: { ...data.publications, pageInfo: {hasNextPage:true} } },
    { product: { ...data.product, variants: connection([]) } },
    { product: { ...data.product, resourcePublicationsV2: connection([{isPublished:false,publication:{id:destinations[0]}}]) } },
  ]) assert.throws(() => maintenanceReadback({...data,...change}, product, installation));
  assert.throws(() => maintenanceReadback(data, product, 'other'));
});

test('production adapter authenticates the exact installation on each request and never retries a failed mutation', async () => {
  let mutations = 0;
  let missing = true;
  const fetcher: typeof fetch = async (_url, init) => {
    const body = String(init?.body);
    if (body.includes('client_credentials')) return Response.json({access_token:'fixture',expires_in:3600});
    const query = JSON.parse(body).query;
    const reply = (value: unknown) => Response.json({data:value}, {headers:{'X-Shopify-API-Version':'2026-10'}});
    if (query.includes('Tees4SkuWriteIdentity')) return reply(missing ?
      {...data,currentAppInstallation:{id:installation,accessScopes:scopes.slice(0,3).map(handle=>({handle}))}} : data);
    if (query.includes('MaintenanceRead')) return reply(data);
    mutations++;
    assert.match(query,/publishablePublish/);
    if (mutations === 1) return reply({publishablePublish:{publishable:{id:product.id},userErrors:[]}});
    throw Error('lost response');
  };
  const adapter = nativeShopify(env, installation, () => {}, () => now, fetcher);
  await assert.rejects(adapter.apply('publication', target));
  assert.equal(mutations,0);
  missing = false;
  assert.deepEqual((await adapter.read(product)).variants,target.variants);
  await adapter.apply('publication',target);
  await assert.rejects(adapter.apply('publication',target), /lost response/);
  assert.equal(mutations,2);
  assert.throws(() => nativeShopify({...env,TEES4_SHOPIFY_SKU_WRITE_CLIENT_ID:'changed'},installation,()=>{},()=>now,fetcher));
});

test('cutover defaults off and rechecks exclusive ownership, expiry and pinned bytes at every boundary', t => {
  assert.equal(maintenanceCutover(env,installation,()=>now),undefined);
  const dir = mkdtempSync(join(tmpdir(),'native-cutover-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,'fixture.json');
  const grant={shopId:workerShop,installation,version:1,owner:'TEES4',hextomPaused:true,outstandingJobs:0,
    destinations,approval:'fixture',startsAt:now,endsAt:now+60000,fragments:dir};
  const config={...env,TEES4_NATIVE_CUTOVER_FILE:path,TEES4_NATIVE_CUTOVER_SHA256:mockupifyDigest(grant)};
  writeFileSync(path,JSON.stringify(grant));
  const gate=maintenanceCutover(config,installation,()=>now)!;
  assert.equal(gate.verify(),dir);
  gate.requireNewExport(now);
  for (const at of [NaN, now-1, now+1]) assert.throws(()=>gate.requireNewExport(at));
  assert.throws(()=>maintenanceCutover(config,installation,()=>now+60000));
  writeFileSync(path,JSON.stringify({...grant,hextomPaused:false}));
  assert.throws(()=>gate.verify());
});
