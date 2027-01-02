// This probe has no restore, backup, provider, or approval mode.
import { createHash } from 'node:crypto';
import { readFileSync, lstatSync, realpathSync } from 'node:fs';
import { resolve, join, relative, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { inventory, rollback, verifyManifest } from './pr35-release-preflight.mjs';
import { settlementDigest as digest } from '../src/pr35-legacy-artwork-settlement.mjs';

const sha = data => createHash('sha256').update(data).digest('hex');
const json = file => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/u, ''));
const config = name => json(new URL('../config/pr35-release/' + name + '.json', import.meta.url));
const pins = config('as-installed-dec25');
function check(ok, reason) {
  if (!ok) throw Error(reason);
}

function file(root, name) {
  const path = resolve(root, name);
  const part = relative(root, realpathSync.native(path));
  const info = lstatSync(path);
  check(part && !part.startsWith('..') && !isAbsolute(part) && info.isFile() && info.nlink === 1 &&
    relative(path, realpathSync.native(path)) === '', 'UNSAFE_PATH');
  return path;
}

export function verifyInventory(original, actual) {
  const expected = new Map(original.map(item => [item.file, item]));
  check(expected.size === 186 && original.length === 186, 'BASELINE_COUNT');
  for (const entry of pins.changes) expected.set(entry.file, entry);
  const records = [...expected.values()].sort((a,b) => a.file.localeCompare(b.file, 'en'));
  check(records.length === 204 && sha(JSON.stringify(records)) === pins.actualHash &&
    isDeepStrictEqual(records, actual), 'INSTALLED_DRIFT');
}

export function verifyReceipt(snapshot, expected) {
  check(expected.id !== 20275 && snapshot.detail?.id === expected.id &&
    snapshot.detail.batch?.id !== 6240 && digest(snapshot) === expected.snapshot &&
    isDeepStrictEqual(snapshot.media.map(m => m.digest).sort(), expected.media), 'RECEIPT_DRIFT');
}

export async function inspect(base, rollbackRoot) {
  const root = join(base, 'shopify-pilot-50d6363');
  const saved = join(rollbackRoot, 'dist');
  const baseline = config('pr29-rollback-dist');
  check((await verifyManifest(saved, baseline, rollback)).ok, 'BASELINE_DRIFT');
  verifyInventory(baseline.files, await inventory(join(root, 'dist')));
  for (const [dir, entries] of [[join(root,'scripts'), pins.helpers], [join(rollbackRoot,'launchers'), pins.launchers]]) {
    for (const entry of entries) check(sha(readFileSync(file(dir, entry.file))) === entry.sha256, 'LAUNCHER_OR_HELPER_DRIFT');
  }
  const deps = await inventory(join(root,'scripts/export-retention/node_modules'));
  check(deps.length === pins.dependencies && sha(JSON.stringify(deps)) === pins.depHash, 'DEPENDENCY_DRIFT');
  const grant = json(file(root,'dist/src/tees4-five-grant.json'));
  const activation = json(file(base,'phase-c-isolated-discovery/continuous-phase-c-activation.json'));
  const policyFile = file(base, activation.policyFile);
  check(sha(readFileSync(policyFile)) === pins.policyBytes && digest(json(policyFile)) === pins.grant &&
    grant.scope.policyDigest === pins.grant && grant.scope.policyFile === activation.policyFile &&
    sha(readFileSync(file(base,activation.colorMappings))) === pins.mappingBytes, 'POLICY_DRIFT');
  for (const [id, hash, bytes] of pins.pins) {
    const pin = grant.scope.pins.find(p => p.id === id);
    check(pin?.digest === hash && sha(readFileSync(file(base,pin.path))) === bytes, 'EVIDENCE_DRIFT');
  }
  check(sha(readFileSync(file(base,'export-retention/enabled.json'))) === pins.enabled, 'RETENTION_CONFIG_DRIFT');
  const archive = join(base,'export-retention/archive');
  const files = await inventory(archive);
  const names = new Set();
  for (const entry of pins.archives) {
    const receipt = entry.id + '/receipt-' + entry.snapshot + '.json';
    verifyReceipt(json(file(archive,receipt)), entry);
    names.add(receipt);
    for (const hash of entry.media) {
      const path = entry.id + '/' + hash + '.image';
      check(files.some(item => item.file === path && item.sha256 === hash), 'MEDIA_DRIFT');
      names.add(path);
    }
  }
  check(names.size === 105 && files.length === names.size && files.every(x => names.has(x.file)), 'ARCHIVE_SET_DRIFT');
  return { evidenceMatched: true, releaseAuthorized: false, restoreTested: false,
    installed: 204, rollback: 186, helpers: pins.helpers.length, dependencies: deps.length,
    grantEntries: pins.pins.length, archives: pins.archives.length, media: files.length - pins.archives.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    check(process.argv.length === 4 && process.argv.slice(2).every(isAbsolute), 'REQUIRE_ABSOLUTE_BASE_AND_ROLLBACK');
    console.log(JSON.stringify(await inspect(process.argv[2], process.argv[3])));
  } catch (error) {
    console.error(/^[A-Z_]+$/.test(error.message) ? error.message : 'EVIDENCE_UNVERIFIED');
    process.exitCode = 1;
  }
}
