import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { inspectArtworkPng, inspectLossyPalettePng } from './artwork-png.js';
import { assertMockupifyPng, mockupifyDesignPngMaxBytes } from './mockupify-preparation.js';
import { mockupifyDigest, sha256 } from './mockupify-writer-model.js';
import type { MockupifyJournal, SupervisedMockupifyPlan } from './mockupify-writer-model.js';
import { WorkerError } from './model.js';
import { prepareMockupifyPreview } from './production-mockupify-preview.js';
import { standingMockupPreviewDecision, standingMockupPreviewPolicy } from './production-mockupify-standing-policy.js';
import { assertProductionWindow } from './production-schedule.js';

import { productionWidths } from './production-artwork-resize.js';

export function preparationProfile(values: (string | undefined)[]) {
  if (!values.length || values.some(v => !v || !Object.hasOwn(productionWidths, v))) invalid();
  return [...new Set(values)].sort().map(v => v + '-' + productionWidths[v as keyof typeof productionWidths] + 'px300dpi').join('_');
}
function validProfile(profile: string) {
  return typeof profile === 'string' && profile === preparationProfile(profile.split('_').map(v => v.split('-')[0]));
}

type Source = { profile: string; artworkSku: string; folderId: string; fileId: string; version: string; revisionId: string; sha256: string };
const requirements = { format: 'image/png', static: true, maxBytes: mockupifyDesignPngMaxBytes };
const method = standingMockupPreviewPolicy;
const parameters = { method: method.policy, widths: method.widths, colors: method.colors, dither: method.dither,
  upscale: false, transparency: true, dpi: 300, encoder: 1 };
export type PreparationReceipt = {
  source: Source; inputKey: string; requirements: typeof requirements; parameters: typeof parameters;
  status: 'PREPARED_AND_VERIFIED' | 'SKIPPED_NOT_REQUIRED';
  sourceBytes: number; outputSha256: string; bytes: number; width: number; height: number;
  paletteColors: number | null; digest: string;
};
function invalid(): never {
  throw new WorkerError('MOCKUPIFY_PREPARATION_INVALID', 'Require the exact approved original, compatibility decision and verified output.');
}
const key = (source: Source) => mockupifyDigest({ source, requirements, parameters });
function validate(receipt: PreparationReceipt, source: Source, png?: Buffer) {
  if (!receipt || typeof receipt !== 'object') invalid();
  const { digest, ...body } = receipt;
  const skip = receipt.status === 'SKIPPED_NOT_REQUIRED';
  if (!isDeepStrictEqual(source, receipt.source) || !isDeepStrictEqual(receipt.requirements, requirements) ||
      !isDeepStrictEqual(receipt.parameters, parameters) || receipt.inputKey !== key(source) ||
      digest !== mockupifyDigest(body) || !/^[a-f0-9]{64}$/.test(source.sha256) ||
      !/^[a-f0-9]{64}$/.test(receipt.outputSha256) ||
      ![receipt.bytes, receipt.sourceBytes, receipt.width, receipt.height].every(n => Number.isSafeInteger(n) && n > 0) ||
      receipt.bytes > requirements.maxBytes || skip !== (receipt.sourceBytes <= requirements.maxBytes) ||
      skip !== (source.sha256 === receipt.outputSha256)) invalid();
  if (skip) {
    if (receipt.paletteColors !== null || receipt.sourceBytes !== receipt.bytes) invalid();
  } else if (receipt.status !== 'PREPARED_AND_VERIFIED' || standingMockupPreviewDecision({
    status: 'AWAITING_MOCKUP_VISUAL_REVIEW', candidateSha256: receipt.outputSha256, candidateSize: receipt.bytes,
    paletteColors: receipt.paletteColors, width: receipt.width, transparencyVerified: true, sourceVerified: true,
  }).reviewRequired) invalid();
  if (png) {
    assertMockupifyPng(png, receipt.outputSha256);
    const image = skip ? inspectArtworkPng(png, { staticOnly: true }) : inspectLossyPalettePng(png);
    if (png.length !== receipt.bytes || image.width !== receipt.width || image.height !== receipt.height) invalid();
  }
}

export function verifyPreparation(plan: SupervisedMockupifyPlan, png?: Uint8Array) {
  const asset = plan.productionRow?.mockupAsset;
  const r = asset?.preparation;
  if (!asset || !r || !plan.productionRow?.continuousCreation || !plan.productionRow.standingPolicyDigest ||
      asset.driveFileId !== undefined || asset.productionSha256 !== undefined ||
      !r.source || !validProfile(r.source.profile) ||
      !r.source.profile.split('_').includes(preparationProfile([plan.productionRow.variation])) ||
      r.source.artworkSku !== plan.source.artworkSku || r.source.artworkSku !== plan.correlation.artworkSku ||
      r.source.version !== asset.originalVersion || !r.source.version || !r.source.revisionId || !r.source.folderId || !r.source.fileId ||
      plan.artwork.originalRef !== 'drive:' + r.source.fileId + '@revision:' + r.source.revisionId ||
      r.source.sha256 !== plan.artwork.originalSha256 || r.outputSha256 !== plan.artwork.preparedSha256 ||
      r.outputSha256 !== plan.correlation.preparedArtworkSha256 || asset.mockupSha256 !== r.outputSha256 ||
      asset.variation !== plan.productionRow.variation || asset.width !== r.width || asset.height !== r.height ||
      asset.bytes !== r.bytes || asset.policy !== method.policy || asset.status !== 'MOCKUP_ASSET_METHOD_APPROVED') invalid();
  validate(r, r.source, png && Buffer.from(png));
  return r;
}

// Invoked after the caller's fresh export detail and Shopify readback, never
// as a replacement for those checks. A claim on its own is not reconciliation.
export function reconciledPreparation(journal: MockupifyJournal) {
  const { plan, skuHandoff, shopifyProductGid, exportId } = journal;
  const { correlation } = plan;
  const assignment = skuHandoff?.assignment;
  if (!journal.exportTerminal || journal.exportStatus !== 'validated_for_binding_review' || journal.publicationObserved ||
      ![journal.batchId, journal.designId, exportId].every(id => typeof id === 'number' && Number.isSafeInteger(id) && id > 0) ||
      !journal.claims.start_export || Object.values(journal.claims).some(c => !c || !['acknowledged', 'recovered'].includes(c.state)) ||
      !shopifyProductGid || !assignment || skuHandoff.exportId !== exportId || !skuHandoff.variants.length ||
      assignment.productId !== shopifyProductGid || assignment.productSku !== correlation.productSku ||
      assignment.artworkSku !== correlation.artworkSku || assignment.shopId !== plan.review.shop.id ||
      assignment.spreadsheetId !== correlation.spreadsheetId || assignment.rowNumber !== correlation.sourceRow ||
      journal.observedProductGids.length !== 1 || journal.observedProductGids[0] !== shopifyProductGid) {
    throw new WorkerError('ARTWORK_RECONCILIATION_REQUIRED', 'Require a terminal export and exact reconciled garment identity.');
  }
  return verifyPreparation(plan);
}

// Classify only entry-specific read errors. Storage failures and writes remain fatal.
export function readPreparationEntry<T>(read: () => T): T {
  try { return read(); }
  catch (error) {
    if (error instanceof SyntaxError || (error instanceof Error && 'code' in error &&
        ['EACCES', 'EPERM', 'EBUSY', 'ENOENT', 'ENOTDIR', 'EISDIR', 'ELOOP'].includes(String(error.code)))) invalid();
    throw error;
  }
}

// Called only after current source approval, attribution and sheet identity checks.
// The journal embeds this receipt. The cache is disposable and never grants authority.
export async function prepareMockupifyAsset(source: Source, original: Buffer, directory: string, clock: () => number,
  expected?: PreparationReceipt, readOnly = false) {
  if (!validProfile(source.profile) || !source.artworkSku || !source.fileId || !source.folderId || !source.version || !source.revisionId ||
      sha256(original) !== source.sha256) invalid();
  const image = inspectArtworkPng(original, { staticOnly: true });
  const inputKey = key(source);
  const root = join(directory, 'mockupify-preparation-v1');
  const location = join(root, inputKey);
  const read = (path: string) => {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > requirements.maxBytes) invalid();
    return readFileSync(path);
  };
  if (expected) validate(expected, source);
  if (existsSync(root) && !lstatSync(root).isDirectory()) invalid();
  if (!existsSync(location)) {
    if (expected) invalid(); // A registered operation must recover the original receipt, never silently replace it.
    const skip = original.length <= requirements.maxBytes;
    let png = original;
    let paletteColors: number | null = null;
    if (!skip) {
      assertProductionWindow(clock(), 30_000);
      const result = await prepareMockupifyPreview(original, clock);
      if (!result.candidate || !result.colors || result.candidateSha256 !== sha256(result.candidate)) {
        throw new WorkerError('MOCKUP_ASSET_REVIEW_REQUIRED', 'No approved derivative fits the upload limit.');
      }
      png = result.candidate;
      paletteColors = result.colors;
    }
    const { width, height } = skip ? image : inspectArtworkPng(png, { staticOnly: true, expectedDpi: 300 });
    const body: Omit<PreparationReceipt, 'digest'> = {
      source, inputKey, requirements, parameters, sourceBytes: original.length, outputSha256: sha256(png),
      status: skip ? 'SKIPPED_NOT_REQUIRED' : 'PREPARED_AND_VERIFIED', bytes: png.length, width, height, paletteColors,
    };
    const receipt = { ...body, digest: mockupifyDigest(body) };
    validate(receipt, source, png);
    if (expected && !isDeepStrictEqual(expected, receipt)) invalid();
    if (readOnly) return { receipt, png, path: null };
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const temp = mkdtempSync(join(root, '.stage-'));
    try {
      if (!skip) writeFileSync(join(temp, source.profile + '-' + receipt.outputSha256 + '.png'), png, { flag: 'wx', mode: 0o600 });
      writeFileSync(join(temp, 'receipt.json'), JSON.stringify(receipt), { flag: 'wx', mode: 0o600 });
      renameSync(temp, location);
    } finally { rmSync(temp, { recursive: true, force: true }); }
  }
  const receipt = readPreparationEntry<PreparationReceipt>(() => {
    if (!lstatSync(location).isDirectory()) invalid();
    return JSON.parse(read(join(location, 'receipt.json')).toString('utf8'));
  });
  validate(receipt, source);
  if (receipt.sourceBytes !== original.length || receipt.width > image.width ||
      receipt.height !== Math.max(1, Math.round(image.height * receipt.width / image.width)) ||
      (expected && !isDeepStrictEqual(receipt, expected))) invalid();
  const path = receipt.status === 'SKIPPED_NOT_REQUIRED' ? null : join(location, source.profile + '-' + receipt.outputSha256 + '.png');
  const png = path ? readPreparationEntry(() => read(path)) : original;
  validate(receipt, source, png);
  return { receipt, png, path };
}
