import { isDeepStrictEqual } from 'node:util';
import { batchStages } from './batch-stages.js';
import { integer, readJson, settings } from './config.js';
import { reviewElectricianExportEvidence } from './electrician-export-evidence.js';
import { compareEarliestRecordedExport, discoverElectricianExportHistory, maxHistoryDetails,
  traceElectricianTemplateExport } from './electrician-export-history.js';
import { inspectMockupifyShopifyDuplicates, verifyElectricianExportSource } from './mockupify-export-preflight.js';
import { readMasterInputSupervisedRows } from './google-sheets.js';
import { assertElectricianBatchPlan, electricianApprovedColors, electricianPilot } from './electrician-mockupify-pilot.js';
import { readApprovedMockupifyConfig, mockupifyCorrelation } from './mockupify-preparation.js';
import { mockupifyReadOnly } from './mockupify-readonly.js';
import { assertDesign } from './mockupify-writer.js';
import { assertElectricianBatchAcknowledged, electricianExportDesignId, electricianUploadBatchId,
  mockupifyRequestDigest, unresolvedMockupifyReview } from './mockupify-writer-model.js';
import type { MockupifyJournal, MockupifyPost } from './mockupify-writer-model.js';
import { asWorkerError, WorkerError } from './model.js';
import { assertExportWindow, exportVerificationMargin, hasExportVerificationTime, ProductionWriteDeferred } from './production-schedule.js';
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
  templateFields?: Awaited<ReturnType<Reader['listProductsForExportReview']>>['templateFields'];
}, publicationReadAccessVerified = false, preflight?: {
  duplicates: Awaited<ReturnType<typeof inspectMockupifyShopifyDuplicates>> | null;
  sourceVerified: boolean;
  errors: { duplicates: string | null; source: string | null };
}, evidence?: unknown) {
  assertAcknowledgedDesign(journal);
  const { plan } = journal;
  const colors = approvedSelections(journal);
  const missingReviewFields = unresolvedMockupifyReview(plan.review);
  const blockers = ['ELECTRICIAN_EXPORT_BLOCKED', 'VERIFY_INITIAL_SHOPIFY_METADATA_AND_PRICES',
    'VERIFY_INITIAL_AND_CONTINUED_ZERO_SALES_CHANNEL_PUBLICATIONS', 'VERIFY_HEXTOM_RULES_AND_QUEUED_RUNS'];
  const variantCount = colors.reduce((sum, color) => sum + color.sizes.length, 0);
  if (variantCount !== 140) blockers.push('ELECTRICIAN_VARIANT_COUNT_MISMATCH');
  if (!preflight?.duplicates?.coverage.complete || preflight.duplicates.candidateCount !== 0 || !preflight.sourceVerified) {
    blockers.push('FRESH_SHOPIFY_DUPLICATE_AND_SOURCE_CHECK_REQUIRED');
  }
  if (preflight?.duplicates && !preflight.duplicates.coverage.complete) blockers.push('SHOPIFY_CATALOG_INCOMPLETE');
  if (preflight?.duplicates?.candidateCount) blockers.push('SHOPIFY_ELECTRICIAN_DUPLICATE_CANDIDATES');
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
      !hasExportVerificationTime(now, safety.startsAt, safety.endsAt, effectiveMargin)) blockers.push('SUPPLY_HEXTOM_SAFE_INTERVAL');

  let catalogMatches = false;
  let batchAndDesignMatch = false;
  let existingExports: number[] | null = null;
  let observedColors: typeof colors[number][] | null = null;
  let documentedTitleProjection: string | null = null;
  const templateFields = observations?.templateFields ?? null;
  if (plan.review.design.search_tags.split(',').some(tag => tag.trim() === 'adjust') ||
      plan.review.product.tags.includes('adjust') || templateFields?.tags?.some(tag => tag.trim() === 'adjust')) {
    blockers.push('HEXTOM_TRIGGER_TAG_FOUND');
  }
  if (observations) {
    if ([observations.catalog, observations.batches, observations.designs, observations.exports]
      .some(records => new Set(records.map(record => record.id)).size !== records.length)) {
      blockers.push('MOCKUPIFY_INVENTORY_AMBIGUOUS');
    }
    const garment = readApprovedMockupifyConfig().config.mappings.find(mapping => mapping.templateId === electricianPilot.templateId);
    const templates = observations.catalog.filter(template => template.id === electricianPilot.templateId);
    const template = templates[0];
    if (templates.length === 1 && template) {
      const design = plan.review.design;
      documentedTitleProjection = [design.title, template.title, design.extra_title].filter(Boolean).join(' ');
    }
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
  const requestDigest = mockupifyRequestDigest(request);
  const expectedVariants = colors.flatMap(color => color.sizes.map(size => ({ color: color.name, size, price: color.approvedPrice })));
  const evidenceReview = evidence === undefined ? null : reviewElectricianExportEvidence(evidence, journal, requestDigest, expectedVariants, now, margin);
  return { mode: 'read_only', executionAuthorized: false, checkedAt: now, state: 'blocked',
    assignment: { productSku: plan.source.productSku, artworkSku: plan.source.artworkSku, row: plan.source.sourceRow },
    batchId, batchName: plan.correlation.batchName, designId, templateId: electricianPilot.templateId,
    claims: { create_batch: journal.claims.create_batch?.state, upload_design: journal.claims.upload_design?.state },
    missingReviewFields, blockers: [...new Set(blockers)],
    timing: { timeZone: 'America/Chicago', protectedFrom: '16:20', protectedUntil: '21:10',
      configuredMarginMinutes: margin ?? null, effectiveMarginMinutes: effectiveMargin ?? null, blocker: timingBlocker, retryAt: timingRetryAt },
    catalog: { recordedColors: colors, currentSelectedColors: observedColors, currentMatchesApproved: observations ? catalogMatches : null,
      approvedVariantCount: variantCount, finalRetailPricesVerified: false },
    mockupify: { currentBatchAndDesignMatch: observations ? batchAndDesignMatch : null, existingExports,
      uploadedFields: plan.review.design, documentedTitleProjection, templateFields },
    hextom: { ownerObserved: { skuTaskTag: 'adjust', skuTaskAppends: ['Color', 'Size'], cleanupRemovesTag: 'adjust',
      scheduledRunsObserved: true },
      needsCurrentVerification: ['configured schedule and timezone', 'queued and running work',
        'publication rule and pilot eligibility before owner review'] },
    publicationReadAccessVerified, currentSourceAndDuplicatePreflight: preflight ?? null,
    selection: { templateSelection: 'globally unique catalog color IDs', sizeSelection: 'current per-color template size matrix',
      documentedRequestFields: ['batch', 'colors'] },
    shopifyExpectation: { title: electricianPilot.title, vendor: electricianPilot.vendor, status: 'ACTIVE', expectedVariants,
      shopId: plan.review.shop.id, tags: plan.review.product.tags,
      salesChannelPublications: 0, initialBehaviorVerified: false },
    proposedRequest: request, requestDigest, evidenceReview, approvalDigest: null,
    evidenceRequired: [
      'Account- and template-specific evidence of the exact initial Shopify title, description, vendor, template and design tags, option names, sizes and retail prices.',
      'Evidence of initial ACTIVE status with zero sales-channel publications, including staged publications, and continued exclusion from automatic publication.',
      'Independently reviewed Hextom trigger rules, eligible tags and statuses, schedules, queued runs and a safe interval covering export and verification.',
    ],
  };
}

export async function runElectricianExportReadiness(options: {
  inspectLive: boolean; checkShopifyDuplicates?: boolean; referenceExport?: string | undefined; historyLimit?: string | undefined; historyOffset?: string | undefined; sampleLinkedHistory?: boolean;
  evidenceFile?: string | undefined;
}, env = process.env, clock = Date.now) {
  const { inspectLive, checkShopifyDuplicates, referenceExport, historyLimit, historyOffset, sampleLinkedHistory } = options;
  if (checkShopifyDuplicates && !inspectLive) {
    throw new WorkerError('CLI_USAGE', 'Use --check-shopify-duplicates with --inspect-live.');
  }
  if ((!inspectLive && (referenceExport !== undefined || historyLimit !== undefined)) ||
      (referenceExport !== undefined && historyLimit !== undefined) || ((historyOffset !== undefined || sampleLinkedHistory) && historyLimit === undefined)) {
    throw new WorkerError('CLI_USAGE', 'Use --inspect-live with either --reference-export or --discover-history. An offset or linked sample requires --discover-history.');
  }
  const referenceId = referenceExport === undefined ? null :
    integer(/^\d+$/u.test(referenceExport) ? Number(referenceExport) : NaN, 'Reference Mockupify export ID', 1, Number.MAX_SAFE_INTEGER);
  const limit = historyLimit === undefined ? null :
    integer(/^\d+$/u.test(historyLimit) ? Number(historyLimit) : NaN, 'Historical export detail limit', 1, maxHistoryDetails);
  const offset = historyOffset === undefined ? 0 :
    integer(/^\d+$/u.test(historyOffset) ? Number(historyOffset) : NaN, 'Historical export detail offset', 0, Number.MAX_SAFE_INTEGER);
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
  const evidence = options.evidenceFile === undefined ? undefined : readJson(options.evidenceFile, 'electrician export evidence');
  const appendDurability = (report: ReturnType<typeof assessElectricianExport>) => ({
    ...report, durabilityAdmitted, blockers: durabilityAdmitted ? report.blockers : [...report.blockers, 'VERIFY_SQLITE_DURABILITY'],
  });
  if (!inspectLive) return appendDurability(assessElectricianExport(journal, clock(), exportMarginMinutes, undefined, false, undefined, evidence));

  const readShop = async () => {
    const shopify = new ShopifyReadonlyClient(shopifyExportReadConfig(env));
    const shop = await shopify.verifyShop();
    if (shop.id !== journal.plan.review.shop.id || shop.domain !== journal.plan.review.shop.domain) {
      throw new WorkerError('MOCKUPIFY_WRONG_SHOP', 'The connected Shopify shop differs from the acknowledged journal.');
    }
    await shopify.verifyExportPublicationAccess();
    return shopify;
  };
  const [remote, inventory, shop] = await Promise.allSettled([
    stage('EXPORT_MOCKUPIFY_READINESS', async () => {
      const mockupify = mockupifyReadOnly(env);
      const [products, batches, designs] = await Promise.all([
        mockupify.listProductsForExportReview(electricianPilot.templateId), mockupify.listBatches(), mockupify.listDesignEvidence(batchId),
      ]);
      return { ...products, batches, designs };
    }),
    stage('EXPORT_MOCKUPIFY_INVENTORY', () => mockupifyReadOnly(env).listExports()),
    stage('EXPORT_SHOPIFY_PUBLICATION_ACCESS', readShop),
  ]);
  const observations = remote.status === 'fulfilled' && inventory.status === 'fulfilled' ?
    { ...remote.value, exports: inventory.value } : undefined;
  let preflight: Parameters<typeof assessElectricianExport>[5];
  if (checkShopifyDuplicates) {
    let duplicates: NonNullable<typeof preflight>['duplicates'] = null;
    const errors: NonNullable<typeof preflight>['errors'] = { duplicates: null, source: null };
    let sourceVerified = false;
    try {
      if (shop.status !== 'fulfilled') throw shop.reason;
      duplicates = await inspectMockupifyShopifyDuplicates(journal.plan, designId, shop.value, clock, stage);
    } catch (error) { errors.duplicates = asWorkerError(error).code; }
    try {
      await stage('EXPORT_CURRENT_MASTER_INPUT', () => verifyElectricianExportSource(journal.plan, readMasterInputSupervisedRows));
      sourceVerified = true;
    } catch (error) { errors.source = asWorkerError(error).code; }
    preflight = { duplicates, sourceVerified, errors };
  }
  const report = assessElectricianExport(journal, clock(), exportMarginMinutes, observations, shop.status === 'fulfilled', preflight, evidence);
  let historyDiscovery: Awaited<ReturnType<typeof discoverElectricianExportHistory>> | { error: string } | null = null;
  let trace: ReturnType<typeof traceElectricianTemplateExport> = null;
  let historicalReference: unknown = null;
  if (limit !== null) {
    try {
      if (inventory.status !== 'fulfilled') throw inventory.reason;
      historyDiscovery = await stage('EXPORT_HISTORY_DISCOVERY', (signal, progress) =>
        discoverElectricianExportHistory(inventory.value, limit, mockupifyReadOnly(env).getExport, signal, progress, offset, sampleLinkedHistory));
      trace = historyDiscovery.candidates[0] ?? null;
    } catch (error) { historyDiscovery = { error: asWorkerError(error).code }; }
  } else if (referenceId !== null) {
    try {
      trace = await stage('EXPORT_HISTORICAL_TRACE', async () =>
        traceElectricianTemplateExport(await mockupifyReadOnly(env).getExport(referenceId)));
      if (!trace) {
        throw new WorkerError('MOCKUPIFY_EXPORT_REFERENCE_UNVERIFIED', 'Use a finished same-template export with a provider-returned Shopify Product GID.');
      }
    } catch (error) { historicalReference = { error: asWorkerError(error).code, initialStateVerified: false }; }
  }
  if (trace) {
    const reference = trace;
    try {
      if (shop.status !== 'fulfilled') throw shop.reason;
      historicalReference = await stage('EXPORT_HISTORICAL_READBACK', async () => {
        const snapshot = await readStableShopifyProduct({ product: id => shop.value.productForExport(id) }, reference.shopifyProductGid);
        if (!snapshot) throw new WorkerError('SHOPIFY_PRODUCT_CHANGED', 'The historical Shopify product changed during readback.');
        const store = new Store(databasePath, { existing: true, readOnly: true });
        try {
          return { ...reference, currentShopifySnapshot: snapshot, currentCheckedAt: clock(), initialStateVerified: false,
            earliestRecordedReadback: compareEarliestRecordedExport(store, reference, journal.plan.review.shop, snapshot) };
        } finally { store.close(); }
      });
    } catch (error) { historicalReference = { ...reference, error: asWorkerError(error).code, initialStateVerified: false }; }
  }
  return { ...appendDurability(report), historyDiscovery, historicalReference, readErrors: {
    mockupify: remote.status === 'rejected' ? asWorkerError(remote.reason).code :
      inventory.status === 'rejected' ? asWorkerError(inventory.reason).code : null,
    mockupifyExportInventory: inventory.status === 'rejected' ? asWorkerError(inventory.reason).code : null,
    shopify: shop.status === 'rejected' ? asWorkerError(shop.reason).code : null,
  } };
}
