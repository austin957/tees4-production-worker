import { lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { integer, requiredText, settings } from './config.js';
import { readMasterInputSupervisedRows } from './google-sheets.js';
import { WorkerError } from './model.js';
import { discoverProduction, pendingProductionItems } from './production-discovery.js';
import type { ProductionItem } from './production-discovery.js';
import { exportAssessments } from './production-matching.js';
import { fileIdentity, ProductionQueue } from './production-queue.js';
import { readProductionRegistry } from './production-registry.js';
import { assertExportWindow, ProductionWriteDeferred, protectedUntil } from './production-schedule.js';
import { ShopifyReadonlyClient, shopifyReadConfig } from './shopify-readonly.js';

export const productionCommands = {
  'production-discover': { 'header-row': { type: 'string' }, 'garment-header': { type: 'string' }, summary: { type: 'boolean' } },
  'production-status': { summary: { type: 'boolean' } },
  'production-coverage': {},
  'production-candidates': {
    assessment: { type: 'string' }, sku: { type: 'string' }, limit: { type: 'string' }, duplicates: { type: 'boolean' },
  },
  'production-next': {},
} as const;

type Snapshot = ReturnType<ProductionQueue['snapshot']>;

function reviewItems(snapshot: Snapshot): ProductionItem[] {
  const items = new Map(snapshot.items.map(item => [item.id, item]));
  for (const item of pendingProductionItems(snapshot.pending)) {
    if (!items.has(item.id)) items.set(item.id, item);
  }
  return [...items.values()].map(item => {
    if (!item.source && !item.productSku) return item;
    const stale = snapshot.scan?.status !== 'complete' || !snapshot.coverage || !item.exportAssessment;
    if (stale || (!snapshot.coverage?.complete && item.exportAssessment === 'NO_MATCH_IN_COMPLETE_SCAN')) {
      if (item.state === 'AWAITING_EXPORT') {
        return { ...item, state: 'MANUAL_REVIEW', exportAssessment: 'SCAN_INCOMPLETE',
          issues: [...item.issues, 'SHOPIFY_SCAN_INCOMPLETE'], requiredNextAction: 'Refresh catalog discovery before export review.' };
      }
      return { ...item, exportAssessment: 'SCAN_INCOMPLETE' };
    }
    return item;
  });
}

function productionStatus(snapshot: Snapshot, summaryOnly: boolean) {
  const { scan, coverage } = snapshot;
  const items = reviewItems(snapshot);
  const count = (...states: ProductionItem['state'][]) => items.filter(item => states.includes(item.state)).length;
  return {
    mode: 'read_only', executionAuthorized: false, scan, coverage,
    summary: {
      total: items.length,
      awaitingExport: count('AWAITING_EXPORT'),
      awaitingBinding: count('AWAITING_BINDING'),
      awaitingHextom: count('HEXTOM_PENDING'),
      readyForReview: count('PRE_HEXTOM', 'POST_HEXTOM_REVIEW'),
      recoveryRequired: count('SKU_RECOVERY_REQUIRED'),
      completed: count('COMPLETED'),
      blockedOrAmbiguous: count('AWAITING_SOURCE', 'MANUAL_REVIEW'),
    },
    ...(summaryOnly ? {} : { items }),
  };
}

function candidateReport(snapshot: Snapshot, values: Record<string, unknown>) {
  const assessment = values.assessment;
  if (assessment !== undefined && !exportAssessments.some(value => value === assessment)) {
    throw new WorkerError('CLI_USAGE', 'Supply a documented export assessment.');
  }
  const sku = values.sku === undefined ? undefined : requiredText(values.sku, 'Product SKU');
  const duplicates = values.duplicates === true;
  const detail = values.limit !== undefined || sku !== undefined || assessment !== undefined || duplicates;
  const limit = values.limit === undefined ? 25 : integer(typeof values.limit === 'string' && /^\d+$/.test(values.limit) ?
    Number(values.limit) : NaN, 'Candidate detail limit', 1, 250);
  const assignments = reviewItems(snapshot).filter(item => item.exportAssessment !== undefined);
  const counts = Object.fromEntries(exportAssessments.map(value => [value, assignments.filter(item => item.exportAssessment === value).length]));
  const selected = assignments.filter(item => (sku === undefined || item.productSku === sku) &&
    (assessment === undefined || item.exportAssessment === assessment) && (!duplicates || item.potentialDuplicate));
  return { mode: 'read_only', executionAuthorized: false, scan: snapshot.scan, coverage: snapshot.coverage, counts,
    potentialDuplicates: assignments.filter(item => item.potentialDuplicate).length, matchingAssignments: selected.length,
    ...(detail ? { results: selected.slice(0, limit).map(item => ({
      id: item.id, productSku: item.productSku, artworkSku: item.artworkSku, state: item.state, assessment: item.exportAssessment,
      source: item.source, issues: item.issues, potentialDuplicate: item.potentialDuplicate ?? false, candidates: item.candidates ?? [],
    })), truncated: selected.length > limit } : {}),
  };
}

function nextActions(snapshot: Snapshot, now: number, margin: number | undefined) {
  const { scan } = snapshot;
  const items = reviewItems(snapshot);
  const until = protectedUntil(now);
  return { mode: 'read_only', executionAuthorized: false, scan,
    protectedUntil: until === undefined ? null : new Date(until).toISOString(),
    items: items.map(({ id, productSku, artworkSku, state, shopifyProductId, bindingId, operatorApprovalRequired,
      requiredNextAction, issues, dispatches, mockupifyCorrelationId, observations, exportAssessment }) => {
      let nextAction = requiredNextAction;
      let writeDeferral: { code: string; until: string | null } | null = null;
      if (scan?.status !== 'complete' || exportAssessment === 'SCAN_INCOMPLETE') {
        nextAction = 'Refresh discovery and resolve the latest scan before acting on this snapshot.';
      } else if (state === 'MANUAL_REVIEW' && dispatches.length) {
        nextAction = 'Review the existing dispatch journal and reconcile uncertain outcomes with read-only Shopify evidence.';
      } else if (state === 'AWAITING_EXPORT') {
        nextAction = mockupifyCorrelationId ? 'Review the existing Mockupify journal and catalog evidence before preparing remaining steps.'
          : 'Review the completed catalog search and source evidence before preparing any Mockupify operation.';
        try {
          assertExportWindow(now, margin);
        } catch (error) {
          if (!(error instanceof ProductionWriteDeferred)) throw error;
          writeDeferral = { code: error.code,
            until: error.code === 'EXPORT_MARGIN_REQUIRED' ? null : new Date(error.retryAt).toISOString() };
        }
      } else if (until !== undefined && (state === 'PRE_HEXTOM' || state === 'SKU_RECOVERY_REQUIRED')) {
        writeDeferral = { code: 'HEXTOM_WINDOW', until: new Date(until).toISOString() };
      }
      return { id, productSku, artworkSku, state, shopifyProductId, bindingId,
        observedProductIds: observations.map(observation => observation.productId), exportAssessment, nextAction, operatorApprovalRequired, writeDeferral, issues };
    }),
  };
}

function canonicalFile(path: string): string {
  try {
    return realpathSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return join(canonicalFile(dirname(path)), basename(path));
  }
}

function sqliteFiles(path: string): string[] {
  return [path, `${path}-wal`, `${path}-shm`, `${path}-journal`];
}

function separateQueuePath(path: string, workerPath: string): string {
  const queuePath = join(canonicalFile(dirname(path)), basename(path));
  const registryFiles = new Set([...sqliteFiles(workerPath), ...sqliteFiles(canonicalFile(workerPath))].map(canonicalFile));
  const registryIdentities = new Set([...registryFiles].map(fileIdentity).filter(Boolean));
  for (const file of sqliteFiles(queuePath)) {
    if (lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() || registryFiles.has(file) ||
        registryIdentities.has(fileIdentity(file))) {
      throw new WorkerError('PRODUCTION_QUEUE_FILE', 'Use a dedicated queue file and keep its SQLite sidecars separate from the worker database.');
    }
  }
  return queuePath;
}

export async function runProductionCommand(command: string, positionals: string[], values: Record<string, unknown>,
  env = process.env, clock = Date.now) {
  if (positionals.length) throw new WorkerError('CLI_USAGE', 'Production commands take no positional arguments. Run worker help for usage.');
  const discover = command === 'production-discover';
  if (env.TEES4_PRODUCTION_QUEUE_DATABASE === undefined) {
    throw new WorkerError('PRODUCTION_QUEUE_PATH_REQUIRED', 'Set TEES4_PRODUCTION_QUEUE_DATABASE to a dedicated production queue SQLite file.');
  }
  const configuredPath = resolve(requiredText(env.TEES4_PRODUCTION_QUEUE_DATABASE, 'TEES4_PRODUCTION_QUEUE_DATABASE'));
  const workerPath = resolve(requiredText(env.TEES4_DATABASE ?? '.tees4/worker.sqlite', 'TEES4_DATABASE'));
  const path = separateQueuePath(configuredPath, workerPath);
  const queueIdentity = fileIdentity(path);
  if (!discover) {
    const queue = queueIdentity ? new ProductionQueue(path, true) : undefined;
    try {
      const snapshot = queue?.snapshot() ?? { scan: null, items: [], coverage: null, pending: [] };
      if (command === 'production-coverage') {
        return { mode: 'read_only', executionAuthorized: false, scan: snapshot.scan, coverage: snapshot.coverage,
          complete: snapshot.scan?.status === 'complete' && snapshot.coverage?.complete === true };
      }
      if (command === 'production-candidates') return candidateReport(snapshot, values);
      return command === 'production-status' ? productionStatus(snapshot, values.summary === true)
        : nextActions(snapshot, clock(), settings(env).exportMarginMinutes);
    } finally {
      queue?.close();
    }
  }
  const config = shopifyReadConfig(env);
  const header = values['header-row'];
  const headerRow = header === undefined ? 1 : integer(typeof header === 'string' && /^\d+$/.test(header) ? Number(header) : NaN,
    'Header row', 1, 1_000_000);
  const garmentHeader = requiredText(values['garment-header'] ?? 'Product', 'Garment header');
  const queue = new ProductionQueue(path);
  try {
    const snapshot = await discoverProduction(queue, {
      shopId: config.shopId, shopify: new ShopifyReadonlyClient(config),
      readSource: () => readMasterInputSupervisedRows(headerRow, garmentHeader),
      readRegistry: () => readProductionRegistry(workerPath, config.shopId),
    }, clock);
    return productionStatus(snapshot, values.summary === true);
  } finally {
    queue.close();
  }
}
