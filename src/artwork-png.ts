import { crc32, inflateSync } from 'node:zlib';
import { WorkerError } from './model.js';

const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const maxDecodedBytes = 128_000_000;
const depthByType: Record<number, number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
const channels: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const adam7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];

function invalid(): never {
  throw new WorkerError('ARTWORK_PNG_INVALID', 'The downloaded file did not pass PNG structure and image-data checks.');
}

export function inspectArtworkPng(bytes: Buffer, options?: { staticOnly?: boolean; expectedDpi?: number }): { width: number; height: number } {
  if (bytes.length < 45 || !bytes.subarray(0, 8).equals(signature) || bytes.readUInt32BE(8) !== 13 ||
      bytes.toString('ascii', 12, 16) !== 'IHDR') return invalid();
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  const [depth, type, compression, filter, interlace] = bytes.subarray(24, 29) as unknown as [number, number, number, number, number];
  if (!width || !height || !depthByType[type]?.includes(depth) || compression !== 0 || filter !== 0 ||
      (interlace !== 0 && interlace !== 1)) return invalid();

  const data: Buffer[] = [];
  let palette = false;
  let imageDataEnded = false;
  let ended = false;
  let densityVerified = false;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    const end = offset + 12 + length;
    if (end > bytes.length) return invalid();
    const name = bytes.toString('latin1', offset + 4, offset + 8);
    if (!/^[A-Za-z]{2}[A-Z][A-Za-z]$/.test(name) || crc32(bytes.subarray(offset + 4, end - 4)) !== bytes.readUInt32BE(end - 4)) return invalid();
    if (name === 'IHDR' && offset !== 8) return invalid();
    if (options?.staticOnly && ['acTL', 'fcTL', 'fdAT'].includes(name)) {
      throw new WorkerError('ARTWORK_ANIMATED_PNG', 'Production resizing requires a single-frame original.');
    }
    if (name === 'pHYs' && options?.expectedDpi !== undefined) {
      const pixelsPerMeter = Math.round(options.expectedDpi / 0.0254);
      if (densityVerified || data.length || length !== 9 || bytes[offset + 16] !== 1 ||
          bytes.readUInt32BE(offset + 8) !== pixelsPerMeter || bytes.readUInt32BE(offset + 12) !== pixelsPerMeter) return invalid();
      densityVerified = true;
    }
    if (name === 'PLTE') {
      if (palette || data.length || length < 3 || length > 768 || length % 3 || type === 0 || type === 4 ||
          type === 3 && length / 3 > 2 ** depth) return invalid();
      palette = true;
    }
    if (name === 'IDAT') {
      if (imageDataEnded || (type === 3 && !palette)) return invalid();
      data.push(bytes.subarray(offset + 8, end - 4));
    } else if (data.length) imageDataEnded = true;
    if (name === 'IEND') {
      if (length !== 0 || !data.length || end !== bytes.length) return invalid();
      ended = true;
      break;
    }
    if (/^[A-Z]/.test(name) && !['IHDR', 'PLTE', 'IDAT'].includes(name)) return invalid();
    offset = end;
  }
  if (!ended || options?.expectedDpi !== undefined && !densityVerified) return invalid();
  const passes = (interlace ? adam7 : [[0, 0, 1, 1]]).flatMap(([x, y, dx, dy]) => {
    const columns = Math.ceil((width - x!) / dx!);
    const rows = Math.ceil((height - y!) / dy!);
    return columns > 0 && rows > 0 ? [{ stride: 1 + Math.ceil(columns * channels[type]! * depth / 8), rows }] : [];
  });
  const expected = passes.reduce((sum, pass) => sum + pass.stride * pass.rows, 0);
  if (!expected || expected > maxDecodedBytes) {
    throw new WorkerError('ARTWORK_PNG_INSPECTION_LIMIT', 'The PNG exceeds the bounded decoded image inspection limit.');
  }
  let output: Buffer;
  try {
    output = inflateSync(Buffer.concat(data), { maxOutputLength: expected });
  } catch {
    return invalid();
  }
  if (output.length !== expected) return invalid();
  let offset = 0;
  for (const { stride, rows } of passes) {
    for (let row = 0; row < rows; row++, offset += stride) {
      if (output[offset]! > 4) return invalid();
    }
  }
  return { width, height };
}
