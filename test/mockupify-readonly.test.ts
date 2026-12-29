import { WorkerError } from '../src/model.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runMockupifyCommand } from '../src/mockupify-cli.js';
import { templateCatalogDigest } from '../src/production-template-evidence.js';
import { reviewedTemplateMetadata } from '../src/production-admission-policy.js';
import { mockupifyDigest } from '../src/mockupify-writer-model.js';
import { completionReads, MockupifyReadFailure, mockupifyReadOnly } from '../src/mockupify-readonly.js';

const env = { TEES4_MOCKUPIFY_API_KEY: 'fixture-key' };
const created = '2026-01-01T00:00:00Z';
const batch = { id: 1, name: 'Fixture batch', designs_count: 0 };
const summary = { id: 1, batch: null, status: 'finished', created, images: { total: 2, done: 2 } };
const design = { id: 2, title: 'Fixture design', batch: 1, batch_name: batch.name, design_id: 'fixture', created };
const product = { id: 3, title: 'Fixture tee', type: 'Shirt', library: false, colors: [{ id: 4, name: 'Blue', price: '5.00', sizes: ['M'] }] };
const exportProduct = {
  design: { id: 2, title: 'Fixture design', design_id: null },
  product: { id: 3, title: 'Fixture tee' }, colors: [4], status: 'created',
};
const detail = { ...summary, products: [exportProduct], errors: [] };

function page(results: unknown[], next: string | null = null, count = results.length) {
  return Response.json({ results, next, count });
}

test('export catalog review exposes only the selected template metadata from the existing GET', async () => {
  const selected = { ...product, description: '', tags: ' fixture, adjust ', publication: { opaque: 'not exported' } };
  const other = { ...product, id: 10, description: 'unrelated template', tags: ['unrelated'] };
  const client = mockupifyReadOnly(env, async (input, options) => {
    assert.equal(new URL(String(input)).pathname, '/api/products/');
    assert.equal(options?.method, 'GET');
    return page([other, selected]);
  });
  const result = await client.listProductsForExportReview(product.id);
  assert.equal(result.catalog.length, 2);
  assert.deepEqual(result.templateFields, { fields: Object.keys(selected).sort(), description: '', tags: ['fixture', 'adjust'] });
  const absent = await mockupifyReadOnly(env, async () => page([product])).listProductsForExportReview(product.id);
  assert.equal(absent.templateFields?.description, null);
  assert.equal(absent.templateFields?.tags, null);
  const ambiguous = await mockupifyReadOnly(env, async () => page([product, selected])).listProductsForExportReview(product.id);
  assert.equal(ambiguous.templateFields, null);
});

test('optional template detail read fills omitted fields only when the list and detail agree', async () => {
  const reads: string[] = [];
  const verify = (detail: () => Response) => mockupifyReadOnly(env, async (input, options) => {
    assert.equal(options?.method, 'GET');
    const path = new URL(String(input)).pathname;
    reads.push(path);
    if (path === '/api/products/') return page([{ ...product, tags: ['adjust'] }]);
    assert.equal(path, `/api/products/${product.id}/`);
    return detail();
  }).listProductsForExportReview(product.id, true);
  const live = await verify(() => Response.json({ ...product, description: '', tags: ['adjust'] }));
  assert.equal(reviewedTemplateMetadata(live, product.id).description, '');
  assert.deepEqual(reads, ['/api/products/', `/api/products/${product.id}/`]);
  await assert.rejects(verify(() => Response.json({ ...product, description: '', tags: ['adjust', 'other'] })),
    { code: 'MOCKUPIFY_TEMPLATE_METADATA_CONFLICT' });
  await assert.rejects(verify(() => Response.json({ ...product, id: 100, description: '' })),
    { code: 'MOCKUPIFY_TEMPLATE_METADATA_CONFLICT' });
  assert.equal((await verify(() => new Response('', { status: 404 }))).templateFields?.description, null);
});

test('template review reports only the exact declaration using the read-only catalog adapter', async () => {
  const target = { ...product, id: 10681, title: 'Hoodie', type: 'Unisex Hoodie' };
  const declaredTags = ['320', 'Adult', 'hoodie', 'readytobuy'];
  const read = (entries: unknown[]) => () => mockupifyReadOnly(env, async (input, options) => {
    assert.equal(new URL(String(input)).pathname, '/api/products/');
    assert.equal(options?.method, 'GET');
    return page(entries);
  });
  const name = 'mockupify-template-review';
  const noDescriptionOrTags = ['TEMPLATE_DESCRIPTION_NOT_VERIFIED_EMPTY', 'TEMPLATE_TAGS_NOT_VERIFIED'];
  const installed = { ...target, description: '', tags: ['adjust', ...declaredTags] };
  assert.deepEqual(await runMockupifyCommand(name, ['10681'], read([product, { ...target, tags: declaredTags }])), {
    mode: 'read_only', templateId: 10681, matchCount: 1, catalogDigest: templateCatalogDigest(target),
    template: { id: 10681, title: 'Hoodie', type: 'Unisex Hoodie', library: false },
    providerFields: ['colors', 'id', 'library', 'tags', 'title', 'type'], declaredTags,
    descriptionState: 'unavailable', standingMetadataBlockers: noDescriptionOrTags,
  });
  assert.deepEqual(await runMockupifyCommand(name, ['10681'], read([target])), {
    mode: 'read_only', templateId: 10681, matchCount: 1, catalogDigest: templateCatalogDigest(target),
    template: { id: 10681, title: 'Hoodie', type: 'Unisex Hoodie', library: false },
    providerFields: ['colors', 'id', 'library', 'title', 'type'], declaredTags: null,
    descriptionState: 'unavailable', standingMetadataBlockers: noDescriptionOrTags,
  });
  for (const entries of [[product], [target, { ...target, tags: declaredTags }]]) {
    assert.deepEqual(await runMockupifyCommand(name, ['10681'], read(entries)), {
      mode: 'read_only', templateId: 10681, matchCount: entries.length === 1 ? 0 : 2,
      template: null, providerFields: [], declaredTags: null,
      descriptionState: 'unavailable', standingMetadataBlockers: ['INSTALLED_TEMPLATE_REQUIRED', ...noDescriptionOrTags],
    });
  }
  const good = await runMockupifyCommand(name, ['10681'], read([installed]));
  assert.ok('descriptionState' in good);
  assert.equal(good.descriptionState, 'empty');
  assert.deepEqual(good.standingMetadataBlockers, []);
  const metadata = { id: target.id, title: target.title, type: target.type, description: '', tags: [...installed.tags].sort() };
  assert.deepEqual(good.standingMetadata, { ...metadata, digest: mockupifyDigest(metadata) });
  const ready = await read([installed])().listProductsForExportReview(target.id);
  assert.deepEqual(reviewedTemplateMetadata(ready, target.id), good.standingMetadata);

  for (const entry of [target, { ...installed, description: null }, { ...installed, description: 'Custom copy' },
    { ...installed, tags: ['adjust', 'adjust'] }, { ...installed, library: true }]) {
    const report = await runMockupifyCommand(name, ['10681'], read([entry]));
    assert.ok('standingMetadataBlockers' in report);
    assert.ok(report.standingMetadataBlockers.length);
    assert.ok(!('standingMetadata' in report));
    const live = await read([entry])().listProductsForExportReview(target.id);
    assert.throws(() => reviewedTemplateMetadata(live, target.id), { code: 'PHASE_C_TEMPLATE_METADATA_UNVERIFIED' });
  }
  await assert.rejects(runMockupifyCommand(name, [], () => assert.fail('Missing IDs must not read providers')), { code: 'CLI_USAGE' });
  await assert.rejects(runMockupifyCommand(name, ['9007199254740992'], () => assert.fail('Invalid IDs must not read providers')),
    { code: 'MOCKUPIFY_INVALID_ID' });
});

test('Mockupify requires a credential and handles 401 and 403 without leaking response bodies', async () => {
  assert.throws(() => mockupifyReadOnly({}), { code: 'MOCKUPIFY_MISSING_CREDENTIAL' });
  for (const status of [401, 403]) {
    let requests = 0;
    const client = mockupifyReadOnly(env, async () => {
      requests++;
      return new Response('fixture-key must stay private', { status });
    });
    await assert.rejects(client.listBatches(), {
      code: 'MOCKUPIFY_AUTH_FAILED',
      message: `Mockupify rejected authentication or access (HTTP ${status}).`,
    });
    assert.equal(requests, 1);
  }
});

test('Mockupify paginates over HTTPS and preserves a design batch filter', async () => {
  const urls: string[] = [];
  const client = mockupifyReadOnly(env, async (input, options) => {
    urls.push(String(input));
    assert.equal(options?.method, 'GET');
    assert.equal(options?.redirect, 'error');
    assert.equal(new Headers(options?.headers).get('authorization'), 'Bearer fixture-key');
    if (urls.length === 1) {
      return page([design], 'http://mockupify.io/api/designs/?page=2&page_size=500&batch=1', 2);
    }
    return page([{ ...design, id: 5 }], null, 2);
  });
  assert.deepEqual((await client.listDesigns(1)).map(row => row.id), [2, 5]);
  assert.deepEqual(urls, [
    'https://mockupify.io/api/designs/?page_size=500&batch=1',
    'https://mockupify.io/api/designs/?page_size=500&batch=1&page=2',
  ]);
});

test('Mockupify keeps designs with null or omitted batch fields and preserves available collision identifiers', async () => {
  const client = mockupifyReadOnly(env, async () => page([
    { ...design, batch: null, batch_name: null },
    { id: 5, title: 'Historical design', created },
    { ...design, id: 6, batch_name: undefined },
    { ...design, id: 7 },
  ]));
  assert.deepEqual(await client.listDesigns(), [
    { id: 2, title: design.title, batchId: null, batchName: null, designReference: design.design_id, created },
    { id: 5, title: 'Historical design', batchId: null, batchName: null, designReference: null, created },
    { id: 6, title: design.title, batchId: 1, batchName: null, designReference: design.design_id, created },
    { id: 7, title: design.title, batchId: 1, batchName: batch.name, designReference: design.design_id, created },
  ]);
});

test('Mockupify rejects non-string batch names and malformed design identity fields', async () => {
  for (const [fields, field] of [
    [{ batch_name: 3 }, 'batch_name'],
    [{ batch_name: {} }, 'batch_name'],
    [{ batch: '1' }, 'batch'],
    [{ id: null }, 'id'],
    [{ title: null }, 'title'],
    [{ design_id: 123 }, 'design_id'],
    [{ created: null }, 'created'],
  ] as const) {
    const client = mockupifyReadOnly(env, async () => page([{ ...design, ...fields }]));
    await assert.rejects(client.listDesigns(), {
      code: 'MOCKUPIFY_INVALID_RESPONSE',
      message: `Unexpected Mockupify response for design.${field}.`,
    });
  }
});

test('Mockupify rejects unsafe, cyclic or altered pagination links before a second request', async () => {
  for (const next of [
    'https://foreign.example/api/designs/?page=2&page_size=500&batch=1',
    'https://user:pass@mockupify.io/api/designs/?page=2&page_size=500&batch=1',
    'https://mockupify.io:8080/api/designs/?page=2&page_size=500&batch=1',
    '/api/products/?page=2&page_size=500&batch=1',
    '?page=1&page_size=500&batch=1',
    '?page=2&page_size=500&batch=2',
  ]) {
    let requests = 0;
    const client = mockupifyReadOnly(env, async () => {
      requests++;
      return page([design], next, 2);
    });
    await assert.rejects(client.listDesigns(1), { code: 'MOCKUPIFY_INVALID_RESPONSE' });
    assert.equal(requests, 1);
  }
});

test('Mockupify retries rate-limited reads with Retry-After seconds, dates and fallback backoff', async () => {
  const responses = [
    new Response('', { status: 429, headers: { 'Retry-After': '2' } }),
    new Response('', { status: 429, headers: { 'Retry-After': 'Thu, 01 Jan 1970 00:00:01 GMT' } }),
    new Response('', { status: 429 }),
    page([batch]),
  ];
  const delays: number[] = [];
  const urls: string[] = [];
  const client = mockupifyReadOnly(env, async input => {
    urls.push(String(input));
    return responses.shift()!;
  }, async delay => { delays.push(delay); });
  assert.deepEqual(await client.listBatches(), [{ id: 1, name: batch.name, designsCount: 0 }]);
  assert.deepEqual(delays, [2000, 0, 4000]);
  assert.equal(urls.length, 4);
  assert.equal(new Set(urls).size, 1);
});

test('Mockupify surfaces rate limits after bounded retries or a long Retry-After', async () => {
  for (const [header, expectedAttempts] of [['1', 4], ['120', 1]] as const) {
    let attempts = 0;
    const client = mockupifyReadOnly(env, async () => {
      attempts++;
      return new Response(null, { status: 429, headers: { 'Retry-After': header } });
    }, async () => {});
    await assert.rejects(client.listExports(), { code: 'MOCKUPIFY_RATE_LIMITED', retryable: true });
    assert.equal(attempts, expectedAttempts);
  }
});

test('Mockupify rejects malformed JSON, incomplete pages and missing template IDs', async () => {
  const responses = [
    new Response('<html>fixture</html>'),
    Response.json({ count: 1, results: [{ ...product, id: undefined }] }),
    Response.json({ count: 1, results: [] }),
    Response.json({ count: 0, results: {} }),
  ];
  const client = mockupifyReadOnly(env, async () => responses.shift()!);
  for (let index = 0; index < 4; index++) {
    await assert.rejects(client.listProducts(), { code: 'MOCKUPIFY_INVALID_RESPONSE' });
  }
});

test('Mockupify preserves catalog library flags and rejects unknown library status', async () => {
  const libraryProduct = { ...product, id: 5, library: true };
  const client = mockupifyReadOnly(env, async () => page([product, libraryProduct]));
  assert.deepEqual(await client.listProducts(), [product, libraryProduct]);

  for (const library of [undefined, null, 'false', 0]) {
    const invalid = mockupifyReadOnly(env, async () => page([{ ...product, library }]));
    await assert.rejects(invalid.listProducts(), {
      code: 'MOCKUPIFY_INVALID_RESPONSE',
      message: 'Unexpected Mockupify response for product.library.',
    });
  }
});

test('Mockupify accepts historical null batches and empty product lists', async () => {
  const client = mockupifyReadOnly(env, async input => {
    const path = new URL(String(input)).pathname;
    if (path === '/api/exports/') return page([summary]);
    assert.equal(path, '/api/exports/1/');
    return Response.json({ ...detail, products: [] });
  });
  assert.deepEqual(await client.listExports(), [summary]);
  assert.deepEqual(await client.getExport(1), { ...summary, products: [], errors: [] });
});

test('Mockupify preserves returned Shopify IDs and represents missing IDs without inventing a GID', async () => {
  const client = mockupifyReadOnly(env, async () => Response.json({
    ...detail,
    products: [
      exportProduct,
      { ...exportProduct, shopify_product_id: '123', shopify_product_gid: null },
      { ...exportProduct, shopify_product_id: '456', shopify_product_gid: 'gid://shopify/Product/456' },
    ],
  }));
  assert.deepEqual((await client.getExport(1)).products.map(row => [row.shopifyProductId, row.shopifyProductGid]), [
    [null, null], ['123', null], ['456', 'gid://shopify/Product/456'],
  ]);
});

test('Mockupify rejects malformed or inconsistent export IDs and never sends an invalid detail request', async () => {
  const responses = [
    Response.json({ ...detail, id: 2 }),
    Response.json({ ...detail, products: [{ ...exportProduct, product: { title: 'Missing ID' } }] }),
    Response.json({ ...detail, products: [{ ...exportProduct, shopify_product_gid: 'gid://shopify/ProductVariant/123' }] }),
    Response.json({ ...detail, products: [{ ...exportProduct, shopify_product_id: '123', shopify_product_gid: 'gid://shopify/Product/456' }] }),
  ];
  const client = mockupifyReadOnly(env, async () => responses.shift()!);
  await assert.rejects(client.getExport(0), { code: 'MOCKUPIFY_INVALID_ID' });
  assert.equal(responses.length, 4);
  for (let index = 0; index < 4; index++) {
    await assert.rejects(client.getExport(1), { code: 'MOCKUPIFY_INVALID_RESPONSE' });
  }
});

test('export parsing distinguishes an empty array from malformed or unsupported legacy response shapes', async () => {
  const responses = [
    { ...detail, products: [] },
    { ...detail, products: null },
    { ...detail, products: undefined },
    { ...detail, products: [{ ...exportProduct, shopify_product_id: 123 }] },
  ];
  const client = mockupifyReadOnly(env, async (input, init) => {
    assert.equal(init?.method, 'GET');
    assert.equal(new URL(String(input)).pathname, '/api/exports/1/');
    return Response.json(responses.shift()!);
  });
  assert.deepEqual((await client.getExport(1)).products, []);
  for (let index = 0; index < 3; index++) {
    await assert.rejects(client.getExport(1), { code: 'MOCKUPIFY_INVALID_RESPONSE' });
  }
});

test('a missing historical reference reports the exact GET route and digest without body or token and retries only transient GETs', async () => {
  const hashes: string[] = [];
  for (const status of [404, 503, 403]) {
    let calls = 0;
    const client = mockupifyReadOnly(env, async (_, options) => {
      calls++;
      assert.equal(options?.method, 'GET');
      return new Response('sensitive provider response', { status });
    }, async () => {});
    await assert.rejects(client.getExport(20216), error => {
      assert.ok(error instanceof MockupifyReadFailure);
      const report = error.diagnostic();
      assert.equal(report.endpoint, '/api/exports/20216/');
      assert.equal(report.status, status);
      assert.equal(report.method, 'GET');
      assert.match(report.requestDigest, /^[a-f0-9]{64}$/);
      hashes.push(report.requestDigest);
      assert.doesNotMatch(JSON.stringify(error), /sensitive|fixture-key|Bearer/);
      assert.equal(error.retryable, status === 503);
      return true;
    });
    assert.equal(calls, status === 503 ? 4 : 1);
  }
  assert.equal(new Set(hashes).size, 1);
});

test('completion polls meter each GET and persist Retry-After without a second HTTP attempt', async () => {
  let calls = 0;
  let until = 0;
  const now = Date.parse('2026-12-24T15:00:00Z');
  const client = completionReads(env, {
    reserveMockupifyRead(at) { if (at < until) throw new WorkerError('MOCKUPIFY_RATE_LIMITED', 'budget blocked'); },
    deferMockupifyRequests(at) { until = at; },
  }, () => now, async (_, init) => {
    calls++;
    assert.equal(init?.method, 'GET');
    return new Response('sensitive', { status: 429, headers: { 'Retry-After': '45' } });
  });
  await assert.rejects(client.getExport(3), { code: 'MOCKUPIFY_RATE_LIMITED' });
  assert.equal(until, now + 45_000);
  await assert.rejects(client.getExport(3), { code: 'MOCKUPIFY_RATE_LIMITED' });
  assert.equal(calls, 1);
});

test('one live inventory per simultaneous pair, fresh verification after settlement and targeted polling', async () => {
  const requests: string[] = [];
  const client = mockupifyReadOnly(env, async input => {
    const url = new URL(String(input));
    requests.push(url.pathname);
    if (url.pathname.endsWith('/1/')) return Response.json(detail);
    assert.equal(url.searchParams.get('page_size'), '500');
    return url.searchParams.get('page') === '2' ? page([{ ...summary, id: 2 }], null, 2)
      : page([summary], 'https://mockupify.io/api/exports/?page_size=500&page=2', 2);
  });
  const pair = await Promise.all([client.listExports(), client.listExports()]);
  assert.deepEqual(pair.map(list => list.length), [2, 2]);
  assert.equal(requests.length, 2);
  await client.getExport(1);
  assert.equal(requests[2], '/api/exports/1/');
  await client.listExports();
  assert.equal(requests.length, 5);
  await assert.rejects(mockupifyReadOnly(env, async () => page([summary, summary])).listExports(), { code: 'MOCKUPIFY_INVALID_RESPONSE' });
});

test('shared rolling limit, cross-client Retry-After and mutually exclusive loops survive reopening', async t => {
  const { AccountBudget } = await import('../src/mockupify-account.js');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join((await import('node:os')).tmpdir(), 'account-'));
  t.after(() => rmSync(dir, { recursive: true }));
  let now = Date.now();
  const client = () => new AccountBudget(join(dir, 'test.sqlite'), () => now);
  const a = client();
  const limited = { code: 'MOCKUPIFY_RATE_LIMITED' };
  a.limited('757');
  client().limited('2');
  now += 756999;
  assert.throws(() => client().reserve(), limited);
  now++;
  for (let n = 0; n < 900; n++) a.reserve();
  assert.throws(() => client().reserve(), limited);
  now += 3600001;
  client().reserve();
  await a.exclusive('scheduled-cycle', async () => {
    await assert.rejects(client().exclusive('scheduled-cycle', async () => assert.fail()), limited);
  });
  await client().exclusive('scheduled-cycle', async () => {});
});
