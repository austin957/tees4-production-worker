import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { inspectArtworkPng } from './artwork-png.js';
import { assertProductionWindow } from './production-schedule.js';
import { WorkerError } from './model.js';
import type { ArtworkVariation } from './production-artwork-config.js';

export const productionWidths: Record<ArtworkVariation, number> = { Adult: 3300, Youth: 2700, Toddler: 1800, Infant: 1200 };
const dpi = 300;
const maxPixels = 32_000_000;

export async function resizeProductionArtwork(source: Buffer, variation: ArtworkVariation, allowUpscale: boolean, clock?: () => number) {
  if (clock) assertProductionWindow(clock(), 90_000);
  const original = inspectArtworkPng(source, { staticOnly: true });
  const width = productionWidths[variation];
  if (original.width < width && !allowUpscale) {
    throw new WorkerError('ARTWORK_UPSCALE_APPROVAL_REQUIRED', 'The original has fewer pixels than this production width.');
  }
  const height = Math.max(1, Math.round(original.height * width / original.width));
  if (width * height > maxPixels) {
    throw new WorkerError('ARTWORK_RESIZE_LIMIT', 'The requested PNG exceeds the bounded processing limit.');
  }
  try {
    const image = sharp(source, { failOn: 'warning', limitInputPixels: maxPixels });
    const input = await image.metadata();
    if (input.bitsPerSample === 16) image.toColourspace('rgb16');
    if (clock) assertProductionWindow(clock(), 90_000);
    const bytes = await image.timeout({ seconds: 75 }).resize({ width }).withDensity(dpi).png({ compressionLevel: 9 }).toBuffer();
    const output = await sharp(bytes, { limitInputPixels: maxPixels }).metadata();
    const verified = inspectArtworkPng(bytes, { staticOnly: true, expectedDpi: dpi });
    if (output.format !== 'png' || output.density !== dpi || verified.width !== width || verified.height !== height ||
        (input.hasAlpha && !output.hasAlpha) || (input.bitsPerSample === 16 && output.bitsPerSample !== 16)) {
      throw new WorkerError('ARTWORK_RESIZE_VERIFICATION', 'Generated PNG dimensions, resolution, transparency or bit depth did not verify.');
    }
    return { bytes, width, height, dpi, sha256: createHash('sha256').update(bytes).digest('hex'), upscaled: width > original.width };
  } catch (error) {
    if (error instanceof WorkerError) throw error;
    throw new WorkerError('ARTWORK_RESIZE_FAILED', 'The PNG could not be decoded or resized for production.');
  }
}
