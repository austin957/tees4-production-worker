import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const fixture = fileURLToPath(new URL('./catalog-memory-fixture.js', import.meta.url));
const supervisor = fileURLToPath(new URL('../src/observed-worker.js', import.meta.url));
const diagnostics = new URL('../src/process-diagnostics.js', import.meta.url).href;

test('compacts a complete 407,761-variant catalog under a deliberately small heap', () => {
  const run = spawnSync(process.execPath, ['--max-old-space-size=96', fixture], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(run.status, 0, run.stderr);
  const result = JSON.parse(run.stdout);
  assert.equal(result.complete, true);
  assert.equal(result.products, 4147);
  assert.equal(result.variants, 407761);
  assert.equal(result.digest, '876fe8023297595175eb9ca05ed7a0772dccf3956f29234509ace3a4d0eee01b');
});

test('production discovery scans and reuses 407,761 variants on bounded heap without retaining the catalog', () => {
  const run = spawnSync(process.execPath, ['--max-old-space-size=96', fixture, 'production'], { encoding: 'utf8', timeout: 120_000 });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  const result = JSON.parse(run.stdout);
  assert.equal(result.status, 'complete');
  assert.equal(result.first.inspectedProducts, 4147);
  assert.equal(result.first.complete, true);
  assert.equal(result.second.reusedProductDetails, 4147);
  assert.equal(result.second.complete, true);
});

test('process diagnostics report a fatal exception without serializing its details', () => {
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { observeWorkerProcess, reportWorkerStage } from ${JSON.stringify(diagnostics)};
    observeWorkerProcess();
    reportWorkerStage({ event: 'electrician_batch_stage', stage: 'FIXTURE', state: 'completed', elapsedMs: 1, timeoutMs: 2 });
    setImmediate(() => { throw Error('sensitive fixture text'); });
  `], { encoding: 'utf8', timeout: 5000 });
  assert.equal(run.status, 1, run.stderr);
  assert.doesNotMatch(run.stderr, /sensitive fixture text/);
  const events = run.stderr.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(events.map(event => event.state), ['started', 'completed', 'uncaught_exception', 'exit']);
  assert.equal(events.at(-1).code, 1);
  assert.equal(events.at(-1).lastCompletedStage, 'FIXTURE');
  assert.ok(events.at(-1).memory.heapLimit > 0);
});

test('process diagnostics log console interruption with a nonzero exit', { skip: process.platform === 'win32' }, () => {
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { observeWorkerProcess } from ${JSON.stringify(diagnostics)};
    observeWorkerProcess();
    const timeout = setTimeout(() => process.exit(42), 2000);
    process.once('exit', () => clearTimeout(timeout));
    process.kill(process.pid, 'SIGINT');
  `], { encoding: 'utf8', timeout: 5000 });
  assert.equal(run.status, 130, run.stderr);
  const events = run.stderr.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(events.find(event => event.state === 'signal')?.signal, 'SIGINT');
  assert.equal(events.at(-1).code, 130);
});

test('the independent supervisor records a child termination even without a worker exit record', () => {
  const preloaded = 'data:text/javascript,' + encodeURIComponent(`
    import { basename } from 'node:path';
    if (basename(process.argv[1] ?? '') === 'cli.js') {
      globalThis.fetch = async (url, options) => {
        if (String(url).endsWith('/access_token')) return Response.json({ access_token: 'fixture', expires_in: 86400 });
        const { query } = JSON.parse(options.body);
        const headers = { 'X-Shopify-API-Version': '2026-10' };
        if (query.includes('Tees4ReadIdentity')) return Response.json({ data: {
          shop: { id: 'gid://shopify/Shop/1', myshopifyDomain: 'fixture.myshopify.com' },
          currentAppInstallation: { accessScopes: [{ handle: 'read_products' }] },
        } }, { headers });
        if (query.includes('Tees4ReadCatalog')) return Response.json({ data: { products: {
          nodes: [{ id: 'gid://shopify/Product/1', updatedAt: '2026-12-02T12:00:00Z' }], pageInfo: { hasNextPage: false },
        } } }, { headers });
        if (process.platform === 'win32') {
          process.removeAllListeners('exit');
          process.exit(0xc000013a);
        }
        process.kill(process.pid, 'SIGKILL');
        return new Promise(() => {});
      };
    }
  `);
  const run = spawnSync(process.execPath, [supervisor, 'shopify-catalog-check'], {
    env: { ...process.env, NODE_OPTIONS: `--import=${preloaded}`, TEES4_SHOPIFY_DOMAIN: 'fixture.myshopify.com',
      TEES4_SHOPIFY_SHOP_ID: 'gid://shopify/Shop/1', TEES4_SHOPIFY_API_VERSION: '2026-10',
      TEES4_SHOPIFY_CLIENT_ID: 'fixture', TEES4_SHOPIFY_CLIENT_SECRET: 'fixture' },
    encoding: 'utf8', timeout: 10_000,
  });
  assert.notEqual(run.status, 0);
  assert.equal(run.signal, null);
  assert.equal(run.stdout, '');
  const events = run.stderr.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(events[0].event, 'worker_supervisor');
  assert.ok(events.some(event => event.stage === 'SHOPIFY_PRODUCT_DETAILS' && event.state === 'progress'));
  assert.ok(!events.some(event => (event.stage === 'SHOPIFY_PRODUCT_DETAILS' && event.state === 'completed') ||
    (event.event === 'worker_process' && event.state === 'exit')));
  const childExit = events.at(-1);
  assert.equal(childExit.event, 'worker_supervisor');
  assert.equal(childExit.state, 'child_exit');
  if (process.platform === 'win32') assert.equal(childExit.windowsExitHex, '0xc000013a');
  else {
    assert.equal(run.status, 137);
    assert.equal(childExit.signal, 'SIGKILL');
  }
});
