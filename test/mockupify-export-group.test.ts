import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Store } from '../src/store.js';
import { masterInput } from '../src/sheets.js';
import { mockupifyCorrelation } from '../src/mockupify-preparation.js';
import { mockupifyDigest, mockupifyInitialSku, sha256 } from '../src/mockupify-writer-model.js';
import type { MockupifyPost, SupervisedMockupifyPlan } from '../src/mockupify-writer-model.js';
import { exportGroupDigest } from '../src/mockupify-export-group-journal.js';
import type { GroupPilot } from '../src/mockupify-export-group-journal.js';
import { MockupifyExportGroupWorker } from '../src/mockupify-export-group.js';
import type { GroupEvidence } from '../src/mockupify-export-group.js';
import type { parseExportDetail } from '../src/mockupify-readonly.js';
import type { ProductRead } from '../src/shopify-readonly.js';
import { pendingIntegrationHeaders } from '../src/pending-integrations.js';
import { FakeMockupify, initialTime, png, prepare, review, shop } from './mockupify-writer-fixture.js';

type Detail = ReturnType<typeof parseExportDetail>;
type Provider = ConstructorParameters<typeof MockupifyExportGroupWorker>[2];
type Writer = Parameters<MockupifyExportGroupWorker['finish']>[2];
type Sheet = Parameters<MockupifyExportGroupWorker['finish']>[3];
const assetHash = sha256(png);
const productIds = ['gid://shopify/Product/8101', 'gid://shopify/Product/8102'];

async function plans() {
  const fixture = new Store(':memory:');
  let base: SupervisedMockupifyPlan;
  try { base = fixture.getMockupifyJournal(await prepare(fixture, new FakeMockupify())).plan; }
  finally { fixture.close(); }
  return [[10681, '320', 'Adult Sweatshirt', '33.99'], [10683, '202LS', 'Adult LongSleeve Shirt', '21.99']].map(
    ([template, suffix, garment, price], index): SupervisedMockupifyPlan => {
      const productSku = `000123-${suffix}`;
      const source = { ...base.source, sourceRow: 31 + index, garment: String(garment), productSku };
      const colorId = 300 + index;
      return { ...base, mode: 'simulate', source, sourceEvidence: mockupifyDigest([masterInput, [source]]),
        correlation: { ...base.correlation, ...mockupifyCorrelation(masterInput.spreadsheetId, productSku),
          spreadsheetId: masterInput.spreadsheetId, sourceRow: source.sourceRow, productSku,
          mockupifyTemplateId: Number(template), mockupifyColorIds: [colorId] },
        artwork: { ...base.artwork, originalSha256: assetHash, preparedSha256: assetHash },
        catalogColors: [{ id: colorId, name: 'Black', sizes: ['M'], price: String(price) }],
        productionRow: { continuousCreation: true, phaseCPlanDigest: 'phase-c-fixture', artworkApprovalDigest: 'artwork-fixture',
          exportEvidenceDigest: 'export-fixture', preparationEvidenceDigest: 'preparation-fixture', variation: 'Adult', mockupAsset: {
            status: 'MOCKUP_ASSET_METHOD_APPROVED', policy: 'mockup-only-resize-palette-v1', mockupSha256: assetHash,
            productionSha256: assetHash, driveFileId: 'fixture-drive-png', variation: 'Adult', width: 1, height: 1, bytes: png.length,
          } },
        review: { ...review, publicationSafety: { evidence: 'fixture publication interval', minimumMinutes: 60,
          startsAt: initialTime - 60_000, endsAt: initialTime + 24 * 3600_000 },
        product: { ...review.product, title: `Fixture ${garment}`, variants: [{ options: { Color: 'Black', Size: 'M' }, price: String(price) }] } },
      };
    });
}

async function fixture(path = ':memory:') {
  const targetPlans = await plans();
  let store = new Store(path);
  let journal = store.openMockupifyExportGroups('simulate');
  const pilot: GroupPilot = { enabled: true, mode: 'simulate', manifestDigest: exportGroupDigest(targetPlans),
    targets: targetPlans.map(p => ({ productSku: p.correlation.productSku, templateId: p.correlation.mockupifyTemplateId })),
    expiresAt: initialTime + 24 * 3600_000 };
  let now = initialTime;
  let batch: Awaited<ReturnType<Provider['listBatches']>>[number] | undefined;
  let design: Awaited<ReturnType<Provider['listDesigns']>>[number] | undefined;
  let detail: Detail | undefined;
  let responseLost = false;
  const posts: MockupifyPost[] = [];
  const catalog = targetPlans.map(plan => ({ id: plan.correlation.mockupifyTemplateId, title: plan.source.garment!,
    type: 'fixture', library: false, colors: structuredClone(plan.catalogColors) }));
  const provider: Provider = { mode: 'simulate',
    listBatches: async () => batch ? [structuredClone(batch)] : [],
    listDesigns: async () => design ? [structuredClone(design)] : [],
    listProducts: async () => structuredClone(catalog),
    listExports: async () => detail ? [structuredClone(detail)] : [],
    getExport: async id => { assert.equal(id, detail?.id); return structuredClone(detail!); },
    send: async (req, bytes) => {
      posts.push(req);
      if (req.operation === 'create_batch') {
        batch = { id: 71, name: req.json.name, designsCount: 0 };
        return batch.id;
      }
      if (req.operation === 'upload_design') {
        assert.deepEqual(bytes, png);
        batch!.designsCount = 1;
        design = { id: 72, title: req.fields.title, batchId: req.fields.batch, batchName: batch!.name,
          designReference: req.fields.design_id, created: new Date(now).toISOString() };
        return design.id;
      }
      assert.equal(req.json.batch, 71);
      assert.deepEqual([...req.json.colors].sort(), [300, 301]);
      detail = { id: 301, batch: { ...batch! }, created: new Date(now).toISOString(), status: 'exporting', images: { done: 0, total: 2 },
        products: targetPlans.map((p, index) => ({ design: { id: 72, title: design!.title, designReference: design!.designReference },
          product: { id: p.correlation.mockupifyTemplateId, title: p.source.garment! }, colorIds: p.correlation.mockupifyColorIds,
          status: 'pending', shopifyProductId: String(8101 + index), shopifyProductGid: productIds[index]! })), errors: [] };
      if (responseLost) throw Error('lost acknowledgement');
      return detail.id;
    } };
  const product = targetPlans.map((p, index): ProductRead => ({ id: productIds[index]!, title: p.review.product.title!,
    tags: [...p.review.product.tags], vendor: p.review.product.vendor, descriptionHtml: p.review.product.descriptionHtml!,
    status: 'ACTIVE', publishedAt: null, hasSalesChannelPublication: false, handle: `fixture-${index}`, productType: 'fixture',
    createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(),
    options: [{ id: 'color', name: 'Color', position: 1, values: ['Black'] }, { id: 'size', name: 'Size', position: 2, values: ['M'] }],
    variants: [{ id: `gid://shopify/ProductVariant/${9101 + index}`, sku: mockupifyInitialSku(72, 'Black', 'M'),
      price: p.review.product.variants![0]!.price!, selectedOptions: [{ name: 'Color', value: 'Black' }, { name: 'Size', value: 'M' }] }] }));
  const sources = targetPlans.map(p => structuredClone(p.source));
  const evidence: GroupEvidence = { shopId: shop.id, readSource: async () => structuredClone(sources),
    readProduct: async gid => structuredClone(product.find(p => p.id === gid)!), verifyPreflight: async () => {},
    verifyArtwork: async () => {}, assertSkuOwners: async (gid, expected) => {
      for (const p of product.filter(other => other.id !== gid)) assert.ok(p.variants.every(v => !expected.has(v.sku ?? '')));
    } };
  const backlog: unknown[][] = [[...pendingIntegrationHeaders]];
  const writes: string[] = [];
  let loseSkuResponse = false;
  let rejectSourceWrite = false;
  const writer: Writer = { mode: 'simulate', removeAdjustTag: async gid => {
    product.find(p => p.id === gid)!.tags = ['test', 'audit'];
  }, updateSkus: async request => {
    const { productId, variants } = request.variables;
    const p = product.find(item => item.id === productId)!;
    for (const v of variants) p.variants.find(item => item.id === v.id)!.sku = v.inventoryItem.sku;
    writes.push(productId);
    if (loseSkuResponse) throw Error('lost SKU response');
  } };
  const sheet: Sheet = { mode: 'simulate', ensureBacklog: async () => {}, readBacklog: async () => structuredClone(backlog),
    insertBacklog: async (_key, row) => { backlog.push([...row]); },
    updateBacklog: async (row, cells) => { for (const cell of cells) backlog[row - 1]![cell.column] = cell.value; },
    get: async range => {
      if (range.endsWith('!1:1')) return [['Product SKU', 'Artwork SKU', 'Tees-4 Completed', 'TeeInBlue Completed?']];
      const row = sources.find(item => range.endsWith(`!${item.sourceRow}:${item.sourceRow}`))!;
      return [[row.productSku, row.artworkSku, row.completion ?? '', 'Pending']];
    }, putCells: async cells => {
      if (rejectSourceWrite) throw Error('fixture source sheet outage');
      for (const cell of cells) {
        const source = sources.find(row => cell.range.endsWith(`!C${row.sourceRow}`));
        assert.ok(source); source.completion = cell.value;
      }
    } };
  const makeWorker = () => new MockupifyExportGroupWorker(journal, pilot, provider, evidence, () => now);
  let worker = makeWorker();
  return { plans: targetPlans, get worker() { return worker; }, get store() { return store; }, get journal() { return journal; },
    get detail() { return detail!; }, pilot, provider, products: product, catalog, sources, backlog, posts, writes, writer, sheet,
    setNow(value: number) { now = value; }, loseExport() { responseLost = true; }, loseSku() { loseSkuResponse = true; },
    setSourceWriteBlocked(value: boolean) { rejectSourceWrite = value; },
    restart() { store.close(); store = new Store(path, { existing: true }); journal = store.openMockupifyExportGroups('simulate'); worker = makeWorker(); },
    async stage() { const id = worker.register(targetPlans).id; await worker.advance(id); await worker.advance(id, png); return id; },
    finishProvider(failIndex?: number) {
      detail!.status = 'finished';
      detail!.products.forEach((row, index) => { row.status = index === failIndex ? 'failed' : 'created'; });
      if (failIndex !== undefined) detail!.errors = [{ designId: 72, productId: detail!.products[failIndex]!.product.id, at: detail!.created }];
    } };
}

test('one shared export produces distinct products, prices, SKUs and independent Sheets records', async t => {
  const f = await fixture(); t.after(() => f.store.close());
  const id = await f.stage();
  assert.equal((await f.worker.advance(id)).exportId, 301);
  f.finishProvider();
  await f.worker.observe(id);
  for (const plan of f.plans) await f.worker.finish(id, plan.correlation.productSku, f.writer, f.sheet);
  assert.equal(f.posts.length, 3);
  assert.deepEqual(f.writes, productIds);
  assert.deepEqual(f.products.map(p => [p.variants[0]!.sku, p.variants[0]!.price]), [['000123-320-Black-M','33.99'],['000123-202LS-Black-M','21.99']]);
  assert.deepEqual(f.sources.map(source => source.completion), ['Yes', 'Yes']);
  assert.deepEqual(f.backlog.slice(1).map(row => row.slice(5, 11)), productIds.map(id =>
    [id, `https://${shop.domain}/admin/products/${id.split('/').at(-1)}`, 'Yes', new Date(initialTime).toISOString(), 'Pending', 'Pending']));
  assert.equal(f.journal.read(id).children.filter(c => c.journal.trackedCompletion?.completedAt !== undefined).length, 2);
  await f.worker.finish(id, f.plans[0]!.correlation.productSku, f.writer, f.sheet);
  assert.equal(f.writes.length, 2);
});

test('partial success preserves the successful product and reserves the failed product GID', async t => {
  const f = await fixture(); t.after(() => f.store.close());
  const id = await f.stage(); await f.worker.advance(id); f.finishProvider(1); await f.worker.observe(id);
  await f.worker.finish(id, f.plans[0]!.correlation.productSku, f.writer, f.sheet);
  await assert.rejects(f.worker.finish(id, f.plans[1]!.correlation.productSku, f.writer, f.sheet), { code: 'EXPORT_GROUP_CHILD_UNVERIFIED' });
  await f.worker.advance(id);
  assert.equal(f.posts.filter(p => p.operation === 'start_export').length, 1);
  assert.equal(f.sources[1]!.completion, null);
  assert.equal(f.backlog.length, 2);
  assert.equal(f.journal.read(id).children.find(c => c.issue)?.journal.shopifyProductGid, productIds[1]);
});

test('restart recovers a lost export acknowledgement without sending another export', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'tees4-group-'));
  const f = await fixture(join(directory, 'fixture.sqlite'));
  t.after(() => { f.store.close(); rmSync(directory, { recursive: true, force: true }); });
  const id = await f.stage(); f.loseExport();
  await assert.rejects(f.worker.advance(id), { code: 'EXPORT_GROUP_UNCERTAIN' });
  f.restart();
  const recovered = await f.worker.advance(id);
  assert.equal(recovered.exportId, 301);
  assert.equal(recovered.claims.start_export?.state, 'recovered');
  f.finishProvider(); await f.worker.advance(id);
  f.loseSku();
  await assert.rejects(f.worker.finish(id, f.plans[0]!.correlation.productSku, f.writer, f.sheet), /lost SKU response/);
  f.restart();
  await f.worker.finish(id, f.plans[0]!.correlation.productSku, f.writer, f.sheet);
  assert.deepEqual(f.writes, [productIds[0]]);
  assert.equal(f.posts.filter(p => p.operation === 'start_export').length, 1);
  assert.equal(f.sources[0]!.completion, 'Yes');
});

test('ambiguous recovery and mismatched provider products hold without another POST', async t => {
  const f = await fixture(); t.after(() => f.store.close());
  const id = await f.stage(); f.loseExport();
  await assert.rejects(f.worker.advance(id), { code: 'EXPORT_GROUP_UNCERTAIN' });
  const list = f.provider.listExports;
  f.provider.listExports = async () => { const actual = (await list())[0]!; return [actual, { ...actual, id: 302 }]; };
  await assert.rejects(f.worker.advance(id), { code: 'EXPORT_GROUP_UNCERTAIN' });
  f.provider.listExports = list;
  await f.worker.advance(id);
  f.finishProvider(); f.detail.products[1]!.shopifyProductGid = productIds[0]!; f.detail.products[1]!.shopifyProductId = '8101';
  await assert.rejects(f.worker.observe(id), { code: 'EXPORT_GROUP_LINKAGE' });
  assert.equal(f.posts.filter(p => p.operation === 'start_export').length, 1);
  assert.equal(f.backlog.length, 1);
});

test('a crash before acknowledgement commit leaves a dispatching claim for read-only recovery', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'tees4-group-dispatch-'));
  const f = await fixture(join(directory, 'fixture.sqlite'));
  t.after(() => { f.store.close(); rmSync(directory, { recursive: true, force: true }); });
  const id = await f.stage();
  const save = f.journal.updateGroup.bind(f.journal);
  f.journal.updateGroup = (group, event) => {
    if (group.exportId === 301) throw Error('interrupted before acknowledgement commit');
    return save(group, event);
  };
  await assert.rejects(f.worker.advance(id), /interrupted before acknowledgement commit/);
  assert.equal(f.journal.read(id).group.claims.start_export?.state, 'dispatching');
  f.restart();
  assert.equal((await f.worker.advance(id)).claims.start_export?.state, 'recovered');
  assert.equal(f.posts.filter(p => p.operation === 'start_export').length, 1);
});

test('wrong retail price holds only the affected garment', async t => {
  const f = await fixture(); t.after(() => f.store.close());
  const id = await f.stage(); await f.worker.advance(id); f.finishProvider(); await f.worker.observe(id);
  f.products[1]!.variants[0]!.price = '33.99';
  await assert.rejects(f.worker.finish(id, f.plans[1]!.correlation.productSku, f.writer, f.sheet), { code: 'EXPORT_GROUP_SHOPIFY_MISMATCH' });
  await f.worker.finish(id, f.plans[0]!.correlation.productSku, f.writer, f.sheet);
  assert.deepEqual(f.writes, [productIds[0]]);
  assert.equal(f.sources[1]!.completion, null);
});

test('catalog drift blocks the shared export before the durable write claim', async t => {
  const f = await fixture(); t.after(() => f.store.close());
  const id = await f.stage();
  f.catalog[1]!.colors[0]!.price = '23.99';
  await assert.rejects(f.worker.advance(id), { code: 'EXPORT_GROUP_CATALOG_CHANGED' });
  assert.equal(f.journal.read(id).group.claims.start_export, undefined);
  assert.equal(f.posts.length, 2);
});

test('retrying one failed Master Input write preserves tracking and the other garment', async t => {
  const f = await fixture(); t.after(() => f.store.close());
  const id = await f.stage(); await f.worker.advance(id); f.finishProvider(); await f.worker.observe(id);
  f.setSourceWriteBlocked(true);
  await assert.rejects(f.worker.finish(id, f.plans[0]!.correlation.productSku, f.writer, f.sheet));
  assert.equal(f.backlog.length, 2);
  assert.ok(f.sources.every(row => row.completion === null));
  f.setSourceWriteBlocked(false);
  await f.worker.finish(id, f.plans[0]!.correlation.productSku, f.writer, f.sheet);
  assert.equal(f.backlog.length, 2);
  assert.equal(f.sources[0]!.completion, 'Yes');
  assert.equal(f.sources[1]!.completion, null);
  assert.deepEqual(f.writes, [productIds[0]]);
});

test('default-off pilot and protected windows block claims before any provider write', async t => {
  const f = await fixture(); t.after(() => f.store.close());
  const invalid = new MockupifyExportGroupWorker(f.journal, { ...f.pilot, targets: f.pilot.targets.slice(0, 1) }, f.provider, {} as GroupEvidence);
  assert.throws(() => invalid.register(f.plans), { code: 'EXPORT_GROUP_PILOT_REQUIRED' });
  const id = await f.stage();
  f.setNow(Date.parse('2026-01-02T15:15:00-06:00'));
  await assert.rejects(f.worker.advance(id), { code: 'EXPORT_SAFETY_MARGIN' });
  for (const time of ['2026-01-02T16:15:00-06:00', '2026-01-02T21:59:59-06:00']) {
    f.setNow(Date.parse(time)); await assert.rejects(f.worker.advance(id), { code: 'MOCKUPIFY_WINDOW' });
  }
  assert.equal(f.posts.length, 2);
  assert.equal(f.journal.read(id).group.claims.start_export, undefined);
  f.setNow(Date.parse('2026-01-02T22:00:00-06:00'));
  assert.equal((await f.worker.advance(id)).exportId, 301);
});

test('explicit additive migration preserves legacy history and blocks duplicate reservations in both directions', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'tees4-group-migration-'));
  const path = join(directory, 'fixture.sqlite');
  let openStore: Store | undefined;
  t.after(() => { openStore?.close(); rmSync(directory, { recursive: true, force: true }); });
  const baseline = new Store(path);
  const legacy = await prepare(baseline, new FakeMockupify());
  const legacyBefore = baseline.inspectMockupifyJournal(legacy);
  baseline.close();
  const inspect = new DatabaseSync(path, { readOnly: true });
  const before = inspect.prepare("SELECT sql FROM sqlite_schema WHERE name='mockupify_writer_journal'").get();
  assert.equal(inspect.prepare("SELECT sql FROM sqlite_schema WHERE name='mockupify_export_groups'").get(), undefined);
  inspect.close();
  const f = await fixture(path); openStore = f.store;
  assert.deepEqual(f.store.inspectMockupifyJournal(legacy), legacyBefore);
  const readback = new DatabaseSync(path, { readOnly: true });
  assert.deepEqual(readback.prepare("SELECT sql FROM sqlite_schema WHERE name='mockupify_writer_journal'").get(), before);
  readback.close();
  f.store.registerMockupifyPlan(f.plans[0]!);
  assert.throws(() => f.worker.register(f.plans), /Existing production record owns this assignment/);
  const fresh = await fixture(); t.after(() => fresh.store.close());
  fresh.worker.register(fresh.plans);
  assert.throws(() => fresh.store.registerMockupifyPlan(fresh.plans[0]!), /Mockupify export group owns this assignment/);
});
