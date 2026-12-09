import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { eligiblePipelineRow, nextPipelineOperation, runPipelineRows } from '../src/production-pipeline.js';
import type { ProductionItem } from '../src/production-discovery.js';
import { pipelineSkuStage } from '../src/production-pipeline-verification.js';
import { handoffSnapshotDigest } from '../src/mockupify-sku-replacement.js';
import type { PostExportSkuHandoff } from '../src/mockupify-writer-model.js';
import type { ProductRead } from '../src/shopify-readonly.js';
import { WorkerError } from '../src/model.js';
import { Store } from '../src/store.js';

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
    ledger.pause();
    assert.throws(() => ledger.guard(lock), { code: 'PIPELINE_PAUSED_OR_LOCK_LOST' });
    ledger.resume('Fixture evidence the old dispatcher stopped');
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

function productFixture(count: number) {
  const assignment = { spreadsheetId: 'fixture', rowNumber: 30, productSku: 'Sheet-H', artworkSku: 'Sheet-K',
    shopId: 'gid://shopify/Shop/1', productId: 'gid://shopify/Product/2' };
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

test('an uncertain remote write stops the pipeline before any further operation', () => {
  type Journal = Parameters<typeof nextPipelineOperation>[0];
  const journal = { claims: {}, exportStatus: 'unobserved' } as Journal;
  assert.equal(nextPipelineOperation(journal), 'create_batch');
  journal.claims.create_batch = { state: 'acknowledged' } as NonNullable<Journal['claims']['create_batch']>;
  assert.equal(nextPipelineOperation(journal), 'upload_design');
  journal.claims.upload_design = { state: 'uncertain' } as NonNullable<Journal['claims']['upload_design']>;
  assert.throws(() => nextPipelineOperation(journal), { code: 'PIPELINE_RECONCILE_REQUIRED' });
});
