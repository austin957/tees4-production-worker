import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { inspectArtworkPng } from '../src/artwork-png.js';
import { googleDriveArtwork } from '../src/google-drive-artwork.js';
import { mockupifyCorrelation, readApprovedMockupifyConfig } from '../src/mockupify-preparation.js';
import { mockupifyReadOnly } from '../src/mockupify-readonly.js';
import { WorkerError } from '../src/model.js';
import { runProductionCommand } from '../src/production-cli.js';
import { runArtworkCommand } from '../src/production-artwork-cli.js';
import { discoverProduction } from '../src/production-discovery.js';
import { maxDiscoveryAgeMs, prepareProduction, preparationStatus } from '../src/production-preparation.js';
import { readPreparationEvidence } from '../src/production-preparation-input.js';
import { ProductionQueue } from '../src/production-queue.js';
import { readProductionRegistry } from '../src/production-registry.js';
import type { ProductionRegistry } from '../src/production-registry.js';
import { masterInput } from '../src/sheets.js';
import type { ProductRead } from '../src/shopify-readonly.js';
import { shopifyRecoverySchema, shopifySkuSchema } from '../src/store-schema.js';
import { Store } from '../src/store.js';
import { env as mockupifyEnv, FakeMockupify, initialTime, input, png, productGid, review, shop } from './mockupify-writer-fixture.js';

const sku = input.source.productSku!;

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'tees4-prepare-'));
  const queuePath = join(root, 'queue.sqlite');
  const workerPath = join(root, 'worker.sqlite');
  const evidenceFile = join(root, 'evidence.json');
  const queue = new ProductionQueue(queuePath);
  new Store(workerPath).close();
  t.after(() => { queue.close(); rmSync(root, { recursive: true, force: true }); });
  const api = new FakeMockupify();
  api.rows[0]!.description = review.design.description;
  const state = {
    now: initialTime, shopifyReads: 0, products: [] as ProductRead[],
    registry: { bindings: [], exports: [], dispatches: [] } as ProductionRegistry,
  };
  const eligibilityEntry = {
    productSku: sku, artworkSku: input.source.artworkSku, sheetArtworkName: input.source.sheetArtworkName,
    designerAttribution: review.designerAttribution, supplierColors: input.supplierColors,
    artwork: { ...input.png, originalPath: './original.png', preparedPath: './prepared.png' },
    expectedShopifyTitle: { value: review.product.title, evidence: 'Fixture metadata note' },
  };
  writeFileSync(join(root, 'original.png'), png);
  writeFileSync(join(root, 'prepared.png'), png);
  writeFileSync(evidenceFile, JSON.stringify({ schemaVersion: 1, assignments: [eligibilityEntry] }));
  const evidence = {
    shopId: shop.id,
    readSource: async () => structuredClone(api.rows),
    readRegistry: () => structuredClone(state.registry),
    readQueue: () => queue.snapshot(),
    shopify: {
      async verifyShop() { return { ...shop, scopes: ['read_products'], apiVersion: '2026-10' }; },
      async catalog(progress?: (pages: number, products: number) => void) {
        state.shopifyReads++;
        progress?.(1, state.products.length);
        return state.products.map(({ id, updatedAt }) => ({ id, updatedAt }));
      },
      async product(id: string) { return state.products.find(product => product.id === id)!; },
    },
    mockupify: () => mockupifyReadOnly(mockupifyEnv, async (input, init) => {
      const url = new URL(String(input));
      assert.equal(url.origin, 'https://mockupify.io');
      assert.equal(init?.method, 'GET');
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer fixture-key');
      const simulation = new URL(url.pathname + url.search, 'https://mockupify.invalid');
      return api.fetch(simulation, { ...init, headers: { authorization: 'Bearer mockupify-simulation' } });
    }),
    inputs: readPreparationEvidence(evidenceFile),
    approved: readApprovedMockupifyConfig(),
    exportMarginMinutes: 30,
  };
  const discover = () => discoverProduction(queue, evidence, () => state.now);
  const prepare = (override: Partial<typeof evidence> = {}) => prepareProduction(sku, { ...evidence, ...override }, () => state.now);
  const offline = () => {
    const snapshot = queue.snapshot();
    const sources = queue.readSourceObservations(snapshot.items.flatMap(item => item.source ? [item.source.digest] : []));
    return preparationStatus(snapshot, state.registry, evidence.inputs, evidence.approved, state.now, sources, 4);
  };
  const env = { TEES4_DATABASE: workerPath, TEES4_PRODUCTION_QUEUE_DATABASE: queuePath,
    TEES4_PRODUCTION_PREPARATION_EVIDENCE: evidenceFile };
  return { api, root, queue, workerPath, queuePath, evidence, state, prepare, discover, offline, env };
}

test('prepares the exact plan twice using GET-only Mockupify evidence and leaves both databases unchanged', async t => {
  const { api, queuePath, workerPath, state, prepare, discover, evidence, offline } = fixture(t);
  await discover();
  assert.equal(offline().preparationCounts.READY_FOR_PREPARATION, 1);
  const before = [readFileSync(queuePath), readFileSync(workerPath)];
  const first = await prepare({ readRegistry: () => readProductionRegistry(workerPath, shop.id, true) });
  state.now += 1000;
  const again = await prepare({ readRegistry: () => readProductionRegistry(workerPath, shop.id, true) });
  assert.equal(first.planDigest, again.planDigest);
  assert.deepEqual(first.plan, again.plan);
  assert.equal(first.executionAuthorized, false);
  assert.equal(first.dispatchEvidenceMustBeRefreshed, true);
  assert.equal(first.state, 'AWAITING_OWNER_REVIEW');
  assert.equal(first.plan.expectedShopify.productId, null);
  assert.equal(first.plan.expectedShopify.shopId, shop.id);
  assert.equal(first.plan.expectedShopify.title?.value, review.product.title);
  assert.equal(first.plan.source.productSku, sku);
  assert.deepEqual(first.plan.colors.map(({ code, sizes, mockupifyColorId }) => [code, sizes, mockupifyColorId]),
    [['50', ['M'], 11], ['00', ['M'], 12]]);
  assert.equal(first.plan.mappings.template.id, 10779);
  assert.deepEqual(first.plan.mockupify.correlation.mockupifyColorIds, [11, 12]);
  assert.equal(state.shopifyReads, 6);
  assert.ok(api.requests.every(request => request.startsWith('GET ')));
  assert.equal(api.posts.length, 0);
  assert.deepEqual([readFileSync(queuePath), readFileSync(workerPath)], before);
  state.now = Date.parse('2026-01-02T22:20:00Z');
  const protectedResult = await prepare(evidence);
  assert.equal(protectedResult.writeDeferral?.code, 'MOCKUPIFY_WINDOW');
  assert.equal(protectedResult.planDigest, first.planDigest);
});

test('reports missing artwork and rejects a changed original file or stale source row', async t => {
  const { api, root, prepare, discover, evidence, offline } = fixture(t);
  await discover();
  const saved = evidence.inputs.get(sku)!;
  evidence.inputs.clear();
  assert.equal(offline().preparationCounts.MISSING_ARTWORK, 1);
  await assert.rejects(prepare(), { code: 'PREPARATION_ARTWORK_REQUIRED' });
  evidence.inputs.set(sku, saved);
  api.rows[0]!.description = 'Changed Master Input evidence';
  await assert.rejects(prepare(), { code: 'PREPARATION_SOURCE_CHANGED' });
  api.rows[0]!.description = review.design.description;
  writeFileSync(join(root, 'original.png'), Buffer.concat([png, Buffer.from('changed')]));
  await assert.rejects(prepare(), { code: 'PREPARATION_ORIGINAL_ARTWORK_MISMATCH' });
  assert.deepEqual(api.requests, []);
});

test('requires explicit garment and color mappings and verifies their current catalog identity', async t => {
  const { api, discover, prepare, offline } = fixture(t);
  api.rows[0]!.garment = 'Unsupported fixture garment';
  await discover();
  assert.equal(offline().preparationCounts.MISSING_GARMENT_MAPPING, 1);
  await assert.rejects(prepare(), { code: 'PREPARATION_GARMENT_UNMAPPED' });
  api.rows[0]!.garment = input.source.garment;
  await discover();
  api.catalog.find(entry => entry.id === 10779)!.colors[0]!.id = 123;
  await assert.rejects(prepare(), { code: 'MOCKUPIFY_PREPARATION_BLOCKED' });
  assert.equal(api.posts.length, 0);
});

test('a fresh possible Shopify duplicate blocks despite a previously complete negative scan', async t => {
  const { state, prepare, discover, api } = fixture(t);
  await discover();
  const timestamp = new Date(initialTime).toISOString();
  state.products.push({
    id: productGid, title: review.product.title, handle: 'unrelated-handle', vendor: '', status: 'ARCHIVED',
    tags: [], productType: '', createdAt: timestamp, updatedAt: timestamp, publishedAt: null, options: [],
    variants: [{ id: 'gid://shopify/ProductVariant/1', sku: 'external-sku', selectedOptions: [] }],
  });
  await assert.rejects(prepare(), { code: 'PREPARATION_SHOPIFY_DUPLICATE' });
  assert.deepEqual(api.requests, []);
});

test('blocks stale and incomplete discovery and failed fresh Shopify reads', async t => {
  const { state, prepare, discover, evidence, offline, queue } = fixture(t);
  await discover();
  state.now += maxDiscoveryAgeMs;
  assert.equal(offline().preparationCounts.BLOCKED_BY_SHOPIFY_EVIDENCE, 1);
  assert.equal(offline().discoveryIssue, 'PREPARATION_SCAN_STALE');
  await assert.rejects(prepare(), { code: 'PREPARATION_SCAN_STALE' });
  await discover();
  const failed = { ...evidence.shopify, async catalog(): Promise<never> {
    throw new WorkerError('SHOPIFY_PAGINATION', 'Fixture paging failure');
  } };
  await assert.rejects(prepare({ shopify: failed }), { code: 'SHOPIFY_PAGINATION' });
  queue.begin(shop.id);
  await assert.rejects(prepare(), { code: 'PREPARATION_SCAN_INCOMPLETE' });
});

test('blocks unresolved Mockupify records locally and active export evidence through GET', async t => {
  const { api, workerPath, state, discover, prepare, offline } = fixture(t);
  await discover();
  const store = new Store(workerPath);
  try {
    const simulated = await api.writer(store).prepare(input, review, png);
    const unresolved = { ...simulated, plan: { ...simulated.plan, mode: 'production' as const }, exportStatus: 'pending' as const };
    state.registry.exports = [{ journal: unresolved, history: [] }];
    assert.equal(offline().preparationCounts.BLOCKED_BY_MOCKUPIFY_OPERATIONS, 1);
    await assert.rejects(prepare(), { code: 'PREPARATION_EXISTING_MOCKUPIFY_OPERATION' });
    state.registry.exports = [{ journal: { ...unresolved, exportStatus: 'unobserved' }, history: [] }];
    assert.equal(offline().preparationCounts.AWAITING_OWNER_REVIEW, 1);
    await assert.rejects(prepare(), { code: 'PREPARATION_EXISTING_REVIEW' });
  } finally {
    store.close();
  }
  state.registry.exports = [];
  const correlation = mockupifyCorrelation(masterInput.spreadsheetId, sku);
  const batch = { id: 919, name: correlation.batchName, designs_count: 1 };
  const design = { id: 43, title: 'Export fixture', batch: 919, batch_name: correlation.batchName,
    design_id: correlation.designReference, created: new Date(initialTime).toISOString() };
  api.exports.push(api.makeExport(batch, design, [11]));
  await assert.rejects(prepare(), { code: 'PREPARATION_MOCKUPIFY_RECONCILIATION_REQUIRED' });
  assert.equal(api.posts.length, 0);
});

test('a permanent Shopify recovery claim blocks preparation and status is offline and concise', async t => {
  const { api, state, discover, prepare, env, workerPath } = fixture(t);
  await discover();
  const store = new Store(workerPath);
  try {
    const registered = store.createProductBinding({
      spreadsheetId: masterInput.spreadsheetId, rowNumber: api.rows[0]!.sourceRow, productSku: sku,
      artworkSku: api.rows[0]!.artworkSku!, shopId: shop.id, productId: productGid,
    }, 'Fixture', { id: productGid } as ProductRead, initialTime);
    store.recordProductBindingReview(registered.id, { event: 'approved', by: 'Fixture', at: initialTime, source: 'Fixture review' });
  } finally {
    store.close();
  }
  using db = new DatabaseSync(workerPath);
  db.exec(shopifySkuSchema + shopifyRecoverySchema);
  db.prepare("INSERT INTO shopify_recovery_approvals VALUES (1, 'prior-recovery', '{}')").run();
  db.prepare("INSERT INTO shopify_recovery_dispatches VALUES ('prior-recovery', ?, ?, 1, '{}')").run(shop.id, productGid);
  db.prepare("INSERT INTO shopify_recovery_events(operation_id, body) VALUES ('prior-recovery', ?)")
    .run(JSON.stringify({ event: 'verified_complete' }));
  const before = readFileSync(workerPath);
  const readRegistry = () => readProductionRegistry(workerPath, shop.id, true);
  await assert.rejects(prepare({ readRegistry }), { code: 'PREPARATION_EXISTING_SKU_CLAIM' });
  assert.equal(readRegistry().dispatches[0]?.settled, true);
  const status = await runProductionCommand('production-preparation-status', [], {}, env, () => state.now);
  assert.ok('preparationCounts' in status);
  assert.equal(status.preparationCounts.BLOCKED_BY_SHOPIFY_EVIDENCE, 1);
  assert.equal('details' in status, false);
  assert.deepEqual(readFileSync(workerPath), before);
  assert.deepEqual(api.requests, []);
});

test('rejects a new journal record or superseding scan while a plan is being assembled', async t => {
  const { api, queue, state, discover, prepare, evidence } = fixture(t);
  await discover();
  let reads = 0;
  const changed = async () => {
    if (++reads === 2) queue.begin(shop.id);
    return evidence.readSource();
  };
  await assert.rejects(prepare({ readSource: changed }), { code: 'PREPARATION_SCAN_INCOMPLETE' });
  await discover();
  const changedRegistry = () => {
    const result = evidence.readRegistry();
    if (++reads % 2 === 0) result.dispatches.push({ id: 'new-claim', kind: 'recovery', productId: productGid, settled: false });
    return result;
  };
  await assert.rejects(prepare({ readRegistry: changedRegistry }), { code: 'PREPARATION_REGISTRY_CHANGED' });
  assert.equal(state.registry.dispatches.length, 0);
  assert.equal(api.posts.length, 0);
});

test('CLI routes the exact SKU to the preparation preflight without opening providers when artwork is missing', async t => {
  const { discover, env, state } = fixture(t);
  state.now = Date.now() - 1000;
  await discover();
  const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
  const configured = {
    TEES4_DATABASE: env.TEES4_DATABASE, TEES4_PRODUCTION_QUEUE_DATABASE: env.TEES4_PRODUCTION_QUEUE_DATABASE,
    TEES4_SHOPIFY_SHOP_ID: shop.id, TEES4_SHOPIFY_DOMAIN: shop.domain,
    TEES4_SHOPIFY_CLIENT_ID: 'fixture-id', TEES4_SHOPIFY_CLIENT_SECRET: 'fixture-secret',
  };
  const result = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', cli, 'production-prepare', sku],
    { env: configured, encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.equal(JSON.parse(result.stderr).code, 'PREPARATION_ARTWORK_REQUIRED');
});

test('blocks missing or conflicting attribution and rechecks the artwork at the end', async t => {
  const { api, root, discover, evidence, offline, prepare } = fixture(t);
  api.rows[0]!.description = null;
  await discover();
  assert.equal(offline().details?.[0]?.reason, 'PREPARATION_ATTRIBUTION_UNVERIFIED');
  await assert.rejects(prepare(), { code: 'PREPARATION_ATTRIBUTION_UNVERIFIED' });

  api.rows[0]!.description = review.design.description;
  await discover();
  const original = evidence.inputs.get(sku)!;
  evidence.inputs.set(sku, { ...original, designerAttribution: 'Conflicting fixture attribution' });
  await assert.rejects(prepare(), { code: 'PREPARATION_ATTRIBUTION_UNVERIFIED' });
  evidence.inputs.set(sku, original);
  api.beforeRead = path => {
    if (path === '/api/products/') writeFileSync(join(root, 'prepared.png'), Buffer.concat([png, Buffer.from('changed')]));
  };
  await assert.rejects(prepare(), { code: 'MOCKUPIFY_PNG_EVIDENCE_MISMATCH' });
  assert.equal(api.posts.length, 0);
});

test('material evidence changes the preparation digest and the execution guard rejects it as approval', async t => {
  const { api, discover, evidence, prepare, workerPath } = fixture(t);
  await discover();
  const baseline = await prepare();
  api.catalog.find(item => item.id === 10779)!.colors[0]!.price = '5.50';
  const changed = await prepare();
  assert.notEqual(changed.planDigest, baseline.planDigest);
  assert.equal(changed.plan.colors[0]?.price, '5.50');

  const file = evidence.inputs.get(sku)!;
  evidence.inputs.set(sku, { ...file, expectedShopifyTitle: { value: 'Different fixture title', evidence: 'Fixture review' } });
  const differentTitle = await prepare();
  assert.notEqual(differentTitle.planDigest, changed.planDigest);

  const store = new Store(workerPath);
  try {
    const writer = api.writer(store);
    const journal = await writer.prepare(input, review, png);
    const correlation = journal.plan.correlation.correlationId;
    await assert.rejects(writer.dispatch(correlation, 'create_batch', {
      operation: 'create_batch', digest: differentTitle.planDigest, by: 'Fixture', evidence: 'Printed preparation packet',
      expiresAt: initialTime + 60_000,
    }), { code: 'MOCKUPIFY_APPROVAL_REQUIRED' });
    assert.deepEqual(store.getMockupifyJournal(correlation).claims, {});
  } finally {
    store.close();
  }
  assert.equal(api.posts.length, 0);
});

test('counts newly captured assignments blocked by an incomplete first scan and caps detail output', async t => {
  const { api, queue, workerPath, state, evidence, env } = fixture(t);
  const row = api.rows[0]!;
  api.rows = Array.from({ length: 191 }, (_, i) => ({ ...row, sourceRow: i + 2, productSku: `FIXTURE-${i}` }));
  const shopify = { ...evidence.shopify, async catalog(): Promise<never> {
    throw new WorkerError('SHOPIFY_PAGINATION', 'Fixture incomplete catalog');
  } };
  await assert.rejects(discoverProduction(queue, { ...evidence, shopify }, () => state.now), { code: 'SHOPIFY_PAGINATION' });
  const before = readFileSync(workerPath);
  const summary = await runProductionCommand('production-preparation-status', [], {}, env, () => state.now);
  assert.ok('preparationCounts' in summary);
  assert.equal(summary.total, 191);
  assert.equal(summary.discoveryIssue, 'PREPARATION_SCAN_INCOMPLETE');
  assert.equal(summary.preparationCounts.BLOCKED_BY_SHOPIFY_EVIDENCE, 191);
  assert.equal('details' in summary, false);
  const detail = await runProductionCommand('production-preparation-status', [], { limit: '50' }, env, () => state.now);
  assert.ok('preparationCounts' in detail);
  assert.equal(detail.details?.length, 50);
  assert.equal(detail.truncated, true);
  const selected = await runProductionCommand('production-preparation-status', [], { sku: 'FIXTURE-190' }, env, () => state.now);
  assert.ok('preparationCounts' in selected);
  assert.equal(selected.total, 1);
  assert.deepEqual(selected.details, [{ productSku: 'FIXTURE-190', state: 'BLOCKED_BY_SHOPIFY_EVIDENCE', reason: 'PREPARATION_SCAN_INCOMPLETE' }]);
  assert.deepEqual(readFileSync(workerPath), before);
});

test('prepares generated Phase E artwork through the managed Phase C handoff without dispatch or database changes', async t => {
  const { api, root, queue, state, env, queuePath, workerPath, prepare, discover } = fixture(t);
  await discover();
  const original = await sharp({ create: { width: 3400, height: 300, channels: 4, background: '#aa228880' } }).png().toBuffer();
  const sha256 = createHash('sha256').update(original).digest('hex');
  const config = join(root, 'artwork.json');
  const output = join(root, 'artwork-reports');
  writeFileSync(config, JSON.stringify({ schemaVersion: 1,
    automaticProduction: { sourceFolderId: 'source', destinationFolderId: 'destination', sharedDriveId: 'drive',
      filenameTemplate: '{ArtworkSKU}-{Variation}.png',
      namingApproval: { filenameTemplate: '{ArtworkSKU}-{Variation}.png', approvedBy: 'Fixture owner', evidence: 'Fixture naming review' } },
    garmentVariations: { [input.source.garment!]: 'Adult' },
    approvedLinks: [{ artworkSku: input.source.artworkSku, folderId: 'source', fileId: 'original', version: '3', revisionId: 'rev',
      sha256, approvedBy: 'Fixture owner', evidence: 'Fixture original review' }],
    attributions: [{ artworkSku: input.source.artworkSku, value: review.designerAttribution, evidence: 'Fixture attribution review' }],
  }));
  const file = { id: 'original', name: 'Fixture Original.png', mimeType: 'image/png', parents: ['source'], driveId: 'drive',
    version: '3', headRevisionId: 'rev', trashed: false, size: String(original.length), capabilities: { canDownload: true } };
  const createDrive: typeof googleDriveArtwork = folders => googleDriveArtwork(folders, async (url, type) => {
    const id = url.pathname.split('/').at(-1)!;
    if (id === 'files') return { files: url.searchParams.get('q')?.startsWith("'source'") ? [file] : [] };
    if (id === 'original') return type === 'stream' ? Readable.from([original]) : file;
    assert.ok(id === 'source' || id === 'destination');
    return { id, name: id, mimeType: 'application/vnd.google-apps.folder', driveId: 'drive', trashed: false };
  });
  const before = [readFileSync(queuePath), readFileSync(workerPath)];
  const args = { config, output, evidence: env.TEES4_PRODUCTION_PREPARATION_EVIDENCE };
  const first = await runArtworkCommand('production-artwork-discover', args, env, queue, () => state.now, createDrive);
  assert.ok('totals' in first);
  assert.equal(first.totals.draftManifestAssignments, 1);
  const inputs = readPreparationEvidence(first.manifestPath!);
  const art = inputs.get(sku)!.artwork!;
  const prepared = await prepare({ inputs });
  assert.equal(prepared.state, 'AWAITING_OWNER_REVIEW');
  assert.equal(prepared.executionAuthorized, false);
  assert.equal(prepared.plan.artwork.originalSha256, sha256);
  assert.equal(prepared.plan.artwork.preparedSha256, art.preparedSha256);
  assert.equal(prepared.plan.artwork.designerAttribution, review.designerAttribution);
  assert.deepEqual(inspectArtworkPng(readFileSync(art.preparedPath), { expectedDpi: 300 }), { width: 3300, height: 291 });
  assert.deepEqual(readFileSync(art.originalPath), original);
  assert.equal((prepared.plan.driveProvenance?.production as { name: string }).name, input.source.artworkSku + '-Adult.png');
  assert.ok(api.requests.every(request => request.startsWith('GET ')));
  assert.equal(api.posts.length, 0);
  assert.deepEqual([readFileSync(queuePath), readFileSync(workerPath)], before);

  const rerun = await runArtworkCommand('production-artwork-discover', args, env, queue, () => state.now, createDrive);
  assert.equal(readFileSync(rerun.manifestPath!, 'utf8'), readFileSync(first.manifestPath!, 'utf8'));
  assert.throws(() => readPreparationEvidence(first.manifestPath!), { code: 'PREPARATION_DRIVE_EVIDENCE_STALE' });
  const current = readPreparationEvidence(rerun.manifestPath!);
  assert.equal((await prepare({ inputs: current })).planDigest, prepared.planDigest);
  const path = current.get(sku)!.artwork!.preparedPath;
  const tampered = readFileSync(path);
  tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 1;
  writeFileSync(path, tampered);
  await assert.rejects(prepare({ inputs: current }), { code: 'MOCKUPIFY_PNG_EVIDENCE_MISMATCH' });
});
