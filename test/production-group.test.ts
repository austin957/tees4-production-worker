import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import sharp from 'sharp';
import { assertGroupExportWindow, assertSameGroupPlan, buildArtworkGroupPlan, discoverArtworkGroups } from '../src/production-group.js';
import { groupPlanCommand } from '../src/production-group-cli.js';
import { emptyCoverage } from '../src/production-catalog.js';
import { ProductionQueue } from '../src/production-queue.js';
import type { ArtworkGroupPlan, GroupPreparation } from '../src/production-group.js';
import { prepareGroupMember, reviewGroupInitialOutput } from '../src/production-group-preparation.js';
import { ArtworkGroupJournal, migrateArtworkGroupJournal } from '../src/production-group-journal.js';
import type { GroupReadback } from '../src/production-group-journal.js';
import { ArtworkGroupSimulation, reconcileArtworkGroupExport } from '../src/production-group-simulation.js';
import { mockupifyDigest, mockupifyInitialSku, sha256 } from '../src/mockupify-writer-model.js';
import type { MockupifyOperation, MockupifyPost, SupervisedSourceRow } from '../src/mockupify-writer-model.js';
import type { ProductionItem } from '../src/production-discovery.js';
import type { ProductRead } from '../src/shopify-readonly.js';
import { workerSchema } from '../src/store-schema.js';
import { masterInput } from '../src/sheets.js';
import { initialTime, png, review, shop } from './mockupify-writer-fixture.js';

const spreadsheetId = 'fixture-spreadsheet';
const sourceIdentity = { spreadsheetId };
const colorSelections = [{ id: 11, name: 'Black', sizes: ['M'] }, { id: 12, name: 'White', sizes: ['M'] }];

function row(index: number, override: Partial<SupervisedSourceRow> = {}): SupervisedSourceRow {
  return { sourceRow: index + 2, productSku: 'PRODUCT-' + index, artworkSku: 'ART-1', garment: 'Adult Tank Top',
    sheetArtworkName: review.artworkRegistryName, title: review.design.title, description: review.design.description,
    tags: 'test,audit', vendor: review.design.vendor, rawColors: '50, 00', completion: null, ...override };
}

function item(source: SupervisedSourceRow): ProductionItem {
  return {
    id: 'fixture-' + source.sourceRow, state: 'AWAITING_EXPORT', issues: [], exportAssessment: 'NO_MATCH_IN_COMPLETE_SCAN',
    productSku: source.productSku, artworkSku: source.artworkSku,
    source: { kind: 'live', reference: 'fixture', digest: mockupifyDigest([sourceIdentity, [source]]),
      rowNumbers: [source.sourceRow], columnI: source.completion },
    bindingId: null, shopifyProductId: null, shopifyVariantIds: [],
    variants: [], observations: [], dispatches: [], mockupifyCorrelationId: null, productEvidenceDigest: null,
    lastVerifiedAt: null, lastError: null, requiredNextAction: '', operatorApprovalRequired: true,
  };
}

function preparation(source: SupervisedSourceRow, override: Partial<GroupPreparation> = {}): GroupPreparation {
  const reviewed = structuredClone(review);
  reviewed.publicationSafety.hextomHold = { source: 'Synthetic verified hold', verifiedAt: initialTime, noPendingWork: true, noInFlightWork: true };
  return {
    productSku: source.productSku!, sourceDigest: item(source).source!.digest, phaseCDigest: mockupifyDigest(source), variation: 'Adult',
    artworkSha256: sha256(png), artworkReviewDigest: mockupifyDigest("fixture visual review"), originalSha256: sha256(png), originalRef: 'drive:fixture@revision:fixture',
    templateId: 10779, colors: colorSelections, review: reviewed, providerEvidenceDigest: 'synthetic', ...override,
  };
}

function makePlan(sources = [row(1), row(2)], prepared = sources.map(source => preparation(source)), issues = new Map<string, string[]>()) {
  const group = discoverArtworkGroups(spreadsheetId, sources, sources.map(item)).groups[0]!;
  return buildArtworkGroupPlan(group, new Map(prepared.map(entry => [entry.productSku, entry])), issues, review.designerAttribution);
}

test('group discovery is stable at 4,148 rows and scopes exact artwork, live, completed, duplicate and historical rows', () => {
  const rows = Array.from({ length: 4148 }, (_, index) => row(index, { artworkSku: index < 6 ? 'ART-1' : 'ART-' + (index + 2) }));
  rows[3]!.productSku = rows[3 + 10]!.productSku;
  rows[4]!.productSku = '#REF!';
  rows[5]!.artworkSku = ' ART-1 ';
  const items = rows.map(item);
  items[2]!.state = 'COMPLETED';
  items[0]!.bindingId = 'existing-binding';
  items.push(item(row(5000)));
  const one = discoverArtworkGroups(spreadsheetId, rows, items);
  const two = discoverArtworkGroups(spreadsheetId, [...rows].reverse(), [...items].reverse());
  assert.deepEqual(one.groups, two.groups);
  assert.equal(one.groups.length, 4143);
  assert.equal(one.ungrouped.length, 1);
  const group = one.groups[0]!;
  assert.match(group.batchName, /^tees4-art-[a-f0-9]{32}$/);
  assert.deepEqual(group.assignments.map(member => member.issues[0]), [
    'PRODUCT_SKU_MISSING_OR_MALFORMED', 'SHOPIFY_BINDING_OR_DUPLICATE', undefined, 'PRODUCT_SKU_DUPLICATE',
    'PRODUCT_ALREADY_COMPLETED', 'HISTORICAL_OR_REMOVED_ASSIGNMENT',
  ]);
  assert.notEqual(discoverArtworkGroups('alternate', rows, items).groups[0]!.groupId, group.groupId);
});

test('zero, one and multiple reviewed designs keep holds separate and partition exact selections', () => {
  const sources = [row(1), row(2), row(3), row(4), row(5)];
  const entries = sources.map(source => preparation(source));
  entries[1]!.variation = 'Youth';
  entries[1]!.artworkSha256 = mockupifyDigest('separately approved Youth derivative');
  entries[1]!.templateId = 10680;
  entries[1]!.colors = [{ id: 31, name: 'Black', sizes: ['S'] }];
  entries[2]!.colors = [...colorSelections].reverse();
  entries[3]!.review.designerAttribution = 'Conflicting credit';
  const zero = makePlan(sources, []);
  assert.equal(zero.candidateSharedBatchExportCount, 0);
  assert.equal(zero.held.length, 5);
  const one = makePlan(sources, [entries[0]!]);
  assert.equal(one.candidateSharedBatchExportCount, 1);
  assert.equal(one.operationPreviews?.export.expectedProducts[0]?.productSku, 'PRODUCT-1');
  const multiple = makePlan(sources, entries, new Map([['PRODUCT-5', ['ARTWORK_VISUAL_APPROVAL_REQUIRED']]]));
  assert.equal(multiple.designs.length, 3);
  assert.equal(multiple.separateBatchPartitionCount, 3);
  assert.equal(multiple.candidateSharedBatchExportCount, null);
  assert.equal(multiple.operationPreviews, null);
  using db = new DatabaseSync(':memory:');
  const journal = new ArtworkGroupJournal(db);
  journal.freeze(multiple);
  assert.throws(() => journal.preview(multiple.group.groupId, 'create_batch', multiple.group.groupId), { code: 'GROUP_BATCH_SELECTION_UNSAFE' });
  assert.equal(multiple.held[0]!.issues[0], 'GROUP_ATTRIBUTION_CONFLICT');
  assert.equal(multiple.held[1]!.issues[0], 'ARTWORK_VISUAL_APPROVAL_REQUIRED');
  const combined = makePlan(sources, [entries[0]!, entries[4]!]);
  assert.equal(combined.operationPreviews?.uploads.length, 2);
  assert.equal(combined.exportPartitions[0]?.designScopes.length, 2);
  assert.equal(combined.executionAuthorized, false);
  assert.throws(() => assertSameGroupPlan(combined, multiple), { code: 'GROUP_PLAN_CHANGED' });
  assert.throws(() => assertSameGroupPlan(combined, { ...combined, designs: [] }), { code: 'GROUP_PLAN_CHANGED' });
  entries[4]!.originalRef = 'drive:other@revision:different';
  assert.equal(makePlan(sources, [entries[0]!, entries[4]!]).held[0]!.issues[0], 'GROUP_ORIGINAL_PROVENANCE_CONFLICT');
});

test('the read-only group command filters current source and leaves both SQLite files unchanged', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tees4-group-command-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const queuePath = join(dir, 'queue.sqlite');
  const workerPath = join(dir, 'worker.sqlite');
  const sources = [row(1), row(2), row(3, { artworkSku: 'ART-OTHER' })];
  const queue = new ProductionQueue(queuePath);
  try {
    const run = queue.begin(shop.id);
    const evidence = queue.captureSource(run, new Map(sources.map(source => [source.productSku, [source]])), initialTime);
    queue.publish(run, sources.map(source => {
      const recorded = item(source);
      recorded.source!.digest = evidence.latest.get(source.productSku!)!.digest;
      assert.equal(recorded.source!.digest, mockupifyDigest([masterInput, [source]]));
      return recorded;
    }), initialTime, { ...emptyCoverage(), complete: true, catalogProducts: 4148, inspectedProducts: 4148, verificationProducts: 4148 });
  } finally { queue.close(); }
  const worker = new DatabaseSync(workerPath);
  worker.exec(workerSchema);
  worker.close();
  const before = await Promise.all([readFile(queuePath), readFile(workerPath)]);
  const reader = new ProductionQueue(queuePath, true);
  try {
    const prepare = async () => assert.fail('A group listing does not run provider member preflights');
    const report = await groupPlanCommand(reader, workerPath, { 'artwork-sku': 'ART-1' }, {}, async () => sources, () => initialTime, prepare);
    assert.equal(report.executionAuthorized, false);
    assert.equal(report.automaticSkuEnabled, false);
    assert.equal(report.summary.groups, 1);
    assert.equal(report.summary.assignments, 2);
    assert.equal(report.summary.held, 2);
    const group = report.groups[0]!;
    assert.ok('held' in group && Array.isArray(group.held));
    assert.deepEqual(group.held.map(member => member.issues), [['GROUP_MEMBER_REVIEW_REQUIRED'], ['GROUP_MEMBER_REVIEW_REQUIRED']]);
  } finally { reader.close(); }
  assert.deepEqual(await Promise.all([readFile(queuePath), readFile(workerPath)]), before);
});

function simulator(journal: ArtworkGroupJournal, plan: ArtworkGroupPlan, clock = () => initialTime) {
  const operations: { request: MockupifyPost; result: GroupReadback }[] = [];
  const created = new Date(initialTime).toISOString();
  const controls = { plan, duplicate: false, complete: true, unexpectedDesign: false, lostResponse: false, readAvailable: true };
  const sim = new ArtworkGroupSimulation(journal, {
    mode: 'simulate',
    preflight: async () => {
      const batch = operations.find(entry => entry.request.operation === 'create_batch');
      const designs = operations.flatMap(({ request, result }) => request.operation === 'upload_design' ? [{
        id: result.id, title: request.fields.title, batchId: result.batchId, batchName: result.batchName,
        designReference: request.fields.design_id, created,
      }] : []);
      if (controls.unexpectedDesign) designs.push({ id: 999, title: 'Unexpected', batchId: batch?.result.id ?? 999,
        batchName: plan.group.batchName, designReference: 'unexpected', created });
      return { plan: controls.plan, shopifyCatalogComplete: controls.complete, registryClear: true, publicationAccess: true,
        conflictingProductSkus: controls.duplicate ? [plan.designs[0]!.productSku] : [],
        batches: batch ? [{ id: batch.result.id, name: batch.result.batchName, designsCount: designs.length }] : [],
        designs, exports: [] };
    },
    send: async (request, bytes) => {
      if (request.operation === 'upload_design') assert.equal(sha256(bytes!), request.file.sha256);
      const id = 100 + operations.length;
      const batchId = request.operation === 'create_batch' ? id : request.operation === 'upload_design' ? request.fields.batch : request.json.batch;
      const result: GroupReadback = { id, batchId, batchName: plan.group.batchName, createdAt: clock() };
      if (request.operation === 'create_batch') result.designsCount = 0;
      if (request.operation === 'upload_design') Object.assign(result, { designReference: request.fields.design_id, artworkSha256: request.file.sha256 });
      if (request.operation === 'start_export') Object.assign(result, { colorIds: request.json.colors,
        designIds: operations.filter(entry => entry.request.operation === 'upload_design').map(entry => entry.result.id) });
      operations.push({ request, result });
      if (controls.lostResponse) throw new Error('Interrupted synchronous dispatch');
      return id;
    },
    readOperation: async request => controls.readAvailable ?
      operations.filter(operation => mockupifyDigest(request) === mockupifyDigest(operation.request)).map(operation => operation.result) : [],
  }, clock, 60);
  const dispatch = (operation: MockupifyOperation, scope: string, expiresAt = initialTime + 5000) => {
    const preview = journal.preview(plan.group.groupId, operation, scope);
    return sim.dispatch(plan.group.groupId, operation, scope, { operation, digest: preview.approvalDigest,
      expiresAt, by: 'Fixture owner', evidence: 'Synthetic one-time approval' }, operation === 'upload_design' ? png : undefined);
  };
  return { sim, operations, controls, dispatch };
}

test('one isolated batch, two acknowledged uploads and one combined export reconcile per product', async () => {
  using db = new DatabaseSync(':memory:');
  const plan = makePlan();
  const groupId = plan.group.groupId;
  const journal = new ArtworkGroupJournal(db);
  journal.freeze(plan);
  const { operations, dispatch, controls, sim } = simulator(journal, plan);
  await assert.rejects(dispatch('create_batch', groupId, initialTime), { code: 'GROUP_APPROVAL_INVALID' });
  controls.complete = false;
  await assert.rejects(dispatch('create_batch', groupId), { code: 'GROUP_SHOPIFY_OR_REGISTRY_CONFLICT' });
  controls.complete = true;
  controls.plan = makePlan([row(1), row(2, { title: 'Changed source row' })]);
  await assert.rejects(dispatch('create_batch', groupId), { code: 'GROUP_PLAN_CHANGED' });
  controls.plan = plan;
  assert.equal(await dispatch('create_batch', groupId), 100);
  for (const design of plan.designs) await dispatch('upload_design', design.designScope);
  const partition = plan.exportPartitions[0]!;
  controls.unexpectedDesign = true;
  await assert.rejects(dispatch('start_export', partition.exportScope), { code: 'GROUP_REMOTE_MEMBERSHIP_CONFLICT' });
  controls.unexpectedDesign = false;
  controls.duplicate = true;
  await assert.rejects(dispatch('start_export', partition.exportScope), { code: 'GROUP_SHOPIFY_OR_REGISTRY_CONFLICT' });
  controls.duplicate = false;
  controls.lostResponse = true;
  await assert.rejects(dispatch('start_export', partition.exportScope), /Interrupted synchronous dispatch/);
  await assert.rejects(dispatch('start_export', partition.exportScope), { code: 'GROUP_OPERATION_ALREADY_CLAIMED' });
  controls.readAvailable = false;
  await assert.rejects(sim.reconcileClaim(groupId, 'start_export', partition.exportScope), { code: 'GROUP_OPERATION_UNCERTAIN' });
  controls.readAvailable = true;
  assert.equal(await sim.reconcileClaim(groupId, 'start_export', partition.exportScope), 103);
  assert.deepEqual(operations.map(entry => entry.request.operation), ['create_batch', 'upload_design', 'upload_design', 'start_export']);

  const created = new Date(initialTime).toISOString();
  const detail = {
    id: 103, batch: { id: 100, name: plan.group.batchName, designsCount: 2 }, status: 'finished' as const, created,
    images: { total: 1, done: 1 }, errors: [],
    products: plan.designs.map((design, index) => ({ design: { id: 101 + index, title: design.review.design.title,
      designReference: design.designReference }, product: { id: design.templateId, title: 'Fixture template' }, colorIds: [11, 12],
    status: 'created' as const, shopifyProductId: String(500 + index), shopifyProductGid: 'gid://shopify/Product/' + (500 + index) })),
  };
  let staged = false;
  let drift = false;
  let reads = 0;
  const readShopify = {
    verifyShop: async () => ({ ...shop, apiVersion: '2026-10', scopes: ['read_products', 'read_publications'] }),
    verifyExportPublicationAccess: async () => {},
    productForExport: async (gid: string): Promise<ProductRead> => {
      reads++;
      const index = detail.products.findIndex(product => product.shopifyProductGid === gid);
      const expected = plan.designs[index]!.review.product;
      return { id: gid, handle: 'fixture', title: expected.title!, descriptionHtml: expected.descriptionHtml!,
        status: expected.status, vendor: expected.vendor, tags: expected.tags, publishedAt: null, hasSalesChannelPublication: index === 1 && staged,
        productType: 'Fixture', createdAt: created, updatedAt: created, options: [
          { id: 'color', name: 'Color', position: 1, values: ['Black', 'White'] },
          { id: 'size', name: 'Size', position: 2, values: ['M'] },
        ], variants: expected.variants!.map((variant, variantIndex) => ({
          id: 'gid://shopify/ProductVariant/' + (1000 + index * 2 + variantIndex),
          sku: mockupifyInitialSku(index + 101, variant.options.Color!, variant.options.Size!),
          price: drift && reads % 2 === 0 ? '7.00' : variant.price,
          selectedOptions: Object.entries(variant.options).map(([name, value]) => ({ name, value })),
        })) };
    },
  };
  const reconcile = (value = detail) => reconcileArtworkGroupExport(journal, groupId, partition.exportScope, value, readShopify, () => initialTime);
  assert.deepEqual((await reconcile({ ...detail, products: [] })).map(member => member.status), ['HELD', 'HELD']);
  const partial = await reconcile({ ...detail, products: [detail.products[0]!] });
  assert.deepEqual(partial.map(member => member.status), ['VERIFIED_INITIAL_PRODUCT', 'HELD']);
  assert.equal(partial[0]!.bindingEvidence?.mockupifyDesignId, 101);
  assert.equal(partial[0]!.bindingEvidence?.productSku, 'PRODUCT-1');
  assert.equal(partial[1]!.bindingEvidence, undefined);
  assert.equal(reads, 2);
  drift = true;
  assert.deepEqual((await reconcile()).map(member => member.status), ['HELD', 'HELD']);
  drift = false;
  staged = true;
  assert.deepEqual((await reconcile()).map(member => member.status), ['VERIFIED_INITIAL_PRODUCT', 'HELD']);
  staged = false;
  assert.equal((await reconcile())[1]!.issue, 'GROUP_MEMBER_READBACK_CONFLICT');
  assert.equal((await reconcile({ ...detail, products: [detail.products[0]!, detail.products[0]!] }))[0]!.issue, 'GROUP_EXPORT_MEMBERSHIP_UNVERIFIED');
  await assert.rejects(dispatch('start_export', partition.exportScope), { code: 'GROUP_OPERATION_ALREADY_CLAIMED' });
  assert.equal(operations.length, 4);
});

test('migration and backup preserve legacy rows, and a crash / concurrent dispatch never resends a claim', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'tees4-group-journal-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const database = join(directory, 'working.sqlite');
  const previous = join(directory, 'before.sqlite');
  using first = new DatabaseSync(database);
  first.exec(workerSchema);
  first.exec(`PRAGMA user_version = 8;
    INSERT INTO mockupify_writer_journal VALUES ('legacy', 'OLD-1', 1, 2, 3, '{"legacy":"intact"}');
    INSERT INTO mockupify_writer_events VALUES (1, 'legacy', '{"receipt":"intact"}')`);
  await backup(first, previous);
  const journal = new ArtworkGroupJournal(first);
  migrateArtworkGroupJournal(first);
  const plan = makePlan();
  journal.freeze(plan);
  const groupId = plan.group.groupId;
  using second = new DatabaseSync(database);
  const reopened = new ArtworkGroupJournal(second);
  const simulated = simulator(journal, plan);
  simulated.controls.lostResponse = true;
  const race = await Promise.allSettled([simulated.dispatch('create_batch', groupId), simulated.dispatch('create_batch', groupId)]);
  assert.equal(race.filter(result => result.status === 'rejected').length, 2);
  assert.equal(simulated.operations.length, 1);
  const restarted = simulator(reopened, plan);
  await assert.rejects(restarted.dispatch('create_batch', groupId), { code: 'GROUP_OPERATION_ALREADY_CLAIMED' });
  await assert.rejects(restarted.sim.reconcileClaim(groupId, 'create_batch', groupId), { code: 'GROUP_OPERATION_UNCERTAIN' });
  assert.equal(await simulated.sim.reconcileClaim(groupId, 'create_batch', groupId), 100);
  assert.equal(reopened.claimEntry(groupId, 'create_batch', groupId)?.remoteId, 100);
  using original = new DatabaseSync(previous, { readOnly: true });
  assert.deepEqual(first.prepare('SELECT * FROM mockupify_writer_journal').all(), original.prepare('SELECT * FROM mockupify_writer_journal').all());
  assert.deepEqual(first.prepare('SELECT * FROM mockupify_writer_events').all(), original.prepare('SELECT * FROM mockupify_writer_events').all());
  assert.equal(first.prepare('PRAGMA user_version').get()?.user_version, 8);
  assert.equal(original.prepare("SELECT name FROM sqlite_schema WHERE name='artwork_group_plans'").get(), undefined);
});

test('failed migration rolls back; one Product SKU remains reserved after group source drift', () => {
  using db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE artwork_group_claims (incompatible TEXT)');
  assert.throws(() => migrateArtworkGroupJournal(db));
  assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name = 'artwork_group_schema'").get(), undefined);
  db.exec('DROP TABLE artwork_group_claims');
  const journal = new ArtworkGroupJournal(db);
  journal.freeze(makePlan());
  const moved = row(1, { artworkSku: 'ART-2' });
  const plan = makePlan([moved]);
  assert.throws(() => journal.freeze(plan), { code: 'GROUP_MEMBER_ALREADY_RESERVED' });
  assert.throws(() => journal.plan(plan.group.groupId), { code: 'GROUP_PLAN_REQUIRED' });
});

test('protected Central export boundaries and a 60-minute minimum margin apply across DST', () => {
  for (const [date, cutoff, resume] of [['2026-01-02', '22:20', '03:10'], ['2026-07-02', '21:20', '02:10']] as const) {
    const now = Date.parse(date + 'T' + cutoff + ':00Z');
    const end = Date.parse(date.replace(/02$/, '03') + 'T' + resume + ':00Z');
    const source = row(1);
    const prepared = preparation(source);
    Object.assign(prepared.review.publicationSafety!, { startsAt: now - 3 * 3600_000, endsAt: end + 3 * 3600_000, minimumMinutes: 60 });
    prepared.review.publicationSafety!.hextomHold!.verifiedAt = now - 3 * 3600_000;
    const plan = makePlan([source], [prepared]);
    assert.doesNotThrow(() => assertGroupExportWindow(plan, now - 60 * 60_000 - 1, 30));
    assert.throws(() => assertGroupExportWindow(plan, now - 60 * 60_000, 30), { code: 'EXPORT_SAFETY_MARGIN' });
    assert.throws(() => assertGroupExportWindow(plan, now, 30), { code: 'MOCKUPIFY_WINDOW' });
    assert.throws(() => assertGroupExportWindow(plan, end - 1, 30), { code: 'MOCKUPIFY_WINDOW' });
    assert.doesNotThrow(() => assertGroupExportWindow(plan, end, 30));
    assert.throws(() => assertGroupExportWindow(plan, end), { code: 'EXPORT_MARGIN_REQUIRED' });
    delete prepared.review.publicationSafety!.hextomHold;
    assert.throws(() => assertGroupExportWindow(makePlan([source], [prepared]), end, 60), { code: 'GROUP_HEXTOM_HOLD_UNVERIFIED' });
  }
});

test('approved variation-specific PNGs require dimensions, DPI, provenance and independent retail/publication evidence', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'tees4-group-evidence-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = row(1);
  const prepared = preparation(source);
  const pngPath = join(directory, 'approved-derivative.png');
  const makePng = (width: number, density: number) => sharp({ create: { width, height: 2, channels: 4,
    background: { r: 13, g: 23, b: 7, alpha: 0.5 } } }).withDensity(density).png({ palette: true }).toBuffer();
  const asset = { fileId: 'fixture', revisionId: 'fixture', sha256: prepared.originalSha256 };
  const { review: metadata } = prepared;
  const phaseC = {
    planDigest: prepared.phaseCDigest, plan: { source, sourceDigest: prepared.sourceDigest,
      artwork: { ...prepared, preparedSha256: prepared.artworkSha256, designerAttribution: metadata.designerAttribution },
      mockupify: { correlation: { mockupifyColorIds: [11, 12] } }, mappings: { template: { id: 10779 } },
      expectedShopify: { shopId: shop.id, domain: shop.domain, title: { value: metadata.product.title },
        variants: metadata.product.variants!.map(variant => ({ ...variant, price: '4.25' })) },
      colors: colorSelections,
    },
  } as unknown as Parameters<typeof prepareGroupMember>[0];
  const artwork = { productSku: source.productSku, artworkSku: source.artworkSku, variation: 'Adult', pngPath,
    checked: { original: asset, currentSourceDigest: prepared.sourceDigest, approval: { sha256: prepared.artworkSha256 } },
  } as Parameters<typeof prepareGroupMember>[1];
  const evidence = { metadata, provider: { reference: 'Independent synthetic provider fixture', shopId: shop.id, templateId: 10779,
    colorIds: [11, 12], livePublications: 0, stagedPublications: 0, remainsUnpublishedUntilReview: true, product: structuredClone(metadata.product) } };
  const write = async (width: number, dpi: number) => {
    const bytes = await makePng(width, dpi);
    await writeFile(pngPath, bytes);
    phaseC.plan.artwork.preparedSha256 = sha256(bytes);
    artwork.checked!.approval.sha256 = sha256(bytes);
  };
  await write(3300, 300);
  assert.equal(prepareGroupMember(phaseC, artwork, 'Adult', evidence).review.product.variants?.[0]?.price, '5.00');
  assert.throws(() => prepareGroupMember(phaseC, artwork, 'Youth', evidence), { code: 'GROUP_MEMBER_ARTWORK_REVIEW_UNVERIFIED' });
  assert.throws(() => reviewGroupInitialOutput(phaseC, { ...evidence, provider: { ...evidence.provider, stagedPublications: 1 } }),
    { code: 'GROUP_MEMBER_PROVIDER_OUTPUT_UNVERIFIED' });
  evidence.provider.product.variants![0]!.price = '4.25';
  assert.throws(() => reviewGroupInitialOutput(phaseC, evidence), { code: 'GROUP_MEMBER_PROVIDER_OUTPUT_UNVERIFIED' });
  await write(2700, 300);
  assert.throws(() => prepareGroupMember(phaseC, artwork, 'Adult', evidence), { code: 'GROUP_MEMBER_ARTWORK_DIMENSIONS' });
  await write(3300, 150);
  assert.throws(() => prepareGroupMember(phaseC, artwork, 'Adult', evidence), { code: 'ARTWORK_PNG_INVALID' });
});
