import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { readJson } from '../src/config.js';
import { readProductionArtwork, simulatedSheets } from '../src/sheets.js';
import { discoverAdjustProducts, summarizeAdjustProduct } from '../src/shopify-adjust.js';
import { compareShopifyProduct, selectShopifyBinding, shopifyAssignment } from '../src/shopify-comparison.js';
import { identifyShop, shopifyExportReadConfig, shopifyIdentifyConfig, shopifyReadConfig, ShopifyReadonlyClient } from '../src/shopify-readonly.js';
import type { ProductRead } from '../src/shopify-readonly.js';
import { previewShopifySkus } from '../src/shopify-sku-preview.js';

const env = {
  TEES4_SHOPIFY_DOMAIN: 'fixture.myshopify.com',
  TEES4_SHOPIFY_SHOP_ID: 'gid://shopify/Shop/1',
  TEES4_SHOPIFY_CLIENT_ID: 'fixture-id',
  TEES4_SHOPIFY_CLIENT_SECRET: 'fixture-secret',
};
const config = shopifyReadConfig(env);
const id = 'gid://shopify/Product/2';
const identity = {
  shop: { id: config.shopId, myshopifyDomain: config.domain },
  currentAppInstallation: { accessScopes: [{ handle: 'read_products' }] },
};
const exportScopes = ['read_products', 'read_publications'];
const upgradedScopes = ['write_products', ...exportScopes];
const grant = { access_token: 'fixture-token', expires_in: 86_400 };
const variant = (n: number, sku: string | null = '000710', size = 'M', color = 'White') => ({
  id: `gid://shopify/ProductVariant/${n}`, sku,
  selectedOptions: [{ name: 'Size', value: size }, { name: 'Color', value: color }],
});
const product = (nodes: unknown[], endCursor: string | null = null) => ({
  id, title: 'Fixture Product', handle: 'fixture-product', status: 'ACTIVE', vendor: 'Fixture Vendor', productType: 'Tee',
  publishedAt: '2026-10-05T12:00:00Z', tags: [],
  createdAt: '2026-10-03T12:00:00Z', updatedAt: '2026-11-24T12:00:00Z',
  options: [{ id: 'fixture-option', name: 'Color', position: 1, optionValues: [{ name: 'White' }, { name: 'Black' }] }],
  variants: { nodes, pageInfo: { hasNextPage: endCursor !== null, endCursor } },
});

function response(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { 'X-Shopify-API-Version': '2026-10', ...headers } });
}

function mocked(responses: (Response | Error)[], waits: number[] = [], readConfig = config) {
  const calls: Request[] = [];
  let now = 0;
  const fetcher: typeof fetch = async (url, init) => {
    calls.push(new Request(url, init));
    const result = responses.shift();
    assert.ok(result, 'Unexpected Shopify request');
    if (result instanceof Error) throw result;
    return result;
  };
  return { calls, client: new ShopifyReadonlyClient(readConfig, fetcher, async delay => {
    waits.push(delay);
    now += delay;
  }, () => now) };
}

function calculatedCost(requestedQueryCost: number, currentlyAvailable: number, restoreRate = 20, maximumAvailable = 100) {
  return { cost: { requestedQueryCost, throttleStatus: { currentlyAvailable, restoreRate, maximumAvailable } } };
}

test('uses the supported grant and only fixed read queries while retrieving all variant pages', async () => {
  const { calls, client } = mocked([
    response(grant), response({ data: identity }),
    response({ data: { product: product(Array.from({ length: 100 }, (_, n) => variant(n + 1)), 'page-2') } }),
    response({ data: { product: product([variant(101, ''), variant(102, ' 000007 ')]) } }),
  ]);
  const actual = await client.product(id);
  assert.equal(actual.variants.length, 102);
  assert.equal(actual.variants[100]?.sku, '');
  assert.equal(actual.variants[101]?.sku, ' 000007 ');
  assert.equal(actual.publishedAt, '2026-10-05T12:00:00Z');
  assert.deepEqual(actual.options[0]?.values, ['White', 'Black']);
  assert.equal(calls.length, 4);
  for (const call of calls) {
    assert.equal(new URL(call.url).hostname, config.domain);
    assert.equal(call.method, 'POST');
    assert.equal(call.redirect, 'error');
  }
  assert.equal(new URL(calls[0]!.url).pathname, '/admin/oauth/access_token');
  const form = new URLSearchParams(await calls[0]!.text());
  assert.equal(form.get('grant_type'), 'client_credentials');
  assert.equal(form.get('client_secret'), 'fixture-secret');
  for (const call of calls.slice(1)) {
    assert.equal(new URL(call.url).pathname, '/admin/api/2026-10/graphql.json');
    assert.equal(call.headers.get('X-Shopify-Access-Token'), 'fixture-token');
    assert.match((await call.clone().json()).query, /^query Tees4Read/);
  }
  assert.deepEqual((await calls[3]!.json()).variables, { id, first: 100, after: 'page-2' });
});

test('SKU preview reads every Shopify page twice before returning diagnostic rows', async () => {
  const { calls, client } = mocked([
    response(grant), response({ data: identity }),
    ...Array.from({ length: 2 }, () => [
      response({ data: { product: product([variant(1)], 'page-2') } }),
      response({ data: { product: product([variant(2, null)]) } }),
    ]).flat(),
  ]);
  const result = await previewShopifySkus(client, config.shopId, {
    shopId: config.shopId, productId: id, rowNumber: 2, productSku: '000710', artworkSku: '00042',
  });
  assert.equal(result.status, 'DIAGNOSTIC_ONLY');
  assert.deepEqual(result.variants.map(item => item.variantId), [variant(1).id, variant(2).id]);
  const bodies = await Promise.all(calls.slice(2).map(call => call.json()));
  assert.ok(bodies.every(item => /^query Tees4ReadProduct\(/.test(item.query)));
  assert.deepEqual(bodies.map(item => item.variables.after), [null, 'page-2', null, 'page-2']);
});

test('fails closed on auth, scope, identity and version failures', async () => {
  for (const [responses, code] of [
    [[response({ error: 'contains secret' }, 401)], 'SHOPIFY_AUTH'],
    [[response(grant), response({ data: identity }, 403)], 'SHOPIFY_PERMISSION'],
    [[response(grant), response({ data: { ...identity, currentAppInstallation: { accessScopes: [] } } })], 'SHOPIFY_PERMISSION'],
    [[response(grant), response({ data: { ...identity, currentAppInstallation: { accessScopes: [
      { handle: 'read_products' }, { handle: 'write_products' },
    ] } } })], 'SHOPIFY_PERMISSION'],
    [[response(grant), response({ data: { ...identity, shop: { ...identity.shop, id: 'gid://shopify/Shop/99' } } })], 'SHOPIFY_SHOP_MISMATCH'],
    [[response(grant), response({ data: identity }, 200, { 'X-Shopify-API-Version': '2026-07' })], 'SHOPIFY_VERSION'],
  ] as const) {
    const { client, calls } = mocked([...responses]);
    await assert.rejects(client.product(id), { code });
    assert.equal(calls.length, responses.length);
  }
  assert.throws(() => shopifyReadConfig({ ...env, TEES4_SHOPIFY_DOMAIN: 'fixture.myshopify.com.evil.test' }), {
    code: 'INVALID_SHOPIFY_CONFIG',
  });
});

test('distinguishes inaccessible products from permission errors and rejects repeated cursors', async () => {
  const auth = () => [response(grant), response({ data: identity })];
  const absent = mocked([...auth(), response({ data: { product: null } })]);
  await assert.rejects(absent.client.product(id), { code: 'SHOPIFY_PRODUCT_NOT_FOUND' });
  const denied = mocked([...auth(), response({ errors: [{ extensions: { code: 'ACCESS_DENIED' } }] })]);
  await assert.rejects(denied.client.product(id), { code: 'SHOPIFY_PERMISSION' });
  const cursor = mocked([...auth(), response({ data: { product: product([variant(1)], 'again') } }),
    response({ data: { product: product([variant(2)], 'again') } })]);
  await assert.rejects(cursor.client.product(id), { code: 'SHOPIFY_PAGINATION' });
});

test('catalog pagination rejects repeating cursors and duplicate or unordered GIDs', async () => {
  const page = (id: string, hasNextPage: boolean, endCursor: string) => response({ data: { products: {
    nodes: [{ id, updatedAt: '2026-10-03T12:00:00Z' }], pageInfo: { hasNextPage, endCursor },
  } } });
  const second = 'gid://shopify/Product/3';
  const stalled = mocked([response(grant), response({ data: identity }), page(id, true, 'same'), page(second, true, 'same')]);
  await assert.rejects(stalled.client.catalog(), { code: 'SHOPIFY_PAGINATION' });
  const unordered = mocked([response(grant), response({ data: identity }), page(second, true, 'page-2'), page(id, false, 'end')]);
  await assert.rejects(unordered.client.catalog(), { code: 'SHOPIFY_CATALOG_ORDER' });
  const duplicate = mocked([response(grant), response({ data: identity }), page(id, true, 'page-2'), page(id, false, 'end')]);
  await assert.rejects(duplicate.client.catalog(), { code: 'SHOPIFY_CATALOG_ORDER' });
});

test('empty successor pages cannot complete a catalog or variant inventory', async () => {
  const start = response({ data: { products: { nodes: [{ id, updatedAt: '2026-10-03T12:00:00Z' }],
    pageInfo: { hasNextPage: true, endCursor: 'next' } } } });
  const end = response({ data: { products: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } });
  const catalog = mocked([response(grant), response({ data: identity }), start, end]);
  await assert.rejects(catalog.client.catalog(), { code: 'SHOPIFY_PAGINATION' });
  const variants = mocked([response(grant), response({ data: identity }),
    response({ data: { product: product([variant(1)], 'next') } }), response({ data: { product: product([]) } })]);
  await assert.rejects(variants.client.product(id), { code: 'SHOPIFY_PAGINATION' });
});

test('a terminal catalog page at the 25,000-product boundary still fails closed', async () => {
  const pages = Array.from({ length: 250 }, (_, page) => response({ data: { products: {
    nodes: Array.from({ length: 100 }, (_, index) => ({
      id: `gid://shopify/Product/${page * 100 + index + 1}`, updatedAt: '2026-10-03T12:00:00Z',
    })),
    pageInfo: { hasNextPage: page < 249, endCursor: `page-${page + 1}` },
  } } }));
  const { calls, client } = mocked([response(grant), response({ data: identity }), ...pages]);
  let progress: number[] = [];
  await assert.rejects(client.catalog((page, count) => { progress = [page, count]; }), { code: 'SHOPIFY_PAGINATION' });
  assert.deepEqual(progress, [250, 25_000]);
  assert.equal(calls.length, 252);
});

test('honors throttling while retrying the same catalog cursor', async () => {
  const page = (productId: string, hasNextPage: boolean) => response({ data: { products: {
    nodes: [{ id: productId, updatedAt: '2026-10-03T12:00:00Z' }],
    pageInfo: { hasNextPage, endCursor: hasNextPage ? 'next' : null },
  } } });
  const waits: number[] = [];
  const other = 'gid://shopify/Product/3';
  const throttled = response({
    errors: [{ extensions: { code: 'THROTTLED' } }],
    extensions: { cost: { requestedQueryCost: 100, throttleStatus: { currentlyAvailable: 25, restoreRate: 25 } } },
  });
  const { calls, client } = mocked([response(grant), response({ data: identity }), page(id, true),
    response({}, 429, { 'Retry-After': '2' }), throttled, page(other, false)], waits);
  assert.deepEqual((await client.catalog()).map(product => product.id), [id, other]);
  assert.deepEqual(waits, [2000, 3000]);
  for (const call of calls.slice(3)) {
    const body = await call.json();
    assert.match(body.query, /^query Tees4ReadCatalog/);
    assert.deepEqual(body.variables, { first: 100, after: 'next' });
  }
});

test('rejects variant pagination that exceeds the request budget without returning an incomplete product', async () => {
  const pages = Array.from({ length: 250 }, (_, index) =>
    response({ data: { product: product([variant(index + 1)], `page-${index + 1}`) } }));
  const { calls, client } = mocked([response(grant), response({ data: identity }), ...pages]);
  await assert.rejects(client.product(id), { code: 'SHOPIFY_PAGINATION' });
  assert.equal(calls.length, 252);
});

test('honors throttling and retries network interruptions without sending mutations', async () => {
  const waits: number[] = [];
  const { client } = mocked([
    response(grant), response({ data: identity }),
    new Error('Interrupted socket'),
    response({}, 429, { 'Retry-After': '2' }),
    response({ errors: [{ extensions: { code: 'THROTTLED' } }],
      extensions: { cost: { requestedQueryCost: 94, throttleStatus: { currentlyAvailable: 4, restoreRate: 30 } } } }),
    response({ data: { product: product([variant(3)]) } }),
  ], waits);
  assert.equal((await client.product(id)).variants.length, 1);
  assert.deepEqual(waits, [250, 2000, 3000]);
  const longWait = mocked([response(grant), response({ data: identity }), response({}, 429, { 'Retry-After': '90' })], waits);
  await assert.rejects(longWait.client.product(id), { code: 'SHOPIFY_THROTTLED' });
  const offline = mocked(Array.from({ length: 4 }, () => new Error('offline')));
  await assert.rejects(offline.client.verifyShop(), { code: 'SHOPIFY_TRANSIENT' });
});

test('paces concurrent callers from successful Shopify cost reports without spending retries', async () => {
  let now = 0;
  let available = 100;
  let measuredAt = now;
  let active = 0;
  let peak = 0;
  let throttles = 0;
  const starts: number[] = [];
  const fetcher: typeof fetch = async (url, init) => {
    if (String(url).endsWith('/access_token')) return response(grant);
    const query = JSON.parse(String(init?.body)).query as string;
    if (query.includes('Tees4ReadIdentity')) return response({ data: identity });
    starts.push(now);
    available = Math.min(100, available + (now - measuredAt) * 20 / 1000);
    measuredAt = now;
    active += 1;
    peak = Math.max(active, peak);
    await Promise.resolve();
    active -= 1;
    if (available < 80) {
      throttles += 1;
      return response({ errors: [{ extensions: { code: 'THROTTLED' } }], extensions: calculatedCost(80, available) });
    }
    // Shopify refunds the difference between requested and actual query cost.
    available -= 40;
    return response({ data: { product: product([variant(1)]) }, extensions: calculatedCost(80, available) });
  };
  const client = new ShopifyReadonlyClient(config, fetcher, async delay => { now += delay; }, () => now);
  await client.verifyShop();
  await client.product(id);
  const results = await Promise.all(Array.from({ length: 3 }, () => client.product(id)));
  assert.deepEqual(results.map(result => result.variants.length), [1, 1, 1]);
  assert.deepEqual(starts, [0, 1000, 3000, 5000]);
  assert.equal(peak, 1);
  assert.equal(throttles, 0);
});

test('shares HTTP and GraphQL throttle waits and retries the original request before other readers', async () => {
  const second = 'gid://shopify/Product/3';
  const waits: number[] = [];
  const variables: { id: string; after: string | null }[] = [];
  let firstAttempts = 0;
  let now = 0;
  const fetcher: typeof fetch = async (url, init) => {
    if (String(url).endsWith('/access_token')) return response(grant);
    const body = JSON.parse(String(init?.body));
    if (body.query.includes('Tees4ReadIdentity')) return response({ data: identity });
    variables.push(body.variables);
    const productId = body.variables.id as string;
    if (productId === id) {
      firstAttempts += 1;
      if (firstAttempts === 1) return response({}, 429, { 'Retry-After': 'Thu, 01 Jan 1970 00:00:02 GMT' });
      if (firstAttempts <= 5) {
        return response({ errors: [{ extensions: { code: 'THROTTLED' } }], extensions: calculatedCost(80, 20) });
      }
    }
    return response({ data: { product: { ...product([variant(1)]), id: productId } }, extensions: calculatedCost(80, 80) });
  };
  const client = new ShopifyReadonlyClient(config, fetcher, async delay => { waits.push(delay); now += delay; }, () => now);
  await client.verifyShop();
  const results = await Promise.all([client.product(id), client.product(second)]);
  assert.deepEqual(results.map(result => result.id), [id, second]);
  assert.deepEqual(waits, [2000, 3000, 3000, 3000, 4000]);
  assert.deepEqual(variables.map(value => value.id), [...Array<string>(6).fill(id), second]);
  assert.ok(variables.every(value => value.after === null));
});

test('bounds aggregate backoff and cooldown across queued reads and recovers when capacity returns', async () => {
  const waits: number[] = [];
  const { calls, client } = mocked([
    response(grant), response({ data: identity }),
    ...Array.from({ length: 4 }, () => response({}, 429, { 'Retry-After': '25' })),
    response({ data: { product: product([variant(1)]) } }),
  ], waits);
  await client.verifyShop();
  const exhausted = client.product(id);
  const queued = client.product(id);
  await assert.rejects(exhausted, { code: 'SHOPIFY_THROTTLED' });
  assert.equal((await queued).id, id);
  assert.deepEqual(waits, [25_000, 25_000, 25_000, 25_000]);
  assert.equal(calls.length, 7);
});

test('fails within the budget when the reported bucket cannot accumulate the requested cost', async () => {
  for (const cost of [calculatedCost(110, 100), calculatedCost(80, 20, 0)]) {
    const waits: number[] = [];
    const { calls, client } = mocked([
      response(grant), response({ data: identity }),
      response({ errors: [{ extensions: { code: 'THROTTLED' } }], extensions: cost }),
    ], waits);
    await assert.rejects(client.product(id), { code: 'SHOPIFY_THROTTLED' });
    assert.deepEqual(waits, []);
    assert.equal(calls.length, 3);
  }
});

async function assignment() {
  const bindings = readJson('examples/shopify-readonly-bindings.json', 'bindings') as Record<string, unknown>[];
  const fixture = readJson('examples/sheet-input.json', 'sheet fixture') as { artwork: unknown; rows: unknown };
  const artwork = await readProductionArtwork(fixture.artwork, simulatedSheets(fixture.rows));
  const binding = selectShopifyBinding(bindings, config.shopId, 2);
  return { bindings, binding, artwork, assigned: shopifyAssignment(artwork, binding) };
}

test('matches explicit bindings and rejects ambiguous ownership or mismatched physical assignments', async () => {
  const { bindings, binding, artwork } = await assignment();
  assert.throws(() => selectShopifyBinding([...bindings, { ...bindings[0], sourceRow: 9 }], config.shopId, 2), {
    code: 'AMBIGUOUS_SHOPIFY_BINDING',
  });
  assert.throws(() => selectShopifyBinding(bindings, 'gid://shopify/Shop/19', 2), { code: 'SHOPIFY_BINDING_NOT_FOUND' });
  assert.throws(() => shopifyAssignment(artwork, { ...binding, productSku: '710' }), { code: 'SHOPIFY_BINDING_MISMATCH' });
});

test('reports blank, expected and unexpected SKUs, variant ID drift and size/color changes', async () => {
  const { binding, assigned } = await assignment();
  const { client } = mocked([response(grant), response({ data: identity }),
    response({ data: { product: product([
      variant(3, '', 'XL', 'Red'), variant(3, '000710'),
      variant(5, 'original-final-SKU'), { ...variant(6, ' 000710 '), id: null },
    ]) } }),
  ]);
  const report = compareShopifyProduct(await client.product(id), binding, assigned);
  assert.equal(report.status, 'needs_review');
  assert.deepEqual(report.blankVariantIds, [variant(3).id]);
  assert.deepEqual(report.expectedSkuVariantIds, [variant(3).id]);
  assert.deepEqual(report.unexpectedSkus, [{ variantId: variant(5).id, sku: 'original-final-SKU' }, { variantId: null, sku: ' 000710 ' }]);
  assert.deepEqual(report.missingVariantIds, [variant(4).id]);
  assert.deepEqual(report.duplicateVariantIds, [variant(3).id]);
  assert.deepEqual(report.unboundVariantIds, [variant(5).id]);
  assert.equal(report.variantsWithoutId, 1);
  assert.deepEqual(report.optionMismatches.map(value => value.option), ['size', 'color']);
  assert.deepEqual(report.colorDifferences, { missing: ['Black'], unexpected: ['Red'] });
  assert.deepEqual(report.proposedAssignments, []);
  assert.deepEqual(report.publication, { productStatus: 'ACTIVE', onlineStorePublishedAt: '2026-10-05T12:00:00Z' });
});

test('previews assignments only for verified blank variants and preserves final values', async () => {
  const { binding, assigned } = await assignment();
  const { client } = mocked([response(grant), response({ data: identity }), response({ data: {
    product: product([variant(3, null), variant(4, '000710', 'L', 'Black')]),
  } })]);
  const actual: ProductRead = await client.product(id);
  const preview = compareShopifyProduct(actual, binding, assigned);
  assert.deepEqual(preview.proposedAssignments, [{ variantId: variant(3).id, sku: '000710' }]);
  assert.equal(preview.status, 'sku_assignment_required');
  actual.variants[1]!.sku = 'Hextom-style-value';
  const protectedReport = compareShopifyProduct(actual, binding, assigned);
  assert.equal(protectedReport.product.variants[1]?.sku, 'Hextom-style-value');
  assert.deepEqual(protectedReport.proposedAssignments, []);
});

test('all Shopify CLI paths stay read-only during the protected window', t => {
  const directory = mkdtempSync(join(tmpdir(), 'tees4-shopify-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const preload = join(directory, 'mock.mjs');
  const database = join(directory, 'should-not-exist.sqlite');
  const fixture = product([variant(3, null), variant(4, '000710', 'L', 'Black')]);
  fixture.options.push({ id: 'fixture-size', name: 'Size', position: 2, optionValues: [{ name: 'M' }, { name: 'L' }] });
  writeFileSync(preload, `
    Date.now = () => Date.parse('2026-11-24T00:00:00Z');
    globalThis.fetch = async (input, init) => {
      const url = new URL(input);
      if (url.hostname !== 'fixture.myshopify.com' || init.redirect !== 'error') throw new Error('Unexpected host');
      if (url.pathname === '/admin/oauth/access_token') return Response.json(${JSON.stringify(grant)});
      const payload = JSON.parse(init.body);
      if (url.pathname !== '/admin/api/2026-10/graphql.json' || !/^query Tees4Read/.test(payload.query)) {
        throw new Error('Unexpected Shopify operation');
      }
      const installation = { accessScopes: JSON.parse(process.env.FIXTURE_SHOPIFY_SCOPES).map(handle => ({ handle })) };
      const data = payload.query.includes('Tees4ReadIdentity') ?
        { shop: ${JSON.stringify(identity.shop)}, currentAppInstallation: installation } :
        payload.query.includes('Tees4ReadAdjustCandidates') ?
        { products: { nodes: [], pageInfo: { hasNextPage: false } } } :
        { product: ${JSON.stringify(fixture)} };
      return Response.json({ data }, { headers: { 'X-Shopify-API-Version': '2026-10' } });
    };`);
  const cli = (shopId: string, args: string[], scopes = ['read_products']) => spawnSync(process.execPath, [
      '--disable-warning=ExperimentalWarning', '--import', pathToFileURL(preload).href, 'dist/src/cli.js', ...args,
    ], { encoding: 'utf8', env: {
      ...process.env, ...env, TEES4_SHOPIFY_SHOP_ID: shopId, TEES4_DATABASE: database,
      TEES4_SHOPIFY_SKU_WRITE_ALLOW_SINGLE_APP: 'true',
      TEES4_SHOPIFY_SKU_WRITE_CLIENT_ID: env.TEES4_SHOPIFY_CLIENT_ID,
      TEES4_SHOPIFY_SKU_WRITE_CLIENT_SECRET: env.TEES4_SHOPIFY_CLIENT_SECRET,
      TEES4_SHOPIFY_SKU_WRITE_INSTALLATION_ID: 'gid://shopify/AppInstallation/1',
      FIXTURE_SHOPIFY_SCOPES: JSON.stringify(scopes),
    } });
  const runWithScopes = (scopes: string[], ...args: string[]) => {
    const result = cli(config.shopId, args, scopes);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const run = (...args: string[]) => runWithScopes(['read_products'], ...args);
  for (const scopes of [exportScopes, upgradedScopes, [...upgradedScopes, 'write_publications']]) {
    const auth = cli(config.shopId, ['shopify-auth'], scopes);
    assert.equal(auth.status, 0, auth.stderr);
    assert.deepEqual(JSON.parse(auth.stdout), {
      id: config.shopId, domain: config.domain, apiVersion: config.version, scopes,
    });
    assert.doesNotMatch(auth.stdout, /fixture-secret|fixture-token/);
  }
  for (const scopes of [['read_products'], [...exportScopes].reverse(), upgradedScopes]) {
    assert.equal(runWithScopes(scopes, 'shopify-product', id).id, id);
    assert.equal(runWithScopes(scopes, 'shopify-variants', id).variants.length, 2);
    const reconciliation = runWithScopes(scopes, 'shopify-reconcile', id, '--product-sku', '000710', '--artwork-sku', '00042',
      '--evidence-ref', 'observed-sku-only', '--row', '2', '--sheet-fixture', 'examples/reconciliation-sheet-fixture.json');
    assert.equal(reconciliation.status, 'CANDIDATE');
    assert.equal(reconciliation.masterInput.authoritative, false);
    assert.equal(reconciliation.proposedBinding, null);
  }
  for (const scopes of [['read_publications'], ['read_products', 'write_products'], [...exportScopes, 'read_inventory'],
    [...exportScopes, 'read_publications']]) {
    const denied = cli(config.shopId, ['shopify-product', id], scopes);
    assert.equal(denied.status, 1);
    assert.match(denied.stderr, /SHOPIFY_PERMISSION/);
  }
  assert.equal(run('shopify-adjust').count, 0);
  const matching = run('shopify-match', '--sheet-fixture', 'examples/matching-sheet-fixture.json');
  assert.equal(matching.status, 'CANDIDATE_REPORT');
  assert.equal(matching.masterInput.authoritative, false);
  assert.equal(matching.discoveredCount, 0);
  assert.equal(run('shopify-adjust', id).hasAdjustTag, false);
  assert.equal(run('shopify-hextom-verify', id).status, 'NEEDS_RECONCILIATION');
  assert.equal(run('shopify-hextom-verify', id, '--verified-base-sku', '000710').status, 'MANUAL_REVIEW');
  const stage = run('shopify-production-audit', id, '--candidate-base-sku', '000710');
  assert.equal(stage.status, 'NEEDS_RECONCILIATION');
  assert.equal(stage.source.verifiedBaseSku, null);
  assert.equal(stage.skuCounts.INITIAL, 1);
  assert.equal(stage.variantFindings.length, 1);
  assert.equal(stage.variantFindings[0].status, 'MISSING_SKU');
  const preview = run('shopify-sku-preview', id, '--shop-id', config.shopId, '--row', '2', '--product-sku', '000710',
    '--artwork-sku', '00042', '--diagnostic');
  assert.equal(preview.status, 'DIAGNOSTIC_ONLY');
  assert.equal(preview.futureWritesProtectedUntil, '2026-11-24T04:00:00.000Z');
  assert.deepEqual(preview.counts, { UNCHANGED: 1, WOULD_ASSIGN: 0, NEEDS_REVIEW: 1 });
  const compare = ['examples/shopify-readonly-bindings.json', '2', 'examples/sheet-input.json', '--fixture'];
  assert.equal(run('shopify-compare', ...compare).status, 'sku_assignment_required');
  assert.equal(run('shopify-preview', ...compare).proposedAssignments.length, 1);
  const bootstrap = cli('', ['shopify-identify']);
  assert.equal(bootstrap.status, 0, bootstrap.stderr);
  assert.deepEqual(JSON.parse(bootstrap.stdout), {
    id: config.shopId, domain: config.domain, apiVersion: config.version, scopes: ['read_products'],
  });
  assert.doesNotMatch(bootstrap.stdout, /fixture-secret|fixture-token/);
  for (const args of [['shopify-auth'], ['shopify-product', id]]) {
    const strict = cli('', args);
    assert.equal(strict.status, 1);
    assert.match(strict.stderr, /INVALID_SHOPIFY_ID/);
  }
  assert.equal(existsSync(database), false);
});

test('bootstrap uses only the identity query and fails closed on mismatched domain, GID, scope or version', async () => {
  const { TEES4_SHOPIFY_SHOP_ID: _, ...bootstrapEnv } = env;
  const bootstrap = shopifyIdentifyConfig(bootstrapEnv);
  assert.throws(() => shopifyReadConfig(bootstrapEnv), { code: 'INVALID_SHOPIFY_ID' });
  const authenticate = (identityResponse: Response) => {
    const fetcher: typeof fetch = async (url, init) => {
      const request = new Request(url, init);
      assert.equal(new URL(request.url).hostname, config.domain);
      if (new URL(request.url).pathname === '/admin/oauth/access_token') return response(grant);
      const body = await request.json();
      assert.match(body.query, /^query Tees4ReadIdentity/);
      assert.doesNotMatch(body.query, /product\s*\(/);
      return identityResponse;
    };
    return identifyShop(bootstrap, fetcher);
  };
  assert.deepEqual(await authenticate(response({ data: identity })), {
    id: config.shopId, domain: config.domain, apiVersion: config.version, scopes: ['read_products'],
  });
  await assert.rejects(authenticate(response({ data: { ...identity, shop: {
    ...identity.shop, myshopifyDomain: 'different.myshopify.com',
  } } })), { code: 'SHOPIFY_SHOP_MISMATCH' });
  await assert.rejects(authenticate(response({ data: { ...identity, shop: {
    ...identity.shop, id: 'gid://shopify/Product/1',
  } } })), { code: 'INVALID_SHOPIFY_ID' });
  await assert.rejects(authenticate(response({ data: { ...identity, currentAppInstallation: {
    accessScopes: [{ handle: 'read_products' }, { handle: 'write_products' }],
  } } })), { code: 'SHOPIFY_PERMISSION' });
  await assert.rejects(authenticate(response({ data: identity }, 200, { 'X-Shopify-API-Version': '2026-07' })), {
    code: 'SHOPIFY_VERSION',
  });
});

test('product discovery uses authenticated read-only pages and returns at most five products', async () => {
  const summary = (n: number) => ({ id: `gid://shopify/Product/${n}`, title: `Product ${n}` });
  const page = (nodes: ReturnType<typeof summary>[], cursor: string | null) => response({ data: {
    products: { nodes, pageInfo: { hasNextPage: cursor !== null, endCursor: cursor } },
  } });
  const { client, calls } = mocked([
    response(grant), response({ data: identity }),
    page([summary(1), summary(2)], 'cursor-1'),
    page([summary(3), summary(4), summary(5)], 'cursor-2'),
  ]);
  assert.deepEqual(await client.recentProducts(), [1, 2, 3, 4, 5].map(summary));
  assert.equal(calls.length, 4);
  const [first, second] = await Promise.all(calls.slice(2).map(call => call.json()));
  assert.match(first.query, /^query Tees4ReadProducts/);
  assert.match(first.query, /sortKey: CREATED_AT, reverse: true/);
  assert.deepEqual(first.variables, { first: 5, after: null });
  assert.deepEqual(second.variables, { first: 3, after: 'cursor-1' });

  const repeated = mocked([response(grant), response({ data: identity }), page([], 'same'), page([], 'same')]);
  await assert.rejects(repeated.client.recentProducts(), { code: 'SHOPIFY_PAGINATION' });
  const emptyPages = mocked([response(grant), response({ data: identity }),
    ...Array.from({ length: 5 }, (_, i) => page([], `cursor-${i}`)),
  ]);
  assert.deepEqual(await emptyPages.client.recentProducts(), []);
  assert.equal(emptyPages.calls.length, 7);
  const short = mocked([response(grant), response({ data: identity }), page([summary(1)], null)]);
  assert.deepEqual(await short.client.recentProducts(), [summary(1)]);
  const denied = mocked([response(grant), response({ data: { ...identity, shop: { ...identity.shop, id: 'gid://shopify/Shop/99' } } })]);
  await assert.rejects(denied.client.recentProducts(), { code: 'SHOPIFY_SHOP_MISMATCH' });
  assert.equal(denied.calls.length, 2);
});

test('provenance reads only the requested product and never fetches metafield values', async () => {
  const { client, calls } = mocked([response(grant), response({ data: identity }), response({ data: {
    product: {
      id, tags: ['fixture-tag'], createdAt: '2026-11-24T00:00:00Z',
      metafields: { nodes: [{ namespace: 'custom', key: 'origin', value: 'not part of the report' }],
        pageInfo: { hasNextPage: true } },
    },
  } })]);
  assert.deepEqual(await client.productProvenance(id), {
    id, tags: ['fixture-tag'], createdAt: '2026-11-24T00:00:00Z', moreVisibleMetafields: true,
    visibleMetafields: [{ namespace: 'custom', key: 'origin' }],
  });
  const request = await calls[2]!.json();
  assert.match(request.query, /^query Tees4ReadProvenance/);
  assert.doesNotMatch(request.query, /\bvalue\b|\bmutation\b/);
  assert.deepEqual(request.variables, { id });
});

test('adjust discovery pages by tag filter, confirms exact spelling and rechecks candidates on load', async () => {
  const otherId = 'gid://shopify/Product/3';
  const removedId = 'gid://shopify/Product/4';
  const candidate = (productId: string, tags: string[]) => ({ id: productId, title: 'Fixture', status: 'ACTIVE', tags });
  const page = (nodes: unknown[], cursor: string | null) => response({ data: {
    products: { nodes, pageInfo: { hasNextPage: cursor !== null, endCursor: cursor } },
  } });
  const { client, calls } = mocked([
    response(grant), response({ data: identity }),
    page([candidate(otherId, ['ADJUST']), candidate(id, ['adjust'])], 'page-2'),
    page([candidate(removedId, ['adjust'])], null),
    response({ data: { product: { ...product([variant(3), variant(4, null)], 'variant-page-2'), tags: ['adjust'] } } }),
    response({ data: { product: { ...product([variant(5, 'another-sku'), variant(3, '000710')]), tags: ['adjust'] } } }),
    response({ data: { product: { ...product([variant(6)]), id: removedId, tags: ['Adjust'] } } }),
  ]);
  const discovered = await discoverAdjustProducts(client);
  assert.equal(discovered.count, 1);
  assert.deepEqual(discovered.countsByPattern, { uniform: 0, distinct: 0, blank_or_partial_blank: 0, anomalous: 1 });
  assert.deepEqual(discovered.withoutExactTag.map(row => [row.id, row.tags]), [[otherId, ['ADJUST']], [removedId, ['Adjust']]]);
  assert.deepEqual(discovered.products[0]?.tags, ['adjust']);
  assert.equal(discovered.products[0]?.createdAt, '2026-10-03T12:00:00Z');
  assert.equal(discovered.products[0]?.updatedAt, '2026-11-24T12:00:00Z');
  assert.equal(discovered.products[0]?.options[0]?.name, 'Color');
  assert.equal(discovered.products[0]?.variantCount, 4);
  assert.deepEqual(discovered.products[0]?.sku, {
    pattern: 'anomalous',
    blankSkuCount: 1, whitespaceSkuCount: 0, paddedSkuCount: 0, missingVariantIdCount: 0,
    duplicateVariantIds: [variant(3).id], anomalies: ['duplicate_variant_ids', 'mixed_repeated_skus'],
    values: [{ value: '000710', variantCount: 2 }, { value: 'another-sku', variantCount: 1 }],
  });
  const queries = await Promise.all(calls.slice(2).map(call => call.json()));
  assert.match(queries[0].query, /^query Tees4ReadAdjustCandidates/);
  assert.match(queries[0].query, /query: \$search/);
  assert.deepEqual(queries[0].variables, { first: 100, after: null, search: 'tag:adjust' });
  assert.deepEqual(queries[1].variables, { first: 100, after: 'page-2', search: 'tag:adjust' });
  assert.deepEqual(queries.slice(2).map(query => query.variables.id), [id, id, removedId]);
  assert.ok(queries.every(query => /^query Tees4Read/.test(query.query)));
});

test('adjust discovery refuses an incomplete count when a cursor repeats', async () => {
  const page = () => response({ data: {
    products: { nodes: [], pageInfo: { hasNextPage: true, endCursor: 'same' } },
  } });
  const { client } = mocked([response(grant), response({ data: identity }), page(), page()]);
  await assert.rejects(discoverAdjustProducts(client), { code: 'SHOPIFY_PAGINATION' });
});


test('exact lowercase tag audits classify SKU patterns without normalizing strings or claiming completion', async () => {
  const cases = [
    { skus: ['000710', '000710'], pattern: 'uniform', candidate: 'possible_pre_hextom' },
    { skus: ['000710', '000711'], pattern: 'distinct', candidate: 'possible_post_hextom' },
    { skus: ['000710', ' 000710 '], pattern: 'anomalous', candidate: 'undetermined' },
    { skus: [null, '', '000710'], pattern: 'blank_or_partial_blank', candidate: 'undetermined' },
    { skus: [null, ''], pattern: 'blank_or_partial_blank', candidate: 'undetermined' },
    { skus: [' '], pattern: 'anomalous', candidate: 'undetermined' },
    { skus: ['000710', '000710', 'another'], pattern: 'anomalous', candidate: 'undetermined' },
    { skus: [], pattern: 'anomalous', candidate: 'undetermined' },
  ];
  for (const { skus, pattern, candidate } of cases) {
    const { client } = mocked([
      response(grant), response({ data: identity }),
      response({ data: { product: { ...product(skus.map((sku, n) => variant(n + 3, sku))), tags: ['adjust', 'KeepAsIs'] } } }),
    ]);
    const report = summarizeAdjustProduct(await client.product(id));
    assert.equal(report.sku.pattern, pattern);
    assert.equal(report.hextomCandidate, candidate);
    assert.deepEqual(report.tags, ['adjust', 'KeepAsIs']);
    assert.deepEqual(report.sku.values.map(entry => entry.value), [...new Set(skus.filter(sku => sku !== '' && sku !== null))]);
  }
});

test('variant pagination rejects a product update between pages', async () => {
  const { client } = mocked([
    response(grant), response({ data: identity }),
    response({ data: { product: product([variant(3)], 'next') } }),
    response({ data: { product: { ...product([variant(4)]), updatedAt: '2026-11-24T13:00:00Z' } } }),
  ]);
  await assert.rejects(client.product(id), { code: 'SHOPIFY_PRODUCT_CHANGED' });
});

const exportConfig = shopifyExportReadConfig(env);
const exportIdentity = {
  ...identity,
  currentAppInstallation: { accessScopes: exportScopes.map(handle => ({ handle })) },
};

test('export reconciliation reads sales-channel evidence without changing existing binding snapshots', async () => {
  const enriched = {
    ...product([{ ...variant(1), price: '5.00' }]),
    descriptionHtml: '<p>Fixture description</p>',
    resourcePublicationsV2: { nodes: [], pageInfo: { hasNextPage: false } },
  };
  const { calls, client } = mocked([
    response(grant), response({ data: exportIdentity }),
    response({ data: { product: enriched } }), response({ data: { product: enriched } }),
  ], [], exportConfig);
  const normal = await client.product(id);
  assert.equal(Object.hasOwn(normal, 'descriptionHtml'), false);
  assert.equal(Object.hasOwn(normal, 'hasSalesChannelPublication'), false);
  assert.equal(Object.hasOwn(normal.variants[0]!, 'price'), false);
  const forExport = await client.productForExport(id);
  assert.equal(forExport.descriptionHtml, enriched.descriptionHtml);
  assert.equal(forExport.hasSalesChannelPublication, false);
  assert.equal(forExport.variants[0]?.price, '5.00');
  assert.doesNotMatch((await calls[2]!.json()).query, /descriptionHtml|\bprice\b|resourcePublicationsV2/);
  assert.match((await calls[3]!.json()).query, /resourcePublicationsV2\(first: 1, catalogType: APP, onlyPublished: false\)/);
});

test('approved app scope sets allow only fixed GraphQL publication queries', async () => {
  for (const scopes of [exportScopes, upgradedScopes, [...upgradedScopes, 'write_publications']]) {
    const publication = { resourcePublicationsV2: { nodes: [], pageInfo: { hasNextPage: false } } };
    const { client, calls } = mocked([
      response(grant),
      response({ data: { ...identity, currentAppInstallation: { accessScopes: scopes.map(handle => ({ handle })) } } }),
      response({ data: { products: { nodes: [publication] } } }),
      response({ data: { product: { ...product([]), descriptionHtml: '', ...publication } } }),
    ], [], exportConfig);
    await client.verifyExportPublicationAccess();
    assert.equal((await client.productForExport(id)).hasSalesChannelPublication, false);
    const requests = await Promise.all(calls.slice(1).map(call => call.json()));
    assert.deepEqual(requests.map(request => request.query.match(/^query \w+/)?.[0]), [
      'query Tees4ReadIdentity', 'query Tees4CheckPublicationRead', 'query Tees4ReadExportProduct',
    ]);
  }
});

test('read scope validation rejects incomplete, duplicate and unrelated scope combinations', async () => {
  const rejectedScopes = [
    [...exportScopes, 'write_publications'], ['read_products', 'write_publications'],
    [...upgradedScopes, 'write_publications', 'write_publications'], [...upgradedScopes, 'write_publications', 'read_inventory'],
    [],
    ['read_publications', 'write_products'],
    ['read_products', 'write_products'],
    [...exportScopes, 'read_products'],
    [...upgradedScopes, 'read_publications'],
    [...upgradedScopes, 'write_products'],
    [...exportScopes, 'read_inventory'],
    [...upgradedScopes, 'read_inventory'],
  ];
  for (const readConfig of [config, exportConfig]) {
    const cases = readConfig === exportConfig ? [...rejectedScopes, ['read_products']] : rejectedScopes;
    for (const scopes of cases) {
      const { client, calls } = mocked([response(grant), response({ data: { ...identity,
        currentAppInstallation: { accessScopes: scopes.map(handle => ({ handle })) },
      } })], [], readConfig);
      await assert.rejects(client.verifyShop(), { code: 'SHOPIFY_PERMISSION' }, JSON.stringify(scopes));
      assert.equal(calls.length, 2);
    }
  }
});

test('publication access requires complete evidence, including staged publications', async () => {
  const { client } = mocked([
    response(grant), response({ data: exportIdentity }),
    response({ data: { products: { nodes: [{ resourcePublicationsV2: { nodes: [], pageInfo: { hasNextPage: false } } }] } } }),
    response({ data: { product: {
      ...product([{ ...variant(1), price: '5.00' }]), descriptionHtml: '', publishedAt: null,
      resourcePublicationsV2: { nodes: [{ isPublished: false }], pageInfo: { hasNextPage: false } },
    } } }),
    response({ data: { product: { ...product([{ ...variant(1), price: '5.00' }]), descriptionHtml: '' } } }),
  ], [], exportConfig);
  await client.verifyExportPublicationAccess();
  assert.equal((await client.productForExport(id)).hasSalesChannelPublication, true);
  await assert.rejects(client.productForExport(id), { code: 'SHOPIFY_RESPONSE' });
});

test('publication queries require read_publications even with a cached standard read verification', async () => {
  const { client, calls } = mocked([
    response(grant), response({ data: identity }),
    response({ data: { product: product([variant(1)]) } }),
  ]);
  assert.equal((await client.product(id)).id, id);
  await assert.rejects(client.verifyExportPublicationAccess(), { code: 'SHOPIFY_PERMISSION' });
  await assert.rejects(client.productForExport(id), { code: 'SHOPIFY_PERMISSION' });
  assert.equal(calls.length, 3);
});

test('batches a large catalog, retaining every SKU and continuing large product variant inventories', async () => {
  const ids = Array.from({ length: 4147 }, (_, n) => `gid://shopify/Product/${n + 1}`);
  const lastId = ids.at(-1)!;
  const large = Array.from({ length: 501 }, (_, index) => variant(index + 1, index === 500 ? ' 000007 ' : null));
  const calls: { ids?: string[]; id?: string; first: number; after?: string }[] = [];
  const fetcher: typeof fetch = async (url, init) => {
    if (String(url).endsWith('/access_token')) return response(grant);
    const { query, variables } = JSON.parse(String(init?.body));
    if (query.includes('Tees4ReadIdentity')) return response({ data: identity });
    assert.doesNotMatch(query, /mutation/);
    calls.push(variables);
    if (query.includes('Tees4ReadProductDetailsBatch')) {
      assert.ok(variables.ids.length > 0 && variables.ids.length <= 24);
      return response({ data: { nodes: variables.ids.map((id: string) => id === lastId
        ? { ...product(large.slice(0, 250), 'next-250'), id } : { ...product([variant(1)]), id }) } });
    }
    assert.equal(variables.id, lastId);
    const second = variables.after === 'next-250';
    assert.equal(variables.first, 250);
    if (!second) assert.equal(variables.after, 'next-500');
    return response({ data: { product: { ...product(second ? large.slice(250, 500) : large.slice(500),
      second ? 'next-500' : null), id: lastId } } });
  };
  const client = new ShopifyReadonlyClient(config, fetcher);
  let variantsRead = 0;
  let index = 0;
  for await (const { id, snapshot } of client.catalogDetails(ids, {})) {
    assert.equal(id, ids[index++]);
    assert.ok(snapshot);
    variantsRead += snapshot.variants.length;
    if (id === lastId) assert.deepEqual(snapshot.variants, large);
  }
  assert.equal(index, 4147);
  assert.equal(variantsRead, 4647);
  assert.equal(calls.length, 175);
  assert.deepEqual(calls.flatMap(call => call.ids ?? []), ids);
  assert.deepEqual(calls.slice(-2).map(call => call.after), ['next-250', 'next-500']);
});

test('retries the same detail batch after throttling and an interrupted body', async () => {
  const interrupted = new Response(new ReadableStream({ start(stream) { stream.error(new Error('fixture interruption')); } }));
  const waits: number[] = [];
  const { client, calls } = mocked([response(grant), response({ data: identity }),
    response({}, 429, { 'Retry-After': '1' }), interrupted, response({ data: { nodes: [product([variant(1)])] } })], waits);
  const metrics = { requests: 0, retries: 0, throttles: 0, waitMs: 0 };
  const iterator = client.catalogDetails([id], { metrics });
  assert.equal((await iterator.next()).value?.snapshot?.variants.length, 1);
  assert.deepEqual(waits, [1000, 500]);
  assert.deepEqual(metrics, { requests: 5, retries: 2, throttles: 1, waitMs: 1500 });
  const payloads = await Promise.all(calls.slice(2).map(call => call.json()));
  assert.deepEqual(payloads, [payloads[0], payloads[0], payloads[0]]);
});

test('rejects shortened or misordered batches and a changed product on a continuation page', async () => {
  const other = 'gid://shopify/Product/3';
  for (const [nodes, code] of [
    [[product([variant(1)])], 'SHOPIFY_RESPONSE'],
    [[{ ...product([variant(1)]), id: other }, product([variant(1)])], 'SHOPIFY_PRODUCT_MISMATCH'],
  ] as const) {
    const { client } = mocked([response(grant), response({ data: identity }), response({ data: { nodes } })]);
    await assert.rejects(client.catalogDetails([id, other], {}).next(), { code });
  }
  const { client } = mocked([response(grant), response({ data: identity }),
    response({ data: { nodes: [product([variant(1)], 'next')] } }),
    response({ data: { product: { ...product([variant(2)]), updatedAt: '2026-11-24T13:00:00Z' } } })]);
  assert.deepEqual((await client.catalogDetails([id], {}).next()).value,
    { id, snapshot: null, issue: 'SHOPIFY_PRODUCT_CHANGED' });
});

test('bounds the body deadline on each request and fails after the read retry budget', async t => {
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    assert.equal(ms, 15_000);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 10);
    return controller.signal;
  });
  const stalled: AbortSignal[] = [];
  const client = new ShopifyReadonlyClient(config, async (url, init) => {
    if (String(url).endsWith('/access_token')) return response(grant);
    const { query } = JSON.parse(String(init?.body));
    if (query.includes('Tees4ReadIdentity')) return response({ data: identity });
    stalled.push(init!.signal!);
    return new Response(new ReadableStream({}));
  }, async () => {});
  await assert.rejects(client.catalogDetails([id], {}).next(), { code: 'SHOPIFY_REQUEST_TIMEOUT' });
  assert.equal(stalled.length, 4);
  assert.ok(stalled.every(signal => signal.aborted));
});

test('batches distinct continuation cursors without losing any variant or reusing a stale product snapshot', async () => {
  const ids = Array.from({ length: 4 }, (_, index) => `gid://shopify/Product/${400 + index}`);
  const requests: string[] = [];
  const fetcher: typeof fetch = async (url, init) => {
    if (String(url).endsWith('/access_token')) return response(grant);
    const { query, variables } = JSON.parse(String(init?.body));
    if (query.includes('Tees4ReadIdentity')) return response({ data: identity });
    assert.doesNotMatch(query, /mutation/);
    if (query.includes('Tees4ReadProductDetailsBatch')) {
      requests.push('index details');
      assert.deepEqual(variables.ids, ids);
      return response({ data: { nodes: ids.map((id, index) => ({
        ...product([variant(1 + index * 10)], `cursor-${index}`), id,
      })) } });
    }
    assert.match(query, /Tees4ReadCatalogContinuations/);
    assert.equal(variables.first, 250);
    requests.push('batched continuation');
    const data: Record<string, unknown> = {};
    ids.forEach((id, index) => {
      assert.equal(variables[`id${index}`], id);
      assert.equal(variables[`include${index}`], true);
      assert.equal(variables[`after${index}`], `cursor-${index}`);
      data[`page${index}`] = { ...product([variant(2 + index * 10, `LAST-${index}`)]), id,
        ...(index === 2 ? { updatedAt: '2026-11-24T13:00:00Z' } : {}) };
    });
    return response({ data });
  };
  const client = new ShopifyReadonlyClient(config, fetcher);
  const snapshots = [];
  for await (const snapshot of client.catalogDetails(ids, {})) snapshots.push(snapshot);
  assert.deepEqual(requests, ['index details', 'batched continuation']);
  assert.deepEqual(snapshots.map(item => item.id), ids);
  assert.deepEqual(snapshots[2], { id: ids[2], snapshot: null, issue: 'SHOPIFY_PRODUCT_CHANGED' });
  assert.deepEqual(snapshots.filter(item => item.snapshot).map(item => item.snapshot!.variants.at(-1)!.sku),
    ['LAST-0', 'LAST-1', 'LAST-3']);
});

test('a continuation for the wrong product prevents authoritative catalog coverage', async () => {
  const ids = [id, 'gid://shopify/Product/3'];
  const first = response({ data: { nodes: ids.map(key => ({ ...product([variant(1)], 'next'), id: key })) } });
  const crossed = response({ data: {
    page0: { ...product([variant(2)]), id: ids[1] },
    page1: { ...product([variant(3)]), id: ids[0] },
  } });
  const { client } = mocked([response(grant), response({ data: identity }), first, crossed]);
  await assert.rejects(client.catalogDetails(ids, {}).next(), { code: 'SHOPIFY_PRODUCT_MISMATCH' });
});
