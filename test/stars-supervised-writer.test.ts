import assert from 'node:assert/strict';
import test from 'node:test';
import { withoutBatchStages } from '../src/batch-stages.js';
import { inspectMockupifyShopifyDuplicates } from '../src/mockupify-export-preflight.js';
import { mockupifyCorrelation, readApprovedMockupifyConfig } from '../src/mockupify-preparation.js';
import { previewMockupifyOperation } from '../src/mockupify-writer.js';
import { mockupifyDigest, sha256 } from '../src/mockupify-writer-model.js';
import type { MockupifyOperation, StarsProviderObservation, SupervisedMockupifyPlan } from '../src/mockupify-writer-model.js';
import { WorkerError } from '../src/model.js';
import { masterInput } from '../src/sheets.js';
import type { ProductRead } from '../src/shopify-readonly.js';
import { assertStarsObservation, assertStarsPlan, parseStarsObservation, starsAssignment, starsOriginalSha256 } from '../src/stars-supervised.js';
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
  for (const time of ['2026-01-02T21:20:00Z', '2026-07-02T21:20:00Z']) {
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
