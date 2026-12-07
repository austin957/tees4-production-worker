import { constants, crc32, deflateSync, inflateSync } from 'node:zlib';
import { WorkerError } from './model.js';

const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const maxDecodedBytes = 128_000_000;
const depthByType: Record<number, number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
const channels: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const adam7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];

function invalid(): never {
  throw new WorkerError('ARTWORK_PNG_INVALID', 'The downloaded file did not pass PNG structure and image-data checks.');
}

type PngInspectionOptions = { staticOnly?: boolean; expectedDpi?: number };

export function isIndexedArtworkPng(bytes: Uint8Array) {
  return bytes.length >= 29 && Buffer.from(bytes.subarray(0, 8)).equals(signature) &&
    Buffer.from(bytes.subarray(12, 16)).toString('ascii') === 'IHDR' && bytes[25] === 3;
}

export function inspectLossyPalettePng(bytes: Buffer) {
  const png = parseArtworkPng(bytes, { staticOnly: true, expectedDpi: 300 });
  const invalidPalette = () => new WorkerError('ARTWORK_LOSSY_PALETTE_REQUIRED',
    'Supply a static indexed-color PNG with actual transparent pixels.');
  if (png.type !== 3 || !png.transparency) throw invalidPalette();
  const samples = unfilter(png);
  let offset = 0;
  let transparent = false;
  const mask = (1 << png.depth) - 1;
  for (const { stride, columns, rows } of png.passes) {
    for (let row = 0; row < rows; row++, offset += stride) {
      for (let column = 0; column < columns; column++) {
        const bit = column * png.depth;
        const index = (samples[offset + 1 + (bit >> 3)]! >> (8 - png.depth - bit % 8)) & mask;
        if (index >= png.paletteEntries) return invalid();
        if ((png.transparency[index] ?? 255) < 255) transparent = true;
      }
    }
  }
  if (!transparent) throw invalidPalette();
  return { width: png.width, height: png.height, dpi: 300 };
}

export function inspectArtworkPng(bytes: Buffer, options?: PngInspectionOptions) {
  const { width, height } = parseArtworkPng(bytes, options);
  return { width, height };
}

export function inspectArtworkPngResolution(bytes: Buffer) {
  const { width, height, resolution } = parseArtworkPng(bytes, { staticOnly: true });
  return { width, height, resolution };
}

function parseArtworkPng(bytes: Buffer, options?: PngInspectionOptions) {
  if (bytes.length < 45 || !bytes.subarray(0, 8).equals(signature) || bytes.readUInt32BE(8) !== 13 ||
      bytes.toString('ascii', 12, 16) !== 'IHDR') return invalid();
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  const [depth, type, compression, filter, interlace] = bytes.subarray(24, 29) as unknown as [number, number, number, number, number];
  if (!width || !height || !depthByType[type]?.includes(depth) || compression !== 0 || filter !== 0 ||
      (interlace !== 0 && interlace !== 1)) return invalid();

  const data: Buffer[] = [];
  let imageStart = 0;
  let imageEnd = 0;
  let paletteEntries = 0;
  let transparency: Buffer | undefined;
  let imageDataEnded = false;
  let ended = false;
  let densityVerified = false;
  let resolution: { xDpi: number; yDpi: number } | null = null;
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
    if (name === 'pHYs') {
      const metric = length === 9 && bytes[offset + 16] === 1;
      if (options?.expectedDpi !== undefined) {
        const pixelsPerMeter = Math.round(options.expectedDpi / 0.0254);
        if (densityVerified || data.length || !metric || bytes.readUInt32BE(offset + 8) !== pixelsPerMeter ||
            bytes.readUInt32BE(offset + 12) !== pixelsPerMeter) return invalid();
        densityVerified = true;
      }
      if (metric && !data.length) {
        resolution = { xDpi: bytes.readUInt32BE(offset + 8) * 0.0254, yDpi: bytes.readUInt32BE(offset + 12) * 0.0254 };
      }
    }
    if (name === 'PLTE') {
      if (paletteEntries || data.length || length < 3 || length > 768 || length % 3 || type === 0 || type === 4 ||
          type === 3 && length / 3 > 2 ** depth) return invalid();
      paletteEntries = length / 3;
    }
    if (name === 'tRNS' && type === 3) {
      if (transparency || data.length || !length || length > paletteEntries) return invalid();
      transparency = bytes.subarray(offset + 8, end - 4);
    }
    if (name === 'IDAT') {
      if (imageDataEnded || (type === 3 && !paletteEntries)) return invalid();
      if (!data.length) imageStart = offset;
      imageEnd = end;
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
    return columns > 0 && rows > 0 ? [{ stride: 1 + Math.ceil(columns * channels[type]! * depth / 8), columns, rows }] : [];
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
  return { width, height, resolution, type, depth, paletteEntries, transparency, passes, scanlines: output, bytesPerPixel: Math.ceil(channels[type]! * depth / 8),
    prefix: bytes.subarray(0, imageStart), suffix: bytes.subarray(imageEnd) };
}

type ParsedPng = ReturnType<typeof parseArtworkPng>;

function predictor(filter: number, left: number, above: number, upperLeft: number): number {
  switch (filter) {
    case 1: return left;
    case 2: return above;
    case 3: return (left + above) >> 1;
    case 4: {
      const estimate = left + above - upperLeft;
      const a = Math.abs(estimate - left);
      const b = Math.abs(estimate - above);
      const c = Math.abs(estimate - upperLeft);
      return a <= b && a <= c ? left : b <= c ? above : upperLeft;
    }
    default: return 0;
  }
}

function unfilter({ passes, scanlines, bytesPerPixel }: ParsedPng) {
  let offset = 0;
  for (const { stride, rows } of passes) {
    for (let row = 0; row < rows; row++, offset += stride) {
      const filter = scanlines[offset]!;
      scanlines[offset] = 0;
      if (filter === 0) continue;
      for (let i = 1; i < stride; i++) {
        const index = offset + i;
        const left = i > bytesPerPixel ? scanlines[index - bytesPerPixel]! : 0;
        const above = row > 0 ? scanlines[index - stride]! : 0;
        const upperLeft = row > 0 && i > bytesPerPixel ? scanlines[index - stride - bytesPerPixel]! : 0;
        scanlines[index] = scanlines[index]! + predictor(filter, left, above, upperLeft);
      }
    }
  }
  return scanlines;
}

function adaptiveFilters(png: ParsedPng) {
  const raw = unfilter(png);
  const output = Buffer.allocUnsafe(raw.length);
  const bytesPerPixel = png.bytesPerPixel;
  let offset = 0;
  for (const { stride, rows } of png.passes) {
    const candidate = Buffer.allocUnsafe(stride);
    for (let row = 0; row < rows; row++, offset += stride) {
      let bestScore = Infinity;
      for (let filter = 0; filter <= 4; filter++) {
        candidate[0] = filter;
        let score = 0;
        for (let i = 1; i < stride; i++) {
          const index = offset + i;
          const left = i > bytesPerPixel ? raw[index - bytesPerPixel]! : 0;
          const above = row > 0 ? raw[index - stride]! : 0;
          const upperLeft = row > 0 && i > bytesPerPixel ? raw[index - stride - bytesPerPixel]! : 0;
          const value = (raw[index]! - predictor(filter, left, above, upperLeft)) & 0xff;
          candidate[i] = value;
          score += Math.min(value, 256 - value);
        }
        if (score < bestScore) {
          bestScore = score;
          candidate.copy(output, offset);
        }
      }
    }
  }
  return output;
}

const optimizationChecks = { staticOnly: true, expectedDpi: 300 };

export function optimizeArtworkPng(bytes: Buffer): Buffer | null {
  const png = parseArtworkPng(bytes, optimizationChecks);
  let compressed = deflateSync(png.scanlines, { level: 9 });
  const adaptive = deflateSync(adaptiveFilters(png), { level: 9, strategy: constants.Z_FILTERED });
  if (adaptive.length < compressed.length) compressed = adaptive;
  if (png.prefix.length + compressed.length + 12 + png.suffix.length >= bytes.length) return null;

  const imageData = Buffer.allocUnsafe(compressed.length + 12);
  imageData.writeUInt32BE(compressed.length);
  imageData.write('IDAT', 4);
  compressed.copy(imageData, 8);
  imageData.writeUInt32BE(crc32(imageData.subarray(4, -4)), imageData.length - 4);
  return Buffer.concat([png.prefix, imageData, png.suffix]);
}

export function assertLosslessArtworkPng(original: Buffer, derived: Buffer) {
  const source = parseArtworkPng(original, optimizationChecks);
  const output = parseArtworkPng(derived, optimizationChecks);
  if (derived.length >= original.length || !source.prefix.equals(output.prefix) || !source.suffix.equals(output.suffix) ||
      !unfilter(source).equals(unfilter(output))) {
    throw new WorkerError('ARTWORK_OPTIMIZATION_MISMATCH', 'The smaller PNG must preserve all non-IDAT chunks and exact decoded samples.');
  }
}
