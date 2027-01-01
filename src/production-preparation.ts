import { completedArchive } from './completed-export-archive.js';
import { statSync } from 'node:fs';
import { withoutBatchStages } from './batch-stages.js';
import type { RunBatchStage } from './batch-stages.js';
import { verifyArtworkAttribution } from './artwork-attribution.js';
import type { ArtworkAttribution } from './production-artwork-config.js';
import { artworkSnapshotDigest } from './artwork-evidence-storage.js';
import { integer, requiredText } from './config.js';
import { matchesVerifiedSiblingSnapshot } from './mockupify-export-preflight.js';
import type { ProductRead } from './shopify-readonly.js';
import type { ShopifyCatalogCache } from './shopify-catalog-cache.js';
import { candidateIdentityKeys, scanCandidateIdentity, scanWithIdentityRefresh } from './shopify-candidate-catalog.js';
import type { ScopedIdentityCatalog } from './shopify-candidate-catalog.js';
import { mockupifyCorrelation, parsePhaseCMockupifyInput, preparePhaseCMockupifyExport } from './mockupify-preparation.js';
import type { readApprovedMockupifyConfig } from './mockupify-preparation.js';
import type { mockupifyReadOnly } from './mockupify-readonly.js';
import { assertElectricianUploadJournal, mockupifyDigest } from './mockupify-writer-model.js';
import type { MockupifyJournal, SupervisedSourceRow } from './mockupify-writer-model.js';
import { WorkerError } from './model.js';
import { pendingProductionItems } from './production-discovery.js';
import type { ProductionItem } from './production-discovery.js';
import { indexProductionSources } from './production-matching.js';
import { currentDrivePreparation, verifyPreparationArtwork } from './production-preparation-input.js';
import type { PreparationEvidence } from './production-preparation-input.js';
import type { runLocalLossyArtwork } from './production-artwork-cli.js';
import type { ProductionQueue } from './production-queue.js';
import type { ProductionRegistry } from './production-registry.js';
import { assertExportWindow, ProductionWriteDeferred } from './production-schedule.js';
import { masterInput } from './sheets.js';
import { directSkuTargets } from './production-pipeline-verification.js';
import { verifiedExport } from './mockupify-sku-replacement.js';
import { readStableShopifyProduct, ShopifyReadonlyClient } from './shopify-readonly.js';

export const maxDiscoveryAgeMs = 24 * 60 * 60_000;

export const preparationStates = [
  'READY_FOR_PREPARATION', 'MISSING_ARTWORK', 'MISSING_GARMENT_MAPPING', 'AWAITING_OWNER_REVIEW',
  'BLOCKED_BY_SHOPIFY_EVIDENCE', 'BLOCKED_BY_MOCKUPIFY_OPERATIONS', 'BLOCKED_BY_SOURCE_EVIDENCE',
] as const;

type PreparationState = typeof preparationStates[number];
type Snapshot = ReturnType<ProductionQueue['snapshot']>;
type ApprovedMappings = ReturnType<typeof readApprovedMockupifyConfig>;

export class TitleOnlyHold extends WorkerError {
  constructor() { super('PREPARATION_MOCKUPIFY_RECONCILIATION_REQUIRED', 'Reconcile the existing title before preparing this garment.'); }
}

type Finding = { state: PreparationState; reason: string };
const finding = (state: PreparationState, reason: string): Finding => ({ state, reason });
const blocked = (code: string, message: string): never => { throw new WorkerError(code, message); };

export function discoveryIssue(snapshot: Snapshot, now: number) {
  if (snapshot.scan?.status !== 'complete' || snapshot.coverage?.complete !== true) return 'PREPARATION_SCAN_INCOMPLETE';
  const completed = snapshot.scan.finishedAt;
  if (typeof completed !== 'number' || !Number.isSafeInteger(completed) || now < completed || now - completed >= maxDiscoveryAgeMs) return 'PREPARATION_SCAN_STALE';
  return null;
}

export function nearbyEvidence(item: ProductionItem, registry: ProductionRegistry) {
  const reference = item.productSku === null ? null : mockupifyCorrelation(masterInput.spreadsheetId, item.productSku);
  const bindings = registry.bindings.filter(binding => binding.spreadsheetId === masterInput.spreadsheetId &&
    binding.status !== 'rejected' && (binding.productSku === item.productSku || item.source?.rowNumbers.includes(binding.rowNumber)));
  const journals = registry.exports.map(entry => entry.journal).filter(journal =>
    journal.plan.correlation.correlationId === reference?.correlationId ||
    (journal.plan.correlation.spreadsheetId === masterInput.spreadsheetId && journal.plan.correlation.productSku === item.productSku));
  const ids = new Set([item.shopifyProductId, ...item.observations.map(value => value.productId),
    ...(item.candidates ?? []).map(value => value.productId), ...bindings.map(binding => binding.productId),
    ...journals.flatMap(journal => [journal.shopifyProductGid, ...journal.observedProductGids])]);
  const dispatches = [...new Map([...item.dispatches, ...registry.dispatches.filter(dispatch => ids.has(dispatch.productId))]
    .map(dispatch => [dispatch.kind + ':' + dispatch.id, dispatch])).values()];
  return {
    bindings, journals, dispatches,
    savedDraft: registry.preparations?.some(record => record.spreadsheetId === masterInput.spreadsheetId &&
      (record.productSku === item.productSku || item.source?.rowNumbers.includes(record.sourceRow))) ?? false,
  };
}

export function hasRecordedMockupifyOperation(journals: ReturnType<typeof nearbyEvidence>['journals']) {
  return journals.some(journal => Object.keys(journal.claims).length || journal.batchId !== null ||
    journal.designId !== null || journal.exportId !== null || journal.shopifyProductGid !== null ||
    journal.observedProductGids.length || journal.exportStatus !== 'unobserved');
}

export function hasNearbyShopifyEvidence(item: ProductionItem, existing: ReturnType<typeof nearbyEvidence>) {
  return existing.bindings.length > 0 || !!item.bindingId || !!item.shopifyProductId || !!item.potentialDuplicate ||
    item.observations.length > 0 || !!item.candidates?.length ||
    item.exportAssessment === 'EXISTING_PRODUCT_VERIFIED' || item.exportAssessment === 'POSSIBLE_EXISTING_PRODUCT';
}

function fileExists(path: string) {
  try { return statSync(path, { throwIfNoEntry: false })?.isFile() === true; } catch { return false; }
}

function preparationInput(row: SupervisedSourceRow, input: PreparationEvidence, sourceReference: string, approved: ApprovedMappings) {
  const art = (input.stagedMockup ?? input.artwork)!;
  return parsePhaseCMockupifyInput({
    source: {
      row: row.sourceRow, sheetArtworkName: row.sheetArtworkName, title: row.title, artworkSku: row.artworkSku, productSku: row.productSku,
      garment: row.garment, rawColors: row.rawColors, completion: row.completion, evidence: sourceReference,
    },
    supplierColors: input.supplierColors,
    ...(input.namedColors ? { namedColors: input.namedColors } : {}),
    png: { originalRef: art.originalRef, originalSha256: art.originalSha256, preparedSha256: art.preparedSha256 },
  }, approved.config.mappings.find(mapping => mapping.garment === row.garment)?.templateId);
}

type AttributionEvidence = { records: readonly ArtworkAttribution[]; rows: readonly SupervisedSourceRow[] | undefined };

function preparationAttribution(row: SupervisedSourceRow, input: PreparationEvidence, evidence?: AttributionEvidence) {
  const result = verifyArtworkAttribution({ artworkSku: row.artworkSku, records: evidence?.records ?? [], rows: [row],
    companyRows: evidence?.rows, expectedCredit: input.designerAttribution, allowUnconfiguredCredit: true });
  const managedAttribution = input.driveArtwork?.provenance.reviewedAttribution;
  if (managedAttribution !== undefined && mockupifyDigest(managedAttribution) !== mockupifyDigest(result.attribution)) {
    return { ...result, status: 'conflict' as const };
  }
  return result;
}

export function cachedAttributionRows(snapshot: Snapshot, sources: Map<string, SupervisedSourceRow[]>, artworkSku: string) {
  const rows: SupervisedSourceRow[] = [];
  for (const item of snapshot.items) {
    if (item.artworkSku !== artworkSku || item.source?.kind !== 'live') continue;
    const recorded = sources.get(item.source.digest);
    if (!recorded?.length || mockupifyDigest([masterInput, recorded]) !== item.source.digest) return undefined;
    rows.push(...recorded.filter(row => row.artworkSku === artworkSku));
  }
  return rows;
}

export function preparationEligibility(item: ProductionItem, snapshot: Snapshot, registry: ProductionRegistry, input: PreparationEvidence | undefined,
  approved: ApprovedMappings, now: number, source?: SupervisedSourceRow, attribution?: AttributionEvidence,
  queueCandidate = false): Finding {
  const existing = nearbyEvidence(item, registry);
  if (existing.dispatches.length) return finding('BLOCKED_BY_SHOPIFY_EVIDENCE', 'PREPARATION_EXISTING_SKU_CLAIM');
  if (hasRecordedMockupifyOperation(existing.journals)) {
    return finding('BLOCKED_BY_MOCKUPIFY_OPERATIONS', 'PREPARATION_EXISTING_MOCKUPIFY_OPERATION');
  }
  const scanIssue = discoveryIssue(snapshot, now);
  if (scanIssue) return finding('BLOCKED_BY_SHOPIFY_EVIDENCE', scanIssue);
  if (hasNearbyShopifyEvidence(item, existing)) {
    return finding('BLOCKED_BY_SHOPIFY_EVIDENCE', 'PREPARATION_SHOPIFY_CONFLICT');
  }
  if (existing.journals.length || existing.savedDraft) return finding('AWAITING_OWNER_REVIEW', 'PREPARATION_EXISTING_REVIEW');
  if (!item.artworkSku || item.source?.kind !== 'live' || item.source.rowNumbers.length !== 1 || item.source.columnI !== null) {
    return finding('BLOCKED_BY_SOURCE_EVIDENCE', 'PREPARATION_SOURCE_UNVERIFIED');
  }
  if (item.state === 'MANUAL_REVIEW') return finding('BLOCKED_BY_SOURCE_EVIDENCE', 'PREPARATION_SOURCE_UNVERIFIED');
  if (input?.driveArtwork && !currentDrivePreparation(input, artworkSnapshotDigest(snapshot))) {
    return finding('BLOCKED_BY_SOURCE_EVIDENCE', 'PREPARATION_DRIVE_EVIDENCE_STALE');
  }
  if (!input || input.artworkSku !== item.artworkSku || (input.stagedMockup
    ? input.stagedMockup.sourceDigest !== item.source.digest || !input.approvedRetailPrice
    : !input.artwork || !fileExists(input.artwork.originalPath) || !fileExists(input.artwork.preparedPath))) return finding('MISSING_ARTWORK', 'PREPARATION_ARTWORK_REQUIRED');
  if (source && !approved.config.mappings.some(mapping => mapping.garment === source.garment)) {
    return finding('MISSING_GARMENT_MAPPING', 'PREPARATION_GARMENT_UNMAPPED');
  }
  if (!input.namedColors && !input.supplierColors.length) {
    return finding('MISSING_GARMENT_MAPPING', 'PREPARATION_COLOR_EVIDENCE');
  }
  if (!source && attribution?.records.some(record => record.artworkSku === item.artworkSku && record.sheetVendor)) {
    return finding('BLOCKED_BY_SOURCE_EVIDENCE', 'PREPARATION_ATTRIBUTION_UNVERIFIED');
  }
  if (source) {
    if (input.sheetArtworkName !== source.sheetArtworkName) return finding('MISSING_ARTWORK', 'PREPARATION_ARTWORK_NAME_MISMATCH');
    if (!input.stagedMockup && preparationAttribution(source, input, attribution).status !== 'verified') {
      return finding('BLOCKED_BY_SOURCE_EVIDENCE', 'PREPARATION_ATTRIBUTION_UNVERIFIED');
    }
    try {
      preparationInput(source, input, item.source.reference, approved);
    } catch (error) {
      if (!(error instanceof WorkerError)) throw error;
      if (error.code === 'MOCKUPIFY_SUPPLIER_COLORS' || error.code === 'MOCKUPIFY_NAMED_COLORS' || !source.rawColors) {
        return finding('MISSING_GARMENT_MAPPING', 'PREPARATION_COLOR_EVIDENCE');
      }
      return finding('BLOCKED_BY_SOURCE_EVIDENCE', error.code);
    }
  }
  if ((!queueCandidate && item.exportAssessment !== 'NO_MATCH_IN_COMPLETE_SCAN') || item.state !== 'AWAITING_EXPORT') {
    return finding('BLOCKED_BY_SOURCE_EVIDENCE', 'PREPARATION_SOURCE_UNVERIFIED');
  }
  return finding('READY_FOR_PREPARATION', 'PREPARATION_PREFLIGHT_REQUIRED');
}

type Evidence = {
  shopId: string;
  shopify: Pick<ShopifyReadonlyClient, 'verifyShop' | 'catalog' | 'product'>;
  mockupify: () => Pick<ReturnType<typeof mockupifyReadOnly>, 'listProducts' | 'listBatches' | 'listDesigns' | 'listExports'>;
  readSource: () => Promise<SupervisedSourceRow[]>;
  readStaged?: (productSku: string, row: SupervisedSourceRow) => Promise<PreparationEvidence>;
  readLossyApproval?: (path: string) => ReturnType<typeof runLocalLossyArtwork>;
  readRegistry: () => ProductionRegistry;
  readQueue: () => Snapshot;
  inputs: Map<string, PreparationEvidence>;
  approved: ApprovedMappings;
  attributions?: readonly ArtworkAttribution[] | undefined;
  electricianJournal?: MockupifyJournal | undefined;
  batchStage?: RunBatchStage | undefined;
  catalogCache?: ShopifyCatalogCache | undefined;
  identityCatalog?: ScopedIdentityCatalog;
  liveSheetCandidate?: boolean;
  supervisedSiblings?: ReadonlyMap<string, ProductRead> | undefined;
  verifyCompletedTitleMatch?: ((journal: MockupifyJournal) => Promise<boolean>) | undefined;
  exportMarginMinutes: number | undefined;
};

function verifiedSource(rows: SupervisedSourceRow[], item: ProductionItem, input: PreparationEvidence) {
  const selected = rows.filter(row => row.productSku === item.productSku);
  const row = selected[0];
  if (selected.length !== 1 || !row || rows.filter(candidate => candidate.sourceRow === row.sourceRow).length !== 1 ||
      row.sourceRow !== item.source?.rowNumbers[0] || row.artworkSku !== item.artworkSku || row.artworkSku !== input.artworkSku ||
      row.sheetArtworkName !== input.sheetArtworkName || row.completion !== null ||
      mockupifyDigest([masterInput, [row]]) !== item.source.digest) {
    return blocked('PREPARATION_SOURCE_CHANGED', 'Verify the unique current Master Input row, both SKUs, garment and artwork name, then rerun discovery.');
  }
  return row;
}

// Only disambiguate a title. This is not a substitute export read, a binding or a completion.
async function distinctYouthGarment(evidence: Evidence, registry: ProductionRegistry, row: SupervisedSourceRow,
  batches: Awaited<ReturnType<ReturnType<Evidence['mockupify']>['listBatches']>>,
  designs: Awaited<ReturnType<ReturnType<Evidence['mockupify']>['listDesigns']>>,
  exports: Awaited<ReturnType<ReturnType<Evidence['mockupify']>['listExports']>>) {
  const oldSku = '4388232043-235';
  const art = '4388232043';
  const gid = 'gid://shopify/Product/10525389062435';
  const reader = evidence.identityCatalog?.shopify;
  if (!evidence.verifyCompletedTitleMatch || evidence.electricianJournal || evidence.supervisedSiblings ||
      !(reader instanceof ShopifyReadonlyClient) || evidence.shopId !== 'gid://shopify/Shop/76973965603' ||
      row.sourceRow !== 198 || row.productSku !== '4388232043-320Y' || row.artworkSku !== art ||
      row.garment !== 'Youth Sweatshirt' || row.completion !== null ||
      evidence.approved.config.mappings.find(m => m.garment === row.garment)?.templateId !== 10682) return false;
  const identity = mockupifyCorrelation(masterInput.spreadsheetId, oldSku);
  const owners = registry.exports.filter(({ journal: j }) => j.designId === 70383 || j.batchId === 6175 ||
    j.exportId === 20228 || j.shopifyProductGid === gid || j.observedProductGids.includes(gid) ||
    j.plan.correlation.designReference === identity.designReference || j.plan.correlation.batchName === identity.batchName ||
    j.plan.correlation.artworkSku === art);
  const record = owners[0];
  const batch = batches.find(b => b.id === 6175);
  const design = designs.find(d => d.id === 70383);
  if (owners.length !== 1 || !record || batch?.name !== identity.batchName || batch.designsCount !== 1 ||
      batches.some(b => b.id !== 6175 && b.name === identity.batchName) ||
      design?.batchId !== 6175 || design.title !== row.title || design.batchName !== identity.batchName ||
      design.designReference !== identity.designReference ||
      designs.some(d => d.id !== 70383 && (d.batchId === 6175 || d.batchName === identity.batchName ||
        d.designReference === identity.designReference || d.title === row.title)) ||
      exports.some(e => e.id === 20228 || e.batch?.id === 6175 || e.batch?.name === identity.batchName) ||
      registry.bindings.some(b => b.productId === gid || b.artworkSku === art) ||
      registry.dispatches.some(d => d.productId === gid)) return false;
  const j = record.journal;
  // Pins cover the original claims, exact handoff, finalization and paired receipts,
  // plus the recorded provider observation. Neither record is modified.
  if (mockupifyDigest(j) !== 'ea196578d3fc12fdab7bb8ef5df9822564527b21b5691637ee368cfd7c68f03c' ||
      mockupifyDigest(record.history) !== '12b6b46d9c16598b31b4f4e75934fe462b61196a3b46633742f55effc8ddc4a7' ||
      !j.skuHandoff || !j.trackedCompletion?.completedAt || j.plan.correlation.mockupifyTemplateId !== 10680 ||
      j.plan.review.design.title !== row.title || row.sheetArtworkName !== j.plan.source.sheetArtworkName) return false;
  verifiedExport(j.skuHandoff.assignment, record, identity);
  const rows = (await evidence.readSource()).filter(r => r.artworkSku === art || r.productSku === oldSku ||
    r.productSku === row.productSku || r.sourceRow === 196 || r.sourceRow === 198);
  if (rows.length !== 2 || !rows.some(r => mockupifyDigest(r) === mockupifyDigest(row)) ||
      !rows.some(r => r.sourceRow === 196 && r.productSku === oldSku && r.artworkSku === art &&
        r.garment === 'Youth Shirt' && r.completion === 'Yes' && r.title === row.title &&
        r.sheetArtworkName === row.sheetArtworkName)) return false;
  const shop = await reader.verifyShop();
  if (shop.id !== evidence.shopId || shop.domain !== j.plan.review.shop.domain ||
      !shop.scopes.includes('read_publications') || !shop.scopes.includes('read_products')) return false;
  const product = await readStableShopifyProduct({ product: id => reader.productForExport(id) }, gid);
  if (!product) return false;
  const current = directSkuTargets(j, product, undefined, j.plan.review.product.tags);
  return current.finished && current.digest === j.directFinalization?.digest &&
    current.digest === j.trackedCompletion.verificationDigest;
}

export async function prepareProduction(productSku: string, evidence: Evidence, clock = Date.now) {
  const stage = evidence.batchStage ?? withoutBatchStages;
  const snapshot = evidence.readQueue();
  if (snapshot.scan?.shopId !== evidence.shopId) {
    return blocked('PREPARATION_SHOP_MISMATCH', 'The configured Shopify shop must match the production queue.');
  }
  const matching = snapshot.items.filter(item => item.productSku === productSku);
  if (matching.length !== 1) return blocked('PREPARATION_ASSIGNMENT_UNVERIFIED', 'Supply one exact Product SKU from the production queue.');
  const item = matching[0]!;
  const registry = evidence.readRegistry();
  let local = evidence.inputs.get(productSku);
  const electrician = evidence.electricianJournal;
  const batchPlan = electrician?.plan;
  const existingBatchId = electrician?.batchId ?? null;
  let eligibilityRegistry = registry;
  if (electrician && batchPlan?.electricianBatch && batchPlan.correlation.productSku === productSku) {
    if (existingBatchId !== null) assertElectricianUploadJournal(electrician);
    const expected = mockupifyDigest(electrician);
    if (existingBatchId !== null && !registry.exports.some(({ journal }) => mockupifyDigest(journal) === expected)) {
      return blocked('PREPARATION_EXISTING_MOCKUPIFY_OPERATION', 'The acknowledged electrician journal changed during preparation.');
    }
    if (registry.exports.some(({ journal }) => journal.plan.correlation.spreadsheetId === masterInput.spreadsheetId &&
        journal.plan.correlation.sourceRow === batchPlan.source.sourceRow && mockupifyDigest(journal) !== expected)) {
      return blocked('PREPARATION_EXISTING_MOCKUPIFY_OPERATION', 'Reconcile conflicting supervised journals for the physical source row.');
    }
    eligibilityRegistry = { ...registry, exports: registry.exports.filter(({ journal }) => mockupifyDigest(journal) !== expected) };
  }
  let readiness = preparationEligibility(item, snapshot, eligibilityRegistry, local, evidence.approved, clock(),
    undefined, undefined, evidence.liveSheetCandidate);
  if (!local && readiness.reason === 'PREPARATION_ARTWORK_REQUIRED' && evidence.readStaged) {
    const rows = await stage('SHEETS_STAGED_SOURCE', evidence.readSource);
    const row = rows.find(candidate => candidate.productSku === productSku);
    if (!row || rows.filter(candidate => candidate.productSku === productSku).length !== 1 ||
        mockupifyDigest([masterInput, [row]]) !== item.source?.digest) {
      return blocked('PREPARATION_SOURCE_CHANGED', 'The current Master Input row must match the discovery snapshot.');
    }
    local = await stage('MOCKUP_ONLY_ARTWORK_INITIAL', () => evidence.readStaged!(productSku, row));
    readiness = preparationEligibility(item, snapshot, eligibilityRegistry, local, evidence.approved, clock(), row,
      undefined, evidence.liveSheetCandidate);
  }
  if (readiness.state !== 'READY_FOR_PREPARATION') {
    return blocked(readiness.reason, `Preparation is blocked for this assignment (${readiness.state}).`);
  }
  const input = local!;
  const verifySourceAndAttribution = async () => {
    const rows = await evidence.readSource();
    const row = verifiedSource(rows, item, input);
    if (input.stagedMockup) return { row, attribution: null };
    const verification = preparationAttribution(row, input, { records: evidence.attributions ?? [], rows });
    if (verification.status !== 'verified') {
      return blocked('PREPARATION_ATTRIBUTION_UNVERIFIED', 'Verify the exact reviewed credit and its required Master Input evidence.');
    }
    return { row, attribution: verification.attribution };
  };
  const { row, attribution } = await stage('SHEETS_INITIAL', verifySourceAndAttribution);
  if (!evidence.approved.config.mappings.some(mapping => mapping.garment === row.garment)) {
    return blocked('PREPARATION_GARMENT_UNMAPPED', 'Supply an approved mapping for the exact Master Input garment.');
  }
  const art = input.artwork!;
  const parsed = preparationInput(row, input, item.source!.reference, evidence.approved);
  const vendor = requiredText(row.vendor, 'Master Input vendor');
  const verifyArtwork = async () => {
    if (input.stagedMockup) return { png: input.stagedMockup.png, review: undefined };
    const report = art.lossyReview && await evidence.readLossyApproval?.(art.lossyReview);
    const review = report && report.status === 'lossy_visual_approval_current' ? report : undefined;
    const png = await verifyPreparationArtwork(art, { review, productSku, artworkSku: input.artworkSku,
      sourceDigest: item.source!.digest, attribution: input.designerAttribution });
    return { png, review };
  };
  const { png, review } = await stage('ARTWORK_INITIAL', verifyArtwork);

  const matcherRow = { ...row, rawColors: parsed.colors.map(color => color.name).join(', ') };
  const sourceRows = input.expectedShopifyTitle?.value && input.expectedShopifyTitle.value !== row.title
    ? [matcherRow, { ...matcherRow, title: input.expectedShopifyTitle.value }] : [matcherRow];
  const match = indexProductionSources(new Map([[productSku, { rows: sourceRows }]]), new Set([productSku]));
  // An existing product can be relevant even if it is already reserved in another workflow.
  const inspect = (product: ProductRead) => {
    if (product.variants.some(variant => variant.sku === productSku || variant.sku?.startsWith(productSku + '-'))) return true;
    const sibling = evidence.supervisedSiblings?.get(product.id);
    return !(sibling && matchesVerifiedSiblingSnapshot(product, sibling)) && match(product, false).has(productSku);
  };
  const scoped = evidence.identityCatalog && await scanCandidateIdentity(evidence.identityCatalog.catalog,
    evidence.identityCatalog.shopify, evidence.shopId, candidateIdentityKeys(sourceRows, [productSku]), clock, stage, inspect,
    [...(evidence.supervisedSiblings?.keys() ?? [])]);
  const { coverage, products } = scoped ?? await scanWithIdentityRefresh(evidence.shopify, evidence.shopId, clock,
    inspect, stage, evidence.identityCatalog?.catalog, evidence.catalogCache);
  if (!coverage.complete) return blocked('PREPARATION_SCAN_INCOMPLETE', 'The fresh Shopify catalog check did not cover all visible products.');
  if ([...products.values()].some(product => product.snapshot === true)) {
    return blocked('PREPARATION_SHOPIFY_DUPLICATE', 'The fresh Shopify catalog contains a possible match. Resolve it through independent evidence.');
  }
  const shop = await stage('SHOPIFY_FINAL_IDENTITY', () => evidence.shopify.verifyShop());
  if (shop.id !== evidence.shopId) return blocked('PREPARATION_SHOP_MISMATCH', 'Shopify identity changed during preparation.');

  const mockupify = evidence.mockupify();
  const { batchName, designReference } = mockupifyCorrelation(masterInput.spreadsheetId, productSku);
  const batches = await stage('PHASE_C_BATCHES', mockupify.listBatches);
  const designs = await stage('PHASE_C_DESIGNS', () => mockupify.listDesigns());
  const exports = await stage('PHASE_C_EXPORTS', mockupify.listExports);
  if ([batches, designs, exports].some(records => new Set(records.map(record => record.id)).size !== records.length)) {
    return blocked('PREPARATION_MOCKUPIFY_INCOMPLETE', 'Mockupify returned duplicate records during the operation check.');
  }
  const matchingBatches = batches.filter(batch => batch.name === batchName || batch.id === existingBatchId);
  const validBatch = existingBatchId === null ? matchingBatches.length === 0 :
    matchingBatches.length === 1 && matchingBatches[0]!.id === existingBatchId &&
    matchingBatches[0]!.name === batchName && matchingBatches[0]!.designsCount === 0;
  if (!validBatch ||
      designs.some(design => (existingBatchId !== null && design.batchId === existingBatchId) ||
        design.designReference === designReference || design.batchName === batchName) ||
      exports.some(entry => (existingBatchId !== null && entry.batch?.id === existingBatchId) ||
        entry.batch?.name === batchName || entry.status === 'generating_images' || entry.status === 'exporting')) {
    return blocked('PREPARATION_MOCKUPIFY_RECONCILIATION_REQUIRED', 'Reconcile matching Mockupify records and any active exports before preparing.');
  }
  const titleMatches = designs.filter(design => design.title === row.title &&
    !registry.exports.some(({ journal }) => journal.skuHandoff?.assignment.artworkSku === row.artworkSku &&
      journal.plan.correlation.productSku !== productSku && journal.shopifyProductGid &&
      evidence.supervisedSiblings?.has(journal.shopifyProductGid) && journal.designId === design.id &&
      journal.batchId === design.batchId && journal.plan.correlation.designReference === design.designReference &&
      journal.plan.correlation.batchName === design.batchName));
  const distinct = titleMatches.length === 1 && await stage('VERIFY_DISTINCT_GARMENT',
    () => distinctYouthGarment(evidence, registry, row, batches, designs, exports));
  if (titleMatches.length && !distinct) {
    // A completed distinct product makes this hold local to the candidate. Its IDs
    // remain reserved, and this candidate still requires reconciliation to proceed.
    const verify = evidence.verifyCompletedTitleMatch;
    const targetTemplate = evidence.approved.config.mappings.find(mapping => mapping.garment === row.garment)?.templateId;
    if (verify && existingBatchId === null && targetTemplate !== undefined) {
      const completed: MockupifyJournal[] = [];
      for (const design of titleMatches) {
        const owners = registry.exports.filter(({ journal }) =>
          journal.designId === design.id || journal.batchId === design.batchId ||
          journal.plan.correlation.designReference === design.designReference || journal.plan.correlation.batchName === design.batchName);
        const journal = owners.length === 1 ? owners[0]!.journal : undefined;
        const batch = batches.find(candidate => candidate.id === design.batchId);
        const batchExports = exports.filter(entry => entry.batch?.id === design.batchId || entry.batch?.name === design.batchName);
        if (!batchExports.length && journal?.exportId) {
          const archived = completedArchive(journal, journal.exportId);
          if (archived) batchExports.push(archived);
        }
        if (!journal || !batch || batch.name !== design.batchName || batch.designsCount !== 1 ||
            journal.batchId !== design.batchId || journal.designId !== design.id ||
            journal.plan.correlation.designReference !== design.designReference || journal.plan.correlation.batchName !== design.batchName ||
            journal.plan.correlation.productSku === productSku || journal.plan.source.sourceRow === row.sourceRow ||
            journal.plan.source.garment === row.garment || journal.plan.correlation.mockupifyTemplateId === targetTemplate ||
            journal.trackedCompletion?.completedAt === undefined ||
            batchExports.length !== 1 || batchExports[0]!.id !== journal.exportId || batchExports[0]!.status !== 'finished' ||
            batchExports[0]!.batch?.id !== batch.id || batchExports[0]!.batch?.name !== batch.name) break;
        completed.push(journal);
      }
      if (completed.length === titleMatches.length) {
        let verified = true;
        for (const journal of completed) {
          if (!await stage('COMPLETED_TITLE_MATCH_READBACK', () => verify(journal))) {
            verified = false;
            break;
          }
        }
        if (verified) return blocked('PREPARATION_COMPLETED_TITLE_MATCH', 'Keep this row held for its distinct garment identity and continue evaluating independent candidates.');
      }
    }
    if (existingBatchId === null) throw new TitleOnlyHold();
    return blocked('PREPARATION_MOCKUPIFY_RECONCILIATION_REQUIRED', 'Reconcile matching Mockupify records and any active exports before preparing.');
  }
  const catalog = await stage('PHASE_C_TEMPLATES', mockupify.listProducts);
  const report = preparePhaseCMockupifyExport(evidence.approved, parsed, png, {
    catalog, batches: batches.filter(batch => batch.id !== existingBatchId), batchDesigns: designs.filter(design => design.batchId === evidence.approved.config.observedBatch.id),
    bindings: registry.bindings,
  }, designs.map(design => design.designReference));
  const template = catalog.find(entry => entry.id === report.correlation.mockupifyTemplateId)!;
  const selections = parsed.colors.map(color => template.colors.find(entry => entry.id === color.mockupifyColorId)!);
  if (selections.some(color => !/^\d+(?:\.\d{1,2})?$/.test(color.price) || !color.sizes.length ||
      new Set(color.sizes).size !== color.sizes.length || color.sizes.some(size => !size.trim() || size !== size.trim()))) {
    return blocked('PREPARATION_CATALOG_VARIANTS', 'Review the exact price and available sizes for each approved Mockupify color.');
  }

  if (input.stagedMockup && selections.some(color => color.price !== input.approvedRetailPrice)) {
    return blocked('RETAIL_CATALOG_PRICE_MISMATCH', 'A selected live color does not match the exact approved pilot retail price.');
  }

  if (input.stagedCatalogDigest && mockupifyDigest(selections) !== input.stagedCatalogDigest) {
    return blocked('PREPARATION_CATALOG_VARIANTS_CHANGED', 'The selected live template colors or sizes changed during preparation.');
  }

  // A catalog scan can take long enough for a newer Drive scan or replacement file to appear.
  const assertDriveEvidence = (current: Snapshot) => {
    if (input.driveArtwork && !currentDrivePreparation(input, artworkSnapshotDigest(current))) {
      return blocked('PREPARATION_DRIVE_EVIDENCE_STALE', 'Use the current completed Drive artwork scan and its staged files.');
    }
  };
  assertDriveEvidence(evidence.readQueue());
  if (input.stagedMockup) {
    const comparable = (entry: PreparationEvidence) => {
      const { png: _png, ...metadata } = entry.stagedMockup!;
      return mockupifyDigest({ ...entry, stagedMockup: metadata });
    };
    if (!evidence.readStaged || comparable(await stage('MOCKUP_ONLY_ARTWORK_FINAL', () => evidence.readStaged!(productSku, row))) !==
        comparable(input)) {
      return blocked('PREPARATION_MOCKUP_ONLY_EVIDENCE_CHANGED', 'The mockup-only evidence changed during preparation.');
    }
  }
  const latestArtwork = await stage('ARTWORK_FINAL', verifyArtwork);
  if (review && mockupifyDigest(review) !== mockupifyDigest(latestArtwork.review ?? null)) {
    return blocked('PREPARATION_LOSSY_APPROVAL_CHANGED', 'The lossy approval changed during Phase C preparation.');
  }
  await stage('SHEETS_FINAL', verifySourceAndAttribution);
  if (mockupifyDigest(registry) !== mockupifyDigest(evidence.readRegistry())) {
    return blocked('PREPARATION_REGISTRY_CHANGED', 'Execution evidence changed during preparation. Review the journals and run again.');
  }
  const current = evidence.readQueue();
  assertDriveEvidence(current);
  const queueIssue = discoveryIssue(current, clock());
  if (queueIssue) return blocked(queueIssue, 'A current complete production discovery scan is required.');
  if (current.scan?.run !== snapshot.scan.run || current.scan?.shopId !== snapshot.scan.shopId ||
      !current.items.some(value => value.id === item.id && mockupifyDigest(value) === mockupifyDigest(item))) {
    return blocked('PREPARATION_QUEUE_CHANGED', 'The production queue changed during preparation. Review the latest scan and run again.');
  }

  const catalogReadEvidence = [...products.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([id, value]) => [id, value.digest]);
  const plan = {
    schemaVersion: 1, mode: 'read_only', executionAuthorized: false, source: row, sourceReference: item.source!.reference,
    sourceDigest: item.source!.digest, ...(input.driveArtwork ? { driveProvenance: input.driveArtwork.provenance } : {}), artwork: {
      ...parsed.png, bytes: png.length, designerAttribution: input.designerAttribution,
      ...(attribution?.sheetVendor ? { reviewedAttribution: attribution } : {}),
      ...(input.stagedMockup ? { mockupOnlyApproval: {
        scope: input.stagedMockup.scope, policy: input.stagedMockup.policy, executionAuthorized: false,
        variation: input.stagedMockup.variation, original: input.stagedMockup.realizedSource,
        provenance: input.stagedMockup.provenance,
      } } : {}),
      ...(review ? { lossyApproval: { ...review.receipt, derivative: review.derived, variation: review.variation,
        reviewedSourceDigest: review.sourceDigest, sourceVerification: review.sourceVerification } } : {}),
    },
    mappings: { revision: evidence.approved.revision, fingerprint: evidence.approved.approval.fingerprint,
      template: { id: template.id, title: template.title, type: template.type } },
    colors: parsed.colors.map((color, index) => ({ ...color, sizes: selections[index]!.sizes, price: selections[index]!.price })),
    mockupify: { correlation: report.correlation, requestPreview: report.requestPreview, observedBatch: report.observedBatch,
      proposedDesign: { title: row.title, description: row.description, vendor, sourceTags: row.tags } },
    expectedShopify: {
      shopId: shop.id, domain: shop.domain, productId: null, title: input.expectedShopifyTitle, vendor,
      variants: selections.flatMap(color => color.sizes.map(size => ({ options: { Color: color.name, Size: size }, price: color.price }))),
      identityEvidenceRequired: ['verified Mockupify export, batch, and design IDs', 'explicit Shopify Product GID from export provenance',
        'independent Shopify readback of metadata, publication state, and exact variant identities', 'owner-approved assignment binding'],
    },
    catalogEvidenceDigest: mockupifyDigest(scoped ? [scoped.projectionDigest, catalogReadEvidence] : catalogReadEvidence),
  };
  let writeDeferral = null as { code: string; until: string | null } | null;
  try {
    assertExportWindow(clock(), evidence.exportMarginMinutes);
  } catch (error) {
    if (!(error instanceof ProductionWriteDeferred)) throw error;
    writeDeferral = { code: error.code, until: error.code === 'EXPORT_MARGIN_REQUIRED' ? null : new Date(error.retryAt).toISOString() };
  }
  return {
    mode: 'read_only', executionAuthorized: false, state: 'AWAITING_OWNER_REVIEW', plan, planDigest: mockupifyDigest(plan),
    ...(review?.driveVersionVerification ? { driveVersionVerification: review.driveVersionVerification } : {}),
    coverage, discoveryRun: snapshot.scan.run, writeDeferral, dispatchEvidenceMustBeRefreshed: true,
    pending: [...report.pending, 'Independently confirm the Mockupify account is connected to the expected Shopify shop.',
      'Confirm the exact Shopify title, Color and Size option names, and publication behavior.',
      'Run fresh authoritative duplicate and journal checks immediately before any separately authorized future dispatch.',
      'Verify the designer attribution against the original artwork record and confirm that it is visible in the final product description.'],
  };
}

export function preparationStatus(snapshot: Snapshot, registry: ProductionRegistry, inputs: Map<string, PreparationEvidence>,
  approved: ApprovedMappings, now: number, sources: Map<string, SupervisedSourceRow[]>, detailLimit?: number, sku?: string, attributions: readonly ArtworkAttribution[] = [], stagedIssues?: ReadonlyMap<string, string>) {
  const published = new Map(snapshot.items.map(item => [item.id, item]));
  for (const item of pendingProductionItems(snapshot.pending)) {
    if (!published.has(item.id)) published.set(item.id, item);
  }
  const assignments = [...published.values()].filter(item => item.productSku !== null && (sku === undefined || item.productSku === sku));
  const limit = detailLimit ?? (sku === undefined ? undefined : 50);
  const counts = Object.fromEntries(preparationStates.map(state => [state, 0])) as Record<PreparationState, number>;
  const details: { productSku: string; state: PreparationState; reason: string }[] = [];
  for (const item of assignments) {
    const rows = item.source ? sources.get(item.source.digest) : undefined;
    const row = rows?.length === 1 ? rows[0] : undefined;
    const result = preparationEligibility(item, snapshot, registry, inputs.get(item.productSku!), approved, now, row, {
      records: attributions, rows: item.artworkSku ? cachedAttributionRows(snapshot, sources, item.artworkSku) : undefined,
    });
    const issue = stagedIssues?.get(item.productSku!);
    if (issue && result.reason === 'PREPARATION_ARTWORK_REQUIRED') {
      result.state = /SUPPLIER_COLOR|RETAIL/u.test(issue) ? 'MISSING_GARMENT_MAPPING' : 'BLOCKED_BY_SOURCE_EVIDENCE';
      result.reason = issue;
    }
    counts[result.state] += 1;
    if (limit !== undefined && details.length < limit) details.push({ productSku: item.productSku!, ...result });
  }
  return { mode: 'read_only', executionAuthorized: false, scope: 'local_preflight', scan: snapshot.scan, total: assignments.length, discoveryIssue: discoveryIssue(snapshot, now), preparationCounts: counts,
    ...(limit === undefined ? {} : { details, truncated: assignments.length > limit }) };
}

export function preparationDetailLimit(value: unknown) {
  return value === undefined ? undefined : integer(typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN,
    'Preparation detail limit', 1, 50);
}
