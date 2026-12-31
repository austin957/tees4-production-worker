import { excluded6240, quarantine6240 } from './quarantine-6240.mjs';
import { isDeepStrictEqual } from 'node:util';
import { mockupifyDigest, mockupifyInitialSku } from './mockupify-writer-model.js';
import type { MockupifyJournal, SupervisedSourceRow } from './mockupify-writer-model.js';
import { WorkerError } from './model.js';
import type { AdmissionPolicy } from './production-admission-policy.js';
import { standingRowAdmission } from './production-admission-policy.js';
import type { ProductionItem } from './production-discovery.js';
import { sheetSourceCandidate } from './production-discovery.js';
import { orderStandingCandidates } from './production-mockupify-authorized-cycle.js';
import { eligiblePipelineRow } from './production-pipeline.js';
import type { PipelineEntry } from './production-pipeline.js';
import type { ProductionRegistry } from './production-registry.js';
import { masterInput } from './sheets.js';
import { readStableShopifyProduct } from './shopify-readonly.js';
import type { ShopifyReadonlyClient, ShopifyReadContext } from './shopify-readonly.js';

export function sourceFingerprint({ sourceRow: _location, ...source }: SupervisedSourceRow) {
  return mockupifyDigest([masterInput, source]);
}

// Only rebase the location of a real, unambiguous discovery record. Neither
// a sheet-only candidate nor a title match supplies final-artwork readiness.
export function discoveredArtworkItem(row: SupervisedSourceRow, items: ProductionItem[],
  observations: ReadonlyMap<string, SupervisedSourceRow[]>) {
  const matches = items.filter(item => item.productSku === row.productSku);
  const item = matches[0];
  const prior = item?.source && observations.get(item.source.digest);
  if (matches.length !== 1 || !item?.source || !eligiblePipelineRow(item) ||
      item.artworkSku !== row.artworkSku || row.sourceRow < 12 || row.completion !== null ||
      prior?.length !== 1 || prior[0]!.sourceRow !== item.source.rowNumbers[0] ||
      mockupifyDigest([masterInput, prior]) !== item.source.digest ||
      sourceFingerprint(prior[0]!) !== sourceFingerprint(row)) return;
  const digest = mockupifyDigest([masterInput, [row]]);
  return { ...item, source: { ...item.source, digest, reference: 'master-input:' + digest, rowNumbers: [row.sourceRow] } };
}

import { discoveryIssue } from './production-preparation.js';
import type { ProductionQueue } from './production-queue.js';

export function artworkDiscoverySnapshot(queue: Pick<ProductionQueue, 'snapshot' | 'readSourceObservations'>,
  row: SupervisedSourceRow, shopId: string, now: number) {
  const snapshot = queue.snapshot();
  const ids = snapshot.items.flatMap(i => i.productSku === row.productSku && i.source ? [i.source.digest] : []);
  const item = discoveredArtworkItem(row, snapshot.items, queue.readSourceObservations(ids));
  if (!item || snapshot.scan?.shopId !== shopId || discoveryIssue(snapshot, now)) {
    throw new WorkerError('PREPARATION_PERIODIC_RECONCILIATION_REQUIRED', 'Require current discovery for the exact garment before dispatch or final artwork.');
  }
  return { ...snapshot, items: snapshot.items.map(i => i.id === item.id ? item : i) };
}

export function assertQueueSource(expected: SupervisedSourceRow, current: SupervisedSourceRow[]) {
  const matches = current.filter(row => row.productSku === expected.productSku);
  const row = matches[0];
  if (matches.length !== 1 || !row || row.completion !== null ||
      current.filter(candidate => candidate.sourceRow === row.sourceRow).length !== 1 ||
      sourceFingerprint(row) !== sourceFingerprint(expected)) {
    throw new WorkerError('PREPARATION_SOURCE_CHANGED', 'The unique queued workbook assignment changed.');
  }
  return row;
}


// A terminal, independently linked product is a reservation, not another export in flight.
// Unknown dispatches and incomplete writes still fence the writer.
export function pendingIntegration(j: MockupifyJournal) {
  const link = j.skuHandoff;
  const proof = j.shopifyCreationVerification;
  return !!link && !!proof && j.plan.productionRow?.finalSkuPolicy === 'product-color-v1' &&
    j.plan.correlation.productSku !== quarantine6240.sku && j.exportTerminal &&
    j.exportStatus === 'validated_for_binding_review' && j.claims.start_export?.state === 'acknowledged' &&
    !j.publicationObserved && !j.creationQualityReview && !j.automaticSkuClaim &&
    !j.trackedCompletion && (!j.directFinalization || !!j.directFinalization.verifiedAt) &&
    j.exportId === link.exportId && proof.exportId === j.exportId && proof.productGid === j.shopifyProductGid &&
    link.assignment.productId === j.shopifyProductGid && link.assignment.shopId === j.plan.review.shop.id &&
    link.assignment.productSku === j.plan.correlation.productSku && link.assignment.artworkSku === j.plan.correlation.artworkSku &&
    link.variants.length > 0 && new Set(link.variants.map(v => v.variantId)).size === link.variants.length &&
    Object.values(j.claims).every(c => c.state === 'acknowledged' || c.state === 'recovered');
}

export function outstandingQueueExports(journals: MockupifyJournal[], historicalSheetHolds: readonly string[] = []) {
  return journals.filter(journal => !pendingIntegration(journal) && journal.trackedCompletion?.completedAt === undefined &&
    (!historicalSheetHolds.includes(journal.plan.correlation.correlationId) || !journal.exportTerminal ||
      Object.values(journal.claims).some(claim => claim.state === 'dispatching' || claim.state === 'uncertain')) &&
    (journal.claims.start_export !== undefined || journal.exportId !== null || journal.skuHandoff));
}

export function assertQueueRegistry(registry: ProductionRegistry, shop?: string, policy?: string) {
  if (registry.dispatches.some(dispatch => !dispatch.settled) || registry.exports.some(({ journal }) =>
    !excluded6240(registry.quarantine, shop, policy, journal) &&
    Object.values(journal.claims).some(claim => claim.state !== 'acknowledged' && claim.state !== 'recovered'))) {
    throw new WorkerError('PIPELINE_RECONCILE_REQUIRED', 'Resolve outstanding provider writes before admitting new work.');
  }
}

// Use the full inventory for conflicts before deriving any actionable subset.
export function standingQueueRoute(registry: ProductionRegistry, shop: string, policy: string, selectedSku?: string) {
  assertQueueRegistry(registry, shop, policy);
  if (registry.groups?.pending || (selectedSku && registry.groups?.reservations.some(r => r.sku === selectedSku))) {
    throw new WorkerError('EXPORT_GROUP_CAPACITY', 'A durable group owns this slot or assignment.');
  }
  if (selectedSku === quarantine6240.sku) {
    throw new WorkerError('QUARANTINED_UNSETTLED', 'This historical assignment is permanently reserved.');
  }
  const actionable = registry.exports.map(entry => entry.journal)
    .filter(j => !excluded6240(registry.quarantine, shop, policy, j));
  const pending = outstandingQueueExports(actionable, registry.historicalSheetHolds);
  const outstanding = pending[0];
  if (pending.length > 1 || actionable.some(j => j !== outstanding && (
    ((j.claims.start_export || j.exportId !== null) && !j.exportTerminal) || (j.directFinalization && !j.directFinalization.verifiedAt)))) {
    throw new WorkerError('PHASE_C_OUTSTANDING_EXPORT_LIMIT', 'Reconcile all conflicting exports and unfinished writes.');
  }
  if (outstanding && (outstanding.plan.productionRow?.standingPolicyDigest !== policy ||
      outstanding.plan.review.shop.id !== shop || (selectedSku && outstanding.plan.correlation.productSku !== selectedSku))) {
    throw new WorkerError('PHASE_C_CANDIDATE_UNAVAILABLE', 'Another assignment owns the outstanding export.');
  }
  // Only the slot owner may run until its handoff is finished. Keep all records
  // in the original registry for duplicate and row reservations.
  const schedulable = outstanding ? [outstanding] : actionable.filter(j =>
    !registry.historicalSheetHolds?.includes(j.plan.correlation.correlationId));
  return { actionable: schedulable, outstanding, allowAdmission: !outstanding };
}

// Deferred candidates are report-only. A preceding successful export now owns
// the slot, so validating the next deferred SKU as a new target would fail.
export function shouldAdvanceTarget(pendingSource: boolean, advanceCreation: boolean, validate: () => void) {
  if (pendingSource && !advanceCreation) return false;
  validate();
  return true;
}

export type QueuedSource = {
  workbookId: string;
  identity: string;
  productSku: string;
  row: SupervisedSourceRow;
  fingerprint: string;
  templateId: number | null;
  state: 'candidate' | 'held' | 'complete' | 'journal';
  issue: string | null;
  correlationId: string | null;
  item?: ProductionItem;
  maintenanceDigest?: string;
};

export function selectSheetQueue(rows: SupervisedSourceRow[], items: ProductionItem[],
  readObservations: (digests: string[]) => Map<string, SupervisedSourceRow[]>, registry: ProductionRegistry,
  policy: AdmissionPolicy, attempts: ReadonlyMap<string, Pick<PipelineEntry, 'at'>>,
  artworkReady?: (row: SupervisedSourceRow) => boolean, allowUnreconciledSource = false) {
  const bySku = new Map<string, SupervisedSourceRow[]>();
  const physicalRows = new Set<number>();
  const duplicates = new Set<number>();
  const itemsBySku = Map.groupBy(items, item => item.productSku);
  const byJournal = Map.groupBy(registry.exports.filter(entry =>
    entry.journal.plan.correlation.spreadsheetId === masterInput.spreadsheetId),
    entry => entry.journal.plan.correlation.productSku);
  for (const row of rows) {
    if (physicalRows.has(row.sourceRow)) duplicates.add(row.sourceRow);
    physicalRows.add(row.sourceRow);
    if (row.productSku) bySku.set(row.productSku, [...(bySku.get(row.productSku) ?? []), row]);
  }
  const observations = readObservations(items.flatMap(item => item.source?.kind === 'live' ? [item.source.digest] : []));
  const entries = new Map<string, QueuedSource>();
  for (const [sku, matches] of bySku) {
    const row = matches[0]!;
    const rule = standingRowAdmission(policy, row);
    const templateId = rule.template?.id ?? null;
    const journal = byJournal.get(sku)?.[0]?.journal;
    const known = itemsBySku.get(sku) ?? [];
    const item = known[0];
    const physicalConflict = duplicates.has(row.sourceRow);

    const entry: QueuedSource = {
      workbookId: masterInput.spreadsheetId, identity: mockupifyDigest([masterInput.spreadsheetId, sku, row.artworkSku, row.garment, templateId]),
      productSku: sku, row, fingerprint: sourceFingerprint(row), templateId, state: 'held', issue: null,
      correlationId: journal?.plan.correlation.correlationId ?? null,
    };
    if (sku === quarantine6240.sku) entry.issue = 'QUARANTINED_UNSETTLED';
    else if (matches.length !== 1 || physicalConflict) entry.issue = 'PREPARATION_DUPLICATE_SOURCE_SKU';
    else if (row.completion === 'Yes' || journal?.trackedCompletion?.completedAt !== undefined) entry.state = 'complete';
    else if (registry.groups?.quarantined?.some(q => q.artwork === row.artworkSku)) entry.issue = 'QUARANTINED_UNSETTLED';
    else if (registry.groups?.reservations.some(r => r.sku === sku || r.row === row.sourceRow)) entry.issue = 'EXPORT_GROUP_RESERVED';
    else if (journal) entry.state = 'journal';
    else if (rule.issue) entry.issue = rule.issue;
    else if (!row.rawColors?.trim()) entry.issue = 'PREPARATION_COLOR_EVIDENCE';
    else if (allowUnreconciledSource && known.length === 0) {
      entry.state = 'candidate';
      entry.item = sheetSourceCandidate(row);
    }
    else if (known.length !== 1 || !item || !eligiblePipelineRow(item)) {
      entry.issue = item?.lastError ?? item?.issues[0] ?? 'PREPARATION_PERIODIC_RECONCILIATION_REQUIRED';
    } else {
      const discovered = discoveredArtworkItem(row, known, observations);
      if (!discovered) entry.issue = 'PREPARATION_PERIODIC_SOURCE_CHANGED';
      else {
        entry.state = 'candidate';
        entry.maintenanceDigest = mockupifyDigest(item);
        entry.item = discovered;
      }
    }
    entries.set(sku, entry);
  }
  const ordered = orderStandingCandidates([...entries.values()].filter(entry => entry.state === 'candidate').map(entry => entry.row),
    attempts, artworkReady).map(row => entries.get(row.productSku!)!);
  return { entries, ordered };
}

// Sharing a source key is only a candidate signal. Never drop or merge a queue row.
export function sharedArtworkCandidates(queue: ReturnType<typeof selectSheetQueue>) {
  const byArtwork = new Map<string, QueuedSource[]>();
  for (const entry of queue.ordered) {
    const key = entry.row.artworkSku;
    if (entry.state !== 'candidate' || !key || entry.templateId === null) continue;
    const group = byArtwork.get(key) ?? [];
    group.push(entry);
    byArtwork.set(key, group);
  }
  return [...byArtwork.values()].filter(group => {
    const first = group[0]!.row;
    return group.length >= 2 && group.length <= 4 &&
      new Set(group.map(entry => entry.templateId)).size === group.length &&
      new Set(group.map(entry => entry.productSku)).size === group.length &&
      group.every(({ row }) => row.sheetArtworkName === first.sheetArtworkName && row.title === first.title &&
        row.description === first.description && row.tags === first.tags && row.vendor === first.vendor);
  });
}

export function candidateSkuSet(productSku: string, options: readonly Record<string, string>[], designId?: number) {
  const finalSkus = options.map(pair => {
    if (!pair.Color?.trim() || !pair.Size?.trim() || Object.keys(pair).length !== 2) {
      throw new WorkerError('SHOPIFY_SKU_COVERAGE_INVALID', 'Require the exact reviewed Color and Size list.');
    }
    return `${productSku}-${pair.Color}-${pair.Size}`;
  });
  if (!options.length || new Set(finalSkus).size !== finalSkus.length) {
    throw new WorkerError('SHOPIFY_SKU_COVERAGE_INVALID', 'The reviewed final SKUs must be distinct.');
  }
  const temporary = designId === undefined ? [] : options.map(pair => mockupifyInitialSku(designId, pair.Color!, pair.Size!));
  return { finalSkus, searched: [...new Set([productSku, ...finalSkus, ...temporary])].sort() };
}

export async function verifyCandidateSkuOwners(
  shopify: Pick<ShopifyReadonlyClient, 'verifyShop' | 'exactSkuOwners' | 'product'>,
  shop: { id: string; domain: string }, searched: string[], context?: ShopifyReadContext,
) {
  const before = await shopify.verifyShop(context);
  if (before.id !== shop.id || before.domain !== shop.domain) {
    throw new WorkerError('SHOPIFY_SHOP_MISMATCH', 'The candidate search must use the approved shop.');
  }
  const owners = await shopify.exactSkuOwners(searched, context);
  const exactSkus = new Set(searched);
  for (const id of new Set(owners.map(owner => owner.productId))) {
    const product = await readStableShopifyProduct(shopify, id, context);
    if (!product || product.id !== id || owners.some(owner => owner.productId === id &&
        !product.variants.some(variant => variant.id === owner.variantId && variant.sku === owner.sku)) ||
        product.variants.some(variant => variant.sku !== null && exactSkus.has(variant.sku) &&
          !owners.some(owner => owner.productId === id && owner.variantId === variant.id && owner.sku === variant.sku))) {
      throw new WorkerError('SHOPIFY_CANDIDATE_CHANGED', 'A candidate SKU owner could not be corroborated.');
    }
  }
  const after = await shopify.exactSkuOwners(searched, context);
  const current = await shopify.verifyShop(context);
  if (!isDeepStrictEqual(owners, after) || current.id !== shop.id || current.domain !== shop.domain) {
    throw new WorkerError('SHOPIFY_CANDIDATE_CHANGED', 'The shop or candidate SKU owners changed during verification.');
  }
  return owners;
}
