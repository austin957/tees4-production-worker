import { lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { integer, requiredText, settings } from './config.js';
import { readMasterInputSupervisedRows } from './google-sheets.js';
import { WorkerError } from './model.js';
import { discoverProduction } from './production-discovery.js';
import type { ProductionItem } from './production-discovery.js';
import { fileIdentity, ProductionQueue } from './production-queue.js';
import { readProductionRegistry } from './production-registry.js';
import { assertExportWindow, ProductionWriteDeferred, protectedUntil } from './production-schedule.js';
import { ShopifyReadonlyClient, shopifyReadConfig } from './shopify-readonly.js';

export const productionCommands = {
  'production-discover': { 'header-row': { type: 'string' }, 'garment-header': { type: 'string' } },
  'production-status': {},
  'production-next': {},
} as const;

type Snapshot = ReturnType<ProductionQueue['snapshot']>;

function productionStatus({ scan, items }: Snapshot) {
  const count = (...states: ProductionItem['state'][]) => items.filter(item => states.includes(item.state)).length;
  return {
    mode: 'read_only', executionAuthorized: false, scan,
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
    items,
  };
}

function nextActions({ scan, items }: Snapshot, now: number, margin: number | undefined) {
  const until = protectedUntil(now);
  return { mode: 'read_only', executionAuthorized: false, scan,
    protectedUntil: until === undefined ? null : new Date(until).toISOString(),
    items: items.map(({ id, productSku, artworkSku, state, shopifyProductId, bindingId, operatorApprovalRequired,
      requiredNextAction, issues, dispatches, mockupifyCorrelationId, observations }) => {
      let nextAction = requiredNextAction;
      let writeDeferral: { code: string; until: string | null } | null = null;
      if (scan?.status !== 'complete') {
        nextAction = 'Refresh discovery and resolve the latest scan before acting on this snapshot.';
      } else if (state === 'MANUAL_REVIEW' && dispatches.length) {
        nextAction = 'Review the existing dispatch journal and reconcile uncertain outcomes with read-only Shopify evidence.';
      } else if (state === 'AWAITING_EXPORT') {
        if (mockupifyCorrelationId) nextAction = 'Review the existing Mockupify journal and prepare only the remaining steps.';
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
        observedProductIds: observations.map(observation => observation.productId), nextAction, operatorApprovalRequired, writeDeferral, issues };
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
    throw new WorkerError('PRODUCTION_QUEUE_PATH_REQUIRED', 'Set TEES4_PRODUCTION_QUEUE_DATABASE to a dedicated Phase A SQLite file.');
  }
  const configuredPath = resolve(requiredText(env.TEES4_PRODUCTION_QUEUE_DATABASE, 'TEES4_PRODUCTION_QUEUE_DATABASE'));
  const workerPath = resolve(requiredText(env.TEES4_DATABASE ?? '.tees4/worker.sqlite', 'TEES4_DATABASE'));
  const path = separateQueuePath(configuredPath, workerPath);
  const queueIdentity = fileIdentity(path);
  if (!discover) {
    const queue = queueIdentity ? new ProductionQueue(path, true) : undefined;
    try {
      const snapshot = queue?.snapshot() ?? { scan: null, items: [] };
      return command === 'production-status' ? productionStatus(snapshot) : nextActions(snapshot, clock(), settings(env).exportMarginMinutes);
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
    return productionStatus(snapshot);
  } finally {
    queue.close();
  }
}
