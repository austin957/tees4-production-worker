import { quarantine6240 as held } from '../src/quarantine-6240.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkDatabases, checkProviderEvidence, inventory, release, sha256, verifyManifest,
  workbookLock } from '../scripts/pr35-release-preflight.mjs';
import { legacyDispatch, legacyDispatchIds, legacyRequestDigest, settlementDigest,
  verifiedLegacySettlement, verifiedWorkerLegacyDispatches } from '../scripts/pr35-legacy-artwork-settlement.mjs';

import { createDatabaseFixtures, schema } from './pr35-preflight-fixture.mjs';

const workbookId = '1UxdIY03ICu5t2G0fEo0nor6-giAEF4xdMuNEvYN_JMM';
const shopId = 'gid://shopify/Shop/1';
function fixture(t, close = () => {}) {
  const directory = mkdtempSync(join(realpathSync.native(tmpdir()), 'tees4-pr35-fixture-'));
  t.after(() => {
    close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { directory, files: createDatabaseFixtures(directory) };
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
    const input = join(directory, 'inputs.json');
    writeFileSync(input, JSON.stringify(files));
    const script = fileURLToPath(new URL('../scripts/pr35-release-preflight.mjs', import.meta.url));
    const result = JSON.parse(execFileSync(process.execPath,
      ['--disable-warning=ExperimentalWarning', script, 'backup-and-restore', input, destination], { encoding: 'utf8' }));
    assert.equal(result.ok, true);
    assert.equal(result.receipts.length, 5);
    const copy = new DatabaseSync(join(destination, 'sheetCheckpoint.sqlite'), { readOnly: true });
    try { assert.equal(copy.prepare('SELECT body FROM checkpoint').get().body, 'committed WAL evidence'); }
    finally { copy.close(); }
    assert.deepEqual(result.restore,
      { ok: true, restoredFiles: 5, integrity: 'ok', destination: 'disposable' });
    for (const receipt of result.receipts) assert.equal(receipt.sha256, await sha256(join(destination, receipt.file)));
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
  assert.equal(workbookLock({ spreadsheetId: workbookId }).state, 'clear');
  assert.throws(() => workbookLock({}), /WORKBOOK_LOCK_READ_UNVERIFIED/);
  assert.throws(() => workbookLock({ spreadsheetId: 'different' }), /WORKBOOK_LOCK_READ_UNVERIFIED/);
  assert.throws(() => workbookLock({ spreadsheetId: workbookId, developerMetadata: null }), /WORKBOOK_LOCK_READ_UNVERIFIED/);
  const metadata = { metadataId: 2147483647, metadataKey: 'tees4_master_input_lock_v1', location: { spreadsheet: true },
    visibility: 'DOCUMENT', metadataValue: 'artwork:1797603442529:485a4afe-2d37-4bdc-ad8f-45262fbc3d61' };
  const read = (...developerMetadata) => workbookLock({ spreadsheetId: workbookId, developerMetadata });
  const unrelated = { ...metadata, metadataId: 1, metadataKey: 'other' };
  assert.equal(read(unrelated).state, 'clear');
  assert.equal(read(unrelated, metadata).owner, metadata.metadataValue);
  assert.throws(() => read(metadata, metadata), /WORKBOOK_LOCK_READ_UNVERIFIED/);
  for (const change of [{ metadataId: 1 }, { metadataKey: 'other' }, { visibility: 'PROJECT' },
    { location: { sheetId: 1 } }, { metadataValue: 'different-owner-format' }]) {
    assert.throws(() => read({ ...metadata, ...change }), /WORKBOOK_LOCK_IDENTITY_UNVERIFIED/);
  }
});

test('the pinned manifest enumerates every compiled runtime and test file for the authorized build', () => {
  const path = new URL('../config/pr35-release/runtime-dist-win-node24.json', import.meta.url);
  const manifest = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/u, ''));
  assert.equal(manifest.revision, release);
  assert.equal(manifest.count, manifest.files.length);
  assert.equal(manifest.count, 203);
  for (const file of ['src/export-group-inventory.mjs', 'src/mockupify-group-schema.js', 'src/mockupify-group-transport.js', 'src/production-export-group.js', 'src/quarantine-6240.mjs', 'src/completed-export-archive.js', 'test/quarantine.test.js', 'src/mockupify-export-group-journal.js', 'src/mockupify-export-group.js', 'test/mockupify-export-group.test.js']) {
    assert.ok(manifest.files.some(item => item.file === file));
  }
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

function legacyFixture(t, target = legacyDispatch) {
  let worker, artwork;
  const { directory, files } = fixture(t, () => {
    artwork?.close();
    worker?.close();
  });
  files.artworkWorker = join(directory, 'legacy-artwork.sqlite');
  worker = new DatabaseSync(files.worker);
  artwork = new DatabaseSync(files.artworkWorker);
  artwork.exec(schema.worker);
  const variantCount = target.count;
  const dispatch = { id: target.dispatchId, planId: target.planId, approvalSequence: 4, claimedAt: 20 };
  const plan = {
    id: target.planId, shopId, productId: target.productGid, productSku: target.sku, bindingId: 'binding',
    provenance: { correlationId: target.correlationId, exportId: target.exportId },
    variants: Array.from({ length: variantCount }, (_, i) => ({
      variantId: 'gid://shopify/ProductVariant/' + (i + 1), color: 'Black', size: 'Size ' + i, targetSku: target.sku,
    })),
  };
  plan.requestDigest = legacyRequestDigest(plan.productId, plan.variants);
  const approvals = [{ sequence: 4, forLive: true, approvedAt: 10, expiresAt: 30 }];
  const claimed = { event: 'claimed', dispatchId: dispatch.id, approvalSequence: 4, at: 20, live: {} };
  const response = { event: 'shopify_response', dispatchId: dispatch.id, at: 21, response: {
    httpStatus: 200, productId: plan.productId, userErrors: [], variants: plan.variants.map(v => ({ id: v.variantId, sku: v.targetSku })),
  } };
  const readback = { event: 'readback', at: 22, dispatchId: dispatch.id, status: 'AWAITING_HEXTOM', hextomPauseVerified: true,
    variants: plan.variants.map(v => ({ variantId: v.variantId, observedSku: v.targetSku, status: 'AT_TARGET' })) };
  const original = [{ event: 'approved', at: 10, approvalSequence: 4 }, claimed, response, readback];
  const binding = { id: plan.bindingId };
  const journal = { exportId: target.exportId };
  const history = [{ event: 'mockupify_export_read' }];
  const durableHashes = {
    dispatch: settlementDigest(dispatch), skuJournal: settlementDigest({ plan, approvals, events: original }),
    binding: settlementDigest(binding), exportJournal: settlementDigest(journal), exportHistory: settlementDigest(history),
  };
  const shopifyDigest = '1'.repeat(64);
  const evidenceDigest = settlementDigest({ target, durableHashes, shopifyDigest });
  const receipt = { event: 'legacy_dispatch_terminal_acknowledged', dispatchId: dispatch.id, productGid: plan.productId,
    exportId: target.exportId, evidenceDigest, shopifyDigest, durableHashes, backupSha256: '2'.repeat(64), at: 23 };
  for (const db of [worker, artwork]) {
    db.exec(`DROP TABLE shopify_sku_dispatches; DROP TABLE shopify_sku_events; DROP TABLE mockupify_writer_journal;
      CREATE TABLE shopify_sku_dispatches(id,plan_id,approval_sequence,shop_id,product_id,claimed_at,cancelled_before_send);
      CREATE TABLE shopify_sku_plans(id,body); CREATE TABLE shopify_sku_approvals(sequence,plan_id,body);
      CREATE TABLE shopify_sku_events(sequence,plan_id,body); CREATE TABLE product_bindings(id,body);
      CREATE TABLE mockupify_writer_journal(correlation_id,product_sku,body); CREATE TABLE mockupify_writer_events(sequence,correlation_id,body);`);
    db.prepare('INSERT INTO shopify_sku_dispatches VALUES (?,?,?,?,?,?,0)').run(dispatch.id, dispatch.planId, 4, shopId, plan.productId, 20);
    db.prepare('INSERT INTO shopify_sku_plans VALUES (?,?)').run(plan.id, JSON.stringify(plan));
    db.prepare('INSERT INTO shopify_sku_approvals VALUES (4,?,?)').run(plan.id, JSON.stringify(approvals[0]));
    [...original, receipt].forEach((event, i) => db.prepare('INSERT INTO shopify_sku_events VALUES (?,?,?)')
      .run(i + 1, plan.id, JSON.stringify(event)));
    db.prepare('INSERT INTO product_bindings VALUES (?,?)').run(plan.bindingId, JSON.stringify(binding));
    db.prepare('INSERT INTO mockupify_writer_journal VALUES (?,?,?)').run(target.correlationId, target.sku, JSON.stringify(journal));
    db.prepare('INSERT INTO mockupify_writer_events VALUES (1,?,?)').run(target.correlationId, JSON.stringify(history[0]));
  }
  const editEvent = (db, sequence, changes) => {
    const old = JSON.parse(db.prepare('SELECT body FROM shopify_sku_events WHERE sequence=?').get(sequence).body);
    db.prepare('UPDATE shopify_sku_events SET body=? WHERE sequence=?').run(JSON.stringify({ ...old, ...changes }), sequence);
  };
  const evidence = { shopId, requestDigest: plan.requestDigest, shopifyDigest, evidenceDigest };
  const verified = () => verifiedLegacySettlement(worker, artwork, target, evidence);
  return { worker, artwork, verified, editEvent, readback, receipt, directory, files, evidence };
}

const workerReceiptCases = [
  ['missing terminal receipt', db => db.exec('DELETE FROM shopify_sku_events WHERE sequence=5')],
  ['duplicate terminal receipt', db => db.exec('INSERT INTO shopify_sku_events SELECT 6,plan_id,body FROM shopify_sku_events WHERE sequence=5')],
  ['mismatched terminal receipt', (db, f) => f.editEvent(db, 5, { productGid: 'gid://shopify/Product/1' })],
  ['uncertain Shopify result', (db, f) => f.editEvent(db, 3, { event: 'dispatch_error' })],
];

test('both pinned Worker dispatch identities require independently verified Worker receipts', async t => {
  for (const [index, dispatchId] of legacyDispatchIds.slice(1).entries()) {
    await t.test(dispatchId, async caseTest => {
      const target = { ...legacyDispatch, dispatchId, count: index === 0 ? 18 : 9 };
      await caseTest.test('verified Worker receipt works without a companion', testCase => {
        const f = legacyFixture(testCase, target);
        assert.deepEqual(verifiedWorkerLegacyDispatches(f.worker, [{ target, pin: f.evidence }]), [dispatchId]);
        assert.deepEqual(verifiedWorkerLegacyDispatches(f.worker), []);
      });
      for (const [reason, change] of workerReceiptCases) {
        await caseTest.test(reason, testCase => {
          const f = legacyFixture(testCase, target);
          change(f.worker, f);
          assert.deepEqual(verifiedWorkerLegacyDispatches(f.worker, [{ target, pin: f.evidence }]), []);
        });
      }
    });
  }
});

test('legacy preflight recognizes exactly matching paired receipts and all 140 verified variants', t => {
  const f = legacyFixture(t);
  f.editEvent(f.artwork, 5, { at: 24, backupSha256: '3'.repeat(64) });
  assert.equal(f.verified(), true);
});

test('legacy preflight keeps a missing Artwork terminal receipt unresolved', t => {
  const f = legacyFixture(t);
  f.artwork.exec('DELETE FROM shopify_sku_events WHERE sequence=5');
  assert.equal(f.verified(), false);
});

test('legacy preflight requires exactly one independent Worker acknowledgment', t => {
  const f = legacyFixture(t);
  f.worker.exec('INSERT INTO shopify_sku_events SELECT 6,plan_id,body FROM shopify_sku_events WHERE sequence=5');
  assert.equal(f.verified(), false);
  f.worker.exec('DELETE FROM shopify_sku_events WHERE sequence IN (5,6)');
  assert.equal(f.verified(), false);
});

test('legacy preflight rejects a wrong product or dispatch ID despite a receipt', t => {
  const f = legacyFixture(t);
  f.editEvent(f.artwork, 5, { productGid: 'gid://shopify/Product/2' });
  assert.equal(f.verified(), false);
  f.editEvent(f.artwork, 5, { productGid: legacyDispatch.productGid, dispatchId: 'different-dispatch' });
  assert.equal(f.verified(), false);
});

test('legacy preflight rejects a changed original payload and request digest', t => {
  const f = legacyFixture(t);
  const original = f.artwork.prepare('SELECT body FROM shopify_sku_plans').get().body;
  f.artwork.prepare("UPDATE shopify_sku_plans SET body=json_set(body,'$.variants[0].targetSku','wrong')").run();
  assert.equal(f.verified(), false);
  f.artwork.prepare("UPDATE shopify_sku_plans SET body=json_set(?,'$.requestDigest','wrong')").run(original);
  assert.equal(f.verified(), false);
});

test('legacy preflight rejects a different evidence digest, Shopify snapshot, or durable journal hash', t => {
  const f = legacyFixture(t);
  f.editEvent(f.artwork, 5, { evidenceDigest: '3'.repeat(64) });
  assert.equal(f.verified(), false);
  f.editEvent(f.artwork, 5, { ...f.receipt, shopifyDigest: '4'.repeat(64) });
  assert.equal(f.verified(), false);
  f.editEvent(f.artwork, 5, { ...f.receipt, durableHashes: { ...f.receipt.durableHashes, exportHistory: '5'.repeat(64) } });
  assert.equal(f.verified(), false);
});

test('legacy preflight rejects fewer than 140 readbacks, duplicates, and contradictory dispatch events', async t => {
  const f = legacyFixture(t);
  f.editEvent(f.artwork, 4, { variants: f.readback.variants.slice(1) });
  assert.equal(f.verified(), false);
  f.editEvent(f.artwork, 4, { variants: [f.readback.variants[1], ...f.readback.variants.slice(1)] });
  assert.equal(f.verified(), false);
  f.editEvent(f.artwork, 4, { variants: f.readback.variants });
  f.artwork.prepare('INSERT INTO shopify_sku_events VALUES (6,?,?)').run(legacyDispatch.planId,
    JSON.stringify({ event: 'dispatch_error', dispatchId: legacyDispatch.dispatchId }));
  assert.equal(f.verified(), false);

  const { directory, files } = fixture(t);
  const worker = new DatabaseSync(files.worker);
  try {
    worker.prepare('INSERT INTO shopify_sku_dispatches VALUES (?,?,0)').run(legacyDispatch.dispatchId, legacyDispatch.planId);
    worker.prepare('INSERT INTO shopify_sku_events VALUES (?,?)').run(legacyDispatch.planId,
      JSON.stringify({ event: 'readback', status: 'VERIFIED_COMPLETE', dispatchId: legacyDispatch.dispatchId }));
  } finally { worker.close(); }
  const destination = join(directory, 'blocked');
  const result = await checkDatabases(files, destination);
  assert.equal(result.ok, false);
  assert.equal(result.checks.worker.blockers.unsettledShopify, 1);
  assert.equal(existsSync(destination), false);
});

test('five-database backup and restore verifies the paired legacy Shopify receipts throughout', async t => {
  const f = legacyFixture(t);
  f.worker.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0');
  f.worker.exec('PRAGMA user_version=12');
  f.artwork.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0');
  f.editEvent(f.artwork, 5, { backupSha256: '3'.repeat(64) });
  const destination = join(f.directory, 'backup');
  const result = await checkDatabases(f.files, destination, f.evidence);
  assert.equal(result.checks.worker.userVersion, 12);
  assert.deepEqual(fs.readdirSync(destination).sort(), result.receipts.map(r=>r.file).sort());
  assert.equal(result.ok, true);
  assert.equal(result.checks.worker.blockers.unsettledShopify, 0);
  assert.equal(result.checks.artworkWorker.blockers.unsettledShopify, 0);
  assert.deepEqual(result.restore, { ok: true, restoredFiles: 5, integrity: 'ok', destination: 'disposable' });
  assert.deepEqual(result.receipts.map(receipt => receipt.name), ['worker', 'workerQueue', 'artworkJournal', 'sheetCheckpoint', 'shopifyIdentity']);
  for (const receipt of result.receipts) assert.equal(receipt.sha256, await sha256(join(destination, receipt.file)));
  assert.equal(existsSync(join(destination, 'NOT-VERIFIED.txt')), false);
});

const rejectedBackupEvidence = [
  ['missing companion database', f => { f.files.artworkWorker = join(f.directory, 'missing.sqlite'); }],
  ['missing terminal receipt', f => f.artwork.exec('DELETE FROM shopify_sku_events WHERE sequence=5')],
  ['mismatched receipt', f => f.editEvent(f.artwork, 5, { productGid: 'gid://shopify/Product/1' })],
  ['duplicate receipt', f => f.artwork.exec('INSERT INTO shopify_sku_events SELECT 6,plan_id,body FROM shopify_sku_events WHERE sequence=5')],
  ['incomplete SKU verification', f => f.editEvent(f.artwork, 4, { variants: f.readback.variants.slice(1) })],
  ['uncertain Shopify operation', f => f.artwork.prepare('INSERT INTO shopify_sku_dispatches VALUES (?,?,?,?,?,?,0)')
    .run('uncertain', 'another-plan', 4, shopId, legacyDispatch.productGid, 20)],
];

for (const [reason, change] of rejectedBackupEvidence) {
  test('paired backup blocks ' + reason, async t => {
    const f = legacyFixture(t);
    change(f);
    const destination = join(f.directory, 'backup');
    const result = await checkDatabases(f.files, destination, f.evidence);
    assert.equal(result.ok, false);
    assert.deepEqual(result.receipts, []);
    assert.equal(result.restore, undefined);
    assert.equal(existsSync(destination), false);
  });
}

function interceptDisposableCopy(t, effect) {
  const copy = fs.copyFileSync;
  const replacement = t.mock.method(fs, 'copyFileSync', (source, destination) => {
    copy(source, destination);
    if (source.endsWith('shopifyIdentity.sqlite')) effect(destination);
  });
  syncBuiltinESMExports();
  t.after(() => {
    replacement.mock.restore();
    syncBuiltinESMExports();
  });
}

test('a companion commit during disposable restore invalidates all five backups', async t => {
  const f = legacyFixture(t);
  f.artwork.exec('PRAGMA journal_mode=WAL');
  interceptDisposableCopy(t, () => f.editEvent(f.artwork, 5, { backupSha256: '4'.repeat(64) }));
  const destination = join(f.directory, 'backup');
  await assert.rejects(checkDatabases(f.files, destination, f.evidence), /artworkWorker: SOURCE_CHANGED_DURING_PREFLIGHT/);
  assert.match(readFileSync(join(destination, 'NOT-VERIFIED.txt'), 'utf8'), /Do not use/);
  assert.equal(existsSync(join(destination, 'backup-receipts.json')), false);
});

test('a disposable restore hash failure marks the backup set NOT-VERIFIED', async t => {
  const f = legacyFixture(t);
  interceptDisposableCopy(t, file => writeFileSync(file, 'damaged disposable copy'));
  const destination = join(f.directory, 'backup');
  await assert.rejects(checkDatabases(f.files, destination, f.evidence), /RESTORE_HASH_MISMATCH/);
  assert.match(readFileSync(join(destination, 'NOT-VERIFIED.txt'), 'utf8'), /Do not use/);
  assert.equal(existsSync(join(destination, 'backup-receipts.json')), false);
});

test('6240 preflight exception preserves raw counts and requires every pin', async t => {
  const now = Date.now();
  const value = { schema: 1, revision: release, shopId: held.shop, workbookId, reference: 'Synthetic', coverageComplete: true,
    observedAt: new Date(now).toISOString(), activeMockupifyExports: 0, unresolvedMockupifyClaims: 1,
    unsettledShopifyWrites: 0, unsettledDriveUploads: 0, quarantine: { ...held },
    evidence: { pairedSettlement: true, shopify: { quarantinedVariants: held.variants },
      mockupify: { historicalExportAbsent: true, pages: 2, total: 101, active: [] } } };
  const check = patch => checkProviderEvidence({ ...value, ...patch }, held.shop, now);
  assert.equal(check({}).unresolvedMockupifyClaims, 1);
  for (const key of Object.keys(held)) {
    assert.throws(() => check({ quarantine: { ...held, [key]: String(held[key]) + 'x' } }), /QUARANTINE/);
  }
  for (const patch of [{ unresolvedMockupifyClaims: 0 }, { unresolvedMockupifyClaims: 2 }, { activeMockupifyExports: 1 },
    { unsettledShopifyWrites: 1 }, { unsettledDriveUploads: 1 }, { coverageComplete: false }, { quarantine: undefined },
    { evidence: {} }, { evidence: { ...value.evidence, mockupify: { ...value.evidence.mockupify, historicalExportAbsent: false } } }]) {
    assert.throws(() => check(patch));
  }
  const { files } = fixture(t);
  await assert.rejects(checkDatabases(files, undefined, undefined, true), /QUARANTINE_6240_REQUIRED/);
});
