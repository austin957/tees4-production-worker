import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { workerSchema } from '../dist/src/store-schema.js';
import { quarantine6240 as q } from '../src/quarantine-6240.mjs';
import { createDatabaseFixtures } from './pr35-preflight-fixture.mjs';
import { historicalFixture } from './quarantine-evidence.mjs';

const [directory, restored] = process.argv.slice(2);
assert.ok(basename(directory).startsWith('tees4-pr35 Windows fixture '));
const { journal, events, pinFixture } = historicalFixture(q.shop);
const validator = join(directory, 'src/quarantine-6240.mjs');
const probe = join(directory, 'scripts/pr35-release-preflight.mjs');
if (!restored) {
  // Use an isolated copy with only synthetic data digests changed. No runtime switch or test trust root.
  mkdirSync(join(directory, 'src'));
  mkdirSync(join(directory, 'scripts'));
  for (const file of ['scripts/pr35-release-preflight.mjs', 'scripts/pr35-legacy-artwork-settlement.mjs',
    'src/export-group-inventory.mjs', 'src/pr35-legacy-artwork-settlement.mjs']) copyFileSync(new URL('../' + file, import.meta.url), join(directory, file));
  writeFileSync(validator, pinFixture(readFileSync(new URL('../src/quarantine-6240.mjs', import.meta.url), 'utf8')));
  const { checkDatabases } = await import(pathToFileURL(probe));
  const files = createDatabaseFixtures(directory);
  files.artworkWorker = join(directory, 'Artwork Worker.sqlite');
  copyFileSync(files.worker, files.artworkWorker);
  const check = () => checkDatabases(files, undefined, undefined, true);
  await assert.rejects(check(), /QUARANTINE_6240_REQUIRED/);
  using db = new DatabaseSync(files.worker);
  const start = workerSchema.indexOf('CREATE TABLE IF NOT EXISTS mockupify_writer_journal');
  const end = workerSchema.indexOf('CREATE TABLE IF NOT EXISTS mockupify_request_budget');
  assert.ok(start >= 0 && end > start);
  db.exec('DROP TABLE mockupify_writer_journal;' + workerSchema.slice(start, end));
  db.prepare('INSERT INTO mockupify_writer_journal VALUES (?,?,?,?,NULL,?)')
    .run(q.correlation, q.sku, q.batch, q.design, JSON.stringify(journal));
  const update = db.prepare('UPDATE mockupify_writer_journal SET body=?');
  for (const body of ['{', JSON.stringify({ ...journal, designId: q.design + 1 }),
    JSON.stringify({ ...journal, claims: { start_export: { ...journal.claims.start_export, requestDigest: '0'.repeat(64) } } })]) {
    update.run(body);
    await assert.rejects(check(), /JSON|IDENTITY_CHANGED/);
  }
  update.run(JSON.stringify(journal));
  await assert.rejects(check(), /HISTORY_CHANGED/);
  for (const { seq, ...event } of events) db.prepare('INSERT INTO mockupify_writer_events VALUES (?,?,?)')
    .run(seq, q.correlation, JSON.stringify(event));
  const result = await check();
  assert.ok(result.ok);
  assert.equal(result.checks.worker.blockers.unsettledMockupify, 1);
  assert.equal(result.checks.worker.quarantine.status, 'QUARANTINED_UNSETTLED');
  assert.equal(result.checks.artworkWorker.blockers.unsettledMockupify, 0);
  writeFileSync(join(directory, 'inputs.json'), JSON.stringify(files));
} else {
  using db = new DatabaseSync(join(restored, 'worker.sqlite'), { readOnly: true });
  const { verified6240 } = await import(pathToFileURL(validator));
  assert.equal(verified6240(db).status, 'QUARANTINED_UNSETTLED');
  assert.equal(db.prepare('SELECT body FROM mockupify_writer_journal').get().body, JSON.stringify(journal));
  assert.deepEqual(db.prepare('SELECT sequence, body FROM mockupify_writer_events ORDER BY sequence').all()
    .map(r => [r.sequence, r.body]), events.map(({ seq, ...event }) => [seq, JSON.stringify(event)]));
}
