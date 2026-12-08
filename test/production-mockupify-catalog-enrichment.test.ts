import { parsePilotRetailApproval, verifyCatalogRetailPrices } from '../src/production-retail-price-approval.js';
import { parseVerifiedSupplierColors } from '../src/production-supplier-color-mapping.js';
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

test('supplier-code report deduplicates by template and code without guessing color names', () => {
  const one = { ...handoff, items: [
    ...handoff.items,
    { ...handoff.items[0]!, productSku: '456-202' },
  ] } as Handoff;
  const rows = [
    { ...source[0]!, rawColors: '50,00' },
    { ...source[0]!, productSku: '456-202', sourceRow: 3, rawColors: '50' },
  ];
  const report = enrichMockupifyCatalogHandoffs(one, rows, catalog);
  assert.equal(report.summary.blocked, 2);
  assert.equal(report.supplierColorMappingRequired.length, 2);
  const code50 = report.supplierColorMappingRequired.find(value => value.code === '50');
  assert.deepEqual(code50?.productSkus, ['123-202', '456-202']);
  assert.deepEqual(code50?.choices.map(value => value.name), ['Black', 'White']);
  assert.ok(report.results.every(value => !value.blockers.includes('MOCKUPIFY_COLOR_NOT_UNIQUE_OR_UNAVAILABLE')));
});

test('verified supplier color codes resolve live Mockupify variants with original leading zeroes', () => {
  const verified = parseVerifiedSupplierColors({ schemaVersion: 1, entries: [
    { templateId: 10679, code: '50', mockupifyColorName: 'Black', approvedBy: 'Owner',
      evidence: 'Independently verified supplier style 202 color reference' },
    { templateId: 10679, code: '01', mockupifyColorName: 'White', approvedBy: 'Owner',
      evidence: 'Independently verified supplier style 202 color reference' },
  ] });
  const result = enrichMockupifyCatalogHandoffs(handoff, [
    { ...source[0]!, rawColors: '50,01' },
  ], catalog, verified);
  assert.equal(result.summary.mapped, 1);
  assert.equal(result.results[0]?.catalogVariantCount, 4);
  assert.deepEqual(result.results[0]?.colors.map(color => color.name), ['Black','White']);
  assert.equal(result.supplierColorMappingRequired.length, 0);
});

test('supplier mapping file rejects duplicate, unapproved, or unverified entries', () => {
  const record = { templateId: 10679, code: '50', mockupifyColorName: 'Black',
    approvedBy: 'Owner', evidence: 'Verified against supplier' };
  assert.throws(() => parseVerifiedSupplierColors({ schemaVersion: 1, entries: [
    record, record,
  ] }), { code: 'SUPPLIER_COLOR_MAPPING_DUPLICATE' });
  assert.throws(() => parseVerifiedSupplierColors({ schemaVersion: 1, entries: [
    { ...record, code: '1' },
  ] }), { code: 'SUPPLIER_COLOR_MAPPING_CODE' });
  assert.throws(() => parseVerifiedSupplierColors({ schemaVersion: 1, entries: [
    { ...record, approvedBy: '' },
  ] }));
  const verified = parseVerifiedSupplierColors({ schemaVersion: 1, entries: [
    { ...record, mockupifyColorName: 'Invisible' },
  ] });
  const result = enrichMockupifyCatalogHandoffs(handoff, [
    { ...source[0]!, rawColors: '50' },
  ], catalog, verified);
  assert.equal(result.summary.blocked, 1);
  assert.ok(result.results[0]?.blockers.includes('MOCKUPIFY_COLOR_NOT_UNIQUE_OR_UNAVAILABLE'));
});

test('owner-approved prices are exact, scoped and do not authorize exports', () => {
  const approvals = parsePilotRetailApproval({ schemaVersion: 1,
    approval: { source: 'owner_chat_2026-12-08', scope: 'exact_four_product_skus_only',
      evidence: 'Owner explicitly approved Adult Long Sleeve $21.99, Youth T-Shirt $17.99, Youth Sweatshirt $29.99 and Adult Sweatshirt $33.99 on December 8, 2026. No product export permission.' },
    prices: [
      { productSku: '7216454957-202LS', price: '21.99' },
      { productSku: '2874528761-235', price: '17.99' },
      { productSku: '2874528761-320Y', price: '29.99' },
      { productSku: '7216454957-320', price: '33.99' },
    ] });
  assert.equal(approvals.size, 4);
  assert.equal(verifyCatalogRetailPrices('2874528761-235', [{ catalogPrice: '17.99' }], approvals).status, 'RETAIL_VERIFIED');
  assert.equal(verifyCatalogRetailPrices('2874528761-235', [{ catalogPrice: '17.98' }], approvals).status, 'RETAIL_CATALOG_PRICE_MISMATCH');
  assert.equal(verifyCatalogRetailPrices('7216454957-213', [{ catalogPrice: '17.99' }], approvals).status, 'NO_RETAIL_APPROVAL');
});

test('catalog handoff becomes retail-approved only if every color matches approval', () => {
  const verified = parseVerifiedSupplierColors({ schemaVersion: 1, entries: [
    { templateId: 10679, code: '50', mockupifyColorName: 'Black', approvedBy: 'Owner',
      evidence: 'Supplier style crosswalk verified' },
  ] });
  const approval = new Map([['123-202','11.00']]);
  const ready = enrichMockupifyCatalogHandoffs(handoff, [{ ...source[0]!, rawColors: '50' }], catalog, verified, approval);
  assert.equal(ready.results[0]?.status, 'RETAIL_APPROVED_AWAITING_PHASE_C');
  assert.equal(ready.summary.retailApproved, 1);
  assert.equal(ready.executionAuthorized, false);
  const mismatch = enrichMockupifyCatalogHandoffs(handoff, [{ ...source[0]!, rawColors: '50' }],
    catalog, verified, new Map([['123-202','12.99']]));
  assert.ok(mismatch.results[0]?.blockers.includes('RETAIL_CATALOG_PRICE_MISMATCH'));
  assert.equal(mismatch.summary.retailApproved, 0);
});
