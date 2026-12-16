import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import type { MockupifyPreparationRecord } from './mockupify-preparation.js';
import type { MockupifyJournal } from './mockupify-writer-model.js';
import { WorkerError } from './model.js';
import type { ProductBinding } from './product-bindings.js';
import { masterInput } from './sheets.js';
import { legacySettlementShopId, legacySettlementTarget, legacyTerminalAcknowledgment } from './shopify-sku-journal.js';

export type DispatchEvidence = {
  productId: string;
  id: string;
  kind: 'initial' | 'recovery';
  settled: boolean;
  /** Operations may be terminal while their historical product workflow stays held. */
  terminalAcknowledged?: true;
};

// This connection only inventories existing evidence. It never initializes or migrates the worker DB.
export function readProductionRegistry(path: string, shopId: string, includePreparationDrafts = false) {
  const url = pathToFileURL(path);
  url.searchParams.set('mode', 'ro');
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(url, { readOnly: true, timeout: 5000 });
    db.exec('BEGIN');
    const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map(row => row.name));
    if (!tables.has('product_bindings') || !tables.has('mockupify_writer_journal')) {
      throw new WorkerError('PRODUCTION_REGISTRY_SCHEMA', 'Use an existing worker database with the binding and Mockupify registries.');
    }
    const bindings = db.prepare('SELECT body FROM product_bindings ORDER BY id').all()
      .map(row => JSON.parse(row.body as string) as ProductBinding);
    const exportObservation = db.prepare(`
      SELECT body FROM mockupify_writer_events
      WHERE correlation_id = ? AND json_extract(body, '$.event') = 'mockupify_export_read'
      ORDER BY sequence DESC LIMIT 1
    `);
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
        SELECT d.id, d.plan_id, d.product_id, EXISTS (
          SELECT 1 FROM shopify_sku_events e WHERE e.plan_id = d.plan_id
            AND json_extract(e.body, '$.dispatchId') = d.id AND json_extract(e.body, '$.event') = 'readback'
            AND json_extract(e.body, '$.status') IN ('VERIFIED_COMPLETE', 'VERIFIED_REJECTED')
        ) AS settled, (
          SELECT CASE WHEN COUNT(*) = 1 THEN MAX(json_extract(e.body, '$.exportId')) END
          FROM shopify_sku_events e WHERE e.plan_id = d.plan_id
            AND json_extract(e.body, '$.event') = ? AND json_extract(e.body, '$.dispatchId') = d.id
            AND json_extract(e.body, '$.productGid') = d.product_id
        ) AS terminal_export_id
        FROM shopify_sku_dispatches d WHERE d.shop_id = ? AND d.cancelled_before_send = 0 ORDER BY d.id
      `).all(legacyTerminalAcknowledgment, shopId)) {
        const target = legacySettlementTarget(row.id as string);
        const terminalAcknowledged = shopId === legacySettlementShopId && target?.planId === row.plan_id &&
          target?.productGid === row.product_id && target?.exportId === row.terminal_export_id;
        dispatches.push({ productId: row.product_id as string, id: row.id as string, kind: 'initial', settled: row.settled === 1,
          ...(terminalAcknowledged ? { terminalAcknowledged: true as const } : {}) });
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
    return { bindings, exports, dispatches, ...(preparations ? { preparations } : {}) };
  } catch (error) {
    if (error instanceof WorkerError) throw error;
    throw new WorkerError('PRODUCTION_REGISTRY_READ', 'Could not read production evidence from the existing worker database.');
  } finally {
    db?.close();
  }
}

export type ProductionRegistry = ReturnType<typeof readProductionRegistry>;
