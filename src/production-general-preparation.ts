import { inspectArtworkPng, inspectLossyPalettePng } from './artwork-png.js';
import { requiredText } from './config.js';
import { googleDriveArtwork } from './google-drive-artwork.js';
import type { SupervisedSourceRow, SupervisedMockupifyPlan } from './mockupify-writer-model.js';
import { generalPhaseCScope, mockupifyDigest } from './mockupify-writer-model.js';
import { isMockupifyDesignText } from './mockupify-design-upload.js';
import { WorkerError } from './model.js';
import type { GeneralPolicy, GeneralProductRule } from './production-general-policy.js';
import { generalRule, generalScopeDigest } from './production-general-policy.js';
import type { ArtworkConfig } from './production-artwork-config.js';
import { readArtworkUploadHandoffs } from './production-artwork-handoff.js';
import { verifyLocalArtworkSource } from './production-artwork.js';
import { resolveStagedPhaseCColors } from './production-phase-c-artwork-evidence.js';
import type { VerifiedSupplierColors } from './production-supplier-color-mapping.js';
import { prepareMockupifyPreview } from './production-mockupify-preview.js';
import { readArtworkHandoffBytes } from './production-mockupify-stage.js';
import { standingMockupPreviewDecision, standingMockupPreviewPolicy } from './production-mockupify-standing-policy.js';
import type { PreparationEvidence } from './production-preparation-input.js';
import type { prepareProduction } from './production-preparation.js';
import { readApprovedMockupifyConfig } from './mockupify-preparation.js';
import { assertProductionRowPlan } from './stars-supervised.js';

type Catalog = Parameters<typeof resolveStagedPhaseCColors>[2];
type Approved = ReturnType<typeof readApprovedMockupifyConfig>;

export function generalMappingDigests(approved: Approved, colors: VerifiedSupplierColors) {
  return { templateMappingDigest: approved.approval.fingerprint,
    colorMappingDigest: mockupifyDigest([...colors].sort(([a], [b]) => a.localeCompare(b))) };
}

export function generalPreparationReader(options: {
  policy: GeneralPolicy; artwork: ArtworkConfig; mappings: Approved; supplier: VerifiedSupplierColors; journalPath: string;
  readSource: () => Promise<SupervisedSourceRow[]>; readCatalog: () => Promise<Catalog>;
  clock: () => number; createDrive?: typeof googleDriveArtwork;
}) {
  const { policy, artwork, mappings, supplier, readSource, readCatalog } = options;
  const digests = generalMappingDigests(mappings, supplier);
  if (digests.templateMappingDigest !== policy.templateMappingDigest || digests.colorMappingDigest !== policy.colorMappingDigest) {
    throw new WorkerError('GENERAL_MAPPING_POLICY_CHANGED', 'Review and authorize the current template and supplier-color mapping digests.');
  }
  return async (sku: string, row: SupervisedSourceRow): Promise<PreparationEvidence> => {
    const artworkSku = requiredText(row.artworkSku, 'Exact Artwork SKU');
    const garment = requiredText(row.garment, 'Current garment');
    const mapping = mappings.config.mappings.find(entry => entry.garment === garment);
    const variation = artwork.garmentVariations.get(garment);
    const automatic = artwork.automaticProduction;
    if (!mapping || !variation || !automatic || !sku.startsWith(artworkSku + '-')) {
      throw new WorkerError('GENERAL_GARMENT_OUTSIDE_POLICY', 'Supply the approved artwork configuration and exact garment and SKU variation.');
    }
    const rule = generalRule(policy, garment, mapping.templateId, variation);
    const colors = resolveStagedPhaseCColors(row, rule.templateId, await readCatalog(), supplier);
    if (colors.some(({ color }) => color.price !== rule.retail)) {
      throw new WorkerError('RETAIL_CATALOG_PRICE_MISMATCH', 'The live catalog must match the owner policy for every selected color.');
    }
    const pins = artwork.approvedLinks.filter(pin => pin.slot === 'original' && pin.artworkSku === artworkSku);
    const attributions = artwork.attributions.filter(entry => entry.artworkSku === artworkSku);
    const pin = pins[0];
    const credit = attributions[0];
    const folder = artwork.folders.find(entry => entry.id === pin?.folderId);
    if (pins.length !== 1 || attributions.length !== 1 || !folder || !pin?.version || !pin.revisionId || !credit) {
      throw new WorkerError('GENERAL_ARTWORK_NOT_APPROVED', 'Use one explicit current original pin and verified designer attribution.');
    }
    const receipt = readArtworkUploadHandoffs(options.journalPath).find(entry =>
      entry.artworkSku === artworkSku && entry.variation === variation && entry.sourceSha256 === pin.sha256);
    if (!receipt) throw new WorkerError('MOCKUPIFY_HANDOFF_NOT_FOUND', 'Wait for the verified artwork upload receipt for this original and variation.');
    const createDrive = options.createDrive ?? googleDriveArtwork;
    const originalDrive = createDrive([folder]);
    const source = await originalDrive.stat(folder.id, pin.fileId);
    const original = await verifyLocalArtworkSource({ rowNumber: row.sourceRow, artworkSku, productSku: sku, fileId: pin.fileId,
      sourceName: source.name, attribution: credit.value, variation }, artwork, originalDrive, readSource, options.clock);
    const production = await readArtworkHandoffBytes(automatic, receipt, createDrive([automatic.destination]));
    const png = await prepareMockupifyPreview(production);
    const allowed = png.candidate && standingMockupPreviewDecision({
      status: png.status, candidateSha256: png.candidateSha256, candidateSize: png.candidateSize, paletteColors: png.colors,
      width: png.dimensions!.width, sourceVerified: true, transparencyVerified: true,
    });
    if (!png.candidate || !allowed || allowed.reviewRequired) {
      throw new WorkerError('MOCKUPIFY_ASSET_REVIEW_REQUIRED', 'No candidate met the existing approved mockup-only preparation policy.');
    }
    inspectLossyPalettePng(png.candidate);
    await original.assertCurrentSource();
    const originalRef = `drive:${pin.fileId}@revision:${pin.revisionId}`;
    return {
      artworkSku, sheetArtworkName: requiredText(row.sheetArtworkName, 'Master Input artwork name'),
      designerAttribution: credit.value, artwork: null, expectedShopifyTitle: null, approvedRetailPrice: rule.retail,
      stagedCatalogDigest: mockupifyDigest(colors.map(({ color }) => color)),
      supplierColors: colors.map(({ code, color, mapping: reviewed }) => ({
        brand: 'Tultex', style: sku.slice(artworkSku.length + 1), code,
        name: color.name, mockupifyColorId: color.id, evidence: `${reviewed.approvedBy}: ${reviewed.evidence}`,
      })),
      stagedMockup: {
        scope: 'mockup_only', policy: standingMockupPreviewPolicy.policy, executionAuthorized: false,
        sourceDigest: original.sourceDigest, realizedSource: { folderId: folder.id, revisionId: pin.revisionId },
        originalRef, originalSha256: pin.sha256, preparedSha256: png.candidateSha256, preparedPath: '',
        variation, png: png.candidate,
        provenance: { designId: originalRef, designer: credit.value, productionDriveFileId: receipt.driveFileId,
          productionSha256: receipt.outputSha256, mockupifySha256: png.candidateSha256,
          originalDriveFileId: pin.fileId, originalSha256: pin.sha256 },
      },
    };
  };
}

export function buildGeneralRegistration(packet: Awaited<ReturnType<typeof prepareProduction>>,
  staged: NonNullable<PreparationEvidence['stagedMockup']>, policy: GeneralPolicy, rule: GeneralProductRule) {
  const { source, sourceDigest, artwork, expectedShopify, mappings, colors, mockupify } = packet.plan;
  const { originalRef, originalSha256, preparedSha256, mockupOnlyApproval } = artwork;
  const { variants, vendor } = expectedShopify;
  if (!mockupOnlyApproval || !packet.coverage.complete || sourceDigest !== staged.sourceDigest ||
      staged.variation !== rule.variation || mappings.template.id !== rule.templateId || source.garment !== rule.garment ||
      variants.length === 0 || variants.some(variant => variant.price !== rule.retail) ||
      expectedShopify.shopId !== policy.shopId || expectedShopify.domain !== policy.shopDomain) {
    throw new WorkerError('GENERAL_PHASE_C_SCOPE', 'The fresh Phase C result does not match authorized source, garment, price, artwork or shop.');
  }
  const tags = [...new Set((source.tags ?? '').split(',').map(tag => tag.trim()).filter(tag => tag && tag !== 'adjust'))];
  const title = requiredText(source.title, 'Master Input title');
  const description = source.description;
  if (!description?.trim() || !isMockupifyDesignText(description)) {
    throw new WorkerError('GENERAL_DESIGN_DESCRIPTION_INVALID', 'The current source description does not fit the documented Mockupify field.');
  }
  const designer = artwork.designerAttribution;
  const credit = 'Designed by ' + designer;
  const designDescription = description.split(/\r?\n/u).includes(credit) ? description : description + '\n\n' + credit;
  if (!Object.values({ title, designDescription, vendor, searchTags: tags.join(', ') }).every(isMockupifyDesignText)) {
    throw new WorkerError('GENERAL_DESIGN_FIELDS_INVALID', 'The complete attributed copy and design fields must fit the documented provider limits.');
  }
  const dimensions = inspectArtworkPng(staged.png, { staticOnly: true, expectedDpi: 300 });
  const plan: SupervisedMockupifyPlan = {
    mode: 'production', source, sourceEvidence: sourceDigest,
    correlation: { ...mockupify.correlation, planFingerprint: packet.planDigest },
    productionRow: {
      registrationScope: generalPhaseCScope, generalPolicyScopeDigest: generalScopeDigest(policy, rule), phaseCPlanDigest: packet.planDigest, variation: rule.variation,
      artworkApprovalDigest: mockupifyDigest({ originalRef, originalSha256, preparedSha256, mockupOnlyApproval }),
      exportEvidenceDigest: mockupifyDigest({ catalog: packet.plan.catalogEvidenceDigest, shop: policy.shopId, discoveryRun: packet.discoveryRun }),
      preparationEvidenceDigest: mockupifyDigest({ rule, sourceDigest, mappings, colors }),
      mockupAsset: { status: 'MOCKUP_ASSET_METHOD_APPROVED', policy: mockupOnlyApproval.policy, variation: rule.variation,
        mockupSha256: preparedSha256, productionSha256: staged.provenance.productionSha256,
        driveFileId: staged.provenance.productionDriveFileId, width: dimensions.width, height: dimensions.height, bytes: staged.png.length },
    },
    artwork: { originalRef, originalSha256, preparedSha256 },
    colors: colors.map(({ sizes: _sizes, price: _price, ...color }) => color),
    catalogColors: colors.map(color => ({ id: color.mockupifyColorId, name: color.name, price: color.price, sizes: color.sizes })),
    review: {
      artworkRegistryName: requiredText(source.sheetArtworkName, 'Master Input artwork name'), designerAttribution: designer,
      design: { title, description: designDescription, vendor, extra_title: '', extra_price: '0.00', search_tags: tags.join(', ') },
      shop: { id: policy.shopId, domain: policy.shopDomain, connectionEvidence: '' },
      product: { title: null, descriptionHtml: null, status: 'ACTIVE', vendor, tags: [...tags, 'adjust'], variants },
      exclusiveBatchControlEvidence: null, publicationSafety: null,
    },
  };
  assertProductionRowPlan(plan, true);
  return plan;
}
