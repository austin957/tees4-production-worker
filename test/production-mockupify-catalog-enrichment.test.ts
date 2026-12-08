import assert from 'node:assert/strict';
import { test } from 'node:test';
import { enrichMockupifyCatalogHandoffs } from '../src/production-mockupify-catalog-enrichment.js';
import type { planMockupifyDispatchHandoffs } from '../src/production-mockupify-dispatch-plan.js';
import type { SupervisedSourceRow } from '../src/mockupify-writer-model.js';
import type { mockupifyReadOnly } from '../src/mockupify-readonly.js';

type Handoff = ReturnType<typeof planMockupifyDispatchHandoffs>;
type Catalog = Awaited<ReturnType<ReturnType<typeof mockupifyReadOnly>['listProducts']>>;

const handoff = { items: [
  { productSku: '123-202', artworkSku: '123', variation: 'Adult', decision: 'MOCKUP_ASSET_READY_FOR_WRITER_INTEGRATION',
    mockup: { path: '/private/123.png', sha256: 'a'.repeat(64), sizeBytes: 100 },
    mockupAssetProof: null, correlation: { correlationId: 'id', batchName: 'batch', designReference: 'design' } },
] } as Handoff;
const source = [{ sourceRow: 2, productSku: '123-202', artworkSku: '123', garment: 'Adult Shirt',
  rawColors: 'Black,White', completion: null }] as SupervisedSourceRow[];
const catalog = [{ id: 10679, title: 'Tee', type: 'Unisex T-Shirt', library: false, colors: [
  { id: 2, name: 'Black', price: '11.00', sizes: ['S', 'M'] },
  { id: 3, name: 'White', price: '12.50', sizes: ['M', 'L'] },
] }] as Catalog;

test('one current Mockupify catalog maps exact garment, colors, sizes and catalog prices', () => {
  const result = enrichMockupifyCatalogHandoffs(handoff, source, catalog);
  assert.equal(result.summary.mapped, 1);
  assert.equal(result.results[0]?.status, 'CATALOG_RESOLVED_AWAITING_RETAIL_AND_PHASE_C');
  assert.equal(result.results[0]?.catalogVariantCount, 4);
  assert.deepEqual(result.results[0]?.colors.map(color => color.mockupifyColorId), [2, 3]);
  assert.deepEqual(result.results[0]?.colors.map(color => color.catalogPrice), ['11.00','12.50']);
  assert.equal(result.executionAuthorized, false);
});

test('numeric supplier codes and missing colors fail closed instead of guessing', () => {
  const numeric = enrichMockupifyCatalogHandoffs(handoff, [{ ...source[0]!, rawColors: '50,00' }], catalog);
  assert.equal(numeric.summary.blocked, 1);
  assert.ok(numeric.results[0]?.blockers.includes('SUPPLIER_COLOR_CODE_MAPPING_REQUIRED'));
  const missing = enrichMockupifyCatalogHandoffs(handoff, [{ ...source[0]!, rawColors: 'Black,Invisible' }], catalog);
  assert.ok(missing.results[0]?.blockers.includes('MOCKUPIFY_COLOR_NOT_UNIQUE_OR_UNAVAILABLE'));
});

test('missing source assignment and modified template are held before any product creation', () => {
  assert.equal(enrichMockupifyCatalogHandoffs(handoff, [], catalog).summary.blocked, 1);
  const altered = structuredClone(catalog);
  altered[0]!.title = 'Something Else';
  const result = enrichMockupifyCatalogHandoffs(handoff, source, altered);
  assert.equal(result.summary.blocked, 1);
  assert.ok(result.results[0]?.blockers.includes('MOCKUPIFY_TEMPLATE_CATALOG_MISMATCH'));
});
