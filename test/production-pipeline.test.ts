import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { eligiblePipelineRow, nextPipelineOperation, runPipelineRows } from '../src/production-pipeline.js';
import type { ProductionItem } from '../src/production-discovery.js';
import { christmasKittensPilot, pipelineSkuStage, verifyChristmasKittensHistoricalCompletion,
  verifyPipelineCompletion } from '../src/production-pipeline-verification.js';
import { completionIdentityDigest, handoffSnapshotDigest } from '../src/mockupify-sku-replacement.js';
import { mockupifyCorrelation } from '../src/mockupify-preparation.js';
import { mockupifyDigest, mockupifyRequestDigest } from '../src/mockupify-writer-model.js';
import type { MockupifyPost, PostExportSkuHandoff } from '../src/mockupify-writer-model.js';
import { pendingIntegrationKey } from '../src/pending-integrations.js';
import type { ProductRead } from '../src/shopify-readonly.js';
import { WorkerError } from '../src/model.js';
import { Store } from '../src/store.js';
import { masterInput } from '../src/sheets.js';

const item: ProductionItem = {
  id: 'fixture', productSku: 'Sheet-H', artworkSku: 'Sheet-K', source: { kind: 'live', reference: 'fixture', digest: 'source-v1',
    rowNumbers: [30], columnI: null }, state: 'AWAITING_EXPORT', issues: [], requiredNextAction: 'Fixture',
  exportAssessment: 'NO_MATCH_IN_COMPLETE_SCAN', observations: [], dispatches: [], shopifyVariantIds: [], variants: [],
  bindingId: null, shopifyProductId: null, mockupifyCorrelationId: null, productEvidenceDigest: null, lastVerifiedAt: null,
  lastError: null, operatorApprovalRequired: true,
};

test('pipeline eligibility retains exact physical row and version and excludes completed or ambiguous rows', () => {
  assert.deepEqual(eligiblePipelineRow(item), { productSku: 'Sheet-H', artworkSku: 'Sheet-K', row: 30, sourceDigest: 'source-v1' });
  const source = item.source!;
  for (const candidate of [
    { ...item, source: { ...source, columnI: 'Yes' } },
    { ...item, source: { ...source, rowNumbers: [30, 31] } },
    { ...item, exportAssessment: 'SCAN_INCOMPLETE' as const },
    { ...item, potentialDuplicate: true },
    { ...item, shopifyProductId: 'gid://shopify/Product/991' },
  ]) assert.equal(eligiblePipelineRow(candidate), null);
});

test('pipeline persists row evidence and failures across restarts and has an exclusive fenced lock', async t => {
  const root = mkdtempSync(join(tmpdir(), 'tees4-worker-pipeline-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'worker.sqlite');
  const first = new Store(path);
  const lock = first.productionPipeline.acquire();
  const row = eligiblePipelineRow(item)!;
  const other = { ...row, productSku: 'Sheet-H-2', row: 31 };
  const entries = [row, other].map(row => ({ row, stages: {}, issue: null, at: 0 }));
  await runPipelineRows(first.productionPipeline, lock, entries, async entry => {
    if (entry.row.row === 30) throw new WorkerError('FIXTURE_HELD', 'Fixture error');
    return first.productionPipeline.record(lock, entry.row, { source_verified: 'revision', artwork_ready: 'sha256' }, null, 2);
  }, () => 1);
  first.close();

  const second = new Store(path, { existing: true });
  const ledger = second.productionPipeline;
  try {
    assert.equal(ledger.status().rows[0]!.issue, 'FIXTURE_HELD');
    assert.equal(ledger.status().rows[1]!.stages.artwork_ready, 'sha256');
    assert.throws(() => ledger.acquire(), { code: 'PIPELINE_RUN_ACTIVE' });
    assert.throws(() => ledger.resume(), { code: 'PIPELINE_RUN_ACTIVE' });
    if (process.platform === 'linux' || process.platform === 'win32') {
      assert.throws(() => ledger.resume('Unverified operator assertion'), { code: 'PIPELINE_RUN_ACTIVE' });
    }
    ledger.pause();
    assert.throws(() => ledger.guard(lock), { code: 'PIPELINE_PAUSED_OR_LOCK_LOST' });
    ledger.release(lock);
    ledger.resume();
    const resumed = ledger.acquire();
    ledger.release(lock);
    ledger.guard(resumed);
    assert.equal(ledger.record(resumed, { ...other, row: 32 }, { artwork_ready: 'replacement' }, null, 3).issue, 'PIPELINE_SOURCE_CHANGED');
    assert.equal(ledger.status().rows[1]!.stages.artwork_ready, 'sha256');
    ledger.record(resumed, other, { hextom_verified: 'exact-product' }, null, 4);
    const claim = { at: 5, digest: 'exact-product', owner: 'Fixture owner', evidence: 'Fixture approval' };
    ledger.claimCompletion(resumed, other, claim);
    assert.throws(() => ledger.claimCompletion(resumed, other, claim), { code: 'PIPELINE_COMPLETION_RECONCILE' });
    assert.deepEqual(ledger.status().rows[1]!.completionClaim, claim);
    ledger.release(resumed);
  } finally { second.close(); }
});

function productFixture(count: number, assignment = { spreadsheetId: 'fixture', rowNumber: 30, productSku: 'Sheet-H', artworkSku: 'Sheet-K',
  shopId: 'gid://shopify/Shop/1', productId: 'gid://shopify/Product/2' }) {
  const colors = ['Fixture Navy'];
  const sizes = Array.from({ length: count }, (_, index) => 'Fixture size ' + index);
  const variants = sizes.map((size, index) => ({ variantId: `gid://shopify/ProductVariant/${index + 1}`,
    color: colors[0]!, size, currentSku: `17-${colors[0]}-${size}`, targetSku: assignment.productSku }));
  const handoff: PostExportSkuHandoff = { assignment, variants, exportId: 111, productSnapshotDigest: 'fixture' };
  const product: ProductRead = { id: assignment.productId, title: 'Fixture', vendor: 'Fixture', tags: ['adjust'], status: 'ACTIVE',
    handle: 'fixture', productType: '', createdAt: '2026-01-01', updatedAt: '2026-01-01', publishedAt: null, hasSalesChannelPublication: false,
    options: [{ id: 'gid://shopify/ProductOption/1', position: 1, name: 'Color', values: colors },
      { id: 'gid://shopify/ProductOption/2', position: 2, name: 'Size', values: sizes }],
    variants: variants.map(entry => ({ id: entry.variantId, sku: entry.targetSku, price: '14.00',
      selectedOptions: [{ name: 'Color', value: entry.color }, { name: 'Size', value: entry.size }] })),
  };
  handoff.productSnapshotDigest = handoffSnapshotDigest({ ...product, variants: product.variants.map((variant, index) => ({
    ...variant, sku: variants[index]!.currentSku,
  })) });
  return { product, handoff };
}

for (const count of [1, 14, 140, 156]) {
  test(`pipeline verifies ${count} exact base and final Hextom SKUs and rejects drift and publication`, () => {
    const { product, handoff } = productFixture(count);
    assert.equal(pipelineSkuStage(product, handoff), 'base');
    product.tags = [];
    assert.equal(pipelineSkuStage(product, handoff), 'held');
    for (const [index, variant] of product.variants.entries()) {
      const entry = handoff.variants[index]!;
      variant.sku = `${entry.targetSku}-${entry.color}-${entry.size}`;
    }
    assert.equal(pipelineSkuStage(product, handoff), 'hextom');
    product.hasSalesChannelPublication = true;
    assert.equal(pipelineSkuStage(product, handoff), 'held');
    product.hasSalesChannelPublication = false;
    product.variants[0]!.id = 'gid://shopify/ProductVariant/9999';
    assert.equal(pipelineSkuStage(product, handoff), 'held');
  });
}

test('final Hextom SKUs preserve export metadata and tolerate removal of adjust in the middle of the tag list', () => {
  const { product, handoff } = productFixture(1);
  product.tags = ['adult', 'adjust', 'hoodie'];
  handoff.productSnapshotDigest = handoffSnapshotDigest({ ...product, variants: [
    { ...product.variants[0]!, sku: handoff.variants[0]!.currentSku },
  ] });
  product.tags = ['adult', 'hoodie'];
  const variant = handoff.variants[0]!;
  product.variants[0]!.sku = `${variant.targetSku}-${variant.color}-${variant.size}`;
  assert.equal(pipelineSkuStage(product, handoff), 'hextom');
  assert.equal(pipelineSkuStage({ ...product, tags: ['adult'] }, handoff), 'held');
  assert.equal(pipelineSkuStage({ ...product, vendor: 'Wrong vendor' }, handoff), 'held');
  assert.equal(pipelineSkuStage({ ...product, descriptionHtml: '<p>Changed artwork credit</p>' }, handoff), 'held');
  assert.equal(pipelineSkuStage({ ...product, variants: [{ ...product.variants[0]!, price: '0.01' }] }, handoff), 'held');
});

test('continuous completion verifies exact SKUs after normal price, description and sorting changes', () => {
  const { product, handoff } = productFixture(2);
  const initialDescription = '<p>Original design credit</p>';
  handoff.completionIdentityDigest = completionIdentityDigest(product);
  handoff.completionDescriptionPrefix = { length: initialDescription.length, digest: mockupifyDigest(initialDescription) };
  product.descriptionHtml = initialDescription + '<p>Garment details added during normal processing.</p>';
  product.variants[0]!.price = '18.50';
  assert.equal(pipelineSkuStage(product, handoff), 'held');
  product.tags = [];
  for (const variant of product.variants) {
    const original = handoff.variants.find(entry => entry.variantId === variant.id)!;
    variant.sku = `${original.targetSku}-${original.color}-${original.size}`;
  }
  product.options[1]!.values.reverse();
  product.variants.reverse();
  assert.equal(pipelineSkuStage(product, handoff), 'hextom');
  assert.equal(pipelineSkuStage({ ...product, title: 'Unrelated product' }, handoff), 'held');
  assert.equal(pipelineSkuStage({ ...product, tags: ['unexpected'] }, handoff), 'held');
  assert.equal(pipelineSkuStage({ ...product, descriptionHtml: '<p>Missing credit</p>' }, handoff), 'held');
  product.variants[0]!.sku += '-duplicate';
  assert.equal(pipelineSkuStage(product, handoff), 'held');
});

test('owner price corrections preserve Row 15 handoff identity while other changes remain digest-bound', () => {
  const { product } = productFixture(1);
  const digest = handoffSnapshotDigest(product, 'owner');
  const strict = handoffSnapshotDigest(product);
  product.variants[0]!.price = '15.00';
  assert.equal(handoffSnapshotDigest(product, 'owner'), digest);
  assert.notEqual(handoffSnapshotDigest(product), strict);
  product.variants[0]!.sku = 'Unexpected SKU';
  assert.notEqual(handoffSnapshotDigest(product, 'owner'), digest);
});

function historicalPilotFixture() {
  const { productSku, productGid, exportId } = christmasKittensPilot;
  const identity = mockupifyCorrelation(masterInput.spreadsheetId, productSku);
  const shopId = 'gid://shopify/Shop/76973965603';
  const assignment = { spreadsheetId: masterInput.spreadsheetId, rowNumber: 192, productSku,
    artworkSku: '7216454957', shopId, productId: productGid };
  const { product, handoff } = productFixture(18, assignment);
  handoff.exportId = exportId;
  product.tags = [];
  for (const [index, variant] of product.variants.entries()) {
    const row = handoff.variants[index]!;
    variant.sku = `${row.targetSku}-${row.color}-${row.size}`;
  }
  handoff.variants.sort((a, b) => a.variantId.localeCompare(b.variantId));
  const start = Date.parse('2026-01-02T00:00:00Z');
  const batchId = 6156;
  const designId = 70333;
  const templateId = 10681;
  const colorIds = [17];
  const source = { sourceRow: 192, productSku, artworkSku: assignment.artworkSku, completion: null, garment: 'Adult Sweatshirt' };
  const receipt = { key: pendingIntegrationKey(assignment), firstVerifiedAt: start + 4000, backlogVerifiedAt: start + 5000,
    verificationDigest: mockupifyDigest({ assignment, exportId, snapshot: handoffSnapshotDigest(product) }) };
  product.publishedAt = new Date(start + 6000).toISOString();
  product.hasSalesChannelPublication = true;
  const claim = (request: MockupifyPost) => ({ request, requestDigest: mockupifyRequestDigest(request),
    state: 'acknowledged', claimedAt: start });
  const journal = { revision: 1, exportId, batchId, designId, skuHandoff: handoff, trackedCompletion: receipt,
    exportTerminal: true, exportStatus: 'validated_for_binding_review', shopifyProductGid: productGid, observedProductGids: [productGid],
    registrationState: 'finalized', phaseCOperationReview: {}, claims: {
      create_batch: claim({ operation: 'create_batch', path: '/api/batches/', json: { name: identity.batchName } }),
      upload_design: claim({ operation: 'upload_design', path: '/api/designs/',
        fields: { batch: batchId, design_id: identity.designReference }, file: {} } as MockupifyPost),
      start_export: { ...claim({ operation: 'start_export', path: '/api/exports/', json: { batch: batchId, colors: colorIds } }), designId },
    }, plan: { mode: 'production', source, sourceEvidence: mockupifyDigest([masterInput, [source]]),
      correlation: { ...identity, ...assignment, sourceRow: 192, mockupifyColorIds: colorIds, mockupifyTemplateId: templateId },
      review: { shop: { id: shopId, domain: '64c645.myshopify.com' }, product: {} } } };
  const detail = { id: exportId, status: 'finished', errors: [], created: new Date(start + 1000).toISOString(),
    batch: { id: batchId, name: identity.batchName }, products: [{ status: 'created', shopifyProductGid: productGid,
      design: { id: designId, designReference: identity.designReference }, product: { id: templateId }, colorIds }] };
  const history = [{ event: 'mockupify_export_read', detail }, { event: 'pending_integrations_readback', ...receipt,
    sourceRow: 192, artworkSku: assignment.artworkSku, productSku, productGid }];
  const dispatch = { id: 'fixture-dispatch', planId: 'fixture-plan', approvalSequence: 1, claimedAt: start + 2000 };
  const variants = handoff.variants.map(variant => ({ variantId: variant.variantId, status: 'AT_TARGET', observedSku: productSku }));
  const store = { inspectMockupifyJournal: () => ({ journal, history }), getMockupifyJournal: () => journal,
    assertPostExportSkuAssignment() {}, shopifySkuJournal: { dispatchForProduct: () => dispatch, inspect: () => ({
      plan: { ...assignment, provenance: { ...identity, batchId, designId, exportId }, variants: handoff.variants },
      approvals: [{ sequence: 1, forLive: true, approvedAt: start + 1000, expiresAt: start + 3000 }], events: [
        { event: 'claimed', at: dispatch.claimedAt, dispatchId: dispatch.id, approvalSequence: 1, live: {} },
        { event: 'readback', at: start + 3000, dispatchId: dispatch.id, status: 'AWAITING_HEXTOM', hextomPauseVerified: true, variants },
      ],
    }) } } as unknown as Store;
  const evidence = { shopId, readSource: async () => [source], readExport: async () => detail,
    readPublicationProduct: async () => product } as unknown as Parameters<typeof verifyPipelineCompletion>[2];
  return { product, variants, history, receipt, identity, run: () => verifyChristmasKittensHistoricalCompletion(store, evidence, start + 7000),
    strict: () => verifyPipelineCompletion(store, identity.correlationId, evidence) };
}

test('historical pilot admits exact independently read Hextom output against a pre-publication journal receipt', async () => {
  const f = historicalPilotFixture();
  await assert.rejects(f.strict(), { code: 'SKU_REPLACEMENT_PUBLICATION_REQUIRED' });
  assert.partialDeepStrictEqual(await f.run(), { executionAuthorized: false, status: 'VERIFIED_HISTORICAL_COMPLETION',
    correlationId: f.identity.correlationId, verifiedVariants: 18, verifiedUnpublishedAt: f.receipt.firstVerifiedAt });
});

test('historical pilot rejects a completion field without its original event and publication preceding verification', async () => {
  const f = historicalPilotFixture();
  f.product.publishedAt = new Date(f.receipt.firstVerifiedAt - 1000).toISOString();
  await assert.rejects(f.run(), { code: 'PHASE_C_PILOT_HISTORY_REQUIRED' });
  f.product.publishedAt = null;
  f.history.pop();
  await assert.rejects(f.run(), { code: 'PHASE_C_PILOT_HISTORY_REQUIRED' });
});

test('historical pilot rejects mismatched Shopify identity', async () => {
  const f = historicalPilotFixture();
  f.product.id = 'gid://shopify/Product/100';
  await assert.rejects(f.run(), { code: 'PHASE_C_PILOT_HISTORY_REQUIRED' });
});

test('historical pilot rejects incomplete base and final SKU readbacks', async () => {
  const base = historicalPilotFixture();
  base.variants.pop();
  await assert.rejects(base.run(), { code: 'PHASE_C_PILOT_HISTORY_REQUIRED' });
  const final = historicalPilotFixture();
  final.product.variants.pop();
  await assert.rejects(final.run(), { code: 'PHASE_C_PILOT_HISTORY_REQUIRED' });
});

test('an uncertain remote write stops the pipeline before any further operation', () => {
  type Journal = Parameters<typeof nextPipelineOperation>[0];
  const journal = { claims: {}, exportStatus: 'unobserved' } as Journal;
  assert.equal(nextPipelineOperation(journal), 'create_batch');
  journal.claims.create_batch = { state: 'acknowledged' } as NonNullable<Journal['claims']['create_batch']>;
  assert.equal(nextPipelineOperation(journal), 'upload_design');
  journal.claims.upload_design = { state: 'uncertain' } as NonNullable<Journal['claims']['upload_design']>;
  assert.throws(() => nextPipelineOperation(journal), { code: 'PIPELINE_RECONCILE_REQUIRED' });
});
