import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { batchStages, withoutBatchStages } from '../src/batch-stages.js';
import type { BatchStageEvent } from '../src/batch-stages.js';
import { compareEarliestRecordedExport, discoverElectricianExportHistory, traceElectricianTemplateExport } from '../src/electrician-export-history.js';
import { reviewElectricianExportEvidence } from '../src/electrician-export-evidence.js';
import type { ProductRead } from '../src/shopify-readonly.js';
import { parseExportDetail } from '../src/mockupify-readonly.js';
import { WorkerError } from '../src/model.js';
import { inspectMockupifyShopifyDuplicates, verifyElectricianExportSource } from '../src/mockupify-export-preflight.js';
import { assessElectricianExport, runElectricianExportReadiness } from '../src/electrician-export-readiness.js';
import { assertFreshElectricianPhaseC, runElectricianUpload } from '../src/electrician-batch-cli.js';
import { electricianApprovedColors, electricianMockupifyPilotPreview, electricianPilot, inspectElectricianLiveEvidence, inspectElectricianPhaseCPlan, reviewElectricianUploadMetadata } from '../src/electrician-mockupify-pilot.js';
import { mockupifyCorrelation, readApprovedMockupifyConfig } from '../src/mockupify-preparation.js';
import { electricianExportRequestDigest, electricianExportRiskAcceptance, electricianUploadBatchId, mockupifyDigest, mockupifyRequestDigest, sha256, unclaimedMockupifyJournal } from '../src/mockupify-writer-model.js';
import { previewExportSkuReplacement } from '../src/mockupify-sku-replacement.js';
import { approveSkuReplacement, dryRunSkuReplacement, executeSkuReplacement, verifySkuReplacementHextom } from '../src/shopify-sku-execution.js';
import { emptyCoverage, observeCatalog } from '../src/production-catalog.js';
import { previewMockupifyOperation } from '../src/mockupify-writer.js';
import { masterInput } from '../src/sheets.js';
import { ShopifyReadonlyClient } from '../src/shopify-readonly.js';
import { Store } from '../src/store.js';
import { FakeMockupify, input, png, productGid, review } from './mockupify-writer-fixture.js';

const preview = await electricianMockupifyPilotPreview([]);

function phaseCFixture() {
  const { sourceRow, productSku, artworkSku, title, vendor, garment } = preview.assignment;
  const colors = preview.colors.toReversed().map(({ name, id, approvedPrice }) => ({
    name, mockupifyColorId: id, sizes: ['M', 'XL'], price: approvedPrice,
  }));
  const source = { sourceRow, sheetArtworkName: 'Fixture original', productSku: String(productSku), artworkSku, title, vendor, garment,
    completion: null, rawColors: colors.map(color => color.name).join(', '), tags: 'Fixture tag', description: 'Exact fixture copy\r\nTees-4' };
  const sha256 = String(preview.artwork.sha256);
  return {
    schemaVersion: 1, mode: 'read_only', executionAuthorized: false, source,
    sourceDigest: mockupifyDigest([masterInput, [source]]),
    mappings: { fingerprint: readApprovedMockupifyConfig().approval.fingerprint,
      template: { id: preview.template.templateId, title: preview.template.templateTitle, type: preview.template.templateType } },
    artwork: { preparedSha256: sha256, originalRef: 'drive:fixture@revision:verified', originalSha256: 'a'.repeat(64),
      designerAttribution: 'Tees-4', bytes: 1_300_426, lossyApproval: { scope: 'lossy_palette_visual_review_only', executionAuthorized: false,
        approval: { sha256 }, variation: 'Adult', derivative: { sha256, width: 3300, height: 3410, dpi: 300, sizeBytes: 1_300_426 } } },
    mockupify: { proposedDesign: { title, vendor, description: source.description, sourceTags: source.tags },
      correlation: { ...mockupifyCorrelation(masterInput.spreadsheetId, productSku), mockupifyTemplateId: preview.template.templateId,
        preparedArtworkSha256: sha256, mockupifyColorIds: colors.map(color => color.mockupifyColorId) } },
    colors, expectedShopify: { shopId: 'gid://shopify/Shop/7', domain: 'fixture.myshopify.com', productId: null },
  };
}

test('electrician preview reports three blocked operations and zero verified publication state without opening SQLite', t => {
  const directory = mkdtempSync(join(tmpdir(), 'tees4 electrician '));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const env = { ...process.env, TEES4_DATABASE: join(directory, 'unused.sqlite') };
  const command = ['--disable-warning=ExperimentalWarning', 'dist/src/cli.js', 'mockupify-writer-electrician-preview'];
  const result = spawnSync(process.execPath, command, { encoding: 'utf8', env });
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.executionAuthorized, false);
  assert.equal(output.httpRequests, 0);
  assert.equal(output.journalClaims, 0);
  assert.equal(output.phaseC.state, 'files_not_supplied');
  assert.equal(output.assignment.description, null);
  assert.equal(output.colors.length, 18);
  assert.deepEqual(output.colors.filter(({ approvedPrice }: { approvedPrice: string }) => approvedPrice === '19.98').map(({ name }: { name: string }) => name), ['Black']);
  assert.ok(output.colors.filter(({ name }: { name: string }) => name !== 'Black').every(({ approvedPrice }: { approvedPrice: string }) => approvedPrice === '19.99'));
  assert.equal(output.shopify.expectedProductStatus, 'ACTIVE');
  assert.equal(output.shopify.verifiedElectricianPublicationBehavior, false);
  assert.equal(output.shopify.expectedSalesChannelPublications, 0);
  assert.deepEqual(output.operations.map(({ operation, state, approvalDigest }: { operation: string; state: string; approvalDigest: string | null }) =>
    [operation, state, approvalDigest]), [['create_batch', 'blocked', null], ['upload_design', 'blocked', null], ['start_export', 'blocked', null]]);
  const batch = output.operations[0];
  assert.equal(batch.requestDigest, mockupifyDigest({ method: 'POST', request: batch.request }));
  assert.equal(output.operations[1].requestDigest, null);
  assert.equal(output.operations[2].requestDigest, null);
  const rejected = spawnSync(process.execPath, [...command, '--execute'], { encoding: 'utf8', env });
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /CLI_USAGE/);
  const missingApproval = spawnSync(process.execPath, [...command.slice(0, 2), 'mockupify-writer-electrician-batch',
    'missing-phase-c.json', 'missing.png', 'missing-evidence.json', '--execute', '--manifest', 'missing-manifest.json'], { encoding: 'utf8', env });
  assert.notEqual(missingApproval.status, 0);
  assert.match(missingApproval.stderr, /CLI_USAGE/);
  assert.deepEqual(readdirSync(directory), []);
});

test('validates exact electrician copy, color order, sizes, template and lossy evidence inside a Phase C plan', () => {
  const plan = phaseCFixture();
  const inspected = inspectElectricianPhaseCPlan(plan);
  assert.equal(inspected.description, plan.source.description);
  assert.deepEqual(inspected.colors.map(({ name, id, sizes, approvedPrice }) => [name, id, sizes, approvedPrice]),
    plan.colors.map(({ name, mockupifyColorId, sizes, price }) => [name, mockupifyColorId, sizes, price]));
  for (const alter of [(value: typeof plan) => { value.source.productSku = 'other'; },
    (value: typeof plan) => { value.mockupify.proposedDesign.description = 'Different copy'; },
    (value: typeof plan) => { value.colors[0]!.mockupifyColorId = 999; },
    (value: typeof plan) => { value.colors[0]!.sizes = ['M', 'M']; },
    (value: typeof plan) => { value.colors.reverse(); },
    (value: typeof plan) => { value.mappings.template.id = 10779; },
    (value: typeof plan) => { value.artwork.lossyApproval.approval.sha256 = 'f'.repeat(64); }]) {
    const changed = structuredClone(plan);
    alter(changed);
    assert.throws(() => inspectElectricianPhaseCPlan(changed), { code: 'MOCKUPIFY_ELECTRICIAN_EVIDENCE_MISMATCH' });
  }
});

test('a caller cannot paste the accepted digest over a different Phase C packet', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'tees4 electrician packet '));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'phase-c.json');
  writeFileSync(path, JSON.stringify({ mode: 'read_only', executionAuthorized: false, state: 'AWAITING_OWNER_REVIEW',
    plan: phaseCFixture(), planDigest: preview.phaseC.acceptedPlanDigest }));
  await assert.rejects(electricianMockupifyPilotPreview([path, join(directory, 'no-file.png')]),
    { code: 'MOCKUPIFY_ELECTRICIAN_EVIDENCE_MISMATCH' });
});

test('appends the credit verbatim and round-trips the exact multipart fields without sending a request', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected network'); });
  const source = 'First line\r\n  Second line with café & braces.\n';
  const tags = 'A & B, Exact tags';
  const result = await reviewElectricianUploadMetadata(source, tags, png);
  assert.deepEqual(result.sourceIssues, ['DESCRIPTION_MISSING_ATTRIBUTION']);
  assert.equal(result.fields.description, `${source}\n\nDesigned by Tees-4`);
  assert.equal(result.fields.search_tags, tags);
  assert.equal(result.fields.title, preview.assignment.title);
  assert.equal(result.fields.vendor, preview.assignment.vendor);
  assert.equal(result.fields.extra_price, '0.00');
  assert.equal(result.localMultipartVerified, true);
  assert.deepEqual(result.blockers, []);
  assert.equal((await reviewElectricianUploadMetadata(result.fields.description, tags, png)).appendedCredit, false);
  const edge = await reviewElectricianUploadMetadata('a'.repeat(235), tags, png);
  assert.equal(edge.uploadDescriptionLength, 255);
  assert.equal(edge.localMultipartVerified, true);
  const overflow = await reviewElectricianUploadMetadata('a'.repeat(236), tags, png);
  assert.equal(overflow.uploadDescriptionLength, 256);
  assert.equal(overflow.localMultipartVerified, false);
  assert.deepEqual(overflow.blockers, ['INVALID_UPLOAD_FIELD:description']);
  assert.deepEqual((await reviewElectricianUploadMetadata(source, 'tag, adjust', png)).blockers, ['HEXTOM_TRIGGER_TAG_IN_DESIGN']);
  assert.equal(fetch.mock.callCount(), 0);
});

test('distinguishes a successful catalog and shop read from exported prices and publication safety', async () => {
  const evidence = inspectElectricianPhaseCPlan(phaseCFixture());
  const { templateId, templateTitle, templateType } = preview.template;
  const product = { id: templateId, title: templateTitle, type: templateType, library: false,
    colors: evidence.colors.map(({ id, name, sizes, approvedPrice }) => ({ id, name, sizes, price: approvedPrice })) };
  const readShop = async () => ({ ...evidence.shop, scopes: ['read_products', 'read_publications'], apiVersion: '2026-10' });
  const verified = await inspectElectricianLiveEvidence(evidence, async () => [product], readShop);
  assert.equal(verified.template.matchesAcceptedColorsSizesAndApprovedPrices, true);
  assert.equal(verified.template.tagsExposedByCatalog, false);
  assert.equal(verified.shopify.publicationReadAccess, true);
  assert.equal(preview.shopify.verifiedElectricianPublicationBehavior, false);
  const black = product.colors.find(color => color.name === 'Black')!;
  black.price = '19.99';
  const drift = await inspectElectricianLiveEvidence(evidence, async () => [product], async () => ({ ...await readShop(), id: 'gid://shopify/Shop/99' }));
  assert.equal(drift.template.matchesAcceptedColorsSizesAndApprovedPrices, false);
  assert.equal(drift.shopify.publicationReadAccess, false);
});

test('production registration and dispatch reject electrician admission even with a preexisting journal', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected live request'); });
  const api = new FakeMockupify();
  const writer = api.writer(store, 'production');
  const productSku = preview.assignment.productSku;
  await assert.rejects(writer.prepare({ ...input, source: { ...input.source, productSku } }, review, png),
    { code: 'MOCKUPIFY_ELECTRICIAN_REVIEW_ONLY' });

  const journal = await api.writer(store).prepare(input, review, png);
  const approval = api.approve(store, journal.plan.correlation.correlationId, 'create_batch');
  journal.plan.source.productSku = productSku;
  const lookup = t.mock.method(store, 'getMockupifyJournal', () => journal);
  await assert.rejects(writer.dispatch(journal.plan.correlation.correlationId, 'create_batch', approval),
    { code: 'MOCKUPIFY_ELECTRICIAN_REVIEW_ONLY' });
  lookup.mock.restore();
  assert.deepEqual(store.getMockupifyJournal(journal.plan.correlation.correlationId).claims, {});
  assert.equal(fetch.mock.callCount(), 0);
  assert.deepEqual(api.posts, []);
});

test('electrician fresh preflight compares source and artwork while allowing unrelated catalog digest changes', () => {
  const accepted = phaseCFixture();
  const fresh = { state: 'AWAITING_OWNER_REVIEW', executionAuthorized: false,
    plan: { ...structuredClone(accepted), catalogEvidenceDigest: 'different catalog digest' } };
  assert.doesNotThrow(() => assertFreshElectricianPhaseC(accepted, fresh));
  fresh.plan.artwork.originalSha256 = 'b'.repeat(64);
  assert.throws(() => assertFreshElectricianPhaseC(accepted, fresh), { code: 'MOCKUPIFY_ELECTRICIAN_PREFLIGHT_CHANGED' });
});

test('a hung Shopify product read is attributed to the catalog details stage and stops further stages', async () => {
  const events: BatchStageEvent[] = [];
  const stage = batchStages(event => { events.push(event); }, name => name === 'SHOPIFY_PRODUCT_DETAILS' ? 15 : 2000);
  const shopId = 'gid://shopify/Shop/7';
  const coverage = emptyCoverage();
  const domain = 'fixture.myshopify.com';
  const config = { shopId, domain, version: '2026-10', clientId: 'fixture-id', clientSecret: 'fixture-secret' };
  const id = 'gid://shopify/Product/1';
  const headers = { 'X-Shopify-API-Version': config.version };
  let indexReads = 0;
  let detailSignal: AbortSignal | undefined;
  const shopify = new ShopifyReadonlyClient(config, async (url, init) => {
    if (String(url).endsWith('/access_token')) return Response.json({ access_token: 'fixture', expires_in: 86_400 });
    const { query } = JSON.parse(String(init?.body));
    if (query.includes('Tees4ReadIdentity')) return Response.json({ data: {
      shop: { id: shopId, myshopifyDomain: domain }, currentAppInstallation: { accessScopes: [{ handle: 'read_products' }] },
    } }, { headers });
    if (query.includes('Tees4ReadProductDetailsBatch')) {
      detailSignal = init?.signal ?? undefined;
      return new Response(new ReadableStream({}), { headers });
    }
    indexReads += 1;
    return Response.json({ data: { products: {
      nodes: [{ id, updatedAt: '2026-01-02T00:00:00Z' }], pageInfo: { hasNextPage: false },
    } } }, { headers });
  });
  await assert.rejects(observeCatalog(shopify, shopId, [], new Set(), coverage, Date.now, stage),
    { code: 'MOCKUPIFY_BATCH_SHOPIFY_PRODUCT_DETAILS_TIMEOUT' });
  assert.equal(detailSignal?.aborted, true);
  assert.equal(indexReads, 1);
  assert.deepEqual(events.find(event => event.stage === 'SHOPIFY_PRODUCT_DETAILS' && event.state === 'progress')?.counts,
    { products: 1, completedReads: 0, verifiedVariants: 0, requests: 0, retries: 0, throttles: 0, waitMs: 0 });
  assert.equal(coverage.complete, false);
  assert.ok(events.some(event => event.stage === 'SHOPIFY_INITIAL_INDEX' && event.state === 'completed'));
  assert.equal(events.at(-1)?.code, 'MOCKUPIFY_BATCH_SHOPIFY_PRODUCT_DETAILS_TIMEOUT');
  await assert.rejects(stage('FINAL_BATCH_COLLISION', () => assert.fail('A timed-out attempt must not proceed.')),
    { code: 'MOCKUPIFY_BATCH_SHOPIFY_PRODUCT_DETAILS_TIMEOUT' });
});

async function electricianWriterFixture(store: Store, api: FakeMockupify) {
  const { plan } = await api.writer(store).prepare(input, review, png);
  const fixture = phaseCFixture();
  const source = fixture.source;
  const identity = mockupifyCorrelation(masterInput.spreadsheetId, source.productSku);
  plan.source = source;
  plan.correlation = { ...plan.correlation, ...identity, productSku: source.productSku, artworkSku: source.artworkSku,
    sourceRow: source.sourceRow, mockupifyTemplateId: preview.template.templateId, mockupifyColorIds: fixture.mockupify.correlation.mockupifyColorIds,
    preparedArtworkSha256: electricianPilot.pngSha256, planFingerprint: electricianPilot.phaseCPlanDigest };
  plan.artwork.preparedSha256 = electricianPilot.pngSha256;
  plan.electricianBatch = { phaseCPlanDigest: electricianPilot.phaseCPlanDigest, connectionObservedAt: api.now };
  plan.catalogColors = fixture.colors.map(color => ({ id: color.mockupifyColorId, name: color.name, price: color.price, sizes: color.sizes }));
  plan.review.design.vendor = plan.review.product.vendor = source.vendor;
  plan.review.artworkRegistryName = source.sheetArtworkName;
  api.catalog.find(template => template.id === preview.template.templateId)!.colors = plan.catalogColors;
  api.rows = [source];
  return { plan, identity };
}

test('electrician batch dispatch requires fresh checks, persists a single claim and recovers without resending', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const api = new FakeMockupify();
  const { plan, identity } = await electricianWriterFixture(store, api);
  let preflightRuns = 0;
  let rejectPreflight = true;
  const writer = api.writer(store, 'simulate', 30, async () => {
    preflightRuns++;
    if (rejectPreflight) throw new Error('Fixture found a duplicate');
  });
  const batch = previewMockupifyOperation(unclaimedMockupifyJournal(plan, true), 'create_batch');
  assert.equal(batch.requestDigest, 'd0ecf3f772f17edaa435decb703cf63577fc0967777ce8db0677517c5cf87c54');
  const approval = { operation: 'create_batch' as const, digest: batch.approvalDigest, by: 'Fixture owner', evidence: 'Fixture batch approval',
    expiresAt: api.now + 20 * 60_000 };
  const preflightEvents: BatchStageEvent[] = [];
  const hangingPreflight = api.writer(store, 'simulate', 30, () => new Promise(() => {}),
    batchStages(event => preflightEvents.push(event), stage => stage === 'PHASE_C' ? 15 : 2000));
  await assert.rejects(hangingPreflight.dispatchElectricianBatch(plan, approval), { code: 'MOCKUPIFY_BATCH_PHASE_C_TIMEOUT' });
  assert.deepEqual(preflightEvents.map(event => event.state),
    ['started', 'completed', 'started', 'failed']);
  assert.throws(() => store.getMockupifyJournal(identity.correlationId), { code: 'MOCKUPIFY_JOURNAL_NOT_FOUND' });
  assert.deepEqual(api.posts, []);
  await assert.rejects(writer.dispatchElectricianBatch({ ...plan, source: { ...plan.source, sourceRow: 12 } }, approval),
    { code: 'MOCKUPIFY_ELECTRICIAN_BATCH_SCOPE' });
  await assert.rejects(writer.dispatchElectricianBatch(plan, { ...approval, expiresAt: api.now }), { code: 'MOCKUPIFY_APPROVAL_REQUIRED' });
  await assert.rejects(writer.dispatchElectricianBatch(plan, { ...approval, digest: batch.requestDigest }), { code: 'MOCKUPIFY_APPROVAL_REQUIRED' });
  await assert.rejects(writer.dispatchElectricianBatch(plan, approval), /Fixture found a duplicate/);
  assert.equal(preflightRuns, 1);
  assert.throws(() => store.getMockupifyJournal(identity.correlationId), { code: 'MOCKUPIFY_JOURNAL_NOT_FOUND' });
  assert.deepEqual(api.posts, []);
  rejectPreflight = false;
  const postEvents: object[] = [];
  const hangingPost = api.writer(store, 'simulate', 30, async () => { preflightRuns++; },
    batchStages(event => postEvents.push(event), stage => stage === 'POST' ? 25 : 2000));
  api.afterPost = async () => {
    assert.equal(store.getMockupifyJournal(identity.correlationId).claims.create_batch?.state, 'dispatching');
    await new Promise(() => {});
  };
  const result = await hangingPost.dispatchElectricianBatch(plan, approval);
  assert.equal(result.claims.create_batch?.state, 'uncertain');
  assert.equal(result.claims.create_batch?.outcomeCode, 'MOCKUPIFY_BATCH_POST_TIMEOUT');
  const trace = JSON.stringify(postEvents);
  assert.ok(trace.indexOf('JOURNAL_CLAIM') < trace.indexOf('MOCKUPIFY_BATCH_POST_TIMEOUT'));
  assert.ok(!trace.includes('Fixture owner') && !trace.includes('Fixture batch approval'));
  assert.equal(preflightRuns, 2);
  assert.throws(() => previewMockupifyOperation(result, 'upload_design'), { code: 'MOCKUPIFY_ELECTRICIAN_UPLOAD_PREREQUISITE' });
  assert.throws(() => previewMockupifyOperation(result, 'start_export'), { code: 'MOCKUPIFY_ELECTRICIAN_BATCH_ONLY' });
  await assert.rejects(writer.dispatch(identity.correlationId, 'upload_design'), { code: 'MOCKUPIFY_ELECTRICIAN_PREFLIGHT_REQUIRED' });
  await assert.rejects(writer.dispatch(identity.correlationId, 'start_export'), { code: 'MOCKUPIFY_ELECTRICIAN_BATCH_ONLY' });
  await assert.rejects(writer.dispatchElectricianBatch(plan, approval), { code: 'MOCKUPIFY_ALREADY_CLAIMED' });
  const recovered = await writer.reconcile(identity.correlationId, { operation: 'create_batch', remoteId: 71, requestDigest: batch.requestDigest,
    by: 'Fixture operator', evidence: 'Fixture verified unique empty batch', dispatcherStoppedEvidence: 'Fixture original process exited' });
  assert.equal(recovered.claims.create_batch?.state, 'recovered');
  assert.equal(recovered.batchId, 71);
  assert.deepEqual(api.posts, ['/api/batches/']);
});

test('electrician upload requires a new exact approval, checks batch 6139 and verifies independent readback', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const originalSha = electricianPilot.pngSha256;
  // Substitute only the allowlisted checksum in this isolated simulation so no production PNG is required in tests.
  Object.assign(electricianPilot, { pngSha256: sha256(png) });
  t.after(() => Object.assign(electricianPilot, { pngSha256: originalSha }));
  const api = new FakeMockupify();
  api.nextBatchId = electricianUploadBatchId;
  const { plan, identity } = await electricianWriterFixture(store, api);
  const id = identity.correlationId;
  const batchPreview = previewMockupifyOperation(unclaimedMockupifyJournal(plan, true), 'create_batch');
  const batchApproval = { operation: 'create_batch' as const, digest: batchPreview.approvalDigest, by: 'Fixture owner',
    evidence: 'Batch only', expiresAt: api.now + 20 * 60_000 };
  const batch = await api.writer(store, 'simulate', 30, async () => {}).dispatchElectricianBatch(plan, batchApproval);
  assert.equal(batch.batchId, 6139);
  const upload = previewMockupifyOperation(batch, 'upload_design');
  assert.equal(upload.request.operation, 'upload_design');
  if (upload.request.operation !== 'upload_design') assert.fail();
  assert.equal(upload.request.fields.batch, 6139);
  assert.equal(upload.request.fields.design_id, identity.designReference);
  assert.equal(upload.request.file.sha256, sha256(png));
  assert.notEqual(upload.approvalDigest, batchApproval.digest);
  assert.throws(() => previewMockupifyOperation({ ...batch, batchId: 71 }, 'upload_design'),
    { code: 'MOCKUPIFY_ELECTRICIAN_UPLOAD_PREREQUISITE' });

  const events: BatchStageEvent[] = [];
  const writer = api.writer(store, 'simulate', 30, undefined, batchStages(event => events.push(event)),
    { observedAt: api.now, verify: async journal => assert.deepEqual(journal, batch) });
  const approve = { ...batchApproval, operation: 'upload_design' as const, digest: upload.approvalDigest };
  await assert.rejects(api.writer(store).dispatch(id, 'upload_design', approve, png),
    { code: 'MOCKUPIFY_ELECTRICIAN_PREFLIGHT_REQUIRED' });
  for (const invalid of [undefined, batchApproval, { ...approve, digest: upload.requestDigest }, { ...approve, expiresAt: api.now }]) {
    await assert.rejects(writer.dispatch(id, 'upload_design', invalid, png), { code: 'MOCKUPIFY_APPROVAL_REQUIRED' });
  }
  const changed = Buffer.from(png);
  changed[changed.length - 1]! ^= 1;
  await assert.rejects(writer.dispatch(id, 'upload_design', approve, changed), { code: 'MOCKUPIFY_PNG_EVIDENCE_MISMATCH' });
  api.batches[1]!.designs_count = 1;
  await assert.rejects(writer.dispatch(id, 'upload_design', approve, png), { code: 'MOCKUPIFY_BATCH_MEMBERSHIP' });
  api.batches[1]!.designs_count = 0;
  assert.deepEqual(api.posts, ['/api/batches/']);
  assert.deepEqual(store.getMockupifyJournal(id), batch);
  api.expectedDesign = plan.review.design;
  api.afterPost = async () => {
    assert.equal(store.getMockupifyJournal(id).claims.upload_design?.state, 'dispatching');
  };
  const result = await writer.dispatch(id, 'upload_design', approve, png);
  assert.deepEqual(api.posts, ['/api/batches/', '/api/designs/']);
  assert.deepEqual(result.claims.create_batch, batch.claims.create_batch);
  assert.equal(result.claims.upload_design?.state, 'acknowledged');
  assert.equal(result.designId, api.designId);
  assert.ok(events.some(event => event.stage === 'BATCH_MEMBERSHIP_READBACK' && event.state === 'completed'));
  await assert.rejects(writer.dispatch(id, 'upload_design', approve, png), { code: 'MOCKUPIFY_ALREADY_CLAIMED' });
  await assert.rejects(writer.dispatch(id, 'start_export'), { code: 'MOCKUPIFY_ELECTRICIAN_BATCH_ONLY' });
});

test('the dedicated upload preview verifies actual multipart bytes and leaves the SQLite file untouched', async t => {
  const network = t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unplanned network'); });
  const directory = mkdtempSync(join(tmpdir(), 'tees4 upload preview '));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const databasePath = join(directory, 'worker.sqlite');
  const artwork = await sharp({ create: { width: 3300, height: 3410, channels: 4,
    background: { r: 5, g: 9, b: 14, alpha: 0 } } }).withDensity(300).png({ palette: true }).toBuffer();
  const digest = sha256(artwork);
  const phaseC = phaseCFixture();
  Object.assign(phaseC.artwork, { preparedSha256: digest, bytes: artwork.length });
  Object.assign(phaseC.artwork.lossyApproval.derivative, { sha256: digest, sizeBytes: artwork.length });
  phaseC.artwork.lossyApproval.approval.sha256 = digest;
  phaseC.mockupify.correlation.preparedArtworkSha256 = digest;
  const planDigest = mockupifyDigest(phaseC);
  const original = { ...electricianPilot };
  Object.assign(electricianPilot, { pngSha256: digest, phaseCPlanDigest: planDigest });
  t.after(() => { Object.assign(electricianPilot, original); });
  const api = new FakeMockupify();
  const store = new Store(databasePath);
  try {
    const { plan } = await electricianWriterFixture(store, api);
    const metadata = await reviewElectricianUploadMetadata(phaseC.source.description, phaseC.source.tags, artwork);
    plan.mode = 'production';
    plan.sourceEvidence = phaseC.sourceDigest;
    plan.review.design = metadata.fields;
    plan.review.designerAttribution = 'Tees-4';
    plan.review.shop = { id: phaseC.expectedShopify.shopId, domain: phaseC.expectedShopify.domain, connectionEvidence: 'Historical evidence' };
    plan.artwork.originalRef = phaseC.artwork.originalRef;
    plan.artwork.originalSha256 = phaseC.artwork.originalSha256;
    const stored = store.registerMockupifyPlan(plan, api.now);
    const batch = previewMockupifyOperation(stored, 'create_batch');
    store.updateMockupifyJournal({ ...stored, batchId: 6139, claims: { create_batch: {
      state: 'acknowledged', request: batch.request, requestDigest: batch.requestDigest, claimedAt: api.now, designId: null,
      approval: { operation: 'create_batch', digest: batch.approvalDigest, by: 'Fixture owner', evidence: 'Batch only', expiresAt: api.now + 1 },
    } } }, { event: 'fixture_acknowledged' });
  } finally { store.close(); }
  const phaseCPath = join(directory, 'phase-c.json');
  const pngPath = join(directory, 'review.png');
  const proofPath = join(directory, 'evidence.json');
  writeFileSync(phaseCPath, JSON.stringify({ plan: phaseC, planDigest, mode: 'read_only', state: 'AWAITING_OWNER_REVIEW', executionAuthorized: false }));
  writeFileSync(pngPath, artwork);
  writeFileSync(proofPath, JSON.stringify({ shopId: phaseC.expectedShopify.shopId, shopDomain: phaseC.expectedShopify.domain,
    observedAt: api.now, connectionEvidence: 'Independent connection', exclusiveBatchControlEvidence: 'Independent batch control' }));
  const before = readFileSync(databasePath);
  const result = await runElectricianUpload([phaseCPath, pngPath, proofPath], {}, { TEES4_DATABASE: databasePath }, () => api.now);
  assert.ok('request' in result && result.request.operation === 'upload_design');
  assert.equal(result.executionAuthorized, false);
  assert.equal(result.multipartVerified, true);
  assert.deepEqual(result.request.fields, { ...(await reviewElectricianUploadMetadata(phaseC.source.description, phaseC.source.tags, artwork)).fields,
    batch: 6139, design_id: phaseC.mockupify.correlation.designReference });
  assert.equal(result.request.file.sha256, digest);
  assert.equal(result.requestDigest, mockupifyRequestDigest(result.request));
  assert.notEqual(result.approvalDigest, result.requestDigest);
  assert.deepEqual(readFileSync(databasePath), before);
  assert.equal(network.mock.callCount(), 0);
});

test('electrician export readiness binds the exact uploaded design and compares all 18 color and size groups without authorizing dispatch', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'tees4 electrician export '));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const databasePath = join(directory, 'worker.sqlite');
  const api = new FakeMockupify();
  const store = new Store(databasePath);
  try {
    const { plan, identity } = await electricianWriterFixture(store, api);
    plan.mode = 'production';
    plan.review.product.title = null;
    plan.review.product.descriptionHtml = null;
    plan.review.product.variants = null;
    plan.review.publicationSafety = null;
    delete plan.review.initialDescriptionEvidence;
    const registered = store.registerMockupifyPlan(plan, api.now);
    const acknowledgment = (operation: 'create_batch' | 'upload_design', journal: typeof registered) => {
      const preview = previewMockupifyOperation(journal, operation);
      return { state: 'acknowledged' as const, request: preview.request, requestDigest: preview.requestDigest, claimedAt: api.now, designId: null,
        approval: { operation, digest: preview.approvalDigest, by: 'Fixture owner', evidence: 'Separate fixture approval', expiresAt: api.now + 1 } };
    };
    const batch = { ...registered, batchId: 6139, claims: { create_batch: acknowledgment('create_batch', registered) } };
    const uploaded = store.updateMockupifyJournal({ ...batch, designId: 70279,
      claims: { ...batch.claims, upload_design: acknowledgment('upload_design', batch) } }, { event: 'fixture_acknowledged' });
    const remote = { catalog: api.catalog, exports: [],
      batches: [{ id: 6139, name: identity.batchName, designsCount: 1 }],
      designs: [{ ...plan.review.design, id: 70279, batchId: 6139, batchName: identity.batchName,
        designReference: identity.designReference, created: new Date(api.now).toISOString() }] };
    const now = Date.parse('2026-12-02T18:00:00Z');
    const result = assessElectricianExport(uploaded, now, undefined, remote);
    assert.equal(result.catalog.currentMatchesApproved, true);
    assert.equal(result.catalog.approvedVariantCount, 36);
    assert.equal(result.mockupify.currentBatchAndDesignMatch, true);
    assert.equal(result.mockupify.documentedTitleProjection,
      [plan.review.design.title, 'Tee', plan.review.design.extra_title].filter(Boolean).join(' '));
    assert.equal(result.mockupify.templateFields, null);
    const tagged = assessElectricianExport(uploaded, now, 30, { ...remote,
      templateFields: { fields: ['id', 'tags'], description: null, tags: ['adjust'] } });
    assert.ok(tagged.blockers.includes('HEXTOM_TRIGGER_TAG_FOUND'));
    assert.ok(tagged.blockers.includes('VERIFY_HEXTOM_RULES_AND_QUEUED_RUNS'));
    assert.equal(tagged.hextom.ownerObserved.skuTaskTag, 'adjust');
    assert.equal(tagged.approvalDigest, null);
    assert.deepEqual(result.proposedRequest.json, { batch: 6139, colors: plan.catalogColors.map(color => color.id) });
    assert.equal(result.requestDigest, mockupifyRequestDigest(result.proposedRequest));
    assert.equal(result.approvalDigest, null);
    assert.equal(result.catalog.finalRetailPricesVerified, false);
    const checked = assessElectricianExport(uploaded, now, 30, remote, true, {
      sourceVerified: true, errors: { source: null, duplicates: null },
      duplicates: { checkedAt: now, coverage: { ...emptyCoverage(), complete: true }, candidateCount: 0, candidates: [] },
    });
    assert.ok(!checked.blockers.includes('FRESH_SHOPIFY_DUPLICATE_AND_SOURCE_CHECK_REQUIRED'));
    assert.ok(checked.blockers.includes('ELECTRICIAN_VARIANT_COUNT_MISMATCH'));
    assert.ok(checked.blockers.includes('ELECTRICIAN_EXPORT_BLOCKED'));
    assert.equal(checked.approvalDigest, null);
    assert.equal(result.shopifyExpectation.initialBehaviorVerified, false);
    const variants = Array.from({ length: 140 }, (_, index) => ({ color: 'Black', size: String(index), price: '19.98' }));
    const evidence = { requestDigest: result.requestDigest, shopId: plan.review.shop.id, templateId: 10679,
      mockupify: { reference: 'Fixture provider record', title: 'American Experience Electrician',
        descriptionHtml: '<p>Recorded fixture description</p>', vendor: 'Tees 4', tags: plan.review.product.tags, status: 'ACTIVE',
        optionNames: ['Color', 'Size'], variants: structuredClone(variants.toReversed()), livePublications: 0, scheduledOrStagedPublications: 0, remainsUnpublishedUntilReview: true },
      hextom: { rulesReference: 'Fixture rules', scheduleReference: 'Fixture schedule', queueReference: 'Fixture queue',
        checkedAt: now, startsAt: now - 1000, endsAt: now + 45 * 60_000, minimumMinutes: 20,
        eligibleForAutomation: false, queuedWorkAffectsPilot: false } };
    const evidenceJournal = structuredClone(uploaded);
    evidenceJournal.plan.review.design.description = 'Recorded fixture description';
    evidenceJournal.plan.review.product.tags = [];
    evidence.mockupify.tags = [];
    const reviewed = reviewElectricianExportEvidence(evidence, evidenceJournal, result.requestDigest, variants, now, 30);
    assert.equal(reviewed.matchesRequirements, true);
    assert.equal(reviewed.independentlyVerified, false);
    evidence.mockupify.variants[0]!.price = '19.99';
    evidence.mockupify.scheduledOrStagedPublications = 1;
    evidence.hextom.queuedWorkAffectsPilot = true;
    assert.deepEqual(reviewElectricianExportEvidence(evidence, evidenceJournal, 'different digest', variants, now, 45).issues,
      ['EXPORT_EVIDENCE_SCOPE_MISMATCH', 'EXPORT_VARIANTS_OR_RETAIL_PRICES_MISMATCH', 'EXPORT_PUBLICATION_EVIDENCE_MISMATCH',
        'EXPORT_HEXTOM_ELIGIBILITY_UNSAFE', 'EXPORT_HEXTOM_INTERVAL_UNVERIFIED']);
    for (const required of ['ELECTRICIAN_EXPORT_BLOCKED', 'FINALIZE_EXPORT_REVIEW', 'EXPORT_MARGIN_REQUIRED',
      'VERIFY_INITIAL_AND_CONTINUED_ZERO_SALES_CHANNEL_PUBLICATIONS', 'SUPPLY_HEXTOM_SAFE_INTERVAL']) {
      assert.ok(result.blockers.includes(required));
    }
    const changed = structuredClone(remote);
    const black = changed.catalog.find(template => template.id === 10679)!.colors.find(color => color.name === 'Black')!;
    black.sizes.pop();
    black.price = '0.00';
    changed.designs.push(changed.designs[0]!);
    assert.ok(assessElectricianExport(uploaded, now, 30, changed).blockers.includes('MOCKUPIFY_TEMPLATE_COLOR_SIZE_OR_BASE_PRICE_CHANGED'));
    assert.ok(assessElectricianExport(uploaded, now, 30, changed).blockers.includes('MOCKUPIFY_BATCH_OR_DESIGN_MISMATCH'));
    assert.throws(() => assessElectricianExport({ ...uploaded, designId: 98 }, now), { code: 'MOCKUPIFY_ELECTRICIAN_EXPORT_PREREQUISITE' });
    const timed = structuredClone(uploaded);
    const twentyMinutesBeforeCutoff = Date.parse('2026-12-02T22:00:00Z');
    timed.plan.review.publicationSafety = { startsAt: now, endsAt: now + 10 * 60 * 60_000, minimumMinutes: 25, evidence: 'Fixture review' };
    assert.ok(assessElectricianExport(timed, twentyMinutesBeforeCutoff, 10, remote).blockers.includes('EXPORT_SAFETY_MARGIN'));
    assert.ok(assessElectricianExport(timed, twentyMinutesBeforeCutoff + 20 * 60_000, 30, remote).blockers.includes('MOCKUPIFY_WINDOW'));
    const duplicate = { ...remote, exports: [{ id: 11, status: 'failed' as const, batch: remote.batches[0]!,
      created: new Date(api.now).toISOString(), images: { total: 0, done: 0 } }] };
    assert.ok(assessElectricianExport(uploaded, now, 30, duplicate).blockers.includes('RECONCILE_EXISTING_EXPORT'));
    const before = store.inspectMockupifyJournal(identity.correlationId);
    const local = await runElectricianExportReadiness({ inspectLive: false }, { TEES4_DATABASE: databasePath }, () => now);
    assert.equal(local.executionAuthorized, false);
    assert.ok(local.blockers.includes('CURRENT_MOCKUPIFY_READBACK_REQUIRED'));
    assert.deepEqual(store.inspectMockupifyJournal(identity.correlationId), before);
    assert.deepEqual(api.posts, []);
    const execute = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'dist/src/cli.js',
      'mockupify-writer-electrician-export-readiness', '--execute'], { encoding: 'utf8', env: { ...process.env, TEES4_DATABASE: databasePath } });
    assert.notEqual(execute.status, 0);
    assert.match(execute.stderr, /CLI_USAGE/);
  } finally { store.close(); }
});

function historicalExportFixture(id: number, templateId: number, productGid: string | null = 'gid://shopify/Product/101') {
  return parseExportDetail({ id, created: '2026-11-24T11:00:00Z', status: 'finished',
    batch: { id: 71, name: 'archive-fixture', designs_count: 1 }, images: { total: 2, done: 2 },
    products: [{ design: { id: 72, title: 'Fixture', design_id: 'archive-design-fixture' },
      product: { id: templateId, title: 'Fixture' }, status: 'created', colors: [20083],
      shopify_product_id: '101', shopify_product_gid: productGid }], errors: [] });
}

test('bounded historical discovery requires a same-template explicit GID and reports incomplete coverage', async () => {
  const older = historicalExportFixture(1, 10679);
  const hold = historicalExportFixture(2, 10679, null);
  const newest = historicalExportFixture(3, 10779);
  const traceable = historicalExportFixture(4, 10679);
  const records = [older, hold, newest, traceable];
  const attempted: number[] = [];
  const scan = await discoverElectricianExportHistory(records, 3, async id => {
    attempted.push(id);
    if (id === 3) throw new WorkerError('MOCKUPIFY_INVALID_RESPONSE', 'Fixture');
    return records.find(record => record.id === id)!;
  }, new AbortController().signal, () => {});
  assert.deepEqual(attempted, [4, 3, 2]);
  assert.equal(scan.uninspected, 1);
  assert.equal(scan.nextOffset, 3);
  assert.equal(scan.allFinishedDetailsChecked, false);
  assert.equal(scan.sameTemplateWithoutGid, 1);
  assert.deepEqual(scan.errors, [{ exportId: 3, code: 'MOCKUPIFY_INVALID_RESPONSE' }]);
  assert.deepEqual(scan.candidates.map(result => [result.exportId, result.shopifyProductGid]), [[4, 'gid://shopify/Product/101']]);
  assert.equal(traceElectricianTemplateExport(hold), null);
  const resumed = await discoverElectricianExportHistory(records, 3, async id => {
    assert.equal(id, older.id);
    return older;
  }, new AbortController().signal, () => {}, scan.nextOffset!);
  assert.equal(resumed.nextOffset, null);
  assert.equal(resumed.allFinishedDetailsChecked, false);
  assert.deepEqual(resumed.candidates.map(result => result.exportId), [older.id]);
  await assert.rejects(discoverElectricianExportHistory([older, older], 2, async () => assert.fail(), new AbortController().signal, () => {}),
    { code: 'MOCKUPIFY_INVENTORY_AMBIGUOUS' });
});

test('history discovery stops after an authentication error without reporting full coverage', async () => {
  const records = [historicalExportFixture(1, 10679), historicalExportFixture(2, 10679)];
  const scan = await discoverElectricianExportHistory(records, 2, async () => {
    throw new WorkerError('MOCKUPIFY_AUTH_FAILED', 'Fixture');
  }, new AbortController().signal, () => {});
  assert.equal(scan.attempted, 1);
  assert.equal(scan.uninspected, 1);
  assert.equal(scan.allFinishedDetailsChecked, false);
  assert.deepEqual(scan.candidates, []);
});

test('historical comparison uses the earliest retained exact-shop reconciliation without modifying SQLite', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const { plan } = await electricianWriterFixture(store, new FakeMockupify());
  plan.mode = 'production';
  plan.correlation.batchName = 'archive-fixture';
  plan.correlation.designReference = 'archive-design-fixture';
  const registration = store.registerMockupifyPlan(plan);
  const trace = traceElectricianTemplateExport(historicalExportFixture(3, 10679))!;
  const current = { id: trace.shopifyProductGid, title: 'Revised title', descriptionHtml: '<p>Revised</p>',
    vendor: 'Fixture', tags: ['adjust'], handle: 'fixture', productType: 'Shirt', status: 'ACTIVE',
    createdAt: trace.exportCreatedAt, updatedAt: trace.exportCreatedAt, publishedAt: null, options: [],
    hasSalesChannelPublication: true, variants: [] } satisfies ProductRead;
  const snapshot = { ...current, title: 'Earlier title', descriptionHtml: '<p>Earlier</p>', hasSalesChannelPublication: false };
  const at = Date.parse(trace.exportCreatedAt) + 3_000;
  const event = { event: 'shopify_reconciliation', at, shop: plan.review.shop,
    verified: [{ gid: current.id, snapshot }] };
  const archived = store.updateMockupifyJournal({ ...registration, batchId: trace.batchId, designId: trace.designId,
    exportId: trace.exportId }, event);
  store.updateMockupifyJournal(archived, { ...event, at: at + 1000, verified: [{ gid: current.id, snapshot: current }] });
  const before = store.inspectMockupifyJournal(plan.correlation.correlationId);
  assert.deepEqual(compareEarliestRecordedExport(store, trace, plan.review.shop, current), {
    source: 'earliest_reconciliation_readback_in_journal', recordedAt: at, snapshot,
    changedFields: ['title', 'descriptionHtml', 'hasSalesChannelPublication'], unavailableFields: [],
  });
  assert.equal(compareEarliestRecordedExport(store, trace, { ...plan.review.shop, id: 'gid://shopify/Shop/1' }, current), null);
  assert.deepEqual(store.inspectMockupifyJournal(plan.correlation.correlationId), before);
});

test('linked history sampling spans older linked exports and reports empty details without inferring an outcome', async () => {
  const inventory = Array.from({ length: 12 }, (_, i) => historicalExportFixture(i + 1, 10679));
  inventory[8]!.batch = null; // ID 9
  inventory[1]!.batch = null; // ID 2
  const readIds: number[] = [];
  const result = await discoverElectricianExportHistory(inventory, 3, async id => {
    readIds.push(id);
    const detail = inventory.find(entry => entry.id === id)!;
    if (id === 10) return { ...detail, products: [] };
    if (id === 5) return { ...detail, products: detail.products.map(row => ({ ...row, shopifyProductGid: null })) };
    return detail;
  }, new AbortController().signal, () => {}, 2, true);
  assert.deepEqual(readIds, [10, 5, 1]);
  assert.deepEqual(result.selectedExportIds, readIds);
  assert.equal(result.remainingWithBatch, 8);
  assert.equal(result.remainingWithoutBatch, 2);
  assert.equal(result.uninspected, 9);
  assert.equal(result.allFinishedDetailsChecked, false);
  assert.equal(result.nextOffset, null);
  assert.equal(result.detailsWithoutProducts, 1);
  assert.deepEqual(result.emptyExamples, [{ exportId: 10, batchId: 71, createdAt: inventory[9]!.created,
    images: { total: 2, done: 2 }, errors: 0 }]);
  assert.deepEqual(result.productRows, { pending: 0, created: 2, failed: 0, explicitGid: 1, numericOnly: 1, noShopifyId: 0 });
  assert.deepEqual(result.candidates.map(trace => trace.exportId), [1]);
});

test('electrician export preflight scans the complete shop for composed-title and design-SKU duplicates', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const { plan } = await electricianWriterFixture(store, new FakeMockupify());
  plan.sourceEvidence = mockupifyDigest([masterInput, [plan.source]]);
  plan.review.design.title = plan.source.title!;
  plan.review.design.extra_title = '';
  await verifyElectricianExportSource(plan, async () => [plan.source]);
  await assert.rejects(verifyElectricianExportSource(plan, async () => [{ ...plan.source, description: 'Changed' }]),
    { code: 'MOCKUPIFY_SOURCE_CHANGED' });
  await assert.rejects(verifyElectricianExportSource(plan, async () => [plan.source, { ...plan.source, sourceRow: 12 }]),
    { code: 'MOCKUPIFY_SOURCE_CHANGED' });
  const product = (id: number, title: string, sku: string): ProductRead => ({
    id: `gid://shopify/Product/${id}`, title, handle: `test-${id}`, vendor: '', status: 'ACTIVE',
    productType: '', tags: [], createdAt: '2026-12-02T18:00:00Z', updatedAt: '2026-12-02T18:00:00Z', publishedAt: null, options: [],
    variants: [{ id: `gid://shopify/ProductVariant/${id}`, sku, selectedOptions: [] }],
  });
  const products = [product(1, 'American Experience Electrician Tee', 'other'),
    product(2, 'Renamed after export', '70279-Black-Small'), product(3, 'Unrelated', '702799-Black-Small')];
  let indexReads = 0;
  const client = {
    async verifyShop() { return { ...plan.review.shop, scopes: ['read_products'], apiVersion: '2026-10' }; },
    async catalog() { indexReads++; return products.map(({ id, updatedAt }) => ({ id, updatedAt })); },
    async product(id: string) { return products.find(item => item.id === id)!; },
  };
  const result = await inspectMockupifyShopifyDuplicates(plan, 70279, client, Date.now, withoutBatchStages);
  assert.equal(indexReads, 2);
  assert.equal(result.coverage.complete, true);
  assert.equal(result.candidateCount, 2);
  assert.ok(result.candidates[0]?.reasons.includes('TITLE_MATCH'));
  assert.ok(result.candidates[1]?.reasons.includes('MOCKUPIFY_SKU_OR_DESIGN_PREFIX'));
});

test('the risk-accepted electrician pilot claims the exact export once and holds all products for owner review', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const api = new FakeMockupify();
  const { plan, identity } = await electricianWriterFixture(store, api);
  const selections = electricianApprovedColors();
  plan.catalogColors = selections.map(({ id, name, approvedPrice: price }, index) => ({
    id, name, price, sizes: ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL'].slice(0, index < 14 ? 8 : 7),
  }));
  plan.correlation.mockupifyColorIds = selections.map(color => color.id);
  plan.source.rawColors = selections.map(color => color.name).join(', ');
  plan.sourceEvidence = mockupifyDigest([masterInput, [plan.source]]);
  plan.review.design.title = electricianPilot.title;
  plan.review.design.search_tags = '';
  plan.review.publicationSafety = null;
  plan.review.product = { title: null, descriptionHtml: null, variants: null, vendor: 'Tees 4', tags: [], status: 'ACTIVE' };
  api.catalog.find(template => template.id === 10679)!.colors = plan.catalogColors;
  const registered = store.registerMockupifyPlan(plan, api.now);
  const acknowledged = (operation: 'create_batch' | 'upload_design', journal: typeof registered) => {
    const preview = previewMockupifyOperation(journal, operation);
    return { state: 'acknowledged' as const, request: preview.request, requestDigest: preview.requestDigest, claimedAt: api.now, designId: null,
      approval: { operation, digest: preview.approvalDigest, by: 'Fixture owner', evidence: 'Fixture prior approval', expiresAt: api.now + 1 } };
  };
  const batch = { ...registered, batchId: 6139, claims: { create_batch: acknowledged('create_batch', registered) } };
  const uploaded = store.updateMockupifyJournal({ ...batch, designId: 70279, claims: {
    ...batch.claims, upload_design: acknowledged('upload_design', batch),
  } }, { event: 'fixture_acknowledged' });
  api.batches.push({ id: 6139, name: identity.batchName, designs_count: 1 });
  api.designs.push({ ...plan.review.design, id: 70279, batch: 6139, batch_name: identity.batchName,
    design_id: identity.designReference, created: new Date(api.now).toISOString() });
  api.designId = 70279;
  const pilot = { marginMinutes: 30, connectionObservedAt: api.now, connectionEvidence: 'Fixture shop connection',
    exclusiveBatchControlEvidence: 'Fixture exclusive control', expectedTags: ['Fixture tag'], observationWindow: {
      startsAt: api.now - 1000, endsAt: api.now + 60 * 60_000, minimumMinutes: 30, evidence: 'Fixture observation',
    } };
  const preview = previewMockupifyOperation(uploaded, 'start_export', pilot);
  assert.equal(preview.requestDigest, electricianExportRequestDigest);
  const approval = { operation: 'start_export' as const, digest: preview.approvalDigest, by: 'Fixture owner',
    evidence: 'Fixture one-time approval', expiresAt: api.now + 30 * 60_000, riskAcceptance: electricianExportRiskAcceptance };
  const writer = api.writer(store);
  const id = identity.correlationId;
  await assert.rejects(writer.dispatch(id, 'start_export', approval), { code: 'MOCKUPIFY_ELECTRICIAN_BATCH_ONLY' });
  await assert.rejects(writer.dispatchElectricianExport(id, pilot, { ...approval, riskAcceptance: '' }), { code: 'MOCKUPIFY_ELECTRICIAN_EXPORT_REVIEW' });
  await assert.rejects(writer.dispatchElectricianExport(id, { ...pilot, expectedTags: [] }, approval), { code: 'MOCKUPIFY_APPROVAL_REQUIRED' });
  api.shopifyCatalog.push({ id: productGid, title: electricianPilot.title, handle: 'fixture', vendor: '', status: 'ACTIVE',
    productType: '', tags: [], createdAt: new Date(api.now).toISOString(), updatedAt: new Date(api.now).toISOString(),
    publishedAt: null, options: [], variants: [{ id: 'gid://shopify/ProductVariant/8', sku: '70279-Black-M', selectedOptions: [] }] });
  await assert.rejects(writer.dispatchElectricianExport(id, pilot, approval), { code: 'SHOPIFY_EXPORT_DUPLICATE_CANDIDATES' });
  assert.equal(store.getMockupifyJournal(id).claims.start_export, undefined);
  assert.deepEqual(api.posts, []);
  api.shopifyCatalog.length = 0;
  const sent = await writer.dispatchElectricianExport(id, pilot, approval);
  assert.equal(sent.claims.start_export?.state, 'acknowledged');
  assert.deepEqual(sent.claims.start_export?.electricianExportPilot, pilot);
  assert.deepEqual(sent.claims.upload_design, uploaded.claims.upload_design);
  assert.deepEqual(api.posts, ['/api/exports/']);
  await assert.rejects(writer.dispatchElectricianExport(id, pilot, approval), { code: 'MOCKUPIFY_ALREADY_CLAIMED' });
  api.finish(plan.correlation.mockupifyColorIds);
  api.shopifyVariants = plan.catalogColors.flatMap(color => color.sizes.map(size => ({ options: { Color: color.name, Size: size }, price: color.price })));
  api.productOverride = { title: electricianPilot.title, descriptionHtml: plan.review.design.description, tags: pilot.expectedTags, vendor: electricianPilot.vendor };
  const result = await writer.reconcile(id);
  assert.equal(result.exportStatus, 'held');
  assert.equal(result.shopifyProductGid, null);
  assert.partialDeepStrictEqual(store.inspectMockupifyJournal(id).history.at(-1), {
    pilotReviewRequired: true, pilotReadbackMatches: true, verified: [{ artwork: { exactExportDesign: true, renderedArtworkBytesVerified: false } }],
  });
  await t.test('previews, dispatches and independently verifies all 140 Electrician SKUs', async () => {
    store.updateMockupifyJournal({ ...result, plan: { ...result.plan, mode: 'production' } }, { event: 'fixture' });
    const { source } = plan;
    const rows = [{ rowNumber: source.sourceRow, productSku: source.productSku, artworkSku: source.artworkSku }];
    const product: ProductRead = {
      id: productGid, title: 'American Experience Electrician Tee', handle: 'fixture', status: 'ACTIVE', vendor: 'Tees 4',
      tags: ['adjust'], productType: 'Tee', publishedAt: null,
      createdAt: new Date(api.now).toISOString(), updatedAt: new Date(api.now).toISOString(),
      options: [{ id: 'fixture-color', name: 'Color', position: 1, values: plan.catalogColors.map(color => color.name) },
        { id: 'fixture-size', name: 'Size', position: 2, values: [...new Set(plan.catalogColors.flatMap(color => color.sizes))] }],
      variants: api.shopifyVariants.map(({ options }, index) => ({
        id: `gid://shopify/ProductVariant/${index + 1}`, sku: `70279-${options.Color}-${options.Size}`,
        selectedOptions: Object.entries(options).map(([name, value]) => ({ name, value })),
      })),
    };
    let published = false;
    const evidence = {
      shopId: plan.review.shop.id,
      shopify: { product: async () => structuredClone(product) },
      readMasterInput: async () => structuredClone(rows),
      readPublicationProduct: async () => ({ ...structuredClone(product), descriptionHtml: '<p>Fixture</p>', hasSalesChannelPublication: published,
        variants: product.variants.map((variant, index) => ({ ...structuredClone(variant), price: api.shopifyVariants[index]!.price })) }),
    };
    const readExport = async () => parseExportDetail(api.exports[0]);
    const target = { productSku: electricianPilot.productSku, productId: productGid, exportId: result.exportId! };
    const previewSkus = () => previewExportSkuReplacement(store, target, evidence, readExport, () => api.now);
    const preview = await previewSkus();
    assert.equal(preview.executionAuthorized, false);
    assert.equal(preview.variantCount, 140);
    assert.ok(preview.request.variables.variants.every(variant => variant.inventoryItem.sku === '7392638536-202'));
    assert.equal(store.listProductBindings().length, 0);
    published = true;
    await assert.rejects(previewSkus(), { code: 'SKU_REPLACEMENT_PUBLICATION_REQUIRED' });
    published = false;
    const original = product.variants[0]!.sku;
    product.variants[0]!.sku = '7392638536-202-Black-XS';
    await assert.rejects(previewSkus(), { code: 'SKU_REPLACEMENT_STAGE_CHANGED' });
    product.variants[0]!.sku = original;
    await assert.rejects(previewExportSkuReplacement(store, { ...target, productId: 'gid://shopify/Product/100' },
      evidence, readExport), { code: 'MOCKUPIFY_PROVENANCE_REQUIRED' });
    const binding = store.createProductBinding(preview.bindingAssignment, 'Fixture operator', product, api.now);
    store.recordProductBindingReview(binding.id, { event: 'approved', by: 'Fixture owner', at: api.now, source: 'Fixture reviewed export' });
    const { plan: skuPlan } = await dryRunSkuReplacement(store, binding.id, evidence, () => api.now, readExport);
    const approval = await approveSkuReplacement(store, binding.id, skuPlan.id, 'Fixture owner', 'Fixture separate SKU approval',
      evidence, () => api.now, true, readExport);
    const writeOptions = { execute: true, bindingId: binding.id, planId: skuPlan.id, approvalSequence: approval.approvalSequence };
    let sent = 0;
    const run = (writeScope: boolean) => executeSkuReplacement(store, writeOptions, {
      ...evidence, readExport, readPause: () => ({ shopId: evidence.shopId, productId: productGid, paused: true,
        verifiedBy: 'Fixture operator', source: 'Fixture Hextom review', verifiedAt: api.now - 1000, holdUntil: api.now + 120_000 }),
    }, {
      verifyShop: async () => ({ id: evidence.shopId, scopes: writeScope ? ['write_products'] : [], installationId: 'gid://shopify/AppInstallation/1' }),
      async updateSkus(request) {
        sent++;
        assert.deepEqual(request, preview.request);
        const variants = request.variables.variants.map(({ id, inventoryItem }) => {
          product.variants.find(variant => variant.id === id)!.sku = inventoryItem.sku;
          return { id, sku: inventoryItem.sku };
        });
        return { requestId: 'fixture-sku', httpStatus: 200, productId: productGid, variants, userErrors: [] };
      },
    }, () => api.now);
    await assert.rejects(run(false), { code: 'SKU_EXECUTION_WRITE_SCOPE_REQUIRED' });
    assert.equal((await run(true)).status, 'AWAITING_HEXTOM');
    await assert.rejects(run(true), { code: 'SKU_EXECUTION_ALREADY_CLAIMED' });
    assert.equal(sent, 1);
    const check = () => verifySkuReplacementHextom(store, skuPlan.id, evidence, readExport);
    assert.equal((await check()).status, 'PENDING_HEXTOM');
    const transform = (index: number) => {
      const variant = product.variants[index]!;
      variant.sku = `${electricianPilot.productSku}-${variant.selectedOptions.map(option => option.value).join('-')}`;
    };
    transform(0);
    assert.equal((await check()).skuProcessingComplete, false);
    product.variants.forEach((_, index) => transform(index));
    assert.equal((await check()).skuProcessingComplete, false);
    product.tags = [];
    assert.equal((await check()).status, 'VERIFIED_COMPLETE');
    published = true;
    await assert.rejects(check(), { code: 'SKU_REPLACEMENT_PUBLICATION_REQUIRED' });
  });
  api.shopifyVariants[0]!.price = '20.00';
  await writer.reconcile(id);
  assert.partialDeepStrictEqual(store.inspectMockupifyJournal(id).history.at(-1), {
    pilotReadbackMatches: false, verified: [{ metadataMatches: false }],
  });
  api.shopifyVariants[0]!.price = '19.98';
  api.productOverride.hasSalesChannelPublication = true;
  assert.equal((await writer.reconcile(id)).publicationObserved, true);
  assert.partialDeepStrictEqual(store.inspectMockupifyJournal(id).history.at(-1), {
    pilotReadbackMatches: false, publicationObserved: true, verified: [{ metadataMatches: true }],
  });
  assert.deepEqual(api.posts, ['/api/exports/']);
});
