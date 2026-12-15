import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { emptyCoverage } from '../src/production-catalog.js';
import { ProductionQueue } from '../src/production-queue.js';
import { Store } from '../src/store.js';

const shopId = 'gid://shopify/Shop/1';
const now = Date.parse('2026-12-14T19:00:00Z');
const row = { productSku: 'test-product', artworkSku: 'test-artwork', row: 40, sourceDigest: 'test-source' };
const supported = process.platform === 'win32' || process.platform === 'linux';

test('an interrupted worker releases ownership only after independent OS verification', { skip: !supported, timeout: 90_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'tees4-interrupted-'));
  const workerPath = join(root, 'worker.sqlite');
  const queuePath = join(root, 'queue.sqlite');
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', `
    import { Store } from ${JSON.stringify(new URL('../src/store.js', import.meta.url).href)};
    import { ProductionQueue } from ${JSON.stringify(new URL('../src/production-queue.js', import.meta.url).href)};
    const [workerPath, queuePath] = process.argv.slice(1);
    const store = new Store(workerPath);
    const lock = store.productionPipeline.acquire();
    store.productionPipeline.record(lock, ${JSON.stringify(row)},
      { batch_created: '51', design_uploaded: '68', export_started: '93' }, null, ${now});
    const queue = new ProductionQueue(queuePath);
    await store.shopifyCatalogCache.scan(${JSON.stringify(shopId)}, async cache => {
      const run = queue.begin(${JSON.stringify(shopId)}, ${now});
      cache.put({ id: 'interrupted-catalog-product', updatedAt: '2026-12-01T12:00:00Z', tags: [], variants: [] });
      process.send({ run });
      await new Promise(() => setInterval(() => {}, 1000));
    });
  `, workerPath, queuePath], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'], windowsHide: true });
  const closed = once(child, 'close');
  try {
    const [ready] = await Promise.race([once(child, 'message'), closed.then(() => assert.fail('Worker exited before claiming locks'))]);
    assert.deepEqual(ready, { run: 1 });
    using resources = new DisposableStack();
    const store = resources.adopt(new Store(workerPath, { existing: true }), store => store.close());
    const queue = resources.adopt(new ProductionQueue(queuePath), queue => queue.close());
    const ledger = store.productionPipeline;

    assert.throws(() => ledger.acquire(), { code: 'PIPELINE_RUN_ACTIVE' });
    assert.throws(() => ledger.resume('Operator asserted stopped while it is still alive'), { code: 'PIPELINE_RUN_ACTIVE' });
    assert.throws(() => queue.begin(shopId, now + 61_000), { code: 'PRODUCTION_SCAN_ALREADY_RUNNING' });

    // Terminate without finally blocks, including TerminateProcess on Windows.
    assert.equal(child.kill('SIGKILL'), true);
    await closed;
    assert.throws(() => queue.begin(shopId, now + 30_000), { code: 'PRODUCTION_SCAN_ALREADY_RUNNING' });
    await store.shopifyCatalogCache.scan(shopId, async cache => {
      assert.equal(cache?.get('interrupted-catalog-product', '2026-12-01T12:00:00Z'), undefined);
    });
    const lock = ledger.acquire();
    assert.throws(() => ledger.acquire(), { code: 'PIPELINE_RUN_ACTIVE' });
    assert.deepEqual(ledger.status().rows[0]?.stages, { batch_created: '51', design_uploaded: '68', export_started: '93' });
    const run = queue.begin(shopId, now + 61_000);
    assert.equal(run, 2);
    assert.throws(() => queue.renew(1, now + 61_000), { code: 'PRODUCTION_SCAN_SUPERSEDED' });
    queue.publish(run, [], now + 61_000, { ...emptyCoverage(), complete: true });

    const next = queue.begin(shopId, now + 62_000);
    assert.equal(next, 3);
    using worker = new DatabaseSync(workerPath, { readOnly: true });
    using discovery = new DatabaseSync(queuePath, { readOnly: true });
    assert.equal(worker.prepare('SELECT reason FROM production_pipeline_recovery').get()?.reason, 'process_exited');
    assert.equal(discovery.prepare('SELECT reason FROM production_discovery_recovery WHERE run = 1').get()?.reason, 'process_exited');
    assert.equal(discovery.prepare('SELECT count(*) AS count FROM production_discovery_recovery').get()?.count, 1);
    ledger.release(lock);
    ledger.release(ledger.acquire());
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await closed;
    rmSync(root, { recursive: true, force: true });
  }
});

test('a reused PID is detected and locks with missing or foreign evidence stay fenced', { skip: !supported, timeout: 90_000 }, () => {
  const root = mkdtempSync(join(tmpdir(), 'tees4-reused-pid-'));
  try {
    const workerPath = join(root, 'worker.sqlite');
    using resources = new DisposableStack();
    const store = resources.adopt(new Store(workerPath), store => store.close());
    const database = resources.adopt(new DatabaseSync(workerPath), db => db.close());
    const ledger = store.productionPipeline;
    const token = ledger.acquire();
    const prefix = 'process-v1:';
    const original = JSON.parse(token.slice(prefix.length));
    const replace = (owner: unknown) => database.prepare('UPDATE production_pipeline_control SET token = ?')
      .run(prefix + JSON.stringify({ ...original, owner }));
    replace({ ...original.owner, machine: '0'.repeat(64) });
    assert.throws(() => ledger.acquire(), { code: 'PIPELINE_RUN_ACTIVE' });
    replace(null);
    assert.throws(() => ledger.resume('Unknown owner'), { code: 'PIPELINE_RUN_ACTIVE' });
    replace({ ...original.owner, started: '1' });
    const recovered = ledger.acquire();
    ledger.release(token);
    ledger.guard(recovered);
    assert.equal(database.prepare('SELECT reason FROM production_pipeline_recovery').get()?.reason, 'pid_reused');
    ledger.release(recovered);
    database.prepare("UPDATE production_pipeline_control SET token = 'legacy-token'").run();
    assert.throws(() => ledger.acquire(), { code: 'PIPELINE_RUN_ACTIVE' });
    ledger.resume('Verified legacy dispatcher stopped');
    assert.equal(ledger.status().running, false);
    assert.equal(database.prepare("SELECT reason FROM production_pipeline_recovery WHERE token = 'legacy-token'").get()?.reason, 'operator_verified_legacy');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
