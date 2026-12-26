import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const schema = {
  worker: `
    CREATE TABLE jobs(claim_token TEXT, lease_until INTEGER);
    CREATE TABLE mockupify_writer_journal(product_sku TEXT, body TEXT);
    CREATE TABLE production_pipeline_control(id INTEGER, token TEXT, paused INTEGER);
    INSERT INTO production_pipeline_control VALUES (1,NULL,0);
    CREATE TABLE production_pipeline_rows(product_sku TEXT, body TEXT);
    CREATE TABLE shopify_sku_dispatches(id TEXT, plan_id TEXT, cancelled_before_send INTEGER);
    CREATE TABLE shopify_sku_events(plan_id TEXT, body TEXT);
    CREATE TABLE shopify_recovery_dispatches(operation_id TEXT);
    CREATE TABLE shopify_recovery_events(operation_id TEXT, body TEXT);
  `,
  workerQueue: `
    PRAGMA application_id = 1413829428; PRAGMA user_version = 3;
    CREATE TABLE production_scan(run INTEGER, status TEXT);
    CREATE TABLE production_discovery_owner(run INTEGER);
    CREATE TABLE production_queue(id INTEGER);
  `,
  artworkJournal: `
    CREATE TABLE artwork_upload_claims(destination_key TEXT, operation_id TEXT, reserved_id TEXT, verified_id TEXT, attempts INTEGER);
    CREATE TABLE artwork_runs(id INTEGER);
    CREATE TABLE artwork_workbook_owners(owner TEXT);
    CREATE TABLE artwork_workbook_uploads(owner TEXT, destination_key TEXT, operation_id TEXT, reserved_id TEXT);
    INSERT INTO artwork_workbook_owners VALUES ('historical owner');
    INSERT INTO artwork_upload_claims VALUES ('old artwork','attempt','existing ID','existing ID',1);
    INSERT INTO artwork_workbook_uploads VALUES ('historical owner','old artwork','attempt','existing ID');
  `,
  sheetCheckpoint: 'PRAGMA application_id = 0x54345143; PRAGMA user_version = 1; CREATE TABLE checkpoint(body TEXT);',
  shopifyIdentity: `
    PRAGMA application_id = 0x54344349; PRAGMA user_version = 1;
    CREATE TABLE identity_snapshot(product_count INTEGER);
    CREATE TABLE identity_products(id INTEGER);
    CREATE TABLE identity_keys(key TEXT);
  `,
};

export function createDatabaseFixtures(directory) {
  const files = {};
  for (const [role, definition] of Object.entries(schema)) {
    files[role] = join(directory, role + '.sqlite');
    const db = new DatabaseSync(files[role]);
    try { db.exec(definition); }
    finally { db.close(); }
  }
  return files;
}
