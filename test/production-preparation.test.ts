import { readTemplateEvidence, templateCatalogDigest, verifyTemplateReference } from '../src/production-template-evidence.js';
import { diagnoseRegisteredMockupifySource } from '../src/mockupify-source-diagnostic.js';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { batchStages, withoutBatchStages, type BatchStageEvent } from '../src/batch-stages.js';
import { verifyRegisteredMockup } from '../src/production-mockupify-supervised.js';
import { inspectArtworkPng } from '../src/artwork-png.js';
import { googleDriveArtwork } from '../src/google-drive-artwork.js';
import { mockupifyCorrelation, readApprovedMockupifyConfig } from '../src/mockupify-preparation.js';
import type { ReadArtworkSourceHistory } from '../src/production-artwork-cli.js';
import { mockupifyReadOnly } from '../src/mockupify-readonly.js';
import { WorkerError } from '../src/model.js';
import { isSkippableAdmissionIssue } from '../src/production-mockupify-authorized-cycle.js';
import { emptyCoverage } from '../src/production-catalog.js';
import { runProductionCommand } from '../src/production-cli.js';
import { readLatestArtworkReport, readQueueArtworkReview, runArtworkCommand, runLocalArtworkApproval, runLocalArtworkReview, runLocalLossyArtwork } from '../src/production-artwork-cli.js';
import { discoverProduction, needsStandingVerification, standingVerificationDue } from '../src/production-discovery.js';
import { maxDiscoveryAgeMs, prepareProduction, preparationStatus } from '../src/production-preparation.js';
import { readPreparationEvidence } from '../src/production-preparation-input.js';
import { readArtworkConfig } from '../src/production-artwork-config.js';
import { planProductionQueue } from '../src/production-queue-plan.js';
import { ProductionQueue } from '../src/production-queue.js';
import { readProductionRegistry } from '../src/production-registry.js';
import type { ProductionRegistry } from '../src/production-registry.js';
import { isolatedRegistrationPaths, previewPhaseCRegistration, registrationApproval,
  writeRegistrationPreview } from '../src/production-mockupify-registration.js';
import { nextProductionMockupifyOperation } from '../src/production-mockupify-operation-sequencer.js';
import { adultHoodiePilotTagApproval } from '../src/mockupify-output-presentation.js';
import { SupervisedMockupifyWriter } from '../src/mockupify-writer.js';
import { assertProductionRowPlan } from '../src/stars-supervised.js';
import { masterInput } from '../src/sheets.js';
import type { ProductRead } from '../src/shopify-readonly.js';
import { ShopifyCatalogCache } from '../src/shopify-catalog-cache.js';
import { CandidateIdentityCatalog, candidateIdentityKeys, scanCandidateIdentity } from '../src/shopify-candidate-catalog.js';
import { SheetQueueCheckpoint } from '../src/production-sheet-checkpoint.js';
import { shouldAdvanceTarget, standingQueueRoute, assertQueueRegistry, candidateSkuSet, selectSheetQueue, outstandingQueueExports, verifyCandidateSkuOwners } from '../src/production-sheet-queue.js';
import { trackCoordinatedWorkbookWrite, withMasterInputCoordination } from '../src/master-input-coordination.js';
import { completeTrackedProduction } from '../src/pipeline-sheet-completion.js';
import { pendingIntegrationHeaders } from '../src/pending-integrations.js';
import type { TrackedCompletionSheet } from '../src/pending-integrations.js';
import { finalizeShopifySkus } from '../src/shopify-direct-finalization.js';
import { verifyDirectSkuCompletion } from '../src/production-pipeline-verification.js';
import { shopifyRecoverySchema, shopifySkuSchema } from '../src/store-schema.js';
import { Store } from '../src/store.js';
import { env as mockupifyEnv, FakeMockupify, initialTime, input, png, productGid, review, shop } from './mockupify-writer-fixture.js';

const sku = input.source.productSku!;

function fixture(t: TestContext, shopIdentity = shop) {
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
    shopId: shopIdentity.id,
    readSource: async () => structuredClone(api.rows),
    readRegistry: () => structuredClone(state.registry),
    readQueue: () => queue.snapshot(),
    shopify: {
      async verifyShop() { return { ...shopIdentity, scopes: ['read_products'], apiVersion: '2026-10' }; },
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
  const prepare = (override: Partial<Parameters<typeof prepareProduction>[1]> = {}) =>
    prepareProduction(sku, { ...evidence, ...override }, () => state.now);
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
  assert.deepEqual(first.plan.colors.map(color => ['code' in color ? color.code : null, color.sizes, color.mockupifyColorId]),
    [['50', ['M'], 11], ['00', ['M'], 12]]);
  assert.equal(first.plan.mappings.template.id, 10779);
  assert.deepEqual(first.plan.mockupify.correlation.mockupifyColorIds, [11, 12]);
  assert.equal(state.shopifyReads, 6);
  assert.ok(api.requests.every(request => request.startsWith('GET ')));
  assert.equal(api.posts.length, 0);
  assert.deepEqual([readFileSync(queuePath), readFileSync(workerPath)], before);
  state.now = Date.parse('2026-01-02T22:15:00Z');
  const protectedResult = await prepare(evidence);
  assert.equal(protectedResult.writeDeferral?.code, 'MOCKUPIFY_WINDOW');
  assert.equal(protectedResult.planDigest, first.planDigest);
});

test('live preparation reuses unchanged Shopify catalog details and detects a newly conflicting SKU', async t => {
  const { root, state, evidence, prepare, discover } = fixture(t);
  const timestamp = new Date(state.now - 60_000).toISOString();
  const product: ProductRead = {
    id: productGid, handle: "unrelated-fixture", title: "Unrelated fixture", descriptionHtml: '', vendor: 'Unrelated vendor',
    status: 'ACTIVE', tags: [], productType: '', createdAt: timestamp, updatedAt: timestamp, publishedAt: null,
    options: [], variants: [{ id: 'gid://shopify/ProductVariant/900', price: '19.99', sku: 'unrelated', selectedOptions: [] }],
  };
  state.products.push(product);
  await discover();

  const catalogCache = new ShopifyCatalogCache(join(root, 'catalog.sqlite'), false);
  try {
    let detailReads = 0;
    const shopify = { ...evidence.shopify, async product(id: string) {
      detailReads++;
      return evidence.shopify.product(id);
    } };
    await prepare({ shopify, catalogCache });
    await prepare({ shopify, catalogCache });
    assert.equal(detailReads, 1);
    product.updatedAt = new Date(state.now - 1000).toISOString();
    product.variants[0]!.sku = sku;
    await assert.rejects(prepare({ shopify, catalogCache }), { code: 'PREPARATION_SHOPIFY_DUPLICATE' });
    assert.equal(detailReads, 2);
  } finally { catalogCache.close(); }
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

test('prepares the 18 electrician colors in Sheet order with named evidence and an intact lossy approval', async t => {
  const { api, root, discover, queue, queuePath, workerPath, evidence, state, env } = fixture(t);
  const pilotSku = '000123-202';
  const pairs = [
    ['Black', 20083], ['Coal', 20093], ['Charcoal', 20092], ['Navy', 20132], ['Deep Blue', 20095], ['Indigo', 20124],
    ['Forest Green', 20097], ['Military Green', 20129], ['Burgundy', 20098], ['Cassis', 20091], ['Brown', 20087], ['Cardinal', 20089],
    ['Heather Charcoal', 20107], ['Heather Graphite', 20111], ['Heather Indigo Blue', 20109], ['Heather Burgundy', 20103],
    ['Heather Military Green', 20115], ['Heather Purple', 20119],
  ] as const;
  const colorMappings = pairs.map(([name, mockupifyColorId]) => ({ name, mockupifyColorId, evidence: 'Fixture catalog evidence' }));
  const template = api.catalog.find(entry => entry.id === 10679)!;
  template.colors = pairs.map(([name, id]) => ({ name, id, price: '6.00', sizes: ['M'] }));
  const row = api.rows[0]!;
  Object.assign(row, { productSku: pilotSku, sourceRow: 11, garment: 'Adult Shirt', vendor: 'Tees 4',
    description: 'Fixture company-owned design', rawColors: pairs.map(([name]) => name).join(', ') });
  await discover();

  const original = await sharp({ create: { width: 3400, height: 30, channels: 4, background: '#aa228880' } }).png().toBuffer();
  const originalSha256 = createHash('sha256').update(original).digest('hex');
  const config = join(root, 'artwork-config.json');
  const credit = { artworkSku: row.artworkSku!, value: 'Tees-4', sheetVendor: 'Tees 4', evidence: 'Fixture owner review' };
  writeFileSync(config, JSON.stringify({ schemaVersion: 1,
    automaticProduction: { sourceFolderId: 'source', destinationFolderId: 'destination', sharedDriveId: 'drive',
      filenameTemplate: '{ArtworkSKU}-{Variation}.png',
      namingApproval: { filenameTemplate: '{ArtworkSKU}-{Variation}.png', approvedBy: 'Fixture owner', evidence: 'Fixture naming review' } },
    garmentVariations: { 'Adult Shirt': 'Adult' }, attributions: [credit],
    approvedLinks: [{ artworkSku: row.artworkSku, folderId: 'source', fileId: 'original', version: '3', revisionId: 'rev',
      sha256: originalSha256, approvedBy: 'Fixture owner', evidence: 'Fixture original review' }],
  }));
  const file = { id: 'original', name: 'Fixture artwork.png', mimeType: 'image/png', parents: ['source'], driveId: 'drive',
    version: '3', headRevisionId: 'rev', trashed: false, size: String(original.length), capabilities: { canDownload: true } };
  const createDrive: typeof googleDriveArtwork = folders => googleDriveArtwork(folders, async (url, type) => {
    const id = url.pathname.split('/').at(-1)!;
    if (id === 'files') return { files: [file] };
    if (id === 'original') return type === 'stream' ? Readable.from([original]) : file;
    return { id, name: id, mimeType: 'application/vnd.google-apps.folder', driveId: 'drive', trashed: false };
  });
  const clock = () => state.now;
  const owner = { 'approved-by': 'Fixture owner', 'approved-on': '2026-01-02' };
  const parent = await runLocalArtworkReview({ config, output: join(root, 'review'), row: '11', 'product-sku': pilotSku,
    'artwork-sku': row.artworkSku, 'file-id': file.id, 'source-name': file.name, attribution: credit.value, variation: 'Adult',
  }, env, evidence.readSource, clock, createDrive);
  // Recreate the report format used before the copy-independent artwork digest was recorded.
  const { artworkDigest: _artworkDigest, originalApprovalDigest: _originalApprovalDigest, ...legacyParent } = parent;
  writeFileSync(parent.reportPath, JSON.stringify(legacyParent));
  const parentApproval = await runLocalArtworkApproval(true, { ...owner, config, report: parent.reportPath, sha256: parent.generated.sha256,
    'worker-commit': 'ab'.repeat(20) }, env, evidence.readSource, clock, createDrive);
  const candidate = join(root, 'candidate.png');
  await sharp(parent.pngPath).withDensity(300).png({ palette: true }).toFile(candidate);
  let history: ReadArtworkSourceHistory | undefined = digest => queue.readSourceObservations([digest]).get(digest);
  let approvalEnv: NodeJS.ProcessEnv = env;
  let approvalConfig = config;
  const lossy = (command: Parameters<typeof runLocalLossyArtwork>[0], options: Record<string, unknown>) =>
    runLocalLossyArtwork(command, { config: approvalConfig, ...options }, approvalEnv, evidence.readSource, clock, createDrive, history);
  const staged = await lossy('production-artwork-lossy-stage', { report: parent.reportPath, candidate, output: join(root, 'lossy') });
  const receipt = await lossy('production-artwork-lossy-approve', { ...owner, report: staged.reportPath,
    sha256: staged.derived.sha256, 'original-sha256': staged.original.sha256, evidence: 'Fixture exact candidate review' });
  assert.equal(receipt.status, 'lossy_visual_approval_current');
  const originalPath = join(root, 'drive-original.png');
  writeFileSync(originalPath, original);
  const assignment = { productSku: pilotSku, artworkSku: row.artworkSku, sheetArtworkName: row.sheetArtworkName,
    designerAttribution: credit.value, supplierColors: [], namedColors: { templateId: 10679, colors: colorMappings.toReversed() },
    artwork: { originalPath, originalRef: 'drive:original@revision:rev', originalSha256, preparedPath: staged.pngPath,
      preparedSha256: staged.derived.sha256, lossyReview: staged.reportPath } };
  const manifest = join(root, 'named-evidence.json');
  function readInputs(value: unknown) {
    writeFileSync(manifest, JSON.stringify({ schemaVersion: 1, assignments: [value] }));
    return readPreparationEvidence(manifest);
  }
  const inputs = readInputs(assignment);
  const run = (selected = inputs) => prepareProduction(pilotSku, { ...evidence, inputs: selected,
    attributions: [credit], readLossyApproval: report => lossy('production-artwork-lossy-status', { report }) }, clock);
  const before = [readFileSync(queuePath), readFileSync(workerPath)];
  const packet = await run();
  assert.equal(packet.state, 'AWAITING_OWNER_REVIEW');
  assert.equal(packet.executionAuthorized, false);
  assert.deepEqual(packet.plan.mappings.template, { id: 10679, title: 'Tee', type: 'Unisex T-Shirt' });
  assert.deepEqual(packet.plan.colors.map(color => [color.name, color.mockupifyColorId]), pairs);
  assert.ok(packet.plan.colors.every(color => !('code' in color)));
  const correlation = packet.plan.mockupify.correlation;
  assert.ok('namedColors' in correlation && !('supplierColorCodes' in correlation) && !('supplierStyle' in correlation));
  assert.deepEqual(correlation.namedColors, pairs.map(([name, mockupifyColorId]) => ({ name, mockupifyColorId })));
  assert.deepEqual(packet.plan.mockupify.requestPreview.export.body.colors, pairs.map(([, id]) => id));
  assert.equal(packet.plan.artwork.lossyApproval?.approval.sha256, staged.derived.sha256);
  assert.equal(packet.plan.artwork.designerAttribution, 'Tees-4');
  const snapshot = queue.snapshot();
  const readiness = preparationStatus(snapshot, state.registry, inputs, evidence.approved, state.now,
    queue.readSourceObservations(snapshot.items.flatMap(item => item.source ? [item.source.digest] : [])), 4, pilotSku, [credit]);
  assert.equal(readiness.preparationCounts.READY_FOR_PREPARATION, 1);

  const { namedColors, ...missing } = assignment;
  await assert.rejects(run(readInputs(missing)), { code: 'PREPARATION_COLOR_EVIDENCE' });
  await assert.rejects(run(readInputs({ ...assignment, namedColors: { ...namedColors, colors: colorMappings.slice(1) } })),
    { code: 'MOCKUPIFY_NAMED_COLORS' });
  await assert.rejects(run(readInputs({ ...assignment, namedColors: { ...namedColors, templateId: 10779 } })),
    { code: 'MOCKUPIFY_NAMED_COLOR_TEMPLATE' });
  await assert.rejects(run(readInputs({ ...assignment, namedColors: { ...namedColors,
    colors: [{ ...colorMappings[0]!, mockupifyColorId: 9999 }, ...colorMappings.slice(1)] } })), { code: 'MOCKUPIFY_PREPARATION_BLOCKED' });
  assert.throws(() => readInputs({ ...assignment, namedColors: { ...namedColors, colors: [...colorMappings, colorMappings[0]] } }),
    { code: 'MOCKUPIFY_NAMED_COLORS' });
  template.colors.push({ ...template.colors[0]!, id: 9999 });
  await assert.rejects(run(), { code: 'MOCKUPIFY_PREPARATION_BLOCKED' });
  template.colors.pop();
  template.id = 9999;
  await assert.rejects(run(), { code: 'MOCKUPIFY_PREPARATION_BLOCKED' });
  template.id = 10679;
  const receiptBytes = readFileSync(receipt.receiptPath);
  writeFileSync(receipt.receiptPath, JSON.stringify({ ...receipt.receipt, originalSha256: 'f'.repeat(64) }));
  await assert.rejects(run(), { code: 'ARTWORK_LOSSY_EVIDENCE' });
  writeFileSync(receipt.receiptPath, receiptBytes);
  assert.deepEqual([readFileSync(queuePath), readFileSync(workerPath)], before);

  const approvalFiles = [parent.reportPath, parentApproval.receiptPath, staged.reportPath, receipt.receiptPath];
  const preserved = approvalFiles.map(path => readFileSync(path));
  const status = () => lossy('production-artwork-lossy-status', { report: staged.reportPath });
  row.title = 'Fixture revised electrician title';
  row.description = 'Fixture revised description';
  await assert.rejects(run(), { code: 'PREPARATION_SOURCE_CHANGED' });
  await discover();
  const readHistory = history;
  history = undefined;
  await assert.rejects(status(), { code: 'ARTWORK_VISUAL_APPROVAL_HISTORY_REQUIRED' });
  history = () => [row];
  await assert.rejects(status(), { code: 'ARTWORK_VISUAL_APPROVAL_INVALID' });
  history = readHistory;
  const current = await status();
  assert.equal(current.status, 'lossy_visual_approval_current');
  assert.equal(current.sourceVerification, 'verified_historical_source');
  assert.equal(current.sourceDigest, parent.sourceDigest);
  assert.notEqual(current.currentSourceDigest, current.sourceDigest);
  assert.deepEqual(current.receipt, receipt.receipt);
  const next = await run();
  assert.notEqual(next.planDigest, packet.planDigest);
  assert.notEqual(next.plan.sourceDigest, packet.plan.sourceDigest);
  assert.equal(next.plan.mockupify.proposedDesign.title, row.title);
  assert.equal(next.plan.mockupify.proposedDesign.description, row.description);
  assert.equal(next.plan.mockupify.requestPreview.uploadDesign.fields.title, row.title);
  assert.equal(next.plan.artwork.lossyApproval?.reviewedSourceDigest, packet.plan.sourceDigest);
  assert.equal(next.executionAuthorized, false);
  const reviewRead = await readQueueArtworkReview(staged.reportPath, { config }, env, evidence.readSource, clock, createDrive, history);
  assert.equal(reviewRead.checked?.currentSourceDigest, next.plan.sourceDigest);
  const originalConfigBytes = readFileSync(config);
  const proposedConfig = JSON.parse(originalConfigBytes.toString('utf8'));
  file.version = proposedConfig.approvedLinks[0].version = '4';
  approvalConfig = join(root, 'updated-config.json');
  writeFileSync(approvalConfig, JSON.stringify(proposedConfig));
  await assert.rejects(status(), { code: 'ARTWORK_VISUAL_APPROVAL_PREVIOUS_CONFIG_REQUIRED' });
  approvalEnv = { ...env, TEES4_PRODUCTION_ARTWORK_PREVIOUS_CONFIG: approvalConfig };
  await assert.rejects(status(), { code: 'ARTWORK_VISUAL_APPROVAL_INVALID' });
  approvalEnv = { ...env, TEES4_PRODUCTION_ARTWORK_PREVIOUS_CONFIG: config };
  const refreshed = await run();
  assert.equal(refreshed.driveVersionVerification?.verifiedVersion, '4');
  assert.equal(refreshed.driveVersionVerification?.reviewedVersion, '3');
  assert.equal(refreshed.planDigest, next.planDigest);
  assert.deepEqual(readFileSync(config), originalConfigBytes);

  const savedRow = { ...row };
  for (const changes of [{ rawColors: 'Black' }, { sheetArtworkName: 'Different artwork' }, { tags: 'new tag' }]) {
    Object.assign(row, savedRow, changes);
    await assert.rejects(status(), { code: 'ARTWORK_VISUAL_APPROVAL_INVALID' });
  }
  Object.assign(row, savedRow, { vendor: 'Another company' });
  await assert.rejects(status(), { code: 'CONFLICTING_DESIGNER_ATTRIBUTION' });
  Object.assign(row, savedRow, { garment: 'Youth Shirt' });
  await assert.rejects(status(), { code: 'ARTWORK_LOCAL_SOURCE_UNVERIFIED' });
  Object.assign(row, savedRow);
  assert.deepEqual(approvalFiles.map(path => readFileSync(path)), preserved);
  assert.deepEqual(api.posts, []);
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

test('only exact completed garment matches are row-local and the matched row remains held', async t => {
  const { api, state, discover, prepare, workerPath } = fixture(t);
  await discover();
  const store = new Store(workerPath);
  let simulated;
  try { simulated = await api.writer(store).prepare(input, review, png); }
  finally { store.close(); }
  const otherSku = '8765432109-202';
  const identity = mockupifyCorrelation(masterInput.spreadsheetId, otherSku);
  const batch = { id: 919, name: identity.batchName, designs_count: 1 };
  const design = { id: 43, title: api.rows[0]!.title!, batch: batch.id, batch_name: batch.name,
    design_id: identity.designReference, created: new Date(initialTime).toISOString() };
  api.batches.push(batch);
  api.designs.push(design);
  api.exports.push(api.makeExport(batch, design, [11]));
  api.finish([11]);
  const sibling = { ...simulated, batchId: batch.id, designId: design.id, exportId: api.exports[0]!.id,
    shopifyProductGid: productGid, plan: { ...simulated.plan, mode: 'production' as const,
      source: { ...simulated.plan.source, sourceRow: 401, garment: 'Adult Shirt' },
      correlation: { ...simulated.plan.correlation, ...identity, productSku: otherSku, mockupifyTemplateId: 10679 },
    }, trackedCompletion: { key: 'fixture', verificationDigest: 'fixture', firstVerifiedAt: initialTime, backlogVerifiedAt: initialTime, completedAt: initialTime },
    directFinalization: { claimedAt: initialTime, verifiedAt: initialTime, digest: 'fixture', publishedAt: null },
  };
  state.registry.exports = [{ journal: sibling, history: [] }];
  const generic = { code: 'PREPARATION_MOCKUPIFY_RECONCILIATION_REQUIRED' };
  const local = { code: 'PREPARATION_COMPLETED_TITLE_MATCH' };
  const verifyCompletedTitleMatch: NonNullable<Parameters<typeof prepareProduction>[1]['verifyCompletedTitleMatch']> = async (journal) => {
    assert.deepEqual(journal, sibling);
    return true;
  };
  const { TitleOnlyHold } = await import('../src/production-preparation.js');
  await assert.rejects(prepare({ verifyCompletedTitleMatch: async () => false }), e =>
    e instanceof TitleOnlyHold && e.code === generic.code);
  await assert.rejects(prepare(), generic);
  await assert.rejects(prepare({ verifyCompletedTitleMatch }), local);
  assert.equal(isSkippableAdmissionIssue(local.code), true);
  assert.equal(isSkippableAdmissionIssue(generic.code), false);

  const { directFinalization: _direct, ...legacy } = sibling;
  state.registry.exports = [{ journal: legacy, history: [] }];
  await assert.rejects(prepare({ verifyCompletedTitleMatch: async journal => {
    assert.deepEqual(journal, legacy);
    return true;
  } }), local);
  const { trackedCompletion: _completion, ...unfinished } = legacy;
  state.registry.exports = [{ journal: unfinished, history: [] }];
  await assert.rejects(prepare({ verifyCompletedTitleMatch: async () => assert.fail('Incomplete journal cannot be row-local') }), generic);
  state.registry.exports = [{ journal: sibling, history: [] }];

  api.exports[0]!.status = 'exporting';
  await assert.rejects(prepare({ verifyCompletedTitleMatch: async () => assert.fail('Active export requires a provider-wide stop') }), generic);
  api.exports[0]!.status = 'finished';
  api.designs.push({ ...design, id: 56, batch: 987, batch_name: 'unrelated', design_id: 'unknown-title-match' });
  await assert.rejects(prepare({ verifyCompletedTitleMatch: async () => assert.fail('An unknown match prevents row-local classification') }), generic);
  api.designs.pop();
  const exact = mockupifyCorrelation(masterInput.spreadsheetId, sku);
  api.designs.push({ ...design, id: 57, batch: 988, batch_name: exact.batchName, design_id: exact.designReference });
  await assert.rejects(prepare({ verifyCompletedTitleMatch: async () => assert.fail('An exact correlation requires reconciliation') }), generic);
  api.designs.pop();
  state.registry.exports = [{ journal: { ...sibling,
    plan: { ...sibling.plan, correlation: { ...sibling.plan.correlation, mockupifyTemplateId: simulated.plan.correlation.mockupifyTemplateId } },
  }, history: [] }];
  await assert.rejects(prepare({ verifyCompletedTitleMatch: async () => assert.fail('Same template requires reconciliation') }), generic);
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

test('rejects a new journal record or newly started scan while a plan is being assembled', async t => {
  const { api, queue, state, discover, prepare, evidence } = fixture(t);
  await discover();
  let reads = 0;
  let interruptedRun: number | undefined;
  const changed = async () => {
    if (++reads === 2) interruptedRun = queue.begin(shop.id, state.now);
    return evidence.readSource();
  };
  await assert.rejects(prepare({ readSource: changed }), { code: 'PREPARATION_SCAN_INCOMPLETE' });
  assert.ok(interruptedRun);
  queue.fail(interruptedRun, new WorkerError('SHOPIFY_PAGINATION', 'Fixture incomplete scan'), state.now, emptyCoverage());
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
  const queueBefore = readFileSync(env.TEES4_PRODUCTION_QUEUE_DATABASE);
  const batchPlan = await runProductionCommand('production-queue-plan', [], { details: true, limit: '25' }, env, () => state.now);
  assert.ok('schemaVersion' in batchPlan && 'matchingAssignments' in batchPlan);
  assert.equal(batchPlan.summary.total, 191);
  assert.deepEqual(batchPlan.summary.byStatus, { SHOPIFY_SCAN_REQUIRED: 191 });
  assert.equal(batchPlan.results?.length, 25);
  assert.equal(batchPlan.truncated, true);
  const exactPlan = await runProductionCommand('production-queue-plan', [], { sku: 'FIXTURE-190',
    'artwork-sku': row.artworkSku, status: 'SHOPIFY_SCAN_REQUIRED', blocker: 'PREPARATION_SCAN_INCOMPLETE' }, env, () => state.now);
  assert.ok('schemaVersion' in exactPlan && 'matchingAssignments' in exactPlan);
  assert.equal(exactPlan.summary.total, 191);
  assert.equal(exactPlan.matchingAssignments, 1);
  assert.equal(exactPlan.results?.[0]?.productSku, 'FIXTURE-190');
  assert.deepEqual(readFileSync(env.TEES4_PRODUCTION_QUEUE_DATABASE), queueBefore);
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
  const plannerEnv = { TEES4_DATABASE: workerPath, TEES4_PRODUCTION_QUEUE_DATABASE: queuePath };
  const generatedOnly = await runProductionCommand('production-queue-plan', [], {
    config, 'artwork-output': output, sku,
  }, plannerEnv, () => state.now);
  assert.ok('schemaVersion' in generatedOnly && 'matchingAssignments' in generatedOnly);
  assert.equal(generatedOnly.results?.[0]?.status, 'ARTWORK_APPROVAL_REQUIRED');
  assert.equal(generatedOnly.results?.[0]?.artwork.phaseC.status, 'connected');

  const inputs = readPreparationEvidence(first.manifestPath!);
  const art = inputs.get(sku)!.artwork!;
  const artworkReview = await runLocalArtworkReview({ config, output: join(root, 'local-review'), row: String(api.rows[0]!.sourceRow),
    'product-sku': sku, 'artwork-sku': input.source.artworkSku, 'file-id': file.id, 'source-name': file.name,
    attribution: review.designerAttribution, variation: 'Adult' }, env, async () => api.rows, () => state.now, createDrive);
  const readReview = () => readQueueArtworkReview(artworkReview.reportPath, { config }, env, async () => api.rows, () => state.now, createDrive);
  const withoutApproval = await readReview();
  assert.equal(withoutApproval.issue, 'ARTWORK_VISUAL_APPROVAL_REQUIRED');
  assert.equal(withoutApproval.checked, null);
  assert.equal(artworkReview.generated.sha256, art.preparedSha256);
  await runLocalArtworkApproval(true, { report: artworkReview.reportPath, config, 'approved-by': 'Fixture owner',
    'approved-on': '2026-01-02', 'worker-commit': 'ab'.repeat(20), sha256: artworkReview.generated.sha256 },
    env, async () => api.rows, () => state.now, createDrive);
  const checkedReview = await readReview();
  assert.equal(checkedReview.checked?.original.revisionId, 'rev');
  const snapshot = queue.snapshot();
  const planInputs = { snapshot, registry: readProductionRegistry(workerPath, shop.id, true),
    sources: queue.readSourceObservations(snapshot.items.flatMap(item => item.source ? [item.source.digest] : [])),
    config: readArtworkConfig(config), artworkScan: await readLatestArtworkReport(output, snapshot, state.now),
    preparation: inputs, approved: readApprovedMockupifyConfig(), reviews: [checkedReview], diagnostics: [], now: state.now };
  const ready = await planProductionQueue(planInputs, { details: true });
  assert.equal(ready.results?.[0]?.status, 'READY_FOR_PHASE_C');
  assert.equal(ready.results?.[0]?.artwork.reviews[0]?.approval?.sha256, art.preparedSha256);
  assert.equal(ready.results?.[0]?.artwork.reviews[0]?.original?.sha256, sha256);
  const disconnected = await planProductionQueue({ ...planInputs, preparation: new Map() }, { details: true });
  assert.equal(disconnected.results?.[0]?.status, 'PHASE_C_EVIDENCE_REQUIRED');
  assert.equal(disconnected.results?.[0]?.artwork.approvalStatus, 'current');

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

  const candidate = join(root, 'palette.png');
  await sharp(artworkReview.pngPath).withDensity(300).png({ palette: true }).toFile(candidate);
  const lossy = (command: Parameters<typeof runLocalLossyArtwork>[0], options: Record<string, unknown>) =>
    runLocalLossyArtwork(command, { config, ...options }, env, async () => api.rows, () => state.now, createDrive);
  const staged = await lossy('production-artwork-lossy-stage', {
    report: artworkReview.reportPath, candidate, output: join(root, 'lossy-review'),
  });
  const lossyManifest = join(root, 'lossy-evidence.json');
  const local = inputs.get(sku)!;
  writeFileSync(lossyManifest, JSON.stringify({ schemaVersion: 1, assignments: [{ productSku: sku, artworkSku: local.artworkSku,
    sheetArtworkName: local.sheetArtworkName, designerAttribution: local.designerAttribution, supplierColors: local.supplierColors,
    artwork: { ...art, preparedPath: staged.pngPath, preparedSha256: staged.derived.sha256, lossyReview: staged.reportPath },
  }] }));
  const lossyInputs = readPreparationEvidence(lossyManifest);
  const readLossyApproval = (report: string) => lossy('production-artwork-lossy-status', { report });
  await assert.rejects(prepare({ inputs: lossyInputs, readLossyApproval }), { code: 'ARTWORK_LOSSY_EVIDENCE' });
  await lossy('production-artwork-lossy-approve', { report: staged.reportPath, 'approved-by': 'Fixture owner', 'approved-on': '2026-01-02',
    evidence: 'Fixture reviewed exact derivative', 'original-sha256': staged.original.sha256, sha256: staged.derived.sha256 });
  const lossyReview = await readQueueArtworkReview(staged.reportPath, { config }, env, async () => api.rows, () => state.now, createDrive);
  const lossyReadiness = await planProductionQueue({ ...planInputs, preparation: lossyInputs, reviews: [lossyReview] }, { details: true });
  assert.equal(lossyReadiness.results?.[0]?.status, 'READY_FOR_PHASE_C');
  const lossyPlan = await prepare({ inputs: lossyInputs, readLossyApproval });
  assert.equal(lossyPlan.executionAuthorized, false);
  assert.equal(lossyPlan.plan.artwork.lossyApproval?.approval.sha256, staged.derived.sha256);
  assert.equal(lossyPlan.plan.artwork.lossyApproval?.originalSha256, artworkReview.generated.sha256);
  assert.equal(lossyPlan.plan.artwork.originalSha256, sha256);
  assert.equal(lossyPlan.plan.artwork.designerAttribution, review.designerAttribution);
  const receiptPath = join(root, 'lossy-review', 'local-artwork-lossy-approval.json');
  const savedReceipt = readFileSync(receiptPath);
  api.beforeRead = path => {
    if (path === '/api/products/') rmSync(receiptPath);
  };
  await assert.rejects(prepare({ inputs: lossyInputs, readLossyApproval }), { code: 'ARTWORK_LOSSY_EVIDENCE' });
  api.beforeRead = () => {};
  writeFileSync(receiptPath, savedReceipt);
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

test('plans exact missing garment variations and prioritizes duplicate, claim, and Hextom evidence', async t => {
  const { api, root, queue, state, evidence, discover } = fixture(t);
  const source = api.rows[0]!;
  const variations = ['Adult', 'Youth', 'Toddler', 'Infant'] as const;
  api.rows = Array.from({ length: 9 }, (_, index) => ({ ...source, sourceRow: 10 + index, productSku: '000' + index,
    garment: variations[index % variations.length]! + ' Shirt' }));
  await discover();
  const snapshot = queue.snapshot();
  const productId = 'gid://shopify/Product/29';
  for (const item of snapshot.items) {
    if (item.productSku === '0005') item.potentialDuplicate = true;
    if (item.productSku === '0006') item.shopifyProductId = productId;
    if (item.productSku === '0007') {
      item.state = 'HEXTOM_PENDING';
      item.operatorApprovalRequired = false;
    }
    if (item.productSku === '0008') {
      item.state = 'COMPLETED';
      item.requiredNextAction = 'Completed fixture';
    }
  }
  const config = { folders: [{ slots: ['original', ...variations] }], garmentVariations: new Map(variations.map(variation =>
    [variation + ' Shirt', variation])) } as ReturnType<typeof readArtworkConfig>;
  const report = { schemaVersion: 1 as const, status: 'complete' as const, snapshot: 'fixture', verifiedAt: new Date(state.now).toISOString(),
    manifestPath: null, skippedAssignments: 1, assignments: snapshot.items.filter(item => Number(item.productSku) < 4).map(item => ({
      workId: item.id, productSku: item.productSku!, artworkSku: item.artworkSku, variation: variations[Number(item.productSku)]!,
      state: 'MISSING_PRODUCTION' as const, issues: ['MISSING_PRODUCTION_ARTWORK'], attribution: null,
      originalCandidates: ['fixture-original'], productionCandidates: [], manifestIncluded: false,
    })) };
  const preparedPath = join(root, 'oversized.png');
  writeFileSync(preparedPath, Buffer.alloc(1_500_001));
  const configured = evidence.inputs.get(sku)!;
  const preparation = new Map([['0004', { ...configured, artwork: { ...configured.artwork!, preparedPath } }]]);
  const registry = { ...state.registry, dispatches: [{ productId, id: 'active-sku-claim', kind: 'initial' as const, settled: false }] };
  const planInputs = { snapshot, registry, sources: queue.readSourceObservations(snapshot.items.map(item => item.source!.digest)),
    config, artworkScan: { status: 'complete' as const, report, reportPath: join(root, 'report.json'), manifestPath: join(root, 'phase-c-evidence.json') },
    preparation, approved: evidence.approved, reviews: [], diagnostics: [], now: state.now };
  const result = await planProductionQueue(planInputs, { details: true });
  assert.equal(result.summary.total, 9);
  assert.deepEqual(result.summary.missingArtworkByVariation, { Adult: 1, Youth: 1, Toddler: 1, Infant: 1 });
  assert.equal(result.summary.byStatus.MISSING_ARTWORK, 4);
  const bySku = new Map(result.results?.map(item => [item.productSku, item]));
  assert.match(bySku.get('0002')!.nextAction, /only the required Toddler PNG/);
  assert.equal(bySku.get('0004')?.status, 'ARTWORK_OVERSIZED');
  assert.equal(bySku.get('0004')?.artwork.phaseC.sizeBytes, 1_500_001);
  assert.equal(bySku.get('0004')?.artwork.approvalStatus, 'not_current');
  assert.equal(bySku.get('0005')?.status, 'SHOPIFY_DUPLICATE_REVIEW');
  assert.equal(bySku.get('0006')?.status, 'RECONCILE_PRODUCTION_CLAIM');
  assert.equal(bySku.get('0007')?.status, 'HEXTOM_PENDING');
  assert.deepEqual(bySku.get('0007')?.ownerApprovals, []);
  assert.equal(bySku.get('0008')?.status, 'COMPLETED');
  const stale = await planProductionQueue({ ...planInputs, artworkScan: { ...planInputs.artworkScan, status: 'stale' } }, {});
  assert.deepEqual(stale.summary.missingArtworkByVariation, { Adult: 0, Youth: 0, Toddler: 0, Infant: 0 });
  assert.equal(stale.summary.byStatus.ARTWORK_DISCOVERY_REQUIRED, 4);
});

test('Phase C keeps canonical company credit, rechecks sibling Vendor drift, and enforces the prepared PNG ceiling', async t => {
  const { api, root, discover, evidence, state } = fixture(t);
  const source = api.rows[0]!;
  source.vendor = 'Tees 4';
  source.description = 'Fixture marketing copy';
  const sibling = { ...source, sourceRow: source.sourceRow + 1, productSku: 'fixture-company-sibling' };
  api.rows.push(sibling);
  await discover();
  const art = evidence.inputs.get(sku)!;
  evidence.inputs.set(sku, { ...art, designerAttribution: 'Tees-4' });
  const record = { artworkSku: source.artworkSku!, value: 'Tees-4', sheetVendor: 'Tees 4', evidence: 'Fixture owner confirmation' };
  const run = (attributions = [record]) => prepareProduction(sku, { ...evidence, attributions }, () => state.now);
  const plan = await run();
  assert.equal(plan.executionAuthorized, false);
  assert.equal(plan.plan.artwork.designerAttribution, 'Tees-4');
  assert.deepEqual(plan.plan.artwork.reviewedAttribution, record);
  assert.equal(plan.plan.mockupify.proposedDesign.description, 'Fixture marketing copy');
  await assert.rejects(run([]), { code: 'PREPARATION_ATTRIBUTION_UNVERIFIED' });
  sibling.vendor = 'Different company';
  await assert.rejects(run(), { code: 'PREPARATION_ATTRIBUTION_UNVERIFIED' });
  sibling.vendor = 'Tees 4';
  api.beforeRead = path => {
    if (path === '/api/products/') sibling.vendor = null;
  };
  await assert.rejects(run(), { code: 'PREPARATION_ATTRIBUTION_UNVERIFIED' });
  api.beforeRead = () => {};
  sibling.vendor = 'Tees 4';
  writeFileSync(join(root, 'prepared.png'), Buffer.alloc(1_500_001));
  await assert.rejects(run(), { code: 'MOCKUPIFY_PNG_READ' });
  assert.deepEqual(api.posts, []);
});

test('four staged assignments bridge Phase C to supervised creation with duplicate checks and interrupted operation recovery', async t => {
  const tagApproval = adultHoodiePilotTagApproval;
  const shop = { id: tagApproval.shopId, domain: tagApproval.shopDomain };
  const productGid = tagApproval.productGid;
  const { api, evidence, state, discover, queuePath, workerPath, queue, root } = fixture(t, shop);
  api.nextBatchId = tagApproval.batchId;
  api.designId = tagApproval.designId;
  const { kittensPhaseCAssignments } = await import('../src/production-phase-c-artwork-evidence.js');
  const { mockupifyDigest } = await import('../src/mockupify-writer-model.js');
  const { readPilotRetailApproval } = await import('../src/production-retail-price-approval.js');
  const approvals = readPilotRetailApproval();
  api.rows = [...kittensPhaseCAssignments].map(([productSku, scope], index) => ({
    ...api.rows[0]!, productSku, artworkSku: scope.artworkSku, garment: scope.garment,
    sheetArtworkName: 'Fixture Kittens', title: 'Fixture garment ' + index, description: 'Designed by Fixture Designer',
    sourceRow: index + 50, rawColors: '01',
    ...(productSku === tagApproval.productSku ? { tags: 'Holidays, Christmas, Cats, Animals & Pets' } : {}),
  }));
  const previews = new Map(await Promise.all(['Adult', 'Youth'].map(async (variation, index) => {
    const bytes = await sharp({ create: { width: 1800, height: 1800, channels: 4,
      background: { r: 100 + index, g: 50, b: 20, alpha: 0.8 } } }).withMetadata({ density: 300 }).png({ palette: true }).toBuffer();
    const path = join(root, variation + '.png');
    writeFileSync(path, bytes);
    return [variation, { bytes, path, sha: createHash('sha256').update(bytes).digest('hex') }] as const;
  })));
  const planEvidence = new Map<string, Awaited<ReturnType<NonNullable<Parameters<typeof prepareProduction>[1]['readStaged']>>>>();
  for (const [index, row] of api.rows.entries()) {
    const productSku = row.productSku!;
    const scope = kittensPhaseCAssignments.get(productSku as Parameters<typeof kittensPhaseCAssignments.get>[0])!;
    const templateId = evidence.approved.config.mappings.find(mapping => mapping.garment === row.garment)!.templateId;
    const price = approvals.get(productSku)!;
    const color = { id: 900 + index, name: 'Fixture color ' + index, price,
      sizes: Array.from({ length: [24, 20, 10, 18][index]! }, (_, size) => 'Fixture size ' + size) };
    api.catalog.find(template => template.id === templateId)!.colors = [color];
    const { bytes, path, sha: sha256 } = previews.get(scope.variation)!;
    planEvidence.set(productSku, {
      artworkSku: scope.artworkSku, sheetArtworkName: row.sheetArtworkName!, designerAttribution: 'Fixture Designer',
      artwork: null, expectedShopifyTitle: null, approvedRetailPrice: price,
      supplierColors: [{ brand: 'Tultex', style: productSku.split('-')[1], code: '01', name: color.name,
        mockupifyColorId: color.id, evidence: 'Fixture supplier crosswalk' }],
      stagedMockup: { scope: 'mockup_only', policy: 'mockup-only-resize-palette-v1', executionAuthorized: false,
        png: bytes, variation: scope.variation, sourceDigest: mockupifyDigest([masterInput, [row]]),
        preparedPath: path, preparedSha256: sha256, originalSha256: sha256, originalRef: 'drive:fixture@revision:verified',
        realizedSource: { folderId: 'fixture-folder', revisionId: 'verified' },
        provenance: { designId: 'fixture', designer: 'Fixture Designer', productionDriveFileId: 'fixture-production',
          productionSha256: sha256, mockupifySha256: sha256, originalDriveFileId: 'fixture', originalSha256: sha256 },
      },
    });
  }
  await discover();
  const snapshot = queue.snapshot();
  const sources = queue.readSourceObservations(snapshot.items.flatMap(item => item.source ? [item.source.digest] : []));
  const report = await planProductionQueue({ snapshot, sources, registry: state.registry, artworkScan: null, config: null,
    preparation: planEvidence, approved: evidence.approved, reviews: [], diagnostics: [], now: state.now }, { details: true });
  assert.equal(report.results?.filter(item => item.status === 'READY_FOR_PHASE_C').length, 4);
  const before = [readFileSync(queuePath), readFileSync(workerPath)];
  const reads: string[] = [];
  const prepare = (productSku: string) => prepareProduction(productSku, { ...evidence, inputs: new Map(),
    readStaged: async sku => { reads.push(sku); return planEvidence.get(sku)!; },
  }, () => state.now);
  const reports: Awaited<ReturnType<typeof prepareProduction>>[] = [];
  for (const [productSku, price] of approvals) {
    const result = await prepare(productSku);
    reports.push(result);
    assert.equal(result.state, 'AWAITING_OWNER_REVIEW');
    assert.equal(result.executionAuthorized, false);
    assert.equal(result.plan.artwork.mockupOnlyApproval?.scope, 'mockup_only');
    assert.equal(result.plan.artwork.lossyApproval, undefined);
    assert.ok(result.plan.expectedShopify.variants.every(variant => variant.price === price));
  }
  assert.equal(reports.reduce((sum, result) => sum + result.plan.expectedShopify.variants.length, 0), 72);
  assert.equal(reads.length, 8);
  assert.deepEqual([readFileSync(queuePath), readFileSync(workerPath)], before);
  assert.deepEqual(api.posts, []);

  const journalPath = join(root, 'artwork-receipt-copy.sqlite');
  using receipt = new DatabaseSync(journalPath);
  receipt.exec('CREATE TABLE artwork_runs (id INTEGER PRIMARY KEY, recorded_at INTEGER, report TEXT)');
  const handoffs = [...previews].map(([variation, image]) => ({
    artworkSku: variation === 'Adult' ? '7216454957' : '2874528761', variation, status: 'REUSED',
    driveFileId: 'fixture-production', source: { sha256: image.sha }, output: { sha256: image.sha, sizeBytes: image.bytes.length },
  }));
  const addHandoffs = (results: unknown[]) => receipt.prepare('INSERT INTO artwork_runs(recorded_at, report) VALUES (?, ?)')
    .run(state.now, JSON.stringify({ results }));
  addHandoffs(handoffs);
  const sku = '7216454957-320';
  const stagedReads = { ...evidence, inputs: new Map(), readStaged: async (productSku: string) => planEvidence.get(productSku)! };
  const bridge = (productSku = sku) => previewPhaseCRegistration(productSku, stagedReads, journalPath, () => state.now);
  const registeredPreviews = await Promise.all([...approvals.keys()].map(bridge));
  assert.deepEqual(registeredPreviews.map(result => result.variantCount), [24, 20, 10, 18]);
  assert.deepEqual(registeredPreviews.map(result => result.templateId), [10683, 10680, 10682, 10681]);
  assert.equal(new Set(registeredPreviews.map(result => result.plan.correlation.correlationId)).size, 4);
  assert.equal(new Set(registeredPreviews.map(result => result.pngSha256)).size, 2);
  assert.ok(registeredPreviews.every((result, index) =>
    result.plan.productionRow?.phaseCPlanDigest === reports[index]!.planDigest && !result.executionAuthorized &&
    result.plan.review.product.title === null && result.plan.review.product.descriptionHtml === null &&
    result.unresolvedReview.includes('exclusiveBatchControlEvidence') && result.unresolvedReview.includes('publicationSafety')));
  assert.deepEqual([readFileSync(queuePath), readFileSync(workerPath)], before);

  await assert.rejects(bridge('7216454957-235'), { code: 'PHASE_C_REGISTRATION_SKU' });
  const art = planEvidence.get(sku)!.stagedMockup!;
  art.variation = 'Youth';
  await assert.rejects(bridge(), { code: 'PHASE_C_REGISTRATION_SCOPE' });
  art.variation = 'Adult';
  const rowIndex = api.rows.findIndex(row => row.productSku === sku);
  const changedRow = { ...api.rows[rowIndex]! };
  api.rows[rowIndex]!.sourceRow++;
  await assert.rejects(bridge(), { code: 'PREPARATION_SOURCE_CHANGED' });
  api.rows[rowIndex] = changedRow;
  const sha = art.preparedSha256;
  art.preparedSha256 = '0'.repeat(64);
  await assert.rejects(bridge(), { code: 'MOCKUPIFY_PNG_EVIDENCE_MISMATCH' });
  art.preparedSha256 = sha;
  const originalPng = art.png;
  art.png = await sharp(originalPng).resize(900, 900).withMetadata({ density: 300 }).png({ palette: true }).toBuffer();
  art.preparedSha256 = createHash('sha256').update(art.png).digest('hex');
  art.provenance.mockupifySha256 = art.preparedSha256;
  await assert.rejects(bridge(), { code: 'PHASE_C_MOCKUP_DIMENSIONS' });
  art.png = originalPng;
  art.provenance.mockupifySha256 = art.preparedSha256 = sha;
  const color = api.catalog.find(template => template.id === 10681)!.colors[0]!;
  color.sizes.pop();
  await assert.rejects(bridge(), { code: 'PHASE_C_REGISTRATION_SCOPE' });
  color.sizes.push('Fixture size 17');
  color.price = '0.01';
  await assert.rejects(bridge(), { code: 'RETAIL_CATALOG_PRICE_MISMATCH' });
  color.price = '33.99';
  await assert.rejects(previewPhaseCRegistration(sku, stagedReads, undefined, () => state.now),
    { code: 'MOCKUPIFY_HANDOFF_JOURNAL_REQUIRED' });
  addHandoffs([{ artworkSku: '7216454957', variation: 'Adult', status: 'BLOCKED' }]);
  await assert.rejects(bridge(), { code: 'MOCKUPIFY_HANDOFF_SUPERSEDED' });
  addHandoffs(handoffs);
  state.now += maxDiscoveryAgeMs;
  await assert.rejects(bridge(), { code: 'PREPARATION_SCAN_STALE' });
  state.now = initialTime;
  await assert.rejects(previewPhaseCRegistration(sku, { ...stagedReads, readQueue: () => ({ ...snapshot, coverage: null }) },
    journalPath, () => state.now), { code: 'PREPARATION_SCAN_INCOMPLETE' });

  const { plan, planDigest } = registeredPreviews.find(result => result.productSku === sku)!;
  assert.throws(() => assertProductionRowPlan(plan), { code: 'MOCKUPIFY_PENDING_REVIEW' });
  const damaged = structuredClone(plan);
  damaged.correlation.sourceRow++;
  assert.throws(() => assertProductionRowPlan(damaged, true), { code: 'PRODUCTION_ROW_SCOPE' });
  damaged.correlation.sourceRow--;
  damaged.correlation.mockupifyTemplateId = 10683;
  assert.throws(() => assertProductionRowPlan(damaged, true), { code: 'PRODUCTION_ROW_SCOPE' });
  damaged.correlation.mockupifyTemplateId = plan.correlation.mockupifyTemplateId;
  damaged.colors[0]!.mockupifyColorId++;
  assert.throws(() => assertProductionRowPlan(damaged, true), { code: 'PRODUCTION_ROW_SCOPE' });
  damaged.colors[0]!.mockupifyColorId--;
  damaged.review.product.variants![0]!.price = '0.01';
  assert.throws(() => assertProductionRowPlan(damaged, true), { code: 'PRODUCTION_ROW_SCOPE' });

  assert.throws(() => registrationApproval({ scope: 'local_registration_only', planDigest: '0'.repeat(64) }, plan),
    { code: 'MOCKUPIFY_REGISTRATION_APPROVAL_REQUIRED' });
  const approved = registrationApproval({ scope: 'local_registration_only', planDigest,
    approvedBy: 'Fixture owner', evidence: 'Fixture explicit local registration approval' }, plan);
  const store = new Store(workerPath, { existing: true });
  try {
    assert.equal(nextProductionMockupifyOperation(null).stage, 'REGISTER_BATCH_PLAN');
    let acceptFixturePosts = false;
    let fixturePostError: unknown;
    const transport = t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
      if (!acceptFixturePosts) assert.equal(init.method, 'GET');
      const headers = new Headers(init.headers);
      headers.set('authorization', 'Bearer mockupify-simulation');
      try {
        return await api.fetch(new URL(url.pathname + url.search, 'https://mockupify.invalid'), { ...init, headers });
      } catch (error) {
        fixturePostError = error;
        throw error;
      }
    });
    await store.verifyMockupifyDurability(root);
    const registrationEvents: BatchStageEvent[] = [];
    const writer = new SupervisedMockupifyWriter({ store, env: { ...mockupifyEnv, TEES4_ARTWORK_UPLOAD_JOURNAL: journalPath },
      mode: 'production', shopify: { ...evidence.shopify, productForExport: async () => assert.fail('Unexpected export read'),
        verifyExportPublicationAccess: async () => assert.fail('Unexpected publication check') },
      readSource: evidence.readSource, clock: () => state.now,
      batchStage: batchStages(event => registrationEvents.push(event)) });
    const bytes = previews.get('Adult')!.bytes;
    const revalidate = async () => (await bridge()).plan;
    await assert.rejects(writer.registerProductionRow(plan, bytes), { code: 'MOCKUPIFY_REGISTRATION_APPROVAL_REQUIRED' });
    await assert.rejects(writer.registerProductionRow(plan, bytes, approved, async () => damaged),
      { code: 'PHASE_C_REGISTRATION_CHANGED' });
    assert.equal(transport.mock.callCount(), 0);
    assert.deepEqual(registrationEvents.map(({ stage, state }) => [stage, state]), [
      ['REGISTRATION_LOCAL_EVIDENCE', 'started'], ['REGISTRATION_LOCAL_EVIDENCE', 'completed'],
      ['REGISTRATION_PHASE_C', 'started'], ['REGISTRATION_PHASE_C', 'failed'],
    ]);
    registrationEvents.length = 0;
    const journal = await writer.registerProductionRow(plan, bytes, approved, revalidate);
    assert.ok(registrationEvents.some(event => event.stage === 'SHOPIFY_PRODUCT_DETAILS' && event.state === 'completed'));
    assert.equal(registrationEvents.at(-1)?.stage, 'REGISTRATION_JOURNAL_COMMIT');
    assert.equal(registrationEvents.at(-1)?.state, 'completed');
    assert.equal(journal.registrationState, 'pending_review');
    assert.deepEqual(journal.claims, {});
    assert.equal(journal.batchId, null);
    assert.equal(nextProductionMockupifyOperation(journal).stage, 'HOLD');
    assert.deepEqual(await writer.registerProductionRow(plan, bytes, approved, async () => plan), journal);
    const history = store.inspectMockupifyJournal(plan.correlation.correlationId).history;
    assert.equal(history.length, 2);
    assert.deepEqual(history[0], { event: 'production_local_registration_approved', ...approved, at: state.now });
    const conflict = structuredClone(plan);
    conflict.productionRow!.exportEvidenceDigest = '1'.repeat(64);
    await assert.rejects(writer.registerProductionRow(conflict, bytes, { ...approved, planDigest: mockupifyDigest(conflict) },
      async () => conflict), { code: 'MOCKUPIFY_JOURNAL_CONFLICT' });
    await assert.rejects(writer.dispatch(plan.correlation.correlationId, 'create_batch'), { code: 'MOCKUPIFY_PENDING_REVIEW' });
    const isolated = join(root, 'Tees4-Production-Worker', 'phase-c-isolated-discovery');
    mkdirSync(isolated, { recursive: true });
    const local = { LOCALAPPDATA: root, TEES4_DATABASE: join(isolated, 'registry.sqlite'),
      TEES4_PRODUCTION_QUEUE_DATABASE: join(isolated, 'christmas-kittens-queue.sqlite'),
      TEES4_ARTWORK_UPLOAD_JOURNAL: join(isolated, 'handoff.sqlite') };
    using registry = new DatabaseSync(workerPath, { readOnly: true });
    using discovery = new DatabaseSync(queuePath, { readOnly: true });
    await backup(registry, local.TEES4_DATABASE);
    await backup(discovery, local.TEES4_PRODUCTION_QUEUE_DATABASE);
    await backup(receipt, local.TEES4_ARTWORK_UPLOAD_JOURNAL);
    const approvalFile = join(isolated, 'approval.json');
    writeFileSync(approvalFile, JSON.stringify(approved));
    const values = { plan: writeRegistrationPreview(join(isolated, 'registration.json'), local, plan),
      png: previews.get('Adult')!.path };
    const copied = readFileSync(local.TEES4_DATABASE);
    const providerCalls = transport.mock.callCount();
    const localPreview = await runProductionCommand('production-mockupify-batch-register', [], values, local);
    assert.ok('planDigest' in localPreview);
    assert.equal(localPreview.planDigest, planDigest);
    await assert.rejects(runProductionCommand('production-mockupify-batch-register', [], { ...values, register: true }, local),
      { code: 'MOCKUPIFY_REGISTRATION_APPROVAL_REQUIRED' });
    const retry = await runProductionCommand('production-mockupify-batch-register', [],
      { ...values, register: true, approval: approvalFile }, local);
    assert.ok('reused' in retry && retry.reused);
    assert.equal(transport.mock.callCount(), providerCalls);
    assert.deepEqual(readFileSync(local.TEES4_DATABASE), copied);
    assert.ok(transport.mock.calls.every(call => call.arguments[1]?.method === 'GET'));
    // Use the real supervised writer and journal with a stand-in provider transport.
    acceptFixturePosts = true;
    api.expectedPng = bytes;
    api.expectedDesign = plan.review.design;
    api.exportTemplate = { id: plan.correlation.mockupifyTemplateId,
      title: api.catalog.find(template => template.id === plan.correlation.mockupifyTemplateId)!.title };
    state.now = api.now = initialTime;
    const liveInput = { ...planEvidence.get(sku)!, stagedCatalogDigest: mockupifyDigest(plan.catalogColors) };
    const asset = async (currentPlan: typeof plan) => verifyRegisteredMockup(currentPlan, liveInput, journalPath);
    const descriptionHtml = '<p>' + plan.review.design.description + '</p>';
    const title = plan.source.title + ' Hoodie';
    const providerReview = {
      registeredPlanDigest: planDigest, by: 'Fixture reviewer', evidence: 'Independent fixture output',
      observedAt: api.now, templateId: plan.correlation.mockupifyTemplateId, colorIds: plan.correlation.mockupifyColorIds,
      livePublications: 0, stagedPublications: 0, remainsUnpublishedUntilReview: true,
      review: { ...plan.review, shop: { ...plan.review.shop, connectionEvidence: 'Fixture linked account' },
        product: { ...plan.review.product, title, descriptionHtml },
        initialDescriptionEvidence: 'Fixture installed template description',
        exclusiveBatchControlEvidence: 'Fixture exclusive batch',
        publicationSafety: { evidence: 'Fixture verified hold', startsAt: api.now, endsAt: api.now + 180 * 60_000, minimumMinutes: 60 } },
    };
    const sourceProduct = {
      id: productGid, title, descriptionHtml, vendor: plan.review.product.vendor, handle: 'fixture-created-product',
      status: 'ACTIVE', tags: plan.review.product.tags, productType: '', publishedAt: null, hasSalesChannelPublication: false,
      createdAt: new Date(api.now).toISOString(), updatedAt: new Date(api.now).toISOString(),
      options: ['Color', 'Size'].map((name, index) => ({ id: 'gid://shopify/ProductOption/' + (index + 1), name,
        position: index + 1, values: [...new Set(plan.review.product.variants!.map(variant => variant.options[name]!))] })),
      variants: plan.review.product.variants!.map((variant, index) => ({ id: 'gid://shopify/ProductVariant/' + (index + 1),
        sku: String(api.designId) + '-' + variant.options.Color + '-' + variant.options.Size, price: variant.price!,
        selectedOptions: Object.entries(variant.options).map(([name, value]) => ({ name, value })) })),
    };
    const id = plan.correlation.correlationId;
    const lock = store.productionPipeline.acquire();
    try {
      const guard = () => store.productionPipeline.guard(lock);
      const supervised = (session = store) => {
        const latest = store.getMockupifyJournal(id);
        return new SupervisedMockupifyWriter({ store: session, mode: 'production', phaseCSupervised: true, guardDispatch: guard,
          authorizeProductionRow: guard, readSource: evidence.readSource, clock: () => api.now, exportMarginMinutes: 60,
          batchStage: withoutBatchStages, env: { ...mockupifyEnv, TEES4_ARTWORK_UPLOAD_JOURNAL: journalPath },
          shopify: { ...evidence.shopify, productForExport: async gid => {
            assert.equal(gid, productGid);
            return sourceProduct;
          }, verifyExportPublicationAccess: async () => {} },
          starsPreflight: { verifyArtwork: asset, observation: {
            correlationId: id, shopId: shop.id, shopDomain: shop.domain, batchId: latest.batchId, designId: latest.designId,
            observedAt: api.now, connectionEvidence: 'Fixture current account', exclusiveBatchControlEvidence: 'Fixture current batch',
            publication: { verifiedAt: api.now, evidence: 'Fixture zero channels', livePublications: 0, stagedPublications: 0 },
            hextom: { verifiedAt: api.now, holdUntil: api.now + 180 * 60_000, evidence: 'Fixture paused rule', verifiedBy: 'Fixture reviewer',
              paused: true, noPendingWork: true, noInFlightWork: true },
          } },
        });
      };
      await assert.rejects(supervised().finalizePhaseCOperationReview(id, { ...providerReview, stagedPublications: 1 }, asset),
        { code: 'PHASE_C_PROVIDER_REVIEW_MISMATCH' });
      await assert.rejects(supervised().finalizePhaseCOperationReview(id, { ...providerReview,
        review: { ...providerReview.review, product: { ...providerReview.review.product, title, descriptionHtml: '<p>Other</p>' } },
      }, asset), { code: 'PHASE_C_PROVIDER_REVIEW_MISMATCH' });
      const reviewReader = new Store(workerPath, { existing: true, readOnly: true });
      try {
        const beforeReview = store.inspectMockupifyJournal(id);
        const beforeBytes = readFileSync(workerPath);
        await assert.rejects(supervised(reviewReader).previewPhaseCOperationReview(id,
          { ...providerReview, observedAt: api.now - 31 * 60_000 }, asset), { code: 'PHASE_C_PROVIDER_REVIEW_EXPIRED' });
        state.products = [{ ...sourceProduct, variants: [{ ...sourceProduct.variants[0]!, sku }] }];
        await assert.rejects(supervised(reviewReader).previewPhaseCOperationReview(id, providerReview, asset),
          { code: 'SHOPIFY_EXPORT_DUPLICATE_CANDIDATES' });
        state.products = [];
        const preview = await supervised(reviewReader).previewPhaseCOperationReview(id, providerReview, asset);
        assert.equal(preview.coverage.complete, true);
        assert.equal(preview.plan.review.product.variants?.length, 18);
        assert.deepEqual(store.inspectMockupifyJournal(id), beforeReview);
        assert.deepEqual(readFileSync(workerPath), beforeBytes);
      } finally { reviewReader.close(); }
      const finalized = await supervised().finalizePhaseCOperationReview(id, providerReview, asset);
      assert.equal(finalized.registrationState, 'finalized');
      assert.equal(finalized.phaseCOperationReview?.registeredPlanDigest, planDigest);
      assert.equal(nextProductionMockupifyOperation(finalized).operation, 'create_batch');
      assert.deepEqual(api.posts, []);

      const operationPreview = async (operation: 'create_batch' | 'upload_design' | 'start_export') => {
        const reader = new Store(workerPath, { existing: true, readOnly: true });
        try { return await supervised(reader).reviewStarsOperation(id, operation, operation === 'upload_design' ? bytes : undefined); }
        finally { reader.close(); }
      };
      state.products = [{ ...sourceProduct, variants: [{ ...sourceProduct.variants[0]!, sku }] }];
      await assert.rejects(operationPreview('create_batch'), { code: 'SHOPIFY_EXPORT_DUPLICATE_CANDIDATES' });
      state.products = [];
      const historicalDesign = {
        id: 541, title: 'Historical fixture design', batch: null, batch_name: null, created: new Date(api.now).toISOString(),
      };
      const designList = (design: unknown) => (path: string) => path === '/api/designs/' ?
        Response.json({ results: [design], count: 1, next: null }) : undefined;
      api.responseOverride = designList(historicalDesign);
      const beforeBatchPreview = store.inspectMockupifyJournal(id);
      const batchPreview = await operationPreview('create_batch');
      assert.deepEqual(batchPreview.request, {
        operation: 'create_batch', path: '/api/batches/', json: { name: plan.correlation.batchName },
      });
      for (const collision of [
        { design_id: plan.correlation.designReference },
        { title: plan.review.design.title, batch_name: undefined },
        { batch_name: plan.correlation.batchName },
      ]) {
        api.responseOverride = designList({ ...historicalDesign, ...collision });
        await assert.rejects(operationPreview('create_batch'), { code: 'MOCKUPIFY_RECONCILIATION_REQUIRED' });
      }
      assert.deepEqual(store.inspectMockupifyJournal(id), beforeBatchPreview);
      assert.deepEqual(api.posts, []);
      delete api.responseOverride;
      const dispatch = async (operation: 'create_batch' | 'upload_design' | 'start_export') => {
        const active = supervised();
        const candidate = await operationPreview(operation);
        await assert.rejects(active.dispatch(id, operation, undefined, bytes), { code: 'MOCKUPIFY_APPROVAL_REQUIRED' });
        return active.dispatch(id, operation, { operation, digest: candidate.approvalDigest, by: 'Fixture owner',
          evidence: 'Fixture separate authorization', expiresAt: api.now + 60_000 }, operation === 'upload_design' ? bytes : undefined);
      };

      api.afterPost = async path => { if (path === '/api/batches/') throw new Error('Fixture interrupted response'); };
      const interrupted = await dispatch('create_batch');
      assert.equal(interrupted.claims.create_batch?.state, 'uncertain');
      assert.equal(api.batches.at(-1)?.name, plan.correlation.batchName, String(fixturePostError));
      await assert.rejects(operationPreview('create_batch'), { code: 'MOCKUPIFY_ALREADY_CLAIMED' });
      delete api.afterPost;
      assert.equal((await supervised().reconcile(id)).batchId, null);
      const recovered = await supervised().reconcile(id, { operation: 'create_batch', remoteId: api.nextBatchId,
        requestDigest: interrupted.claims.create_batch!.requestDigest, by: 'Fixture reviewer', evidence: 'Exact isolated batch',
        dispatcherStoppedEvidence: 'Fixture request ended' });
      assert.equal(recovered.claims.create_batch?.state, 'recovered');
      assert.equal((await dispatch('upload_design')).designId, api.designId);
      api.afterPost = async path => { if (path === '/api/exports/') throw new Error('Fixture lost export acknowledgment'); };
      const exported = await dispatch('start_export');
      assert.equal(exported.claims.start_export?.state, 'uncertain');
      assert.equal(exported.exportId, null);
      await assert.rejects(operationPreview('start_export'), { code: 'MOCKUPIFY_ALREADY_CLAIMED' });
      delete api.afterPost;
      api.finish(plan.correlation.mockupifyColorIds);
      const detail = api.exports[0]!;
      detail.id = tagApproval.exportId;
      Object.assign(detail.products[0]!, { shopify_product_id: productGid.split('/').at(-1), shopify_product_gid: productGid });
      sourceProduct.tags = [...tagApproval.tags, 'unknown'];
      const held = await supervised().reconcile(id);
      assert.equal(held.exportStatus, 'held');
      assert.equal(held.exportId, tagApproval.exportId);
      assert.equal(held.skuHandoff, undefined);
      for (const tags of [
        finalized.plan.review.product.tags, [...tagApproval.tags, 'unknown'], tagApproval.tags.filter(tag => tag !== 'adjust'),
        tagApproval.tags.map(tag => tag === 'Adult' ? 'adult' : tag), [...tagApproval.tags, '320'],
      ]) {
        sourceProduct.tags = tags;
        assert.equal((await supervised().reconcile(id)).exportStatus, 'held');
      }
      sourceProduct.tags = [...tagApproval.tags].reverse();
      const remoteProduct = detail.products[0]!;
      remoteProduct.product = { ...remoteProduct.product, id: 10682 };
      assert.equal((await supervised().reconcile(id)).exportStatus, 'held');
      remoteProduct.product = api.exportTemplate;

      const pilotRow = api.rows.find(row => row.productSku === sku)!;
      pilotRow.completion = 'Yes';
      const sourceHeld = await supervised().reconcile(id);
      assert.equal(sourceHeld.exportStatus, 'held');
      assert.equal(sourceHeld.skuHandoff, undefined);
      const beforeDiagnostic = store.inspectMockupifyJournal(id);
      const beforeDiagnosticBytes = readFileSync(workerPath);
      const diagnosed = await diagnoseRegisteredMockupifySource(workerPath, sku, evidence.readSource);
      assert.equal(diagnosed.sourceMatches, false);
      assert.equal(diagnosed.identityMatches, true);
      assert.deepEqual(diagnosed.matchingSkuRows, [pilotRow.sourceRow]);
      assert.deepEqual(diagnosed.differences, [{ field: 'completion', column: 'I', kind: 'completion_state_changed',
        registered: null, current: 'Yes', registeredPresent: true, currentPresent: true }]);
      assert.deepEqual(store.inspectMockupifyJournal(id), beforeDiagnostic);
      assert.deepEqual(readFileSync(workerPath), beforeDiagnosticBytes);

      const formatted = await diagnoseRegisteredMockupifySource(workerPath, sku, async () =>
        api.rows.map(row => row === pilotRow ? { ...row, completion: null, title: row.title + ' ' } : row));
      assert.equal(formatted.sourceMatches, false);
      assert.equal(formatted.differences[0]?.kind, 'formatting_only');
      const moved = await diagnoseRegisteredMockupifySource(workerPath, sku, async () =>
        api.rows.map(row => row === pilotRow ? { ...row, sourceRow: 999 } : row));
      assert.equal(moved.identityMatches, false);
      assert.deepEqual(moved.matchingSkuRows, [999]);
      assert.equal(moved.physicalRowMatches, 0);

      pilotRow.completion = null;
      const unchanged = await diagnoseRegisteredMockupifySource(workerPath, sku, evidence.readSource);
      assert.equal(unchanged.sourceMatches, true);
      assert.equal(unchanged.currentSourceDigest, unchanged.registeredSourceDigest);
      assert.deepEqual(unchanged.differences, []);
      const verified = await supervised().reconcile(id);
      assert.equal(verified.exportId, held.exportId);
      assert.equal(verified.batchId, held.batchId);
      assert.equal(verified.designId, held.designId);
      assert.deepEqual(verified.claims, held.claims);
      assert.deepEqual(verified.plan, finalized.plan);
      const history = store.inspectMockupifyJournal(id).history;
      const readback = history.filter(event => typeof event === 'object' && event && 'event' in event &&
        event.event === 'shopify_reconciliation').at(-1) as { verified: { tagApproval: unknown; metadataIssues: string[] }[] };
      assert.deepEqual(readback.verified[0]?.metadataIssues, []);
      assert.deepEqual(readback.verified[0]?.tagApproval, {
        ...tagApproval, digest: mockupifyDigest(tagApproval), originalExpectedTags: finalized.plan.review.product.tags,
      });
      assert.equal(verified.exportStatus, 'validated_for_binding_review');
      assert.equal(verified.claims.start_export?.state, 'recovered');
      assert.equal(verified.skuHandoff?.assignment.productId, productGid);
      assert.equal(verified.skuHandoff?.assignment.productSku, sku);
      assert.equal(verified.skuHandoff?.variants.length, 18);
      assert.ok(sourceProduct.variants.every(variant => variant.price === '33.99'));
      assert.deepEqual(verified.skuHandoff?.variants.map(variant => variant.variantId).sort(),
        sourceProduct.variants.map(variant => variant.id).sort());
      const templateFile = join(root, 'fixture-template-evidence.json');
      const template = api.catalog.find(entry => entry.id === tagApproval.templateId)!;
      writeFileSync(templateFile, JSON.stringify({
        schemaVersion: 1, shopId: shop.id, shopDomain: shop.domain, templateId: template.id,
        garment: plan.source.garment, title: template.title, type: template.type, description: '',
        tags: ['320', 'Adult', 'hoodie', 'readytobuy', 'adjust'], catalogDigest: templateCatalogDigest(template),
        titleProjection: 'design_title_then_template_title', grantApprovedAt: api.now - 300,
        dashboard: { observedAt: api.now - 200, reference: 'Fixture installed template' },
        review: { by: 'Fixture owner', evidence: 'Fixture approved record', reviewedAt: api.now - 100, expiresAt: api.now + 60_000 },
        reference: { productSku: sku, batchId: held.batchId, designId: held.designId, exportId: held.exportId, productGid },
      }));
      const reference = readTemplateEvidence(templateFile, api.now);
      assert.equal(reference.schemaVersion, 1);
      const referenceProvider = evidence.mockupify();
      await verifyTemplateReference(reference, store, referenceProvider);
      await assert.rejects(verifyTemplateReference({ ...reference, tags: ['adjust', 'unrelated'] }, store, referenceProvider),
        { code: 'PHASE_C_TEMPLATE_EVIDENCE_INVALID' });
      await assert.rejects(verifyTemplateReference({ ...reference, reference: { ...reference.reference, exportId: 1 } }, store, referenceProvider),
        { code: 'PHASE_C_TEMPLATE_EVIDENCE_INVALID' });
      assert.deepEqual(api.posts, ['/api/batches/', '/api/designs/', '/api/exports/']);
    } finally { store.productionPipeline.release(lock); }
  } finally { store.close(); }
  const writes = api.posts.length;
  state.now += maxDiscoveryAgeMs;
  await assert.rejects(prepare(sku), { code: 'PREPARATION_SCAN_STALE' });
  assert.equal(reads.length, 8);
  state.now = initialTime;
  state.products = [{
    id: productGid, title: 'Fixture existing product', handle: 'fixture-existing-product', vendor: 'Fixture vendor',
    status: 'ACTIVE', tags: [], productType: '', createdAt: '2026-01-01', updatedAt: '2026-01-01',
    publishedAt: null, options: [], variants: [{ id: 'gid://shopify/ProductVariant/123', sku, selectedOptions: [] }],
  }];
  await assert.rejects(prepare(sku), { code: 'PREPARATION_SHOPIFY_DUPLICATE' });
  assert.equal(api.posts.length, writes);
});

test('registration output and databases are fenced to the isolated review directory', t => {
  const { root } = fixture(t);
  const isolated = join(root, 'Tees4-Production-Worker', 'phase-c-isolated-discovery');
  mkdirSync(isolated, { recursive: true });
  const database = (name: string) => {
    const path = join(isolated, name);
    writeFileSync(path, '');
    return path;
  };
  const queue = database('christmas-kittens-queue.sqlite');
  const worker = database('registration.sqlite');
  const receipt = database('artwork-copy.sqlite');
  const env = { LOCALAPPDATA: root, TEES4_ARTWORK_UPLOAD_JOURNAL: receipt };
  assert.equal(isolatedRegistrationPaths(queue, worker, env), receipt);
  assert.throws(() => isolatedRegistrationPaths(queue, join(root, 'worker.sqlite'), env), { code: 'PHASE_C_ISOLATED_PATH' });
  assert.throws(() => isolatedRegistrationPaths(queue, worker, { ...env, TEES4_ARTWORK_UPLOAD_JOURNAL: worker }), { code: 'PHASE_C_ISOLATED_PATH' });
  const path = join(isolated, 'preview.json');
  const plan = {} as Parameters<typeof writeRegistrationPreview>[2];
  assert.equal(writeRegistrationPreview(path, env, plan), path);
  assert.throws(() => writeRegistrationPreview(path, env, plan), { code: 'EEXIST' });
  assert.throws(() => writeRegistrationPreview(join(root, 'outside.json'), env, plan), { code: 'PHASE_C_ISOLATED_PATH' });
});

for (const scenario of ['supervised', 'unattended', 'unattended quality review', 'unattended published',
  'unattended expired readback', 'legacy full cycle', 'spreadsheet-first full cycle', 'standing binding full cycle'] as const) {
test(`a new Master Input SKU admits under ${scenario} and never resends an interrupted batch create`, async t => {
  const continuous = scenario !== 'supervised';
  const quality = scenario === 'unattended quality review';
  const published = scenario === 'unattended published';
  const expired = scenario === 'unattended expired readback';
  const bindingCycle = scenario === 'standing binding full cycle';
  const spreadsheet = bindingCycle || scenario === 'spreadsheet-first full cycle';
  const integrated = spreadsheet || scenario === 'legacy full cycle';
  const scale = integrated && process.env.TEES4_SYNTHETIC_FULL_WORKFLOW === 'true';
  const { parseAdmissionPolicy, assertStandingAdmissionPlan } = await import('../src/production-admission-policy.js');
  const { advanceAuthorizedPhaseC, advanceBoundedPhaseCCreation } = await import('../src/production-mockupify-authorized-cycle.js');
  const { mockupifyDigest, standingRegistrationScope } = await import('../src/mockupify-writer-model.js');
  const { api, evidence, state, discover, workerPath, root, queue } = fixture(t, shop);
  const identityCatalog = spreadsheet ? new CandidateIdentityCatalog(join(root, 'identity.sqlite')) : undefined;
  const counts = { catalogIndexes: 0, catalogPages: 0, catalogDetails: 0, variantsInspected: 0, variantDelta: 0, exactSkuRequests: 0,
    skuPrefixRequests: 0 };
  const catalogueSize = scale ? 4267 : 0;
  const unrelated = Array.from({ length: catalogueSize }, (_, index) => ({
    id: 'gid://shopify/Product/' + (index + 20000), updatedAt: '2026-01-01T18:00:00Z',
  }));
  const byId = new Map(unrelated.map((row, index) => [row.id, index]));
  const readProduct = async (id: string) => {
    const index = byId.get(id);
    if (index === undefined) return evidence.shopify.product(id);
    const length = 97 + Number(index < 415973 - 97 * 4267);
    counts.variantsInspected += length;
    return { ...unrelated[index]!, title: 'Existing art ' + index, handle: 'existing-' + index, status: 'ACTIVE',
      tags: [], publishedAt: null, vendor: 'Existing vendor', productType: 'Existing type', createdAt: '2026-01-01T18:00:00Z',
      options: [], variants: Array.from({ length }, (_, n) => ({ id: 'gid://shopify/ProductVariant/' + (20000 + index * 100 + n),
        sku: 'CAT-' + index + '-' + n, selectedOptions: [] })) };
  };
  const shopify = {
    ...evidence.shopify,
    async catalog(progress?: (pages: number, products: number) => void) {
      counts.catalogIndexes++;
      const pages = Math.max(1, Math.ceil(catalogueSize / 100));
      counts.catalogPages += pages;
      progress?.(pages, catalogueSize);
      return unrelated;
    },
    async product(id: string) { counts.catalogDetails++; return readProduct(id); },
    async *catalogDetails(ids: string[]) {
      for (let n = 0; n < ids.length; n += 10) {
        counts.catalogDetails++;
        for (const id of ids.slice(n, n + 10)) yield { id, snapshot: await readProduct(id) };
      }
    },
    async changedVariantOwners() { counts.variantDelta++; return []; },
    async variantSkuPrefixOwners() { counts.skuPrefixRequests++; return []; },
    async exactSkuOwners(skus: readonly string[]) { counts.exactSkuRequests += Math.ceil(skus.length / 20); return []; },
  };
  const candidateReader = identityCatalog ? { catalog: identityCatalog, shopify } : undefined;
  const legacyCache = integrated && !spreadsheet ? new ShopifyCatalogCache(join(root, 'legacy-catalog-cache.sqlite'), false) : undefined;
  const source = { ...api.rows[0]!, productSku: '1234567890-320', artworkSku: '1234567890',
    sourceRow: 31, title: 'New fixture design', garment: 'Adult Sweatshirt' };
  api.rows = [source];
  if (!integrated) await discover();
  const png = await sharp({ create: { width: 900, height: 600, channels: 4, background: '#ff660080' } })
    .withMetadata({ density: 300 }).png({ palette: true }).toBuffer();
  const sha = createHash('sha256').update(png).digest('hex');
  const preparedPath = join(root, 'standing.png');
  writeFileSync(preparedPath, png);
  const journalPath = join(root, 'standing-artwork.sqlite');
  using receipts = new DatabaseSync(journalPath);
  receipts.exec('CREATE TABLE artwork_runs (id INTEGER PRIMARY KEY, recorded_at INTEGER, report TEXT)');
  receipts.prepare('INSERT INTO artwork_runs(recorded_at, report) VALUES (?, ?)').run(state.now, JSON.stringify({ results: [
    { artworkSku: source.artworkSku, variation: 'Adult', status: 'REUSED', driveFileId: 'fixture-production',
      source: { sha256: sha }, output: { sha256: sha, sizeBytes: png.length } },
  ] }));
  const price = '5.00';
  const sizes = integrated ? ['S', 'M', 'L', 'XL', '2XL'] : ['M'];
  api.catalog.find(entry => entry.id === 10681)!.colors = [{ id: 959, name: 'Black', price, sizes }];
  source.rawColors = '50';
  if (scale) api.rows.push(...Array.from({ length: 402 }, (_, n) => ({
    ...source, sourceRow: n + 32, productSku: (7000000000 + n) + '-320', artworkSku: String(7000000000 + n),
    title: 'Queued art ' + n, completion: 'Yes',
  })));
  const maintenanceStarted = performance.now();
  if (identityCatalog || legacyCache) {
    await discoverProduction(queue, { ...evidence, shopify,
      ...(identityCatalog ? { identityCatalog } : {}), ...(legacyCache ? { catalogCache: legacyCache } : {}),
    }, () => state.now);
    for (const field of Object.keys(counts) as (keyof typeof counts)[]) counts[field] = 0;
  }
  const maintenanceMs = performance.now() - maintenanceStarted;
  if (!integrated) await discover();
  const policy = parseAdmissionPolicy({ schemaVersion: continuous ? 3 : 2, enabled: true, owner: 'Fixture owner', evidence: 'Standing authorization',
    shopId: shop.id, shopDomain: shop.domain, spreadsheetId: masterInput.spreadsheetId, observation: join(root, 'hold.json'),
    approvedAt: state.now - 1000, expiresAt: state.now + 3 * 3600_000, ...(continuous ? { creationMode: 'owner-authorized-window-v1' } : { maxProducts: 1 }),
    templates: [{ id: 10681, garment: source.garment, price, metadataDigest: '1'.repeat(64) }] }, state.now);
  // The isolated quarantine rehearsal preloads synthetic journal and event pins.
  const seed = (globalThis as { seedHistoricalFixture?: (path: string, digest: string) => void }).seedHistoricalFixture;
  if (seed && scenario === 'spreadsheet-first full cycle') {
    seed(workerPath, policy.digest);
    evidence.readRegistry = () => readProductionRegistry(workerPath, shop.id, true);
    const registry = evidence.readRegistry();
    assert.equal(registry.quarantine?.status, 'QUARANTINED_UNSETTLED');
    assert.throws(() => assertQueueRegistry(registry, shop.id, 'wrong'));
    assertQueueRegistry(registry, shop.id, policy.digest);
    const { selectStandingJournal } = await import('../src/production-mockupify-authorized-cycle.js');
    const held = registry.exports[0]!.journal;
    const reserved = held.plan.correlation.productSku;
    const route = (records: ProductionRegistry, sku?: string) => standingQueueRoute(records, shop.id, policy.digest, sku);
    assert.equal(route(registry).actionable.length, 0);
    assert.equal(selectStandingJournal(route(registry, source.productSku).actionable, source.productSku), undefined);
    assert.throws(() => route(registry, reserved), { code: 'QUARANTINED_UNSETTLED' });
    assert.throws(() => selectStandingJournal([held], reserved), { code: 'QUARANTINED_UNSETTLED' });
    const duplicate = { ...source, productSku: reserved, completion: null };
    assert.equal(selectSheetQueue([duplicate, { ...duplicate, sourceRow: 999 }], [], () => new Map(),
      registry, policy, new Map()).ordered.length, 0);
    const pending = structuredClone(held);
    delete pending.trackedCompletion;
    pending.plan.correlation.correlationId = 'pending';
    pending.plan.correlation.productSku = source.productSku;
    pending.plan.productionRow!.standingPolicyDigest = policy.digest;
    pending.designId = 88001;
    pending.batchId = 88002;
    pending.exportId = 88003;
    pending.shopifyProductGid = null;
    pending.observedProductGids = [];
    Reflect.deleteProperty(pending, 'externalShopifyReadback');
    pending.exportStatus = 'pending';
    pending.claims.start_export!.state = 'acknowledged';
    const completing = { ...registry, exports: [...registry.exports, { journal: pending, history: [] }] };
    assert.equal(route(completing).outstanding, pending);
    assert.equal(route(registry).allowAdmission, true);
    assert.equal(shouldAdvanceTarget(true, true, () => route(registry, source.productSku)), true);
    assert.equal(shouldAdvanceTarget(true, false, () => route(completing, 'deferred-second')), false);
    assert.equal(shouldAdvanceTarget(false, false, () => route(completing, source.productSku)), true);
    const handoff = structuredClone(pending);
    handoff.skuHandoff = { exportId: handoff.exportId! } as NonNullable<typeof pending.skuHandoff>;
    handoff.exportTerminal = true;
    const unstarted = structuredClone(pending);
    unstarted.plan.correlation.correlationId = 'fresh';
    unstarted.plan.correlation.productSku = 'fresh';
    unstarted.claims = {};
    unstarted.exportId = null;
    const waiting = route({ ...registry, exports: [...registry.exports,
      { journal: unstarted, history: [] }, { journal: handoff, history: [] }] });
    assert.equal(waiting.allowAdmission, false);
    assert.deepEqual(waiting.actionable, [handoff]);
    assert.equal(selectStandingJournal(route(completing, source.productSku).actionable, source.productSku), pending);
    assert.throws(() => route(completing, 'other'), { code: 'PHASE_C_CANDIDATE_UNAVAILABLE' });
    assert.throws(() => route({ ...completing, dispatches: [{ id: 'other', kind: 'initial', productId: 'p', settled: false }] }));
    for (const operation of ['create_batch', 'upload_design', 'start_export'] as const) {
      for (const state of ['uncertain', 'dispatching'] as const) {
        for (const identity of ['same SKU', 'same batch', 'same design', 'different', 'same correlation']) {
          const other = structuredClone(held);
          if (identity !== 'same SKU') other.plan.correlation.productSku = 'other';
          if (identity !== 'same correlation') other.plan.correlation.correlationId = 'other';
          if (identity !== 'same batch') other.batchId = 99001;
          if (identity !== 'same design') other.designId = 99002;
          if (identity !== 'same correlation') delete other.trackedCompletion;
          other.claims = { [operation]: { ...held.claims.start_export!, state, request: { operation } } };
          for (const records of [registry, completing]) {
            const conflict = { ...records, exports: [...records.exports, { journal: other, history: [] }] };
            assert.throws(() => route(conflict), { code: 'PIPELINE_RECONCILE_REQUIRED' });
            assert.throws(() => route(conflict, source.productSku), { code: 'PIPELINE_RECONCILE_REQUIRED' });
          }
        }
      }
    }
    const extra = structuredClone(pending);
    extra.exportId = 99003;
    extra.plan.correlation.correlationId = 'other-active';
    assert.throws(() => route({ ...completing, exports: [...completing.exports, { journal: extra, history: [] }] }),
      { code: 'PHASE_C_OUTSTANDING_EXPORT_LIMIT' });
    assert.deepEqual(api.posts, []);
  }
  const masterRowBeforeFence = structuredClone(source);
  const workflowStart = performance.now();
  let selectionMs = 0;
  const select = async () => {
    const started = performance.now();
    if (!spreadsheet) await discoverProduction(queue, { ...evidence, shopify,
      ...(legacyCache ? { catalogCache: legacyCache } : {}),
    }, () => state.now);
    else {
      const live = await evidence.readSource();
      const selected = selectSheetQueue(live, queue.snapshot().items, keys => queue.readSourceObservations(keys),
        evidence.readRegistry(), policy, new Map());
      assert.equal(selected.ordered[0]?.productSku, source.productSku);
      assert.equal(masterRowBeforeFence.productSku, selected.ordered[0]?.productSku);
      const checkpointPath = join(root, 'checkpoint.sqlite');
      const first = new SheetQueueCheckpoint(checkpointPath);
      first.record(selected.ordered[0]!, state.now, undefined, undefined, true);
      first.close();
      const reopened = new SheetQueueCheckpoint(checkpointPath);
      assert.equal(reopened.lastAttempt(selected.ordered[0]!, state.now), state.now);
      reopened.close();
    }
    selectionMs = performance.now() - started;
  };
  if (integrated) await select();
  const expectedVariants = sizes.map(Size => ({ Color: 'Black', Size }));
  const candidateCheck = async (designId?: number) => {
    const owners = await verifyCandidateSkuOwners(shopify, shop, candidateSkuSet(source.productSku, expectedVariants, designId).searched);
    assert.deepEqual(owners, []);
  };
  if (spreadsheet) await candidateCheck();
  const preview = (readOnly = false) => previewPhaseCRegistration(source.productSku, { ...evidence,
    ...(integrated ? { shopify } : {}), ...(candidateReader ? { identityCatalog: candidateReader } : {}),
    ...(legacyCache ? { catalogCache: legacyCache } : {}), inputs: new Map(), readStaged: async () => ({
    artworkSku: source.artworkSku, sheetArtworkName: source.sheetArtworkName!, designerAttribution: 'Fixture Designer',
    artwork: null, expectedShopifyTitle: null, approvedRetailPrice: price,
    supplierColors: [{ brand: 'Tultex', style: '320', code: '50', name: 'Black',
      mockupifyColorId: 959, evidence: 'Fixture supplier crosswalk' }],
    stagedMockup: { scope: 'mockup_only', policy: 'mockup-only-resize-palette-v1', executionAuthorized: false,
      png, variation: 'Adult', sourceDigest: mockupifyDigest([masterInput, [source]]), preparedPath: readOnly ? null : preparedPath,
      preparedSha256: sha, originalSha256: sha, originalRef: 'drive:fixture@revision:verified',
      realizedSource: { folderId: 'fixture-folder', revisionId: 'verified', version: '1' },
      provenance: { designId: 'fixture', designer: 'Fixture Designer', productionDriveFileId: 'fixture-production',
        productionSha256: sha, mockupifySha256: sha, originalDriveFileId: 'fixture', originalSha256: sha } },
  }) }, journalPath, () => state.now, { digest: policy.digest, price, continuous, ...(readOnly ? { readOnly: true } : {}) });
  const { plan, planDigest } = await preview();
  assert.equal(plan.productionRow?.registrationScope, standingRegistrationScope);
  if (!integrated) {
    const before = readFileSync(workerPath);
    const offline = await preview(true);
    assert.equal(offline.executionAuthorized, false);
    assert.equal(offline.pngPath, null);
    assert.equal(offline.planDigest, planDigest);
    assert.ok(offline.coverage?.complete);
    assert.deepEqual(readFileSync(workerPath), before);
  }
  assert.deepEqual(api.posts, []);
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    const headers = new Headers(init.headers);
    headers.set('authorization', 'Bearer mockupify-simulation');
    return api.fetch(new URL(url.pathname + url.search, 'https://mockupify.invalid'), { ...init, headers });
  });
  let store = new Store(workerPath, { existing: true });
  try {
    await store.verifyMockupifyDurability(root);
    let lock = store.productionPipeline.acquire();
    try {
      const guard = () => store.productionPipeline.guard(lock);
      let publishedProduct: ProductRead | undefined;
      let baseVerified = false;
      api.exportTemplate = { id: 10681, title: 'Hoodie' };
      const completionId = () => store.getMockupifyJournal(plan.correlation.correlationId).exportId!;
      const completionScope = () => ({ sku: source.productSku, correlationId: plan.correlation.correlationId, exportId: completionId(),
        read: () => store.inspectMockupifyJournal(plan.correlation.correlationId) });
      const writer = (observation?: Parameters<Parameters<typeof advanceAuthorizedPhaseC>[1]['writer']>[0], standing = true, completion = false) =>
        new SupervisedMockupifyWriter({ store, env: { ...mockupifyEnv, TEES4_ARTWORK_UPLOAD_JOURNAL: journalPath },
          mode: 'production', phaseCSupervised: true, guardDispatch: guard, authorizeProductionRow: guard,
          ...(standing ? { authorizeStandingPlan: (candidate: typeof plan) => { guard(); assertStandingAdmissionPlan(policy, candidate); } } : {}),
          batchStage: withoutBatchStages, shopify: { ...(integrated ? shopify : evidence.shopify),
            productForExport: async () => publishedProduct!, verifyExportPublicationAccess: async () => {} },
          ...(candidateReader ? { identityCatalog: candidateReader } : {}),
          ...(spreadsheet ? { beforeNewExport: async (current: { designId: number | null }) => candidateCheck(current.designId!) } : {}),
          ...(legacyCache ? { catalogCache: legacyCache } : {}),
          ...(completion ? { completionOnly: completionScope(), allowMovedCompletionSource: spreadsheet } : {}),
          readSource: evidence.readSource, clock: () => state.now, exportMarginMinutes: 60,
          ...(observation ? { starsPreflight: { observation, verifyArtwork: async () => png } } : {}),
        });
      const id = plan.correlation.correlationId;
      if (seed && scenario === 'spreadsheet-first full cycle') {
        const held = evidence.readRegistry().quarantine!;
        await assert.rejects(writer().dispatch(held.correlation, 'start_export'), { code: 'QUARANTINED_UNSETTLED' });
        await assert.rejects(writer().reconcile(held.correlation), { code: 'QUARANTINED_UNSETTLED' });
        const original = store.getMockupifyJournal(held.correlation);
        assert.throws(() => store.updateMockupifyJournal({ ...original, exportTerminal: true }, {}),
          { code: 'QUARANTINED_UNSETTLED' });
        assert.throws(() => store.registerMockupifyPlan({ ...plan, correlation: { ...plan.correlation, productSku: held.sku } }),
          { code: 'QUARANTINED_UNSETTLED' });
        assert.deepEqual(api.posts, []);
      }
      const approval = { scope: 'local_registration_only' as const, planDigest, approvedBy: policy.owner, evidence: policy.evidence };
      if (!integrated) await assert.rejects(writer(undefined, false).registerProductionRow(plan, png, approval, async () => plan),
        { code: 'PRODUCTION_ROLLOUT_DISABLED' });
      const pending = await writer().registerProductionRow(plan, png, approval, async () => (await preview()).plan);
      assert.equal(pending.registrationState, 'pending_review');
      const descriptionHtml = '<p>' + plan.review.design.description + '</p>';
      const journal = await writer().finalizePhaseCOperationReview(id, {
        registeredPlanDigest: planDigest, by: policy.owner, evidence: policy.evidence,
        observedAt: state.now, templateId: 10681, colorIds: [959], livePublications: 0, stagedPublications: 0,
        remainsUnpublishedUntilReview: true,
        review: { ...plan.review, shop: { ...plan.review.shop, connectionEvidence: 'Fixture account' },
          product: { ...plan.review.product, title: source.title + ' Hoodie', descriptionHtml },
          initialDescriptionEvidence: 'Fixture description', exclusiveBatchControlEvidence: 'Fixture batch control',
          publicationSafety: { evidence: 'Fixture provider hold', startsAt: state.now, endsAt: state.now + 180 * 60_000, minimumMinutes: 60 } },
      }, async () => png);
      assert.deepEqual(api.posts, []);
      api.expectedDesign = journal.plan.review.design;
      api.expectedPng = png;
      const options = (): Parameters<typeof advanceAuthorizedPhaseC>[1] => ({
        execute: true, policy: { ...policy, pilot: { productSku: 'pilot', productGid, exportId: 1 },
          targets: [{ productSku: source.productSku, planDigest: mockupifyDigest(journal.plan), observation: policy.observation }] },
        guard, clock: () => state.now, verifyPilot: async () => { if (continuous) assert.fail('Unattended creation read a pilot'); },
        writer, verifyArtwork: async () => png,
        exportMarginMinutes: 60,
        verifyCompletion: async () => ({ baseVerified, hextomVerified: false }),
        ...(!continuous ? { automaticSku: { verifyAuthority: () => {}, advance: async () => {
          baseVerified = true;
          return { status: 'AWAITING_HEXTOM' };
        } } } : {}),
        readObservation: () => {
          const current = store.getMockupifyJournal(id);
          return { correlationId: id, shopId: shop.id, shopDomain: shop.domain,
            batchId: current.batchId, designId: current.designId, observedAt: state.now, connectionEvidence: 'Fixture account',
            exclusiveBatchControlEvidence: 'Fixture lock',
            publication: { verifiedAt: state.now, evidence: 'Fixture zero publications', livePublications: 0, stagedPublications: 0 },
            ...(continuous ? { creationWindow: { approvedAt: policy.approvedAt, expiresAt: policy.expiresAt,
              evidence: policy.evidence, owner: policy.owner, templateIds: [10681] } } : {}),
            ...(!continuous || expired ?
              { hextom: { verifiedAt: state.now, holdUntil: state.now + (expired ? 61 : 180) * 60_000, evidence: 'Fixture Hextom hold',
                verifiedBy: policy.owner, paused: true as const, noPendingWork: true as const, noInFlightWork: true as const } } : {}) };
        },
      });
      const execute = () => advanceAuthorizedPhaseC(store.getMockupifyJournal(id), options());
      let workbookOwner: object | undefined;
      const workbookFenceMs = { creation: 0, completion: 0 };
      async function coordinated<T>(phase: keyof typeof workbookFenceMs, operation: () => Promise<T>) {
        const result = await withMasterInputCoordination('worker', async () => {
          const started = performance.now();
          try { return await operation(); }
          finally { workbookFenceMs[phase] += performance.now() - started; }
        }, async <R>(endpoint: string, body: object) => {
          assert.equal(endpoint, ':batchUpdate');
          const request = (body as { requests: Record<string, { developerMetadata?: object }>[] }).requests[0]!;
          if (request.createDeveloperMetadata) {
            assert.equal(workbookOwner, undefined);
            workbookOwner = request.createDeveloperMetadata.developerMetadata!;
            return { replies: [{ createDeveloperMetadata: { developerMetadata: workbookOwner } }] } as R;
          }
          assert.ok(workbookOwner);
          const record = workbookOwner;
          workbookOwner = undefined;
          return { replies: [{ deleteDeveloperMetadata: { deletedDeveloperMetadata: [record] } }] } as R;
        });
        assert.ok(result.acquired);
        return result.value;
      }
      if (integrated) {
        if (spreadsheet && !scale && !bindingCycle) {
          api.rows[0] = { ...source, sourceRow: 444 };
          await assert.rejects(execute(), { code: 'MOCKUPIFY_SOURCE_CHANGED' });
          api.rows[0] = source;
        }
        const runBounded = (interrupt = false) => advanceBoundedPhaseCCreation(store.getMockupifyJournal(id), {
          advance: current => advanceAuthorizedPhaseC(current, options()), readJournal: () => store.getMockupifyJournal(id),
          clock: () => state.now, deadline: state.now + 10 * 60_000, exportMarginMinutes: 60,
          record(step) { if (interrupt && step.operation === 'upload_design') api.rows[0] = { ...source, sourceRow: 444 }; },
        });
        if (spreadsheet && !scale && !bindingCycle) {
          await assert.rejects(runBounded(true), { code: 'MOCKUPIFY_SOURCE_CHANGED' });
          assert.deepEqual(api.posts, ['/api/batches/', '/api/designs/']);
          assert.equal(store.getMockupifyJournal(id).claims.start_export, undefined);
          api.rows[0] = source;
        }
        const bounded = await coordinated('creation', () => runBounded());
        assert.equal(bounded.state, 'advanced');
        assert.equal(store.getMockupifyJournal(id).claims.start_export?.state, 'acknowledged');
      } else {
        api.afterPost = async () => { throw new Error('Fixture lost batch response after create'); };
        assert.equal((await execute()).issue, 'PIPELINE_RECONCILE_REQUIRED');
        assert.equal(store.getMockupifyJournal(id).claims.create_batch?.state, 'uncertain');
        assert.equal((await execute()).issue, 'PIPELINE_RECONCILE_REQUIRED');
        assert.equal((await execute()).issue, 'PIPELINE_RECONCILE_REQUIRED');
        assert.deepEqual(api.posts, ['/api/batches/']);
        delete api.afterPost;
        const claim = store.getMockupifyJournal(id).claims.create_batch!;
        await writer().reconcile(id, { operation: 'create_batch', remoteId: api.nextBatchId, requestDigest: claim.requestDigest,
          by: policy.owner, evidence: 'Fixture exact remote batch', dispatcherStoppedEvidence: 'Fixture request ended' });
        assert.equal((await execute()).state, 'advanced');
        assert.equal((await execute()).state, 'advanced');
      }
      const exportMs = performance.now() - workflowStart;
      api.finish([959]);
      publishedProduct = {
        id: productGid, title: quality ? 'Fixture altered title' : journal.plan.review.product.title!, descriptionHtml, vendor: source.vendor!,
        status: 'ACTIVE', handle: 'fixture-standing', productType: 'Tank Top', tags: journal.plan.review.product.tags,
        publishedAt: published ? new Date(state.now).toISOString() : null, hasSalesChannelPublication: published, createdAt: new Date(state.now).toISOString(),
        updatedAt: new Date(state.now).toISOString(), options: [
          { id: 'gid://shopify/ProductOption/1', name: 'Color', position: 1, values: ['Black'] },
          { id: 'gid://shopify/ProductOption/2', name: 'Size', position: 2, values: sizes },
        ],
        variants: sizes.map((size, index) => ({ id: 'gid://shopify/ProductVariant/' + (999 + index), sku: api.designId + '-Black-' + size,
          price: quality ? '5.01' : price, selectedOptions: [{ name: 'Color', value: 'Black' }, { name: 'Size', value: size }] })),
      };
      if (integrated) {
        assert.deepEqual(api.posts, ['/api/batches/', '/api/designs/', '/api/exports/']);
        assert.equal(outstandingQueueExports([store.getMockupifyJournal(id)]).length, 1);
        store.productionPipeline.release(lock);
        store.close();
        store = new Store(workerPath, { existing: true });
        lock = store.productionPipeline.acquire();
        const completionRow = spreadsheet && !bindingCycle ? 444 : source.sourceRow;
        api.rows[0] = { ...source, sourceRow: completionRow };
        const installationId = 'gid://shopify/AppInstallation/30';
        const pilotProduct = 'gid://shopify/Product/321';
        const pilotVariant = { variantId: 'gid://shopify/ProductVariant/33', targetSku: 'fixture-pilot-sku' };
        const dispatch = { id: 'fixture-pilot-dispatch', approvalSequence: 1 };
        Object.assign(store.shopifySkuJournal, {
          dispatchFor: () => dispatch,
          inspect: () => ({ plan: { shopId: shop.id, productId: pilotProduct, hextomShapeDigest: 'fixture', variants: [pilotVariant] },
            approvals: [{ sequence: 1, forLive: true }], events: [
              { event: 'claimed', dispatchId: dispatch.id, live: { installationId } },
              { event: 'shopify_response', dispatchId: dispatch.id, response: { productId: pilotProduct, userErrors: [],
                variants: [{ id: pilotVariant.variantId, sku: pilotVariant.targetSku }] } },
              { event: 'readback', dispatchId: dispatch.id, at: state.now - 2000, status: 'AWAITING_HEXTOM', hextomPauseVerified: true,
                variants: [{ ...pilotVariant, status: 'AT_TARGET', observedSku: pilotVariant.targetSku }] },
            ] }),
        });
        const skuEvidence = {
          shopId: shop.id, readSource: evidence.readSource, readPublicationProduct: async () => structuredClone(publishedProduct!),
          readExport: evidence.mockupify().getExport, guard,
          allowMovedCompletionSource: spreadsheet, completionOnly: true,
          assertSkuOwners: async (gid: string, targets: ReadonlyMap<string, string>) => {
            assert.equal(gid, productGid);
            assert.deepEqual(targets, new Map(sizes.map((size, index) =>
              [source.productSku + '-Black-' + size, 'gid://shopify/ProductVariant/' + (999 + index)])));
          },
          readPolicy: () => ({ enabled: true, shopId: shop.id, installationId, owner: 'Fixture', approvalReference: 'Fixture',
            pilotPlanId: 'fixture', approvedAt: state.now - 1000, expiresAt: state.now + 180 * 60_000 }),
        };
        const skuWrites: string[] = [];
        const finalWriter = {
          verifyShop: async () => ({ id: shop.id, domain: shop.domain, installationId, scopes: ['write_products'] }),
          removeAdjustTag: async () => { publishedProduct!.tags = publishedProduct!.tags.filter(tag => tag !== 'adjust'); },
          updateSkus: async (request: Parameters<ReturnType<typeof import('../src/shopify-sku-write-adapter.js').shopifySkuWriter>['updateSkus']>[0]) => {
            for (const variant of request.variables.variants) {
              skuWrites.push(variant.inventoryItem.sku);
              publishedProduct!.variants.find(record => record.id === variant.id)!.sku = variant.inventoryItem.sku;
            }
            if (spreadsheet && !scale && !bindingCycle) throw new Error('Fixture lost final-SKU response after commit');
            return {};
          },
        };
        const backlog: unknown[][] = [[...pendingIntegrationHeaders]];
        const writeRanges: string[] = [];
        let masterComplete = false;
        const sheet: TrackedCompletionSheet = {
          ensureBacklog: async () => {},
          readBacklog: async () => structuredClone(backlog),
          insertBacklog: async (_key, values) => { backlog.push(values); },
          updateBacklog: async () => assert.fail('Unexpected duplicate tracking update'),
          get: async range => range.endsWith('!1:1') ? [['Product SKU', 'Artwork SKU', 'Tees-4 Completed', 'Shopify Completed']] :
            range === "'Master Input'!" + completionRow + ':' + completionRow ? [[source.productSku, source.artworkSku,
              masterComplete ? 'Yes' : '', masterComplete ? 'Yes' : '']] :
              [['unrelated-sku', 'unrelated-art', '', '']],
          putCells: cells => trackCoordinatedWorkbookWrite(async () => {
            assert.equal(backlog[1]?.[5], productGid);
            writeRanges.push(...cells.map(cell => cell.range));
            masterComplete = true;
            api.rows[0] = { ...api.rows[0]!, completion: 'Yes' };
            if (spreadsheet && !scale && !bindingCycle) throw new Error('Fixture lost spreadsheet response after commit');
          }),
        };
        const completeOptions = {
          ...options(), writer: () => writer(undefined, true, spreadsheet), ...(spreadsheet ? { completionOnly: completionScope() } : {}),
          verifyCompletion: () => verifyDirectSkuCompletion(store, id, skuEvidence),
          directSku: () => finalizeShopifySkus(store, id, skuEvidence, () => finalWriter, () => state.now),
          complete: () => completeTrackedProduction(store, id, { verify: () => verifyDirectSkuCompletion(store, id, skuEvidence),
            guard, sheet, artworkJournal: journalPath, clock: () => state.now,
            ...(spreadsheet ? { readCurrentSource: evidence.readSource } : {}),
          }),
        };
        const runCompletion = () => coordinated('completion', () => advanceAuthorizedPhaseC(store.getMockupifyJournal(id), completeOptions));
        if (spreadsheet && !scale && !bindingCycle) {
          api.rows.push({ ...source, sourceRow: 5000 });
          const duplicate = await runCompletion();
          assert.equal(duplicate.state, 'held');
          assert.deepEqual(writeRanges, []);
          api.rows.pop();
          await assert.rejects(runCompletion(), /lost final-SKU response/);
          assert.deepEqual(writeRanges, []);
          assert.equal(store.getMockupifyJournal(id).trackedCompletion, undefined);
        }
        if (spreadsheet && !scale && !bindingCycle) {
          await assert.rejects(runCompletion(), { code: 'MASTER_INPUT_COORDINATION_WRITE_UNCERTAIN' });
          assert.ok(workbookOwner, 'The workbook fence must remain owned after an uncertain Sheets write response.');
        } else {
          assert.equal((await runCompletion()).state, 'complete');
          assert.equal(workbookOwner, undefined);
        }
        assert.equal(await verifyDirectSkuCompletion(store, id, skuEvidence).then(v => v.verifiedVariants), sizes.length);
        assert.equal(outstandingQueueExports([store.getMockupifyJournal(id)]).length, 0);
        assert.deepEqual(writeRanges, ["'Master Input'!C" + completionRow, "'Master Input'!D" + completionRow]);
        assert.deepEqual(skuWrites.sort(), sizes.map(() => source.productSku + '-Black'));
        assert.equal(backlog[1]?.[4], String(completionRow));
        assert.equal(backlog[1]?.[5], productGid);
        assert.equal(backlog[1]?.[7], 'Yes');
        assert.deepEqual(api.posts, ['/api/batches/', '/api/designs/', '/api/exports/']);
        if (seed && scenario === 'spreadsheet-first full cycle') {
          const registry = evidence.readRegistry();
          assert.equal(registry.quarantine?.status, 'QUARANTINED_UNSETTLED');
          assert.equal(registry.exports.length, 2);
          assert.deepEqual((await sheet.get("'Master Input'!" + completionRow + ':' + completionRow))[0],
            [source.productSku, source.artworkSku, 'Yes', 'Yes']);
          assert.deepEqual((await sheet.readBacklog())[1], backlog[1]);
          console.log('quarantine evidence preserved after both readbacks');
          assert.equal(api.rows.find(row => row.productSku === source.productSku)?.completion, 'Yes');
        }
        if (bindingCycle) {
          const product = publishedProduct;
          const reader = {
            productForExport: async () => structuredClone(product),
            exactSkuOwners: async () => product.variants.map(v => ({ variantId: v.id!, productId: product.id, sku: v.sku! })),
          };
          const scan = {
            ...evidence, readRegistry: () => readProductionRegistry(workerPath, shop.id, true),
            shopify: { ...evidence.shopify, verifyShop: async () => ({ ...shop, apiVersion: '2026-10', scopes: ['read_products', 'read_publications'] }) },
          };
          state.products = [product];
          const target = (snapshot: ReturnType<ProductionQueue['snapshot']>) =>
            snapshot.items.find(item => item.productSku === source.productSku)!;
          const pending = queue.snapshot();
          const completed = scan.readRegistry();
          assert.equal(target(pending).state, 'AWAITING_EXPORT');
          assert.ok(identityCatalog!.snapshot(shop.id, state.now, []));
          assert.ok(standingVerificationDue(pending.items, completed, policy));
          assert.ok(standingVerificationDue([], completed, policy));
          assert.ok(!standingVerificationDue([{ ...target(pending), state: 'MANUAL_REVIEW' }], completed, policy));
          const incomplete = structuredClone(completed);
          delete incomplete.exports[0]!.journal.trackedCompletion;
          assert.ok(!standingVerificationDue([], incomplete, policy));
          // Reproduce the legacy report separately. The actual scheduled queue stays pre-admission.
          const legacy = new ProductionQueue(join(root, 'legacy-report.sqlite'));
          const before = await discoverProduction(legacy, scan, () => state.now).then(target).finally(() => legacy.close());
          assert.equal(before.candidates?.[0]?.confidence, 'RECORDED_LINK');
          assert.equal(before.state, 'AWAITING_BINDING');
          assert.equal(store.listProductBindings().length, 0);
          const authorized = { ...scan, standing: { policy, store, reader, guard, readExport: skuEvidence.readExport } };
          assert.equal(before.operatorApprovalRequired, false);
          assert.ok(needsStandingVerification(before));
          assert.ok(needsStandingVerification({ ...before, issues: ['OWNER_BINDING_REQUIRED'] }));
          assert.ok(!needsStandingVerification({ ...before, state: 'MANUAL_REVIEW' }));
          assert.ok(!needsStandingVerification({ ...before, potentialDuplicate: true }));
          assert.deepEqual(before.candidates![0]!.reasons, ['PRODUCT_SKU_COLOR', 'RECORDED_MOCKUPIFY_EXPORT']);
          const negativeStart = performance.now();
          for (const fault of ['duplicate row', 'moved', 'changed', 'second product', 'shared product', 'shared row', 'missing', 'extra',
            'duplicate owner', 'owner changed', 'owner absent', 'scope', 'publication', 'stale', 'catalog changed', 'catalog error', 'missing historical',
            'incomplete', 'uncertain', 'dispatch', 'proposed', 'stale binding', 'no export', 'missing proof', 'receipt',
            'prior review', 'policy', 'quality', 'wrong artwork', 'wrong shop', 'registry race', 'source race'] as const) {
            const isolated = new ProductionQueue(join(root, fault + '.sqlite'));
            const sidecar = new CandidateIdentityCatalog(join(root, fault + '-catalog.sqlite'));
            try {
              const registry = scan.readRegistry();
              if (fault === 'missing historical') registry.dispatches.push({ id: 'past', kind: 'initial',
                productId: 'gid://shopify/Product/9999999', settled: true });
              const entry = registry.exports[0]!;
              const saved = entry.journal;
              const live = structuredClone(product);
              const rows = structuredClone(api.rows);
              const catalog = [live];
              if (fault === 'duplicate row') rows.push({ ...rows[0]!, sourceRow: 222 });
              if (fault === 'moved') rows[0]!.sourceRow++;
              if (fault === 'changed') rows[0]!.title += ' changed';
              if (fault === 'second product') catalog.push({ ...live, id: 'gid://shopify/Product/888' });
              if (fault === 'shared product' || fault === 'shared row') {
                const other = structuredClone(entry);
                other.journal.plan.correlation.productSku += '-other';
                if (fault === 'shared row') {
                  other.journal.exportId = 999999;
                  other.journal.observedProductGids = [];
                  other.journal.shopifyProductGid = null;
                  delete other.journal.claims.start_export;
                }
                registry.exports.push(other);
              }
              if (fault === 'missing') live.variants.pop();
              if (fault === 'extra') live.variants.push({ ...live.variants[0]!, id: 'gid://shopify/ProductVariant/99999' });
              if (fault === 'uncertain') saved.claims.start_export!.state = 'uncertain';
              if (fault === 'dispatch') registry.dispatches.push({ id: 'test', kind: 'initial', productId: live.id, settled: false });
              if (fault === 'proposed' || fault === 'stale binding') registry.bindings.push({
                ...saved.skuHandoff!.assignment, id: 'existing', status: fault === 'proposed' ? 'proposed' : 'stale',
                confirmation: null, shopifySnapshot: live, createdAt: state.now, updatedAt: state.now,
              });
              if (fault === 'no export') registry.exports.length = 0;
              if (fault === 'missing proof') entry.history.length = 0;
              if (fault === 'receipt') delete saved.trackedCompletion;
              if (fault === 'policy') saved.plan.productionRow!.standingPolicyDigest = 'different';
              if (fault === 'quality') saved.creationQualityReview = { productGid: live.id, issues: ['title'] };
              if (fault === 'wrong artwork') saved.plan.source.artworkSku = 'other';
              if (fault === 'wrong shop') saved.plan.review.shop.id += '8';
              let scopes = 0, publications = 0, owners = 0, catalogs = 0, sources = 0, registries = 0;
              const input = {
                ...authorized, identityCatalog: sidecar,
                readRegistry: () => fault === 'registry race' && ++registries > 1 ? { ...registry, exports: [] } : registry,
                readSource: async () => fault === 'source race' && ++sources >= 4 ? [] : rows,
                shopify: {
                  verifyShop: async () => {
                    const identity = await scan.shopify.verifyShop();
                    if (fault === 'scope' && ++scopes > 1) identity.scopes.pop();
                    return identity;
                  },
                  catalog: async (progress?: (pages: number, count: number) => void) => {
                    progress?.(1, catalog.length);
                    if (++catalogs > 2 && fault === 'catalog error') throw new WorkerError('SHOPIFY_PAGINATION', 'Fixture failure');
                    return fault === 'catalog changed' && catalogs > 2 ? [] : catalog.map(({ id, updatedAt }) => ({ id, updatedAt }));
                  },
                  product: async (gid: string) => {
                    const found = catalog.find(p => p.id === gid);
                    if (!found) throw new WorkerError('SHOPIFY_PRODUCT_NOT_FOUND', 'Historical fixture');
                    return fault === 'incomplete' ? { ...live, variants: [] } : found;
                  },
                },
                standing: { ...authorized.standing, reader: {
                  productForExport: async () => {
                    const snapshot = await reader.productForExport();
                    if (fault === 'publication' && ++publications > 2) snapshot.hasSalesChannelPublication = true;
                    if (fault === 'stale' && ++publications === 2) snapshot.title += ' stale';
                    return snapshot;
                  },
                  exactSkuOwners: async () => {
                    const result = await reader.exactSkuOwners();
                    if (fault === 'duplicate owner') result.push(result[0]!);
                    if (fault === 'owner absent' || (fault === 'owner changed' && ++owners > 1)) result.pop();
                    return result;
                  },
                } },
              };
              if (fault === 'prior review') {
                rows.push({ ...rows[0]!, sourceRow: 222 });
                await discoverProduction(isolated, input, () => state.now);
                rows.pop();
                const refreshed = target(await discoverProduction(isolated, scan, () => state.now));
                assert.equal(refreshed.state, 'MANUAL_REVIEW');
              }
              const attempt = discoverProduction(isolated, input, () => state.now);
              if (['catalog changed', 'scope', 'publication', 'owner changed', 'missing historical', 'catalog error', 'stale'].includes(fault)) {
                const code = fault === 'catalog error' ? 'SHOPIFY_PAGINATION' :
                  fault === 'stale' ? 'FINAL_SKU_PRODUCT_IDENTITY' : 'SHOPIFY_CATALOG_CHANGED';
                await assert.rejects(attempt, { code }, fault);
                assert.equal(sidecar.snapshot(shop.id, state.now, []), undefined);
                assert.equal(isolated.snapshot().items.length, 0);
              } else if (fault === 'incomplete') await assert.rejects(attempt, { code: 'SHOPIFY_VARIANT_INVENTORY_INVALID' });
              else if (fault === 'registry race' || fault === 'source race') {
                await assert.rejects(attempt, { code: fault === 'registry race' ? 'PRODUCTION_REGISTRY_CHANGED' : 'PRODUCTION_SOURCE_CHANGED' });
              } else {
                const item = (await attempt).items.find(item => item.productSku === source.productSku)!;
                assert.equal(item.state, 'MANUAL_REVIEW', fault);
              }
              assert.equal(store.listProductBindings().length, 0, fault);
            } finally { sidecar.close(); isolated.close(); }
          }
          const negativeMs = performance.now() - negativeStart;
          const maintenance = { ...authorized, identityCatalog: identityCatalog!, shopify: {
            ...shopify, verifyShop: scan.shopify.verifyShop,
            catalog: async (progress?: (pages: number, count: number) => void) => {
              const catalog = [...unrelated, { id: product.id, updatedAt: product.updatedAt }];
              progress?.(Math.ceil(catalog.length / 100), catalog.length);
              return catalog;
            },
          } };
          const last = queue.snapshot();
          const resolved = target(standingVerificationDue(last.items, scan.readRegistry(), policy)
            ? await discoverProduction(queue, maintenance, () => state.now) : last);
          assert.ok(!standingVerificationDue(last.items, scan.readRegistry(), policy));
          assert.ok(!standingVerificationDue([], scan.readRegistry(), policy));
          const elapsed = performance.now() - workflowStart - negativeMs;

          assert.equal(resolved.state, 'COMPLETED', JSON.stringify(resolved.issues));
          assert.ok(!needsStandingVerification(resolved));
          assert.equal(resolved.shopifyVariantIds.length, sizes.length);
          assert.equal(store.getProductBinding(resolved.bindingId!).confirmation?.by, 'standing-export-verification');
          const replayed = target(await discoverProduction(queue, authorized, () => state.now));
          assert.equal(replayed.bindingId, resolved.bindingId);
          assert.equal(replayed.state, 'COMPLETED');
          assert.equal(replayed.candidates?.[0]?.confidence, 'STANDING_APPROVED');
          assert.equal(store.listProductBindings().length, 1);
          assert.equal(api.posts.length, 3);
          assert.ok(masterComplete);
          console.log(JSON.stringify({ scenario, variants: sizes.length, productsAtBinding: catalogueSize + 1, endToEndMs: elapsed, maintenanceMs }));
        }
        if (scale && !bindingCycle) console.log(JSON.stringify({ scenario, rows: api.rows.length, products: catalogueSize,
          maintenanceMs, selectionMs, exportMs, endToEndMs: performance.now() - workflowStart,
          variantsVerified: sizes.length, workbookFenceMs, ...counts }));
        return;
      }
      if (expired) state.now += 62 * 60_000;
      const creation = published || expired ? 'held' : quality ? 'created_needs_review' : continuous ? 'waiting_dependency' : 'created';
      const readback = await execute();
      assert.equal(readback.state, creation);
      const current = store.getMockupifyJournal(id);
      if (expired) {
        assert.equal(readback.issue, 'PIPELINE_SKU_HANDOFF_REVIEW_REQUIRED');
        assert.equal(readback.shopifyVerified, true);
        assert.equal(readback.productGid, productGid);
        assert.equal(current.shopifyCreationVerification?.productGid, productGid);
        assert.equal(current.skuHandoff, undefined);
        assert.equal((await execute()).shopifyVerified, true);
      } else if (published) {
        assert.equal(current.publicationObserved, true);
        assert.equal(current.skuHandoff, undefined);
        assert.throws(() => store.assertContinuousPublicationClear(shop.id), { code: 'PHASE_C_UNEXPECTED_PUBLICATION' });
      } else if (quality) {
        assert.deepEqual(current.creationQualityReview, { productGid, issues: ['TITLE', 'RETAIL_PRICE'] });
        assert.equal(current.skuHandoff, undefined);
        const next = structuredClone(journal.plan);
        next.correlation = { ...next.correlation, correlationId: 'fixture-next', productSku: '1234567891-320', sourceRow: 32 };
        next.source = { ...next.source, productSku: next.correlation.productSku, sourceRow: 32 };
        const registered = store.registerMockupifyPlan(next, state.now, { ...approval, planDigest: mockupifyDigest(next), at: state.now });
        const finalized = store.finalizeMockupifyPlan(next, state.now, registered.revision,
          { ...journal.phaseCOperationReview!, registeredPlanDigest: mockupifyDigest(next) });
        const nextJournal = store.updateMockupifyJournal({ ...finalized, batchId: 999, designId: 998,
          claims: { create_batch: current.claims.create_batch!, upload_design: current.claims.upload_design! } }, { event: 'fixture_other_product' });
        assert.doesNotThrow(() => store.checkMockupifyOperationClaim(nextJournal, 'start_export', [], true));
        store.holdMockupifyPublication(id, { event: 'fixture_publication_incident' });
        assert.throws(() => store.checkMockupifyOperationClaim(nextJournal, 'start_export', [], true),
          { code: 'PHASE_C_UNEXPECTED_PUBLICATION' });
      } else {
        assert.equal(current.skuHandoff?.assignment.productId, productGid);
        for (let index = 0; index < 3; index++) assert.equal((await execute()).state, continuous ? 'waiting_dependency' : 'waiting_hextom');
      }
      assert.deepEqual(api.posts, ['/api/batches/', '/api/designs/', '/api/exports/']);
    } finally { store.productionPipeline.release(lock); }
  } finally { store.close(); identityCatalog?.close(); legacyCache?.close(); }
});
}

test('sealed incremental discovery invalidates variant-only edits, damaged keys, new products and expired anchors', async t => {
  const { root, state, queue, evidence } = fixture(t);
  const timestamp = new Date(state.now - 60_000).toISOString();
  const path = join(root, 'projection.sqlite');
  const identityCatalog = new CandidateIdentityCatalog(path);
  const catalogCache = new ShopifyCatalogCache(join(root, 'details.sqlite'), false);
  const original = state.now;
  const rows = Number(process.env.TEES4_SYNTHETIC_BENCHMARK === '1' ? 4354 : 4);
  const make = (i: number): ProductRead => ({
    id: 'gid://shopify/Product/' + i, handle: 'fixture-' + i, title: 'Other ' + i, vendor: 'Fixture',
    status: 'ACTIVE', tags: [], productType: '', createdAt: timestamp, updatedAt: timestamp, publishedAt: null,
    options: [], variants: Array.from({ length: rows === 4 ? 2 : (i <= 1080 ? 98 : 97) }, (_, j) => ({
      id: 'gid://shopify/ProductVariant/' + (1000 * i + j), sku: j ? i + '-TEMP-' + j : null, selectedOptions: [] })),
  });
  state.products.push(...Array.from({length: rows}, (_, i) => make(i + 1)));
  const byId = new Map(state.products.map(p => [p.id, p]));
  let reads = 0, drift = false, calls = 0;
  const changes: { variantId: string; productId: string; updatedAt: string }[] = [];
  const shopify = { ...evidence.shopify, async product(id: string) { reads++; return byId.get(id)!; },
    async changedVariantOwners() { return drift && ++calls === 2 ? [] : structuredClone(changes); } };
  const run = async (expected: number) => {
    reads = 0;
    const start = performance.now();
    const result = await discoverProduction(queue, { ...evidence, shopify, identityCatalog, catalogCache }, () => state.now);
    assert.equal(result.coverage?.complete, true);
    assert.equal(reads, expected);
    if (rows > 4) console.log(JSON.stringify({ rows, reads, elapsed: Math.round(performance.now()-start) }));
  };
  try {
    await run(rows);
    state.now += 1000;
    await run(0);
    const first = state.products[0]!;
    first.variants[0]!.sku = sku;
    changes.push({ variantId: first.variants[0]!.id!, productId:first.id, updatedAt:new Date(state.now).toISOString() });
    const added = make(rows + 1);
    state.products.push(added);
    byId.set(added.id, added);
    await run(2);
    const scoped = { ...shopify, variantSkuPrefixOwners: async () => [] };
    for (let i = 0; i < 2; i++) {
      reads = 0;
      const start = performance.now();
      const result = await scanCandidateIdentity(identityCatalog, scoped, shop.id, candidateIdentityKeys([], [sku]),
        () => state.now, withoutBatchStages, p => p.variants.some(v => v.sku === sku));
      assert.equal(result?.products.get(first.id)?.snapshot, true);
      assert.equal(reads, 2);
      if (rows > 4) console.log(JSON.stringify({ candidate: i, reads, elapsed: Math.round(performance.now()-start) }));
    }
    if (rows > 4) return;
    assert.equal(identityCatalog.snapshot(shop.id, state.now, [])!.startedAt, original);
    drift = true;
    await assert.rejects(run(2), { code: 'SHOPIFY_CANDIDATE_CHANGED' });
    drift = false;
    using db = new DatabaseSync(path);
    db.exec("DELETE FROM identity_keys WHERE key LIKE '%inventory%'");
    assert.equal(identityCatalog.snapshot(shop.id, state.now, []), undefined);
    await run(rows + 1);
    state.now += 86_400_000;
    await run(rows + 1);
  } finally { catalogCache.close(); identityCatalog.close(); }
});
