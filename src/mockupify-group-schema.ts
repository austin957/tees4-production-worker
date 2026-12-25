import { masterInput } from './sheets.js';

const claimsSchema = `
CREATE TABLE IF NOT EXISTS mockupify_export_groups (
  id TEXT PRIMARY KEY,
  batch_id INTEGER UNIQUE,
  design_id INTEGER UNIQUE,
  export_id INTEGER UNIQUE,
  revision INTEGER NOT NULL,
  body TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS mockupify_export_group_children (
  group_id TEXT NOT NULL REFERENCES mockupify_export_groups(id),
  product_sku TEXT PRIMARY KEY,
  source_row INTEGER NOT NULL UNIQUE,
  template_id INTEGER NOT NULL,
  shopify_gid TEXT UNIQUE,
  revision INTEGER NOT NULL,
  body TEXT NOT NULL,
  UNIQUE(group_id, template_id)
) STRICT;
CREATE TABLE IF NOT EXISTS mockupify_export_group_events (
  sequence INTEGER PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES mockupify_export_groups(id),
  product_sku TEXT,
  body TEXT NOT NULL
) STRICT;
`;

const legacySkuTables = ['mockupify_writer_journal', 'mockupify_export_preparations', 'mockupify_export_reservations', 'product_bindings'];
const rowMatch = `json_extract(body, '$.plan.correlation.spreadsheetId') = '${masterInput.spreadsheetId}' AND
            json_extract(body, '$.plan.correlation.sourceRow') = NEW.source_row`;
const legacyGid = `json_extract(body, '$.shopifyProductGid') = NEW.shopify_gid OR
    EXISTS (SELECT 1 FROM json_each(body, '$.observedProductGids') WHERE value = NEW.shopify_gid)`;

function guards(): string {
  const sql: string[] = [];
  for (const event of ['INSERT', 'UPDATE']) {
    const prior = event === 'INSERT' ? '' : "AND json_type(OLD.body, '$.claims.' || c.key) IS NULL";
    sql.push(`CREATE TRIGGER IF NOT EXISTS export_group_single_dispatch_${event.toLowerCase()} BEFORE ${event} ON mockupify_writer_journal
      WHEN EXISTS (SELECT 1 FROM json_each(NEW.body, '$.claims') c WHERE 1=1 ${prior})
        AND EXISTS (SELECT 1 FROM mockupify_export_group_children
          WHERE json_extract(body, '$.journal.trackedCompletion.completedAt') IS NULL)
      BEGIN SELECT RAISE(ABORT, 'A grouped Mockupify export requires reconciliation'); END;`);
    const suffix = event.toLowerCase();
    for (const table of legacySkuTables) {
      const extra = table === 'mockupify_writer_journal' ? ` OR source_row = json_extract(NEW.body, '$.plan.correlation.sourceRow')
        OR shopify_gid = json_extract(NEW.body, '$.shopifyProductGid')
        OR shopify_gid IN (SELECT value FROM json_each(NEW.body, '$.observedProductGids'))` :
        table === 'mockupify_export_preparations' ? ` OR (NEW.spreadsheet_id = '${masterInput.spreadsheetId}'
          AND source_row = json_extract(NEW.body, '$.sourceRow'))` :
        table === 'product_bindings' ? ' OR source_row = NEW.row_number OR shopify_gid = NEW.product_id' : '';
      sql.push(`CREATE TRIGGER IF NOT EXISTS export_group_${table}_${suffix} BEFORE ${event} ON ${table}
        WHEN EXISTS (SELECT 1 FROM mockupify_export_group_children WHERE product_sku = NEW.product_sku${extra})
        BEGIN SELECT RAISE(ABORT, 'Mockupify export group owns this assignment'); END;`);
    }
    sql.push(`CREATE TRIGGER IF NOT EXISTS export_group_child_${suffix} BEFORE ${event} ON mockupify_export_group_children
      WHEN ${legacySkuTables.map(table => `EXISTS (SELECT 1 FROM ${table} WHERE product_sku = NEW.product_sku${
        table === 'mockupify_writer_journal' ? ` OR (${rowMatch}) OR (${legacyGid})` :
        table === 'mockupify_export_preparations' ? ` OR (spreadsheet_id = '${masterInput.spreadsheetId}'
          AND json_extract(body, '$.sourceRow') = NEW.source_row)` :
        table === 'product_bindings' ? ' OR row_number = NEW.source_row OR product_id = NEW.shopify_gid' : ''})`).join(' OR ')}
      BEGIN SELECT RAISE(ABORT, 'Existing production record owns this assignment'); END;`);
    for (const [table, other] of [['mockupify_writer_journal', 'mockupify_export_groups'],
      ['mockupify_export_groups', 'mockupify_writer_journal']]) {
      sql.push(`CREATE TRIGGER IF NOT EXISTS export_group_ids_${table}_${suffix} BEFORE ${event} ON ${table}
        WHEN EXISTS (SELECT 1 FROM ${other} WHERE batch_id = NEW.batch_id OR design_id = NEW.design_id OR export_id = NEW.export_id)
        BEGIN SELECT RAISE(ABORT, 'Mockupify provider identity is already reserved'); END;`);
    }
  }
  return sql.join('\n');
}

export function exportGroupSchema() {
  return claimsSchema + guards();
}
