// Offline boundary reproduction. Uses the compiled reader without network or provider credentials.
import assert from 'node:assert/strict';
import test from 'node:test';
import { ShopifyReadonlyClient } from '../dist/src/shopify-readonly.js';
import { scanCandidateIdentity } from '../dist/src/shopify-candidate-catalog.js';
import { withoutBatchStages } from '../dist/src/batch-stages.js';

const config = { shopId: 'gid://shopify/Shop/9', domain: 'fixture.myshopify.com',
  clientId: 'fixture', clientSecret: 'fixture', version: '2026-10' };
const startedAt = 1798472706612;
const updatedAt = new Date(startedAt).toISOString();

function fixture(fault) {
  let pages = 0;
  const client = new ShopifyReadonlyClient(config, async (url, init) => {
    if (String(url).includes('/oauth/access_token')) return Response.json({ access_token: 'fixture', expires_in: 86400 });
    const headers = { 'X-Shopify-API-Version': config.version };
    const { query, variables } = JSON.parse(init.body);
    if (query.includes('Tees4ReadIdentity')) return Response.json({ data: {
      shop: { id: config.shopId, myshopifyDomain: config.domain },
      currentAppInstallation: { accessScopes: [{ handle: 'read_products' }] },
    } }, { headers });
    assert.match(query, /Tees4ChangedVariantOwners/);
    assert.equal(variables.search, "updated_at:>='2026-12-28T15:45:04.612Z'");
    assert.equal(variables.after, pages ? String(pages) : null);
    const nodes = Array.from({ length: 100 }, (_, i) => ({
      id: 'gid://shopify/ProductVariant/' + (100 * pages + i + 1), updatedAt,
      product: { id: 'gid://shopify/Product/11' },
    }));
    pages++;
    const pageInfo = { hasNextPage: pages < 25 || fault === 'cap', endCursor: String(pages) };
    if (pages === 2) {
      if (fault === 'repeat') pageInfo.endCursor = '1';
      if (fault === 'missing') delete pageInfo.endCursor;
      if (fault === 'flag') delete pageInfo.hasNextPage;
      if (fault === 'empty') nodes.length = 0;
      if (fault === 'duplicate') nodes[1] = nodes[0];
    }
    return Response.json({ data: { productVariants: { nodes, pageInfo } },
      extensions: { search: [{ warnings: [] }] } }, { headers });
  });
  const projected = () => scanCandidateIdentity({ snapshot: () => ({ startedAt, index: [], hits: [] }) },
    { verifyShop: () => client.verifyShop(), catalog: async () => [],
      changedVariantOwners: client.changedVariantOwners.bind(client),
      variantSkuPrefixOwners: () => assert.fail('partial delta escaped') },
    config.shopId, { keys: [], skuPrefixes: [] }, Date.now, withoutBatchStages, () => assert.fail('partial identity'));
  return { client, projected, pages: () => pages };
}

test('25 full pages with a terminal page are complete and deterministically ordered', async () => {
  const f = fixture('terminal');
  const rows = await f.client.changedVariantOwners(startedAt - 2000);
  assert.equal(f.pages(), 25);
  assert.equal(new Set(rows.map(row => row.variantId)).size, 2500);
  assert.deepEqual(rows, [...rows].sort((a, b) => a.variantId.localeCompare(b.variantId)));
});

for (const fault of ['cap', 'repeat', 'missing', 'flag']) {
  test(fault + ' requires fallback without retaining any partial identity', async () => {
    const f = fixture(fault);
    assert.equal(await f.projected(), undefined);
    assert.equal(f.pages(), fault === 'cap' ? 25 : 2);
  });
}
for (const fault of ['empty', 'duplicate']) {
  test(fault + ' continuation fails closed', async () => {
    const f = fixture(fault);
    await assert.rejects(f.projected(), { code: 'SHOPIFY_RESPONSE' });
    assert.equal(f.pages(), 2);
  });
}
