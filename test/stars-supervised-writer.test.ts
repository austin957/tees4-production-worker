import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withoutBatchStages } from '../src/batch-stages.js';
import { inspectMockupifyShopifyDuplicates } from '../src/mockupify-export-preflight.js';
import { mockupifyCorrelation, readApprovedMockupifyConfig } from '../src/mockupify-preparation.js';
import { previewMockupifyOperation } from '../src/mockupify-writer.js';
import { mockupifyDigest, sha256 } from '../src/mockupify-writer-model.js';
import type { MockupifyOperation, StarsProviderObservation, SupervisedMockupifyPlan } from '../src/mockupify-writer-model.js';
import { WorkerError } from '../src/model.js';
import { masterInput } from '../src/sheets.js';
import type { ProductRead } from '../src/shopify-readonly.js';
import { assertStarsObservation, assertStarsPlan, parseStarsObservation, starsAssignment, starsOriginalSha256, starsRow15, starsRow15ColorNames } from '../src/stars-supervised.js';
import { Store } from '../src/store.js';
import { FakeMockupify, initialTime, png, productGid, review, shop } from './mockupify-writer-fixture.js';

function fixture(sku = '9412568726-320') {
  const member = starsAssignment(sku);
  const api = new FakeMockupify();
  api.exportTemplate = { id: member.templateId, title: 'Fixture garment' };
  const catalogColors = api.catalog.find(item => item.id === 10779)!.colors;
  api.catalog.find(item => item.id === member.templateId)!.colors = catalogColors;
  api.catalog.find(item => item.id === 10779)!.colors = [];
  const source = { ...api.rows[0]!, sourceRow: member.row, productSku: sku, artworkSku: '9412568726', garment: member.garment,
    rawColors: 'Black, White' };
  api.rows = [source];
  const identity = mockupifyCorrelation(masterInput.spreadsheetId, sku);
  const hash = sha256(png);
  const fingerprint = readApprovedMockupifyConfig().approval.fingerprint;
  const plan: SupervisedMockupifyPlan = { mode: 'simulate', source, sourceEvidence: mockupifyDigest([masterInput, [source]]),
    stars: { phaseCPlanDigest: '1'.repeat(64), artworkApprovalDigest: '2'.repeat(64), exportEvidenceDigest: '3'.repeat(64), variation: 'Adult' },
    correlation: { ...identity, schemaVersion: 1, state: 'dry_run', spreadsheetId: masterInput.spreadsheetId, sourceRow: member.row,
      artworkSku: source.artworkSku, productSku: sku, mockupifyTemplateId: member.templateId, mockupifyColorIds: [11, 12],
      mappingFingerprint: fingerprint, planFingerprint: '4'.repeat(64), preparedArtworkSha256: hash, mockupifyBatchId: null,
      mockupifyDesignId: null, mockupifyExportId: null, shopifyShopGid: null, shopifyProductGid: null },
    artwork: { originalRef: 'drive:original@revision:verified', originalSha256: starsOriginalSha256, preparedSha256: hash },
    catalogColors, colors: catalogColors.map(color => ({ name: color.name, mockupifyColorId: color.id, evidence: 'Synthetic color review' })),
    review: structuredClone(review) };
  const prepare = (store: Store) => {
    const journal = store.getMockupifyJournal(identity.correlationId);
    const observation: StarsProviderObservation = {
      correlationId: identity.correlationId, shopId: shop.id, shopDomain: shop.domain,
      batchId: journal.batchId, designId: journal.designId, observedAt: api.now,
      connectionEvidence: 'Synthetic connected shop evidence', exclusiveBatchControlEvidence: 'Synthetic exclusive control evidence',
      hextom: { verifiedAt: api.now, holdUntil: api.now + 120 * 60_000, evidence: 'Synthetic pause and queue checks',
        verifiedBy: 'Fixture reviewer', paused: true, noPendingWork: true, noInFlightWork: true },
    };
    const approve = (operation: MockupifyOperation) => ({ operation,
      digest: previewMockupifyOperation(journal, operation, undefined, observation).approvalDigest,
      by: 'Fixture owner', evidence: 'Synthetic operation approval', expiresAt: api.now + 5000 });
    const writer = (verifyArtwork: () => Promise<void> = async () => {}) =>
      api.writer(store, 'simulate', 60, undefined, withoutBatchStages, undefined, { observation, verifyArtwork });
    return { journal, observation, approve, writer };
  };
  return { ...identity, plan, api, prepare };
}

test('Stars writer requires exact operation approval, current artwork and new batch/design readbacks', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const { api, plan, correlationId, prepare } = fixture();
  assertStarsPlan(plan);
  store.registerMockupifyPlan(plan);
  let step = prepare(store);
  assert.throws(() => previewMockupifyOperation(step.journal, 'create_batch'), { code: 'STARS_PROVIDER_OBSERVATION_REQUIRED' });
  await assert.rejects(api.writer(store).dispatch(correlationId, 'create_batch', step.approve('create_batch')), { code: 'STARS_PREFLIGHT_REQUIRED' });
  await assert.rejects(step.writer(async () => { throw new WorkerError('ARTWORK_VISUAL_APPROVAL_INVALID', 'Stale fixture receipt'); })
    .dispatch(correlationId, 'create_batch', step.approve('create_batch')), { code: 'ARTWORK_VISUAL_APPROVAL_INVALID' });
  assert.equal(api.posts.length, 0);
  const alteredApproval = step.approve('create_batch');
  step.observation.connectionEvidence = 'Different observation';
  await assert.rejects(step.writer().dispatch(correlationId, 'create_batch', alteredApproval), { code: 'MOCKUPIFY_APPROVAL_REQUIRED' });
  const batch = await step.writer().dispatch(correlationId, 'create_batch', step.approve('create_batch'));
  assert.equal(batch.batchId, 71);
  step = prepare(store);
  const upload = await step.writer().dispatch(correlationId, 'upload_design', step.approve('upload_design'), png);
  assert.equal(upload.designId, 72);

  step = prepare(store);
  api.afterPost = async path => { if (path === '/api/exports/') throw new Error('Lost response'); };
  const uncertain = await step.writer().dispatch(correlationId, 'start_export', step.approve('start_export'));
  assert.equal(uncertain.claims.start_export?.state, 'uncertain');
  step = prepare(store);
  await assert.rejects(step.writer().dispatch(correlationId, 'start_export', step.approve('start_export')), { code: 'MOCKUPIFY_ALREADY_CLAIMED' });
  api.finish();
  const recovered = await step.writer().reconcile(correlationId);
  assert.equal(recovered.shopifyProductGid, productGid);
  assert.equal(recovered.skuHandoff?.assignment.productSku, plan.correlation.productSku);
  assert.deepEqual(api.posts, ['/api/batches/', '/api/designs/', '/api/exports/']);
  api.productOverride.hasSalesChannelPublication = true;
  const published = await step.writer().reconcile(correlationId);
  assert.equal(published.publicationObserved, true);
  assert.equal(published.shopifyProductGid, null);
});

test('Stars observation requires fresh shop, batch, actual Hextom queue evidence and the Central margin', t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const { plan, prepare } = fixture();
  store.registerMockupifyPlan(plan);
  const { journal, observation } = prepare(store);
  assert.throws(() => assertStarsPlan({ ...plan, source: { ...plan.source, sourceRow: 15 } }), { code: 'STARS_ADMISSION_SCOPE' });
  for (const edit of [{ batchId: 20 }, { observedAt: initialTime - 31 * 60_000 }]) {
    assert.throws(() => assertStarsObservation(journal, 'create_batch', { ...observation, ...edit }, initialTime, 60),
      { code: 'STARS_PROVIDER_OBSERVATION_REQUIRED' });
  }
  const { hextom, ...withoutHold } = observation;
  assert.throws(() => assertStarsObservation(journal, 'start_export', withoutHold, initialTime, 60), { code: 'STARS_HEXTOM_HOLD_UNVERIFIED' });
  assert.throws(() => parseStarsObservation({ ...observation, hextom: { ...hextom, noInFlightWork: false } }),
    { code: 'STARS_HEXTOM_HOLD_UNVERIFIED' });
  assert.throws(() => assertStarsObservation(journal, 'start_export', observation, initialTime, 59), { code: 'STARS_EXPORT_MARGIN_REQUIRED' });
  for (const time of ['2026-01-02T21:15:00Z', '2026-07-02T21:15:00Z']) {
    const now = Date.parse(time);
    const current = { ...observation, observedAt: now, hextom: { ...hextom!, verifiedAt: now, holdUntil: now + 120 * 60_000 } };
    assert.throws(() => assertStarsObservation(journal, 'start_export', current, now, 60),
      { code: time.includes('-01-') ? 'EXPORT_SAFETY_MARGIN' : 'MOCKUPIFY_WINDOW' });
  }
});

test('a known sibling suppresses weak catalog signals only for its exact independently compared snapshot', async () => {
  const { plan } = fixture();
  const time = new Date(initialTime).toISOString();
  const product: ProductRead = { id: productGid, title: plan.source.title!, handle: 'fixture', vendor: plan.source.vendor!,
    status: 'ACTIVE', tags: ['9412568726'], createdAt: time, updatedAt: time, publishedAt: null, productType: '',
    options: [], variants: [{ id: 'gid://shopify/ProductVariant/2', sku: '99-Black-M', selectedOptions: [] }] };
  const known = new Map([[product.id, structuredClone(product)]]);
  const reader = {
    verifyShop: async () => ({ ...shop, scopes: ['read_products'], apiVersion: '2026-10' }),
    catalog: async () => [{ id: product.id, updatedAt: product.updatedAt }], product: async () => structuredClone(product),
  };
  const scans = (siblings?: ReadonlyMap<string, ProductRead>) =>
    inspectMockupifyShopifyDuplicates(plan, 72, reader, () => initialTime, withoutBatchStages, siblings);
  assert.equal((await scans()).candidateCount, 1);
  assert.equal((await scans(known)).candidateCount, 0);
  product.variants[0]!.sku = plan.correlation.productSku;
  assert.equal((await scans(known)).candidateCount, 1);
});

test('Stars exports remain serial until the preceding sibling finishes independent readback', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const first = fixture();
  const second = fixture('9412568726-213');
  second.api.nextBatchId = 81;
  second.api.designId = 82;
  store.registerMockupifyPlan(first.plan);
  store.registerMockupifyPlan(second.plan);
  for (const member of [first, second]) {
    for (const operation of ['create_batch', 'upload_design'] as const) {
      const op = member.prepare(store);
      await op.writer().dispatch(member.correlationId, operation, op.approve(operation), operation === 'upload_design' ? png : undefined);
    }
  }
  const one = first.prepare(store);
  await one.writer().dispatch(first.correlationId, 'start_export', one.approve('start_export'));
  const two = second.prepare(store);
  await assert.rejects(two.writer().dispatch(second.correlationId, 'start_export', two.approve('start_export')),
    { code: 'STARS_PRIOR_EXPORT_REVIEW_REQUIRED' });
  assert.equal(store.getMockupifyJournal(second.correlationId).claims.start_export, undefined);
  assert.equal(second.api.posts.includes('/api/exports/'), false);
});

function row15Fixture() {
  const { api, plan, correlationId, prepare } = fixture(starsRow15.productSku);
  const colors = starsRow15ColorNames.map((name, index) => ({
    id: name === 'Royal' ? 20139 : 10_000 + index, name,
    sizes: Array.from({ length: index < 16 ? 8 : 7 }, (_, size) => name === 'Royal' && size === 0 ? 'Small' : `Fixture ${size + 1}`),
    price: '4.25',
  }));
  Object.assign(plan.source, { rawColors: starsRow15ColorNames.join(', '), title: starsRow15.title,
    sheetArtworkName: starsRow15.sheetArtworkName, vendor: starsRow15.vendor });
  Object.assign(plan.review.design, { title: starsRow15.title, vendor: starsRow15.vendor });
  Object.assign(plan.review.shop, { id: starsRow15.shopId, domain: starsRow15.shopDomain });
  plan.review.artworkNameResolution = 'Fixture review links the source name';
  api.shop = { id: starsRow15.shopId, domain: starsRow15.shopDomain };
  api.catalog.find(template => template.id === starsRow15.templateId)!.colors = colors;
  plan.catalogColors = colors;
  plan.colors = colors.map(({ name, id }) => ({ name, mockupifyColorId: id, evidence: 'Fixture reviewed color mapping' }));
  plan.sourceEvidence = mockupifyDigest([masterInput, [plan.source]]);
  plan.artwork.preparedSha256 = starsRow15.pngSha256;
  plan.correlation.preparedArtworkSha256 = starsRow15.pngSha256;
  plan.correlation.namedColors = colors.map(({ name, id: mockupifyColorId }) => ({ name, mockupifyColorId }));
  plan.correlation.mockupifyColorIds = colors.map(color => color.id);
  plan.stars!.namedColorEvidenceDigest = '5'.repeat(64);
  Object.assign(plan.review.product, { title: starsRow15.title, vendor: starsRow15.vendor,
    variants: colors.flatMap(({ name, sizes }) => sizes.map(Size => ({
      options: { Color: name, Size }, price: name === 'Black' ? '19.98' : '19.99',
    }))) });
  api.expectedDesign = plan.review.design;
  return { api, plan, correlationId, prepare };
}

test('Row 15 plan binds the exact named selection, approved PNG, shop, title, vendor and retail price', () => {
  const { plan } = row15Fixture();
  assertStarsPlan(plan);
  const reject = (edit: (candidate: SupervisedMockupifyPlan) => void) => {
    const candidate = structuredClone(plan);
    edit(candidate);
    assert.throws(() => assertStarsPlan(candidate), { code: 'STARS_ADMISSION_SCOPE' });
  };
  reject(candidate => { candidate.colors = [...candidate.colors, { name: 'White', mockupifyColorId: 20000, evidence: 'Extra color' }]; });
  reject(candidate => { candidate.catalogColors.find(color => color.name === 'Royal')!.sizes[0] = 'Unverified Small'; });
  reject(candidate => { candidate.correlation.namedColors![0]!.mockupifyColorId = 5; });
  reject(candidate => { candidate.artwork.preparedSha256 = sha256(png); });
  reject(candidate => { candidate.review.shop.id = shop.id; });
  reject(candidate => { candidate.review.product.title = 'Alternate title'; });
  reject(candidate => { candidate.review.product.variants![0]!.price = 'invalid'; });
  reject(candidate => { delete candidate.stars!.namedColorEvidenceDigest; });
});

test('Row 15 read-only journal preview checks providers and returns the dispatch digest', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'stars-row15-test-'));
  const path = join(directory, 'journal.sqlite');
  const writable = new Store(path);
  const { api, plan, correlationId } = row15Fixture();
  const journal = writable.registerMockupifyPlan(plan);
  const readonly = new Store(path, { existing: true, readOnly: true });
  t.after(() => { readonly.close(); writable.close(); rmSync(directory, { recursive: true }); });
  const observation: StarsProviderObservation = {
    correlationId, shopId: starsRow15.shopId, shopDomain: starsRow15.shopDomain, batchId: null, designId: null,
    observedAt: api.now, connectionEvidence: 'Fixture connected account', exclusiveBatchControlEvidence: 'Fixture isolation',
  };
  const writer = (store: Store) => api.writer(store, 'simulate', 60, undefined, withoutBatchStages, undefined,
    { observation, verifyArtwork: async () => {} });
  const preview = await writer(readonly).reviewStarsOperation(correlationId, 'create_batch');
  assert.deepEqual(preview.request, { operation: 'create_batch', path: '/api/batches/', json: { name: plan.correlation.batchName } });
  assert.equal(preview.approvalDigest, previewMockupifyOperation(journal, 'create_batch', undefined, observation).approvalDigest);
  assert.deepEqual(writable.getMockupifyJournal(correlationId), journal);
  assert.equal(writable.inspectMockupifyJournal(correlationId).history.length, 0);
  assert.equal(api.posts.length, 0);

  api.shop.id = shop.id;
  await assert.rejects(writer(readonly).reviewStarsOperation(correlationId, 'create_batch'), { code: 'SHOPIFY_SHOP_MISMATCH' });
  api.shop.id = starsRow15.shopId;
  api.batches.push({ id: 45, name: plan.correlation.batchName, designs_count: 0 });
  await assert.rejects(writer(readonly).reviewStarsOperation(correlationId, 'create_batch'), { code: 'MOCKUPIFY_RECONCILIATION_REQUIRED' });
  api.batches.pop();

  const approval = { operation: 'create_batch' as const, digest: preview.approvalDigest, by: 'Fixture owner',
    evidence: 'Fixture operation approval', expiresAt: api.now + 60_000 };
  await assert.rejects(writer(readonly).dispatch(correlationId, 'create_batch', approval), { code: 'MOCKUPIFY_DRY_RUN' });
  observation.observedAt -= 1;
  await assert.rejects(writer(writable).dispatch(correlationId, 'create_batch', approval), { code: 'MOCKUPIFY_APPROVAL_REQUIRED' });
  approval.digest = (await writer(readonly).reviewStarsOperation(correlationId, 'create_batch')).approvalDigest;
  const batch = await writer(writable).dispatch(correlationId, 'create_batch', approval);
  observation.batchId = batch.batchId;
  const uploadDigest = previewMockupifyOperation(batch, 'upload_design', undefined, observation).approvalDigest;
  await assert.rejects(writer(writable).dispatch(correlationId, 'upload_design',
    { ...approval, operation: 'upload_design', digest: uploadDigest }, png), { code: 'MOCKUPIFY_PNG_EVIDENCE_MISMATCH' });
  assert.deepEqual(api.posts, ['/api/batches/']);
});

test('Row 15 start_export requires a fresh independent zero-publication observation as well as a Hextom hold', t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const { plan, correlationId } = row15Fixture();
  const journal = store.registerMockupifyPlan(plan);
  const observation: StarsProviderObservation = {
    correlationId, shopId: starsRow15.shopId, shopDomain: starsRow15.shopDomain, batchId: null, designId: null,
    observedAt: initialTime, connectionEvidence: 'Fixture connected account', exclusiveBatchControlEvidence: 'Fixture isolation',
    hextom: { verifiedAt: initialTime, holdUntil: initialTime + 120 * 60_000, evidence: 'Fixture pause and queue evidence',
      verifiedBy: 'Fixture operator', paused: true, noPendingWork: true, noInFlightWork: true },
  };
  const verify = () => assertStarsObservation(journal, 'start_export', observation, initialTime, 60);
  assert.throws(verify, { code: 'STARS_PUBLICATION_EVIDENCE_REQUIRED' });
  observation.publication = { verifiedAt: initialTime - 31 * 60_000, evidence: 'Fixture publication policy',
    livePublications: 0, stagedPublications: 0 };
  assert.throws(verify, { code: 'STARS_PUBLICATION_EVIDENCE_REQUIRED' });
  assert.throws(() => parseStarsObservation({ ...observation, publication: { ...observation.publication, stagedPublications: 1 } }),
    { code: 'STARS_PUBLICATION_EVIDENCE_REQUIRED' });
  observation.publication.verifiedAt = initialTime;
  verify();
});

test('Row 15 admission preview shows the approved scope and expected output with no execution approval', async () => {
  const { previewAdmission } = await import(new URL('../../scripts/stars-supervised-writer.mjs', import.meta.url).href);
  const { plan } = row15Fixture();
  const preview = previewAdmission({ fresh: {
    planDigest: plan.stars!.phaseCPlanDigest, coverage: { complete: true }, writeDeferral: null,
    plan: {
      mockupify: { correlation: plan.correlation }, colors: plan.colors.map((color, index) =>
        ({ ...color, sizes: plan.catalogColors[index]!.sizes })),
      source: plan.source, artwork: { designerAttribution: plan.review.designerAttribution },
      expectedShopify: { variants: plan.review.product.variants },
    },
  } }, starsRow15);
  assert.equal(preview.state, 'AWAITING_OWNER_REVIEW');
  assert.equal(preview.executionAuthorized, false);
  assert.equal(preview.templateId, 10679);
  assert.equal(preview.batch.expectedProductCount, 1);
  assert.equal(preview.batch.id, null);
  assert.equal(preview.artwork.preparedSha256, starsRow15.pngSha256);
  assert.equal(preview.colors.length, 20);
  assert.equal(preview.expectedShopify.title, starsRow15.title);
  assert.equal(preview.expectedShopify.variants.length, 156);
  assert.equal(preview.expectedShopify.retailPrices, null);
  assert.equal(preview.expectedShopify.priceEvidenceRequired, true);
  assert.equal(preview.expectedShopify.stagedPublications, 0);
  assert.equal(preview.approvalDigest, undefined);
});

test('Row 15 reconciles an ambiguous one-product export by exact GID and holds published Shopify output', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const { api, plan, correlationId } = row15Fixture();
  plan.review.publicationSafety = null;
  const journal = store.registerMockupifyPlan(plan);
  const observation: StarsProviderObservation = {
    correlationId, shopId: starsRow15.shopId, shopDomain: starsRow15.shopDomain, batchId: null, designId: null,
    observedAt: api.now, connectionEvidence: 'Fixture connected account', exclusiveBatchControlEvidence: 'Fixture isolation',
    publication: { verifiedAt: api.now, evidence: 'Fixture channel defaults', livePublications: 0, stagedPublications: 0 },
    hextom: { verifiedAt: api.now, holdUntil: api.now + 180 * 60_000, evidence: 'Fixture pause and queue evidence',
      verifiedBy: 'Fixture operator', paused: true, noPendingWork: true, noInFlightWork: true },
  };
  const writer = (margin = 60) => api.writer(store, 'simulate', margin, undefined, withoutBatchStages, undefined,
    { observation, verifyArtwork: async () => {} });
  const approval = (operation: MockupifyOperation, digest: string) => ({
    operation, digest, by: 'Fixture owner', evidence: 'Fixture approval', expiresAt: api.now + 10_000,
  });
  const batchPreview = previewMockupifyOperation(journal, 'create_batch', undefined, observation);
  const batch = await writer().dispatch(correlationId, 'create_batch', approval('create_batch', batchPreview.approvalDigest));
  observation.batchId = batch.batchId;
  const upload = previewMockupifyOperation(batch, 'upload_design', undefined, observation);

  // Seed an acknowledged upload in the fixture. The private approved artwork is kept off the test runner.
  api.batches[1]!.designs_count = 1;
  api.designs.push({ ...plan.review.design, id: api.designId, batch: batch.batchId!,
    batch_name: plan.correlation.batchName, design_id: plan.correlation.designReference, created: new Date(api.now).toISOString() });
  store.updateMockupifyJournal({ ...batch, designId: api.designId,
    claims: { ...batch.claims, upload_design: {
      request: upload.request, requestDigest: upload.requestDigest, approval: approval('upload_design', upload.approvalDigest),
      state: 'acknowledged', claimedAt: api.now, designId: null, starsObservation: { ...observation },
    } } }, { event: 'fixture_acknowledged_upload' });
  observation.designId = api.designId;
  const hold = observation.hextom!;
  delete observation.hextom;
  await assert.rejects(writer().reviewStarsOperation(correlationId, 'start_export'), { code: 'STARS_HEXTOM_HOLD_UNVERIFIED' });
  observation.hextom = hold;
  const preview = await writer().reviewStarsOperation(correlationId, 'start_export');
  assert.deepEqual(preview.request, { operation: 'start_export', path: '/api/exports/',
    json: { batch: batch.batchId, colors: plan.correlation.mockupifyColorIds } });
  const owner = approval('start_export', preview.approvalDigest);
  await assert.rejects(writer(65).dispatch(correlationId, 'start_export', owner), { code: 'MOCKUPIFY_APPROVAL_REQUIRED' });
  api.afterPost = async path => { if (path === '/api/exports/') throw new Error('Fixture lost acknowledgement'); };
  const uncertain = await writer().dispatch(correlationId, 'start_export', owner);
  assert.equal(uncertain.claims.start_export?.state, 'uncertain');
  await assert.rejects(writer().dispatch(correlationId, 'start_export', owner), { code: 'MOCKUPIFY_ALREADY_CLAIMED' });

  api.finish(plan.correlation.mockupifyColorIds);
  api.shopifyVariants = plan.review.product.variants!.map(variant => ({ ...variant, price: '24.50' }));
  api.productOverride = { title: plan.review.product.title!, vendor: plan.review.product.vendor };
  const settled = await writer().reconcile(correlationId);
  assert.equal(settled.shopifyProductGid, productGid);
  assert.equal(settled.exportStatus, 'validated_for_binding_review');
  assert.equal(settled.skuHandoff?.priceReview, 'owner');
  api.productOverride.hasSalesChannelPublication = true;
  const held = await writer().reconcile(correlationId);
  assert.equal(held.publicationObserved, true);
  assert.equal(held.exportStatus, 'held');
  assert.equal(held.shopifyProductGid, null);
  assert.deepEqual(api.posts, ['/api/batches/', '/api/exports/']);
});

test('Row 15 attestation distinguishes unknown retail prices from independently attested values', async () => {
  const { parseProviderAttestation } = await import(new URL('../../scripts/stars-supervised-writer.mjs', import.meta.url).href);
  const { plan } = row15Fixture();
  const input = {
    verifiedBy: 'Fixture operator', verifiedAt: initialTime, ownerRetailReview: true,
    review: structuredClone(plan.review),
    output: { reference: 'Fixture checked account settings', shopId: starsRow15.shopId, templateId: starsRow15.templateId,
      colorIds: plan.correlation.mockupifyColorIds, livePublications: 0, stagedPublications: 0, remainsUnpublishedUntilReview: true },
  };
  input.review.product.variants![0]!.price = null;
  const attested = parseProviderAttestation(input, initialTime, true);
  assert.equal(attested.review.product.variants[0].price, null);
  assert.equal(attested.ownerRetailReview, true);
  assert.throws(() => parseProviderAttestation(input, initialTime), { code: 'PROVIDER_PRICE_POLICY_INVALID' });
  assert.throws(() => parseProviderAttestation({ ...input, verifiedAt: initialTime + 1 }, initialTime, true));
  plan.review.product.variants![0]!.price = null;
  assert.throws(() => assertStarsPlan(plan), { code: 'STARS_ADMISSION_SCOPE' });
  plan.stars!.ownerRetailReview = true;
  assertStarsPlan(plan);
});

test('approved non-Stars row advances one isolated batch through the existing writer and retains exact variant identity', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const { api, plan } = fixture();
  const productSku = 'Fixture-Adult-Shirt';
  const artworkSku = 'Fixture-Shared-Art';
  const identity = mockupifyCorrelation(masterInput.spreadsheetId, productSku);
  Object.assign(plan.source, { sourceRow: 31, productSku, artworkSku });
  Object.assign(plan.correlation, { ...identity, sourceRow: 31, productSku, artworkSku });
  plan.sourceEvidence = mockupifyDigest([masterInput, [plan.source]]);
  plan.review.product.title = plan.source.title;
  const { phaseCPlanDigest, artworkApprovalDigest, exportEvidenceDigest, variation } = plan.stars!;
  delete plan.stars;
  plan.productionRow = { phaseCPlanDigest, artworkApprovalDigest, exportEvidenceDigest, variation, preparationEvidenceDigest: '6'.repeat(64) };
  const id = identity.correlationId;
  store.registerMockupifyPlan(plan);
  for (const operation of ['create_batch', 'upload_design', 'start_export'] as const) {
    const journal = store.getMockupifyJournal(id);
    const observation: StarsProviderObservation = {
      correlationId: id, shopId: shop.id, shopDomain: shop.domain, batchId: journal.batchId, designId: journal.designId,
      observedAt: api.now, connectionEvidence: 'Fixture connected account', exclusiveBatchControlEvidence: 'Fixture isolation',
      publication: { verifiedAt: api.now, evidence: 'Fixture channel defaults', livePublications: 0, stagedPublications: 0 },
      hextom: { verifiedAt: api.now, holdUntil: api.now + 180 * 60_000, evidence: 'Fixture hold', verifiedBy: 'Fixture reviewer',
        paused: true, noPendingWork: true, noInFlightWork: true },
    };
    const writer = api.writer(store, 'simulate', 60, undefined, withoutBatchStages, undefined, { observation, verifyArtwork: async () => {} });
    const candidate = await writer.reviewStarsOperation(id, operation, operation === 'upload_design' ? png : undefined);
    await writer.dispatch(id, operation, { operation, digest: candidate.approvalDigest, by: 'Fixture owner',
      evidence: 'Fixture approval', expiresAt: api.now + 60_000 }, operation === 'upload_design' ? png : undefined);
  }
  api.finish(plan.correlation.mockupifyColorIds);
  api.productOverride.title = plan.review.product.title!;
  const result = await api.writer(store).reconcile(id);
  assert.equal(result.skuHandoff?.assignment.productSku, productSku);
  assert.equal(result.skuHandoff?.assignment.artworkSku, artworkSku);
  assert.equal(result.shopifyProductGid, productGid);
  assert.deepEqual(api.posts, ['/api/batches/', '/api/designs/', '/api/exports/']);
});

test('attestation preparation diagnoses Royal Small without inventing a variant or a current hold', async () => {
  const { checkedRow15Catalog, createRow15Attestation } = await import(
    new URL('../../scripts/prepare-stars-row15-attestation.mjs', import.meta.url).href);
  const { api, plan } = row15Fixture();
  const sample = { catalog: api.catalog, observedAt: initialTime, responses: [] };
  const mappings = plan.colors.map(color => ({ name: color.name, mockupifyColorId: color.mockupifyColorId }));
  const missing = structuredClone(sample);
  const royal = missing.catalog.find(template => template.id === starsRow15.templateId)!.colors.find(color => color.id === 20139)!;
  royal.sizes = royal.sizes.filter(size => size !== 'Small');
  assert.throws(() => checkedRow15Catalog([missing, missing], mappings), (error: unknown) => {
    const blocked = error as { code: string; details: { samples: { variantCount: number; royalSmall: boolean }[] } };
    assert.equal(blocked.code, 'STARS_ROYAL_SMALL_API_DISCREPANCY');
    assert.equal(blocked.details.samples[0]!.variantCount, 155);
    assert.equal(blocked.details.samples[0]!.royalSmall, false);
    return true;
  });
  assert.throws(() => checkedRow15Catalog([sample, missing], mappings), { code: 'STARS_ROYAL_SMALL_API_INCONSISTENT' });
  const changed = structuredClone(sample);
  changed.catalog.find(template => template.id === starsRow15.templateId)!.colors[0]!.sizes[0] = 'Provider drift';
  assert.throws(() => checkedRow15Catalog([sample, changed], mappings), { code: 'STARS_CATALOG_API_INCONSISTENT' });
  const checked = checkedRow15Catalog([sample, sample], mappings);
  assert.equal(checked.diagnostic.samples[0].variantCount, 156);

  const source = { ...plan.source, description: 'Fixture copy' };
  const manifest = { designerAttribution: 'Fixture Artist', expectedShopifyTitle: { value: starsRow15.title, evidence: 'Fixture Column B' } };
  const result = createRow15Attestation({ row: source, manifest, shop: plan.review.shop, checked, verifiedAt: initialTime,
    metadata: { verifiedBy: 'Fixture owner', reference: 'Fixture installed template review', exclusiveBatchControlEvidence: 'Fixture control',
      descriptionHtml: '<p>Fixture copy</p><p>Designed by Fixture Artist</p>', tags: ['adjust'] } });
  assert.equal(result.review.product.variants.length, 156);
  assert.ok(result.review.product.variants.every(({ price }: { price: unknown }) => price === null));
  assert.equal(result.review.publicationSafety, null);
  assert.equal(result.preparation.hextom.freshHoldRecorded, false);
  assert.deepEqual(result.review.product.variants.find(({ options }: { options: Record<string, string> }) =>
    options.Color === 'Royal' && options.Size === 'Small'), { options: { Color: 'Royal', Size: 'Small' }, price: null });
});
