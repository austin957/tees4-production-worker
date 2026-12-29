import { MockupifyReadFailure } from './mockupify-readonly.js';
import { diagnostic } from './process-diagnostics.js';
import { excluded6240, quarantine6240 } from './quarantine-6240.mjs';
import { isDeepStrictEqual } from 'node:util';
import { pendingIntegrationKey } from './pending-integrations.js';
import { assertStandingAdmissionPlan } from './production-admission-policy.js';
import type { AdmissionPolicy } from './production-admission-policy.js';
import { verifyDirectSkuCompletion } from './production-pipeline-verification.js';
import type { Store } from './store.js';
import type { ShopIdentity } from './shopify-readonly.js';
import type { ShopifyCatalogCache } from './shopify-catalog-cache.js';
import { withoutBatchStages } from './batch-stages.js';
import { projectCandidateIdentity, versionOverlapMs } from './shopify-candidate-catalog.js';
import type { CandidateIdentityCatalog } from './shopify-candidate-catalog.js';
import { discoveryHeartbeatMs } from './production-queue.js';
import type { RunBatchStage } from './batch-stages.js';
import { emptyCoverage, scanCatalog } from './production-catalog.js';
import type { CatalogCoverage, ProductObservation, ReadProduct } from './production-catalog.js';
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
import type { BindingAssignment, ProductBinding } from './product-bindings.js';
import type { ProductRead, ShopifyReadonlyClient } from './shopify-readonly.js';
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
  standing?: {
    policy: AdmissionPolicy;
    store: Store;
    guard: () => void;
    readExport: Parameters<typeof verifyDirectSkuCompletion>[2]['readExport'];
    reader: Pick<ShopifyReadonlyClient, 'productForExport' | 'exactSkuOwners'>;
  };
  catalogCache?: ShopifyCatalogCache;
  identityCatalog?: CandidateIdentityCatalog;
  shopify: Pick<ShopifyReadonlyClient, 'verifyShop' | 'catalog' | 'product'> & Partial<Pick<ShopifyReadonlyClient, 'changedVariantOwners'>>;
  readSource: () => Promise<SupervisedSourceRow[]>;
  readRegistry: () => ProductionRegistry;
};

function makeItem(id: string, result: Finding, details: Partial<ProductionItem> = {}): ProductionItem {
  return {
    id, artworkSku: null, productSku: null, source: null, bindingId: null, shopifyProductId: null,
    shopifyVariantIds: [], variants: [], observations: [], dispatches: [], mockupifyCorrelationId: null,
    productEvidenceDigest: null, lastVerifiedAt: null, lastError: null,
    ...result, requiredNextAction: actions[result.state],
    operatorApprovalRequired: result.state !== 'COMPLETED' && result.state !== 'HEXTOM_PENDING', ...details,
  };
}

export function sheetSourceCandidate(row: SupervisedSourceRow): ProductionItem {
  const digest = mockupifyDigest([masterInput, [row]]);
  return makeItem(`assignment:${mockupifyDigest([masterInput.spreadsheetId, row.productSku])}`, finding('AWAITING_EXPORT'), {
    productSku: row.productSku, artworkSku: row.artworkSku, source: sourceRef({ digest, rows: [row] }, true),
    exportAssessment: 'INSUFFICIENT_EVIDENCE',
  });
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

function confirmedSheetReceipts(store: Store, id: string, assignment: BindingAssignment, digest: string, now: number) {
  const { journal, history } = store.inspectMockupifyJournal(id);
  const receipt = journal.trackedCompletion;
  if (!receipt?.completedAt || receipt.key !== pendingIntegrationKey(assignment) || receipt.verificationDigest !== digest ||
      ![receipt.firstVerifiedAt, receipt.backlogVerifiedAt, receipt.completedAt].every(Number.isSafeInteger) ||
      receipt.firstVerifiedAt < (journal.directFinalization?.verifiedAt ?? Infinity) ||
      receipt.backlogVerifiedAt < receipt.firstVerifiedAt || receipt.completedAt < receipt.backlogVerifiedAt ||
      receipt.completedAt > now) return false;
  const { completedAt, ...pending } = receipt;
  const fields = { ...pending, sourceRow: assignment.rowNumber, artworkSku: assignment.artworkSku,
    productSku: assignment.productSku, productGid: assignment.productId };
  const first = history.findIndex(event => isDeepStrictEqual(event, { event: 'pending_integrations_readback', ...fields }));
  return first >= 0 && history.slice(first + 1).some(event => isDeepStrictEqual(event,
    { event: 'tracked_master_input_completion', ...fields, completedAt }));
}

// Compare the common fields of catalog and publication-sensitive reads.
function catalogShape({ descriptionHtml, hasSalesChannelPublication, variants, ...fields }: ProductRead) {
  return { ...fields, variants: variants.map(({ price, ...variant }) => variant) };
}

// A queue hint schedules a fresh scan only. It never supplies binding evidence.
export function needsStandingVerification(item: ProductionItem) {
  const candidate = item.candidates?.[0];
  return item.state === 'AWAITING_BINDING' && !item.bindingId && !item.potentialDuplicate &&
    (item.issues.includes('STANDING_VERIFICATION_PENDING') || item.issues.includes('OWNER_BINDING_REQUIRED')) &&
    item.candidates?.length === 1 && candidate?.confidence === 'RECORDED_LINK' &&
    candidate.reasons.includes('RECORDED_MOCKUPIFY_EXPORT') && (candidate.reasons.includes('PRODUCT_SKU_COLOR_SIZE') || candidate.reasons.includes('PRODUCT_SKU_COLOR')) &&
    candidate.matchingVariants.length > 0 && candidate.matchingVariants.length === candidate.variantCount;
}

// Completion updates the worker journal independently of the last discovery snapshot.
export function standingVerificationDue(items: ProductionItem[], registry: ProductionRegistry, policy: AdmissionPolicy) {
  if (items.some(needsStandingVerification)) return true;
  const previous = new Map(items.map(item => [item.productSku, item]));
  const bound = new Set(registry.bindings.filter(b => b.spreadsheetId === masterInput.spreadsheetId).map(b => b.productSku));
  return registry.exports.some(({ journal }) => {
    const { productSku, spreadsheetId } = journal.plan.correlation;
    const item = previous.get(productSku);
    return spreadsheetId === masterInput.spreadsheetId && journal.plan.review.shop.id === policy.shopId &&
      journal.plan.productionRow?.standingPolicyDigest === policy.digest && !!journal.directFinalization?.verifiedAt &&
      !!journal.trackedCompletion?.completedAt && !bound.has(productSku) &&
      (!item || item.state === 'AWAITING_EXPORT' || (item.state === 'AWAITING_SOURCE' && !item.mockupifyCorrelationId));
  });
}

async function verifyStandingBinding(evidence: Evidence, standing: NonNullable<Evidence['standing']>,
  record: ProductionRegistry['exports'][number], assignment: BindingAssignment, row: SupervisedSourceRow,
  product: ProductRead, identity: ShopIdentity, products: ReadonlyMap<string, ReadProduct<unknown>>, clock: () => number) {
  const { policy, store, reader, readExport } = standing;
  const { shopId, productId, productSku: sku } = assignment;
  const { journal } = record;
  assertStandingAdmissionPlan(policy, journal.plan);
  const correlationId = journal.plan.correlation.correlationId;
  const proof = verifiedExport(assignment, record, mockupifyCorrelation(assignment.spreadsheetId, sku));
  if (!proof.expectedVariants) throw new WorkerError('MISSING_EXPECTED_VARIANTS', 'Verify the reviewed variant set.');
  const expected = new Set(proof.expectedVariants.map(v => JSON.stringify([v.options.Color, v.options.Size])));
  if (expected.size !== proof.expectedVariants.length || expected.size !== product.variants.length) {
    throw new WorkerError('FINAL_SKU_VARIANT_IDENTITY', 'Review the missing, extra or duplicated variant pairs.');
  }
  const verified = await verifyDirectSkuCompletion(store, correlationId, { shopId, readSource: evidence.readSource,
    readExport, readPublicationProduct: gid => reader.productForExport(gid) });
  const colorPolicy = journal.plan.productionRow?.finalSkuPolicy === 'product-color-v1';
  const current = classifyBoundProduct({ colorPolicy, product, approvedSnapshot: verified.product, base: sku,
    completion: row.completion, liveSource: true, dispatches: [], designId: proof.provenance.designId });
  const targets = new Map(product.variants.map(v => [v.id!, v.sku!]));
  const readOwners = async () => (await reader.exactSkuOwners([...new Set(targets.values())]))
    .filter(o => !colorPolicy || o.productId === productId);
  const owners = await readOwners();
  const index = await evidence.shopify.catalog();
  // Never reuse this scan for another assignment or refresh the sidecar after provider drift.
  if (index.length !== products.size || new Set(index.map(p => p.id)).size !== products.size ||
      index.some(p => products.get(p.id)?.updatedAt !== p.updatedAt) ||
      !isDeepStrictEqual(await reader.productForExport(productId), verified.product) ||
      !isDeepStrictEqual(await readOwners(), owners) ||
      !isDeepStrictEqual(await evidence.shopify.verifyShop(), identity) ||
      !isDeepStrictEqual(catalogShape(product), catalogShape(verified.product))) {
    throw new WorkerError('SHOPIFY_CATALOG_CHANGED', 'Refresh the catalog, shop and SKU ownership before binding.');
  }
  if (!verified.finalSkuVerified || !confirmedSheetReceipts(store, correlationId, assignment, verified.digest, clock()) ||
      verified.product.hasSalesChannelPublication !== false || verified.product.publishedAt !== null ||
      mockupifyDigest(verified.source) !== mockupifyDigest(row) ||
      current.finding.state !== 'COMPLETED' || current.variants.some(v => !expected.has(JSON.stringify([v.option1, v.option2]))) ||
      owners.length !== targets.size || new Set(owners.map(o => o.variantId)).size !== targets.size ||
      owners.some(o => o.productId !== productId || targets.get(o.variantId) !== o.sku)) {
    throw new WorkerError('STANDING_BINDING_CHANGED', 'Reconcile the export identity before binding.');
  }
  const provenance = JSON.stringify({ ...proof.provenance, policy: policy.digest, source: mockupifyDigest([masterInput, [row]]),
    finalization: verified.digest, product: mockupifyDigest(product) });
  return { current, provenance };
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
}) {
  const { shopId, groups, captured, registry, prior, knownIds, evidence, approvedIds, coverage, clock, stage } = options;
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
    const approval = binding.confirmation?.by === 'standing-export-verification' ? 'STANDING_APPROVED_BINDING' : 'OWNER_APPROVED_BINDING';
    const reason = confirmed(binding) ? approval : binding.status === 'stale' ? 'STALE_BINDING' :
      binding.status === 'approved' ? 'INVALID_APPROVED_BINDING' : 'PROPOSED_BINDING';
    hint(binding.productId, binding.productSku, [reason]);
  }
  for (const [sku, record] of journalBySku) {
    if (record.journal.plan.review.shop.id === shopId) {
      for (const id of exportGids(record)) hint(id, sku, ['RECORDED_MOCKUPIFY_EXPORT']);
    }
  }
  const recordedVariants = new Map<string, { sku: string; productId: string }>();
  for (const [sku, { journal }] of journalBySku) {
    if (journal.plan.productionRow?.finalSkuPolicy !== 'product-color-v1' || !journal.skuHandoff) continue;
    for (const v of journal.skuHandoff.variants) recordedVariants.set(v.variantId, { sku, productId: journal.skuHandoff.assignment.productId });
  }
  const match = indexProductionSources(captured.latest, assignments);
  // Match each product once, then retain full variant details only for bindings
  // that need per-variant verification. Other observations need only match evidence.
  const standing = evidence.standing;
  let identity: ShopIdentity | undefined;
  let commit: ((check: () => void) => void) | undefined;
  const projection = evidence.identityCatalog;
  let baseline = projection && evidence.catalogCache && evidence.shopify.changedVariantOwners
    ? projection.snapshot(shopId, clock(), []) : undefined;
  const changes = () => (stage ?? withoutBatchStages)('CANDIDATE_CATALOG_VARIANT_CHANGES', signal =>
    evidence.shopify.changedVariantOwners!(Math.max(0, baseline!.startedAt - versionOverlapMs), { signal }));
  const before = baseline ? await changes().catch((error: unknown) => {
    if (!(error instanceof WorkerError && error.code === 'SHOPIFY_PAGINATION')) throw error;
    baseline = undefined; // Empty reuse map forces authoritative details for every product.
    return [];
  }) : [];
  // A changed variant need not advance its parent timestamp. Never reuse known bindings,
  // recorded export targets or any unsealed detail from the ordinary discovery cache.
  const reuse = projection ? { details: baseline?.details ?? new Map<string, string>(),
    excluded: new Set([...knownIds, ...before.map(v => v.productId)]) } : undefined;
  let pilotSkuConflict = false;
  const products = await scanCatalog(evidence.shopify, shopId, [...knownIds], approvedIds, coverage, clock, product => ({
    matches: (() => {
      const found = match(product, hintsByProduct.has(product.id) || productBindings.has(product.id));
      for (const v of product.variants) {
        if (/^8419620257-S105(?:-|$)/i.test(v.sku?.trim() ?? '')) pilotSkuConflict = true;
        const owner = v.id && recordedVariants.get(v.id);
        if (owner && owner.productId !== product.id) found.set(owner.sku, { reasons: new Set(['VARIANT_ID_CONFLICT']), variants: new Set([v]) });
      }
      return found;
    })(),
    product: approvedIds.has(product.id) || hintsByProduct.has(product.id) ? product : { ...product, variants: [] } satisfies ProductRead,
    variantCount: product.variants.length,
    identity: evidence.identityCatalog ? projectCandidateIdentity(product) : undefined,
  }), stage, standing && !projection ? undefined : evidence.catalogCache, shop => { identity = shop; }, reuse);
  const anchor = coverage.reusedProductDetails ? baseline?.startedAt : undefined;
  if (anchor !== undefined && (!isDeepStrictEqual(before, await changes()) ||
      !isDeepStrictEqual(baseline, projection!.snapshot(shopId, clock(), [])))) {
    throw new WorkerError('SHOPIFY_CANDIDATE_CHANGED', 'Variant changes or projection drift during incremental discovery.');
  }
  const complete = coverage.complete;
  if (standing && (coverage.drift || !identity ||
      identity.domain !== standing.policy.shopDomain || !identity.scopes.includes('read_publications') ||
      !identity.scopes.includes('read_products'))) {
    throw new WorkerError('SHOPIFY_CATALOG_CHANGED', 'Refresh a stable catalog before standing identity verification.');
  }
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
  // A directly absent, reserved pilot remains in knownIds and in manual review.
  // Keep the raw outside count. No other missing identity can use this exception.
  const reservedPilotOnly = () => {
    const sku = '8419620257-S105';
    const gid = 'gid://shopify/Product/10467506880803';
    const correlation = '6b7ffdea53cc1985343b375aabac5d5c421911de79c06f45c7159868ed643eea';
    const observation = products.get(gid);
    const binding = skuBindings.get(sku)?.[0];
    const record = journalBySku.get(sku);
    const recovery = dispatchesByProduct.get(gid);
    return complete && !pilotSkuConflict && !coverage.issue && coverage.knownProductsOutsideCatalog === 1 &&
      shopId === 'gid://shopify/Shop/76973965603' && knownIds.has(gid) &&
      observation?.lastError === 'SHOPIFY_PRODUCT_NOT_FOUND' && observation.snapshot === null &&
      !groups.has(sku) && ![...groups.values()].some(rows => rows.some(row => row.artworkSku === '8419620257')) &&
      hintsBySku.get(sku)?.size === 1 && hintsBySku.get(sku)?.has(gid) && hintsByProduct.get(gid)?.size === 1 &&
      binding?.id === '3e66387c-df11-4d88-ba05-cd498def29cb' && confirmed(binding) &&
      binding.shopId === shopId && binding.productId === gid && binding.rowNumber === 9 &&
      binding.artworkSku === '8419620257' && skuBindings.get(sku)?.length === 1 && productBindings.get(gid)?.length === 1 &&
      registry.historicalSheetHolds?.includes(correlation) && record?.journal.plan.correlation.correlationId === correlation &&
      record.journal.shopifyProductGid === gid && record.journal.exportId === 20208 &&
      record.journal.batchId === 6135 && record.journal.designId === 70253 &&
      !registry.exports.some(other => other !== record && (exportGids(other).includes(gid) ||
        other.journal.plan.correlation.productSku === sku || other.journal.exportId === 20208)) &&
      recovery?.length === 1 && recovery[0]?.settled && recovery[0].kind === 'recovery' &&
      recovery[0].id === 'post_hextom_sku_recovery:v1:e000931a1c28243198e6a3a976863370af285b9658225e826df9ceecc83c0e3a';
  };
  if (standing && coverage.knownProductsOutsideCatalog && !reservedPilotOnly()) {
    throw new WorkerError('SHOPIFY_CATALOG_CHANGED',
      `Standing discovery blocked by known products outside the catalog (count=${coverage.knownProductsOutsideCatalog}).`);
  }
  // Only the already-verified absent pilot is outside the live index. Retain
  // its observation for assignment review and compare every live id and timestamp.
  const liveIndex = standing && coverage.knownProductsOutsideCatalog === 1
    ? new Map([...products].filter(([id]) => id !== 'gid://shopify/Product/10467506880803')) : products;
  const unsettled = standing && (registry.dispatches.some(d => !d.settled) || registry.exports.some(({ journal: j }) =>
    !excluded6240(registry.quarantine, shopId, standing.policy.digest, j) &&
    (Object.values(j.claims).some(c => c.state === 'dispatching' || c.state === 'uncertain') ||
      (j.claims.start_export && !j.exportTerminal) || (j.directFinalization && !j.directFinalization.verifiedAt))));
  const manualProducts = new Set(prior.filter(item => item.state === 'MANUAL_REVIEW')
    .flatMap(item => item.observations.map(o => o.productId)));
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
      const linked = journalBySku.get(sku)?.journal;
      if (snapshot && linked?.plan.productionRow?.finalSkuPolicy === 'product-color-v1' &&
          linked.shopifyProductGid === productId && reasons.includes('RECORDED_MOCKUPIFY_EXPORT')) {
        const pairs = new Map(linked.skuHandoff?.variants.map(v => [v.variantId, v]));
        const matching = snapshot.variants.filter(v => {
          const pair = pairs.get(v.id!);
          return pair && v.sku === sku + '-' + pair.color && v.selectedOptions.length === 2 &&
            v.selectedOptions.some(o => o.name === 'Color' && o.value === pair.color) &&
            v.selectedOptions.some(o => o.name === 'Size' && o.value === pair.size);
        });
        if (matching.length === pairs.size && new Set(matching.map(v => v.id)).size === pairs.size && pairs.size) {
          reasons.push('PRODUCT_SKU_COLOR');
          reasons.sort();
          match.matchingVariants = matching;
        }
      }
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
      if (sku === quarantine6240.sku || candidateIds.includes(quarantine6240.product)) {
        return finding('MANUAL_REVIEW', 'QUARANTINED_UNSETTLED');
      }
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
      // A read-only refresh must never clear an outstanding review before the next standing scan.
      if (!approved && journal?.claims.start_export &&
          (previous.get(id)?.state === 'MANUAL_REVIEW' || candidateIds.some(gid => manualProducts.has(gid)))) {
        return finding('MANUAL_REVIEW', 'PRIOR_REVIEW_REQUIRED');
      }
      if (!validSku(artworkSku)) return finding('AWAITING_SOURCE', 'MISSING_OR_INVALID_ARTWORK_SKU');
      if (!approved) {
        if (dispatches.length) return finding('MANUAL_REVIEW', 'SKU_DISPATCH_WITHOUT_APPROVED_BINDING');
        if (!binding && stale.has(sku)) return finding('MANUAL_REVIEW', 'STALE_BINDING');
        if (!live) return finding('AWAITING_SOURCE', 'LIVE_SOURCE_REQUIRED_FOR_BINDING_OR_EXPORT');
        if (candidates.length) {
          if (record && !standing && !binding && journal?.directFinalization?.verifiedAt && journal.trackedCompletion?.completedAt &&
              candidates[0]?.reasons.includes('RECORDED_MOCKUPIFY_EXPORT') && candidates[0].reasons.includes(journal.plan.productionRow?.finalSkuPolicy ? 'PRODUCT_SKU_COLOR' : 'PRODUCT_SKU_COLOR_SIZE') &&
              candidates[0].matchingVariants.length === candidates[0].variantCount) {
            return finding('AWAITING_BINDING', 'STANDING_VERIFICATION_PENDING');
          }
          if (standing && (!record || binding || !complete)) return finding('MANUAL_REVIEW', 'UNVERIFIED_EXPORT_IDENTITY');
          return finding('AWAITING_BINDING', 'OWNER_BINDING_REQUIRED');
        }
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
      const current = classifyBoundProduct({ colorPolicy: !!designId && journal?.plan.productionRow?.finalSkuPolicy === 'product-color-v1' && !!journal.trackedCompletion?.completedAt, product: observation.snapshot.product, approvedSnapshot: approved.shopifySnapshot, base: sku,
        completion: row?.completion ?? null, liveSource: live, dispatches: dispatchesByProduct.get(approved.productId) ?? [], designId });
      detail.shopifyProductId = approved.productId;
      detail.shopifyVariantIds = current.variantIds;
      detail.variants = current.variants;
      detail.productEvidenceDigest = observation.digest;
      if (current.variantIds.length) detail.lastVerifiedAt = observation.observedAt;
      return current.finding;
    };
    let result = classify();
    if (result.state === 'AWAITING_BINDING' && standing && record && journal && row && identity) {
      const candidate = candidates[0]!;
      const productId = candidate.productId;
      const product = products.get(productId)?.snapshot?.product;
      const { policy, store } = standing;
      const assignment = { spreadsheetId: masterInput.spreadsheetId, rowNumber: row.sourceRow, productSku: sku,
        artworkSku: row.artworkSku!, shopId, productId };
      const conflict = registry.bindings.some(b => (b.shopId === shopId && b.productId === productId) ||
        (b.spreadsheetId === assignment.spreadsheetId && (b.productSku === sku || b.rowNumber === row.sourceRow))) ||
        registry.exports.some(other => other !== record && (exportGids(other).includes(productId) ||
          other.journal.exportId === journal.exportId || other.journal.plan.correlation.productSku === sku ||
          (other.journal.plan.correlation.spreadsheetId === assignment.spreadsheetId &&
            other.journal.plan.correlation.sourceRow === row.sourceRow))) ||
        registry.preparations?.some(draft => draft.spreadsheetId === assignment.spreadsheetId &&
          (draft.sourceRow === row.sourceRow || draft.productSku === sku));
      if (conflict || unsettled || !product ||
          !policy.creationWindow || !policy.continuous ||
          policy.expiresAt <= clock() || journal.creationQualityReview || !journal.directFinalization?.verifiedAt ||
          row.completion !== 'Yes' || !journal.trackedCompletion?.completedAt ||
          registry.historicalSheetHolds?.includes(journal.plan.correlation.correlationId) ||
          mockupifyDigest(journal.skuHandoff?.assignment ?? null) !== mockupifyDigest(assignment) ||
          candidates.length !== 1 || candidate.confidence !== 'RECORDED_LINK' ||
          !candidate.reasons.includes('RECORDED_MOCKUPIFY_EXPORT') || !candidate.reasons.includes(journal.plan.productionRow?.finalSkuPolicy ? 'PRODUCT_SKU_COLOR' : 'PRODUCT_SKU_COLOR_SIZE') ||
          candidate.matchingVariants.length !== product.variants.length || product.variants.length === 0) {
        result = finding('MANUAL_REVIEW', 'UNVERIFIED_EXPORT_IDENTITY');
      } else if (commit) {
        result = finding('AWAITING_BINDING', 'STANDING_VERIFICATION_PENDING');
      } else {
        try {
          const { current, provenance } = await verifyStandingBinding(evidence, standing, record, assignment, row,
            product, identity, liveIndex, clock);
          const snapshot = structuredClone(product);
          commit = check => {
            standing.guard();
            if (clock() >= policy.expiresAt) throw new WorkerError('PHASE_C_POLICY_CHANGED', 'Refresh the standing grant.');
            const binding = store.recordStandingBinding(journal, snapshot, clock(), provenance, check);
            const item = items.find(item => item.id === id)!;
            Object.assign(item, makeItem(id, current.finding, { ...detail, bindingId: binding.id, shopifyProductId: productId,
              shopifyVariantIds: current.variantIds, variants: current.variants, lastVerifiedAt: clock(),
              exportAssessment: 'EXISTING_PRODUCT_VERIFIED' }));
          };
        } catch (error) {
          // Only assignment-specific conflicts belong in the durable manual-review queue.
          if (error instanceof MockupifyReadFailure) {
            diagnostic({ event: 'standing_export_read_failed', ...error.diagnostic(), sku,
              correlationId: journal.plan.correlation.correlationId, batchId: journal.batchId,
              designId: journal.designId, exportId: journal.exportId });
          }
          const missingHistoricalExport = error instanceof MockupifyReadFailure &&
            error.status === 404 && error.endpoint === `/api/exports/${journal.exportId}/` &&
            journal.exportTerminal === true && journal.exportStatus === 'validated_for_binding_review' &&
            journal.exportId !== null && journal.skuHandoff?.exportId === journal.exportId &&
            journal.shopifyProductGid === productId && !!journal.directFinalization?.digest &&
            confirmedSheetReceipts(store, journal.plan.correlation.correlationId,
              assignment, journal.directFinalization.digest, clock());
          if (missingHistoricalExport) {
            // Reserve the exact prior assignment. No binding, completion or new export.
            result = finding('MANUAL_REVIEW', 'HISTORICAL_EXPORT_NOT_FOUND');
          } else {
            if (!(error instanceof WorkerError) || ![
              'PHASE_C_POLICY_PLAN_MISMATCH', 'MOCKUPIFY_PROVENANCE_REQUIRED', 'MISSING_EXPECTED_VARIANTS',
              'PIPELINE_EXPORT_UNVERIFIED', 'PIPELINE_SOURCE_CHANGED', 'SKU_HANDOFF_ASSIGNMENT_CONFLICT',
              'FINAL_SKU_VARIANT_IDENTITY', 'FINAL_SKU_CONFLICT', 'FINAL_SKU_TAG_CONFLICT',
              'FINAL_SKU_PRODUCT_CHANGED', 'STANDING_BINDING_CHANGED',
            ].includes(error.code)) throw error;
            result = finding('MANUAL_REVIEW', error.code);
          }
        }
      }
    }
    detail.exportAssessment = detail.shopifyProductId && detail.shopifyVariantIds?.length ? 'EXISTING_PRODUCT_VERIFIED'
      : !complete ? 'SCAN_INCOMPLETE'
      : candidates.some(candidate => candidate.product !== null) ? 'POSSIBLE_EXISTING_PRODUCT'
      : result.state === 'AWAITING_EXPORT' ? 'NO_MATCH_IN_COMPLETE_SCAN' : 'INSUFFICIENT_EVIDENCE';
    if (result.issues.includes('STANDING_VERIFICATION_PENDING')) {
      detail.operatorApprovalRequired = false;
      detail.requiredNextAction = 'Verify the recorded export during standing discovery.';
    }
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
  return { items, commit, anchor, projections: [...products.values()].flatMap(product => product.snapshot?.identity ? [product.snapshot.identity] : []) };
}

export async function discoverProduction(queue: ProductionQueue, evidence: Evidence, clock = Date.now, stage?: RunBatchStage) {
  const startedAt = clock();
  const run = queue.begin(evidence.shopId, startedAt);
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
    const knownIds = new Set([
      ...registry.bindings.filter(binding => binding.shopId === evidence.shopId && binding.status !== 'rejected').map(binding => binding.productId),
      ...registry.exports.filter(record => record.journal.plan.review.shop.id === evidence.shopId).flatMap(exportGids),
      ...registry.dispatches.map(dispatch => dispatch.productId),
      ...prior.flatMap(item => item.observations.map(observation => observation.productId)),
    ]);
    const approvedIds = new Set(registry.bindings.filter(binding => binding.shopId === evidence.shopId && confirmed(binding))
      .map(binding => binding.productId));
    const { items, projections, commit, anchor } = await classifyAssignments({ shopId: evidence.shopId, groups, captured, registry, prior, knownIds,
      evidence, approvedIds, coverage, clock, stage });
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
    const check = () => {
      if (mockupifyDigest(registry) === mockupifyDigest(evidence.readRegistry())) return;
      throw new WorkerError('PRODUCTION_REGISTRY_CHANGED', 'Worker evidence changed during discovery. Run discovery again.');
    };
    queue.renew(run, clock());
    if (commit) commit(check);
    else check();
    if (coverage.complete) evidence.identityCatalog?.replace(evidence.shopId, anchor ?? startedAt, clock(), projections, coverage);
    queue.publish(run, items, clock(), coverage);
    return queue.snapshot();
  } catch (error) {
    queue.fail(run, error, clock(), coverage);
    throw error;
  } finally {
    clearInterval(heartbeat);
  }
}
