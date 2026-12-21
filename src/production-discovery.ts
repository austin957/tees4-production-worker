import type { ShopifyCatalogCache } from './shopify-catalog-cache.js';
import { discoveryHeartbeatMs } from './production-queue.js';
import type { RunBatchStage } from './batch-stages.js';
import { emptyCoverage, scanCatalog } from './production-catalog.js';
import type { CatalogCoverage, CatalogReader, ProductObservation, ReadProduct } from './production-catalog.js';
import { candidateConfidence, indexProductionSources } from './production-matching.js';
import type { ExportAssessment, ProductionCandidate } from './production-matching.js';
import type { ProductionQueue, SourceObservation } from './production-queue.js';
import type { DispatchEvidence, ProductionRegistry } from './production-registry.js';
import { actions, classifyBoundProduct, finding } from './production-state.js';
import type { Finding } from './production-state.js';
import { mockupifyCorrelation } from './mockupify-preparation.js';
import { verifiedExport } from './mockupify-sku-replacement.js';
import { mockupifyDigest } from './mockupify-writer-model.js';
import type { SupervisedSourceRow } from './mockupify-writer-model.js';
import { WorkerError } from './model.js';
import type { ProductBinding } from './product-bindings.js';
import type { ProductRead } from './shopify-readonly.js';
import { masterInput } from './sheets.js';

interface SourceReference {
  kind: 'live' | 'archived' | 'approved_binding';
  reference: string;
  digest: string;
  rowNumbers: number[];
  columnI: string | null;
}

export interface ProductionItem extends Finding {
  id: string;
  artworkSku: string | null;
  productSku: string | null;
  source: SourceReference | null;
  bindingId: string | null;
  shopifyProductId: string | null;
  shopifyVariantIds: string[];
  variants: ReturnType<typeof classifyBoundProduct>['variants'];
  observations: ProductObservation[];
  candidates?: ProductionCandidate[];
  exportAssessment?: ExportAssessment;
  potentialDuplicate?: boolean;
  dispatches: DispatchEvidence[];
  mockupifyCorrelationId: string | null;
  productEvidenceDigest: string | null;
  lastVerifiedAt: number | null;
  lastError: string | null;
  requiredNextAction: string;
  operatorApprovalRequired: boolean;
}

const validSku = (sku: string | null): sku is string => !!sku && sku === sku.trim() && sku.isWellFormed() && !/\p{Cc}/u.test(sku);
const hasText = (value: string | null) => !!value?.trim();

function add<K, V>(index: Map<K, V[]>, key: K, value: V) {
  if (!index.has(key)) index.set(key, []);
  index.get(key)!.push(value);
}

function groupRows(rows: SupervisedSourceRow[]) {
  const groups = new Map<string | null, SupervisedSourceRow[]>();
  const ordered = rows.filter(row => Object.entries(row).some(([name, value]) => name !== 'sourceRow' && value !== null))
    .sort((a, b) => a.sourceRow - b.sourceRow);
  for (const row of ordered) add(groups, validSku(row.productSku) ? row.productSku : null, row);
  return groups;
}

function bindingRef(binding: ProductBinding): SourceReference {
  return { kind: 'approved_binding', reference: `binding:${binding.id}`, digest: mockupifyDigest(binding),
    rowNumbers: [binding.rowNumber], columnI: null };
}

function sourceRef(source: SourceObservation, live: boolean): SourceReference {
  return { kind: live ? 'live' : 'archived', reference: `master-input:${source.digest}`, digest: source.digest,
    rowNumbers: source.rows.map(row => row.sourceRow), columnI: source.rows.length === 1 ? source.rows[0]!.completion : null };
}

function confirmed(binding: ProductBinding) {
  return binding.status === 'approved' && binding.shopifySnapshot.id === binding.productId &&
    hasText(binding.confirmation?.by ?? null) && hasText(binding.confirmation?.source ?? null) &&
    Number.isSafeInteger(binding.confirmation?.at) && binding.confirmation!.at > 0;
}

type Evidence = {
  shopId: string;
  catalogCache?: ShopifyCatalogCache;
  shopify: CatalogReader;
  readSource: () => Promise<SupervisedSourceRow[]>;
  readRegistry: () => ProductionRegistry;
};

function catalogInputs(shopId: string, registry: ProductionRegistry, prior: ProductionItem[]) {
  return {
    knownIds: new Set([
      ...registry.bindings.filter(binding => binding.shopId === shopId && binding.status !== 'rejected').map(binding => binding.productId),
      ...registry.exports.filter(record => record.journal.plan.review.shop.id === shopId).flatMap(exportGids),
      ...registry.dispatches.map(dispatch => dispatch.productId),
      ...prior.flatMap(item => item.observations.map(observation => observation.productId)),
    ]),
    approvedIds: new Set(registry.bindings.filter(binding => binding.shopId === shopId && confirmed(binding))
      .map(binding => binding.productId)),
  };
}

const catalogIdentity = (rows: Iterable<[string, string]>) => mockupifyDigest([...rows].sort(([a], [b]) => a.localeCompare(b)));

export async function prepareArtworkCatalog(queue: Pick<ProductionQueue, 'snapshot'>,
  evidence: Pick<Evidence, 'shopId' | 'shopify' | 'readRegistry'>, clock: () => number, stage: RunBatchStage) {
  const registry = evidence.readRegistry();
  const prior = queue.snapshot().items;
  const { knownIds, approvedIds } = catalogInputs(evidence.shopId, registry, prior);
  const coverage = emptyCoverage();
  const products = await scanCatalog(evidence.shopify, evidence.shopId, [...knownIds], approvedIds, coverage, clock,
    product => product, stage);
  if (!coverage.complete) {
    throw new WorkerError(coverage.issue ?? 'SHOPIFY_CATALOG_CHANGED', 'Artwork requires complete catalog coverage before acquiring the workbook lock.');
  }
  const index = catalogIdentity([...products.values()].flatMap(row =>
    row.updatedAt === null ? [] : [[row.productId, row.updatedAt] as [string, string]]));
  return { shopId: evidence.shopId, coverage, products, index, evidenceDigest: mockupifyDigest([registry, prior]) };
}

type PreparedArtworkCatalog = Awaited<ReturnType<typeof prepareArtworkCatalog>>;

function makeItem(id: string, result: Finding, details: Partial<ProductionItem> = {}): ProductionItem {
  return {
    id, artworkSku: null, productSku: null, source: null, bindingId: null, shopifyProductId: null,
    shopifyVariantIds: [], variants: [], observations: [], dispatches: [], mockupifyCorrelationId: null,
    productEvidenceDigest: null, lastVerifiedAt: null, lastError: null,
    ...result, requiredNextAction: actions[result.state],
    operatorApprovalRequired: result.state !== 'COMPLETED' && result.state !== 'HEXTOM_PENDING', ...details,
  };
}

function listObservations<T>(ids: string[], products: Map<string, ReadProduct<T>>): ProductObservation[] {
  return [...new Set(ids)].sort().flatMap(id => {
    const product = products.get(id);
    if (!product) return [];
    const { snapshot, observedAt, ...observation } = product;
    return [observation];
  });
}

function exportGids({ journal }: ProductionRegistry['exports'][number]) {
  return [...new Set([...journal.observedProductGids, ...(journal.shopifyProductGid ? [journal.shopifyProductGid] : [])])];
}

export function pendingProductionItems(sources: SourceObservation[]): ProductionItem[] {
  return sources.flatMap(source => {
    const row = source.rows[0]!;
    if (validSku(row.productSku)) {
      const id = `assignment:${mockupifyDigest([masterInput.spreadsheetId, row.productSku])}`;
      return [makeItem(id, finding('MANUAL_REVIEW', 'SHOPIFY_SCAN_INCOMPLETE'), {
        productSku: row.productSku, artworkSku: source.rows.length === 1 ? row.artworkSku : null,
        source: sourceRef(source, false), exportAssessment: 'SCAN_INCOMPLETE',
      })];
    }
    return source.rows.map(row => makeItem(`source-row:${mockupifyDigest([masterInput.spreadsheetId, row.sourceRow])}`,
      finding('AWAITING_SOURCE', 'SHOPIFY_SCAN_INCOMPLETE'), {
        productSku: row.productSku, artworkSku: row.artworkSku, source: sourceRef({ ...source, rows: [row] }, false),
        exportAssessment: 'SCAN_INCOMPLETE',
      }));
  });
}

async function classifyAssignments(options: {
  shopId: string;
  groups: ReturnType<typeof groupRows>;
  captured: ReturnType<ProductionQueue['captureSource']>;
  registry: ProductionRegistry;
  prior: ProductionItem[];
  knownIds: Set<string>;
  evidence: Evidence;
  approvedIds: Set<string>;
  coverage: CatalogCoverage;
  clock: () => number;
  stage: RunBatchStage | undefined;
  prepared?: PreparedArtworkCatalog;
}) {
  const { shopId, groups, captured, registry, prior, knownIds, evidence, approvedIds, coverage, clock, stage, prepared } = options;
  const skuBindings = new Map<string, ProductBinding[]>();
  const productBindings = new Map<string, ProductBinding[]>();
  const active = registry.bindings.filter(binding => binding.status === 'approved' || binding.status === 'proposed');
  const stale = new Set<string>();
  for (const binding of registry.bindings) {
    if (binding.spreadsheetId === masterInput.spreadsheetId && binding.status === 'stale') stale.add(binding.productSku);
  }
  for (const binding of active) {
    if (binding.spreadsheetId === masterInput.spreadsheetId) add(skuBindings, binding.productSku, binding);
    if (binding.shopId === shopId) add(productBindings, binding.productId, binding);
  }
  const journalBySku = new Map<string, ProductionRegistry['exports'][number]>();
  for (const record of registry.exports) {
    if (record.journal.plan.correlation.spreadsheetId === masterInput.spreadsheetId) {
      journalBySku.set(record.journal.plan.correlation.productSku, record);
    }
  }
  const dispatchesByProduct = new Map<string, DispatchEvidence[]>();
  for (const dispatch of registry.dispatches) add(dispatchesByProduct, dispatch.productId, dispatch);
  const assignments = new Set([...captured.latest.keys(), ...skuBindings.keys(), ...journalBySku.keys(), ...stale]);
  const hintsByProduct = new Map<string, Set<string>>();
  const hintsBySku = new Map<string, Map<string, { reasons: Set<string>; matchingVariants: ProductionCandidate['matchingVariants'] }>>();
  const hint = (productId: string, sku: string, reasons: string[], matchingVariants: ProductionCandidate['matchingVariants'] = []) => {
    if (!hintsByProduct.has(productId)) hintsByProduct.set(productId, new Set());
    hintsByProduct.get(productId)!.add(sku);
    if (!hintsBySku.has(sku)) hintsBySku.set(sku, new Map());
    const indexed = hintsBySku.get(sku)!;
    const previous = indexed.get(productId);
    if (previous && reasons[0] === 'PRIOR_OBSERVATION') return;
    indexed.set(productId, { reasons: new Set([...(previous?.reasons ?? []), ...reasons]),
      matchingVariants: matchingVariants.length ? matchingVariants : previous?.matchingVariants ?? [] });
  };
  for (const binding of registry.bindings) {
    if (binding.spreadsheetId !== masterInput.spreadsheetId || binding.shopId !== shopId ||
        binding.status === 'rejected' || !assignments.has(binding.productSku)) continue;
    if (binding.status === 'stale' && skuBindings.has(binding.productSku)) continue;
    const reason = confirmed(binding) ? 'OWNER_APPROVED_BINDING' : binding.status === 'stale' ? 'STALE_BINDING' :
      binding.status === 'approved' ? 'INVALID_APPROVED_BINDING' : 'PROPOSED_BINDING';
    hint(binding.productId, binding.productSku, [reason]);
  }
  for (const [sku, record] of journalBySku) {
    if (record.journal.plan.review.shop.id === shopId) {
      for (const id of exportGids(record)) hint(id, sku, ['RECORDED_MOCKUPIFY_EXPORT']);
    }
  }
  const match = indexProductionSources(captured.latest, assignments);
  // Match each product once, then retain full variant details only for bindings
  // that need per-variant verification. Other observations need only match evidence.
  const project = (product: ProductRead) => ({
    matches: match(product, hintsByProduct.has(product.id) || productBindings.has(product.id)),
    product: approvedIds.has(product.id) ? product : { ...product, variants: [] } satisfies ProductRead,
    variantCount: product.variants.length,
  });
  const products = prepared ? new Map([...prepared.products].map(([id, row]) =>
    [id, { ...row, snapshot: row.snapshot && project(row.snapshot) }])) :
    await scanCatalog(evidence.shopify, shopId, [...knownIds], approvedIds, coverage, clock, project, stage, evidence.catalogCache);
  const complete = coverage.complete;
  for (const { productId, snapshot } of products.values()) {
    for (const [sku, signals] of snapshot?.matches ?? []) {
      hint(productId, sku, [...signals.reasons], [...signals.variants]);
    }
  }
  for (const item of prior) {
    if (!item.productSku || !assignments.has(item.productSku)) continue;
    for (const { productId } of item.observations) {
      if (item.shopifyProductId !== productId && !productBindings.has(productId)) hint(productId, item.productSku, ['PRIOR_OBSERVATION']);
    }
  }
  const previous = new Map(prior.map(item => [item.id, item]));
  const liveByRow = new Map([...groups.values()].flat().map(row => [row.sourceRow, row]));
  const items: ProductionItem[] = [];

  for (const sku of [...assignments].sort()) {
    const id = `assignment:${mockupifyDigest([masterInput.spreadsheetId, sku])}`;
    const history = captured.artworkHistory.get(sku);
    const source = captured.latest.get(sku);
    const live = groups.has(sku);
    const row = source?.rows.length === 1 ? source.rows[0] : undefined;
    const bindings = skuBindings.get(sku) ?? [];
    const binding = bindings[0];
    const approved = bindings.length === 1 && binding?.shopId === shopId && confirmed(binding) ? binding : undefined;
    const matches = hintsBySku.get(sku);
    const candidateIds = [...(matches?.keys() ?? [])].sort();
    const candidates = candidateIds.map((productId): ProductionCandidate => {
      const match = matches!.get(productId)!;
      const reasons = [...match.reasons].sort();
      const observation = products.get(productId)?.snapshot;
      const snapshot = observation?.product;
      const product = snapshot && {
        title: snapshot.title, handle: snapshot.handle, vendor: snapshot.vendor, productType: snapshot.productType,
        status: snapshot.status, tags: snapshot.tags,
      };
      return { productId, confidence: candidateConfidence(reasons), reasons, product: product ?? null,
        variantCount: observation?.variantCount ?? null, options: snapshot?.options ?? [], matchingVariants: match.matchingVariants };
    });
    const potentialDuplicate = candidateIds.length > 1 || candidateIds.some(candidate => hintsByProduct.get(candidate)!.size > 1 ||
      (productBindings.get(candidate)?.length ?? 0) > 1);
    const observations = listObservations(candidateIds, products);
    const dispatches = observations.flatMap(observation => dispatchesByProduct.get(observation.productId) ?? []);
    const record = journalBySku.get(sku);
    const journal = record?.journal;
    const artworkSku = row?.artworkSku ?? approved?.artworkSku ?? binding?.artworkSku ?? journal?.plan.source.artworkSku ?? null;
    const detail: Partial<ProductionItem> = {
      productSku: sku, artworkSku, source: source ? sourceRef(source, live) : approved ? bindingRef(approved) : null,
      bindingId: bindings.length === 1 ? binding?.id ?? null : null, observations, dispatches, candidates, potentialDuplicate,
      mockupifyCorrelationId: journal?.plan.correlation.correlationId ?? null,
      productEvidenceDigest: observations.length === 1 ? observations[0]!.digest : null,
      lastError: observations.find(observation => observation.lastError)?.lastError ?? null,
    };
    const classify = (): Finding => {
      if (source && source.rows.length > 1) return finding('MANUAL_REVIEW', 'DUPLICATE_SOURCE_PRODUCT_SKU');
      if (history && [...history].filter(validSku).length > 1) return finding('MANUAL_REVIEW', 'HISTORICAL_ARTWORK_SKU_CONFLICT');
      if (bindings.length > 1 || (!approved && potentialDuplicate) ||
          (approved && (productBindings.get(approved.productId)?.length ?? 0) > 1)) {
        return finding('MANUAL_REVIEW', 'AMBIGUOUS_SHOPIFY_BINDING');
      }
      if (binding && (binding.shopId !== shopId || (binding.status === 'approved' && !approved))) {
        return finding('MANUAL_REVIEW', 'BINDING_CONFIRMATION_OR_SHOP_CONFLICT');
      }
      if (binding && row && (row.sourceRow !== binding.rowNumber || row.artworkSku !== binding.artworkSku)) {
        return finding('MANUAL_REVIEW', 'BINDING_SOURCE_CONFLICT');
      }
      const occupant = binding && liveByRow.get(binding.rowNumber);
      if (!live && occupant && (occupant.artworkSku === binding?.artworkSku || !validSku(occupant.productSku))) {
        return finding('MANUAL_REVIEW', 'BOUND_ROW_HAS_UNRESOLVED_SOURCE');
      }
      const readError = approved ? products.get(approved.productId)?.lastError : detail.lastError;
      if (readError) return finding('MANUAL_REVIEW', readError);
      if (journal && (journal.plan.review.shop.id !== shopId || journal.plan.source.artworkSku !== artworkSku ||
          (row && journal.plan.correlation.sourceRow !== row.sourceRow))) return finding('MANUAL_REVIEW', 'MOCKUPIFY_SOURCE_OR_SHOP_CONFLICT');
      if (approved && record && exportGids(record).some(id => id !== approved.productId)) {
        return finding('MANUAL_REVIEW', 'MOCKUPIFY_EXPORT_BINDING_CONFLICT');
      }
      if (journal && (journal.claims.start_export || journal.exportId !== null) &&
          (journal.exportStatus !== 'validated_for_binding_review' || exportGids(record!).length !== 1)) {
        return finding('MANUAL_REVIEW', 'MOCKUPIFY_EXPORT_RECONCILIATION_REQUIRED');
      }
      if (journal && Object.values(journal.claims).some(claim => claim.state === 'dispatching' || claim.state === 'uncertain')) {
        return finding('MANUAL_REVIEW', 'MOCKUPIFY_OPERATION_RECONCILIATION_REQUIRED');
      }
      if (!validSku(artworkSku)) return finding('AWAITING_SOURCE', 'MISSING_OR_INVALID_ARTWORK_SKU');
      if (!approved) {
        if (dispatches.length) return finding('MANUAL_REVIEW', 'SKU_DISPATCH_WITHOUT_APPROVED_BINDING');
        if (!binding && stale.has(sku)) return finding('MANUAL_REVIEW', 'STALE_BINDING');
        if (!live) return finding('AWAITING_SOURCE', 'LIVE_SOURCE_REQUIRED_FOR_BINDING_OR_EXPORT');
        if (candidates.length) return finding('AWAITING_BINDING', 'OWNER_BINDING_REQUIRED');
        if (row?.completion !== null) return finding('MANUAL_REVIEW', 'COLUMN_I_WITHOUT_BOUND_PRODUCT');
        if (!row || ![row.sheetArtworkName, row.title, row.vendor, row.garment, row.rawColors].every(hasText)) {
          return finding('AWAITING_SOURCE', 'MISSING_ARTWORK_OR_GARMENT_DETAILS');
        }
        return complete ? finding('AWAITING_EXPORT') : finding('MANUAL_REVIEW', 'SHOPIFY_SCAN_INCOMPLETE');
      }
      const observation = products.get(approved.productId);
      if (!observation?.snapshot) return finding('MANUAL_REVIEW', 'SHOPIFY_PRODUCT_UNVERIFIED');
      let designId: number | null = null;
      if (record) {
        try {
          designId = verifiedExport(approved, record, mockupifyCorrelation(approved.spreadsheetId, sku)).provenance.designId;
        } catch (error) {
          if (!(error instanceof WorkerError) || error.code !== 'MOCKUPIFY_PROVENANCE_REQUIRED') throw error;
        }
      }
      const current = classifyBoundProduct({ product: observation.snapshot.product, approvedSnapshot: approved.shopifySnapshot, base: sku,
        completion: row?.completion ?? null, liveSource: live, dispatches: dispatchesByProduct.get(approved.productId) ?? [], designId });
      detail.shopifyProductId = approved.productId;
      detail.shopifyVariantIds = current.variantIds;
      detail.variants = current.variants;
      detail.productEvidenceDigest = observation.digest;
      if (current.variantIds.length) detail.lastVerifiedAt = observation.observedAt;
      return current.finding;
    };
    const result = classify();
    detail.exportAssessment = detail.shopifyProductId && detail.shopifyVariantIds?.length ? 'EXISTING_PRODUCT_VERIFIED'
      : !complete ? 'SCAN_INCOMPLETE'
      : candidates.some(candidate => candidate.product !== null) ? 'POSSIBLE_EXISTING_PRODUCT'
      : result.state === 'AWAITING_EXPORT' ? 'NO_MATCH_IN_COMPLETE_SCAN' : 'INSUFFICIENT_EVIDENCE';
    const priorItem = previous.get(id);
    if (detail.lastVerifiedAt === undefined && detail.bindingId && priorItem?.bindingId === detail.bindingId) {
      detail.lastVerifiedAt = priorItem.lastVerifiedAt;
    }
    items.push(makeItem(id, result, detail));
  }
  for (const row of groups.get(null) ?? []) {
    const digest = mockupifyDigest([masterInput, groups.get(null)]);
    const id = `source-row:${mockupifyDigest([masterInput.spreadsheetId, row.sourceRow])}`;
    items.push(makeItem(id, finding('AWAITING_SOURCE', 'MISSING_OR_INVALID_PRODUCT_SKU'), {
      artworkSku: row.artworkSku, productSku: row.productSku, exportAssessment: complete ? 'INSUFFICIENT_EVIDENCE' : 'SCAN_INCOMPLETE',
      source: { kind: 'live', reference: `master-input:${digest}`, digest, rowNumbers: [row.sourceRow], columnI: row.completion },
    }));
  }
  for (const product of products.values()) {
    if (hintsByProduct.has(product.productId) || (!product.hasExactAdjustTag && !knownIds.has(product.productId))) continue;
    const observations = listObservations([product.productId], products);
    const dispatches = dispatchesByProduct.get(product.productId) ?? [];
    const result = product.lastError || dispatches.length || productBindings.has(product.productId)
      ? finding('MANUAL_REVIEW', product.lastError ?? 'PRODUCT_WITHOUT_SOURCE_BINDING')
      : finding('AWAITING_SOURCE', 'NO_VERIFIED_SOURCE_FOR_SHOPIFY_CANDIDATE');
    items.push(makeItem(`shopify:${mockupifyDigest([shopId, product.productId])}`, result,
      { observations, dispatches, lastError: product.lastError, productEvidenceDigest: product.digest }));
  }
  return items;
}

export async function discoverProduction(queue: ProductionQueue, evidence: Evidence, clock = Date.now, stage?: RunBatchStage,
  prepared?: PreparedArtworkCatalog) {
  const run = queue.begin(evidence.shopId, clock());
  const heartbeat = setInterval(() => {
    try { queue.renew(run, clock()); }
    catch { /* Retry on the next tick. Publication still requires the durable owner token. */ }
  }, discoveryHeartbeatMs).unref();
  const coverage = emptyCoverage();
  try {
    const groups = groupRows(await evidence.readSource());
    const captured = queue.captureSource(run, groups, clock());
    const { items: prior } = queue.snapshot();
    const registry = evidence.readRegistry();
    const { knownIds, approvedIds } = catalogInputs(evidence.shopId, registry, prior);
    if (prepared) {
      if (prepared.shopId !== evidence.shopId || prepared.evidenceDigest !== mockupifyDigest([registry, prior])) {
        throw new WorkerError('PRODUCTION_REGISTRY_CHANGED', 'Discard prepared Artwork catalog after changes to Worker or queue evidence.');
      }
      const refresh = async (signal?: AbortSignal) => {
        const context = signal ? { signal } : undefined;
        const shop = await evidence.shopify.verifyShop(context);
        const ids = await evidence.shopify.catalog(undefined, context);
        if (shop.id !== prepared.shopId || catalogIdentity(ids.map(row => [row.id, row.updatedAt])) !== prepared.index) {
          throw new WorkerError('SHOPIFY_CATALOG_CHANGED', 'Discard prepared Artwork catalog after a shop or catalog change.');
        }
      };
      if (stage) await stage('SHOPIFY_ARTWORK_CATALOG_RECHECK', refresh);
      else await refresh();
      Object.assign(coverage, prepared.coverage);
    }
    const items = await classifyAssignments({ shopId: evidence.shopId, groups, captured, registry, prior, knownIds,
      evidence, approvedIds, coverage, clock, stage, ...(prepared ? { prepared } : {}) });
    const after = groupRows(await evidence.readSource());
    const digest = (value: typeof groups) => mockupifyDigest([...value].sort(([a], [b]) => (a ?? '').localeCompare(b ?? '')));
    if (digest(groups) !== digest(after)) {
      queue.captureSource(run, after, clock());
      const beforeRows = new Map([...groups.values()].flat().map(row => [row.sourceRow, row]));
      const afterRows = new Map([...after.values()].flat().map(row => [row.sourceRow, row]));
      const changes = [...new Set([...beforeRows.keys(), ...afterRows.keys()])].sort((a, b) => a - b)
        .flatMap(rowNumber => {
          const beforeRow = beforeRows.get(rowNumber);
          const afterRow = afterRows.get(rowNumber);
          if (!beforeRow || !afterRow) return [`row ${rowNumber}: ${beforeRow ? 'removed' : 'added'}`];
          const fields = (Object.keys(beforeRow) as (keyof SupervisedSourceRow)[])
            .filter(field => beforeRow[field] !== afterRow[field]);
          return fields.length ? [`row ${rowNumber}: ${fields.join(', ')}`] : [];
        });
      const summary = changes.slice(0, 8).join('; ');
      const extra = changes.length > 8 ? `; plus ${changes.length - 8} more rows` : '';
      throw new WorkerError('PRODUCTION_SOURCE_CHANGED',
        `Master Input changed during discovery (${summary || 'group structure changed'}${extra}). Run discovery again.`);
    }
    if (mockupifyDigest(registry) !== mockupifyDigest(evidence.readRegistry())) {
      throw new WorkerError('PRODUCTION_REGISTRY_CHANGED', 'Worker evidence changed during discovery. Run discovery again.');
    }
    queue.publish(run, items, clock(), coverage);
    return queue.snapshot();
  } catch (error) {
    queue.fail(run, error, clock(), coverage);
    throw error;
  } finally {
    clearInterval(heartbeat);
  }
}
