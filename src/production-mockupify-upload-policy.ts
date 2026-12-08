import { inspectLossyPalettePng, isIndexedArtworkPng } from './artwork-png.js';
import { assertMockupifyPng, mockupifyDesignPngMaxBytes } from './mockupify-preparation.js';
import { standingMockupPreviewPolicy } from './production-mockupify-standing-policy.js';
import { WorkerError } from './model.js';
import type { SupervisedMockupifyPlan } from './mockupify-writer-model.js';

/**
 * A production-row upload may use an owner-approved mockup-only palette asset
 * only when its exact Phase C provenance is pinned. This check does NOT
 * authorize a provider write, a print derivative or Shopify publication.
 */
export function assertProductionMockupPreview(plan: SupervisedMockupifyPlan, png: Uint8Array) {
  const evidence = plan.productionRow?.mockupAsset;
  const invalid = () => new WorkerError('MOCKUPIFY_MOCKUP_ASSET_PROVENANCE',
    'The indexed PNG requires a standing-approved, source-pinned mockup-only proof.');
  if (!plan.productionRow || !evidence ||
      evidence.status !== 'MOCKUP_ASSET_METHOD_APPROVED' ||
      evidence.policy !== standingMockupPreviewPolicy.policy ||
      evidence.variation !== plan.productionRow.variation ||
      !/^[a-f0-9]{64}$/u.test(evidence.productionSha256) ||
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
