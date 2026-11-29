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
import { adjustTag, readStableShopifyProduct } from './shopify-readonly.js';
import type { ProductRead, ShopifyReadonlyClient } from './shopify-readonly.js';
import { masterInput } from './sheets.js';

export interface ProductObservation {
  productId: string;
  digest: string | null;
  title: string | null;
  hasExactAdjustTag: boolean | null;
  lastError: string | null;
}

type ReadProduct = ProductObservation & { snapshot: ProductRead | null; observedAt: number };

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

function skuHints(product: ProductRead, assignments: Set<string>) {
  const matches = new Set<string>();
  for (const variant of product.variants) {
    if (variant.sku === null) continue;
    if (assignments.has(variant.sku)) matches.add(variant.sku);
    const color = variant.selectedOptions.find(option => option.name === 'Color')?.value;
    const size = variant.selectedOptions.find(option => option.name === 'Size')?.value;
    if (color && size) {
      const suffix = `-${color}-${size}`;
      if (variant.sku.endsWith(suffix)) {
        const base = variant.sku.slice(0, -suffix.length);
        if (assignments.has(base)) matches.add(base);
      }
    }
  }
  return matches;
}

type Evidence = {
  shopId: string;
  shopify: Pick<ShopifyReadonlyClient, 'verifyShop' | 'adjustCandidates' | 'product'>;
  readSource: () => Promise<SupervisedSourceRow[]>;
  readRegistry: () => ProductionRegistry;
};

async function observeShopify(evidence: Evidence, knownIds: string[], clock: () => number) {
  const { shopify, shopId } = evidence;
  if ((await shopify.verifyShop()).id !== shopId) {
    throw new WorkerError('SHOPIFY_SHOP_MISMATCH', 'The discovery connection returned a different Shopify shop.');
  }
  const tagged = new Set((await shopify.adjustCandidates()).filter(product => product.tags.includes(adjustTag)).map(product => product.id));
  const products = new Map<string, ReadProduct>();
  for (const productId of [...new Set([...tagged, ...knownIds])].sort()) {
    let snapshot: ProductRead | null = null;
    let lastError: string | null = null;
    try {
      snapshot = await readStableShopifyProduct(shopify, productId);
      if (!snapshot) lastError = 'SHOPIFY_PRODUCT_CHANGED';
      else if (snapshot.id !== productId) lastError = 'SHOPIFY_PRODUCT_MISMATCH';
      else if (tagged.has(productId) && !snapshot.tags.includes(adjustTag)) lastError = 'SHOPIFY_ADJUST_CHANGED';
    } catch (error) {
      if (!(error instanceof WorkerError) || error.code !== 'SHOPIFY_PRODUCT_NOT_FOUND') throw error;
      lastError = error.code;
    }
    if (lastError) snapshot = null;
    products.set(productId, { productId, snapshot, lastError, observedAt: clock(), digest: snapshot && mockupifyDigest(snapshot),
      title: snapshot?.title ?? null, hasExactAdjustTag: snapshot ? snapshot.tags.includes(adjustTag) : null });
  }
  return products;
}

function makeItem(id: string, result: Finding, details: Partial<ProductionItem> = {}): ProductionItem {
  return {
    id, artworkSku: null, productSku: null, source: null, bindingId: null, shopifyProductId: null,
    shopifyVariantIds: [], variants: [], observations: [], dispatches: [], mockupifyCorrelationId: null,
    productEvidenceDigest: null, lastVerifiedAt: null, lastError: null,
    ...result, requiredNextAction: actions[result.state],
    operatorApprovalRequired: result.state !== 'COMPLETED' && result.state !== 'HEXTOM_PENDING', ...details,
  };
}

function listObservations(ids: string[], products: Map<string, ReadProduct>): ProductObservation[] {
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

function classifyAssignments(options: {
  shopId: string;
  groups: ReturnType<typeof groupRows>;
  captured: ReturnType<ProductionQueue['captureSource']>;
  registry: ProductionRegistry;
  products: Map<string, ReadProduct>;
  prior: ProductionItem[];
}) {
  const { shopId, groups, captured, registry, products, prior } = options;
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
  const hintsBySku = new Map<string, string[]>();
  const hint = (productId: string, sku: string) => {
    if (!hintsByProduct.has(productId)) hintsByProduct.set(productId, new Set());
    if (hintsByProduct.get(productId)!.has(sku)) return;
    hintsByProduct.get(productId)!.add(sku);
    add(hintsBySku, sku, productId);
  };
  const metadataHints = new Map<string, string[]>();
  for (const [sku, source] of captured.latest) {
    const row = source.rows[0];
    if (source.rows.length === 1 && row?.title && row.vendor && !skuBindings.has(sku)) {
      add(metadataHints, JSON.stringify([row.title, row.vendor]), sku);
    }
  }
  for (const { productId, snapshot } of products.values()) {
    if (!snapshot || productBindings.has(productId)) continue;
    const matches = skuHints(snapshot, assignments);
    const metadata = metadataHints.get(JSON.stringify([snapshot.title, snapshot.vendor])) ?? [];
    for (const sku of matches.size ? matches : metadata) hint(productId, sku);
  }
  for (const [sku, bindings] of skuBindings) {
    for (const binding of bindings) if (binding.shopId === shopId) hint(binding.productId, sku);
  }
  for (const [sku, record] of journalBySku) {
    if (record.journal.plan.review.shop.id === shopId) for (const id of exportGids(record)) hint(id, sku);
  }
  for (const item of prior) {
    if (!item.productSku || !assignments.has(item.productSku)) continue;
    for (const { productId } of item.observations) {
      if (item.shopifyProductId !== productId && !productBindings.has(productId)) hint(productId, item.productSku);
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
    const candidates = hintsBySku.get(sku) ?? [];
    const observations = listObservations(candidates, products);
    const dispatches = observations.flatMap(observation => dispatchesByProduct.get(observation.productId) ?? []);
    const record = journalBySku.get(sku);
    const journal = record?.journal;
    const artworkSku = row?.artworkSku ?? approved?.artworkSku ?? binding?.artworkSku ?? journal?.plan.source.artworkSku ?? null;
    const detail: Partial<ProductionItem> = {
      productSku: sku, artworkSku, source: source ? sourceRef(source, live) : approved ? bindingRef(approved) : null,
      bindingId: bindings.length === 1 ? binding?.id ?? null : null, observations, dispatches,
      mockupifyCorrelationId: journal?.plan.correlation.correlationId ?? null,
      productEvidenceDigest: observations.length === 1 ? observations[0]!.digest : null,
      lastError: observations.find(observation => observation.lastError)?.lastError ?? null,
    };
    const classify = (): Finding => {
      if (source && source.rows.length > 1) return finding('MANUAL_REVIEW', 'DUPLICATE_SOURCE_PRODUCT_SKU');
      if (history && [...history].filter(validSku).length > 1) return finding('MANUAL_REVIEW', 'HISTORICAL_ARTWORK_SKU_CONFLICT');
      if (bindings.length > 1 || candidates.length > 1 || candidates.some(candidate => hintsByProduct.get(candidate)!.size > 1 ||
          (productBindings.get(candidate)?.length ?? 0) > 1)) return finding('MANUAL_REVIEW', 'AMBIGUOUS_SHOPIFY_BINDING');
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
      if (detail.lastError) return finding('MANUAL_REVIEW', detail.lastError);
      if (journal && (journal.plan.review.shop.id !== shopId || journal.plan.source.artworkSku !== artworkSku ||
          (row && journal.plan.correlation.sourceRow !== row.sourceRow))) return finding('MANUAL_REVIEW', 'MOCKUPIFY_SOURCE_OR_SHOP_CONFLICT');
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
        if (!row || ![row.sheetArtworkName, row.title, row.garment, row.rawColors].every(hasText)) {
          return finding('AWAITING_SOURCE', 'MISSING_ARTWORK_OR_GARMENT_DETAILS');
        }
        return finding('AWAITING_EXPORT');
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
      const current = classifyBoundProduct({ product: observation.snapshot, approvedSnapshot: approved.shopifySnapshot, base: sku,
        completion: row?.completion ?? null, liveSource: live, dispatches, designId });
      detail.shopifyProductId = approved.productId;
      detail.shopifyVariantIds = current.variantIds;
      detail.variants = current.variants;
      detail.productEvidenceDigest = observation.digest;
      if (current.variantIds.length) detail.lastVerifiedAt = observation.observedAt;
      return current.finding;
    };
    const result = classify();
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
      artworkSku: row.artworkSku, productSku: row.productSku,
      source: { kind: 'live', reference: `master-input:${digest}`, digest, rowNumbers: [row.sourceRow], columnI: row.completion },
    }));
  }
  for (const product of products.values()) {
    if (hintsByProduct.has(product.productId)) continue;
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

export async function discoverProduction(queue: ProductionQueue, evidence: Evidence, clock = Date.now) {
  const run = queue.begin(evidence.shopId);
  try {
    const groups = groupRows(await evidence.readSource());
    const captured = queue.captureSource(run, groups, clock());
    const { items: prior } = queue.snapshot();
    const registry = evidence.readRegistry();
    const knownIds = [
      ...registry.bindings.filter(binding => binding.shopId === evidence.shopId && binding.status !== 'rejected').map(binding => binding.productId),
      ...registry.exports.filter(record => record.journal.plan.review.shop.id === evidence.shopId).flatMap(exportGids),
      ...registry.dispatches.map(dispatch => dispatch.productId),
      ...prior.flatMap(item => item.observations.map(observation => observation.productId)),
    ];
    const products = await observeShopify(evidence, knownIds, clock);
    const after = groupRows(await evidence.readSource());
    const digest = (value: typeof groups) => mockupifyDigest([...value].sort(([a], [b]) => (a ?? '').localeCompare(b ?? '')));
    if (digest(groups) !== digest(after)) {
      queue.captureSource(run, after, clock());
      throw new WorkerError('PRODUCTION_SOURCE_CHANGED', 'Master Input changed during discovery. Run discovery again.');
    }
    if (mockupifyDigest(registry) !== mockupifyDigest(evidence.readRegistry())) {
      throw new WorkerError('PRODUCTION_REGISTRY_CHANGED', 'Worker evidence changed during discovery. Run discovery again.');
    }
    const items = classifyAssignments({ shopId: evidence.shopId, groups, captured, registry, products, prior });
    queue.publish(run, items, clock());
    return queue.snapshot();
  } catch (error) {
    queue.fail(run, error, clock());
    throw error;
  }
}
