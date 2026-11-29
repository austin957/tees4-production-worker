import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { object, onlyKeys, readJson, requiredText } from './config.js';
import { assertMockupifyPng, readMockupifyPng } from './mockupify-preparation.js';
import { WorkerError } from './model.js';

export interface PreparationEvidence {
  artworkSku: string;
  sheetArtworkName: string;
  designerAttribution: string;
  artwork: {
    originalPath: string;
    preparedPath: string;
    originalRef: string;
    originalSha256: string;
    preparedSha256: string;
  } | null;
  supplierColors: unknown[];
  expectedShopifyTitle: { value: string; evidence: string } | null;
}

export function readPreparationEvidence(path: string | undefined): Map<string, PreparationEvidence> {
  const result = new Map<string, PreparationEvidence>();
  if (path === undefined) return result;
  const file = resolve(requiredText(path, 'Preparation evidence path'));
  const manifest = object(readJson(file, 'production preparation evidence'), 'Production preparation evidence');
  onlyKeys(manifest, ['schemaVersion', 'assignments'], 'Production preparation evidence');
  if (manifest.schemaVersion !== 1 || !Array.isArray(manifest.assignments)) {
    throw new WorkerError('PREPARATION_EVIDENCE_SCHEMA', 'Use version 1 of the production preparation evidence manifest.');
  }
  for (const value of manifest.assignments) {
    const row = object(value, 'Preparation assignment');
    onlyKeys(row, ['productSku', 'artworkSku', 'sheetArtworkName', 'designerAttribution', 'artwork',
      'supplierColors', 'expectedShopifyTitle'], 'Preparation assignment');
    const productSku = requiredText(row.productSku, 'Product SKU');
    if (result.has(productSku)) throw new WorkerError('PREPARATION_EVIDENCE_DUPLICATE', 'The manifest repeats a Product SKU.');
    const art = row.artwork == null ? null : object(row.artwork, 'Artwork files');
    if (art) onlyKeys(art, ['originalPath', 'preparedPath', 'originalRef', 'originalSha256', 'preparedSha256'], 'Artwork files');
    const title = row.expectedShopifyTitle == null ? null : object(row.expectedShopifyTitle, 'Expected Shopify title');
    if (title) onlyKeys(title, ['value', 'evidence'], 'Expected Shopify title');
    if (row.supplierColors !== undefined && !Array.isArray(row.supplierColors)) {
      throw new WorkerError('PREPARATION_COLOR_EVIDENCE', 'Supply supplier colors as an array in source order.');
    }
    result.set(productSku, {
      artworkSku: requiredText(row.artworkSku, 'Artwork SKU'),
      sheetArtworkName: requiredText(row.sheetArtworkName, 'Exact Master Input artwork name'),
      designerAttribution: requiredText(row.designerAttribution, 'Designer attribution'),
      artwork: art && {
        originalPath: resolve(dirname(file), requiredText(art.originalPath, 'Original local PNG path')),
        preparedPath: resolve(dirname(file), requiredText(art.preparedPath, 'Prepared local PNG path')),
        originalRef: requiredText(art.originalRef, 'Original artwork reference'),
        originalSha256: requiredText(art.originalSha256, 'Original artwork SHA-256'),
        preparedSha256: requiredText(art.preparedSha256, 'Prepared artwork SHA-256'),
      },
      supplierColors: (row.supplierColors as unknown[] | undefined) ?? [],
      expectedShopifyTitle: title && {
        value: requiredText(title.value, 'Expected Shopify title'),
        evidence: requiredText(title.evidence, 'Expected Shopify title evidence'),
      },
    });
  }
  return result;
}

export async function verifyPreparationArtwork(artwork: NonNullable<PreparationEvidence['artwork']>) {
  const png = readMockupifyPng(artwork.preparedPath);
  assertMockupifyPng(png, artwork.preparedSha256);
  const hash = createHash('sha256');
  try {
    const file = await open(artwork.originalPath);
    try {
      if (!(await file.stat()).isFile()) throw new Error('Expected a regular PNG file');
      const header = Buffer.alloc(8);
      const { bytesRead } = await file.read(header, 0, header.length, 0);
      if (bytesRead !== header.length || !header.equals(png.subarray(0, header.length))) throw new Error('Invalid PNG signature');
      for await (const bytes of file.createReadStream({ start: 0, autoClose: false })) hash.update(bytes);
    } finally {
      await file.close();
    }
  } catch {
    throw new WorkerError('PREPARATION_ORIGINAL_ARTWORK_READ', 'Supply a readable original PNG with the recorded artwork identity.');
  }
  if (hash.digest('hex') !== artwork.originalSha256) {
    throw new WorkerError('PREPARATION_ORIGINAL_ARTWORK_MISMATCH', 'The original PNG differs from the recorded artwork digest.');
  }
  return png;
}
