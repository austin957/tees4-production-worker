import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { inspectArtworkPng, inspectArtworkPngResolution } from './artwork-png.js';
import { mockupifyDesignPngMaxBytes, assertMockupifyPng } from './mockupify-preparation.js';
import { assertProductionWindow } from './production-schedule.js';
import { WorkerError } from './model.js';

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const maxPixels = 32_000_000;
const widths = [1800, 1600, 1400, 1200, 1000, 800] as const;
const paletteSizes = [256, 128, 64] as const;

function inspectPreviewSource(source: Buffer) {
  try {
    return inspectArtworkPng(source, { staticOnly: true, expectedDpi: 300 });
  } catch (error) {
    if (!(error instanceof WorkerError) || error.code !== 'ARTWORK_PNG_INVALID') throw error;
    // A malformed image still fails ordinary static inspection.
    const { resolution } = inspectArtworkPngResolution(source);
    throw new WorkerError('MOCKUPIFY_PREVIEW_DENSITY_REQUIRED', resolution
      ? 'Require one valid 300 DPI density record on both axes before preview preparation.'
      : 'Preview source has no usable metric density record. Require 300 DPI.');
  }
}

/**
 * Produces a separate visual-review candidate, NOT a production derivative.
 * Tries larger dimensions and richer palettes first, with no upscaling or
 * changes to the authoritative production PNG.
 */
export async function prepareMockupifyPreview(source: Buffer, clock?: () => number) {
  if (clock) assertProductionWindow(clock(), 30_000);
  const original = inspectPreviewSource(source);
  if (original.width * original.height > maxPixels) {
    throw new WorkerError('MOCKUPIFY_PREVIEW_PIXEL_LIMIT', 'Preview artwork exceeds the bounded processing limit.');
  }
  const sourceMetadata = await sharp(source, { limitInputPixels: maxPixels, failOn: 'warning' }).metadata();
  const transparent = sourceMetadata.hasAlpha &&
    ((await sharp(source, { limitInputPixels: maxPixels }).stats()).channels[3]?.min ?? 255) < 255;
  const attempts: { width: number; height: number; colors: number; sizeBytes: number }[] = [];
  for (const requestedWidth of widths) {
    const width = Math.min(original.width, requestedWidth);
    const height = Math.max(1, Math.round(original.height * width / original.width));
    if (width * height > maxPixels) continue;
    for (const colors of paletteSizes) {
      if (clock) assertProductionWindow(clock(), 30_000);
      let bytes: Buffer;
      try {
        bytes = await sharp(source, { limitInputPixels: maxPixels, failOn: 'warning' })
          .timeout({ seconds: 15 })
          .resize({ width, height, fit: 'fill', kernel: 'lanczos3', withoutEnlargement: true })
          .withDensity(300)
          .png({ palette: true, colours: colors, dither: 0.5, compressionLevel: 9 })
          .toBuffer();
      } catch {
        throw new WorkerError('MOCKUPIFY_PREVIEW_ENCODING', 'Could not create a bounded transparent palette PNG.');
      }
      attempts.push({ width, height, colors, sizeBytes: bytes.length });
      if (bytes.length > mockupifyDesignPngMaxBytes) continue;
      const output = inspectArtworkPng(bytes, { staticOnly: true, expectedDpi: 300 });
      const meta = await sharp(bytes, { limitInputPixels: maxPixels }).metadata();
      if (output.width !== width || output.height !== height || width > original.width ||
          (transparent && !meta.hasAlpha)) {
        throw new WorkerError('MOCKUPIFY_PREVIEW_VERIFICATION', 'Preview changed unexpectedly or lost transparency.');
      }
      if (transparent && ((await sharp(bytes, { limitInputPixels: maxPixels }).stats()).channels[3]?.min ?? 255) >= 255) {
        throw new WorkerError('MOCKUPIFY_PREVIEW_TRANSPARENCY', 'Preview lost the original transparent pixels.');
      }
      assertMockupifyPng(bytes, sha256(bytes));
      return {
        status: 'AWAITING_MOCKUP_VISUAL_REVIEW' as const,
        candidate: bytes, candidateSha256: sha256(bytes),
        candidateSize: bytes.length, dimensions: output,
        sourceDimensions: original, colors, resolutionChanged: width !== original.width || height !== original.height,
        pixelsIdentical: false, attempts,
      };
    }
  }
  return {
    status: 'MOCKUPIFY_PREVIEW_TOO_LARGE' as const, candidate: null,
    candidateSha256: null, candidateSize: null, dimensions: null,
    sourceDimensions: original, colors: null, resolutionChanged: null,
    pixelsIdentical: false, attempts,
  };
}

// One admission only. Source, ledger, receipt, Drive and policy checks stay
// outside this cache and run again. Only the deterministic encoding is reused.
export class AdmissionPreview {
  #last?: { hash: string; preview: Awaited<ReturnType<typeof prepareMockupifyPreview>> };

  async prepare(source: Buffer, clock: () => number) {
    assertProductionWindow(clock(), 30_000);
    const hash = sha256(source);
    if (this.#last?.hash !== hash) {
      const preview = await prepareMockupifyPreview(source, clock);
      if (!preview.candidate) return preview;
      this.#last = { hash, preview };
    }
    const { candidate, ...metadata } = this.#last.preview;
    return { ...structuredClone(metadata), candidate: candidate && Buffer.from(candidate) };
  }
}
