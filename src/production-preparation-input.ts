import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { checkArtworkFile, managedArtworkCurrent, managedArtworkManifest } from './artwork-evidence-storage.js';
import { isIndexedArtworkPng } from './artwork-png.js';
import { object, onlyKeys, readJson, requiredText } from './config.js';
import { assertMockupifyPng, parseNamedColorEvidence, readMockupifyPng } from './mockupify-preparation.js';
import { mockupifyDigest } from './mockupify-writer-model.js';
import { WorkerError } from './model.js';
import type { VerifiedLossyArtwork } from './production-artwork-cli.js';

import type { VerifiedStagedPhaseCArtwork } from './production-phase-c-artwork-evidence.js';

export interface PreparationEvidence {
  stagedMockup?: Omit<VerifiedStagedPhaseCArtwork, 'variation'> & {
    variation: import('./production-artwork-config.js').ArtworkVariation;
  };
  approvedRetailPrice?: string;
  stagedCatalogDigest?: string;
  driveArtwork?: { manifestPath: string; manifestDigest: string; snapshot: string; provenance: Record<string, unknown> };
  artworkSku: string;
  sheetArtworkName: string;
  designerAttribution: string;
  artwork: {
    originalPath: string;
    preparedPath: string;
    originalRef: string;
    originalSha256: string;
    preparedSha256: string;
    lossyReview?: string;
  } | null;
  supplierColors: unknown[];
  namedColors?: ReturnType<typeof parseNamedColorEvidence>;
  expectedShopifyTitle: { value: string; evidence: string } | null;
}

export function readPreparationEvidence(path: string | undefined): Map<string, PreparationEvidence> {
  const result = new Map<string, PreparationEvidence>();
  if (path === undefined) return result;
  const file = resolve(requiredText(path, 'Preparation evidence path'));
  const manifest = object(readJson(file, 'production preparation evidence'), 'Production preparation evidence');
  onlyKeys(manifest, ['schemaVersion', 'assignments', 'driveArtwork'], 'Production preparation evidence');
  if (manifest.schemaVersion !== 1 || !Array.isArray(manifest.assignments)) {
    throw new WorkerError('PREPARATION_EVIDENCE_SCHEMA', 'Use version 1 of the production preparation evidence manifest.');
  }
  let managed: Omit<NonNullable<PreparationEvidence['driveArtwork']>, 'provenance'> | undefined;
  if (manifest.driveArtwork !== undefined || basename(file) === managedArtworkManifest) {
    const marker = object(manifest.driveArtwork, 'Managed Drive evidence manifest');
    onlyKeys(marker, ['snapshot'], 'Managed Drive evidence manifest');
    const snapshot = requiredText(marker.snapshot, 'Drive evidence queue snapshot');
    const manifestDigest = mockupifyDigest(manifest);
    if (!managedArtworkCurrent(file, manifestDigest, snapshot)) {
      throw new WorkerError('PREPARATION_DRIVE_EVIDENCE_STALE', 'Use the current completed Drive artwork report and its verified draft manifest.');
    }
    managed = { manifestPath: file, manifestDigest, snapshot };
  }
  for (const value of manifest.assignments) {
    const row = object(value, 'Preparation assignment');
    onlyKeys(row, ['productSku', 'artworkSku', 'sheetArtworkName', 'designerAttribution', 'artwork',
      'supplierColors', 'namedColors', 'expectedShopifyTitle', ...(managed ? ['driveProvenance'] : [])], 'Preparation assignment');
    const productSku = requiredText(row.productSku, 'Product SKU');
    if (result.has(productSku)) throw new WorkerError('PREPARATION_EVIDENCE_DUPLICATE', 'The manifest repeats a Product SKU.');
    const art = row.artwork == null ? null : object(row.artwork, 'Artwork files');
    if (art) onlyKeys(art, ['originalPath', 'preparedPath', 'originalRef', 'originalSha256', 'preparedSha256',
      ...(!managed ? ['lossyReview'] : [])], 'Artwork files');
    const title = row.expectedShopifyTitle == null ? null : object(row.expectedShopifyTitle, 'Expected Shopify title');
    if (title) onlyKeys(title, ['value', 'evidence'], 'Expected Shopify title');
    if (row.supplierColors !== undefined && !Array.isArray(row.supplierColors)) {
      throw new WorkerError('PREPARATION_COLOR_EVIDENCE', 'Supply supplier colors as an array in source order.');
    }
    const namedColors = row.namedColors === undefined ? undefined : parseNamedColorEvidence(row.namedColors);
    if (namedColors && Array.isArray(row.supplierColors) && row.supplierColors.length) {
      throw new WorkerError('PREPARATION_COLOR_EVIDENCE', 'Use one color evidence path per assignment.');
    }
    if (managed && (!art || !/^[a-f0-9]{64}$/u.test(String(art.originalSha256)) ||
        !/^[a-f0-9]{64}$/u.test(String(art.preparedSha256)) || art.originalPath !== art.originalSha256 + '.png' ||
        art.preparedPath !== art.preparedSha256 + '.png')) {
      throw new WorkerError('PREPARATION_DRIVE_EVIDENCE_PATH', 'Use the original files staged inside the Drive artwork scan directory.');
    }
    result.set(productSku, {
      ...(managed ? { driveArtwork: { ...managed, provenance: object(row.driveProvenance, 'Drive artwork provenance') } } : {}),
      artworkSku: requiredText(row.artworkSku, 'Artwork SKU'),
      sheetArtworkName: requiredText(row.sheetArtworkName, 'Exact Master Input artwork name'),
      designerAttribution: requiredText(row.designerAttribution, 'Designer attribution'),
      artwork: art && {
        originalPath: resolve(dirname(file), requiredText(art.originalPath, 'Original local PNG path')),
        preparedPath: resolve(dirname(file), requiredText(art.preparedPath, 'Prepared local PNG path')),
        originalRef: requiredText(art.originalRef, 'Original artwork reference'),
        originalSha256: requiredText(art.originalSha256, 'Original artwork SHA-256'),
        preparedSha256: requiredText(art.preparedSha256, 'Prepared artwork SHA-256'),
        ...(art.lossyReview !== undefined ? { lossyReview: resolve(dirname(file), requiredText(art.lossyReview, 'Lossy review path')) } : {}),
      },
      supplierColors: (row.supplierColors as unknown[] | undefined) ?? [],
      ...(namedColors ? { namedColors } : {}),
      expectedShopifyTitle: title && {
        value: requiredText(title.value, 'Expected Shopify title'),
        evidence: requiredText(title.evidence, 'Expected Shopify title evidence'),
      },
    });
  }
  return result;
}

export async function verifyPreparationArtwork(artwork: NonNullable<PreparationEvidence['artwork']>, lossy?: {
  review: VerifiedLossyArtwork | undefined;
  productSku: string;
  artworkSku: string;
  sourceDigest: string;
  attribution: string;
}) {
  const png = readMockupifyPng(artwork.preparedPath);
  assertMockupifyPng(png, artwork.preparedSha256);
  if (artwork.lossyReview !== undefined || isIndexedArtworkPng(png)) {
    const review = lossy?.review;
    if (!lossy || !review || review.reportPath !== artwork.lossyReview || review.pngPath !== artwork.preparedPath ||
        review.productSku !== lossy.productSku || review.artworkSku !== lossy.artworkSku ||
        review.attribution.value !== lossy.attribution || review.currentSourceDigest !== lossy.sourceDigest ||
        review.derived.sha256 !== artwork.preparedSha256 || review.pinnedOriginal.sha256 !== artwork.originalSha256 ||
        artwork.originalRef !== `drive:${review.pinnedOriginal.fileId}@revision:${review.pinnedOriginal.revisionId}`) {
      throw new WorkerError('PREPARATION_LOSSY_APPROVAL_REQUIRED', 'Connect the current lossy approval for the exact PNG, assignment and pinned source.');
    }
  }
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

export function currentDrivePreparation(input: PreparationEvidence, snapshot: string) {
  const managed = input.driveArtwork;
  return !managed || (managed.snapshot === snapshot &&
    managedArtworkCurrent(managed.manifestPath, managed.manifestDigest, managed.snapshot) &&
    !!input.artwork && checkArtworkFile(input.artwork.originalPath) && checkArtworkFile(input.artwork.preparedPath));
}
