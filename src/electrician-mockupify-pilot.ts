import { isDeepStrictEqual } from 'node:util';
import { inspectLossyPalettePng } from './artwork-png.js';
import { object, readJson } from './config.js';
import { encodeMockupifyDesignMultipart, isMockupifyDesignText, mockupifyDesignTextMaxLength } from './mockupify-design-upload.js';
import { assertMockupifyPng, mockupifyCorrelation, mockupifyDesignPngMaxBytes, readApprovedMockupifyConfig, readMockupifyPng } from './mockupify-preparation.js';
import { mockupifyReadOnly } from './mockupify-readonly.js';
import { electricianBatchName, electricianBatchRequestDigest, mockupifyDigest, mockupifyRequestDigest, sha256 } from './mockupify-writer-model.js';
import type { MockupifyPost, SupervisedMockupifyPlan } from './mockupify-writer-model.js';
import { asWorkerError, WorkerError } from './model.js';
import { masterInput } from './sheets.js';
import { ShopifyReadonlyClient, shopifyExportReadConfig, shopifyGid } from './shopify-readonly.js';

export const electricianPilot = {
  row: 11, productSku: '7392638536-202', artworkSku: '7392638536', title: 'American Experience Electrician',
  vendor: 'Tees 4', garment: 'Adult Shirt', templateId: 10679, attribution: 'Tees-4',
  pngSha256: 'da9324437950b2353763486e30a6ff814a07428d40d80b194075c75f72d78d51',
  phaseCPlanDigest: '3b4d1b9a3ac8cca8f48bd871f43c97fa10fb526b01b578e5875f95468f454c0c',
} as const;
const pilot = electricianPilot;
export { electricianBatchName, electricianBatchRequestDigest };

export function assertElectricianBatchPlan(plan: SupervisedMockupifyPlan, now: number, observedAt = plan.electricianBatch?.connectionObservedAt) {
  const { correlation, source, electricianBatch: scope } = plan;
  const identity = mockupifyCorrelation(masterInput.spreadsheetId, pilot.productSku);
  const request = { operation: 'create_batch', path: '/api/batches/', json: { name: correlation.batchName } } as const;
  if (!scope || scope.phaseCPlanDigest !== pilot.phaseCPlanDigest || correlation.batchName !== electricianBatchName ||
      mockupifyRequestDigest(request) !== electricianBatchRequestDigest || correlation.correlationId !== identity.correlationId ||
      correlation.designReference !== identity.designReference || correlation.spreadsheetId !== masterInput.spreadsheetId ||
      correlation.sourceRow !== pilot.row || correlation.productSku !== pilot.productSku || correlation.artworkSku !== pilot.artworkSku ||
      correlation.mockupifyTemplateId !== pilot.templateId || correlation.preparedArtworkSha256 !== pilot.pngSha256 ||
      correlation.planFingerprint !== pilot.phaseCPlanDigest || source.title !== pilot.title || source.vendor !== pilot.vendor ||
      plan.artwork.preparedSha256 !== pilot.pngSha256 || source.sourceRow !== pilot.row || source.productSku !== pilot.productSku ||
      source.artworkSku !== pilot.artworkSku || source.garment !== pilot.garment || source.completion !== null) {
    throw new WorkerError('MOCKUPIFY_ELECTRICIAN_BATCH_SCOPE', 'The batch plan must match the exact allowlisted assignment, artwork and request.');
  }
  if (typeof observedAt !== 'number' || !Number.isSafeInteger(observedAt) || observedAt > now || now - observedAt >= 30 * 60_000) {
    throw new WorkerError('MOCKUPIFY_ELECTRICIAN_CONNECTION_STALE', 'Refresh the independently observed shop connection and exclusive control evidence.');
  }
}

const approvedColors = new Map<string, number>([
  ['Black', 20083], ['Coal', 20093], ['Charcoal', 20092], ['Navy', 20132], ['Deep Blue', 20095], ['Indigo', 20124],
  ['Forest Green', 20097], ['Military Green', 20129], ['Burgundy', 20098], ['Cassis', 20091], ['Brown', 20087], ['Cardinal', 20089],
  ['Heather Charcoal', 20107], ['Heather Graphite', 20111], ['Heather Indigo Blue', 20109], ['Heather Burgundy', 20103],
  ['Heather Military Green', 20115], ['Heather Purple', 20119],
]);

const approvedPrice = (name: string) => name === 'Black' ? '19.98' : '19.99';
export function electricianApprovedColors() {
  return [...approvedColors].map(([name, id]) => ({ name, id, approvedPrice: approvedPrice(name) }));
}

export function electricianExportSelections(plan: SupervisedMockupifyPlan) {
  const colors = electricianApprovedColors();
  const byId = new Map(colors.map(color => [color.id as number, color]));
  const selections = plan.catalogColors;
  const sourceOrder = plan.source.rawColors?.split(',').map(color => color.trim());
  if (!isDeepStrictEqual(sourceOrder, selections.map(color => color.name)) ||
      !isDeepStrictEqual(plan.correlation.mockupifyColorIds, selections.map(color => color.id)) ||
      selections.length !== colors.length || new Set(selections.map(color => color.id)).size !== colors.length ||
      selections.some(color => byId.get(color.id)?.name !== color.name ||
        !Array.isArray(color.sizes) || !color.sizes.length || new Set(color.sizes).size !== color.sizes.length ||
        color.sizes.some(size => !size.trim() || size.trim() !== size))) {
    throw new WorkerError('MOCKUPIFY_ELECTRICIAN_EVIDENCE_MISMATCH', 'The uploaded journal must match the approved 18 colors and recorded size matrix.');
  }
  return selections.map(color => ({ ...color, approvedPrice: byId.get(color.id)!.approvedPrice }));
}

const invalid = (message: string): never => { throw new WorkerError('MOCKUPIFY_ELECTRICIAN_EVIDENCE_MISMATCH', message); };

export function assertElectricianPilotReviewOnly(productSku: string | null) {
  if (productSku === pilot.productSku) {
    throw new WorkerError('MOCKUPIFY_ELECTRICIAN_REVIEW_ONLY', 'Use the dedicated electrician batch workflow. This route cannot admit the electrician pilot.');
  }
}

function approvedTemplate() {
  const approved = readApprovedMockupifyConfig();
  const template = approved.config.mappings.find(mapping => mapping.garment === pilot.garment);
  if (!template || template.templateId !== pilot.templateId) return invalid('The approved Adult Shirt template changed.');
  return { template, mappingFingerprint: approved.approval.fingerprint };
}

export function inspectElectricianPhaseCPlan(value: unknown) {
  const plan = object(value, 'Phase C plan');
  const source = object(plan.source, 'Phase C Master Input row');
  const mappings = object(plan.mappings, 'Phase C template mappings');
  const template = object(mappings.template, 'Phase C template');
  const approved = approvedTemplate();
  const { description, rawColors } = source;
  if (plan.schemaVersion !== 1 || plan.mode !== 'read_only' || plan.executionAuthorized !== false ||
      source.sourceRow !== pilot.row || source.productSku !== pilot.productSku || source.artworkSku !== pilot.artworkSku ||
      source.title !== pilot.title || source.vendor !== pilot.vendor || source.garment !== pilot.garment || source.completion !== null ||
      typeof description !== 'string' || !description.trim() || typeof rawColors !== 'string' ||
      (source.tags !== null && typeof source.tags !== 'string') ||
      plan.sourceDigest !== mockupifyDigest([masterInput, [source]]) ||
      mappings.fingerprint !== approved.mappingFingerprint || template.id !== pilot.templateId ||
      template.title !== approved.template.templateTitle || template.type !== approved.template.templateType) {
    return invalid('The Phase C row, copy, source digest or approved template does not match the electrician pilot.');
  }
  const mockupify = object(plan.mockupify, 'Phase C Mockupify evidence');
  const design = object(mockupify.proposedDesign, 'Phase C proposed design');
  if (design.title !== source.title || design.description !== description || design.vendor !== source.vendor || design.sourceTags !== source.tags) {
    return invalid('The proposed design must preserve the exact reviewed Master Input copy and metadata.');
  }

  const names = rawColors.split(',').map(name => name.trim());
  if (names.length !== approvedColors.size || new Set(names).size !== names.length ||
      !Array.isArray(plan.colors) || plan.colors.length !== names.length) return invalid('Use all 18 distinct reviewed named colors.');
  const colors = plan.colors.map((value, index) => {
    const color = object(value, 'Phase C named color');
    const name = names[index]!;
    const id = approvedColors.get(name);
    if (id === undefined || color.name !== name || color.mockupifyColorId !== id || 'code' in color ||
        !Array.isArray(color.sizes) || !color.sizes.length || new Set(color.sizes).size !== color.sizes.length ||
        !color.sizes.every(size => typeof size === 'string' && size !== '' && size.trim() === size) ||
        typeof color.price !== 'string' || !/^\d+(?:\.\d{1,2})?$/u.test(color.price)) {
      return invalid('Verify the exact named colors, IDs and reviewed sizes and catalog prices in Master Input order.');
    }
    return { name, id, sizes: color.sizes as string[], catalogPrice: color.price, approvedPrice: approvedPrice(name) };
  });
  const identity = mockupifyCorrelation(masterInput.spreadsheetId, pilot.productSku);
  const correlation = object(mockupify.correlation, 'Phase C Mockupify correlation');
  if (correlation.correlationId !== identity.correlationId || correlation.batchName !== identity.batchName ||
      correlation.designReference !== identity.designReference || correlation.mockupifyTemplateId !== pilot.templateId ||
      correlation.preparedArtworkSha256 !== pilot.pngSha256 ||
      mockupifyDigest(correlation.mockupifyColorIds ?? null) !== mockupifyDigest(colors.map(color => color.id))) {
    return invalid('The Phase C correlation differs from the reviewed artwork and color selection.');
  }
  const artwork = object(plan.artwork, 'Phase C artwork');
  const receipt = object(artwork.lossyApproval, 'Phase C lossy receipt');
  const derivative = object(receipt.derivative, 'Phase C derivative');
  const visualApproval = object(receipt.approval, 'Phase C visual approval');
  if (artwork.preparedSha256 !== pilot.pngSha256 || artwork.designerAttribution !== pilot.attribution ||
      receipt.scope !== 'lossy_palette_visual_review_only' || receipt.executionAuthorized !== false || receipt.variation !== 'Adult' ||
      derivative.sha256 !== pilot.pngSha256 || visualApproval.sha256 !== pilot.pngSha256 || derivative.dpi !== 300 ||
      derivative.width !== 3300 || derivative.height !== 3410 || derivative.sizeBytes !== artwork.bytes ||
      !Number.isSafeInteger(artwork.bytes) || Number(artwork.bytes) < 1 || Number(artwork.bytes) > mockupifyDesignPngMaxBytes ||
      typeof artwork.originalRef !== 'string' || !/^drive:[^@]+@revision:.+$/u.test(artwork.originalRef) ||
      typeof artwork.originalSha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(artwork.originalSha256)) {
    return invalid('The Phase C packet must carry the pinned original and the approved Adult lossy PNG evidence.');
  }
  const shop = object(plan.expectedShopify, 'Phase C Shopify expectation');
  const shopId = shopifyGid(shop.shopId, 'Shop');
  if (typeof shop.domain !== 'string' || !/^[a-z0-9-]+\.myshopify\.com$/u.test(shop.domain) || shop.productId !== null) {
    return invalid('The Phase C packet must identify the target shop ahead of product creation.');
  }
  return { description, sourceTags: source.tags, sourceDigest: plan.sourceDigest, colors, shop: { id: shopId, domain: shop.domain },
    projectedShopifyTitle: shop.title ?? null, originalRef: artwork.originalRef, originalSha256: artwork.originalSha256,
    pngBytes: Number(artwork.bytes) };
}

export function readElectricianPhaseCPacket(path: string, pngPath: string) {
  const packet = object(readJson(path, 'accepted Phase C packet'), 'Accepted Phase C packet');
  const plan = object(packet.plan, 'Phase C plan');
  if (packet.mode !== 'read_only' || packet.executionAuthorized !== false || packet.state !== 'AWAITING_OWNER_REVIEW' ||
      packet.planDigest !== pilot.phaseCPlanDigest || mockupifyDigest(plan) !== pilot.phaseCPlanDigest) {
    return invalid('Supply the exact owner-accepted read-only Phase C packet.');
  }
  const evidence = inspectElectricianPhaseCPlan(plan);
  const png = readMockupifyPng(pngPath);
  assertMockupifyPng(png, pilot.pngSha256);
  const { width, height } = inspectLossyPalettePng(png);
  if (png.length !== evidence.pngBytes || width !== 3300 || height !== 3410) return invalid('The approved PNG metadata disagrees with Phase C.');
  return { ...evidence, png, plan };
}

export async function verifyElectricianMultipart(request: Extract<MockupifyPost, { operation: 'upload_design' }>, png: Buffer) {
  const encoded = encodeMockupifyDesignMultipart(request, png);
  const decoded = await new Response(encoded.body, { headers: { 'content-type': encoded.contentType } }).formData();
  const file = decoded.get('file');
  return [...decoded.keys()].length === Object.keys(request.fields).length + 1 &&
    Object.entries(request.fields).every(([name, value]) => decoded.get(name) === String(value)) &&
    file instanceof File && file.name === request.file.name && file.type === request.file.type && file.size === png.length &&
    sha256(Buffer.from(await file.arrayBuffer())) === request.file.sha256;
}

export async function reviewElectricianUploadMetadata(description: string, tags: string | null, png: Buffer) {
  const credit = `Designed by ${pilot.attribution}`;
  const alreadyCredited = description.split(/\r\n|\n|\r/u).includes(credit);
  const uploadDescription = alreadyCredited ? description : `${description}\n\n${credit}`;
  const sourceIssues = [
    ...(description.length > mockupifyDesignTextMaxLength ? ['DESCRIPTION_EXCEEDS_WRITER_LIMIT'] : []),
    ...(!description.isWellFormed() || description.includes('\u0000') ? ['DESCRIPTION_INVALID_TEXT'] : []),
    ...(!description.includes(pilot.attribution) ? ['DESCRIPTION_MISSING_ATTRIBUTION'] : []),
  ];
  const fields = { title: pilot.title, description: uploadDescription, vendor: pilot.vendor,
    search_tags: tags ?? '', extra_title: '', extra_price: '0.00' };
  const blockers = Object.entries(fields).filter(([, value]) => !isMockupifyDesignText(value)).map(([name]) => `INVALID_UPLOAD_FIELD:${name}`);
  if (fields.search_tags.split(',').some(tag => tag.trim() === 'adjust')) blockers.push('HEXTOM_TRIGGER_TAG_IN_DESIGN');
  let localMultipartVerified = false;
  if (!blockers.length) {
    // Exercise the actual encoder and byte decoder locally. This placeholder is never returned as a request.
    const request: Extract<MockupifyPost, { operation: 'upload_design' }> = { operation: 'upload_design', path: '/api/designs/',
      fields: { ...fields, batch: 1, design_id: 'local-encoding-check' },
      file: { name: 'review.png', type: 'image/png', sha256: sha256(png) } };
    localMultipartVerified = await verifyElectricianMultipart(request, png);
    if (!localMultipartVerified) blockers.push('LOCAL_MULTIPART_ROUND_TRIP_FAILED');
  }
  return { sourceDescriptionLength: description.length, uploadDescriptionLength: uploadDescription.length,
    maxLength: mockupifyDesignTextMaxLength, sourceIssues, appendedCredit: !alreadyCredited,
    sourceWordingPreserved: uploadDescription.startsWith(description), fields, localMultipartVerified, blockers };
}

export async function inspectElectricianLiveEvidence(evidence: ReturnType<typeof inspectElectricianPhaseCPlan>,
  readCatalog = () => mockupifyReadOnly().listProducts(),
  readShop = async () => {
    const client = new ShopifyReadonlyClient(shopifyExportReadConfig(process.env));
    const shop = await client.verifyShop();
    if (shop.id !== evidence.shop.id || shop.domain !== evidence.shop.domain) {
      throw new WorkerError('MOCKUPIFY_WRONG_SHOP', 'The configured Shopify shop differs from the accepted packet.');
    }
    await client.verifyExportPublicationAccess();
    return shop;
  }) {
  const [catalog, shop] = await Promise.allSettled([readCatalog(), readShop()]);
  const { template: approved } = approvedTemplate();
  const templates = catalog.status === 'fulfilled' ? catalog.value.filter(entry => entry.id === approved.templateId) : [];
  const observed = templates.length === 1 ? templates[0] : undefined;
  const catalogMatches = !!observed && !observed.library && observed.title === approved.templateTitle && observed.type === approved.templateType &&
    evidence.colors.every(color => {
      const matches = observed.colors.filter(entry => entry.id === color.id || entry.name === color.name);
      const match = matches[0];
      return matches.length === 1 && match?.id === color.id && match.name === color.name && match.price === color.approvedPrice &&
        mockupifyDigest(match.sizes) === mockupifyDigest(color.sizes);
    });
  return {
    template: { matchesAcceptedColorsSizesAndApprovedPrices: catalogMatches, tagsExposedByCatalog: false,
      error: catalog.status === 'rejected' ? asWorkerError(catalog.reason).code : null },
    shopify: { publicationReadAccess: shop.status === 'fulfilled' && shop.value.id === evidence.shop.id && shop.value.domain === evidence.shop.domain,
      error: shop.status === 'rejected' ? asWorkerError(shop.reason).code : null },
  };
}

export async function electricianMockupifyPilotPreview(args: string[], inspectLive = false) {
  if (args.length !== 2 && (args.length !== 0 || inspectLive)) {
    throw new WorkerError('CLI_USAGE', 'Supply both the accepted Phase C packet and approved PNG. The offline overview accepts neither.');
  }
  const evidence = args.length ? readElectricianPhaseCPacket(args[0]!, args[1]!) : null;
  const { template } = approvedTemplate();
  const identity = mockupifyCorrelation(masterInput.spreadsheetId, pilot.productSku);
  const batch: MockupifyPost = { operation: 'create_batch', path: '/api/batches/', json: { name: identity.batchName } };
  const colors = evidence?.colors ?? electricianApprovedColors().map(color => ({ ...color, sizes: null, catalogPrice: null }));
  const catalogPricesMatchApproved = evidence ? evidence.colors.every(color => color.catalogPrice === color.approvedPrice) : null;
  const metadata = evidence ? await reviewElectricianUploadMetadata(evidence.description, evidence.sourceTags, evidence.png) : null;
  const live = inspectLive && evidence ? await inspectElectricianLiveEvidence(evidence) : null;
  const pending = { approvalDigest: null, approval: null, durableClaimRequired: true, state: 'blocked' } as const;
  return {
    mode: 'read_only', executionAuthorized: false, ...(inspectLive ? { readOnlyChecksRequested: true } : { httpRequests: 0 }), journalClaims: 0,
    phaseC: { acceptedPlanDigest: pilot.phaseCPlanDigest, state: evidence ? 'local_packet_and_png_verified' : 'files_not_supplied',
      sourceDigest: evidence?.sourceDigest ?? null, requiresFreshPreflight: true },
    assignment: { sourceRow: pilot.row, productSku: pilot.productSku, artworkSku: pilot.artworkSku,
      title: pilot.title, description: evidence?.description ?? null, vendor: pilot.vendor, attribution: pilot.attribution, garment: pilot.garment },
    template, colors, artwork: { sha256: pilot.pngSha256, pngBytes: evidence?.pngBytes ?? null,
      originalRef: evidence?.originalRef ?? null, originalSha256: evidence?.originalSha256 ?? null },
    shopify: { shop: evidence?.shop ?? null, desiredTitle: pilot.title, phaseCShopifyTitle: evidence?.projectedShopifyTitle ?? null,
      expectedProductStatus: 'ACTIVE', expectedSalesChannelPublications: 0, verifiedElectricianPublicationBehavior: false,
      draftCreationSupportedByDocumentedRequest: false,
      catalogPricesMatchApproved, descriptionFitsWriter: metadata ? metadata.sourceIssues.length === 0 : null,
      titleComposition: 'Design title followed by template title, then optional extra title.',
      priceComposition: 'One design extra_price is added to every variant price. Preview uses 0.00.',
      expectedVariants: evidence?.colors.flatMap(color => color.sizes.map(size => ({ options: { Color: color.name, Size: size }, price: color.approvedPrice }))) ?? null },
    metadata, live,
    resolved: [
      ...(metadata?.localMultipartVerified ? ['CREDITED_DESCRIPTION_AND_EXACT_UPLOAD_FIELDS_VERIFIED_LOCALLY'] : []),
      ...(live?.template.matchesAcceptedColorsSizesAndApprovedPrices ? ['CURRENT_CATALOG_COLORS_SIZES_AND_BASE_PRICES_VERIFIED'] : []),
      ...(live?.shopify.publicationReadAccess ? ['TARGET_SHOP_PUBLICATION_READ_ACCESS_VERIFIED'] : []),
    ],
    missingEvidence: {
      exactShopifyTitle: 'Current account evidence for preserving the exact title despite the documented template title suffix.',
      exactShopifyDescription: 'Current template description settings and evidence that the exact design copy and credit appear in Shopify.',
      exportedPrices: 'A traceable same-template export or vendor evidence showing the expected variant prices with zero extra_price.',
      publicationAndHextom: 'Current account and template tags and export defaults, timestamped initial zero-publication evidence, and the current Hextom eligibility rules.',
    },
    operations: [
      { ...pending, operation: 'create_batch', request: batch, requestDigest: mockupifyRequestDigest(batch),
        requires: ['FRESH_OWNER_APPROVAL', 'ACTIVE_DURABILITY_ADMISSION', 'CURRENT_SOURCE_AND_FRESH_DUPLICATE_CHECK', 'EXCLUSIVE_BATCH_CONTROL', 'NO_EXISTING_BATCH_OR_DESIGN'] },
      { ...pending, operation: 'upload_design', request: null, requestDigest: null,
        intent: { path: '/api/designs/', batch: null, design_id: identity.designReference, title: pilot.title,
          description: metadata?.fields.description ?? null, vendor: pilot.vendor, sourceTags: evidence?.sourceTags ?? null,
          extra_price: metadata?.fields.extra_price ?? null, pngSha256: pilot.pngSha256 },
        requires: ['FRESH_OWNER_APPROVAL', 'ACKNOWLEDGED_OR_RECONCILED_BATCH', 'VERIFIED_EMPTY_ISOLATED_BATCH', 'EXACT_REVIEWED_MULTIPART_FIELDS', 'CURRENT_ARTWORK_APPROVAL'] },
      { ...pending, operation: 'start_export', request: null, requestDigest: null,
        intent: { path: '/api/exports/', batch: null, colors: evidence ? colors.map(color => color.id) : null },
        requires: ['FRESH_OWNER_APPROVAL', 'ACKNOWLEDGED_OR_RECONCILED_DESIGN', 'EXCLUSIVE_BATCH_WITH_EXACTLY_ONE_VERIFIED_DESIGN',
          'FRESH_SHOPIFY_DUPLICATE_AND_PUBLICATION_ACCESS_CHECKS', 'VERIFIED_EXACT_SHOPIFY_METADATA_AND_VARIANT_PRICES',
          'VERIFIED_ZERO_CURRENT_OR_STAGED_PUBLICATIONS_AND_HEXTOM_SAFETY', 'NO_EXISTING_EXPORT', 'EXPORT_WINDOW_MARGIN_CAPACITY_AND_QUOTA'] },
    ],
    blockers: ['USE_SEPARATE_BATCH_ONLY_AUTHORIZATION_PREVIEW', ...(!evidence ? ['ACCEPTED_PHASE_C_PACKET_AND_PNG_REQUIRED'] : []),
      ...(catalogPricesMatchApproved === false ? ['RESOLVE_CATALOG_PRICE_MISMATCH'] : []),
      ...(metadata?.blockers ?? []), ...(live && !live.template.matchesAcceptedColorsSizesAndApprovedPrices ? ['REFRESH_VERIFIED_TEMPLATE_CATALOG'] : []),
      ...(live && !live.shopify.publicationReadAccess ? ['VERIFY_TARGET_SHOP_PUBLICATION_READ_ACCESS'] : []),
      'VERIFY_SHOPIFY_TITLE_DESCRIPTION_TAGS_AND_VARIANT_PRICE_PROJECTION', 'VERIFY_ELECTRICIAN_EXPORT_PUBLICATION_BEHAVIOR'],
  };
}
