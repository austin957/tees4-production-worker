import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { randomBytes } from 'node:crypto';
import sharp from 'sharp';
import { prepareMockupifyAsset } from '../src/mockupify-preparation-worker.js';
import { sha256 } from '../src/mockupify-writer-model.js';

const clock = () => Date.parse('2026-12-28T16:00:00Z');
const source = (png: Buffer) => ({ profile: 'Adult-3300px300dpi', artworkSku: 'fixture', folderId: 'folder', fileId: 'original',
  version: '2', revisionId: 'rev', sha256: sha256(png) });

test('compatible original passes byte-for-byte even above the derivative width, with no derived file', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'prep-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const png = await sharp({ create: { width: 3300, height: 300, channels: 4, background: '#00000000' } })
    .withDensity(300).png().toBuffer();
  const pin = source(png);
  await prepareMockupifyAsset(pin, png, dir, clock, undefined, true);
  assert.deepEqual(readdirSync(dir), []);
  const first = await prepareMockupifyAsset(pin, png, dir, clock);
  assert.equal(first.receipt.status, 'SKIPPED_NOT_REQUIRED');
  assert.equal(first.png, png);
  assert.equal(first.path, null);
  assert.equal(first.receipt.outputSha256, pin.sha256);
  assert.deepEqual(readdirSync(join(dir, 'mockupify-preparation-v1', first.receipt.inputKey)), ['receipt.json']);
  const next = await prepareMockupifyAsset({ ...pin, version: '3' }, png, dir, clock);
  assert.notEqual(first.receipt.inputKey, next.receipt.inputKey);
  await assert.rejects(prepareMockupifyAsset({ ...pin, fileId: 'other' }, png, dir, clock, first.receipt));
  await assert.rejects(prepareMockupifyAsset(pin, png, dir, clock, { ...first.receipt,
    requirements: { ...first.receipt.requirements, maxBytes: 1 } }));
  await assert.rejects(prepareMockupifyAsset(pin, Buffer.from('wrong'), dir, clock));
  const broken = Buffer.from('bad source');
  await assert.rejects(prepareMockupifyAsset(source(broken), broken, dir, clock));
});

test('oversize PNG uses a separate verified derivative, cache corruption holds without retry or skip', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'prep-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const raw = randomBytes(760 * 760 * 4);
  raw.fill(0, 0, 4000);
  const png = await sharp(raw, { raw: { width: 760, height: 760, channels: 4 } }).withDensity(300).png().toBuffer();
  const pin = source(png);
  assert.ok(png.length > 1_500_000);
  const result = await prepareMockupifyAsset(pin, png, dir, clock);
  assert.equal(result.receipt.status, 'PREPARED_AND_VERIFIED');
  assert.ok(result.path && result.png.length <= 1_500_000);
  assert.equal(sha256(png), pin.sha256);
  assert.notEqual(sha256(result.png), pin.sha256);
  const hit = await prepareMockupifyAsset(pin, png, dir, () => { throw Error('unexpected re-encode'); }, result.receipt);
  assert.deepEqual(hit, result);
  const youth = { ...pin, profile: 'Youth-2700px300dpi' };
  await assert.rejects(prepareMockupifyAsset(youth, png, dir, clock, result.receipt));
  const second = await prepareMockupifyAsset(youth, png, dir, clock);
  assert.notEqual(second.path, result.path);
  assert.match(second.path!, /Youth-2700px300dpi-/);
  writeFileSync(result.path, 'corrupt');
  await assert.rejects(prepareMockupifyAsset(pin, png, dir, clock));
});

import { readPreparationEntry } from '../src/mockupify-preparation-worker.js';
import { isSkippableAdmissionIssue } from '../src/production-mockupify-authorized-cycle.js';

test('locked or vanished derivative consumes an admission turn while storage failure remains fatal', () => {
  for (const code of ['EBUSY', 'EPERM', 'EACCES', 'ENOENT', 'EIO']) {
    const failure = Object.assign(new Error('fixture'), { code });
    assert.throws(() => readPreparationEntry(() => { throw failure; }),
      { code: code === 'EIO' ? code : 'MOCKUPIFY_PREPARATION_INVALID' });
  }
  assert.ok(isSkippableAdmissionIssue('ARTWORK_GARMENT_MAPPING_REQUIRED'));
  assert.ok(isSkippableAdmissionIssue('MOCKUPIFY_PREPARATION_INVALID'));
});
