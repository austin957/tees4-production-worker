import { originalFromPlan } from '../src/production-admission-artwork.js';
import { groupOriginalDownload, prepareGroupTurn } from '../src/production-export-group.js';
import { sharedArtworkCandidates } from '../src/production-sheet-queue.js';
import { resolveStandingPhaseCColors } from '../src/production-phase-c-artwork-evidence.js';
import { checkGroupDuplicates } from '../src/mockupify-export-preflight.js';
import { CandidateIdentityCatalog } from '../src/shopify-candidate-catalog.js';
import { withoutBatchStages } from '../src/batch-stages.js';
import sharp from 'sharp';
import { prepareMockupifyAsset, reconciledPreparation } from '../src/mockupify-preparation-worker.js';
import { conflictingSingleExport } from '../src/mockupify-export-group-journal.js';
import { checkSchema } from '../src/mockupify-durability.js';
import { groupInventory } from '../src/export-group-inventory.mjs';
import { groupedProvider } from '../src/mockupify-group-transport.js';
import { standingQueueRoute } from '../src/production-sheet-queue.js';
import { provisionExportGroups, exportGroupIdentity } from '../src/mockupify-export-group-journal.js';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { WorkerError } from '../src/model.js';
import { ExportReadReset, mockupifyReadOnly as resetReader } from '../src/mockupify-readonly.js';
import { test } from 'node:test';
import { Store } from '../src/store.js';
import { masterInput } from '../src/sheets.js';
import { mockupifyCorrelation } from '../src/mockupify-preparation.js';
import { mockupifyDigest, mockupifyInitialSku, mockupifyRequestDigest, sha256 } from '../src/mockupify-writer-model.js';
import type { MockupifyPost, SupervisedMockupifyPlan } from '../src/mockupify-writer-model.js';
import { exportGroupSchema } from '../src/mockupify-export-group-journal.js';
import { parseAdmissionPolicy } from '../src/production-admission-policy.js';
import { selectSheetQueue } from '../src/production-sheet-queue.js';
import { standingRegistrationScope } from '../src/mockupify-writer-model.js';
import { matchesGroupedDescription, runSharedArtworkCycle, groupedTemporarySkuOverlap, MockupifyExportGroupWorker } from '../src/mockupify-export-group.js';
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

// Sanitized catalog snapshot. Drive IDs and original bytes stay outside CI.
const adultStyles = [
  { '50':[20182,'Black',9], '59':[20185,'Charcoal',7], '10':[20190,'Heather Graphite',9],
    '65':[20199,'Navy',9], '67':[20203,'Purple',7], '75':[20205,'Royal',7] },
  { '50':[20220,'Black',8], '59':[20223,'Charcoal',8], '15':[20226,'Heather Graphite',8],
    '65':[20235,'Navy',8], '34':[20237,'Royal',8] },
] as const;
const adults = [
  { art:'7266042326', rows:[1176,1179,1180,1181], codes:['61','50, 59, 10, 65, 67','50, 59, 15, 65','69, 57'], counts:[41,32], overlap:31 },
  { art:'5412199015', rows:[1183,1184,1185,1186], codes:['61, 20','50, 59, 67, 65','50, 59, 65','69, 41'], counts:[32,24], overlap:23 },
  { art:'2901009900', rows:[1188,1189,1190,1191], codes:['61','50, 59, 10, 65, 67, 75','50, 59, 15, 65, 34','69, 57'], counts:[48,40], overlap:38 },
] as const;
type Adult = typeof adults[number];
function style(index: number): Readonly<Record<string, readonly [number,string,number]>> {
  return adultStyles[index]!;
}

async function plans(fullMatrix = false, youth = false, adult?: Adult) {
  const fixture = new Store(':memory:');
  let base: SupervisedMockupifyPlan;
  try { base = fixture.getMockupifyJournal(await prepare(fixture, new FakeMockupify())).plan; }
  finally { fixture.close(); }
  return (adult ? [[10681, '320', 'Adult Sweatshirt', '33.99'], [10683, '202LS', 'Adult LongSleeve Shirt', '21.99']] :
    youth ? [[10680, '235', 'Youth Shirt', '17.99'], [10682, '320Y', 'Youth Sweatshirt', '29.99']] :
    [[10679, '202', 'Adult Shirt', '19.99'], [10680, '235', 'Youth Shirt', '17.99']]).map(
    ([template, suffix, garment, price], index): SupervisedMockupifyPlan => {
      const artworkSku = adult?.art ?? '000123';
      const productSku = artworkSku + '-' + suffix;
      const source = { ...base.source, artworkSku, sourceRow: adult ? adult.rows[index+1]! : 31 + index,
        description: review.design.description, garment: String(garment), productSku };
      if (adult) source.rawColors = adult.codes[index+1]!;
      const names = youth ? (index ? ['Heather Grey'] : ['Baby Blue','Heather Kelly','Heather Grey','Silver','Vintage White']) : fullMatrix ? ['White', 'Black', 'Heather Charcoal', 'Heather Grey', ...(index ? ['Vintage White'] : [])] : ['Black'];
      const catalogColors = adult ? source.rawColors!.split(', ').map(code => {
        const [id,name,count] = style(index)[code]!;
        return {id,name,price:String(price),sizes:[...sharedSizes,'5X-Large'].slice(0,count)};
      }) : names.map((name, colorIndex) => ({ id: 300 + index + colorIndex * 2, name,
        sizes: youth ? sharedSizes.slice(0, 5) : fullMatrix ? [...sharedSizes, ...(index ? [] : ['5X-Large'])] : ['M'], price: String(price) }));
      return { ...base, mode: 'simulate', source, sourceEvidence: mockupifyDigest([masterInput, [source]]),
        correlation: { ...base.correlation, ...mockupifyCorrelation(masterInput.spreadsheetId, productSku),
          spreadsheetId: masterInput.spreadsheetId, sourceRow: source.sourceRow, productSku, artworkSku,
          mockupifyTemplateId: Number(template), mockupifyColorIds: catalogColors.map(color => color.id) },
        artwork: { ...base.artwork, ...(adult ? {originalRef:'drive:fixture-'+adult.art+'@revision:fixture-v2'} : {}), originalSha256: assetHash, preparedSha256: assetHash },
        catalogColors,
        productionRow: { continuousCreation: true, ...(adult ? {finalSkuPolicy:'product-color-v1' as const} : {}),
          phaseCPlanDigest: 'phase-c-fixture', artworkApprovalDigest: 'artwork-fixture',
          exportEvidenceDigest: 'export-fixture', preparationEvidenceDigest: 'preparation-fixture', variation: !adult && (youth || index) ? 'Youth' : 'Adult', mockupAsset: {
            ...(adult ? {originalVersion:'2'} : {}), status: 'MOCKUP_ASSET_METHOD_APPROVED', policy: 'mockup-only-resize-palette-v1', mockupSha256: assetHash,
            productionSha256: assetHash, driveFileId: 'fixture-drive-png', variation: !adult && (youth || index) ? 'Youth' : 'Adult', width: 1, height: 1, bytes: png.length,
          } },
        review: { ...review, design: { ...review.design, extra_title: '', search_tags: 'test, audit' }, publicationSafety: { evidence: 'fixture publication interval', minimumMinutes: 60,
          startsAt: initialTime - 60_000, endsAt: initialTime + 24 * 3600_000 },
        product: { ...review.product, title: `Fixture ${garment}`, variants: catalogColors.flatMap(color => color.sizes.map(size => ({ options: { Color: color.name, Size: size }, price: color.price }))) } },
      };
    });
}

async function fixture(path?: string, fullMatrix = false, youth = false, pngOverride?: Buffer, adult?: Adult) {
  const upload = pngOverride ?? png;
  const targetPlans = await plans(fullMatrix, youth, adult);
  const mode = 'simulate' as const;
  const dir = path ? undefined : mkdtempSync(join(tmpdir(), 'tees4-group-'));
  const filename = path ?? join(dir!, 'fixture.sqlite');
  const policy = parseAdmissionPolicy({ schemaVersion: 3, enabled: true, creationMode: 'owner-authorized-window-v1',
    owner: 'Fixture', evidence: 'Synthetic grant', shopId: shop.id, shopDomain: shop.domain,
    spreadsheetId: masterInput.spreadsheetId, observation: filename, approvedAt: initialTime - 1000,
    templates: [...targetPlans.map(p => ({ id: p.correlation.mockupifyTemplateId, garment: p.source.garment,
      price: p.catalogColors[0]!.price, metadataDigest: 'a'.repeat(64) })), ...(adult ? [
        {id:10679, garment:'Adult Shirt',price:'19.99',metadataDigest:'b'.repeat(64)},
        {id:10684, garment:"Women's Shirt",price:'18.99',metadataDigest:'c'.repeat(64)}] : [])] }, initialTime);
  for (const plan of targetPlans) Object.assign(plan.productionRow!, {
    registrationScope: standingRegistrationScope, standingPolicyDigest: policy.digest,
  });
  let store = new Store(filename);
  const provision = new DatabaseSync(filename);
  try { provision.exec(exportGroupSchema()); } finally { provision.close(); }
  let journal = store.simulatedExportGroups();
  let lease = store.productionPipeline.acquire();
  const guard = () => store.productionPipeline.guard(lease);
  let now = initialTime;
  let batch: Awaited<ReturnType<Provider['listBatches']>>[number] | undefined;
  let design: Awaited<ReturnType<Provider['listDesigns']>>[number] | undefined;
  let detail: Detail | undefined;
  let responseLost = false;
  const posts: MockupifyPost[] = [];
  const catalog = targetPlans.map(plan => ({ id: plan.correlation.mockupifyTemplateId, title: plan.source.garment!,
    type: 'fixture', library: false, colors: structuredClone(plan.catalogColors) }));
  const provider: Provider = { mode: 'simulate',
    verifyDesign: async group => {
      assert.equal(design?.batchId, group.batchId);
      assert.equal(design?.id, group.designId);
      assert.equal(design?.designReference, group.designReference);
    },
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
        assert.deepEqual(bytes, upload);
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
    readProduct: async gid => structuredClone(product.find(p => p.id === gid)!), verifyPreflight: async () => now + 5 * 3600_000,
    verifyArtwork: async (plan, tracked) => {
      if (sources.find(row => row.productSku === plan.source.productSku)?.completion === 'Yes') assert.equal(tracked, true);
    }, assertSkuOwners: async (gid, expected) => {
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
  const makeWorker = () => new MockupifyExportGroupWorker(journal, policy, provider, evidence, () => now, guard);
  let worker = makeWorker();
  let prepared = 0;
  const registry = { bindings: [], exports: [], dispatches: [] };
  const queue = () => selectSheetQueue(sources, [], () => new Map(), registry, policy, new Map(), undefined, true);
  const register = () => worker.prepare(queue(), registry, async () => { prepared++; return upload; },
    async (row, asset) => {
      assert.equal(asset, upload);
      return targetPlans.find(p => p.source.productSku === row.productSku)!;
    });
  return { plans: targetPlans, get worker() { return worker; }, get store() { return store; }, get journal() { return journal; },
    get detail() { return detail!; }, policy, provider, products: product, catalog, sources, backlog, posts, writes, writer, sheet,
    filename, evidence, now, release: () => store.productionPipeline.release(lease), owners, register, queue, registry, get prepared() { return prepared; },
    close() { store.close(); if (dir) rmSync(dir, { recursive: true, force: true }); },
    setNow(value: number) { now = value; }, loseExport() { responseLost = true; }, loseSku() { loseSkuResponse = true; }, restoreSkuResponse() { loseSkuResponse = false; },
    setSourceWriteBlocked(value: boolean) { rejectSourceWrite = value; },
    restart() { store.productionPipeline.release(lease); store.close(); store = new Store(filename, { existing: true }); lease = store.productionPipeline.acquire(); journal = store.simulatedExportGroups(); worker = makeWorker(); },
    async stage() { const id = (await register()).id; await worker.advance(id); await worker.advance(id, upload); return id; },
    finishProvider(failIndex?: number) {
      detail!.status = 'finished';
      detail!.products.forEach((row, index) => { row.status = index === failIndex ? 'failed' : 'created'; });
      if (failIndex !== undefined) detail!.errors = [{ designId: 72, productId: detail!.products[failIndex]!.product.id, at: detail!.created }];
    } };
}

function boundedEvents(filename: string) {
  using db = new DatabaseSync(filename, { readOnly: true });
  return db.prepare(`SELECT body FROM mockupify_export_group_events WHERE json_extract(body,'$.event')='bounded_read_v1'
    ORDER BY sequence`).all().map(row => JSON.parse(String(row.body)).state);
}

test('only first-attempt GET reset is transient, never HTTP, rate, generic or mixed failures', async () => {
  for (const first of [0, 401, 403, 429, 503, -1]) {
    let calls = 0;
    const reader = resetReader({ TEES4_MOCKUPIFY_API_KEY: 'fixture' }, async (_url, init) => {
      assert.equal(init?.method, 'GET');
      calls++;
      if (first > 0 && calls === 1) return new Response(null, { status: first });
      throw new TypeError('fetch failed', { cause: Object.assign(Error(), { code: first === -1 ? 'TLS' : 'ECONNRESET' }) });
    }, async () => {}, true);
    await assert.rejects(reader.getExport(301), e => (e instanceof ExportReadReset) === (first === 0));
    assert.equal(calls, first === 503 ? 2 : 1);
  }
});

for (const scenario of ['success', 'wrongBatch', 'revoked', 'owner', 'expired', 'cancel', 'rate', 'reset', 'lease']) {
  test('bounded GET recovery: ' + scenario, async t => {
    const f = await fixture(); t.after(() => f.close());
    const id = await f.stage();
    const group = await f.worker.advance(id);
    f.finishProvider();
    const controller = new AbortController();
    f.evidence.signal = controller.signal;
    let owners = 0, reads = 0;
    f.evidence.recheckOwner = async () => {
      owners++;
      if (scenario === 'revoked') throw new WorkerError('SHOPIFY_PERMISSION', 'revoked');
      if (scenario === 'owner' && owners === 2) throw new WorkerError('MASTER_INPUT_COORDINATION_CONFLICT', 'changed');
      if (scenario === 'expired') f.setNow(f.now + 5001);
      if (scenario === 'lease') f.release();
    };
    const read = f.provider.getExport;
    f.provider.getExport = async (key, signal) => {
      reads++;
      if (reads === 1 || scenario === 'reset') {
        if (scenario === 'cancel') controller.abort();
        throw new ExportReadReset('/api/exports/301/');
      }
      assert.ok(signal);
      if (scenario === 'rate') throw new WorkerError('MOCKUPIFY_RATE_LIMITED', 'defer');
      const detail = await read(key);
      if (scenario === 'wrongBatch') detail.batch!.id++;
      return detail;
    };
    if (scenario === 'success') {
      assert.equal((await f.worker.observe(id)).terminal, true);
      assert.equal(owners, 2);
      assert.deepEqual(boundedEvents(f.filename), ['attempt', 'read_confirmed']);
    } else {
      await assert.rejects(f.worker.observe(id));
      assert.equal(f.journal.read(id).group.terminal, false);
      assert.deepEqual(boundedEvents(f.filename), scenario === 'lease' ? ['attempt'] : ['attempt', 'stopped']);
    }
    assert.equal(reads, ['revoked', 'expired', 'cancel', 'lease'].includes(scenario) ? 1 : 2);
    if (scenario === 'reset') {
      f.restart();
      await assert.rejects(f.worker.observe(id), ExportReadReset);
      assert.equal(reads, 3);
      assert.equal(boundedEvents(f.filename).length, 2);
    }
    assert.deepEqual(f.journal.read(id).group.claims, group.claims);
    assert.equal(f.posts.length, 3);
    assert.equal(f.writes.length, 0);
    assert.equal(f.backlog.length, 1);
  });
}

for (const scenario of ['stable', 'persistent', 'identity', 'price', 'permission', 'throttle']) {
  test('Shopify confirmation only for timestamp-only drift: ' + scenario, async t => {
    const f = await fixture(); t.after(() => f.close());
    const id = await f.stage();
    await f.worker.advance(id);
    f.finishProvider();
    await f.worker.observe(id);
    const read = f.evidence.readProduct;
    let reads = 0;
    f.evidence.recheckOwner = async () => {};
    f.evidence.readProduct = async (gid, context) => {
      const p = await read(gid);
      reads++;
      if (reads === 2 && ['permission', 'throttle'].includes(scenario)) {
        throw new WorkerError(scenario === 'permission' ? 'SHOPIFY_PERMISSION' : 'SHOPIFY_THROTTLED', 'stop');
      }
      p.updatedAt = new Date(f.now + (scenario === 'persistent' ? reads : Math.min(reads, 2)) * 1000).toISOString();
      if (reads === 2 && scenario === 'identity') p.id = 'gid://shopify/Product/9';
      if (reads === 2 && scenario === 'price') p.variants[0]!.price = '999.99';
      if (reads === 3) assert.ok(context?.signal);
      return p;
    };
    const run = () => f.worker.finish(id, f.plans[0]!.source.productSku!, f.writer, f.sheet);
    if (scenario === 'stable') {
      await run();
      assert.equal(f.writes.length, 1);
      assert.deepEqual(boundedEvents(f.filename), ['attempt', 'read_confirmed']);
    } else {
      await assert.rejects(run());
      assert.equal(f.writes.length, 0);
      assert.equal(reads, scenario === 'persistent' ? 3 : 2);
      assert.deepEqual(boundedEvents(f.filename), scenario === 'persistent' ? ['attempt', 'stopped'] : []);
    }
    assert.equal(f.posts.length, 3);
  });
}

function learningEvents(filename: string) {
  using db = new DatabaseSync(filename, { readOnly: true });
  return db.prepare(`SELECT sequence, product_sku, body FROM mockupify_export_group_events
    WHERE json_extract(body,'$.event')='production_recovery_v1' ORDER BY sequence`).all()
    .map(row => ({ ...JSON.parse(String(row.body)), sequence: row.sequence, sku: row.product_sku }));
}

for (const code of ['ARTWORK_DESTINATION_CHECKSUM', 'NATIVE_MAINTENANCE_HOLD',
  'EXPORT_GROUP_SHOPIFY_UNSTABLE', 'MOCKUPIFY_CONNECTION_FAILED']) {
  test(`known recovery survives repeated ${code} and restart without export replay`, async t => {
    const f = await fixture(); t.after(() => f.close());
    const id = await f.stage();
    const original = await f.worker.advance(id);
    f.finishProvider();
    const sku = f.plans[0]!.correlation.productSku;
    const parent = code === 'MOCKUPIFY_CONNECTION_FAILED';
    if (!parent) await f.worker.observe(id);
    const fail = async (): Promise<never> => { throw new WorkerError(code, 'private diagnostic'); };
    const read = f.provider.getExport;
    const verify = f.evidence.verifyArtwork;
    const product = f.evidence.readProduct;
    if (parent) f.provider.getExport = fail;
    else if (code === 'ARTWORK_DESTINATION_CHECKSUM') f.evidence.verifyArtwork = fail;
    else f.evidence.readProduct = fail;
    const run = () => parent ? f.worker.observe(id) : f.worker.finish(id, sku, f.writer, f.sheet);
    for (let i = 0; i < 2; i++) {
      await assert.rejects(run(), { code });
      assert.equal(f.writes.length, 0);
      f.restart();
    }
    f.provider.getExport = read;
    f.evidence.verifyArtwork = verify;
    f.evidence.readProduct = product;
    await run();
    await f.worker.finish(id, sku, f.writer, f.sheet);
    const events = learningEvents(f.filename);
    assert.deepEqual(events.map(e => e.state), ['blocked', 'attempt', 'blocked', 'attempt', 'verified']);
    events.forEach((e, i) => {
      assert.equal(e.previous, events[i - 1]?.sequence ?? null);
      assert.equal(e.code, code);
      assert.equal(e.exportId, 301);
      assert.equal(e.sku, parent ? null : sku);
      assert.equal(e.requestDigest, original.claims.start_export!.requestDigest);
    });
    assert.ok(!JSON.stringify(events).includes('private diagnostic'));
    assert.deepEqual(f.journal.read(id).group.claims, original.claims);
    assert.deepEqual(f.posts.map(p => p.operation), ['create_batch', 'upload_design', 'start_export']);
    assert.equal(f.writes.length, 1);
    assert.equal(f.backlog.length, 2);
    assert.equal(f.sources[0]!.completion, 'Yes');
    assert.equal(f.sources[1]!.completion, null);
  });
}

test('terminal export with a failed garment never qualifies as verified recovery', async t => {
  const f = await fixture(); t.after(() => f.close());
  const id = await f.stage();
  await f.worker.advance(id);
  const read = f.provider.getExport;
  f.provider.getExport = async () => { throw new WorkerError('MOCKUPIFY_CONNECTION_FAILED', 'offline'); };
  await assert.rejects(f.worker.observe(id), { code: 'MOCKUPIFY_CONNECTION_FAILED' });
  f.provider.getExport = read;
  f.finishProvider(1);
  await f.worker.observe(id);
  assert.deepEqual(learningEvents(f.filename).map(e => e.state), ['blocked', 'attempt', 'held']);
  assert.equal(f.writes.length, 0);
});

test('recovery outcome and terminal export commit atomically', async t => {
  const f = await fixture(); t.after(() => f.close());
  const id = await f.stage();
  await f.worker.advance(id);
  const read = f.provider.getExport;
  f.provider.getExport = async () => { throw new WorkerError('MOCKUPIFY_CONNECTION_FAILED', 'offline'); };
  await assert.rejects(f.worker.observe(id), { code: 'MOCKUPIFY_CONNECTION_FAILED' });
  f.provider.getExport = read;
  f.finishProvider();
  using db = new DatabaseSync(f.filename);
  db.exec(`CREATE TRIGGER interrupt_outcome BEFORE INSERT ON mockupify_export_group_events
    WHEN json_extract(NEW.body,'$.state')='verified' BEGIN SELECT RAISE(ABORT,'interrupted'); END`);
  await assert.rejects(f.worker.observe(id), /interrupted/);
  assert.equal(f.journal.read(id).group.terminal, false);
  assert.equal(learningEvents(f.filename).some(e => e.state === 'verified'), false);
  db.exec('DROP TRIGGER interrupt_outcome');
  f.restart();
  assert.equal((await f.worker.observe(id)).terminal, true);
  assert.equal(f.posts.length, 3);
});

test('unknown errors and expired leases cannot become learned authorizations', async t => {
  const f = await fixture(); t.after(() => f.close());
  const id = await f.stage();
  await f.worker.advance(id);
  f.finishProvider();
  const failure = new WorkerError('UNREVIEWED_ERROR', 'NATIVE_MAINTENANCE_HOLD');
  f.provider.getExport = async () => { throw failure; };
  await assert.rejects(f.worker.observe(id), error => error === failure);
  assert.deepEqual(learningEvents(f.filename), []);
  f.provider.getExport = async () => { throw new WorkerError('MOCKUPIFY_CONNECTION_FAILED', 'private'); };
  await assert.rejects(f.worker.observe(id), { code: 'MOCKUPIFY_CONNECTION_FAILED' });
  f.provider.getExport = async () => { throw failure; };
  await assert.rejects(f.worker.observe(id), error => error === failure);
  assert.deepEqual(learningEvents(f.filename).map(e => e.state), ['blocked', 'attempt', 'stopped']);
  f.release();
  await assert.rejects(f.worker.observe(id));
  assert.equal(learningEvents(f.filename).length, 3);
  assert.equal(f.posts.length, 3);
  assert.equal(f.writes.length, 0);
});

test('one shared export produces distinct products, prices, SKUs and independent Sheets records', async t => {
  const f = await fixture(); t.after(() => f.close());
  const id = await f.stage();
  assert.equal((await f.worker.advance(id)).exportId, 301);
  f.finishProvider();
  await f.worker.observe(id);
  for (const plan of f.plans) await f.worker.finish(id, plan.correlation.productSku, f.writer, f.sheet);
  assert.equal(f.prepared, 1);
  assert.deepEqual(f.posts.map(p => p.operation), ['create_batch', 'upload_design', 'start_export']);
  assert.deepEqual(f.backlog.slice(1).map(row => [row[4], row[5]]), [['31', productIds[0]], ['32', productIds[1]]]);
  assert.deepEqual(f.writes, productIds);
  assert.deepEqual(f.products.map(p => [p.variants[0]!.sku, p.variants[0]!.price]), [['000123-202-Black-M','19.99'],['000123-235-Black-M','17.99']]);
  assert.deepEqual(f.sources.map(source => source.completion), ['Yes', 'Yes']);
  assert.deepEqual(f.backlog.slice(1).map(row => row.slice(5, 11)), productIds.map(id =>
    [id, `https://${shop.domain}/admin/products/${id.split('/').at(-1)}`, 'Yes', new Date(initialTime).toISOString(), 'Pending', 'Pending']));
  assert.equal(f.journal.read(id).children.filter(c => c.journal.trackedCompletion?.completedAt !== undefined).length, 2);
  await f.worker.finish(id, f.plans[0]!.correlation.productSku, f.writer, f.sheet);
  assert.equal(f.writes.length, 2);
});

test('partial success preserves the successful product and reserves the failed product GID', async t => {
  const f = await fixture(); t.after(() => f.close());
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
  t.after(() => { f.close(); rmSync(directory, { recursive: true, force: true }); });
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
  const f = await fixture(); t.after(() => f.close());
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
  t.after(() => { f.close(); rmSync(directory, { recursive: true, force: true }); });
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
  const f = await fixture(); t.after(() => f.close());
  const id = await f.stage(); await f.worker.advance(id); f.finishProvider(); await f.worker.observe(id);
  f.products[1]!.variants[0]!.price = '19.99';
  await assert.rejects(f.worker.finish(id, f.plans[1]!.correlation.productSku, f.writer, f.sheet), { code: 'EXPORT_GROUP_SHOPIFY_MISMATCH' });
  await f.worker.finish(id, f.plans[0]!.correlation.productSku, f.writer, f.sheet);
  assert.deepEqual(f.writes, [productIds[0]]);
  assert.equal(f.sources[1]!.completion, null);
});

test('catalog drift blocks the shared export before the durable write claim', async t => {
  const f = await fixture(); t.after(() => f.close());
  const id = await f.stage();
  f.catalog[1]!.colors[0]!.price = '23.99';
  await assert.rejects(f.worker.advance(id), { code: 'EXPORT_GROUP_CATALOG_CHANGED' });
  assert.equal(f.journal.read(id).group.claims.start_export, undefined);
  assert.equal(f.posts.length, 2);
});

test('receipt-backed Yes survives interrupted Master Input acknowledgement without repeating SKU assignment', async t => {
  const f = await fixture(); t.after(() => f.close());
  const id = await f.stage(); await f.worker.advance(id); f.finishProvider(); await f.worker.observe(id);
  const sku = f.plans[0]!.correlation.productSku;
  f.sources[0]!.completion = 'Yes';
  await assert.rejects(f.worker.finish(id, sku, f.writer, f.sheet));
  f.sources[0]!.completion = null;
  f.setSourceWriteBlocked(true);
  await assert.rejects(f.worker.finish(id, sku, f.writer, f.sheet));
  f.setSourceWriteBlocked(false);
  f.sources[0]!.completion = 'Yes';
  const child = await f.worker.finish(id, sku, f.writer, f.sheet);
  assert.ok(child.journal.trackedCompletion?.completedAt);
  assert.deepEqual(f.writes, [productIds[0]]);
  assert.equal(f.backlog.length, 2);
  assert.equal(f.sources[1]!.completion, null);
});

test('retrying one failed Master Input write preserves tracking and the other garment', async t => {
  const f = await fixture(); t.after(() => f.close());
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

test('insufficient targets and protected windows block claims before any provider write', async t => {
  const f = await fixture(); t.after(() => f.close());
  assert.throws(() => f.worker.register(f.plans.slice(0, 1)), { code: 'EXPORT_GROUP_SCOPE' });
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


test('coordinated Adult + Youth cycle preserves formula read modes and resumes the same 76-variant export', async t => {
  const f = await fixture(undefined, true);
  t.after(() => f.close());
  f.release();
  let prepared = 0;
  let owner: object | undefined;
  const cycle = () => runSharedArtworkCycle({
    store: f.store, policy: f.policy, clock: () => f.now, provider: f.provider, evidence: f.evidence,
    writer: f.writer, sheet: f.sheet, readRegistry: () => f.registry, select: f.queue,
    prepareOnce: async rows => { assert.ok(owner); assert.equal(rows.length, 2); prepared++; return png; },
    planRow: async (row, asset) => {
      assert.equal(asset, png);
      return f.plans.find(plan => plan.source.productSku === row.productSku)!;
    },
    readPrepared: async () => assert.fail('No second upload'),
    coordinate: async <T>(_endpoint: string, body: object) => {
      const request = (body as { requests: Record<string, { developerMetadata?: object }>[] }).requests[0]!;
      if (request.createDeveloperMetadata) {
        assert.equal(owner, undefined);
        owner = request.createDeveloperMetadata.developerMetadata!;
        return { replies: [{ createDeveloperMetadata: { developerMetadata: owner } }] } as T;
      }
      assert.ok(owner);
      const released = owner;
      owner = undefined;
      return { replies: [{ deleteDeveloperMetadata: { deletedDeveloperMetadata: [released] } }] } as T;
    },
  });
  const started = await cycle();
  assert.ok(started.acquired && !started.value.group.terminal);
  assert.equal(owner, undefined);
  assert.equal(groupedTemporarySkuOverlap(f.plans).count, 32);
  f.finishProvider();
  f.detail.products.reverse();
  // Column H is a formula and K is numeric. Identity needs their displayed
  // strings, but a completion formula displaying blank must never be overwritten.
  const originalGet = f.sheet.get;
  let protectedFormula = true;
  f.sheet.get = async (range, render = 'FORMULA') => {
    const rows = await originalGet(range, render);
    if (!range.endsWith('!1:1') && render === 'FORMULA') {
      rows[0]![0] = '=CONCATENATE(B2,"-202")';
      rows[0]![1] = 123;
      if (protectedFormula) rows[0]![2] = '=""';
    }
    return rows;
  };
  await assert.rejects(cycle(), { code: 'MASTER_INPUT_COMPLETION_CONFLICT' });
  assert.equal(f.sources[0]!.completion, null);
  assert.equal(f.writes.length, 1);
  assert.equal(f.backlog.length, 2);
  protectedFormula = false;
  const result = await cycle();
  assert.equal(f.writes.length, 2);
  assert.equal(f.backlog.length, 3);
  assert.ok(result.acquired);
  assert.equal(prepared, 1);
  assert.equal(result.value.group.id, started.value.group.id);
  assert.equal(f.posts.length, 3);
  assert.equal(f.products.flatMap(p => p.variants).length, 76);
  assert.equal(new Set(f.products.flatMap(p => p.variants.map(v => v.id))).size, 76);
  for (const [i, product] of f.products.entries()) {
    const sku = f.plans[i]!.source.productSku!;
    assert.ok(product.variants.every(v => v.sku === [sku, ...v.selectedOptions.map(o => o.value)].join('-')));
    assert.equal(f.sources[i]!.completion, 'Yes');
    assert.ok(f.backlog.some(row => row[1] === sku && row[5] === product.id && row[7] === 'Yes'));
  }
  assert.equal(f.journal.pending(), undefined);
  assert.equal(owner, undefined);
});

test('conflicting shared fields, reused colors and a stale source cannot create a group', async t => {
  const f = await fixture(); t.after(() => f.close());
  const youth = f.plans[1]!;
  youth.review.design.vendor = 'Wrong';
  await assert.rejects(f.register(), { code: 'EXPORT_GROUP_INCOMPATIBLE' });
  youth.review.design.vendor = review.design.vendor;
  const ids = youth.correlation.mockupifyColorIds;
  youth.correlation.mockupifyColorIds = f.plans[0]!.correlation.mockupifyColorIds;
  await assert.rejects(f.register(), { code: 'EXPORT_GROUP_INCOMPATIBLE' });
  youth.correlation.mockupifyColorIds = ids;
  f.sources[1]!.title = 'Conflicting title';
  await assert.rejects(f.register(), { code: 'EXPORT_GROUP_SCOPE' });
  assert.deepEqual(f.posts, []);
});

test('lost export cannot be resent or recovered from a partial template matrix', async t => {
  const f = await fixture(); t.after(() => f.close());
  const id = await f.stage();
  assert.equal((await f.register()).id, id);
  assert.equal(f.prepared, 1);
  f.loseExport();
  await assert.rejects(f.worker.advance(id), { code: 'EXPORT_GROUP_UNCERTAIN' });
  f.detail.products.pop();
  await assert.rejects(f.worker.advance(id), { code: 'EXPORT_GROUP_UNCERTAIN' });
  assert.equal(f.journal.pending()?.group.claims.start_export?.state, 'uncertain');
  assert.equal(f.posts.length, 3);
  assert.deepEqual(f.writes, []);
});

test('a different active provider export blocks this group and a second group cannot reserve the slot', async t => {
  const f = await fixture(); t.after(() => f.close());
  const id = await f.stage();
  f.provider.listExports = async () => [{ id: 999, status: 'exporting', created: new Date(initialTime).toISOString(),
    batch: null, images: { done: 0, total: 1 } }];
  await assert.rejects(f.worker.advance(id), { code: 'EXPORT_GROUP_PROVIDER_DUPLICATE' });
  assert.equal(f.journal.read(id).group.claims.start_export, undefined);
  const other = structuredClone(f.plans);
  for (const p of other) p.review.product.title += ' Different';
  assert.throws(() => f.worker.register(other), { code: 'EXPORT_GROUP_CAPACITY' });
  assert.equal(f.posts.length, 2);
});

test('lost SKU response without readback cannot be replayed across an unfinished garment', async t => {
  const f = await fixture(); t.after(() => f.close());
  const id = await f.stage(); await f.worker.advance(id); f.finishProvider(); await f.worker.observe(id);
  let attempts = 0;
  f.writer.updateSkus = async () => { attempts++; throw Error('uncertain'); };
  const finish = () => f.worker.finish(id, f.plans[0]!.correlation.productSku, f.writer, f.sheet);
  await assert.rejects(finish(), /uncertain/);
  await assert.rejects(finish(), { code: 'EXPORT_GROUP_SKU_UNCERTAIN' });
  assert.equal(attempts, 1);
  assert.equal(f.backlog.length, 1);
  assert.ok(f.sources.every(s => !s.completion));
});

test('the sibling cannot take a verified variant ID even with the same temporary SKU', async t => {
  const f = await fixture(); t.after(() => f.close());
  const id = await f.stage(); await f.worker.advance(id); f.finishProvider(); await f.worker.observe(id);
  await f.worker.finish(id, f.plans[0]!.correlation.productSku, f.writer, f.sheet);
  f.products[1]!.variants[0]!.id = f.products[0]!.variants[0]!.id!;
  await assert.rejects(f.worker.finish(id, f.plans[1]!.correlation.productSku, f.writer, f.sheet),
    { code: 'EXPORT_GROUP_VARIANT_COLLISION' });
  assert.deepEqual(f.writes, [productIds[0]]);
});

test('an unrelated uncertain design blocks the parent claim, including a stale queue snapshot', async t => {
  const f = await fixture(); t.after(() => f.close());
  const id = (await f.register()).id;
  using db = new DatabaseSync(f.filename);
  const body = { plan: { correlation: { productSku: 'prior', correlationId: 'prior' } },
    claims: { upload_design: { state: 'uncertain' } } };
  assert.throws(() => db.prepare('INSERT INTO mockupify_writer_journal(correlation_id,product_sku,body) VALUES (?,?,?)')
    .run('prior', 'prior', JSON.stringify(body)), /grouped Mockupify export requires reconciliation/);
  assert.equal(f.journal.read(id).group.batchId, null);
  assert.deepEqual(f.posts, []);
});

test('an existing uncertain operation prevents a grouped provider request', async t => {
  const f = await fixture(); t.after(() => f.close());
  using db = new DatabaseSync(f.filename);
  db.prepare('INSERT INTO mockupify_writer_journal(correlation_id,product_sku,body) VALUES (?,?,?)')
    .run('prior', 'prior', JSON.stringify({ claims: { upload_design: { state: 'uncertain' } } }));
  assert.ok(conflictingSingleExport(db, 'fixture', null, ['prior']));
  for (const state of ['acknowledged', 'uncertain']) {
    db.prepare('UPDATE mockupify_writer_journal SET export_id=20212, body=? WHERE correlation_id=?')
      .run(JSON.stringify({ exportId: 20212, batchId: null, designId: null, exportTerminal: true,
        claims: { start_export: { state } }, plan: { review: { shop: { id: 'fixture' } },
          correlation: { productSku: 'prior', correlationId: 'prior' } } }), 'prior');
    assert.ok(conflictingSingleExport(db, 'fixture', null, ['prior']));
  }
  await assert.rejects(async () => f.register(), { code: 'EXPORT_GROUP_CAPACITY' });
  assert.equal(db.prepare('SELECT COUNT(*) n FROM mockupify_export_groups').get()!.n, 0);
  assert.deepEqual(f.posts, []);
});

test('Youth shirt and sweatshirt retain distinct prices and all 30 exact variants across reordered results and restart', async t => {
  const f = await fixture(undefined, false, true);
  t.after(() => f.close());
  const start = performance.now();
  const id = await f.stage();
  assert.equal(groupedTemporarySkuOverlap(f.plans).count, 5);
  await f.worker.advance(id);
  assert.equal(f.writes.length, 0);
  f.finishProvider();
  f.detail.products.reverse();
  f.products.forEach(p => p.variants.reverse());
  await f.worker.observe(id);
  await f.worker.finish(id, '000123-235', f.writer, f.sheet);
  f.restart();
  const completed = f.journal.read(id).children[0]!;
  assert.throws(() => f.journal.updateChild(completed, {}), { code: 'EXPORT_GROUP_CHILD_CHANGED' });
  using db = new DatabaseSync(f.filename);
  const groups = groupInventory(db)!;
  assert.equal(groups.pending, id);
  assert.equal(groups.incomplete, 1);
  assert.throws(() => standingQueueRoute({ ...f.registry, groups }, shop.id, f.policy.digest), { code: 'EXPORT_GROUP_CAPACITY' });
  await f.worker.finish(id, '000123-320Y', f.writer, f.sheet);
  assert.equal(groupInventory(db)!.pending, null);
  assert.deepEqual(f.journal.read(id).children[0], completed);
  assert.deepEqual(f.sources.map(r => r.completion), ['Yes', 'Yes']);
  assert.equal(f.backlog.length, 3);
  assert.deepEqual(f.products.map(p => p.variants.length), [25, 5]);
  for (const [i, p] of f.products.entries()) for (const variant of p.variants) {
    const [color, size] = variant.selectedOptions;
    assert.equal(variant.sku, f.sources[i]!.productSku + '-' + color!.value + '-' + size!.value);
    assert.equal(variant.price, i ? '29.99' : '17.99');
  }
  assert.equal(f.posts.length, 3);
  assert.equal(f.prepared, 1);
  console.log(JSON.stringify({ scenario: 'offline Youth pair', products: 2, variants: 30, posts: f.posts.length,
    preparations: f.prepared, elapsedMs: Math.round(performance.now() - start) }));
});

test('moved or duplicate rows, missing variants, conflicting final owner and incomplete Shopify ID fail before child write', async t => {
  for (const fault of ['moved', 'duplicate', 'missing', 'otherOwner', 'incompleteId']) {
    const f = await fixture(undefined, false, true);
    t.after(() => f.close());
    const id = await f.stage();
    await f.worker.advance(id);
    f.finishProvider();
    if (fault === 'incompleteId') f.detail.products[0]!.shopifyProductId = null;
    await f.worker.observe(id);
    if (fault === 'moved') f.sources[0]!.sourceRow++;
    if (fault === 'duplicate') f.sources.push({ ...f.sources[0]!, sourceRow: 86 });
    if (fault === 'missing') f.products[0]!.variants.pop();
    if (fault === 'otherOwner') f.products[1]!.variants[0]!.sku = '000123-235-Baby Blue-Small';
    await assert.rejects(f.worker.finish(id, '000123-235', f.writer, f.sheet));
    assert.equal(f.writes.length, 0);
    assert.equal(f.backlog.length, 1);
    assert.equal(f.posts.length, 3);
    assert.equal(f.journal.pending()?.group.id, id);
  }
});

test('additive group migration is explicit, accepts repeat verification and rejects partial rollback or trigger loss', t => {
  const root = mkdtempSync(join(tmpdir(), 'group-schema-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, 'isolated.sqlite');
  const store = new Store(file);
  store.productionPipeline.release(store.productionPipeline.acquire());
  store.close();
  using db = new DatabaseSync(file);
  assert.equal(groupInventory(db), undefined);
  checkSchema(db);
  assert.equal(provisionExportGroups(db).parents, 0);
  const version = db.prepare('PRAGMA schema_version').get();
  assert.equal(provisionExportGroups(db).incomplete, 0);
  assert.deepEqual(db.prepare('PRAGMA schema_version').get(), version);
  checkSchema(db);
  db.exec('DROP TRIGGER export_group_single_dispatch_insert');
  assert.throws(() => checkSchema(db));
  assert.throws(() => groupInventory(db));
  assert.throws(() => provisionExportGroups(db));
});

test('production transport requires explicit enablement and sends a durable claimed export at most once across restart', async t => {
  const f = await fixture(undefined, false, true);
  t.after(() => f.close());
  const approved = structuredClone(f.plans);
  for (const plan of approved) {
    plan.mode = 'production';
    plan.artwork.originalRef = 'drive:fixture@revision:v1';
    plan.productionRow!.mockupAsset!.originalVersion = '1';
  }
  const id = exportGroupIdentity(approved);
  const env: NodeJS.ProcessEnv = { TEES4_MOCKUPIFY_API_KEY: 'fixture-key' };
  let attempts = 0;
  const send: typeof fetch = async (url, init) => {
    assert.equal(url, 'https://mockupify.io/api/exports/');
    assert.equal(init?.method, 'POST');
    assert.equal(init?.redirect, 'error');
    assert.deepEqual(JSON.parse(String(init?.body)), { batch: 71, colors: approved.flatMap(p => p.correlation.mockupifyColorIds) });
    using db = new DatabaseSync(f.filename, { readOnly: true });
    assert.equal(groupInventory(db)?.uncertain, 1);
    attempts++;
    throw Error('lost');
  };
  const provider = () => groupedProvider(f.store, env, () => initialTime, 60, id, () => {}, send);
  assert.throws(provider, { code: 'EXPORT_GROUP_TRANSPORT' });
  env.TEES4_SHARED_ARTWORK_EXPORT = 'true';
  const j = f.store.productionExportGroups();
  const bad = structuredClone(approved);
  bad[0]!.productionRow!.mockupAsset!.originalVersion = '2';
  assert.throws(() => j.register(bad, f.policy, initialTime), { code: 'EXPORT_GROUP_INCOMPATIBLE' });
  const parent = j.register(approved, f.policy, initialTime);
  const seed = (request: MockupifyPost) => ({
    request, requestDigest: mockupifyRequestDigest(request), state: 'acknowledged' as const, designId: null, claimedAt: initialTime,
    approval: { operation: request.operation, by: 'fixture', evidence: 'fixture', digest: parent.digest, expiresAt: initialTime + 7200000 },
  });
  const withIds = j.updateGroup({ ...parent, batchId: 71, designId: 72, claims: {
    create_batch: seed({ operation: 'create_batch', path: '/api/batches/', json: { name: parent.batchName } }),
    upload_design: seed({ operation: 'upload_design', path: '/api/designs/', fields: { ...approved[0]!.review.design,
      batch: 71, design_id: parent.designReference }, file: { name: 'review.png', type: 'image/png', sha256: assetHash } }),
  } }, { event: 'fixture' });
  const request: MockupifyPost = { operation: 'start_export', path: '/api/exports/',
    json: { batch: 71, colors: approved.flatMap(p => p.correlation.mockupifyColorIds) } };
  const group = j.claim(withIds, { request, requestDigest: mockupifyRequestDigest(request), designId: 72,
    claimedAt: initialTime, state: 'dispatching', approval: { operation: 'start_export', by: 'fixture', digest: parent.digest,
      evidence: 'fixture', expiresAt: initialTime + 7200000 } }, () => {});
  const dispatch = () => provider().send(request, undefined, { group, plans: approved, guard: () => {} });
  await assert.rejects(dispatch(), /lost/);
  f.restart();
  await assert.rejects(dispatch(), { code: 'EXPORT_GROUP_ALREADY_CLAIMED' });
  assert.equal(attempts, 1);
});

test('a pending Shopify ID stays reserved, missing child can arrive later, and a sibling never reopens', async t => {
  const f = await fixture();
  t.after(() => f.close());
  const id = await f.stage();
  await f.worker.advance(id);
  await f.worker.observe(id);
  f.finishProvider();
  const missing = f.detail.products.pop()!;
  await f.worker.observe(id);
  await f.worker.finish(id, '000123-202', f.writer, f.sheet);
  const completed = f.journal.read(id).children[0]!;
  assert.equal(f.journal.read(id).children[1]!.journal.shopifyProductGid, productIds[1]);
  f.detail.products.push({ ...missing, shopifyProductId: '888', shopifyProductGid: 'gid://shopify/Product/888' });
  await assert.rejects(f.worker.observe(id), { code: 'EXPORT_GROUP_LINKAGE' });
  f.detail.products[1] = missing;
  await f.worker.observe(id);
  await f.worker.finish(id, '000123-235', f.writer, f.sheet);
  assert.deepEqual(f.journal.read(id).children[0], completed);
  assert.equal(f.posts.length, 3);
});

test('6240 identities cannot become a group parent or a child product', async t => {
  const f = await fixture();
  t.after(() => f.close());
  const group = await f.register();
  for (const key of [{ batchId: 6240 }, { designId: 70493 }, { exportId: 20275 }]) {
    assert.throws(() => f.journal.updateGroup({ ...group, ...key }, {}), { code: 'QUARANTINED_UNSETTLED' });
  }
  const child = f.journal.read(group.id).children[0]!;
  assert.throws(() => f.journal.updateChild({ ...child, journal: { ...child.journal,
    shopifyProductGid: 'gid://shopify/Product/10537620439331' } }, {}), { code: 'QUARANTINED_UNSETTLED' });
  assert.equal(f.posts.length, 0);
});

test('a historical sheet hold cannot strand an automatically registered parent', async t => {
  const f = await fixture(); t.after(() => f.close());
  using db = new DatabaseSync(f.filename);
  db.prepare('INSERT INTO mockupify_writer_journal(correlation_id,product_sku,body) VALUES (?,?,?)')
    .run('prior', 'prior', JSON.stringify({ exportTerminal: true, claims: { start_export: { state: 'acknowledged' } } }));
  await assert.rejects(async () => f.register(), { code: 'EXPORT_GROUP_CAPACITY' });
  assert.equal(db.prepare('SELECT COUNT(*) n FROM mockupify_export_groups').get()!.n, 0);
});

test('conditional group holds final artwork until reconciled, resumes without a second export and keeps per-garment outputs', async t => {
  const original = await sharp({ create: { width: 2700, height: 100, channels: 4, background: '#00000000' } })
    .withDensity(300).png().toBuffer();
  const f = await fixture(undefined, false, false, original);
  t.after(() => f.close());
  const { receipt } = await prepareMockupifyAsset({ profile: 'Adult-3300px300dpi_Youth-2700px300dpi', artworkSku: '000123', fileId: 'fixture', version: '1',
    revisionId: 'r1', folderId: 'source', sha256: sha256(original) }, original, tmpdir(), () => initialTime, undefined, true);
  for (const p of f.plans) {
    p.artwork = { originalRef: 'drive:fixture@revision:r1', originalSha256: sha256(original), preparedSha256: sha256(original) };
    p.correlation.preparedArtworkSha256 = receipt.outputSha256;
    const asset = p.productionRow!.mockupAsset!;
    delete asset.productionSha256;
    delete asset.driveFileId;
    Object.assign(asset, { preparation: receipt, mockupSha256: receipt.outputSha256, originalVersion: '1',
      width: receipt.width, height: receipt.height, bytes: original.length });
  }
  const delivered: string[] = [];
  f.evidence.finishArtwork = async () => { throw Error('output held'); };
  const id = await f.stage();
  await f.worker.advance(id);
  await assert.rejects(f.worker.finish(id, '000123-202', f.writer, f.sheet), { code: 'EXPORT_GROUP_CHILD_UNVERIFIED' });
  f.finishProvider();
  await f.worker.observe(id);
  await assert.rejects(f.worker.finish(id, '000123-202', f.writer, f.sheet), /output held/);
  assert.equal(f.writes.length, 0);
  f.restart();
  f.sources[0]!.sourceRow = 83; // moved after provider reconciliation and restart
  f.evidence.finishArtwork = async journal => {
    assert.ok(journal.exportTerminal && journal.skuHandoff && journal.shopifyProductGid);
    assert.deepEqual(reconciledPreparation(journal), receipt);
    assert.throws(() => reconciledPreparation({ ...journal, exportTerminal: false }));
    assert.throws(() => reconciledPreparation({ ...journal, exportId: 12345 }));
    assert.throws(() => reconciledPreparation({ ...journal, claims: {
      start_export: { ...journal.claims.start_export!, state: 'uncertain' } } }));
    assert.throws(() => reconciledPreparation({ ...journal, shopifyProductGid: 'gid://shopify/Product/99999' }));
    const sku = journal.plan.correlation.productSku;
    delivered.push(sku);
    return { driveFileId: 'finished-' + sku, productionSha256: sha256(sku) };
  };
  for (const sku of ['000123-202','000123-235']) await f.worker.finish(id, sku, f.writer, f.sheet);
  assert.deepEqual(delivered, ['000123-202','000123-235']);
  assert.deepEqual(f.posts.map(p => p.operation), ['create_batch','upload_design','start_export']);
  assert.deepEqual(f.sources.map(r => r.completion), ['Yes','Yes']);
  assert.equal(f.journal.read(id).children.every(c => c.finishedArtwork?.productionSha256 === sha256(c.journal.plan.correlation.productSku)), true);
});

test('grouped Shopify leading space verifies only the same uploaded paragraph and designer', async () => {
  const [child, sibling] = await plans(false, true);
  const text = 'Winter lights.\n\nDesigned by Fixture Designer';
  const plan = child!.review;
  plan.designerAttribution = 'Fixture Designer';
  plan.design.description = text;
  plan.product.descriptionHtml = '<p>' + text + '</p>';
  const live = ' ' + text;
  assert.equal(matchesGroupedDescription(plan, live), true);
  assert.equal(matchesGroupedDescription(plan, plan.product.descriptionHtml), true);
  for (const wrong of [live.replace('Winter', 'Spring'), ' Winter lights.', live.replace('Designer', 'Other'),
    ' ' + live, text, live + ' ', ' <p>' + text + '</p>', undefined]) {
    assert.equal(matchesGroupedDescription(plan, wrong), false);
  }
  const other = sibling!.review;
  other.designerAttribution = plan.designerAttribution;
  other.design.description = text.replace('Winter', 'Summer');
  other.product.descriptionHtml = '<p>' + other.design.description + '</p>';
  assert.equal(matchesGroupedDescription(other, ' ' + other.design.description), true);
  assert.equal(matchesGroupedDescription(plan, ' ' + other.design.description), false);
  assert.equal(matchesGroupedDescription(other, live), false);
  assert.equal(matchesGroupedDescription({ ...plan, designerAttribution: 'Other' }, live), false);
  assert.equal(matchesGroupedDescription({ ...plan, product: other.product }, live), false);
  assert.equal(matchesGroupedDescription({ ...plan, expectedInitialDescription: {
    ...plan.expectedInitialDescription!, text: other.design.description } }, live), false);
});

const sandbox = Reflect.get(globalThis, Symbol.for('tees4.isolated.group')) === true;
for (const family of sandbox ? adults : [undefined]) {
for (const fault of family ? ['none','revision','supplier','identity','uncertain'] : ['none']) {
test(family ? 'isolated four-row '+family.art+' '+fault :
  'scheduled group rehearses native maintenance and recovers lost publication acknowledgement', async t => {
  const f = await fixture(undefined, true, false, undefined, family);
  t.after(() => f.close());
  const held = new Map<number, string>();
  const originalVariants = f.products.map(p => new Map(p.variants.map(v => [v.id, structuredClone(v.selectedOptions)])));
  const heldRows = family ? [
    { ...f.sources[0]!, sourceRow:family.rows[0], productSku:family.art+'-202', garment:'Adult Shirt', rawColors:family.codes[0] },
    { ...f.sources[0]!, sourceRow:family.rows[3], productSku:family.art+'-213', garment:"Women's Shirt", rawColors:family.codes[3] },
  ] : [];
  const selected = f.queue();
  if (family) {
    f.sources.push(...structuredClone(heldRows));
    const queue = f.queue();
    const families = sharedArtworkCandidates(queue);
    assert.equal(families.length, 1);
    const mappings = new Map([10681,10683].flatMap((templateId,i) => Object.entries(style(i)).map(([code,[,name]]) =>
      [templateId+':'+code, {templateId,code,mockupifyColorName:name,approvedBy:'Fixture',evidence:'Synthetic'}] as const)));
    if (fault === 'supplier') mappings.delete('10681:50');
    const chosen = await prepareGroupTurn(queue.ordered, families, async entries => {
      for (const entry of entries) {
        try {
          const id = entry.templateId!;
          const {chosen} = resolveStandingPhaseCColors(entry.row, id, f.catalog, mappings);
          const plan = f.plans.find(p => p.source.productSku === entry.productSku)!;
          assert.equal(plan.correlation.mockupifyTemplateId,id);
          assert.deepEqual(chosen.map(c=>c.color),plan.catalogColors);
          for (const {color} of chosen) {
            assert.equal(color.price,id===10681?'33.99':'21.99');
            assert.equal(color.sizes.length,id===10683?8:['Black','Heather Graphite','Navy'].includes(color.name)?9:7);
          }
        } catch(error) {
          if (!(error instanceof WorkerError) || error.code !== 'SUPPLIER_COLOR_CODE_MAPPING_REQUIRED') throw error;
          held.set(entry.row.sourceRow,error.code);
          return {colorHold:entry};
        }
      }
      return entries;
    });
    if (fault === 'supplier') {
      assert.equal(held.get(family.rows[1]),'SUPPLIER_COLOR_CODE_MAPPING_REQUIRED');
      assert.equal(chosen,undefined);
      assert.equal(f.posts.length,0);
      return;
    }
    assert.deepEqual([...held.keys()],[family.rows[0],family.rows[3]]);
    assert.deepEqual(chosen?.map(e=>e.row.sourceRow),family.rows.slice(1,3));
    selected.ordered = chosen!;
    const original = {id:'fixture-'+family.art,revision:fault==='revision'?'fixture-v3':'fixture-v2',bytes:Buffer.from(png)};
    f.evidence.verifyArtwork = async plan => {
      const pin = originalFromPlan(plan);
      if (pin.revisionId !== original.revision) throw new WorkerError('ARTWORK_REVISION_CHANGED','Fixture revision changed');
      assert.equal(pin.fileId,original.id);
      assert.equal(pin.version,'2');
      assert.equal(plan.artwork.originalSha256,sha256(original.bytes));
      assert.equal(plan.artwork.preparedSha256,sha256(png));
    };
  }
  const destinations = Array.from({length: 6}, (_, i) => 'gid://shopify/Publication/' + (i + 1));
  const applied: string[] = [];
  const bases = f.products.map(p => p.descriptionHtml);
  for (const product of f.products) Object.assign(product, { publicationIds: [] });
  f.evidence.rehearsal = {
    policy: gid => ({ garment: sandbox ? (gid === productIds[0] ? '320' : '202ls') : gid === productIds[0] ? '202' : '235', spangle: !sandbox && gid === productIds[0],
      fragment: '<!-- fixture -->', separator: ' ', destinations }),
    apply: async (step, target) => {
      const product = f.products.find(p => p.id === target.id)!;
      assert.ok(product.tags.includes('adjust'));
      assert.ok(product.variants.every(v => v.sku?.startsWith(family ? family.art+'-' : '000123-')));
      Object.assign(product, target);
      applied.push(step);
      if (applied.length === 2) throw Error('lost publication acknowledgement');
    },
  };
  f.release();
  let prepared = 0;
  let owner: object | undefined;
  const cycle = () => runSharedArtworkCycle({
    store: f.store, policy: f.policy, clock: () => f.now, provider: f.provider, evidence: f.evidence,
    writer: f.writer, sheet: f.sheet, readRegistry: () => f.registry, select: () => selected,
    prepareOnce: async rows => { assert.ok(owner); assert.equal(rows.length, 2); prepared++; return png; },
    planRow: async (row, asset) => {
      assert.equal(asset, png);
      return f.plans.find(plan => plan.source.productSku === row.productSku)!;
    },
    readPrepared: async () => assert.fail('No second upload'),
    coordinate: async <T>(_endpoint: string, body: object) => {
      const request = (body as { requests: Record<string, { developerMetadata?: object }>[] }).requests[0]!;
      if (request.createDeveloperMetadata) {
        assert.equal(owner, undefined);
        owner = request.createDeveloperMetadata.developerMetadata!;
        return { replies: [{ createDeveloperMetadata: { developerMetadata: owner } }] } as T;
      }
      assert.ok(owner);
      const released = owner;
      owner = undefined;
      return { replies: [{ deleteDeveloperMetadata: { deletedDeveloperMetadata: [released] } }] } as T;
    },
  });
  if (fault === 'revision') {
    await assert.rejects(cycle(),{code:'ARTWORK_REVISION_CHANGED'});
    assert.equal(f.posts.length,0);
    assert.equal(owner,undefined);
    return;
  }
  const started = await cycle();
  assert.ok(started.acquired && !started.value.group.terminal);
  assert.equal(owner, undefined);
  assert.equal(groupedTemporarySkuOverlap(f.plans).count, family?.overlap ?? 32);
  f.finishProvider();
  if (fault === 'identity') {
    Object.assign(f.detail.products[1]!,{shopifyProductGid:productIds[0],shopifyProductId:'8101'});
    await assert.rejects(cycle(),{code:'EXPORT_GROUP_LINKAGE'});
    assert.equal(f.writes.length,0);
    assert.equal(f.backlog.length,1);
    assert.equal(owner,undefined);
    return;
  }
  f.detail.products.reverse();
  await assert.rejects(cycle(), /lost publication acknowledgement/);
  assert.equal(owner, undefined);
  assert.equal(f.backlog.length, 1);
  assert.ok(f.products[0]!.tags.includes('adjust'));
  assert.equal(f.journal.read(started.value.group.id).children[0]?.maintenance?.receipts[2]?.verifiedAt, undefined);
  const prior = f.journal.read(started.value.group.id);
  assert.equal(prior.group.exportId,301);
  assert.equal(prior.group.claims.start_export?.state,'acknowledged');
  assert.ok(prior.children.every(c=>!c.journal.trackedCompletion?.completedAt));
  assert.ok(f.sources.every(row=>row.completion===null));
  f.restart();
  f.release();
  if (fault === 'uncertain') {
    f.setSourceWriteBlocked(true);
    await assert.rejects(cycle(),{code:'MASTER_INPUT_COORDINATION_WRITE_UNCERTAIN'});
    assert.ok(owner);
    assert.ok(f.journal.read(prior.group.id).children.every(c=>!c.journal.trackedCompletion?.completedAt));
    assert.deepEqual(f.sources.slice(2),heldRows);
    assert.equal(f.posts.filter(p=>p.operation==='start_export').length,1);
    return;
  }
  if (sandbox) {
    // Acknowledged no-op, not a thrown transport error. An uncertain request
    // would correctly fence the workbook and forbid this automatic restart.
    const put = f.sheet.putCells;
    let ignoredWrites = 0;
    f.sheet.putCells = async () => { ignoredWrites++; };
    try { await assert.rejects(cycle(), {code:'MASTER_INPUT_COMPLETION_WRITE_UNVERIFIED'}); }
    finally { f.sheet.putCells = put; }
    assert.equal(ignoredWrites,1);
    assert.equal(owner,undefined);
    const partial = f.journal.read(prior.group.id);
    assert.equal(partial.children.filter(c=>c.journal.trackedCompletion?.backlogVerifiedAt).length,1);
    assert.ok(partial.children.every(c=>!c.journal.trackedCompletion?.completedAt));
    assert.ok(f.sources.every(row=>row.completion===null));
    f.restart();
    f.release();
  }
  const result = await cycle();
  assert.ok(result.acquired);
  assert.equal(prepared, 1);
  assert.deepEqual(applied, ['content', 'publication', 'content', 'publication']);
  assert.equal(f.posts.filter(p => p.operation === 'start_export').length, 1);
  assert.equal(f.writes.length, 2);
  assert.equal(f.products.flatMap(p => p.variants).length, family ? family.counts[0]+family.counts[1] : 76);
  for (const [i, product] of f.products.entries()) {
    if (family) assert.equal(product.variants.length,family.counts[i]);
    assert.equal(product.descriptionHtml, bases[i] + ' <!-- fixture -->');
    assert.deepEqual(product.tags, ['test', 'audit']);
    assert.deepEqual(Reflect.get(product, 'publicationIds'), destinations);
    assert.equal(product.variants[0]?.selectedOptions[1]?.value, 'X-Small');
    assert.equal(product.variants[0]?.price, sandbox ? (i===0?'33.99':'21.99') : i === 0 ? '22.99' : '17.99');
    assert.equal(new Set(product.variants.map(v=>v.id)).size,originalVariants[i]!.size);
    for (const variant of product.variants) {
      const options = originalVariants[i]!.get(variant.id)!;
      assert.deepEqual(variant.selectedOptions, options);
      const values = options.filter(o=>!sandbox || o.name==='Color').map(o=>o.value);
      assert.equal(variant.sku,[f.plans[i]!.source.productSku,...values].join('-'));
    }
    assert.ok(f.backlog.some(row => row[5] === product.id && row[7] === 'Yes'));
    assert.equal(f.sources[i]!.completion, 'Yes');
    const receipts: {verifiedAt?: number}[] | undefined = result.value.children[i]?.maintenance?.receipts;
    assert.equal(receipts?.length, 4);
    assert.ok(receipts?.every(r => r.verifiedAt !== undefined));
  }
  const large = f.products[0]!.variants.find(v => v.selectedOptions[1]!.value === '2X-Large')!;
  assert.equal(large.price, sandbox ? '38.99' : '24.99');
  assert.equal(Reflect.get(large, 'compareAtPrice'), sandbox ? '46.99' : '29.99');
  assert.equal(f.journal.pending(), undefined);
  if (sandbox) {
    assert.equal(owner,undefined);
    assert.deepEqual(f.sources.slice(2),heldRows);
    assert.deepEqual(f.posts.map(p=>p.operation),['create_batch','upload_design','start_export']);
    assert.deepEqual([...f.writes].sort(),productIds);
    assert.equal(f.backlog.length,3);
    const lease = f.store.productionPipeline.acquire();
    try { f.store.productionPipeline.guard(lease); } finally { f.store.productionPipeline.release(lease); }
    const final = f.journal.read(prior.group.id);
    assert.equal(final.group.terminal,true);
    assert.equal(final.group.exportId,301);
    assert.deepEqual(final.group.claims,prior.group.claims);
    for (const c of final.children) {
      const receipt = c.journal.trackedCompletion!;
      assert.ok(receipt.firstVerifiedAt && receipt.backlogVerifiedAt && receipt.completedAt);
      const index = f.plans.findIndex(p=>p.source.productSku===c.journal.plan.source.productSku);
      assert.equal(c.journal.shopifyProductGid,productIds[index]);
      console.log('fixture receipt',c.journal.plan.source.productSku,c.journal.shopifyProductGid,f.products[index]!.variants.length);
    }
    console.log('FOUR ROW PASS', family!.art);
  }
});
}
}

test('scheduled group may prepare assets but cannot claim an export with unresolved Hextom ownership', async t => {
  const { runProductCycle } = await import('../src/production-schedule.js');
  const f = await fixture();
  t.after(() => f.close());
  const id = await runProductCycle(() => f.stage());
  await assert.rejects(runProductCycle(() => f.worker.advance(id)), {code:'HEXTOM_PRODUCT_CONFLICT'});
  const group = f.journal.read(id).group;
  assert.equal(group.claims.start_export, undefined);
  assert.equal(group.exportId, null);
});

test('upload uncertainty preserves bounded HTTP evidence across restart without a second POST', async t => {
  for (const status of [null, 400, 429, 503, 201]) {
    const f = await fixture();
    t.after(() => f.close());
    const id = (await f.register()).id;
    await f.worker.advance(id);
    let sent = 0;
    const uuid = '10000000-0000-0000-0000-000000000001';
    f.provider.send = async (_, __, dispatch) => {
      sent++;
      dispatch.observeHttp!('sending');
      if (!status) throw new DOMException('secret', 'TimeoutError');
      dispatch.observeHttp!('response', new Response('secret', { status, headers: {
        'x-request-id': status === 400 ? uuid : 'secret', 'set-cookie': 'secret' } }));
      if (status === 201) dispatch.observeHttp!('decoding');
      throw Error('secret');
    };
    await assert.rejects(f.worker.advance(id, png), { code: 'EXPORT_GROUP_UNCERTAIN' });
    f.restart();
    await assert.rejects(f.worker.advance(id, png), { code: 'EXPORT_GROUP_UNCERTAIN' });
    assert.equal(sent, 1);
    using db = new DatabaseSync(f.filename, { readOnly: true });
    const row = db.prepare('SELECT body FROM mockupify_export_group_events WHERE group_id=? ORDER BY sequence DESC LIMIT 1').get(id)!;
    const event = JSON.parse(String(row.body));
    assert.equal(event.event, 'uncertain');
    assert.equal(event.diagnostic.status, status);
    assert.equal(event.diagnostic.timeout, !status);
    assert.equal(event.diagnostic.phase, !status ? 'sending' : status === 201 ? 'decoding' : 'response');
    assert.equal(event.diagnostic.requestId, status === 400 ? uuid : null);
    assert.equal(event.diagnostic.requestDigest, f.journal.read(id).group.claims.upload_design!.requestDigest);
    assert.ok(!String(row.body).includes('secret'));
  }
});

for (const status of [413, 422, 429, 503, null]) {
  test('durable upload isolation respects capacity and reservations for HTTP ' + status, async t => {
    const f = await fixture(undefined, false, true);
    t.after(() => f.close());
    const plans = structuredClone(f.plans);
    for (const plan of plans) {
      plan.mode = 'production';
      plan.artwork.originalRef = 'drive:fixture@revision:v1';
      plan.productionRow!.mockupAsset!.originalVersion = '1';
    }
    const j = f.store.productionExportGroups();
    const parent = j.register(plans, f.policy, initialTime);
    const guard = () => {};
    const dispatch = (group: typeof parent, request: MockupifyPost) => {
      const requestDigest = mockupifyRequestDigest(request);
      const claimed = j.claim(group, { request, requestDigest, designId: null, claimedAt: initialTime, state: 'dispatching',
        approval: { operation: request.operation, by: 'fixture', evidence: 'fixture', digest: parent.digest, expiresAt: initialTime + 7200000 } }, guard);
      j.beginTransport(claimed, request.operation, requestDigest, guard);
      return claimed;
    };
    const created = dispatch(parent, { operation: 'create_batch', path: '/api/batches/', json: { name: parent.batchName } });
    const ready = j.updateGroup({ ...created, batchId: 71, claims: {
      create_batch: { ...created.claims.create_batch!, state: 'acknowledged' } } },
      { event: 'acknowledged', operation: 'create_batch', remote: 71, at: initialTime });
    const upload = dispatch(ready, { operation: 'upload_design', path: '/api/designs/',
      fields: { ...plans[0]!.review.design, batch: 71, design_id: parent.designReference },
      file: { name: 'review.png', type: 'image/png', sha256: assetHash } });
    const claim = upload.claims.upload_design!;
    const held = j.updateGroup({ ...upload, claims: { ...upload.claims, upload_design: { ...claim, state: 'uncertain' } } },
      { event: 'uncertain', operation: 'upload_design', at: initialTime, diagnostic: {
        requestDigest: claim.requestDigest, phase: status ? 'response' : 'sending', timeout: !status, status } });
    f.restart();
    const restored = f.store.productionExportGroups();
    using db = new DatabaseSync(f.filename);
    const inventory = groupInventory(db)!;
    assert.equal(inventory.reservations.length, 2);
    assert.deepEqual(restored.read(parent.id).group, held);
    if (status !== 413 && status !== 422) {
      assert.equal(restored.pending()?.group.id, parent.id);
      assert.equal(inventory.uncertain, 1);
      return;
    }
    assert.equal(restored.pending(), undefined);
    assert.equal(inventory.quarantined.length, 1);
    assert.equal(inventory.quarantined[0]!.batch, 71);
    assert.throws(() => restored.register(plans, f.policy, initialTime), { code: 'QUARANTINED_UNSETTLED' });
    assert.throws(() => restored.updateGroup(held, {}), { code: 'QUARANTINED_UNSETTLED' });
    const other = structuredClone(plans);
    for (const p of other) {
      const sku = p.source.productSku!.replace('000123-', '000456-');
      Object.assign(p.source, { sourceRow: p.source.sourceRow + 40, productSku: sku, artworkSku: '000456' });
      Object.assign(p.correlation, mockupifyCorrelation(masterInput.spreadsheetId, sku),
        { sourceRow: p.source.sourceRow, productSku: sku, artworkSku: '000456' });
      p.sourceEvidence = mockupifyDigest([masterInput, [p.source]]);
      p.artwork.originalRef = 'drive:other@revision:v1';
      p.artwork.originalSha256 = 'b'.repeat(64);
      p.productionRow!.mockupAsset!.driveFileId = 'fixture-other';
    }
    const next = restored.register(other, f.policy, initialTime);
    assert.equal(restored.pending()?.group.id, next.id);
    assert.equal(groupInventory(db)!.reservations.length, 4);
    assert.deepEqual(restored.read(parent.id).group, held);
    db.prepare("UPDATE mockupify_export_group_events SET body=json_set(body,'$.at',0) WHERE sequence=1").run();
    assert.throws(() => groupInventory(db), /QUARANTINE_DRIFT/);
  });
}

test('group duplicate scan shares one index pair and catches a conflict on only the second garment', async () => {
  const children = await plans(false, true);
  const catalog = new CandidateIdentityCatalog(':memory:');
  const updatedAt = new Date(initialTime - 10000).toISOString();
  const other: ProductRead = { id: 'gid://shopify/Product/91', title: 'Unrelated', handle: 'other',
    productType: 'Other', vendor: 'Other', options: [], tags: [], status: 'ACTIVE', createdAt: updatedAt, updatedAt, publishedAt: null,
    variants: [{ id: 'gid://shopify/ProductVariant/91', sku: 'unrelated', selectedOptions: [] }] };
  let indexes = 0;
  const reader = {
    verifyShop: async () => ({ ...shop, scopes: ['read_products'], apiVersion: '2026-10' }),
    product: async () => structuredClone(other),
    catalog: async (report?: (pages: number, count: number) => void) => {
      indexes++;
      report?.(1, 1);
      return [{ id: other.id, updatedAt: other.updatedAt }];
    },
    changedVariantOwners: async () => [],
    variantSkuPrefixOwners: async (prefixes: readonly string[]) => {
      for (const plan of children) assert.ok(prefixes.includes(plan.correlation.productSku));
      return [];
    },
  };
  const check = () => checkGroupDuplicates(children, null, reader, () => initialTime, withoutBatchStages, { catalog, shopify: reader });
  try {
    assert.equal(await check(), true);
    assert.equal(indexes, 2);
    other.title = children[1]!.review.product.title!;
    other.updatedAt = new Date(initialTime - 1000).toISOString();
    assert.equal(await check(), false);
    assert.equal(indexes, 4);
    children[1]!.review.shop = { ...children[1]!.review.shop, id: 'gid://shopify/Shop/88' };
    await assert.rejects(check(), { code: 'SHOPIFY_SHOP_MISMATCH' });
    assert.equal(indexes, 4);
  } finally { catalog.close(); }
});

test('group original reuse is byte checked, revision scoped and isolated from caller mutation', async () => {
  const bytes = Buffer.from('original');
  const file = { id:'file', name:'source.png', mimeType:'image/png', parents:['folder'], driveId:null, version:'1',
    revisionId:'rev', sha256Checksum:sha256(bytes), size:bytes.length, modifiedTime:null, owners:[], canDownload:true,
    artworkSkus:[], artworkRoles:[], artworkVariations:[], attributions:[], reportedDimensions:null };
  let reads = 0;
  const read = groupOriginalDownload(async () => { reads++; return Buffer.from(bytes); });
  (await read('folder',file)).fill(0);
  assert.deepEqual(await read('folder',file),bytes);
  assert.equal(reads,1);
  await read('folder',{ ...file, revisionId:'rev2' });
  await read('folder',{ ...file, revisionId:null });
  await read('folder',{ ...file, revisionId:null });
  assert.equal(reads,4);
  await assert.rejects(read('folder',{...file,sha256Checksum:'0'.repeat(64)}));
});
