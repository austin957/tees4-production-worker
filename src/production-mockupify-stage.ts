import { createHash } from 'node:crypto';
import { prepareMockupifyPreview } from './production-mockupify-preview.js';
import { standingMockupPreviewDecision, standingMockupPreviewPolicy } from './production-mockupify-standing-policy.js';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { assertLosslessArtworkPng, inspectArtworkPng, optimizeArtworkPng } from './artwork-png.js';
import type { ArtworkUploadHandoff } from './production-artwork-handoff.js';
import { googleDriveArtwork } from './google-drive-artwork.js';
import { assertMockupifyPng, mockupifyDesignPngMaxBytes } from './mockupify-preparation.js';
import { WorkerError } from './model.js';
import type { AutomaticArtworkConfig } from './production-artwork-config.js';

const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const validSku = (value: string) => /^[A-Za-z0-9_-]+$/u.test(value);
type PreviewResult = Awaited<ReturnType<typeof prepareMockupifyPreview>>;
type StagedResult = Omit<ReturnType<typeof prepareMockupifyHandoffPng>, 'status'> & {
  status: string;
  mockupPreview?: { paletteColors: PreviewResult['colors']; resized: PreviewResult['resolutionChanged'];
    sourceDimensions: PreviewResult['sourceDimensions']; attempts: PreviewResult['attempts'] };
};
type Drive = ReturnType<typeof googleDriveArtwork>;

export function prepareMockupifyHandoffPng(original: Buffer, receipt: ArtworkUploadHandoff) {
  if (original.length !== receipt.sizeBytes || digest(original) !== receipt.outputSha256) {
    throw new WorkerError('MOCKUPIFY_HANDOFF_CHECKSUM', 'Production artwork does not match the verified upload journal.');
  }
  const dimensions = inspectArtworkPng(original, { staticOnly: true, expectedDpi: 300 });
  const improved = original.length > mockupifyDesignPngMaxBytes ? optimizeArtworkPng(original) : null;
  if (improved) assertLosslessArtworkPng(original, improved);
  const candidate = improved ?? original;
  const eligible = candidate.length <= mockupifyDesignPngMaxBytes;
  if (eligible) assertMockupifyPng(candidate, digest(candidate));
  return {
    status: eligible ? 'LOSSLESS_MOCKUPIFY_READY' as const : 'LOSSY_REVIEW_REQUIRED' as const,
    originalSize: original.length, candidateSize: candidate.length,
    originalSha256: receipt.outputSha256, candidateSha256: digest(candidate),
    pixelsIdentical: true, dimensions,
    candidate: eligible ? candidate : null,
  };
}

export async function readArtworkHandoffBytes(automatic: AutomaticArtworkConfig, receipt: ArtworkUploadHandoff,
  drive: Drive, files?: Awaited<ReturnType<Drive['list']>>) {
  const sku = receipt.artworkSku;
  files ??= await drive.list(automatic.destination.id);
  const expectedName = automatic.filenameTemplate === '{ArtworkSKU}.png' ?
    sku + '.png' : sku + '-' + receipt.variation + '.png';
  const found = files.filter(file => file.id === receipt.driveFileId || file.name === expectedName);
  if (found.length !== 1 || found[0]?.id !== receipt.driveFileId || found[0].name !== expectedName ||
      found[0].mimeType !== 'image/png' || found[0].size !== receipt.sizeBytes) {
    throw new WorkerError('MOCKUPIFY_HANDOFF_DESTINATION_CONFLICT', 'Drive output is missing or conflicts with the verified upload.');
  }
  const before = await drive.stat(automatic.destination.id, found[0].id);
  if (!isDeepStrictEqual(before, found[0])) {
    throw new WorkerError('MOCKUPIFY_HANDOFF_SOURCE_CHANGED', 'Drive output metadata changed before download.');
  }
  const bytes = await drive.download(automatic.destination.id, before);
  const after = await drive.stat(automatic.destination.id, before.id);
  if (!isDeepStrictEqual(before, after)) {
    throw new WorkerError('MOCKUPIFY_HANDOFF_SOURCE_CHANGED', 'Drive output metadata changed during download.');
  }
  return bytes;
}

/**
 * Read-only Drive handoff and local derivative staging. No Mockupify or Shopify writes.
 * After lossless attempts fail, a transparent resized/paletted preview may be staged
 * ONLY for visual review. No preview candidate is authorized for a provider upload;
 * production originals and source pixels remain unchanged in Google Drive.
 */
export async function stageMockupifyHandoff(options: {
  sku: string; outputDirectory: string; handoffs: ArtworkUploadHandoff[];
  automatic: AutomaticArtworkConfig; drive?: Drive;
}) {
  const { sku, outputDirectory, handoffs, automatic } = options;
  if (!validSku(sku)) throw new WorkerError('MOCKUPIFY_HANDOFF_SKU', 'Supply one exact Artwork SKU.');
  const matching = handoffs.filter(item => item.artworkSku === sku);
  if (!matching.length) throw new WorkerError('MOCKUPIFY_HANDOFF_NOT_FOUND', 'No verified artwork upload exists for the requested SKU.');
  const variationSet = new Set(matching.map(item => item.variation));
  if (variationSet.size !== matching.length) throw new WorkerError('MOCKUPIFY_HANDOFF_CONFLICT', 'Multiple upload receipts exist for one SKU and variation.');
  const drive = options.drive ?? googleDriveArtwork([automatic.destination]);
  const files = await drive.list(automatic.destination.id);
  const prepared: { variation: string; fileName: string; result: StagedResult; driveFileId: string }[] = [];
  for (const receipt of matching) {
    const bytes = await readArtworkHandoffBytes(automatic, receipt, drive, files);
    const lossless = prepareMockupifyHandoffPng(bytes, receipt);
    const preview = lossless.candidate ? null : await prepareMockupifyPreview(bytes);
    const result = preview && preview.candidate ? {
      ...lossless,
      status: preview.status,
      candidate: preview.candidate,
      candidateSha256: preview.candidateSha256!,
      candidateSize: preview.candidateSize!,
      dimensions: preview.dimensions!,
      pixelsIdentical: false,
      mockupPreview: { paletteColors: preview.colors, resized: preview.resolutionChanged,
        sourceDimensions: preview.sourceDimensions, attempts: preview.attempts },
    } : {
      ...lossless,
      ...(preview ? { status: preview.status, mockupPreview: {
        paletteColors: preview.colors, resized: preview.resolutionChanged,
        sourceDimensions: preview.sourceDimensions, attempts: preview.attempts } } : {}),
    };
    prepared.push({ variation: receipt.variation, fileName: sku + '-' + receipt.variation + '-mockupify.png',
      result, driveFileId: receipt.driveFileId });
  }
  // Do not create partial output on network/validation errors. Never overwrite another run.
  await mkdir(outputDirectory, { recursive: false, mode: 0o700 });
  const outputs = [];
  for (const { variation, fileName, result, driveFileId } of prepared) {
    const path = result.candidate ? join(outputDirectory, fileName) : null;
    if (path && result.candidate) {
      await writeFile(path, result.candidate, { flag: 'wx', mode: 0o600 });
      const saved = await readFile(path);
      assertMockupifyPng(saved, result.candidateSha256);
    }
    const policyDecision = result.status === 'AWAITING_MOCKUP_VISUAL_REVIEW' &&
      result.candidate && result.mockupPreview ?
      standingMockupPreviewDecision({
        status: result.status, candidateSha256: result.candidateSha256,
        candidateSize: result.candidateSize, paletteColors: result.mockupPreview.paletteColors,
        width: result.dimensions.width, transparencyVerified: true, sourceVerified: true,
      }) : null;
    outputs.push({
      artworkSku: sku, variation, driveFileId,
      productionSha256: result.originalSha256, productionBytes: result.originalSize,
      mockupifySha256: result.candidateSha256, candidateBytes: result.candidateSize,
      status: policyDecision?.status ?? result.status,
      ...(policyDecision ? { standingApproval: policyDecision } : {}),
      pixelSamplesPreserved: result.pixelsIdentical,
      dimensions: result.dimensions, candidatePath: path,
      ...('mockupPreview' in result ? { mockupPreview: result.mockupPreview } : {}),
    });
  }
  const manifest = { schemaVersion: 1, mode: 'local_mockupify_staging',
    executionAuthorized: false, artworkSku: sku, limitBytes: mockupifyDesignPngMaxBytes,
    standingMethodApproval: standingMockupPreviewPolicy.policy, outputs };
  await writeFile(join(outputDirectory, 'mockupify-artwork-staging.json'), JSON.stringify(manifest, null, 2),
    { flag: 'wx', mode: 0o600 });
  return manifest;
}
