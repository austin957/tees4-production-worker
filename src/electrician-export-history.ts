import { isDeepStrictEqual } from 'node:util';
import { electricianPilot } from './electrician-mockupify-pilot.js';
import type { mockupifyReadOnly } from './mockupify-readonly.js';
import { asWorkerError, WorkerError } from './model.js';
import type { ProductRead, ShopIdentity } from './shopify-readonly.js';
import type { Store } from './store.js';

type Reader = ReturnType<typeof mockupifyReadOnly>;
type Detail = Awaited<ReturnType<Reader['getExport']>>;
type Summary = Awaited<ReturnType<Reader['listExports']>>[number];
export const maxHistoryDetails = 50;

export function traceElectricianTemplateExport(detail: Detail) {
  if (detail.status !== 'finished' || detail.errors.length || !detail.batch) return null;
  const matches = detail.products.filter(row => row.product.id === electricianPilot.templateId);
  const row = matches[0];
  if (matches.length !== 1 || row?.status !== 'created' || !row.shopifyProductGid ||
      detail.products.filter(product => product.shopifyProductGid === row.shopifyProductGid).length !== 1) return null;
  return {
    exportId: detail.id, exportCreatedAt: detail.created, batchId: detail.batch.id, batchName: detail.batch.name,
    templateId: row.product.id, designId: row.design.id, designReference: row.design.designReference,
    exportedColorIds: row.colorIds, shopifyProductGid: row.shopifyProductGid,
  };
}

export async function discoverElectricianExportHistory(inventory: Summary[], limit: number, read: Reader['getExport'],
  signal: AbortSignal, progress: (counts: Record<string, number>) => void, offset = 0, sampleLinked = false) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > maxHistoryDetails) {
    throw new WorkerError('CLI_USAGE', `Inspect between 1 and ${maxHistoryDetails} historical export details.`);
  }
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new WorkerError('CLI_USAGE', 'Supply a nonnegative historical export offset.');
  }
  if (new Set(inventory.map(entry => entry.id)).size !== inventory.length) {
    throw new WorkerError('MOCKUPIFY_INVENTORY_AMBIGUOUS', 'The export inventory contains duplicate IDs.');
  }
  const finished = inventory.filter(entry => entry.status === 'finished')
    .sort((left, right) => Date.parse(right.created) - Date.parse(left.created) || right.id - left.id);
  const remaining = finished.slice(offset);
  const linked = remaining.filter(entry => entry.batch !== null);
  const sampleSize = Math.min(limit, linked.length);
  // Sample across the remaining ordered history, including both ends when possible.
  const selected = sampleLinked ? Array.from({ length: sampleSize }, (_, index) =>
    linked[Math.round(sampleSize === 1 ? (linked.length - 1) / 2 : index * (linked.length - 1) / (sampleSize - 1))]!) :
    remaining.slice(0, limit);
  const emptyExamples: { exportId: number; batchId: number | null; createdAt: string; images: Summary['images']; errors: number }[] = [];
  const productRows = { pending: 0, created: 0, failed: 0, explicitGid: 0, numericOnly: 0, noShopifyId: 0 };
  const candidates: NonNullable<ReturnType<typeof traceElectricianTemplateExport>>[] = [];
  const errors: { exportId: number; code: string }[] = [];
  let attempted = 0;
  let detailsWithoutProducts = 0;
  let sameTemplateWithoutGid = 0;
  for (const entry of selected) {
    signal.throwIfAborted();
    attempted++;
    try {
      const detail = await read(entry.id);
      if (detail.id !== entry.id || detail.status !== entry.status || detail.created !== entry.created ||
          detail.batch?.id !== entry.batch?.id || detail.batch?.name !== entry.batch?.name) {
        throw new WorkerError('MOCKUPIFY_EXPORT_HISTORY_CHANGED', 'The export detail differs from the inventory.');
      }
      if (!detail.products.length) {
        detailsWithoutProducts++;
        if (emptyExamples.length < 5) emptyExamples.push({ exportId: detail.id, batchId: detail.batch?.id ?? null,
          createdAt: detail.created, images: detail.images, errors: detail.errors.length });
      }
      for (const row of detail.products) {
        productRows[row.status]++;
        if (row.shopifyProductGid) productRows.explicitGid++;
        else if (row.shopifyProductId) productRows.numericOnly++;
        else productRows.noShopifyId++;
      }
      if (detail.products.some(product => product.product.id === electricianPilot.templateId && !product.shopifyProductGid)) {
        sameTemplateWithoutGid++;
      }
      const trace = traceElectricianTemplateExport(detail);
      if (trace) candidates.push(trace);
    } catch (error) {
      const code = asWorkerError(error).code;
      errors.push({ exportId: entry.id, code });
      if (code === 'MOCKUPIFY_AUTH_FAILED' || code === 'MOCKUPIFY_RATE_LIMITED') break;
    }
    progress({ attempted, traceable: candidates.length, finished: finished.length, errors: errors.length });
  }
  const nextOffset = offset + attempted;
  return { strategy: sampleLinked ? 'linked_sample' : 'sequential', finishedInInventory: finished.length, offset,
    nextOffset: !sampleLinked && nextOffset < finished.length ? nextOffset : null,
    remainingWithBatch: linked.length, remainingWithoutBatch: remaining.length - linked.length,
    selectedExportIds: selected.map(entry => entry.id), attempted, uninspected: finished.length - attempted,
    detailsWithoutProducts, emptyExamples, productRows, sameTemplateWithoutGid, errors, candidates,
    allFinishedDetailsChecked: offset === 0 && attempted === finished.length && errors.length === 0 };
}

export function compareEarliestRecordedExport(store: Store, trace: NonNullable<ReturnType<typeof traceElectricianTemplateExport>>,
  shop: Pick<ShopIdentity, 'id' | 'domain'>, current: ProductRead) {
  if (current.id !== trace.shopifyProductGid) return null;
  const matching = store.mockupifyJournalsForExport(trace.exportId).filter(journal =>
    journal.plan.mode === 'production' && journal.plan.review.shop.id === shop.id && journal.plan.review.shop.domain === shop.domain &&
    journal.batchId === trace.batchId && journal.plan.correlation.batchName === trace.batchName &&
    journal.designId === trace.designId && journal.plan.correlation.mockupifyTemplateId === trace.templateId &&
    journal.plan.correlation.designReference === trace.designReference);
  if (matching.length !== 1) return null;
  const { history } = store.inspectMockupifyJournal(matching[0]!.plan.correlation.correlationId);
  type Readback = { event: string; at: number; shop?: ShopIdentity;
    verified?: { gid: string; snapshot: ProductRead | null }[] };
  for (const event of history as Readback[]) {
    if (event.event !== 'shopify_reconciliation' || event.shop?.id !== shop.id || event.shop.domain !== shop.domain ||
        !Number.isSafeInteger(event.at) || event.at < Date.parse(trace.exportCreatedAt)) continue;
    const readbacks = event.verified?.filter(item => item.gid === trace.shopifyProductGid);
    const snapshot = readbacks?.length === 1 ? readbacks[0]!.snapshot : null;
    if (!snapshot || snapshot.id !== current.id) continue;
    const fields = ['title', 'descriptionHtml', 'vendor', 'tags', 'options', 'variants', 'status',
      'publishedAt', 'hasSalesChannelPublication'] as const;
    const comparable = (field: typeof fields[number]) => snapshot[field] !== undefined && current[field] !== undefined;
    return { source: 'earliest_reconciliation_readback_in_journal', recordedAt: event.at, snapshot,
      changedFields: fields.filter(field => comparable(field) && !isDeepStrictEqual(snapshot[field], current[field])),
      unavailableFields: fields.filter(field => !comparable(field)) };
  }
  return null;
}
