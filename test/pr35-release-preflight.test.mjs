import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { checkDatabases, checkProviderEvidence, inventory, rehearseRestore, release, sha256, verifyManifest,
  workbookLock } from '../scripts/pr35-release-preflight.mjs';

const workbookId = '1UxdIY03ICu5t2G0fEo0nor6-giAEF4xdMuNEvYN_JMM';
const shopId = 'gid://shopify/Shop/1';
const schema = {
  worker: `
    CREATE TABLE jobs(claim_token TEXT, lease_until INTEGER);
    CREATE TABLE mockupify_writer_journal(product_sku TEXT, body TEXT);
    CREATE TABLE production_pipeline_control(id INTEGER, token TEXT, paused INTEGER);
    INSERT INTO production_pipeline_control VALUES (1,NULL,0);
    CREATE TABLE production_pipeline_rows(product_sku TEXT, body TEXT);
    CREATE TABLE shopify_sku_dispatches(id TEXT, plan_id TEXT, cancelled_before_send INTEGER);
    CREATE TABLE shopify_sku_events(plan_id TEXT, body TEXT);
    CREATE TABLE shopify_recovery_dispatches(operation_id TEXT);
    CREATE TABLE shopify_recovery_events(operation_id TEXT, body TEXT);
  `,
  workerQueue: `
    PRAGMA application_id = 1413829428; PRAGMA user_version = 3;
    CREATE TABLE production_scan(run INTEGER, status TEXT);
    CREATE TABLE production_discovery_owner(run INTEGER);
    CREATE TABLE production_queue(id INTEGER);
  `,
  artworkJournal: `
    CREATE TABLE artwork_upload_claims(destination_key TEXT, operation_id TEXT, reserved_id TEXT, verified_id TEXT, attempts INTEGER);
    CREATE TABLE artwork_runs(id INTEGER);
    CREATE TABLE artwork_workbook_owners(owner TEXT);
    CREATE TABLE artwork_workbook_uploads(owner TEXT, destination_key TEXT, operation_id TEXT, reserved_id TEXT);
    INSERT INTO artwork_workbook_owners VALUES ('historical owner');
    INSERT INTO artwork_upload_claims VALUES ('old artwork','attempt','existing ID','existing ID',1);
    INSERT INTO artwork_workbook_uploads VALUES ('historical owner','old artwork','attempt','existing ID');
  `,
  sheetCheckpoint: 'PRAGMA application_id = 0x54345143; PRAGMA user_version = 1; CREATE TABLE checkpoint(body TEXT);',
  shopifyIdentity: `
    PRAGMA application_id = 0x54344349; PRAGMA user_version = 1;
    CREATE TABLE identity_snapshot(product_count INTEGER);
    CREATE TABLE identity_products(id INTEGER);
    CREATE TABLE identity_keys(key TEXT);
  `,
};

function fixture(t) {
  const directory = mkdtempSync(join(realpathSync.native(tmpdir()), 'tees4-pr35-fixture-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const files = {};
  for (const [role, definition] of Object.entries(schema)) {
    files[role] = join(directory, role + '.sqlite');
    const db = new DatabaseSync(files[role]);
    try { db.exec(definition); }
    finally { db.close(); }
  }
  return { directory, files };
}

test('exact manifest rejects unexpected files, duplicate/unsafe paths and digest mismatches', async t => {
  const { directory } = fixture(t);
  const build = join(directory, 'dist');
  mkdirSync(join(build, 'src'), { recursive: true });
  writeFileSync(join(build, 'src/a.js'), 'reviewed');
  const files = await inventory(build);
  const manifest = { revision: release, count: 1, files };
  assert.equal((await verifyManifest(build, manifest, release)).ok, true);
  writeFileSync(join(build, 'src/b.js'), 'extra');
  writeFileSync(join(build, 'src/a.js'), 'changed');
  const result = await verifyManifest(build, manifest, release);
  assert.equal(result.ok, false);
  assert.deepEqual(result.mismatches, ['src/a.js']);
  assert.deepEqual(result.extra, ['src/b.js']);
  await assert.rejects(verifyManifest(build, { ...manifest, count: 2, files: [files[0], files[0]] }, release), /BUILD_MANIFEST_ENTRY/);
  await assert.rejects(verifyManifest(build, { ...manifest, files: [{ ...files[0], file: 'src/../a.js' }] }, release), /BUILD_MANIFEST_ENTRY/);
});

test('five online backups include committed WAL and pass disposable restore without touching sources', async t => {
  const { directory, files } = fixture(t);
  const writer = new DatabaseSync(files.sheetCheckpoint);
  try {
    writer.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; INSERT INTO checkpoint VALUES ('committed WAL evidence')");
    const destination = join(directory, 'backup');
    const readOnly = await checkDatabases(files);
    assert.equal(readOnly.ok, true);
    assert.equal(existsSync(destination), false);
    const result = await checkDatabases(files, destination);
    assert.equal(result.ok, true);
    assert.equal(result.receipts.length, 5);
    const copy = new DatabaseSync(join(destination, 'sheetCheckpoint.sqlite'), { readOnly: true });
    try { assert.equal(copy.prepare('SELECT body FROM checkpoint').get().body, 'committed WAL evidence'); }
    finally { copy.close(); }
    assert.deepEqual(await rehearseRestore(destination, result.receipts),
      { ok: true, restoredFiles: 5, integrity: 'ok', destination: 'disposable' });
    for (const receipt of result.receipts) assert.equal(receipt.sha256, await sha256(join(destination, receipt.file)));
    writeFileSync(join(destination, 'sheetCheckpoint.sqlite'), 'tampered');
    await assert.rejects(rehearseRestore(destination, result.receipts), /BACKUP_HASH_MISMATCH/);
  } finally { writer.close(); }
});

test('leases, artwork reservations, missing sidecars and unsettled provider writes create no backup', async t => {
  const { directory, files } = fixture(t);
  const worker = new DatabaseSync(files.worker);
  const artwork = new DatabaseSync(files.artworkJournal);
  worker.exec(`UPDATE production_pipeline_control SET token='held'; INSERT INTO jobs VALUES('held',23);
    INSERT INTO mockupify_writer_journal VALUES ('test','{"claims":{"start_export":{"state":"uncertain"}}}');
    INSERT INTO shopify_sku_dispatches VALUES ('d','p',0)`);
  artwork.exec("INSERT INTO artwork_upload_claims VALUES ('new artwork','attempt','reserved',NULL,1)");
  worker.close();
  artwork.close();
  rmSync(files.shopifyIdentity);
  const destination = join(directory, 'blocked');
  const result = await checkDatabases(files, destination);
  assert.equal(result.ok, false);
  assert.equal(result.checks.worker.blockers.pipelineLease, 1);
  assert.equal(result.checks.worker.blockers.jobLeases, 1);
  assert.equal(result.checks.worker.blockers.unsettledMockupify, 1);
  assert.equal(result.checks.worker.blockers.unsettledShopify, 1);
  assert.equal(result.checks.artworkJournal.blockers.pendingDrive, 1);
  assert.equal(result.checks.shopifyIdentity.missing, true);
  assert.equal(existsSync(destination), false);
});

test('rejects database aliases and wrong schemas before a backup directory exists', async t => {
  const { directory, files } = fixture(t);
  const destination = join(directory, 'blocked');
  await assert.rejects(checkDatabases({ ...files, artworkWorker: files.worker }, destination), /SQLITE_ALIAS/);
  const database = new DatabaseSync(files.sheetCheckpoint);
  database.exec('PRAGMA application_id = 1');
  database.close();
  await assert.rejects(checkDatabases(files, destination), /SQLITE_DATABASE_IDENTITY/);
  assert.equal(existsSync(destination), false);
});

test('provider evidence requires fresh exact scope and explicit complete counters', () => {
  const now = Date.parse('2026-12-23T16:00:00Z');
  const value = { schema: 1, revision: release, shopId, workbookId, reference: 'Fixture receipt', coverageComplete: true,
    observedAt: new Date(now).toISOString(), activeMockupifyExports: 0, unresolvedMockupifyClaims: 0,
    unsettledShopifyWrites: 0, unsettledDriveUploads: 0 };
  assert.equal(checkProviderEvidence(value, shopId, now).ok, true);
  assert.throws(() => checkProviderEvidence(value, shopId, now + 300_001), /PROVIDER_EVIDENCE_MISSING_STALE_OR_WRONG_SCOPE/);
  assert.throws(() => checkProviderEvidence({ ...value, unsettledShopifyWrites: 1 }, shopId, now), /PROVIDER_OPERATIONS_NOT_CLEAR/);
  assert.throws(() => checkProviderEvidence({ ...value, unsettledDriveUploads: undefined }, shopId, now),
    /PROVIDER_OPERATIONS_NOT_CLEAR/);
});

test('workbook lock readback preserves exact owners and rejects uncertain identities', () => {
  assert.equal(workbookLock({}).state, 'clear');
  const metadata = { metadataId: 2147483647, metadataKey: 'tees4_master_input_lock_v1', location: { spreadsheet: true },
    metadataValue: 'artwork:1797603442529:485a4afe-2d37-4bdc-ad8f-45262fbc3d61' };
  assert.equal(workbookLock({ matchedDeveloperMetadata: [{ developerMetadata: metadata }] }).owner, metadata.metadataValue);
  assert.throws(() => workbookLock({ matchedDeveloperMetadata: [{ developerMetadata: { ...metadata, metadataId: 1 } }] }),
    /WORKBOOK_LOCK_IDENTITY_UNVERIFIED/);
});

test('the pinned manifest enumerates every compiled runtime and test file for the authorized build', () => {
  const path = new URL('../config/pr35-release/c47-dist-win-node24.json', import.meta.url);
  const manifest = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/u, ''));
  assert.equal(manifest.revision, release);
  assert.equal(manifest.count, manifest.files.length);
  assert.equal(manifest.count, 192);
  assert.ok(manifest.files.some(item => item.file === 'src/production-cli.js'));
});

test('the installed PR 30 manifest pins all 188 files to the deployment revision', async t => {
  const path = new URL('../config/pr35-release/pr30-installed-artwork-dist.json', import.meta.url);
  const manifest = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/u, ''));
  const revision = '1d37c66c18774bdb58e640281462abbaf40eec1b';
  assert.equal(manifest.revision, revision);
  assert.equal(manifest.count, 188);
  assert.equal(new Set(manifest.files.map(file => file.file)).size, 188);
  const recovery = manifest.files.find(file => file.file === 'src/artwork-workbook-recovery.js');
  assert.ok(recovery);
  const { directory } = fixture(t);
  const dist = join(directory, 'dist');
  mkdirSync(join(dist, 'src'), { recursive: true });
  writeFileSync(join(dist, 'src', 'artwork-workbook-recovery.js'), 'different installed runtime');
  const result = await verifyManifest(dist, manifest, revision);
  assert.equal(result.ok, false);
  assert.deepEqual(result.mismatches, [recovery.file]);
  assert.equal(result.missing.length, 187);
  await assert.rejects(verifyManifest(dist, manifest, release), /BUILD_MANIFEST_IDENTITY/);
});
