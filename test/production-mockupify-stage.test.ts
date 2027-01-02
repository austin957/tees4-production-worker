import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { crc32, deflateSync } from 'node:zlib';
import { prepareMockupifyHandoffPng, stageMockupifyHandoff } from '../src/production-mockupify-stage.js';
import { AdmissionPreview, prepareMockupifyPreview } from '../src/production-mockupify-preview.js';
import { standingMockupPreviewDecision, standingMockupPreviewPolicy } from '../src/production-mockupify-standing-policy.js';
import type { ArtworkUploadHandoff } from '../src/production-artwork-handoff.js';

const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
function chunk(name: string, content: Buffer) {
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(name), content])));
  const size = Buffer.alloc(4);
  size.writeUInt32BE(content.length);
  return Buffer.concat([size, Buffer.from(name), content, crc]);
}

function png(width: number, height: number, noise = false) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  const density = Buffer.alloc(9);
  density.writeUInt32BE(11811, 0);
  density.writeUInt32BE(11811, 4);
  density[8] = 1;
  const scanlines = Buffer.alloc(height * (width * 4 + 1));
  const random = noise ? randomBytes(width * height * 4) : null;
  for (let y = 0; y < height; y++) {
    const start = y * (width * 4 + 1);
    if (random) random.copy(scanlines, start + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr), chunk('pHYs', density),
    chunk('IDAT', deflateSync(scanlines)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

test('preview preserves the density hold and distinguishes malformed PNGs', async () => {
  const source = png(24, 24);
  for (const ppm of [0, 2835, 3780]) {
    const density = Buffer.alloc(9);
    density.writeUInt32BE(ppm);
    density.writeUInt32BE(ppm, 4);
    density[8] = 1;
    const bytes = Buffer.concat([source.subarray(0, 33), ppm ? chunk('pHYs', density) : Buffer.alloc(0), source.subarray(54)]);
    const hash = sha(bytes);
    await assert.rejects(prepareMockupifyPreview(bytes), { code: 'MOCKUPIFY_PREVIEW_DENSITY_REQUIRED' });
    assert.equal(sha(bytes), hash);
    await assert.rejects(prepareMockupifyPreview(bytes.subarray(0, -1)), { code: 'ARTWORK_PNG_INVALID' });
  }
});

function receipt(bytes: Buffer): ArtworkUploadHandoff {
  return { artworkSku: '123', variation: 'Adult', status: 'UPLOADED',
    driveFileId: 'file-one', sizeBytes: bytes.length,
    sourceSha256: 'b'.repeat(64), outputSha256: sha(bytes), recordedAt: 1 };
}

test('ready PNG passes checksum, pixel and 300 dpi checks without modifying original', () => {
  const bytes = png(10, 10);
  const prepared = prepareMockupifyHandoffPng(bytes, receipt(bytes));
  assert.equal(prepared.status, 'LOSSLESS_MOCKUPIFY_READY');
  assert.equal(prepared.candidateSha256, sha(bytes));
  assert.equal(prepared.candidate?.equals(bytes), true);
});

test('oversized incompressible artwork requires separate lossy review', () => {
  const bytes = png(750, 750, true);
  assert.ok(bytes.length > 1_500_000);
  const prepared = prepareMockupifyHandoffPng(bytes, receipt(bytes));
  assert.equal(prepared.status, 'LOSSY_REVIEW_REQUIRED');
  assert.equal(prepared.candidate, null);
  assert.equal(prepared.pixelsIdentical, true);
});

test('never stage mismatched Drive bytes', () => {
  const bytes = png(10, 10);
  assert.throws(() => prepareMockupifyHandoffPng(bytes, {
    ...receipt(bytes), outputSha256: 'f'.repeat(64),
  }), { code: 'MOCKUPIFY_HANDOFF_CHECKSUM' });
});

test('local PNG staging remains possible without a Shopify scan but never grants writer authorization', async () => {
  const bytes = png(10, 10);
  const root = await mkdtemp(join(tmpdir(), 'tees4-handoff-'));
  const dest = join(root, 'stage');
  const file = {
    id: 'file-one', name: '123.png', mimeType: 'image/png', parents: ['finished-folder'],
    driveId: null, size: bytes.length, version: '1', revisionId: 'revision-one',
    modifiedTime: '2026-12-08T00:00:00Z', owners: [], canDownload: true,
    artworkSkus: ['123'], artworkRoles: ['production'], artworkVariations: ['Adult'],
    attributions: [], reportedDimensions: { width: 10, height: 10 },
  };
  const drive = {
    list: async () => [file], stat: async () => file, download: async () => bytes,
  } as unknown as NonNullable<Parameters<typeof stageMockupifyHandoff>[0]['drive']>;
  try {
    const result = await stageMockupifyHandoff({
      sku: '123', outputDirectory: dest, handoffs: [receipt(bytes)],
      automatic: { sourceFolderId: 'original-folder', destination: { id: 'finished-folder', driveId: null },
        filenameTemplate: '{ArtworkSKU}.png', namingApproval: null }, drive, clock: () => Date.UTC(2026, 11, 8, 19),
    });
    assert.equal(result.executionAuthorized, false);
    assert.equal(result.outputs.length, 1);
    assert.equal(result.outputs[0]?.status, 'LOSSLESS_MOCKUPIFY_READY');
    assert.equal((await readFile(result.outputs[0]!.candidatePath!)).equals(bytes), true);
    const savedManifest = JSON.parse(await readFile(join(dest, 'mockupify-artwork-staging.json'), 'utf8'));
    assert.equal(savedManifest.executionAuthorized, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('separate preview recovers an oversized image without modifying production original', async () => {
  const bytes = png(750, 750, true);
  const digest = sha(bytes);
  const result = await prepareMockupifyPreview(bytes);
  assert.equal(result.status, 'AWAITING_MOCKUP_VISUAL_REVIEW');
  assert.ok(result.candidate);
  assert.ok(result.candidate.length <= 1_500_000);
  assert.equal(result.pixelsIdentical, false);
  assert.equal(result.candidateSha256, sha(result.candidate));
  assert.equal(result.dimensions?.width, 750);
  assert.equal(sha(bytes), digest);
});

test('staging manifest marks separate preview as review-only and preserves print evidence', async () => {
  const bytes = png(750, 750, true);
  const root = await mkdtemp(join(tmpdir(), 'tees4-mockup-preview-'));
  const dest = join(root, 'stage');
  const file = {
    id: 'file-one', name: '123.png', mimeType: 'image/png', parents: ['finished-folder'],
    driveId: null, size: bytes.length, version: '1', revisionId: 'revision-one',
    modifiedTime: '2026-12-08T00:00:00Z', owners: [], canDownload: true,
    artworkSkus: ['123'], artworkRoles: ['production'], artworkVariations: ['Adult'],
    attributions: [], reportedDimensions: { width: 750, height: 750 },
  };
  const drive = { list: async () => [file], stat: async () => file, download: async () => bytes
  } as unknown as NonNullable<Parameters<typeof stageMockupifyHandoff>[0]['drive']>;
  try {
    const result = await stageMockupifyHandoff({
      sku: '123', outputDirectory: dest, handoffs: [receipt(bytes)],
      automatic: { sourceFolderId: 'original-folder', destination: { id: 'finished-folder', driveId: null },
        filenameTemplate: '{ArtworkSKU}.png', namingApproval: null }, drive, clock: () => Date.UTC(2026, 11, 8, 19),
    });
    assert.equal(result.executionAuthorized, false);
    assert.equal(result.outputs[0]?.status, 'MOCKUP_ASSET_METHOD_APPROVED');
    assert.equal(result.outputs[0]?.standingApproval?.reviewRequired, false);
    assert.equal(result.outputs[0]?.standingApproval?.providerWriteAuthorized, false);
    assert.equal(result.outputs[0]?.productionSha256, sha(bytes));
    assert.equal(result.outputs[0]?.pixelSamplesPreserved, false);
    assert.ok((await readFile(result.outputs[0]!.candidatePath!)).length <= 1_500_000);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('owner standing authorization is narrowly scoped to valid verified mockup previews', () => {
  assert.equal(standingMockupPreviewPolicy.policy, 'mockup-only-resize-palette-v1');
  const input = { status: 'AWAITING_MOCKUP_VISUAL_REVIEW',
    candidateSha256: 'a'.repeat(64), candidateSize: 1_032_452,
    paletteColors: 256, width: 1800,
    transparencyVerified: true, sourceVerified: true };
  assert.deepEqual(standingMockupPreviewDecision(input), {
    status: 'MOCKUP_ASSET_METHOD_APPROVED', policy: standingMockupPreviewPolicy.policy,
    reviewRequired: false, providerWriteAuthorized: false,
  });
  for (const change of [
    { candidateSize: 1_500_001 }, { paletteColors: 512 }, { width: 2500 },
    { transparencyVerified: false }, { sourceVerified: false },
    { candidateSha256: 'bad' }, { status: 'MOCKUPIFY_PREVIEW_TOO_LARGE' },
  ]) {
    assert.equal(standingMockupPreviewDecision({ ...input, ...change }).reviewRequired, true);
  }
});

test('one admission reuses only identical preview bytes and still respects protected hours', async () => {
  const cache = new AdmissionPreview();
  const clock = () => Date.parse('2026-12-24T09:00:00-06:00');
  const original = png(160, 160, true);
  const first = await cache.prepare(original, clock);
  assert.ok(first.candidate);
  first.candidate.fill(0);
  const again = await cache.prepare(Buffer.from(original), clock);
  assert.ok(again.candidate);
  assert.equal(sha(again.candidate), first.candidateSha256);
  await assert.rejects(cache.prepare(original, () => Date.parse('2026-12-24T16:15:00-06:00')), { code: 'PRODUCTION_WINDOW' });
  const different = await cache.prepare(png(170, 170, true), clock);
  assert.notEqual(different.candidateSha256, first.candidateSha256);
});

test('offline blackout evidence inspects an existing pinned PNG and never stages a replacement', async () => {
  const { inspectPrepared } = await import(new URL('../../scripts/production-artwork-preflight.mjs', import.meta.url).href);
  const bytes = (await prepareMockupifyPreview(png(120, 120, true))).candidate!;
  const hash = sha(bytes);
  const pin = { fileId: 'source', revisionId: 'v1', version: '1', sha256: 'a'.repeat(64) };
  const receipt = { sourcePin: pin, artworkSku: 'fixture', variation: 'Adult', sourceSha256: pin.sha256,
    driveFileId: 'production', outputSha256: 'b'.repeat(64) };
  const plan = { artwork: { originalRef: 'drive:source@revision:v1', originalSha256: pin.sha256, preparedSha256: hash },
    correlation: { artworkSku: 'fixture', preparedArtworkSha256: hash },
    productionRow: { variation: 'Adult', mockupAsset: {
      policy: standingMockupPreviewPolicy.policy, status: 'MOCKUP_ASSET_METHOD_APPROVED', originalVersion: '1',
      mockupSha256: hash, variation: 'Adult', productionSha256: receipt.outputSha256, driveFileId: 'production',
      width: 120, height: 120, bytes: bytes.length,
    } } };
  assert.equal(inspectPrepared(plan, receipt, () => bytes), true);
  assert.throws(() => inspectPrepared(plan, receipt, () => Buffer.alloc(bytes.length)));
  for (const bad of [undefined, { ...receipt, driveFileId: 'other' }, { ...receipt, variation: 'Youth' },
    { ...receipt, sourcePin: { ...pin, sha256: 'changed' } },
    { ...receipt, sourcePin: { ...pin, revisionId: 'changed' } }]) {
    assert.equal(inspectPrepared(plan, bad, () => assert.fail('stale evidence opened an asset')), false);
  }
});
