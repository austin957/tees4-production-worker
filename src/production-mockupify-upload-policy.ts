import { verifyPreparation } from './mockupify-preparation-worker.js';
import { inspectLossyPalettePng, isIndexedArtworkPng } from './artwork-png.js';
import { assertMockupifyPng, mockupifyDesignPngMaxBytes } from './mockupify-preparation.js';
import { standingMockupPreviewPolicy } from './production-mockupify-standing-policy.js';
import { WorkerError } from './model.js';
import { readArtworkUploadHandoffs } from './production-artwork-handoff.js';
import { isAbsolute } from 'node:path';
import { requiresPhaseCReview } from './mockupify-writer-model.js';
import type { SupervisedMockupifyPlan } from './mockupify-writer-model.js';

/**
 * A production-row upload may use an owner-approved mockup-only palette asset
 * only when its exact Phase C provenance is pinned. This check does NOT
 * authorize a provider write, a print derivative or Shopify publication.
 */
export function assertProductionMockupPreview(plan: SupervisedMockupifyPlan, png: Uint8Array) {
  const evidence = plan.productionRow?.mockupAsset;
  if (evidence?.preparation) {
    verifyPreparation(plan, png);
    return { verified: true as const, policy: evidence.policy, writeAuthorized: false as const, productionFileUnchanged: true as const };
  }
  const invalid = () => new WorkerError('MOCKUPIFY_MOCKUP_ASSET_PROVENANCE',
    'The indexed PNG requires a standing-approved, source-pinned mockup-only proof.');
  if (!plan.productionRow || !evidence ||
      evidence.status !== 'MOCKUP_ASSET_METHOD_APPROVED' ||
      evidence.policy !== standingMockupPreviewPolicy.policy ||
      evidence.variation !== plan.productionRow.variation ||
      !/^[a-f0-9]{64}$/u.test(evidence.productionSha256 ?? '') ||
      typeof evidence.driveFileId !== 'string' || !evidence.driveFileId.trim() ||
      evidence.mockupSha256 !== plan.artwork.preparedSha256 ||
      evidence.mockupSha256 !== plan.correlation.preparedArtworkSha256 ||
      !Number.isSafeInteger(evidence.bytes) || evidence.bytes !== png.length ||
      evidence.bytes > mockupifyDesignPngMaxBytes ||
      !Number.isSafeInteger(evidence.width) || !Number.isSafeInteger(evidence.height) ||
      evidence.width < 1 || evidence.height < 1 || evidence.width > 1800) throw invalid();
  assertMockupifyPng(png, evidence.mockupSha256);
  if (!isIndexedArtworkPng(png)) throw invalid();
  const checked = inspectLossyPalettePng(Buffer.from(png));
  if (checked.width !== evidence.width || checked.height !== evidence.height) throw invalid();
  return { verified: true as const, policy: standingMockupPreviewPolicy.policy,
    writeAuthorized: false as const, productionFileUnchanged: true as const };
}

/**
 * Re-check the *latest* verified finished-artwork receipt before general
 * Mockupify registration/upload. A superseded or blocked upload must not
 * accidentally authorize an old visual asset.
 */
export function assertCurrentMockupHandoff(plan: SupervisedMockupifyPlan, journalPath: string | undefined) {
  const asset = plan.productionRow?.mockupAsset;
  if (!asset || !journalPath || !isAbsolute(journalPath)) {
    throw new WorkerError('MOCKUPIFY_HANDOFF_JOURNAL_REQUIRED',
      'Supply the current protected artwork upload journal for this mockup-only production row.');
  }
  const preparation = asset.preparation && verifyPreparation(plan);
  const matches = readArtworkUploadHandoffs(journalPath, true).filter(item =>
    item.artworkSku === plan.correlation.artworkSku && item.variation === asset.variation);
  const pin = matches[0]?.sourcePin;
  if (matches.length !== 1 || (preparation ?
      !pin || pin.fileId !== preparation.source.fileId || pin.version !== preparation.source.version ||
      pin.revisionId !== preparation.source.revisionId || pin.sha256 !== preparation.source.sha256 :
      matches[0]!.driveFileId !== asset.driveFileId || matches[0]!.outputSha256 !== asset.productionSha256) ||
      (requiresPhaseCReview(plan) && matches[0]!.sourceSha256 !== plan.artwork.originalSha256)) {
    throw new WorkerError('MOCKUPIFY_HANDOFF_SUPERSEDED',
      'The standing-approved mockup preview is not pinned to the latest successful production upload.');
  }
  return { verified: true as const, currentProductionSha256: matches[0]!.outputSha256, driveFileId: matches[0]!.driveFileId,
    mockupSha256: asset.mockupSha256 };
}
