import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Store } from '../dist/src/store.js';
import { FakeMockupify, prepare } from '../dist/test/mockupify-writer-fixture.js';

const { Store: BaselineStore } = await import(pathToFileURL(resolve(process.argv[2], 'dist/src/store.js')).href);
const dir = mkdtempSync(join(tmpdir(), 'tees4-pr31-group-rehearsal-'));
try {
  const path = join(dir, 'disposable.sqlite');
  const baseline = new BaselineStore(path);
  const id = await prepare(baseline, new FakeMockupify());
  const original = baseline.inspectMockupifyJournal(id);
  try {
    await baseline.verifyMockupifyDurability(dir);
    assert.equal(baseline.hasVerifiedMockupifyDurability(), true);
  } finally { baseline.close(); }
  const grouped = new Store(path, { existing: true });
  try {
    assert.equal((await grouped.migrateMockupifyExportGroups(dir, () => {})).migrated, true);
    assert.deepEqual(grouped.inspectMockupifyJournal(id), original);
    await grouped.verifyMockupifyDurability(dir);
    assert.equal(grouped.hasVerifiedMockupifyDurability(), true);
  } finally { grouped.close(); }
  const rollback = new BaselineStore(path, { existing: true });
  try {
    assert.deepEqual(rollback.inspectMockupifyJournal(id), original);
    assert.equal(rollback.hasVerifiedMockupifyDurability(), false);
    assert.throws(() => rollback.verifyMockupifyDurability(dir), { code: 'MOCKUPIFY_DURABILITY_VERIFICATION' });
  } finally { rollback.close(); }
  const reopened = new Store(path, { existing: true });
  try {
    assert.deepEqual(reopened.inspectMockupifyJournal(id), original);
    assert.equal(reopened.hasVerifiedMockupifyDurability(), true);
  } finally { reopened.close(); }
  console.log('PR31 preserved legacy readback and refused durability admission after grouped migration. No live operations ran.');
} finally { rmSync(dir, { recursive: true, force: true }); }
