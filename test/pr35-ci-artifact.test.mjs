import assert from 'node:assert/strict';
import {readFileSync, mkdtempSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {classify, manifestPath, manifestPin, revision, verifyCandidate} from '../scripts/pr35-ci-artifact.mjs';
import {sha256, readJson} from '../scripts/pr35-release-preflight.mjs';

const installed = readJson(new URL('../config/pr35-release/runtime-shared-win-node24.json', import.meta.url));
const candidate = readJson(manifestPath);
const eightRuntime = ['mockupify-export-group', 'mockupify-group-transport', 'mockupify-readonly',
  'mockupify-writer', 'production-cli', 'production-discovery', 'production-mockupify-authorized-cycle',
  'shopify-candidate-catalog'].map(name => 'src/' + name + '.js');
const fourTests = ['mockupify-export-group', 'mockupify-readonly', 'production-mockupify-authorized-cycle',
  'shopify-candidate-catalog'].map(name => 'test/' + name + '.test.js');

test('candidate inventory is pinned to the reviewed CRLF artifact and classifies every output', async () => {
  assert.equal(await sha256(manifestPath), manifestPin);
  assert.equal(candidate.revision, revision);
  assert.deepEqual(classify(candidate.files), {runtime: 140, tests: 64, fixtures: 2});
  assert.deepEqual(classify(installed.files), {runtime: 139, tests: 64, fixtures: 2});
  assert.throws(() => classify([...candidate.files, {file: 'scripts/tooling.js'}]), /Unclassified/);
});

test('older release manifest is short one runtime module and differs on exactly 8 runtime and 4 test hashes', () => {
  const old = new Map(installed.files.map(file => [file.file, file.sha256]));
  assert.deepEqual(candidate.files.filter(file => !old.has(file.file)).map(file => file.file), ['src/mockupify-account.js']);
  const changed = candidate.files.filter(file => old.has(file.file) && old.get(file.file) !== file.sha256);
  assert.deepEqual(changed.map(file => file.file).sort(), [...eightRuntime, ...fourTests].sort());
});

test('candidate gate rejects the rollback manifest and edited manifest bytes before checking a build', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'pr35-ci-manifest-'));
  try {
    const manifest = join(folder, 'manifest.json');
    writeFileSync(manifest, JSON.stringify(installed));
    await assert.rejects(verifyCandidate(folder, manifest), /manifest digest differs/);
    writeFileSync(manifest, Buffer.concat([readFileSync(manifestPath), Buffer.from('\n')]));
    await assert.rejects(verifyCandidate(folder, manifest), /manifest digest differs/);
    const result = await verifyCandidate(folder);
    assert.equal(result.ok, false);
    assert.equal(result.missing.length, 206);
    assert.deepEqual(result.extra, ['manifest.json']);
  } finally {
    rmSync(folder, {recursive: true, force: true});
  }
});
