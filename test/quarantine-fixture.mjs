// Preload only in the isolated Node test child. Production accepts no fixture overrides.
import { registerHooks } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import { quarantine6240 as q } from '../src/quarantine-6240.mjs';
import { settlementDigest as hash } from '../src/pr35-legacy-artwork-settlement.mjs';

const shop = 'gid://shopify/Shop/7';
const variants = Object.fromEntries(Array.from({ length: 18 }, (_, i) => ['variant-' + i, 'synthetic-' + i]));
const journal = {
  plan: { mode: 'production', review: { shop: { id: shop } }, source: { artworkSku: 'fixture' },
    correlation: { correlationId: q.correlation, productSku: q.sku, spreadsheetId: q.workbook, sourceRow: q.row } },
  batchId: q.batch, designId: q.design, exportId: null, exportTerminal: false, exportStatus: 'held',
  shopifyProductGid: q.product, externalShopifyReadback: { variants, unavailableExport: q.unavailableExport },
  claims: { start_export: { state: 'uncertain', requestDigest: q.request, request: { operation: 'start_export' } } },
  trackedCompletion: { completedAt: 1 },
};
const events = [{ seq: 804, event: 'claim' }, { seq: 805, event: 'uncertain' },
  { seq: 819, event: 'pending' }, { seq: 820, event: 'master' }];
registerHooks({ load(url, context, next) {
  const result = next(url, context);
  if (url !== new URL('../dist/src/quarantine-6240.mjs', import.meta.url).href) return result;
  return { ...result, source: result.source.toString().replace(q.shop, shop)
    .replace(q.journal, hash(journal)).replace(q.events, hash(events)).replace(q.variants, hash(variants))
    .replace("'72f79f8ad06ed3f8e7fc0ca0e2318633b0b9f031cbc863948d413d1565a65af1'", 'globalThis.fixturePolicy') };
} });
const { verified6240 } = await import('../dist/src/quarantine-6240.mjs');
globalThis.seedHistoricalFixture = (path, policy) => {
  globalThis.fixturePolicy = policy;
  using db = new DatabaseSync(path);
  db.prepare('INSERT INTO mockupify_writer_journal VALUES (?,?,?,?,NULL,?)')
    .run(q.correlation, q.sku, q.batch, q.design, JSON.stringify(journal));
  for (const { seq, ...event } of events) db.prepare('INSERT INTO mockupify_writer_events VALUES (?,?,?)')
    .run(seq, q.correlation, JSON.stringify(event));
  const update = db.prepare('UPDATE mockupify_writer_journal SET body=?');
  for (const mutate of [
    j => j.plan.correlation.productSku += 'x', j => j.plan.correlation.correlationId += 'x',
    j => j.plan.correlation.sourceRow++, j => j.batchId++, j => j.designId++,
    j => j.externalShopifyReadback.unavailableExport++, j => j.exportId = q.unavailableExport,
    j => j.claims.start_export.request.operation = 'upload_design', j => j.claims.start_export.state = 'recovered',
    j => j.claims.start_export.requestDigest += 'x', j => j.shopifyProductGid += '1',
    j => delete j.externalShopifyReadback.variants['variant-1'], j => delete j.trackedCompletion,
  ]) {
    const changed = structuredClone(journal);
    mutate(changed);
    update.run(JSON.stringify(changed));
    assert.throws(() => verified6240(db), /IDENTITY_CHANGED/);
  }
  update.run(JSON.stringify(journal));
  db.exec('SAVEPOINT drift; DELETE FROM mockupify_writer_events WHERE sequence=820');
  assert.throws(() => verified6240(db), /HISTORY_CHANGED/);
  db.exec('ROLLBACK TO drift; RELEASE drift');
  assert.equal(verified6240(db).correlation, q.correlation);
};
