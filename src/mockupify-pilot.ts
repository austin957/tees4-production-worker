import { isDeepStrictEqual } from 'node:util';
import { integer, object, onlyKeys, requiredText } from './config.js';
import { normalizeDescriptionText } from './mockupify-description.js';
import { WorkerError } from './model.js';
import { mockupifyDigest } from './mockupify-writer-model.js';
import type { MockupifyExportReviewInput, MockupifyReviewInput, SupervisedMockupifyPlan } from './mockupify-writer-model.js';
import { masterInput } from './sheets.js';

export const mockupifyPilot = {
  row: 9,
  artworkSku: '8419620257',
  productSku: '8419620257-S105',
  sheetArtworkName: 'SKU TEST',
  title: 'Bold Arrow Emblem',
  vendor: 'test test',
  attribution: 'Tees-4',
  designTags: ['Family', 'Grandpa'],
  templateTags: ['readytobuy', 'adult', 'S105', 'adjust', 'stock'],
  garment: 'Adult Tank Top',
  templateId: 10779,
  colors: [{ name: 'Black', id: 20514 }, { name: 'White', id: 20515 }],
  variantCount: 14,
  sizes: ['X-Small', 'Small', 'Medium', 'Large', 'X-Large', '2X-Large', '3X-Large'],
  catalogPrice: '18.99',
  shopId: 'gid://shopify/Shop/76973965603',
  shopDomain: '64c645.myshopify.com',
  pngSha256: '6bae2628c23f42d960ef36e488bde69f84fe994d68e084218674b465a9354d17',
};

function section(value: unknown, keys: string[], label: string) {
  const record = object(value, label);
  onlyKeys(record, keys, label);
  return record;
}

function exactText(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.isWellFormed() || value.includes('\u0000')) {
    throw new WorkerError('INVALID_INPUT', `${label} requires a string.`);
  }
  return value;
}

function parsePublicationSafety(value: unknown) {
  const safety = section(value, ['evidence', 'startsAt', 'endsAt', 'minimumMinutes', 'hextomHold'], 'Publication safety');
  const hold = safety.hextomHold === undefined ? undefined : section(safety.hextomHold,
    ['source', 'verifiedAt', 'noPendingWork', 'noInFlightWork'], 'Pre-export Hextom hold');
  if (hold && (hold.noPendingWork !== true || hold.noInFlightWork !== true)) {
    throw new WorkerError('SKU_HANDOFF_HEXTOM_HOLD_REQUIRED', 'Verify that Hextom has no pending or in-flight work that can affect the product.');
  }
  return {
    evidence: requiredText(safety.evidence, 'Publication safety evidence'),
    startsAt: integer(safety.startsAt, 'Publication safety startsAt', 1, Number.MAX_SAFE_INTEGER),
    endsAt: integer(safety.endsAt, 'Publication safety endsAt', 1, Number.MAX_SAFE_INTEGER),
    minimumMinutes: integer(safety.minimumMinutes, 'Publication safety minimumMinutes', 1, Number.MAX_SAFE_INTEGER),
    ...(hold ? { hextomHold: { source: requiredText(hold.source, 'Hextom dashboard or support evidence'),
      verifiedAt: integer(hold.verifiedAt, 'Hextom hold verifiedAt', 1, Number.MAX_SAFE_INTEGER),
      noPendingWork: true as const, noInFlightWork: true as const } } : {}),
  };
}

export function parseMockupifyExportReview(value: unknown): MockupifyExportReviewInput {
  const fields = section(value, ['descriptionSourceEvidence', 'variantOptionsEvidence', 'publicationSafety'], 'Export review');
  return {
    descriptionSourceEvidence: requiredText(fields.descriptionSourceEvidence, 'Blank-template and design-description evidence'),
    variantOptionsEvidence: requiredText(fields.variantOptionsEvidence, 'Shopify variant option evidence'),
    publicationSafety: parsePublicationSafety(fields.publicationSafety),
  };
}

export function parseMockupifyReview(value: unknown, pending = false, ownerRetailReview = false): MockupifyReviewInput {
  const review = section(value, [
    'artworkRegistryName', 'artworkNameResolution', 'designerAttribution', 'design', 'shop', 'product',
    'exclusiveBatchControlEvidence', 'publicationSafety', 'initialDescriptionEvidence',
  ], 'Metadata review');
  const design = section(review.design, ['title', 'description', 'extra_title', 'search_tags', 'vendor', 'extra_price'], 'Design review');
  const shop = section(review.shop, ['id', 'domain', 'connectionEvidence'], 'Shop review');
  const product = section(review.product, ['title', 'descriptionHtml', 'vendor', 'tags', 'variants', 'status'], 'Product review');
  const safety = pending && review.publicationSafety === null ? null :
    parsePublicationSafety(review.publicationSafety);
  const variants = product.variants;
  if (product.status !== 'ACTIVE' || !Array.isArray(product.tags) || (variants !== null && !Array.isArray(variants)) ||
    (!pending && variants === null)) {
    throw new WorkerError('INVALID_INPUT', 'Supply the expected Active product status, tags and variants.');
  }
  return {
    artworkRegistryName: requiredText(review.artworkRegistryName, 'Artwork registry name'),
    ...(review.artworkNameResolution === undefined ? {} : {
      artworkNameResolution: requiredText(review.artworkNameResolution, 'Artwork name resolution evidence'),
    }),
    designerAttribution: requiredText(review.designerAttribution, 'Designer attribution'),
    design: {
      title: exactText(design.title, 'Design title'),
      description: exactText(design.description, 'Design description'),
      extra_title: exactText(design.extra_title, 'Design extra_title'),
      search_tags: exactText(design.search_tags, 'Design search_tags'),
      vendor: exactText(design.vendor, 'Design vendor'),
      extra_price: exactText(design.extra_price, 'Design extra_price'),
    },
    shop: {
      id: requiredText(shop.id, 'Shop GID'),
      domain: requiredText(shop.domain, 'Shop domain'),
      connectionEvidence: requiredText(shop.connectionEvidence, 'Mockupify shop connection evidence'),
    },
    product: {
      title: pending && product.title === null ? null : exactText(product.title, 'Expected Shopify title'),
      descriptionHtml: pending && product.descriptionHtml === null ? null :
        exactText(product.descriptionHtml, 'Expected Shopify descriptionHtml'),
      vendor: exactText(product.vendor, 'Expected Shopify vendor'),
      tags: product.tags.map(tag => exactText(tag, 'Expected Shopify tag')),
      variants: variants === null ? null : variants.map(entry => {
        const variant = section(entry, ['options', 'price'], 'Expected Shopify variant');
        const options = object(variant.options, 'Expected Shopify variant options');
        return {
          options: Object.fromEntries(Object.entries(options).map(([name, selection]) =>
            [name, exactText(selection, 'Expected Shopify option value')])),
          price: ownerRetailReview && variant.price === null ? null : exactText(variant.price, 'Expected Shopify variant price'),
        };
      }),
      status: product.status,
    },
    exclusiveBatchControlEvidence: pending && review.exclusiveBatchControlEvidence === null ? null :
      requiredText(review.exclusiveBatchControlEvidence, 'Exclusive batch control evidence'),
    ...(review.initialDescriptionEvidence === undefined ? {} : {
      initialDescriptionEvidence: requiredText(review.initialDescriptionEvidence, 'Initial Shopify description evidence'),
    }),
    publicationSafety: safety,
  };
}

export function assertMockupifyPilotReview(review: MockupifyReviewInput): void {
  const pilot = mockupifyPilot;
  const { design, shop, product } = review;
  const expectedProductTags = [...pilot.designTags, ...pilot.templateTags].sort();
  if (review.artworkRegistryName !== pilot.title || review.designerAttribution !== pilot.attribution ||
    design.title !== pilot.title || design.vendor !== pilot.vendor || product.vendor !== pilot.vendor ||
    design.extra_title !== '' || design.extra_price !== '0.00' || design.search_tags !== pilot.designTags.join(', ') ||
    !isDeepStrictEqual([...product.tags].sort(), expectedProductTags) ||
    (product.variants !== null && product.variants.length !== pilot.variantCount) ||
    shop.id !== pilot.shopId || shop.domain !== pilot.shopDomain) {
    throw new WorkerError('MOCKUPIFY_PILOT_REVIEW_MISMATCH', 'The reviewed metadata must match the exact approved Bold Arrow Emblem pilot.');
  }
}

export function projectMockupifyPilotProduct(plan: SupervisedMockupifyPlan) {
  return {
    title: `${mockupifyPilot.title} ${mockupifyPilot.garment}`,
    variants: plan.catalogColors.flatMap(color => color.sizes.map(size => ({
      options: { Color: color.name, Size: size }, price: color.price,
    }))),
  };
}

export function assertMockupifyPilotPlan(plan: SupervisedMockupifyPlan): void {
  const pilot = mockupifyPilot;
  const { source, correlation, review, catalogColors } = plan;
  assertMockupifyPilotReview(review);
  if (correlation.spreadsheetId !== masterInput.spreadsheetId || source.sourceRow !== pilot.row ||
    source.artworkSku !== pilot.artworkSku || source.productSku !== pilot.productSku ||
    source.sheetArtworkName !== pilot.sheetArtworkName || source.title !== pilot.title ||
    source.vendor !== pilot.vendor || source.tags !== pilot.designTags.join(', ') || source.garment !== pilot.garment ||
    correlation.mockupifyTemplateId !== pilot.templateId ||
    !isDeepStrictEqual(correlation.mockupifyColorIds, pilot.colors.map(color => color.id)) ||
    !isDeepStrictEqual(catalogColors.map(({ id, name }) => ({ name, id })), pilot.colors) ||
    catalogColors.some(color => color.price !== pilot.catalogPrice)) {
    throw new WorkerError('MOCKUPIFY_PILOT_PLAN_MISMATCH', 'The live source and catalog must match the approved pilot row, template, colors and catalog price.');
  }
  if (correlation.preparedArtworkSha256 !== pilot.pngSha256) {
    throw new WorkerError('MOCKUPIFY_PNG_EVIDENCE_MISMATCH', 'The prepared artwork digest must match the approved pilot PNG.');
  }
  const combinations = new Set(catalogColors.flatMap(color =>
    color.sizes.map(size => JSON.stringify([color.name, size].sort()))));
  const reviewedCombinations = new Set(review.product.variants?.map(variant =>
    JSON.stringify(Object.values(variant.options).sort())));
  if (combinations.size !== pilot.variantCount ||
    (review.product.variants !== null && !isDeepStrictEqual(reviewedCombinations, combinations))) {
    throw new WorkerError('MOCKUPIFY_PILOT_VARIANTS_MISMATCH', 'Review all 14 distinct catalog color and size combinations with their expected Shopify option names and prices.');
  }
  if (!review.expectedInitialDescription) return;
  const sourceText = normalizeDescriptionText(source.description ?? '');
  if (!sourceText || normalizeDescriptionText(review.design.description) !== `${sourceText} Designed by ${pilot.attribution}`) {
    throw new WorkerError('MOCKUPIFY_PILOT_DESCRIPTION_MISMATCH', 'The uploaded description must match the reviewed source copy followed by the pilot attribution.');
  }
  const expected = projectMockupifyPilotProduct(plan);
  if (review.product.title !== expected.title) {
    throw new WorkerError('MOCKUPIFY_PILOT_REVIEW_MISMATCH', 'The Shopify title must match the approved design and template title.');
  }
  if (catalogColors.some(color => !isDeepStrictEqual([...color.sizes].sort(), [...pilot.sizes].sort())) ||
    !isDeepStrictEqual(review.product.variants?.map(mockupifyDigest).sort(), expected.variants.map(mockupifyDigest).sort())) {
    throw new WorkerError('MOCKUPIFY_PILOT_VARIANTS_MISMATCH', 'Expected Shopify variants must use the exact Color and Size values at the verified initial catalog price.');
  }
}
