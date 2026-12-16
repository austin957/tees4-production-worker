import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Store } from '../src/store.js';
import { masterInput } from '../src/sheets.js';
import { mockupifyCorrelation } from '../src/mockupify-preparation.js';
import { mockupifyDigest, mockupifyInitialSku, sha256 } from '../src/mockupify-writer-model.js';
import type { MockupifyPost, SupervisedMockupifyPlan } from '../src/mockupify-writer-model.js';
import { exportGroupDigest, exportGroupIdentity } from '../src/mockupify-export-group-journal.js';
import type { GroupPilot } from '../src/mockupify-export-group-journal.js';
import { mockupifyGroupProvider } from '../src/mockupify-export-group-provider.js';
import { openLiveMockupifyGroup, verifyGroupPublication, verifyGroupSibling } from '../src/mockupify-export-group-live.js';
import { groupedTemporarySkuOverlap, MockupifyExportGroupWorker } from '../src/mockupify-export-group.js';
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

const sharedSizes = ['Small', 'Medium', 'Large', 'X-Small', 'X-Large', '2X-Large', '3X-Large', '4X-Large'];

async function plans(fullMatrix = false) {
  const fixture = new Store(':memory:');
  let base: SupervisedMockupifyPlan;
  try { base = fixture.getMockupifyJournal(await prepare(fixture, new FakeMockupify())).plan; }
  finally { fixture.close(); }
  return [[10681, '320', 'Adult Sweatshirt', '33.99'], [10683, '202LS', 'Adult LongSleeve Shirt', '21.99']].map(
    ([template, suffix, garment, price], index): SupervisedMockupifyPlan => {
      const productSku = `000123-${suffix}`;
      const source = { ...base.source, sourceRow: 31 + index, garment: String(garment), productSku };
      const names = fullMatrix ? ['White', 'Black', 'Heather Charcoal', 'Heather Grey', ...(index ? ['Vintage White'] : [])] : ['Black'];
      const catalogColors = names.map((name, colorIndex) => ({ id: 300 + index + colorIndex * 2, name,
        sizes: fullMatrix ? [...sharedSizes, ...(index ? [] : ['5X-Large'])] : ['M'], price: String(price) }));
      return { ...base, mode: 'simulate', source, sourceEvidence: mockupifyDigest([masterInput, [source]]),
        correlation: { ...base.correlation, ...mockupifyCorrelation(masterInput.spreadsheetId, productSku),
          spreadsheetId: masterInput.spreadsheetId, sourceRow: source.sourceRow, productSku,
          mockupifyTemplateId: Number(template), mockupifyColorIds: catalogColors.map(color => color.id) },
        artwork: { ...base.artwork, originalSha256: assetHash, preparedSha256: assetHash },
        catalogColors,
        productionRow: { continuousCreation: true, phaseCPlanDigest: 'phase-c-fixture', artworkApprovalDigest: 'artwork-fixture',
          exportEvidenceDigest: 'export-fixture', preparationEvidenceDigest: 'preparation-fixture', variation: 'Adult', mockupAsset: {
            status: 'MOCKUP_ASSET_METHOD_APPROVED', policy: 'mockup-only-resize-palette-v1', mockupSha256: assetHash,
            productionSha256: assetHash, driveFileId: 'fixture-drive-png', variation: 'Adult', width: 1, height: 1, bytes: png.length,
          } },
        review: { ...review, publicationSafety: { evidence: 'fixture publication interval', minimumMinutes: 60,
          startsAt: initialTime - 60_000, endsAt: initialTime + 24 * 3600_000 },
        product: { ...review.product, title: `Fixture ${garment}`, variants: catalogColors.flatMap(color => color.sizes.map(size => ({ options: { Color: color.name, Size: size }, price: color.price }))) } },
      };
    });
}

async function fixture(path = ':memory:', liveDirectory?: string, fullMatrix = false) {
  const targetPlans = await plans(fullMatrix);
  const mode = liveDirectory ? 'production' : 'simulate';
  for (const plan of targetPlans) plan.mode = mode;
  let store = new Store(path);
  if (liveDirectory) {
    await store.verifyMockupifyDurability(liveDirectory);
    await store.migrateMockupifyExportGroups(liveDirectory, () => {});
    await store.verifyMockupifyDurability(liveDirectory);
  }
  let journal = store.openMockupifyExportGroups(mode);
  const pilot: GroupPilot = { enabled: true, mode,
    ...(liveDirectory ? { approval: { by: 'Fixture', evidence: 'Synthetic provider integration' },
      reviewedSiblingDigest: mockupifyDigest([]), temporarySkuEvidence: {
        overlapDigest: groupedTemporarySkuOverlap(targetPlans).digest, reviewedBy: 'Fixture',
        providerEvidence: 'Synthetic provider issued independent GIDs for overlapping temporary SKUs',
      } } : {}), manifestDigest: exportGroupDigest(targetPlans),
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
      assert.deepEqual([...req.json.colors].sort(), targetPlans.flatMap(plan => plan.correlation.mockupifyColorIds).sort());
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
    options: [{ id: 'color', name: 'Color', position: 1, values: p.catalogColors.map(color => color.name) },
      { id: 'size', name: 'Size', position: 2, values: [...new Set(p.catalogColors.flatMap(color => color.sizes))] }],
    variants: p.review.product.variants!.map(({ options, price }, variantIndex) => ({
      id: `gid://shopify/ProductVariant/${9101 + index + variantIndex * 2}`,
      sku: mockupifyInitialSku(72, options.Color!, options.Size!), price: price!,
      selectedOptions: [{ name: 'Color', value: options.Color! }, { name: 'Size', value: options.Size! }],
    })) }));
  const sources = targetPlans.map(p => structuredClone(p.source));
  const owners: string[][] = [];
  const evidence: GroupEvidence = { shopId: shop.id, readSource: async () => structuredClone(sources),
    readProduct: async gid => structuredClone(product.find(p => p.id === gid)!), verifyPreflight: async () => initialTime + 5 * 3600_000,
    verifyArtwork: async () => {}, assertSkuOwners: async (gid, expected) => {
      owners.push([...expected.keys()]);
      for (const p of product.filter(other => other.id !== gid)) assert.ok(p.variants.every(v => !expected.has(v.sku ?? '')));
    } };
  const backlog: unknown[][] = [[...pendingIntegrationHeaders]];
  const writes: string[] = [];
  let loseSkuResponse = false;
  let rejectSourceWrite = false;
  const writer: Writer = { mode, removeAdjustTag: async gid => {
    product.find(p => p.id === gid)!.tags = ['test', 'audit'];
  }, updateSkus: async request => {
    const { productId, variants } = request.variables;
    const p = product.find(item => item.id === productId)!;
    for (const v of variants) p.variants.find(item => item.id === v.id)!.sku = v.inventoryItem.sku;
    writes.push(productId);
    if (loseSkuResponse) throw Error('lost SKU response');
  } };
  const sheet: Sheet = { mode, ensureBacklog: async () => {}, readBacklog: async () => structuredClone(backlog),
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
  const requests: { path: string; method: string; body: unknown }[] = [];
  let badAcknowledgement = false;
  const batchWire = (row: NonNullable<typeof batch>) => ({ id: row.id, name: row.name, designs_count: row.designsCount });
  const designWire = (row: NonNullable<typeof design>) => ({ ...targetPlans[0]!.review.design, id: row.id, title: row.title,
    batch: row.batchId, batch_name: row.batchName, design_id: row.designReference, created: row.created });
  const exportWire = (row: Detail) => ({ id: row.id, batch: row.batch && batchWire(row.batch), product_status: 'active',
    created: row.created, status: row.status, images: row.images,
    products: row.products.map(p => ({ design: { id: p.design.id, title: p.design.title, design_id: p.design.designReference },
      product: p.product, colors: p.colorIds, status: p.status, shopify_product_id: p.shopifyProductId, shopify_product_gid: p.shopifyProductGid })),
    errors: row.errors.map(e => ({ design: e.designId, product: e.productId, at: e.at, message: 'synthetic failure' })) });
  const transport: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin, 'https://mockupify.io');
    assert.equal(init?.redirect, 'error');
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer synthetic-http-key');
    assert.ok(init?.signal);
    const method = init?.method ?? '';
    if (method === 'GET') {
      requests.push({ path: url.pathname, method, body: null });
      const results = url.pathname === '/api/batches/' ? batch ? [batchWire(batch)] : [] :
        url.pathname === '/api/designs/' ? design ? [designWire(design)] : [] :
        url.pathname === '/api/products/' ? catalog : detail ? [exportWire(detail)] : [];
      if (url.pathname === '/api/exports/301/') return Response.json(exportWire(detail!));
      return Response.json({ count: results.length, results, next: null });
    }
    assert.equal(method, 'POST');
    if (url.pathname === '/api/designs/') {
      const form = await new Response(init?.body, { headers: { 'content-type': new Headers(init?.headers).get('content-type')! } }).formData();
      const file = form.get('file') as File;
      const bytes = Buffer.from(await file.arrayBuffer());
      assert.equal(file.name, 'review.png');
      assert.equal(file.type, 'image/png');
      const fields = { ...targetPlans[0]!.review.design, batch: Number(form.get('batch')), design_id: String(form.get('design_id')) };
      for (const [field, value] of Object.entries(fields)) assert.equal(form.get(field), String(value));
      requests.push({ path: url.pathname, method, body: fields });
      await provider.send({ operation: 'upload_design', path: '/api/designs/', fields,
        file: { name: 'review.png', type: 'image/png', sha256: sha256(bytes) } }, bytes, null!);
      return Response.json(designWire(design!), { status: 201 });
    }
    assert.equal(new Headers(init?.headers).get('content-type'), 'application/json');
    const json = JSON.parse(String(init?.body));
    requests.push({ path: url.pathname, method, body: json });
    if (url.pathname === '/api/batches/') {
      await provider.send({ operation: 'create_batch', path: '/api/batches/', json }, undefined, null!);
      return Response.json(batchWire(batch!), { status: 201 });
    }
    assert.equal(url.pathname, '/api/exports/');
    await provider.send({ operation: 'start_export', path: '/api/exports/', json }, undefined, null!);
    if (badAcknowledgement) return Response.json({ ...exportWire(detail!), batch: { ...batchWire(batch!), id: 999 } }, { status: 202 });
    return Response.json(exportWire(detail!), { status: 202 });
  };
  const makeWorker = () => new MockupifyExportGroupWorker(journal, pilot, liveDirectory ?
    mockupifyGroupProvider({ TEES4_MOCKUPIFY_API_KEY: 'synthetic-http-key' }, store, () => now, transport) : provider,
  evidence, () => now);
  let worker = makeWorker();
  return { plans: targetPlans, get worker() { return worker; }, get store() { return store; }, get journal() { return journal; },
    get detail() { return detail!; }, pilot, provider, products: product, catalog, sources, backlog, posts, writes, writer, sheet,
    requests, owners, breakAcknowledgement() { badAcknowledgement = true; },
    setNow(value: number) { now = value; }, loseExport() { responseLost = true; }, loseSku() { loseSkuResponse = true; }, restoreSkuResponse() { loseSkuResponse = false; },
    setSourceWriteBlocked(value: boolean) { rejectSourceWrite = value; },
    restart() { store.close(); store = new Store(path, { existing: true }); journal = store.openMockupifyExportGroups(mode); worker = makeWorker(); },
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

test('live adapter uses authenticated batch, multipart design and one export request through partial completion', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'tees4-live-group-'));
  const f = await fixture(join(directory, 'fixture.sqlite'), directory);
  t.after(() => { f.store.close(); rmSync(directory, { recursive: true, force: true }); });
  const id = await f.stage();
  const exported = await f.worker.advance(id);
  assert.equal(exported.exportId, 301);
  assert.ok(exported.claims.start_export?.budgetSequence);
  assert.equal(exported.claims.start_export?.approval.by, 'Fixture');
  f.finishProvider(1);
  await f.worker.observe(id);
  f.restart();
  await f.worker.finish(id, f.plans[0]!.correlation.productSku, f.writer, f.sheet);
  await assert.rejects(f.worker.finish(id, f.plans[1]!.correlation.productSku, f.writer, f.sheet), { code: 'EXPORT_GROUP_CHILD_UNVERIFIED' });
  await f.worker.advance(id);
  const posts = f.requests.filter(request => request.method === 'POST');
  assert.deepEqual(posts.map(request => request.path), ['/api/batches/', '/api/designs/', '/api/exports/']);
  assert.deepEqual(posts[2]!.body, { batch: 71, colors: [301, 300] });
  assert.ok(f.owners.length > 0);
  assert.ok(f.owners.every(keys => keys.every(key => /000123-320-Black-M/.test(key))));
  assert.equal(f.sources[0]!.completion, 'Yes');
  assert.equal(f.sources[1]!.completion, null);
  assert.deepEqual(f.backlog.slice(1).map(row => [row[1], row[5]]), [['000123-320', productIds[0]]]);
  assert.equal(f.journal.read(id).children.find(child => child.issue)?.journal.shopifyProductGid, productIds[1]);
});

test('malformed live acknowledgement reconciles after restart without another export and completes both sheets', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'tees4-live-recovery-'));
  const f = await fixture(join(directory, 'fixture.sqlite'), directory);
  t.after(() => { f.store.close(); rmSync(directory, { recursive: true, force: true }); });
  const id = await f.stage();
  f.breakAcknowledgement();
  await assert.rejects(f.worker.advance(id), { code: 'EXPORT_GROUP_UNCERTAIN' });
  assert.equal(f.journal.read(id).group.exportId, null);
  assert.ok(f.journal.read(id).group.claims.start_export?.budgetSequence);
  f.restart();
  assert.equal((await f.worker.advance(id)).claims.start_export?.state, 'recovered');
  f.finishProvider();
  await f.worker.observe(id);
  for (const plan of f.plans) await f.worker.finish(id, plan.correlation.productSku, f.writer, f.sheet);
  assert.equal(f.requests.filter(req => req.method === 'POST' && req.path === '/api/exports/').length, 1);
  assert.deepEqual(f.products.map(p => [p.variants[0]!.sku, p.variants[0]!.price]),
    [['000123-320-Black-M', '33.99'], ['000123-202LS-Black-M', '21.99']]);
  assert.deepEqual(f.sources.map(row => row.completion), ['Yes', 'Yes']);
  assert.deepEqual(f.backlog.slice(1).map(row => row[5]), productIds);
});

test('group migration is explicit and additive, invalidates old receipts and renews without touching legacy journals', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'tees4-group-migrate-'));
  const store = new Store(join(directory, 'fixture.sqlite'));
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const legacy = await prepare(store, new FakeMockupify());
  const historical = store.inspectMockupifyJournal(legacy);
  await store.verifyMockupifyDurability(directory);
  assert.throws(() => store.openMockupifyExportGroups('production'), { code: 'EXPORT_GROUP_PILOT_REQUIRED' });
  await assert.rejects(store.migrateMockupifyExportGroups(directory, () => { throw Error('idle guard'); }),
    { code: 'MOCKUPIFY_DURABILITY_VERIFICATION' });
  assert.equal(store.hasVerifiedMockupifyDurability(), true);
  const migration = await store.migrateMockupifyExportGroups(directory, () => {});
  assert.equal(migration.migrated, true);
  assert.equal(createHash('sha256').update(readFileSync(migration.backupPath!)).digest('hex'), migration.backupSha256);
  using before = new DatabaseSync(migration.backupPath!, { readOnly: true });
  assert.equal(before.prepare("SELECT name FROM sqlite_schema WHERE name = 'mockupify_export_groups'").get(), undefined);
  assert.equal(before.prepare('SELECT body FROM mockupify_writer_journal').get()?.body, JSON.stringify(historical.journal));
  assert.throws(() => store.openMockupifyExportGroups('production'), { code: 'EXPORT_GROUP_PILOT_REQUIRED' });
  assert.equal((await store.migrateMockupifyExportGroups(directory, () => {})).migrated, false);
  await store.verifyMockupifyDurability(directory);
  assert.equal(store.openMockupifyExportGroups('production').mode, 'production');
  assert.deepEqual(store.inspectMockupifyJournal(legacy), historical);
  assert.throws(() => openLiveMockupifyGroup({ env: {} } as Parameters<typeof openLiveMockupifyGroup>[0]),
    { code: 'EXPORT_GROUP_PILOT_REQUIRED' });
});

test('same-title sibling must match exact source hash, distinct template, journal, provider and final Shopify SKUs', async t => {
  const f = await fixture();
  t.after(() => f.store.close());
  const id = await f.stage();
  await f.worker.advance(id);
  f.finishProvider();
  await f.worker.observe(id);
  const sku = f.plans[0]!.correlation.productSku;
  const child = await f.worker.finish(id, sku, f.writer, f.sheet);
  const journal = structuredClone(child.journal);
  const detail = structuredClone(f.detail);
  detail.products = [detail.products[0]!];
  journal.plan.correlation.batchName = detail.batch!.name;
  journal.plan.correlation.designReference = detail.products[0]!.design.designReference!;
  const record = { productSku: sku, templateId: child.templateId, batchId: 71, designId: 72, exportId: 301,
    shopifyGid: productIds[0]!, productionSha256: assetHash };
  const provider = { getExport: async () => detail };
  const read = async () => f.products[0]!;
  const targets = [f.plans[1]!];
  assert.equal((await verifyGroupSibling(record, targets, journal, provider, read)).id, record.shopifyGid);
  await assert.rejects(verifyGroupSibling(record, f.plans, journal, provider, read), { code: 'EXPORT_GROUP_SIBLING_CONFLICT' });
  await assert.rejects(verifyGroupSibling({ ...record, productionSha256: 'wrong' }, targets, journal, provider, read),
    { code: 'EXPORT_GROUP_SIBLING_CONFLICT' });
  f.products[0]!.variants[0]!.sku = sku;
  await assert.rejects(verifyGroupSibling(record, targets, journal, provider, read), { code: 'EXPORT_GROUP_SIBLING_CONFLICT' });
});

test('independent publication evidence must match both templates and leave the full margin', async () => {
  const approved = await plans();
  const group = { batchId: 71, designId: 72 };
  const observation = { ...group, correlationId: exportGroupIdentity(approved), shopId: shop.id, shopDomain: shop.domain,
    observedAt: initialTime, connectionEvidence: 'fixture shop', exclusiveBatchControlEvidence: 'fixture isolated batch',
    publication: { verifiedAt: initialTime, evidence: 'fixture publication check', livePublications: 0, stagedPublications: 0 },
    creationIsolation: { verifiedAt: initialTime, validUntil: initialTime + 61 * 60_000, evidence: 'fixture isolation',
      verifiedBy: 'Fixture operator', templateIds: [10681, 10683], publicationTasksExcluded: true,
      skuAndTagTasksExcluded: true, noPendingWork: true, noInFlightWork: true } };
  assert.equal(verifyGroupPublication(observation, approved, initialTime, group, 60 * 60_000),
    observation.creationIsolation.validUntil);
  assert.throws(() => verifyGroupPublication(observation, approved, initialTime + 60_000, group, 60 * 60_000),
    { code: 'EXPORT_GROUP_PUBLICATION_EVIDENCE' });
  assert.throws(() => verifyGroupPublication({ ...observation, creationIsolation: { ...observation.creationIsolation, templateIds: [10681] } },
    approved, initialTime, group, 60 * 60_000), { code: 'EXPORT_GROUP_PUBLICATION_EVIDENCE' });
  assert.throws(() => verifyGroupPublication(observation, approved, initialTime, { ...group, designId: 73 }, 60 * 60_000),
    { code: 'EXPORT_GROUP_PUBLICATION_EVIDENCE' });
});

test('restoring a grouped journal preserves the uncertain claim, verified child and duplicate guards', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'tees4-group-restore-'));
  const f = await fixture(join(directory, 'seed.sqlite'), directory);
  t.after(() => { f.store.close(); rmSync(directory, { recursive: true, force: true }); });
  const id = await f.stage();
  f.breakAcknowledgement();
  await assert.rejects(f.worker.advance(id), { code: 'EXPORT_GROUP_UNCERTAIN' });
  const unknown = join(directory, 'unknown.sqlite');
  await f.store.backupTo(unknown);
  f.restart();
  assert.equal((await f.worker.advance(id)).exportId, 301);
  f.finishProvider(1);
  await f.worker.observe(id);
  await f.worker.finish(id, f.plans[0]!.correlation.productSku, f.writer, f.sheet);
  const recovered = join(directory, 'partial.sqlite');
  await f.store.backupTo(recovered);
  for (const [path, partial] of [[unknown, false], [recovered, true]] as const) {
    const restored = new Store(path, { existing: true });
    try {
      assert.equal(restored.hasVerifiedMockupifyDurability(), false);
      await restored.verifyMockupifyDurability(directory);
      const group = restored.openMockupifyExportGroups('production').read(id);
      assert.equal(group.group.claims.start_export?.state, partial ? 'recovered' : 'uncertain');
      assert.ok(group.group.claims.start_export?.budgetSequence);
      assert.equal(group.group.exportId, partial ? 301 : null);
      assert.equal(group.children.filter(child => child.journal.trackedCompletion?.completedAt !== undefined).length, partial ? 1 : 0);
      const conflict = structuredClone(f.plans[0]!);
      assert.throws(() => restored.registerMockupifyPlan(conflict, initialTime), /Mockupify export group owns this assignment/);
    } finally { restored.close(); }
  }
  assert.equal(f.posts.filter(post => post.operation === 'start_export').length, 1);
});

test('all 76 variants retain independent product and variant identity across 32 shared temporary SKUs and a lost acknowledgement', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'tees4-full-sku-matrix-'));
  const f = await fixture(join(directory, 'fixture.sqlite'), directory, true);
  t.after(() => { f.store.close(); rmSync(directory, { recursive: true, force: true }); });
  assert.deepEqual(f.products.map(product => product.variants.length), [36, 40]);
  const temporary = f.products.map(product => new Set(product.variants.map(variant => variant.sku)));
  assert.equal([...temporary[0]!].filter(sku => temporary[1]!.has(sku)).length, 32);
  assert.equal(groupedTemporarySkuOverlap(f.plans).count, 32);
  assert.equal(new Set(f.products.flatMap(product => product.variants.map(variant => variant.id))).size, 76);
  const id = await f.stage();
  f.breakAcknowledgement();
  await assert.rejects(f.worker.advance(id), { code: 'EXPORT_GROUP_UNCERTAIN' });
  f.restart();
  const recovered = await f.worker.advance(id);
  assert.equal(recovered.exportId, 301);
  assert.match(recovered.claims.start_export?.approval.evidence ?? '', /temporary SKU overlap/);
  f.finishProvider();
  await f.worker.observe(id);
  const otherBefore = structuredClone(f.products[1]);
  f.loseSku();
  await assert.rejects(f.worker.finish(id, f.plans[0]!.correlation.productSku, f.writer, f.sheet), /lost SKU response/);
  assert.deepEqual(f.products[1], otherBefore);
  f.restart();
  f.restoreSkuResponse();
  await f.worker.finish(id, f.plans[0]!.correlation.productSku, f.writer, f.sheet);
  assert.equal(f.sources[1]!.completion, null);
  assert.deepEqual(f.products[1], otherBefore);
  await f.worker.finish(id, f.plans[1]!.correlation.productSku, f.writer, f.sheet);
  assert.deepEqual(f.writes, productIds);
  assert.equal(f.requests.filter(req => req.method === 'POST' && req.path === '/api/exports/').length, 1);
  assert.equal(new Set(f.products.flatMap(product => product.variants.map(variant => variant.sku))).size, 76);
  for (const [index, product] of f.products.entries()) {
    const plan = f.plans[index]!;
    const expected = new Set(plan.review.product.variants!.map(({ options }) => `${plan.source.productSku}-${options.Color}-${options.Size}`));
    assert.deepEqual(new Set(product.variants.map(variant => variant.sku)), expected);
    assert.ok(product.variants.every(variant => variant.price === (index ? '21.99' : '33.99')));
    assert.ok(f.owners.some(checked => checked.length === expected.size && checked.every(sku => expected.has(sku))));
  }
  assert.deepEqual(f.sources.map(source => source.completion), ['Yes', 'Yes']);
  assert.deepEqual(f.backlog.slice(1).map(row => row[5]), productIds);
});

test('production group cannot reserve or dispatch overlapping temporary SKUs without proof for this matrix', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'tees4-sku-overlap-proof-'));
  const f = await fixture(join(directory, 'fixture.sqlite'), directory, true);
  t.after(() => { f.store.close(); rmSync(directory, { recursive: true, force: true }); });
  const proof = f.pilot.temporarySkuEvidence!;
  delete f.pilot.temporarySkuEvidence;
  assert.throws(() => f.worker.register(f.plans), { code: 'EXPORT_GROUP_TEMP_SKU_OVERLAP_UNVERIFIED' });
  assert.equal(f.posts.length, 0);
  f.pilot.temporarySkuEvidence = proof;
  const id = await f.stage();
  f.pilot.temporarySkuEvidence = { ...proof, overlapDigest: mockupifyDigest(['wrong matrix']) };
  await assert.rejects(f.worker.advance(id), { code: 'EXPORT_GROUP_TEMP_SKU_OVERLAP_UNVERIFIED' });
  assert.equal(f.journal.read(id).group.claims.start_export, undefined);
  assert.equal(f.posts.filter(post => post.operation === 'start_export').length, 0);
});

test('a variant GID previously assigned to a completed child cannot be reused by the sibling', async t => {
  const f = await fixture(':memory:', undefined, true);
  t.after(() => f.store.close());
  const id = await f.stage();
  await f.worker.advance(id);
  f.finishProvider();
  await f.worker.observe(id);
  await f.worker.finish(id, f.plans[0]!.correlation.productSku, f.writer, f.sheet);
  const completed = structuredClone(f.products[0]);
  f.products[1]!.variants[0]!.id = f.products[0]!.variants[0]!.id!;
  await assert.rejects(f.worker.finish(id, f.plans[1]!.correlation.productSku, f.writer, f.sheet), { code: 'EXPORT_GROUP_VARIANT_COLLISION' });
  assert.deepEqual(f.products[0], completed);
  assert.deepEqual(f.writes, [productIds[0]]);
  assert.deepEqual(f.sources.map(source => source.completion), ['Yes', null]);
});

test('provider detail cannot reassign an existing single-product GID to a grouped garment', async t => {
  const f = await fixture(':memory:', undefined, true);
  t.after(() => f.store.close());
  const legacyId = await prepare(f.store, new FakeMockupify());
  const legacy = f.store.getMockupifyJournal(legacyId);
  const priorGid = 'gid://shopify/Product/12345';
  f.store.updateMockupifyJournal({ ...legacy, shopifyProductGid: priorGid, observedProductGids: [priorGid],
    exportTerminal: true }, { event: 'fixture_historical_product' });
  const id = await f.stage();
  await f.worker.advance(id);
  f.finishProvider();
  Object.assign(f.detail.products[1]!, { shopifyProductId: '12345', shopifyProductGid: priorGid });
  await assert.rejects(f.worker.observe(id), /Existing production record owns this assignment/);
  assert.equal(f.journal.read(id).group.terminal, false);
  await assert.rejects(f.worker.finish(id, f.plans[1]!.correlation.productSku, f.writer, f.sheet), { code: 'EXPORT_GROUP_CHILD_UNVERIFIED' });
  assert.equal(f.store.getMockupifyJournal(legacyId).shopifyProductGid, priorGid);
  assert.deepEqual(f.writes, []);
  assert.equal(f.backlog.length, 1);
  assert.equal(f.posts.filter(post => post.operation === 'start_export').length, 1);
});
