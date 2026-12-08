import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { crc32, deflateSync } from 'node:zlib';
import { prepareMockupifyHandoffPng } from '../src/production-mockupify-stage.js';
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
