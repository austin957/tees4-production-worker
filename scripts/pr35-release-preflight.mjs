import { groupInventory } from '../src/export-group-inventory.mjs';
import { verified6240, quarantine6240 } from '../src/quarantine-6240.mjs';
import { createHash } from 'node:crypto';
import { closeSync, copyFileSync, createReadStream, existsSync, fsyncSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync,
  readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { legacyDispatch, legacyDispatchIds, legacyEvidence, verifiedLegacySettlement,
  verifiedHistoricalSheetHolds, verifiedWorkerLegacyDispatches } from './pr35-legacy-artwork-settlement.mjs';

export const release = 'e4db5c54a8c783b0e0068dfce374f15c30ec9745';
export const rollback = 'fd36bc787430ac356de261b524ac390668c1505a';
const workbook = '1UxdIY03ICu5t2G0fEo0nor6-giAEF4xdMuNEvYN_JMM';
const required = ['worker', 'workerQueue', 'artworkJournal', 'sheetCheckpoint', 'shopifyIdentity'];
const auxiliary = ['artworkWorker', 'artworkQueue'];
const fingerprint = /^[a-f0-9]{64}$/iu;
const sqliteKinds = {
  worker: ['jobs', 'mockupify_writer_journal', 'production_pipeline_control', 'production_pipeline_rows',
    'shopify_sku_dispatches', 'shopify_sku_events', 'shopify_recovery_dispatches', 'shopify_recovery_events'],
  workerQueue: ['production_scan', 'production_discovery_owner', 'production_queue'],
  artworkJournal: ['artwork_upload_claims', 'artwork_runs', 'artwork_workbook_owners', 'artwork_workbook_uploads'],
  sheetCheckpoint: ['checkpoint'],
  shopifyIdentity: ['identity_snapshot', 'identity_products', 'identity_keys'],
};

function requireThat(condition, reason) {
  if (!condition) throw new Error(reason);
}

export const readJson = path => JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/u, ''));

export async function sha256(path) {
  const hash = createHash('sha256');
  for await (const block of createReadStream(path)) hash.update(block);
  return hash.digest('hex');
}

function samePath(left, right) {
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function ordinaryPath(path, directory) {
  requireThat(typeof path === 'string' && isAbsolute(path), 'ABSOLUTE_PATH_REQUIRED');
  const file = lstatSync(path);
  requireThat((directory ? file.isDirectory() : file.isFile() && file.nlink === 1) &&
    !file.isSymbolicLink() && samePath(realpathSync.native(path), resolve(path)), 'ORDINARY_PATH_REQUIRED');
  return resolve(path);
}

export async function inventory(path) {
  const root = ordinaryPath(path, true);
  const files = [];
  async function walk(directory) {
    for (const name of readdirSync(directory).sort()) {
      const file = join(directory, name);
      if (lstatSync(file).isDirectory()) await walk(ordinaryPath(file, true));
      else {
        ordinaryPath(file, false);
        files.push({ file: relative(root, file).split(sep).join('/'), sha256: await sha256(file) });
      }
    }
  }
  await walk(root);
  return files.sort((a, b) => a.file.localeCompare(b.file, 'en'));
}

export async function verifyManifest(build, manifest, revision) {
  const document = Array.isArray(manifest) && revision === rollback ?
    { revision: rollback, count: manifest.length, files: manifest } : manifest;
  requireThat(document?.revision === revision && Array.isArray(document.files) &&
    document.count === document.files.length && document.count > 0, 'BUILD_MANIFEST_IDENTITY');
  const expected = new Map();
  for (const item of document.files) {
    const file = item?.file?.replaceAll('\\', '/');
    requireThat(typeof file === 'string' && /^(?:src|test)\//u.test(file) &&
      file.split('/').every(part => part && part !== '.' && part !== '..' && !/[:*?\p{Cc}]/u.test(part)) &&
      fingerprint.test(item.sha256) && !expected.has(file.toLowerCase()), 'BUILD_MANIFEST_ENTRY');
    expected.set(file.toLowerCase(), { file, sha256: item.sha256.toLowerCase() });
  }
  const actual = await inventory(build);
  const actualPaths = new Set(actual.map(item => item.file.toLowerCase()));
  const missing = [...expected].filter(([key]) => !actualPaths.has(key)).map(([, value]) => value.file);
  const extra = actual.filter(item => !expected.has(item.file.toLowerCase())).map(item => item.file);
  const mismatches = actual.filter(item => {
    const entry = expected.get(item.file.toLowerCase());
    return entry && (entry.file !== item.file || entry.sha256 !== item.sha256);
  }).map(item => item.file);
  return { revision, expectedCount: document.count, actualCount: actual.length, missing, extra, mismatches,
    ok: !missing.length && !extra.length && !mismatches.length && actual.length === document.count };
}

const pragma = (db, name) => db.prepare('PRAGMA ' + name).get()[name];
const count = (db, query) => Number(db.prepare(query).get().total);
const applicationIds = { workerQueue: 0x54455334, sheetCheckpoint: 0x54345143, shopifyIdentity: 0x54344349 };
const actualKind = name => ({ artworkWorker: 'worker', artworkQueue: 'workerQueue' }[name] ?? name);
const tableRows = db => db.prepare("SELECT name, sql FROM sqlite_schema WHERE type = 'table' AND name NOT GLOB 'sqlite_*' ORDER BY name").all()
  .map(({ name, sql }) => ({ name, sql, count: count(db, 'SELECT COUNT(*) AS total FROM "' + name.replaceAll('"', '""') + '"') }));

function inspectDatabase(db, name, settledDispatches = []) {
  const kind = actualKind(name);
  const applicationId = pragma(db, 'application_id');
  const userVersion = pragma(db, 'user_version');
  const integrity = db.prepare('PRAGMA integrity_check').all();
  requireThat(integrity.length === 1 && integrity[0].integrity_check === 'ok' &&
    !db.prepare('PRAGMA foreign_key_check').get(), name + ': SQLITE_INTEGRITY');
  const tables = tableRows(db);
  requireThat(sqliteKinds[kind].every(requiredTable => tables.some(table => table.name === requiredTable)), name + ': SQLITE_SCHEMA');
  if (applicationIds[kind] !== undefined) requireThat(applicationId === applicationIds[kind] &&
    userVersion === (kind === 'workerQueue' ? 3 : 1), name + ': SQLITE_DATABASE_IDENTITY');
  const blockers = {};
  let isolatedGroups;
  if (kind === 'worker') {
    const groups = groupInventory(db);
    if (groups) {
      isolatedGroups = groups.quarantined;
      blockers.incompleteGroupChildren = groups.incomplete;
      blockers.uncertainGroupClaims = groups.uncertain;
    }
    const historicalHolds = name === 'worker' && db.prepare(
      "SELECT 1 FROM pragma_table_info('mockupify_writer_journal') WHERE name='correlation_id'").get() ?
      verifiedHistoricalSheetHolds(db, settledDispatches) : [];
    const control = db.prepare('SELECT token IS NOT NULL AS held, paused FROM production_pipeline_control WHERE id=1').get();
    requireThat(control && [0, 1].includes(control.paused), name + ': SQLITE_PIPELINE_CONTROL');
    blockers.pipelineLease = control.held;
    blockers.pipelinePaused = control.paused;
    blockers.jobLeases = count(db, 'SELECT COUNT(*) AS total FROM jobs WHERE claim_token IS NOT NULL OR lease_until IS NOT NULL');
    blockers.unsettledMockupify = db.prepare('SELECT body FROM mockupify_writer_journal').all().filter(({ body }) => {
      const journal = JSON.parse(body);
      return Object.values(journal.claims ?? {}).some(claim => !['acknowledged', 'recovered'].includes(claim.state)) ||
        (journal.claims?.start_export && !journal.exportTerminal) ||
        ((journal.directFinalization || journal.skuHandoff || journal.trackedCompletion) && !journal.trackedCompletion?.completedAt &&
          !historicalHolds.includes(journal.plan?.correlation?.correlationId));
    }).length;
    blockers.unsettledWorkbook = count(db, `SELECT COUNT(*) AS total FROM production_pipeline_rows p
      WHERE json_type(p.body, '$.completionClaim') IS NOT NULL AND json_extract(p.body, '$.stages.completed') IS NULL
      AND NOT EXISTS (SELECT 1 FROM mockupify_writer_journal m WHERE m.product_sku = p.product_sku
        AND json_extract(m.body, '$.trackedCompletion.completedAt') IS NOT NULL)`);
    blockers.unsettledShopify = Number(db.prepare(`SELECT COUNT(*) AS total FROM shopify_sku_dispatches d WHERE
      (d.id IN (SELECT value FROM json_each(?)) AND d.id NOT IN (SELECT value FROM json_each(?)))
      OR (d.id NOT IN (SELECT value FROM json_each(?)) AND d.cancelled_before_send = 0
      AND NOT EXISTS (SELECT 1 FROM shopify_sku_events e WHERE e.plan_id = d.plan_id AND json_extract(e.body, '$.dispatchId') = d.id
      AND json_extract(e.body, '$.event') = 'readback' AND json_extract(e.body, '$.status') IN ('VERIFIED_COMPLETE','VERIFIED_REJECTED')))`)
      .get(JSON.stringify(legacyDispatchIds), JSON.stringify(settledDispatches), JSON.stringify(legacyDispatchIds)).total);
    blockers.unsettledShopifyRecovery = count(db, `SELECT COUNT(*) AS total FROM shopify_recovery_dispatches d WHERE NOT EXISTS
      (SELECT 1 FROM shopify_recovery_events e WHERE e.operation_id = d.operation_id AND json_extract(e.body, '$.event') = 'verified_complete')`);
  } else if (kind === 'workerQueue') {
    blockers.discoveryRunning = count(db, "SELECT COUNT(*) AS total FROM production_scan WHERE status = 'running'");
    blockers.discoveryOwners = count(db, `SELECT COUNT(*) AS total FROM production_discovery_owner o
      JOIN production_scan s ON s.run = o.run WHERE s.status = 'running'`);
  } else if (kind === 'artworkJournal') {
    // PR #30 keeps historical owner rows and upload evidence after release.
    // The live metadata check supplies current ownership.
    blockers.workbookUploads = count(db, `SELECT COUNT(*) AS total FROM artwork_workbook_uploads u
      LEFT JOIN artwork_upload_claims c USING(destination_key) WHERE
      c.verified_id IS NOT u.reserved_id OR c.operation_id IS NOT u.operation_id OR c.reserved_id IS NOT u.reserved_id`);
    blockers.pendingDrive = count(db, `SELECT COUNT(*) AS total FROM artwork_upload_claims WHERE
      (verified_id IS NULL AND (attempts > 0 OR reserved_id IS NOT NULL)) OR
      (reserved_id IS NOT NULL AND verified_id IS NOT NULL AND reserved_id <> verified_id)`);
  } else if (kind === 'shopifyIdentity') {
    blockers.incompleteProjection = count(db, `SELECT COUNT(*) AS total FROM identity_snapshot
      WHERE product_count <> (SELECT COUNT(*) FROM identity_products)`);
    if (tables.find(table => table.name === 'identity_snapshot').count === 0 &&
        tables.some(table => table.name !== 'identity_snapshot' && table.count > 0)) blockers.incompleteProjection++;
  }
  const quarantine = name === 'worker' ? verified6240(db) : undefined;
  const ok = Object.entries(blockers).every(([key, value]) =>
    value === (key === 'unsettledMockupify' && quarantine ? 1 : 0));
  return { applicationId, userVersion, tables, blockers, integrity: 'ok', ok, ...(isolatedGroups?.length ? { isolatedGroups } : {}), ...(quarantine ? { quarantine } : {}) };
}

function requireStandalone(path) {
  for (const suffix of ['-wal','-shm','-journal']) {
    requireThat(!lstatSync(path + suffix, { throwIfNoEntry: false }), 'BACKUP_SIDECAR_PRESENT');
  }
}

function readOnlyDatabase(path, detached = false) {
  const url = pathToFileURL(path);
  url.searchParams.set('mode', 'ro');
  // Completed, private copies only. Live sources must always see their WAL.
  if (detached) {
    requireStandalone(path);
    url.searchParams.set('immutable', '1');
  }
  return new DatabaseSync(url, { readOnly: true, timeout: 5000 });
}

function databaseIdentity(path) {
  const info = statSync(ordinaryPath(path, false), { bigint: true });
  requireThat(info.ino, 'SQLITE_FILE_IDENTITY_UNAVAILABLE');
  return String(info.dev) + ':' + String(info.ino);
}

export async function checkDatabases(paths, destination, settlementEvidence = legacyEvidence, require6240 = false) {
  const checks = {};
  const opened = [];
  const receipts = [];
  let backupDirectoryCreated = false;
  let restore;
  try {
    const identities = new Set();
    for (const name of [...required, ...auxiliary.filter(name => paths[name] !== undefined)]) {
      const path = paths[name];
      if (typeof path !== 'string' || !existsSync(path)) {
        checks[name] = { ok: false, missing: true };
        continue;
      }
      const fullPath = ordinaryPath(path, false);
      const identity = databaseIdentity(fullPath);
      requireThat(!identities.has(identity), 'SQLITE_ALIAS: ' + name);
      identities.add(identity);
      const db = readOnlyDatabase(fullPath);
      const entry = { name, fullPath, db, identity, version: pragma(db, 'data_version') };
      opened.push(entry);
      db.exec('BEGIN');
    }
    const worker = opened.find(entry => entry.name === 'worker')?.db;
    const artworkWorker = opened.find(entry => entry.name === 'artworkWorker')?.db;
    const pairedDispatches = db => verifiedLegacySettlement(db, artworkWorker, legacyDispatch, settlementEvidence) ?
      [legacyDispatch.dispatchId] : [];
    const workerDispatches = db => [...pairedDispatches(db), ...verifiedWorkerLegacyDispatches(db)];
    const settledDispatches = workerDispatches(worker);
    for (const { name, db } of opened) {
      checks[name] = inspectDatabase(db, name, name === 'worker' ? settledDispatches :
        name === 'artworkWorker' && settledDispatches.includes(legacyDispatch.dispatchId) ? [legacyDispatch.dispatchId] : []);
    }
    if (require6240) requireThat(checks.worker.quarantine === quarantine6240, 'QUARANTINE_6240_REQUIRED');
    const ready = Object.values(checks).every(check => check.ok);
    if (destination && ready) {
      const parent = ordinaryPath(dirname(destination), true);
      requireThat(isAbsolute(destination) && samePath(parent, resolve(dirname(destination))) &&
        !existsSync(destination), 'NEW_BACKUP_DIRECTORY_REQUIRED');
      mkdirSync(destination, { mode: 0o700 });
      backupDirectoryCreated = true;
      for (const { name, db } of opened.filter(entry => required.includes(entry.name))) {
        const file = join(destination, name + '.sqlite');
        await backup(db, file);
        const handle = openSync(file, 'r+');
        try { fsyncSync(handle); }
        finally { closeSync(handle); }
        const copied = readOnlyDatabase(file, true);
        try {
          const copySettlement = name === 'worker' ? workerDispatches(copied) : [];
          requireThat(name !== 'worker' || isDeepStrictEqual(copySettlement, settledDispatches), 'WORKER_BACKUP_SETTLEMENT_CHANGED');
          requireThat(isDeepStrictEqual(inspectDatabase(copied, name, copySettlement), checks[name]), name + ': BACKUP_READBACK_CHANGED');
        } finally { copied.close(); }
        requireStandalone(file);
        receipts.push({ name, file: name + '.sqlite', bytes: statSync(file).size, sha256: await sha256(file) });
      }
      restore = await rehearseRestore(destination, receipts, workerDispatches, settledDispatches);
    }
    // data_version must be read outside the snapshot on the same connections.
    // Keep the companion pinned until all five restored copies have been checked.
    for (const entry of opened) entry.db.exec('COMMIT');
    for (const entry of opened) {
      requireThat(pragma(entry.db, 'data_version') === entry.version && databaseIdentity(entry.fullPath) === entry.identity,
        entry.name + ': SOURCE_CHANGED_DURING_PREFLIGHT');
    }
    return { ok: ready, checks, receipts, restore };
  } catch (error) {
    if (backupDirectoryCreated) writeFileSync(join(destination, 'NOT-VERIFIED.txt'), 'The preflight failed. Do not use this backup set.\n', { flag: 'wx' });
    throw error;
  } finally {
    for (const { db } of opened.reverse()) db.close();
  }
}

async function rehearseRestore(backupDirectory, receipts, workerDispatches, settledDispatches) {
  const dir = ordinaryPath(backupDirectory, true);
  requireThat(!existsSync(join(dir, 'NOT-VERIFIED.txt')) && receipts.length === required.length &&
    new Set(receipts.map(receipt => receipt.name)).size === required.length, 'INCOMPLETE_RESTORE_SET');
  const root = mkdtempSync(join(tmpdir(), 'tees4-pr35-restore-'));
  try {
    for (const receipt of receipts) {
      requireThat(required.includes(receipt.name) && receipt.file === receipt.name + '.sqlite', 'RESTORE_FILE_IDENTITY');
      const source = ordinaryPath(join(dir, receipt.file), false);
      requireStandalone(source);
      requireThat(await sha256(source) === receipt.sha256 && statSync(source).size === receipt.bytes, receipt.name + ': BACKUP_HASH_MISMATCH');
      const restored = join(root, receipt.file);
      copyFileSync(source, restored);
      requireThat(await sha256(restored) === receipt.sha256, receipt.name + ': RESTORE_HASH_MISMATCH');
      const database = readOnlyDatabase(restored, true);
      try {
        const restoredSettlement = receipt.name === 'worker' ? workerDispatches(database) : [];
        requireThat(receipt.name !== 'worker' || isDeepStrictEqual(restoredSettlement, settledDispatches),
          'WORKER_RESTORE_SETTLEMENT_CHANGED');
        requireThat(inspectDatabase(database, receipt.name, restoredSettlement).ok, receipt.name + ': RESTORE_CHECK_FAILED');
      }
      finally { database.close(); }
      requireStandalone(restored);
      requireStandalone(source);
    }
    return { ok: true, restoredFiles: receipts.length, integrity: 'ok', destination: 'disposable' };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export function checkProviderEvidence(value, shopId, now = Date.now()) {
  const observedAt = Date.parse(value?.observedAt);
  requireThat(value?.schema === 1 && value?.revision === release && value?.shopId === shopId && value?.workbookId === workbook &&
    typeof value.reference === 'string' && value.reference.trim() && Number.isFinite(observedAt) &&
    observedAt <= now && now - observedAt <= 5 * 60_000, 'PROVIDER_EVIDENCE_MISSING_STALE_OR_WRONG_SCOPE');
  const counters = ['activeMockupifyExports', 'unresolvedMockupifyClaims', 'unsettledShopifyWrites', 'unsettledDriveUploads'];
  const quarantine = value.quarantine;
  const exports = value.evidence?.mockupify;
  requireThat(quarantine === undefined || (shopId === quarantine6240.shop && isDeepStrictEqual(quarantine, quarantine6240) &&
    value.evidence?.shopify?.quarantinedVariants === quarantine6240.variants &&
    value.evidence?.pairedSettlement === true && exports?.historicalExportAbsent === true &&
    Number.isSafeInteger(exports.pages) && exports.pages > 0 && Number.isSafeInteger(exports.total) && exports.total >= 0 &&
    Array.isArray(exports.active) && exports.active.length === 0), 'QUARANTINE_6240_PROVIDER_MISMATCH');
  requireThat(value.coverageComplete === true && counters.every(counter =>
    value[counter] === (counter === 'unresolvedMockupifyClaims' && quarantine ? 1 : 0)), 'PROVIDER_OPERATIONS_NOT_CLEAR');
  return { ok: true, ...(quarantine ? { quarantine } : {}), observedAt: new Date(observedAt).toISOString(), coverageComplete: true,
    ...Object.fromEntries(counters.map(counter => [counter, value[counter]])) };
}

export function workbookLock(response) {
  requireThat(response?.spreadsheetId === workbook && (response.developerMetadata === undefined ||
    Array.isArray(response.developerMetadata)), 'WORKBOOK_LOCK_READ_UNVERIFIED');
  const all = response.developerMetadata ?? [];
  requireThat(all.every(item => typeof item?.metadataKey === 'string' && Number.isSafeInteger(item.metadataId)),
    'WORKBOOK_LOCK_READ_UNVERIFIED');
  const records = all.filter(item => item.metadataId === 2147483647 || item.metadataKey === 'tees4_master_input_lock_v1');
  requireThat(records.length <= 1, 'WORKBOOK_LOCK_READ_UNVERIFIED');
  const [metadata] = records;
  if (!records.length) return { workbookId: workbook, metadataId: 2147483647, state: 'clear', owner: null };
  requireThat(metadata?.metadataId === 2147483647 && metadata.metadataKey === 'tees4_master_input_lock_v1' &&
    metadata.location?.spreadsheet === true && metadata.visibility === 'DOCUMENT' &&
    /^(worker|artwork|affiliate):[0-9]{13}:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(metadata.metadataValue),
    'WORKBOOK_LOCK_IDENTITY_UNVERIFIED');
  return { workbookId: workbook, state: 'owned', metadataId: metadata.metadataId, owner: metadata.metadataValue };
}

async function readWorkbookLock(credentials) {
  const { GoogleAuth } = await import('google-auth-library');
  const google = new GoogleAuth({ keyFilename: ordinaryPath(credentials, false),
    scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'] });
  const client = await google.getClient();
  const response = await client.request({ method: 'GET', timeout: 20_000, retry: false,
    url: 'https://sheets.googleapis.com/v4/spreadsheets/' + workbook,
    params: { fields: 'spreadsheetId,developerMetadata(metadataId,metadataKey,metadataValue,location,visibility)' } });
  requireThat(response.status === 200, 'WORKBOOK_LOCK_READ_UNVERIFIED');
  return workbookLock(response.data);
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1] ?? '.')).href) {
  try {
    const args = process.argv.slice(2);
    const require6240 = args.at(-1) === '--require-6240';
    if (require6240) args.pop();
    const [mode, first, second, third] = args;
    let result;
    if (mode === 'generate') {
      requireThat(first === release, 'REVIEWED_BUILD_REQUIRED');
      const files = await inventory(second);
      result = { revision: release, count: files.length, files };
    } else if (mode === 'manifest') result = await verifyManifest(first, readJson(second), third);
    else if (mode === 'databases') {
      requireThat(second === undefined, 'USE_BACKUP_AND_RESTORE_COMMAND');
      result = await checkDatabases(readJson(first), undefined, legacyEvidence, require6240);
    } else if (mode === 'backup-and-restore') {
      const paths = readJson(first);
      requireThat(isAbsolute(second ?? ''), 'NEW_BACKUP_DIRECTORY_REQUIRED');
      requireThat(paths.artworkWorker === third, 'ARTWORK_WORKER_RESTORE_PATH_CHANGED');
      result = { operation: mode, ...await checkDatabases(paths, second, legacyEvidence, require6240) };
    }
    else if (mode === 'workbook') result = await readWorkbookLock(first);
    else if (mode === 'provider') {
      const bytes = readFileSync(ordinaryPath(first, false));
      const digest = createHash('sha256').update(bytes).digest('hex');
      requireThat(typeof third === 'string' && digest === third.toLowerCase(), 'PROVIDER_EVIDENCE_SHA256_MISMATCH');
      result = { ...checkProviderEvidence(JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/u, '')), second), sha256: digest };
      if (require6240) requireThat(result.quarantine, 'QUARANTINE_6240_REQUIRED');
    }
    else throw new Error('UNKNOWN_PREFLIGHT_MODE');
    console.log(JSON.stringify(result));
  } catch (error) {
    // HTTP exceptions can contain authorization headers and response bodies.
    const message = process.argv[2] === 'workbook' ? 'WORKBOOK_LOCK_READ_UNVERIFIED' : error.message;
    console.log(JSON.stringify({ ok: false, error: message }));
    process.exitCode = 1;
  }
}
