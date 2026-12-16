import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/store.js';
import { WorkerError } from '../src/model.js';
import { FakeMockupify, prepare } from './mockupify-writer-fixture.js';

function paths(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'tees4 durability '));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return { directory, path: join(directory, 'worker.sqlite') };
}

function runWorker(path: string, ...args: string[]) {
  return spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning',
    fileURLToPath(new URL('../src/cli.js', import.meta.url)), ...args],
  { env: { SystemRoot: process.env.SystemRoot, TEES4_DATABASE: path }, encoding: 'utf8', timeout: 30_000 });
}

test('durability evidence is backed by distinct SQLite files, reopens, and leaves the live journal untouched', async t => {
  const { directory, path } = paths(t);
  let firstBackup: string;
  let firstBytes: Buffer;
  {
    using opened = new DisposableStack();
    const store = opened.adopt(new Store(path), value => value.close());
    const api = new FakeMockupify();
    const id = await prepare(store, api);
    await api.writer(store).dispatch(id, 'create_batch', api.approve(store, id, 'create_batch'));
    const prior = store.inspectMockupifyJournal(id);
    const first = await store.verifyMockupifyDurability(directory);
    firstBackup = first.backupPath;
    firstBytes = readFileSync(firstBackup);
    using backup = new DatabaseSync(firstBackup, { readOnly: true });
    using recovery = new DatabaseSync(first.recoveryPath, { readOnly: true });
    assert.equal(backup.prepare('SELECT COUNT(*) AS n FROM mockupify_writer_journal').get()?.n, 1);
    assert.equal(backup.prepare('SELECT correlation_id FROM mockupify_writer_events').get()?.correlation_id, id);
    const probeId = recovery.prepare('SELECT correlation_id FROM mockupify_writer_journal').get()?.correlation_id;
    assert.match(String(probeId), /^[a-f0-9-]{36}$/);
    assert.notEqual(probeId, id);
    assert.equal(recovery.prepare('SELECT correlation_id FROM mockupify_writer_events').get()?.correlation_id, probeId);
    assert.throws(() => store.getMockupifyJournal(String(probeId)), { code: 'MOCKUPIFY_JOURNAL_NOT_FOUND' });
    assert.deepEqual(store.inspectMockupifyJournal(id), prior);
    assert.equal(store.hasVerifiedMockupifyDurability(), true);
  }

  const reopened = runWorker(path, 'mockupify-durability-status');
  assert.ifError(reopened.error);
  assert.equal(reopened.status, 0, reopened.stderr);
  assert.equal(JSON.parse(reopened.stdout).admitted, true);

  const second = runWorker(path, 'mockupify-durability-verify', directory);
  assert.ifError(second.error);
  assert.equal(second.status, 0, second.stderr);
  const secondStatus = JSON.parse(second.stdout);
  assert.equal(secondStatus.admitted, true);
  assert.notEqual(secondStatus.backupPath, firstBackup);
  assert.deepEqual(readFileSync(firstBackup), firstBytes);
});

test('forged flags, modified receipt timestamps and stale or future evidence all fail closed', async t => {
  const { directory, path } = paths(t);
  using opened = new DisposableStack();
  const store = opened.adopt(new Store(path), value => value.close());
  writeFileSync(path + '.durability.json', JSON.stringify({ admitted: true, verifiedAt: Date.now() }));
  assert.equal(store.hasVerifiedMockupifyDurability(), false);
  const verified = await store.verifyMockupifyDurability(directory);
  {
    const time = t.mock.method(Date, 'now', () => verified.expiresAt);
    assert.match(blockedReason(store), /expired/);
    time.mock.mockImplementation(() => verified.startedAt - 1);
    assert.match(blockedReason(store), /future/);
    time.mock.restore();
  }

  using db = new DatabaseSync(path);
  db.prepare('UPDATE mockupify_durability SET started_at = ?').run(verified.startedAt - 1);
  assert.match(blockedReason(store), /does not contain this database verification attempt/);
});

test('damaged or missing artifacts and a failed re-verification revoke admission', async t => {
  const { directory, path } = paths(t);
  using opened = new DisposableStack();
  const store = opened.adopt(new Store(path), value => value.close());
  const verified = await store.verifyMockupifyDurability(directory);
  writeFileSync(verified.backupPath, 'corrupted SQLite backup');
  assert.match(blockedReason(store), /artifact has changed/);

  const second = await store.verifyMockupifyDurability(directory);
  rmSync(second.recoveryPath);
  assert.match(blockedReason(store), /could not be read/);

  await store.verifyMockupifyDurability(directory);
  await assert.rejects(store.verifyMockupifyDurability(join(directory, 'missing')), { code: 'MOCKUPIFY_DURABILITY_VERIFICATION' });
  assert.match(blockedReason(store), /No matching completed verification/);
});

test('schema changes and database replacement block previously admitted storage', async t => {
  const { directory, path } = paths(t);
  let backupPath: string;
  {
    using opened = new DisposableStack();
    const store = opened.adopt(new Store(path), value => value.close());
    await store.verifyMockupifyDurability(directory);
    using db = new DatabaseSync(path);
    db.exec('DROP INDEX mockupify_writer_event_history');
    assert.match(blockedReason(store), /schema is unsupported/);
    db.exec('CREATE INDEX mockupify_writer_event_history ON mockupify_writer_events(correlation_id, sequence)');
    assert.match(blockedReason(store), /No matching completed verification/);
    backupPath = (await store.verifyMockupifyDurability(directory)).backupPath;
  }

  // An in-place restore can preserve file identity, but it has only the incomplete verification receipt.
  copyFileSync(backupPath, path);
  using reopened = new DisposableStack();
  const store = reopened.adopt(new Store(path), value => value.close());
  assert.equal(store.hasVerifiedMockupifyDurability(), false);
  await store.verifyMockupifyDurability(directory);
  await store.backupTo(join(directory, 'copy.sqlite'));
  const copied = reopened.adopt(new Store(join(directory, 'copy.sqlite')), value => value.close());
  assert.equal(copied.hasVerifiedMockupifyDurability(), false);
});

test('status and verification do not create a missing production database', t => {
  const { directory, path } = paths(t);
  for (const args of [['mockupify-durability-status'], ['mockupify-durability-verify', directory],
    ['mockupify-durability-migrate', directory]]) {
    const run = runWorker(path, ...args);
    assert.ifError(run.error);
    assert.equal(run.status, 1);
    assert.match(run.stderr, /DATABASE_OPEN/);
    assert.equal(existsSync(path), false);
  }
});

test('pipeline migration backs up the legacy WAL, preserves records and requires fresh durability verification', async t => {
  const { directory, path } = paths(t);
  using opened = new DisposableStack();
  const store = opened.adopt(new Store(path), value => value.close());
  const api = new FakeMockupify();
  const id = await prepare(store, api);
  await api.writer(store).dispatch(id, 'create_batch', api.approve(store, id, 'create_batch'));
  const original = await store.verifyMockupifyDurability(directory);
  const originalBytes = readFileSync(original.backupPath);
  // Keep the source open so that committed changes can remain in WAL during migration.
  using db = new DatabaseSync(path);
  db.exec(`
    DROP TABLE production_pipeline_recovery;
    UPDATE production_pipeline_control SET paused = 1, operator_evidence = 'prior evidence' WHERE id = 1;
    INSERT INTO production_pipeline_rows VALUES ('fixture', '{}');
    INSERT INTO production_pipeline_events VALUES (41, 'fixture', '{}');
  `);
  const existingRows = (source: DatabaseSync) => [
    'production_pipeline_control', 'production_pipeline_rows', 'production_pipeline_events',
    'mockupify_writer_journal', 'mockupify_writer_events', 'mockupify_durability',
  ].map(table => source.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());
  const before = existingRows(db);
  const blocked = runWorker(path, 'mockupify-durability-verify', directory);
  assert.equal(blocked.status, 1, blocked.stderr);
  assert.match(blocked.stderr, /schema is unsupported/);
  assert.deepEqual(existingRows(db), before);

  const migration = runWorker(path, 'mockupify-durability-migrate', directory);
  assert.equal(migration.status, 0, migration.stderr);
  const report = JSON.parse(migration.stdout);
  assert.equal(report.migrated, true);
  assert.equal(report.schemaVersion, report.previousSchemaVersion + 1);
  assert.match(report.backupSha256, /^[a-f0-9]{64}$/);
  using snapshot = new DatabaseSync(report.backupPath, { readOnly: true });
  assert.deepEqual(existingRows(snapshot), before);
  assert.deepEqual(existingRows(db), before);
  assert.equal(snapshot.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'production_pipeline_recovery'").get(), undefined);
  assert.equal(db.prepare('SELECT count(*) AS count FROM production_pipeline_recovery').get()?.count, 0);
  assert.match(blockedReason(store), /No matching completed verification/);

  const retry = runWorker(path, 'mockupify-durability-migrate', directory);
  assert.equal(retry.status, 0, retry.stderr);
  assert.deepEqual(JSON.parse(retry.stdout), { migrated: false, schemaVersion: report.schemaVersion });
  const verified = runWorker(path, 'mockupify-durability-verify', directory);
  assert.equal(verified.status, 0, verified.stderr);
  assert.equal(JSON.parse(verified.stdout).admitted, true);
  assert.equal(store.hasVerifiedMockupifyDurability(), true);
  assert.deepEqual(readFileSync(original.backupPath), originalBytes);
  assert.deepEqual(existingRows(snapshot), before);
});

test('pipeline migration refuses an unknown schema, a recorded owner, or an unavailable backup directory', async t => {
  const { directory, path } = paths(t);
  using opened = new DisposableStack();
  const store = opened.adopt(new Store(path), value => value.close());
  await store.verifyMockupifyDurability(directory);
  using db = new DatabaseSync(path);
  db.exec('DROP TABLE production_pipeline_recovery; CREATE TABLE unexpected (id INTEGER)');
  const unsupported = runWorker(path, 'mockupify-durability-migrate', directory);
  assert.equal(unsupported.status, 1);
  assert.match(unsupported.stderr, /schema is unsupported/);
  db.exec("DROP TABLE unexpected; UPDATE production_pipeline_control SET token = 'fixture' WHERE id = 1");
  const active = runWorker(path, 'mockupify-durability-migrate', directory);
  assert.equal(active.status, 1);
  assert.match(active.stderr, /no recorded owner/);
  db.exec('UPDATE production_pipeline_control SET token = NULL WHERE id = 1');
  const unavailable = runWorker(path, 'mockupify-durability-migrate', join(directory, 'missing'));
  assert.equal(unavailable.status, 1);
  assert.match(unavailable.stderr, /Check database and backup directory access/);
  assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'production_pipeline_recovery'").get(), undefined);
});

function blockedReason(store: Store): string {
  const status = store.mockupifyDurabilityStatus();
  assert.equal(status.admitted, false);
  return status.reason;
}

test('automatic renewal skips fresh evidence and fully verifies an expired but intact receipt in the same directory', async t => {
  const { directory, path } = paths(t);
  using opened = new DisposableStack();
  const store = opened.adopt(new Store(path), value => value.close());
  const original = await store.verifyMockupifyDurability(directory);
  const fresh = await store.renewMockupifyDurability(directory, () => assert.fail('Fresh receipt must not start renewal'));
  assert.equal(fresh.renewed, false);
  assert.equal(fresh.backupPath, original.backupPath);
  const time = t.mock.method(Date, 'now', () => original.expiresAt);
  assert.equal(store.hasVerifiedMockupifyDurability(), false);
  const stop = () => { throw new WorkerError('PRODUCTION_WINDOW', 'Fixture cutoff'); };
  await assert.rejects(store.renewMockupifyDurability(directory, stop), { code: 'PRODUCTION_WINDOW' });
  assert.equal(store.hasVerifiedMockupifyDurability(), false);
  const renewed = await store.renewMockupifyDurability(directory, () => {});
  assert.equal(renewed.renewed, true);
  assert.notEqual(renewed.backupPath, original.backupPath);
  assert.notEqual(renewed.recoveryPath, original.recoveryPath);
  assert.ok(existsSync(original.backupPath));
  assert.equal(store.hasVerifiedMockupifyDurability(), true);
  time.mock.restore();
});

test('automatic renewal cannot replace corrupt artifacts or bless a different backup directory', async t => {
  const { directory, path } = paths(t);
  using opened = new DisposableStack();
  const store = opened.adopt(new Store(path), value => value.close());
  const verified = await store.verifyMockupifyDurability(directory);
  await assert.rejects(store.renewMockupifyDurability(join(directory, 'elsewhere'), () => {}), { code: 'MOCKUPIFY_DURABILITY_VERIFICATION' });
  writeFileSync(verified.recoveryPath, 'damaged');
  await assert.rejects(store.renewMockupifyDurability(directory, () => assert.fail('Damaged receipt must not start renewal')),
    { code: 'MOCKUPIFY_DURABILITY_VERIFICATION' });
  assert.equal(store.hasVerifiedMockupifyDurability(), false);
});
