import { groupInventory } from './export-group-inventory.mjs';
import { verified6240 } from './quarantine-6240.mjs';
import { DatabaseSync } from 'node:sqlite';
import { statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { MockupifyPreparationRecord } from './mockupify-preparation.js';
import type { MockupifyJournal } from './mockupify-writer-model.js';
import { WorkerError } from './model.js';
import type { ProductBinding } from './product-bindings.js';
import { masterInput } from './sheets.js';
import { legacyDispatch, verifiedHistoricalSheetHolds, verifiedLegacySettlement,
  verifiedWorkerLegacyDispatches } from './pr35-legacy-artwork-settlement.mjs';

export type DispatchEvidence = {
  productId: string;
  id: string;
  kind: 'initial' | 'recovery';
  settled: boolean;
};

// This connection only inventories existing evidence. It never initializes or migrates the worker DB.
export function readProductionRegistry(path: string, shopId: string, includePreparationDrafts = false,
  historicalEvidence?: { artworkWorkerPath?: string }) {
  const url = pathToFileURL(path);
  url.searchParams.set('mode', 'ro');
  let db: DatabaseSync | undefined;
  let artwork: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(url, { readOnly: true, timeout: 5000 });
    db.exec('BEGIN');
    const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map(row => row.name));
    if (!tables.has('product_bindings') || !tables.has('mockupify_writer_journal')) {
      throw new WorkerError('PRODUCTION_REGISTRY_SCHEMA', 'Use an existing worker database with the binding and Mockupify registries.');
    }
    const groups = groupInventory(db);
    const pairedPath = historicalEvidence?.artworkWorkerPath;
    const workIdentity = statSync(path, { bigint: true });
    const pairedIdentity = pairedPath && isAbsolute(pairedPath) ? statSync(pairedPath, { bigint: true }) : null;
    let pairedVersion: unknown;
    if (pairedPath && pairedIdentity?.ino && (pairedIdentity.ino !== workIdentity.ino || pairedIdentity.dev !== workIdentity.dev)) {
      const companionUrl = pathToFileURL(pairedPath);
      companionUrl.searchParams.set('mode', 'ro');
      artwork = new DatabaseSync(companionUrl, { readOnly: true, timeout: 5000 });
      pairedVersion = artwork.prepare('PRAGMA data_version').get()?.data_version;
      artwork.exec('BEGIN');
    }
    const verifiedDispatches: string[] = historicalEvidence ? verifiedWorkerLegacyDispatches(db) : [];
    if (artwork && verifiedLegacySettlement(db, artwork)) verifiedDispatches.push(legacyDispatch.dispatchId);
    const historicalSheetHolds: string[] = historicalEvidence ? verifiedHistoricalSheetHolds(db, verifiedDispatches) : [];
    const bindings = db.prepare('SELECT body FROM product_bindings ORDER BY id').all()
      .map(row => JSON.parse(row.body as string) as ProductBinding);
    const exportObservation = db.prepare(`
      SELECT body FROM mockupify_writer_events
      WHERE correlation_id = ? AND json_extract(body, '$.event') = 'mockupify_export_read'
      ORDER BY sequence DESC LIMIT 1
    `);
    const quarantine = verified6240(db);
    const exports = db.prepare('SELECT correlation_id, body FROM mockupify_writer_journal ORDER BY correlation_id').all()
      .flatMap(row => {
        const journal = JSON.parse(row.body as string) as MockupifyJournal;
        if (journal.plan.mode !== 'production') return [];
        const event = exportObservation.get(row.correlation_id!);
        const history = event ? [JSON.parse(event.body as string) as unknown] : [];
        return [{ journal, history }];
      });
    const dispatches: DispatchEvidence[] = [];
    if (tables.has('shopify_sku_dispatches')) {
      for (const row of db.prepare(`
        SELECT d.id, d.product_id, EXISTS (
          SELECT 1 FROM shopify_sku_events e WHERE e.plan_id = d.plan_id
            AND json_extract(e.body, '$.dispatchId') = d.id AND json_extract(e.body, '$.event') = 'readback'
            AND json_extract(e.body, '$.status') IN ('VERIFIED_COMPLETE', 'VERIFIED_REJECTED')
        ) AS settled FROM shopify_sku_dispatches d WHERE d.shop_id = ? AND d.cancelled_before_send = 0 ORDER BY d.id
      `).all(shopId)) {
        dispatches.push({ productId: row.product_id as string, id: row.id as string, kind: 'initial',
          settled: row.settled === 1 || verifiedDispatches.includes(row.id as string) });
      }
    }
    if (tables.has('shopify_recovery_dispatches')) {
      for (const row of db.prepare(`
        SELECT d.operation_id, d.product_id, EXISTS (
          SELECT 1 FROM shopify_recovery_events e WHERE e.operation_id = d.operation_id
            AND json_extract(e.body, '$.event') = 'verified_complete'
        ) AS settled FROM shopify_recovery_dispatches d WHERE d.shop_id = ? ORDER BY d.operation_id
      `).all(shopId)) {
        dispatches.push({ productId: row.product_id as string, id: row.operation_id as string,
          kind: 'recovery', settled: row.settled === 1 });
      }
    }
    const preparations = includePreparationDrafts ? db.prepare(`
      SELECT body FROM mockupify_export_preparations WHERE spreadsheet_id = ? ORDER BY product_sku
    `).all(masterInput.spreadsheetId).map(row => JSON.parse(row.body as string) as MockupifyPreparationRecord) : undefined;
    db.exec('COMMIT');
    if (artwork && pairedPath && pairedIdentity) {
      artwork.exec('COMMIT');
      const after = statSync(pairedPath, { bigint: true });
      if (artwork.prepare('PRAGMA data_version').get()?.data_version !== pairedVersion ||
          after.dev !== pairedIdentity.dev || after.ino !== pairedIdentity.ino) {
        throw new WorkerError('PRODUCTION_REGISTRY_CHANGED', 'Artwork settlement evidence changed during the registry read.');
      }
    }
    return { bindings, exports, dispatches, ...(groups ? { groups } : {}), ...(quarantine ? { quarantine } : {}), ...(historicalEvidence ? { historicalSheetHolds } : {}),
      ...(preparations ? { preparations } : {}) };
  } catch (error) {
    if (error instanceof WorkerError) throw error;
    throw new WorkerError('PRODUCTION_REGISTRY_READ', 'Could not read production evidence from the existing worker database.');
  } finally {
    artwork?.close();
    db?.close();
  }
}

export type ProductionRegistry = ReturnType<typeof readProductionRegistry>;
