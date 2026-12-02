import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { batchStages } from '../src/batch-stages.js';
import type { BatchStageEvent } from '../src/batch-stages.js';
import { assertFreshElectricianPhaseC } from '../src/electrician-batch-cli.js';
import { electricianMockupifyPilotPreview, inspectElectricianLiveEvidence, inspectElectricianPhaseCPlan, reviewElectricianUploadMetadata } from '../src/electrician-mockupify-pilot.js';
import { mockupifyCorrelation, readApprovedMockupifyConfig } from '../src/mockupify-preparation.js';
import { mockupifyDigest, unclaimedMockupifyJournal } from '../src/mockupify-writer-model.js';
import { emptyCoverage, observeCatalog } from '../src/production-catalog.js';
import { previewMockupifyOperation } from '../src/mockupify-writer.js';
import { masterInput } from '../src/sheets.js';
import { ShopifyReadonlyClient } from '../src/shopify-readonly.js';
import { Store } from '../src/store.js';
import { FakeMockupify, input, png, review } from './mockupify-writer-fixture.js';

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

test('electrician batch-only dispatch requires fresh checks, persists a single claim and recovers without resending', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const api = new FakeMockupify();
  const { plan } = await api.writer(store).prepare(input, review, png);
  const fixture = phaseCFixture();
  const source = fixture.source;
  const identity = mockupifyCorrelation(masterInput.spreadsheetId, source.productSku);
  plan.source = source;
  plan.correlation = { ...plan.correlation, ...identity, productSku: source.productSku, artworkSku: source.artworkSku,
    sourceRow: source.sourceRow, mockupifyTemplateId: preview.template.templateId, mockupifyColorIds: fixture.mockupify.correlation.mockupifyColorIds,
    preparedArtworkSha256: preview.artwork.sha256, planFingerprint: preview.phaseC.acceptedPlanDigest };
  plan.artwork.preparedSha256 = preview.artwork.sha256;
  plan.electricianBatch = { phaseCPlanDigest: preview.phaseC.acceptedPlanDigest, connectionObservedAt: api.now };
  plan.catalogColors = fixture.colors.map(color => ({ id: color.mockupifyColorId, name: color.name, price: color.price, sizes: color.sizes }));
  plan.review.design.vendor = plan.review.product.vendor = source.vendor;
  plan.review.artworkRegistryName = source.sheetArtworkName;
  api.catalog.find(template => template.id === preview.template.templateId)!.colors = plan.catalogColors;
  api.rows = [source];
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
  for (const operation of ['upload_design', 'start_export'] as const) {
    assert.throws(() => previewMockupifyOperation(result, operation), { code: 'MOCKUPIFY_ELECTRICIAN_BATCH_ONLY' });
    await assert.rejects(writer.dispatch(identity.correlationId, operation), { code: 'MOCKUPIFY_ELECTRICIAN_BATCH_ONLY' });
  }
  await assert.rejects(writer.dispatchElectricianBatch(plan, approval), { code: 'MOCKUPIFY_ALREADY_CLAIMED' });
  const recovered = await writer.reconcile(identity.correlationId, { operation: 'create_batch', remoteId: 71, requestDigest: batch.requestDigest,
    by: 'Fixture operator', evidence: 'Fixture verified unique empty batch', dispatcherStoppedEvidence: 'Fixture original process exited' });
  assert.equal(recovered.claims.create_batch?.state, 'recovered');
  assert.equal(recovered.batchId, 71);
  assert.deepEqual(api.posts, ['/api/batches/']);
});
