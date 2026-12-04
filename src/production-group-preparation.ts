import { isDeepStrictEqual } from 'node:util';
import { inspectArtworkPng } from './artwork-png.js';
import { object, onlyKeys, readJson, requiredText } from './config.js';
import { parseMockupifyReview } from './mockupify-pilot.js';
import { readMockupifyPng, assertMockupifyPng } from './mockupify-preparation.js';
import { assertMockupifyMetadataReview } from './mockupify-writer.js';
import { mockupifyDigest, unresolvedMockupifyReview } from './mockupify-writer-model.js';
import type { MockupifyReviewInput } from './mockupify-writer-model.js';
import { WorkerError } from './model.js';
import type { readQueueArtworkReview } from './production-artwork-cli.js';
import type { ArtworkVariation } from './production-artwork-config.js';
import { productionWidths } from './production-artwork-resize.js';
import type { GroupPreparation } from './production-group.js';
import type { prepareProduction } from './production-preparation.js';
import { maxSkuBulkVariants } from './shopify-sku-write-adapter.js';

export function readGroupReviews(path: string) {
  const manifest = object(readJson(path, 'Artwork group member reviews'), 'Artwork group member reviews');
  onlyKeys(manifest, ['members'], 'Artwork group member reviews');
  return object(manifest.members, 'Reviews keyed by exact Product SKU');
}

type PhaseC = Awaited<ReturnType<typeof prepareProduction>>;
type ArtworkReview = Awaited<ReturnType<typeof readQueueArtworkReview>>;
type GroupMemberReview = { review: MockupifyReviewInput; providerEvidenceDigest: string };

function stop(code: string): never {
  throw new WorkerError(code, 'Review independent artwork and initial Mockupify export evidence for the exact Product SKU.');
}

export function reviewGroupInitialOutput(phaseC: PhaseC, input: unknown): GroupMemberReview {
  const { plan } = phaseC;
  const record = object(input, 'Reviewed export member');
  onlyKeys(record, ['metadata', 'provider'], 'Reviewed export member');
  const review = parseMockupifyReview(record.metadata);
  assertMockupifyMetadataReview(plan.source, review);
  const provider = object(record.provider, 'Independent initial Shopify output evidence');
  onlyKeys(provider, ['reference', 'shopId', 'templateId', 'colorIds', 'livePublications', 'stagedPublications',
    'remainsUnpublishedUntilReview', 'product'], 'Independent initial Shopify output evidence');
  const reference = requiredText(provider.reference, 'Initial Shopify output evidence reference');
  if (unresolvedMockupifyReview(review).length || !review.publicationSafety?.hextomHold ||
      review.designerAttribution !== plan.artwork.designerAttribution || review.shop.id !== plan.expectedShopify.shopId ||
      review.shop.domain !== plan.expectedShopify.domain || review.product.title !== plan.expectedShopify.title?.value ||
      review.design.title !== plan.source.title || !review.design.description.includes(plan.source.description ?? '\0') ||
      !review.product.tags.includes('adjust') || (review.product.variants?.length ?? Infinity) > maxSkuBulkVariants) {
    stop('GROUP_MEMBER_METADATA_OR_HEXTOM_UNVERIFIED');
  }
  const options = review.product.variants!.map(variant => variant.options);
  if (!isDeepStrictEqual(options, plan.expectedShopify.variants.map(variant => variant.options))) {
    stop('GROUP_MEMBER_VARIANT_MATRIX_CHANGED');
  }
  if (provider.shopId !== review.shop.id || provider.templateId !== plan.mappings.template.id ||
      !isDeepStrictEqual(provider.colorIds, plan.mockupify.correlation.mockupifyColorIds) || provider.livePublications !== 0 ||
      provider.stagedPublications !== 0 || provider.remainsUnpublishedUntilReview !== true || !isDeepStrictEqual(provider.product, review.product)) {
    stop('GROUP_MEMBER_PROVIDER_OUTPUT_UNVERIFIED');
  }
  return { review, providerEvidenceDigest: mockupifyDigest({ ...provider, reference }) };
}

export function prepareGroupMember(phaseC: PhaseC, artwork: ArtworkReview, variation: ArtworkVariation, reviewed: unknown): GroupPreparation {
  const { plan, planDigest } = phaseC;
  const asset = artwork.checked?.original;
  if (!artwork.checked || !asset?.revisionId || artwork.productSku !== plan.source.productSku ||
      artwork.artworkSku !== plan.source.artworkSku || artwork.variation !== variation || artwork.checked.currentSourceDigest !== plan.sourceDigest ||
      artwork.checked.approval.sha256 !== plan.artwork.preparedSha256 || asset.sha256 !== plan.artwork.originalSha256 ||
      `drive:${asset.fileId}@revision:${asset.revisionId}` !== plan.artwork.originalRef) {
    stop('GROUP_MEMBER_ARTWORK_REVIEW_UNVERIFIED');
  }
  const png = readMockupifyPng(artwork.pngPath);
  assertMockupifyPng(png, plan.artwork.preparedSha256);
  if (inspectArtworkPng(png, { expectedDpi: 300, staticOnly: true }).width !== productionWidths[variation]) {
    stop('GROUP_MEMBER_ARTWORK_DIMENSIONS');
  }
  const colors = plan.mockupify.correlation.mockupifyColorIds.map((id, index) => ({
    id, name: plan.colors[index]!.name, sizes: plan.colors[index]!.sizes,
  }));
  return {
    productSku: artwork.productSku, sourceDigest: plan.sourceDigest, phaseCDigest: planDigest, variation,
    artworkSha256: plan.artwork.preparedSha256, artworkReviewDigest: mockupifyDigest([artwork.checked, artwork.derivedFromSha256 ?? null]),
    originalSha256: plan.artwork.originalSha256, originalRef: plan.artwork.originalRef,
    templateId: plan.mappings.template.id, colors, ...reviewGroupInitialOutput(phaseC, reviewed),
  };
}
