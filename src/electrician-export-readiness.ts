import { isDeepStrictEqual } from 'node:util';
import { batchStages } from './batch-stages.js';
import { integer, settings } from './config.js';
import { assertElectricianBatchPlan, electricianApprovedColors, electricianPilot } from './electrician-mockupify-pilot.js';
import { readApprovedMockupifyConfig, mockupifyCorrelation } from './mockupify-preparation.js';
import { mockupifyReadOnly } from './mockupify-readonly.js';
import { assertDesign } from './mockupify-writer.js';
import { assertElectricianBatchAcknowledged, electricianExportDesignId, electricianUploadBatchId,
  mockupifyRequestDigest, unresolvedMockupifyReview } from './mockupify-writer-model.js';
import type { MockupifyJournal, MockupifyPost } from './mockupify-writer-model.js';
import { asWorkerError, WorkerError } from './model.js';
import { assertExportWindow, exportVerificationMargin, ProductionWriteDeferred } from './production-schedule.js';
import { reportWorkerStage } from './process-diagnostics.js';
import { masterInput } from './sheets.js';
import { readStableShopifyProduct, ShopifyReadonlyClient, shopifyExportReadConfig } from './shopify-readonly.js';
import { Store } from './store.js';

const batchId = electricianUploadBatchId;
const designId = electricianExportDesignId;
type Reader = ReturnType<typeof mockupifyReadOnly>;

function approvedSelections(journal: MockupifyJournal) {
  const { plan } = journal;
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

function assertAcknowledgedDesign(journal: MockupifyJournal) {
  const { plan, claims } = journal;
  assertElectricianBatchAcknowledged(journal);
  const recordedAt = plan.electricianBatch!.connectionObservedAt;
  assertElectricianBatchPlan(plan, recordedAt); // Checks recorded identity only. A future dispatch needs a fresh observation.
  const upload = claims.upload_design;
  const expected: MockupifyPost = { operation: 'upload_design', path: '/api/designs/',
    fields: { ...plan.review.design, batch: batchId, design_id: plan.correlation.designReference },
    file: { name: 'review.png', type: 'image/png', sha256: electricianPilot.pngSha256 } };
  if (plan.mode !== 'production' || journal.designId !== designId || upload?.state !== 'acknowledged' ||
      upload.approval.operation !== 'upload_design' || upload.requestDigest !== mockupifyRequestDigest(expected) ||
      mockupifyRequestDigest(upload.request) !== upload.requestDigest) {
    throw new WorkerError('MOCKUPIFY_ELECTRICIAN_EXPORT_PREREQUISITE', 'Verify the acknowledged upload for Design 70279 in Batch 6139.');
  }
}

export function assessElectricianExport(journal: MockupifyJournal, now: number, margin?: number, observations?: {
  catalog: Awaited<ReturnType<Reader['listProducts']>>;
  batches: Awaited<ReturnType<Reader['listBatches']>>;
  designs: Awaited<ReturnType<Reader['listDesignEvidence']>>;
  exports: Awaited<ReturnType<Reader['listExports']>>;
}, publicationReadAccessVerified = false) {
  assertAcknowledgedDesign(journal);
  const { plan } = journal;
  const colors = approvedSelections(journal);
  const missingReviewFields = unresolvedMockupifyReview(plan.review);
  const blockers = ['ELECTRICIAN_EXPORT_BLOCKED', 'VERIFY_INITIAL_SHOPIFY_METADATA_AND_PRICES',
    'VERIFY_INITIAL_AND_CONTINUED_ZERO_SALES_CHANNEL_PUBLICATIONS', 'VERIFY_HEXTOM_RULES_AND_QUEUED_RUNS',
    'FRESH_SHOPIFY_DUPLICATE_AND_SOURCE_CHECK_REQUIRED'];
  if (!publicationReadAccessVerified) blockers.push('SHOPIFY_PUBLICATION_READ_ACCESS_REQUIRED');
  if (journal.registrationState === 'pending_review' || missingReviewFields.length) blockers.push('FINALIZE_EXPORT_REVIEW');
  if (journal.claims.start_export || journal.exportId !== null || journal.shopifyProductGid !== null ||
      journal.observedProductGids.length || journal.publicationObserved || journal.exportStatus !== 'unobserved') {
    blockers.push('RECONCILE_EXISTING_EXPORT');
  }
  const safety = plan.review.publicationSafety;
  const effectiveMargin = exportVerificationMargin(margin, safety?.minimumMinutes);
  let timingBlocker: string | null = null;
  let timingRetryAt: number | null = null;
  try { assertExportWindow(now, effectiveMargin); }
  catch (error) {
    if (!(error instanceof ProductionWriteDeferred)) throw error;
    timingBlocker = error.code;
    timingRetryAt = error.retryAt;
    blockers.push(error.code);
  }
  if (margin === undefined && timingBlocker !== 'EXPORT_MARGIN_REQUIRED') blockers.push('EXPORT_MARGIN_REQUIRED');
  if (!safety || !safety.evidence.trim() || !Number.isSafeInteger(safety.minimumMinutes) || safety.minimumMinutes < 1 ||
      !Number.isSafeInteger(safety.startsAt) || !Number.isSafeInteger(safety.endsAt) ||
      now < safety.startsAt || safety.endsAt - now <= safety.minimumMinutes * 60_000) blockers.push('SUPPLY_HEXTOM_SAFE_INTERVAL');

  let catalogMatches = false;
  let batchAndDesignMatch = false;
  let existingExports: number[] | null = null;
  let observedColors: typeof colors[number][] | null = null;
  if (plan.review.design.search_tags.split(',').some(tag => tag.trim() === 'adjust') ||
      plan.review.product.tags.includes('adjust')) blockers.push('HEXTOM_TRIGGER_TAG_FOUND');
  if (observations) {
    if ([observations.catalog, observations.batches, observations.designs, observations.exports]
      .some(records => new Set(records.map(record => record.id)).size !== records.length)) {
      blockers.push('MOCKUPIFY_INVENTORY_AMBIGUOUS');
    }
    const garment = readApprovedMockupifyConfig().config.mappings.find(mapping => mapping.templateId === electricianPilot.templateId);
    const templates = observations.catalog.filter(template => template.id === electricianPilot.templateId);
    const template = templates[0];
    observedColors = template ? template.colors.flatMap(color => {
      const approved = colors.find(entry => entry.id === color.id);
      return approved ? [{ ...color, approvedPrice: approved.approvedPrice }] : [];
    }) : null;
    catalogMatches = !!garment && templates.length === 1 && template!.library === false &&
      template!.title === garment.templateTitle && template!.type === garment.templateType &&
      colors.every(color => {
        const matches = template!.colors.filter(entry => entry.name === color.name || entry.id === color.id);
        const match = matches[0];
        const globalMatches = observations.catalog.flatMap(entry => entry.colors).filter(entry => entry.id === color.id);
        return matches.length === 1 && globalMatches.length === 1 && match?.id === color.id && match.name === color.name &&
          isDeepStrictEqual(match.sizes, color.sizes) && match.price === color.price && match.price === color.approvedPrice;
      });
    const batches = observations.batches.filter(batch => batch.id === batchId || batch.name === plan.correlation.batchName);
    if (batches.length === 1 && batches[0]!.id === batchId && batches[0]!.name === plan.correlation.batchName &&
        batches[0]!.designsCount === 1 && observations.designs.length === 1) {
      try {
        assertDesign(observations.designs[0]!, plan, batchId, designId);
        batchAndDesignMatch = true;
      } catch (error) {
        if (!(error instanceof WorkerError) || error.code !== 'MOCKUPIFY_DESIGN_MISMATCH') throw error;
      }
    }
    existingExports = observations.exports.filter(entry => entry.batch?.id === batchId ||
      entry.batch?.name === plan.correlation.batchName).map(entry => entry.id);
    if (!catalogMatches) blockers.push('MOCKUPIFY_TEMPLATE_COLOR_SIZE_OR_BASE_PRICE_CHANGED');
    if (!batchAndDesignMatch) blockers.push('MOCKUPIFY_BATCH_OR_DESIGN_MISMATCH');
    if (existingExports.length) blockers.push('RECONCILE_EXISTING_EXPORT');
    if (observations.exports.filter(entry => entry.status === 'generating_images' || entry.status === 'exporting').length >= 2) {
      blockers.push('MOCKUPIFY_EXPORT_CAPACITY');
    }
  } else blockers.push('CURRENT_MOCKUPIFY_READBACK_REQUIRED');
  const request: MockupifyPost = { operation: 'start_export', path: '/api/exports/', json: { batch: batchId, colors: colors.map(color => color.id) } };
  return { mode: 'read_only', executionAuthorized: false, checkedAt: now, state: 'blocked',
    assignment: { productSku: plan.source.productSku, artworkSku: plan.source.artworkSku, row: plan.source.sourceRow },
    batchId, batchName: plan.correlation.batchName, designId, templateId: electricianPilot.templateId,
    claims: { create_batch: journal.claims.create_batch?.state, upload_design: journal.claims.upload_design?.state },
    missingReviewFields, blockers: [...new Set(blockers)],
    timing: { timeZone: 'America/Chicago', protectedFrom: '16:20', protectedUntil: '21:10',
      configuredMarginMinutes: margin ?? null, effectiveMarginMinutes: effectiveMargin ?? null, blocker: timingBlocker, retryAt: timingRetryAt },
    catalog: { recordedColors: colors, currentSelectedColors: observedColors, currentMatchesApproved: observations ? catalogMatches : null,
      approvedVariantCount: colors.reduce((sum, color) => sum + color.sizes.length, 0), finalRetailPricesVerified: false },
    mockupify: { currentBatchAndDesignMatch: observations ? batchAndDesignMatch : null, existingExports,
      uploadedFields: plan.review.design },
    publicationReadAccessVerified,
    shopifyExpectation: { title: electricianPilot.title, vendor: electricianPilot.vendor, status: 'ACTIVE',
      salesChannelPublications: 0, initialBehaviorVerified: false },
    proposedRequest: request, requestDigest: mockupifyRequestDigest(request), approvalDigest: null,
    evidenceRequired: [
      'Account- and template-specific evidence of the exact initial Shopify title, description, vendor, template and design tags, option names, sizes and retail prices.',
      'Evidence of initial ACTIVE status with zero sales-channel publications, including staged publications, and continued exclusion from automatic publication.',
      'Independently reviewed Hextom trigger rules, eligible tags and statuses, schedules, queued runs and a safe interval covering export and verification.',
    ],
  };
}

export async function runElectricianExportReadiness(inspectLive: boolean, referenceExport: string | undefined,
  env = process.env, clock = Date.now) {
  if (referenceExport !== undefined && !inspectLive) throw new WorkerError('CLI_USAGE', 'A reference export requires --inspect-live.');
  const referenceId = referenceExport === undefined ? null :
    integer(/^\d+$/u.test(referenceExport) ? Number(referenceExport) : NaN, 'Reference Mockupify export ID', 1, Number.MAX_SAFE_INTEGER);
  const { databasePath, exportMarginMinutes } = settings(env);
  const stage = batchStages(reportWorkerStage);
  const { journal, durabilityAdmitted } = await stage('OPEN_JOURNAL_READ_ONLY', () => {
    const store = new Store(databasePath, { existing: true, readOnly: true });
    try {
      const id = mockupifyCorrelation(masterInput.spreadsheetId, electricianPilot.productSku).correlationId;
      return { journal: store.getMockupifyJournal(id), durabilityAdmitted: store.mockupifyDurabilityStatus().admitted };
    } finally { store.close(); }
  });
  assertAcknowledgedDesign(journal);
  const appendDurability = (report: ReturnType<typeof assessElectricianExport>) => ({
    ...report, durabilityAdmitted, blockers: durabilityAdmitted ? report.blockers : [...report.blockers, 'VERIFY_SQLITE_DURABILITY'],
  });
  if (!inspectLive) return appendDurability(assessElectricianExport(journal, clock(), exportMarginMinutes));

  const readShop = async () => {
    const shopify = new ShopifyReadonlyClient(shopifyExportReadConfig(env));
    const shop = await shopify.verifyShop();
    if (shop.id !== journal.plan.review.shop.id || shop.domain !== journal.plan.review.shop.domain) {
      throw new WorkerError('MOCKUPIFY_WRONG_SHOP', 'The connected Shopify shop differs from the acknowledged journal.');
    }
    await shopify.verifyExportPublicationAccess();
    return shopify;
  };
  const [remote, shop] = await Promise.allSettled([
    stage('EXPORT_MOCKUPIFY_READINESS', async () => {
      const mockupify = mockupifyReadOnly(env);
      const [catalog, batches, designs, exports] = await Promise.all([
        mockupify.listProducts(), mockupify.listBatches(), mockupify.listDesignEvidence(batchId), mockupify.listExports(),
      ]);
      return { catalog, batches, designs, exports };
    }),
    stage('EXPORT_SHOPIFY_PUBLICATION_ACCESS', readShop),
  ]);
  const report = assessElectricianExport(journal, clock(), exportMarginMinutes,
    remote.status === 'fulfilled' ? remote.value : undefined, shop.status === 'fulfilled');
  let historicalReference: unknown = null;
  if (referenceId !== null) {
    try {
      if (shop.status !== 'fulfilled') throw shop.reason;
      historicalReference = await stage('EXPORT_HISTORICAL_REFERENCE', async () => {
        const detail = await mockupifyReadOnly(env).getExport(referenceId);
        const matching = detail.products.filter(product => product.product.id === electricianPilot.templateId && product.status === 'created');
        if (detail.status !== 'finished' || detail.errors.length || matching.length !== 1 || !matching[0]!.shopifyProductGid) {
          throw new WorkerError('MOCKUPIFY_EXPORT_REFERENCE_UNVERIFIED', 'Use a finished same-template export with a provider-returned Shopify Product GID.');
        }
        const snapshot = await readStableShopifyProduct({ product: id => shop.value.productForExport(id) }, matching[0]!.shopifyProductGid!);
        if (!snapshot) throw new WorkerError('SHOPIFY_PRODUCT_CHANGED', 'The historical Shopify product changed during readback.');
        return { exportId: detail.id, templateId: electricianPilot.templateId, currentShopifySnapshot: snapshot,
          initialStateVerified: false };
      });
    } catch (error) { historicalReference = { error: asWorkerError(error).code, initialStateVerified: false }; }
  }
  return { ...appendDurability(report), historicalReference, readErrors: {
    mockupify: remote.status === 'rejected' ? asWorkerError(remote.reason).code : null,
    shopify: shop.status === 'rejected' ? asWorkerError(shop.reason).code : null,
  } };
}
