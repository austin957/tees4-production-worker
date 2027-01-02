import { verifyPreparation } from './mockupify-preparation-worker.js';
import { isDeepStrictEqual } from 'node:util';
import { integer, object, onlyKeys, requiredText } from './config.js';
import { mockupifyCorrelation, readApprovedMockupifyConfig } from './mockupify-preparation.js';
import { mockupifyDigest, requiresPhaseCReview, standingRegistrationScope, unresolvedMockupifyReview, usesRow15DispatchHold } from './mockupify-writer-model.js';
import type { MockupifyJournal, MockupifyOperation, MockupifyReview, StarsProviderObservation, SupervisedMockupifyPlan } from './mockupify-writer-model.js';
import { WorkerError } from './model.js';
import { assertExportWindow, assertProductionWindow, hasExportVerificationTime } from './production-schedule.js';
import { masterInput } from './sheets.js';
import { maxSkuBulkVariants } from './shopify-sku-write-adapter.js';

export const starsArtworkSku = '9412568726';
export const starsOriginalSha256 = 'f2e5c54c9af76be54aa5e63617bd6435c8297218551881a1c7f619dd54dcf2a7';
export const starsRow15 = { productSku: '9412568726-202', row: 15, garment: 'Adult Shirt', templateId: 10679, variantCount: 156, colorCount: 20,
    pngSha256: '6c776ac128cea6cf2042084ef82c0f01b60cb81dba58c5f42d7f51039bd293aa',
    productionPngSha256: '9a2fc3a64800175ab8130fe1de919e579c509764ffa9e69b63d4e3c12e45a9a9',
    pngBytes: 749_561, width: 3300, height: 4781, dpi: 300,
    title: 'Stars, Stripes & Sparks', vendor: 'Tees 4', sheetArtworkName: 'elctrician tool flag',
    shopId: 'gid://shopify/Shop/76973965603', shopDomain: '64c645.myshopify.com',
} as const;
export const starsRow15ColorNames = [
  'Black', 'Coal', 'Charcoal', 'Heather Charcoal', 'Heather Graphite', 'Navy', 'Deep Blue', 'Indigo',
  'Heather Indigo Blue', 'Royal', 'Heather Royal', 'Burgundy', 'Heather Burgundy', 'Cardinal',
  'Forest Green', 'Military Green', 'Purple', 'Cassis', 'Brown', 'Teal',
] as const;
export const starsAssignments = [
  starsRow15,
  { productSku: '9412568726-320', row: 16, garment: 'Adult Sweatshirt', templateId: 10681 },
  { productSku: '9412568726-213', row: 17, garment: "Women's Shirt", templateId: 10684 },
  { productSku: '9412568726-202LS', row: 18, garment: 'Adult LongSleeve Shirt', templateId: 10683 },
] as const;
export const starsRoyalSmall = { name: 'Royal', id: 20139, size: 'Small' } as const;
export function hasStarsRoyalSmall(colors: readonly { name: string; id: number; sizes: string[] }[]) {
  return colors.some(color => color.name === starsRoyalSmall.name && color.id === starsRoyalSmall.id &&
    color.sizes.includes(starsRoyalSmall.size));
}

export const starsMinimumMargin = 60;
const freshnessMs = 30 * 60_000;
const sha = (value: unknown) => typeof value === 'string' && /^[\da-f]{64}$/u.test(value);

export function starsAssignment(sku: string) {
  const found = starsAssignments.find(member => member.productSku === sku);
  if (!found) throw new WorkerError('STARS_ASSIGNMENT_SCOPE', 'Use one of the four exact supervised Stars Product SKUs.');
  return found;
}

export function assertStarsPlan(plan: SupervisedMockupifyPlan) {
  const { source, correlation, review, stars, artwork, colors, catalogColors } = plan;
  const member = starsAssignment(correlation.productSku);
  const identity = mockupifyCorrelation(masterInput.spreadsheetId, member.productSku);
  const mappings = readApprovedMockupifyConfig();
  const mapping = mappings.config.mappings.find(entry => entry.garment === member.garment);
  const row15 = member === starsRow15;
  const evidenceKeys = ['artworkApprovalDigest', 'exportEvidenceDigest', 'phaseCPlanDigest', 'variation'];
  if (row15) evidenceKeys.push('namedColorEvidenceDigest');
  if (row15 && stars?.ownerRetailReview === true) evidenceKeys.push('ownerRetailReview');
  if (!stars || plan.electricianBatch || ![stars.phaseCPlanDigest, stars.artworkApprovalDigest, stars.exportEvidenceDigest].every(sha) ||
      !isDeepStrictEqual(Object.keys(stars).sort(), evidenceKeys.sort()) ||
      !['Adult', 'Youth', 'Toddler', 'Infant'].includes(stars.variation) ||
      correlation.spreadsheetId !== masterInput.spreadsheetId || correlation.correlationId !== identity.correlationId ||
      correlation.batchName !== identity.batchName || correlation.designReference !== identity.designReference ||
      correlation.artworkSku !== starsArtworkSku || source.artworkSku !== starsArtworkSku || source.productSku !== member.productSku ||
      correlation.sourceRow !== member.row || source.sourceRow !== member.row || source.garment !== member.garment ||
      source.completion !== null || mapping?.templateId !== member.templateId || correlation.mockupifyTemplateId !== member.templateId ||
      correlation.mappingFingerprint !== mappings.approval.fingerprint || plan.sourceEvidence !== mockupifyDigest([masterInput, [source]]) ||
      artwork.originalSha256 !== starsOriginalSha256 || !/^drive:[\w-]+@revision:[\w-]+$/u.test(artwork.originalRef) ||
      !sha(artwork.preparedSha256) || artwork.preparedSha256 !== correlation.preparedArtworkSha256 ||
      !colors.length || colors.length !== catalogColors.length || colors.some((color, index) =>
        color.mockupifyColorId !== catalogColors[index]!.id || color.name !== catalogColors[index]!.name) ||
      !isDeepStrictEqual(catalogColors.map(color => color.id), correlation.mockupifyColorIds) ||
      unresolvedMockupifyReview(review).some(key => key !== 'publicationSafety' || !usesRow15DispatchHold(plan)) ||
      !review.product.tags.includes('adjust') ||
      (review.product.variants?.length ?? Infinity) > maxSkuBulkVariants ||
      (row15 && (!hasStarsRoyalSmall(catalogColors) || starsRow15.pngSha256 !== artwork.preparedSha256 || starsRow15.variantCount !== review.product.variants?.length ||
        stars.variation !== 'Adult' || !sha(stars.namedColorEvidenceDigest) ||
        source.title !== starsRow15.title || source.vendor !== starsRow15.vendor || source.sheetArtworkName !== starsRow15.sheetArtworkName ||
        review.design.title !== starsRow15.title || review.design.vendor !== starsRow15.vendor ||
        review.product.title !== starsRow15.title || review.product.vendor !== starsRow15.vendor || review.product.status !== 'ACTIVE' ||
        review.shop.id !== starsRow15.shopId || review.shop.domain !== starsRow15.shopDomain ||
        !isDeepStrictEqual(source.rawColors?.split(',').map(name => name.trim()), starsRow15ColorNames) ||
        !isDeepStrictEqual(colors.map(color => color.name), starsRow15ColorNames) ||
        !isDeepStrictEqual(correlation.namedColors, colors.map(({ name, mockupifyColorId }) => ({ name, mockupifyColorId }))) ||
        colors.some(color => 'code' in color || !color.evidence?.trim() ||
          !Number.isSafeInteger(color.mockupifyColorId) || color.mockupifyColorId < 1) ||
        new Set(correlation.mockupifyColorIds).size !== starsRow15.colorCount ||
        review.product.variants.some(({ options, price }) =>
          !options.Color || !(price === null ? stars.ownerRetailReview === true : /^\d+(?:\.\d{1,2})?$/u.test(price)))))) {
    throw new WorkerError('STARS_ADMISSION_SCOPE', 'The exact verified source, artwork, catalog and initial Shopify review must match this assignment.');
  }
  const actual = review.product.variants!.map(variant => mockupifyDigest(variant.options)).sort();
  const expected = catalogColors.flatMap(color => color.sizes.map(size => mockupifyDigest({ Color: color.name, Size: size }))).sort();
  if (!isDeepStrictEqual(actual, expected) || new Set(actual).size !== actual.length) {
    throw new WorkerError('STARS_VARIANT_REVIEW', 'The retail review must cover exactly the live template Color and Size matrix.');
  }
}

export function assertProductionRowPlan(plan: SupervisedMockupifyPlan, allowPhaseCRegistration = false) {
  if (!plan?.correlation || !plan.source || !plan.review?.product || !plan.review.design || !plan.review.shop ||
      !plan.artwork || !Array.isArray(plan.colors) || !Array.isArray(plan.catalogColors)) {
    throw new WorkerError('PRODUCTION_ROW_SCOPE', 'Supply a complete Phase C production-row plan.');
  }
  const row = plan.productionRow;
  const { correlation, source, review, artwork, colors, catalogColors } = plan;
  const mapping = readApprovedMockupifyConfig();
  const identity = mockupifyCorrelation(masterInput.spreadsheetId, correlation.productSku);
  const variants = review.product.variants;
  const phaseC = requiresPhaseCReview(plan);
  const pending = phaseC && allowPhaseCRegistration;
  if (row?.registrationScope === standingRegistrationScope &&
      (!sha(row.standingPolicyDigest) || !row.mockupAsset?.originalVersion || source.sourceRow < 12 || correlation.productSku === starsRow15.productSku)) {
    throw new WorkerError('PRODUCTION_ROW_SCOPE', 'Standing registration requires a scoped policy and an unprotected row.');
  }
  if (pending && (review.product.title !== null || review.product.descriptionHtml !== null ||
      review.publicationSafety !== null || review.exclusiveBatchControlEvidence !== null ||
      review.shop.connectionEvidence !== '' || review.initialDescriptionEvidence !== undefined ||
      review.expectedInitialDescription !== undefined || review.variantOptionsEvidence !== undefined ||
      correlation.planFingerprint !== row?.phaseCPlanDigest)) {
    throw new WorkerError('MOCKUPIFY_PENDING_REVIEW', 'This Phase C registration has unresolved operation review and is held from provider writes.');
  }
  if (phaseC && !pending && (!review.product.title?.trim() || !review.shop.connectionEvidence?.trim() ||
      !review.publicationSafety || !review.initialDescriptionEvidence?.trim() ||
      correlation.planFingerprint !== row?.phaseCPlanDigest)) {
    throw new WorkerError('MOCKUPIFY_PENDING_REVIEW', 'Supply independent evidence for the exact Shopify output and provider connection.');
  }
  const mockupAsset = row?.mockupAsset;
  if (mockupAsset?.preparation) verifyPreparation(plan);
  else if (mockupAsset && (mockupAsset.variation !== row?.variation ||
      mockupAsset.mockupSha256 !== artwork.preparedSha256 ||
      mockupAsset.mockupSha256 !== correlation.preparedArtworkSha256 ||
      mockupAsset.policy !== 'mockup-only-resize-palette-v1' ||
      mockupAsset.status !== 'MOCKUP_ASSET_METHOD_APPROVED' ||
      !sha(mockupAsset.productionSha256 ?? '') ||
      !Number.isSafeInteger(mockupAsset.bytes) || mockupAsset.bytes < 8 ||
      mockupAsset.bytes > 1_500_000 ||
      !Number.isSafeInteger(mockupAsset.width) || mockupAsset.width < 1 || mockupAsset.width > 1800 ||
      !Number.isSafeInteger(mockupAsset.height) || mockupAsset.height < 1 ||
      !mockupAsset.driveFileId?.trim())) {
    throw new WorkerError('PRODUCTION_ROW_MOCKUP_POLICY', 'The mockup-only file proof must match exact prepared artwork and standing owner policy.');
  }
  const variantDigest = (options: Record<string, string>, price: string | null) =>
    mockupifyDigest(phaseC ? { options, price } : options);
  const pairs = catalogColors.flatMap(color => color.sizes.map(Size => variantDigest({ Color: color.name, Size }, color.price))).sort();
  if (!row || plan.stars || plan.electricianBatch || starsAssignments.some(item => item.productSku === correlation.productSku) ||
      ![row.phaseCPlanDigest, row.artworkApprovalDigest, row.exportEvidenceDigest, row.preparationEvidenceDigest].every(sha) ||
      !['Adult', 'Youth', 'Toddler', 'Infant'].includes(row.variation) ||
      correlation.spreadsheetId !== masterInput.spreadsheetId || Object.entries(identity).some(([key, value]) =>
        correlation[key as keyof typeof identity] !== value) ||
      !Number.isSafeInteger(source.sourceRow) || source.sourceRow < 2 || source.sourceRow !== correlation.sourceRow ||
      !source.artworkSku?.trim() || source.artworkSku !== correlation.artworkSku ||
      !source.productSku?.trim() || source.productSku !== correlation.productSku || source.completion !== null ||
      !source.title?.trim() || (!phaseC && source.title !== review.product.title) || source.title !== review.design.title ||
      source.vendor !== review.product.vendor || source.vendor !== review.design.vendor ||
      plan.sourceEvidence !== mockupifyDigest([masterInput, [source]]) ||
      correlation.mappingFingerprint !== mapping.approval.fingerprint ||
      !mapping.config.mappings.some(entry => entry.garment === source.garment && entry.templateId === correlation.mockupifyTemplateId) ||
      !/^drive:[\w-]+@revision:[\w-]+$/u.test(artwork.originalRef) || !sha(artwork.originalSha256) ||
      !sha(artwork.preparedSha256) || artwork.preparedSha256 !== correlation.preparedArtworkSha256 ||
      !colors.length || colors.length !== catalogColors.length || colors.some((color, index) =>
        color.mockupifyColorId !== catalogColors[index]!.id || color.name !== catalogColors[index]!.name || !color.evidence.trim()) ||
      !isDeepStrictEqual(catalogColors.map(color => color.id), correlation.mockupifyColorIds) ||
      new Set(correlation.mockupifyColorIds).size !== colors.length ||
      (correlation.namedColors !== undefined && !isDeepStrictEqual(correlation.namedColors,
        colors.map(({ name, mockupifyColorId }) => ({ name, mockupifyColorId })))) ||
      (!pending && unresolvedMockupifyReview(review).length > 0) || review.product.status !== 'ACTIVE' || !review.product.tags.includes('adjust') ||
      !variants || variants.some(variant => variant.price === null) || variants.length > maxSkuBulkVariants || new Set(pairs).size !== pairs.length ||
      !isDeepStrictEqual(pairs, variants.map(variant => variantDigest(variant.options, variant.price)).sort()) ||
      (phaseC && (!review.designerAttribution.trim() || !review.design.description.includes(review.designerAttribution)))) {
    throw new WorkerError('PRODUCTION_ROW_SCOPE', 'Confirm the exact approved source, artwork, catalog and Shopify output for this physical row.');
  }
}

export function parseStarsObservation(value: unknown): StarsProviderObservation {
  const row = object(value, 'Current provider observation');
  onlyKeys(row, ['correlationId', 'shopId', 'shopDomain', 'batchId', 'designId', 'observedAt', 'connectionEvidence',
    'exclusiveBatchControlEvidence', 'publication', 'hextom', 'creationIsolation'], 'Current provider observation');
  const when = (value: unknown, name: string) => integer(value, name, 1, Number.MAX_SAFE_INTEGER);
  let publication: StarsProviderObservation['publication'];
  if (row.publication !== undefined) {
    const policy = object(row.publication, 'Current Mockupify publication policy');
    onlyKeys(policy, ['verifiedAt', 'evidence', 'livePublications', 'stagedPublications'], 'Current Mockupify publication policy');
    if (policy.livePublications !== 0 || policy.stagedPublications !== 0) {
      throw new WorkerError('STARS_PUBLICATION_EVIDENCE_REQUIRED', 'Verify zero live and staged channel publications for this export route.');
    }
    publication = { verifiedAt: when(policy.verifiedAt, 'Publication observation time'),
      evidence: requiredText(policy.evidence, 'Independent publication policy observation'), livePublications: 0, stagedPublications: 0 };
  }
  let hextom: StarsProviderObservation['hextom'];
  if (row.hextom !== undefined) {
    const hold = object(row.hextom, 'Current Hextom hold');
    onlyKeys(hold, ['verifiedAt', 'holdUntil', 'evidence', 'verifiedBy', 'paused', 'noPendingWork', 'noInFlightWork'], 'Current Hextom hold');
    if (hold.paused !== true || hold.noPendingWork !== true || hold.noInFlightWork !== true) {
      throw new WorkerError('STARS_HEXTOM_HOLD_UNVERIFIED', 'Review the live Hextom pause, pending queue and in-flight work for this shop.');
    }
    hextom = { verifiedAt: when(hold.verifiedAt, 'Hextom observation time'), holdUntil: when(hold.holdUntil, 'Hextom hold expiry'),
      evidence: requiredText(hold.evidence, 'Independent Hextom observation reference'),
      verifiedBy: requiredText(hold.verifiedBy, 'Hextom reviewer'), paused: true, noPendingWork: true, noInFlightWork: true };
  }
  let creationIsolation: StarsProviderObservation['creationIsolation'];
  if (row.creationIsolation !== undefined) {
    const isolation = object(row.creationIsolation, 'Standing creation isolation');
    onlyKeys(isolation, ['verifiedAt', 'validUntil', 'evidence', 'verifiedBy', 'templateIds', 'publicationTasksExcluded',
      'skuAndTagTasksExcluded', 'noPendingWork', 'noInFlightWork'], 'Standing creation isolation');
    const ids = isolation.templateIds;
    if (hextom || !Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length ||
        isolation.publicationTasksExcluded !== true || isolation.skuAndTagTasksExcluded !== true ||
        isolation.noPendingWork !== true || isolation.noInFlightWork !== true) {
      throw new WorkerError('PHASE_C_CREATION_ISOLATION_REQUIRED', 'Verify that downstream tasks and queued work cannot reach newly exported products.');
    }
    creationIsolation = { verifiedAt: when(isolation.verifiedAt, 'Isolation verification time'),
      validUntil: when(isolation.validUntil, 'Isolation expiration'), templateIds: ids.map(id => when(id, 'Isolated template ID')),
      evidence: requiredText(isolation.evidence, 'Independent downstream isolation reference'),
      verifiedBy: requiredText(isolation.verifiedBy, 'Isolation verifier'), publicationTasksExcluded: true,
      skuAndTagTasksExcluded: true, noPendingWork: true, noInFlightWork: true };
  }
  return {
    correlationId: requiredText(row.correlationId, 'Observed correlation ID'), shopId: requiredText(row.shopId, 'Observed shop GID'),
    shopDomain: requiredText(row.shopDomain, 'Observed shop domain'),
    batchId: row.batchId === null ? null : when(row.batchId, 'Observed batch ID'),
    designId: row.designId === null ? null : when(row.designId, 'Observed design ID'),
    observedAt: when(row.observedAt, 'Mockupify observation time'), connectionEvidence: requiredText(row.connectionEvidence, 'Observed Mockupify Shopify connection'),
    exclusiveBatchControlEvidence: requiredText(row.exclusiveBatchControlEvidence, 'Observed exclusive batch control'),
    ...(hextom ? { hextom } : {}),
    ...(creationIsolation ? { creationIsolation } : {}),
    ...(publication ? { publication } : {}),
  };
}

export function starsSafety(observation: StarsProviderObservation): MockupifyReview['publicationSafety'] | undefined {
  const window = observation.creationWindow;
  if (window && observation.publication) {
    const hold = observation.hextom;
    const startsAt = Math.max(window.approvedAt, observation.observedAt, observation.publication.verifiedAt);
    return { evidence: window.evidence, startsAt, endsAt: Math.min(window.expiresAt, hold?.holdUntil ?? Infinity),
      minimumMinutes: starsMinimumMargin,
      ...(hold ? { hextomHold: { source: hold.evidence, verifiedAt: hold.verifiedAt, noPendingWork: true as const,
        noInFlightWork: true as const } } : {}) };
  }
  const isolation = observation.creationIsolation;
  if (isolation && observation.publication) return { evidence: isolation.evidence,
    startsAt: Math.max(isolation.verifiedAt, observation.observedAt, observation.publication.verifiedAt),
    endsAt: isolation.validUntil, minimumMinutes: starsMinimumMargin };
  const hold = observation.hextom;
  if (!hold) return undefined;
  return { evidence: hold.evidence, startsAt: hold.verifiedAt, endsAt: hold.holdUntil, minimumMinutes: starsMinimumMargin,
    hextomHold: { source: hold.evidence, verifiedAt: hold.verifiedAt, noPendingWork: true, noInFlightWork: true } };
}

export function assertStarsObservation(journal: MockupifyJournal, operation: MockupifyOperation,
  observation: StarsProviderObservation, now: number, margin?: number) {
  const { plan, batchId, designId } = journal;
  const continuous = plan.productionRow?.registrationScope === standingRegistrationScope && plan.productionRow.continuousCreation === true;
  const isolation = observation.creationIsolation;
  const validTime = (time: number) => Number.isSafeInteger(time) && time <= now && now - time <= freshnessMs;
  if (observation.correlationId !== plan.correlation.correlationId || observation.shopId !== plan.review.shop.id ||
      observation.shopDomain !== plan.review.shop.domain || observation.batchId !== batchId || observation.designId !== designId ||
      (!continuous && !validTime(observation.observedAt)) || !observation.connectionEvidence?.trim() || !observation.exclusiveBatchControlEvidence?.trim()) {
    throw new WorkerError('STARS_PROVIDER_OBSERVATION_REQUIRED', 'Refresh the exact Mockupify connection and exclusive batch observation.');
  }
  if (observation.creationWindow) {
    const grant = observation.creationWindow;
    const publication = observation.publication;
    const safety = starsSafety(observation);
    if (!continuous || isolation || !publication || !safety ||
        publication.livePublications !== 0 || publication.stagedPublications !== 0 || !publication.evidence.trim() ||
        !grant.owner.trim() || !grant.evidence.trim() || !grant.templateIds.includes(plan.correlation.mockupifyTemplateId) ||
        !hasExportVerificationTime(now, safety.startsAt, safety.endsAt, starsMinimumMargin)) {
      throw new WorkerError('PHASE_C_CREATION_WINDOW_EVIDENCE_REQUIRED', 'Verify the owner grant and independent zero-publication evidence for this export route.');
    }
    if (operation === 'start_export') {
      const hold = observation.hextom;
      if (hold && (!validTime(hold.verifiedAt) || hold.verifiedAt < safety.startsAt ||
          !hold.paused || !hold.noPendingWork || !hold.noInFlightWork || !hold.evidence.trim() || !hold.verifiedBy.trim())) {
        throw new WorkerError('STARS_HEXTOM_HOLD_UNVERIFIED', 'Refresh the independent Hextom hold before this SKU-enabled export.');
      }
      if (margin === undefined || margin < starsMinimumMargin || !hasExportVerificationTime(now, safety.startsAt, safety.endsAt, margin)) {
        throw new WorkerError('STARS_EXPORT_MARGIN_REQUIRED', 'The owner grant must cover the configured export safety margin.');
      }
      assertExportWindow(now, margin);
    } else {
      assertProductionWindow(now, 30_000, 'MOCKUPIFY_WINDOW');
    }
    return;
  }
  if (continuous || isolation) {
    const publication = observation.publication;
    const safety = starsSafety(observation);
    if (!continuous || !isolation || observation.hextom || !publication || !safety ||
        publication.livePublications !== 0 || publication.stagedPublications !== 0 || !publication.evidence.trim() ||
        !isolation.templateIds.includes(plan.correlation.mockupifyTemplateId) || !isolation.verifiedBy.trim() || !isolation.evidence.trim() ||
        !isolation.publicationTasksExcluded || !isolation.skuAndTagTasksExcluded || !isolation.noPendingWork || !isolation.noInFlightWork ||
        safety.endsAt - Math.min(isolation.verifiedAt, observation.observedAt, publication.verifiedAt) > 7 * 86_400_000 ||
        !hasExportVerificationTime(now, safety.startsAt, safety.endsAt, starsMinimumMargin)) {
      throw new WorkerError('PHASE_C_CREATION_ISOLATION_REQUIRED', 'Supply current independent isolation and zero-publication evidence for the installed template.');
    }
    if (operation === 'start_export') {
      if (margin === undefined || margin < starsMinimumMargin || !hasExportVerificationTime(now, safety.startsAt, safety.endsAt, margin)) {
        throw new WorkerError('STARS_EXPORT_MARGIN_REQUIRED', 'The standing isolation must cover the configured export safety margin.');
      }
      assertExportWindow(now, margin);
    }
    return;
  }
  if (operation !== 'start_export') return;
  if (margin === undefined || margin < starsMinimumMargin) {
    throw new WorkerError('STARS_EXPORT_MARGIN_REQUIRED', 'Configure an export safety margin of at least 60 minutes.');
  }
  const effective = Math.max(margin, plan.review.publicationSafety?.minimumMinutes ?? starsMinimumMargin);
  assertExportWindow(now, effective);
  const policy = observation.publication;
  if ((plan.productionRow || plan.correlation.productSku === starsRow15.productSku) &&
      (!policy || !validTime(policy.verifiedAt) || !policy.evidence?.trim() || policy.livePublications !== 0 || policy.stagedPublications !== 0)) {
    throw new WorkerError('STARS_PUBLICATION_EVIDENCE_REQUIRED', 'Refresh the independent publication policy evidence for this export route.');
  }
  const hold = observation.hextom;
  if (!hold || !validTime(hold.verifiedAt) || hold.paused !== true || hold.noPendingWork !== true || hold.noInFlightWork !== true ||
      !hold.evidence?.trim() || !hold.verifiedBy?.trim() || !hasExportVerificationTime(now, hold.verifiedAt, hold.holdUntil, effective)) {
    throw new WorkerError('STARS_HEXTOM_HOLD_UNVERIFIED', 'Supply a fresh provider-side Hextom pause and verified empty queues through the verification margin.');
  }
}
