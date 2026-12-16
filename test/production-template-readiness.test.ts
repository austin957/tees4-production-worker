import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import test from 'node:test';
import { WorkerError } from '../src/model.js';
import { readApprovedMockupifyConfig } from '../src/mockupify-preparation.js';
import { mockupifyDigest } from '../src/mockupify-writer-model.js';
import { admissionTemplate, parseAdmissionPolicy, reviewedTemplateMetadata, standingRowAdmission } from '../src/production-admission-policy.js';
import { parseVerifiedSupplierColors } from '../src/production-supplier-color-mapping.js';
import { assertScheduledTemplateSet, reviewTemplateReadiness } from '../src/production-template-readiness.js';
import { masterInput } from '../src/sheets.js';

const now = Date.parse('2026-12-10T18:00:00Z');
const mapping = readApprovedMockupifyConfig().config.mappings.filter(item => item.templateId !== 10779);
const retail = new Map([
  [10679, '19.99'], [10681, '33.99'], [10684, '18.99'], [10683, '21.99'], [10680, '17.99'], [10682, '29.99'],
]);
const catalog = mapping.map(entry => ({ id: entry.templateId, title: entry.templateTitle, type: entry.templateType,
  library: false, colors: [{ id: 5000 + entry.templateId, name: 'Fixture White', price: retail.get(entry.templateId)!, sizes: ['M'] }] }));
const rules = mapping.map(entry => ({ id: entry.templateId, garment: entry.garment, price: retail.get(entry.templateId)!,
  metadataEvidence: resolve(`fixture-template-${entry.templateId}.json`),
  metadataDigest: mockupifyDigest({ id: entry.templateId, title: entry.templateTitle, type: entry.templateType, description: '', tags: ['adjust'] }) }));
const raw = { schemaVersion: 3, creationMode: 'owner-authorized-window-v1', enabled: true, owner: 'Fixture owner',
  evidence: 'Fixture standing approval', shopId: 'gid://shopify/Shop/1', shopDomain: 'fixture.myshopify.com',
  spreadsheetId: masterInput.spreadsheetId, observation: resolve('fixture.json'), approvedAt: now - 60_000, templates: rules };
const mappings = (omit?: number) => parseVerifiedSupplierColors({ schemaVersion: 1,
  entries: mapping.filter(item => item.templateId !== omit).map(item => ({ templateId: item.templateId,
    code: '00', mockupifyColorName: 'Fixture White', approvedBy: 'Fixture owner', evidence: 'Fixture color crosswalk' })) });
const dependencies: Parameters<typeof reviewTemplateReadiness>[2] = {
  read: async () => ({ catalog, templateFields: { fields: ['description', 'tags'], description: '', tags: ['adjust'] } }),
  verifyMetadata: async (live, rule) => {
    if (reviewedTemplateMetadata(live, rule.id).digest !== rule.metadataDigest) throw new WorkerError('PHASE_C_TEMPLATE_METADATA_CHANGED', 'Fixture digest mismatch');
  },
};

test('read-only readiness checks the exact six standing garment pairs and channel authorization remains separate', async () => {
  const policy = parseAdmissionPolicy(raw, now);
  assert.doesNotThrow(() => assertScheduledTemplateSet(policy));
  const wrongRetail = parseAdmissionPolicy({ ...raw, templates: rules.map(rule =>
    rule.id === 10681 ? { ...rule, price: '9.99' } : rule) }, now);
  assert.throws(() => assertScheduledTemplateSet(wrongRetail), { code: 'PHASE_C_SCHEDULED_RETAIL_MISMATCH' });
  const report = await reviewTemplateReadiness(policy, mappings(), dependencies);
  assert.equal(report.ready, true);
  assert.equal(report.executionAuthorized, false);
  assert.deepEqual(report.templates.map(row => [row.templateId, row.style]),
    [[10679, '202'], [10681, '320'], [10684, '213'], [10683, '202LS'], [10680, '235'], [10682, '320Y']]);
  assert.ok(report.templates.every(item => 'supplierColors' in item && Array.isArray(item.supplierColors) && item.supplierColors[0]?.code === '00'));
  for (const entry of report.templates) {
    const source = { sourceRow: 15, artworkSku: 'fixture-artwork', productSku: `fixture-artwork-${entry.style}`, garment: entry.garment,
      completion: null, title: 'Fixture design', vendor: 'Fixture vendor', description: 'Fixture description', sheetArtworkName: 'Fixture artwork',
      rawColors: '00', tags: null };
    assert.equal(admissionTemplate(policy, source)?.id, entry.templateId);
    assert.equal(standingRowAdmission(policy, { ...source, productSku: `${source.artworkSku}-999` }).issue, 'PHASE_C_GARMENT_SKU_MISMATCH');
    assert.equal(standingRowAdmission(policy, { ...source, garment: 'Adult Tank Top' }).issue, 'PHASE_C_UNSUPPORTED_GARMENT');
    assert.equal(standingRowAdmission(policy, { ...source, productSku: '9412568726-202', sourceRow: 200 }).issue, 'PHASE_C_PROTECTED_SOURCE_ROW');
  }
});

test('readiness reports missing rules, missing color evidence, metadata drift and authentication failures without filling gaps', async () => {
  const policy = parseAdmissionPolicy({ ...raw, templates: rules.filter(rule => rule.id !== 10684).map(rule =>
    rule.id === 10683 ? { ...rule, metadataDigest: 'a'.repeat(64) } : rule) }, now);
  assert.throws(() => assertScheduledTemplateSet(policy), { code: 'PHASE_C_SIX_TEMPLATE_POLICY_REQUIRED' });
  const report = await reviewTemplateReadiness(policy, mappings(10680), { ...dependencies,
    read: async id => {
      if (id === 10682) throw new WorkerError('MOCKUPIFY_AUTH_FAILED', 'Fixture denied');
      return dependencies.read(id);
    },
  });
  assert.equal(report.ready, false);
  const issues = (id: number) => report.templates.find(row => row.templateId === id)?.blockers;
  assert.ok(issues(10684)?.includes('PHASE_C_TEMPLATE_RULE_REQUIRED'));
  assert.ok(issues(10680)?.includes('PHASE_C_VERIFIED_SUPPLIER_COLOR_REQUIRED'));
  assert.ok(issues(10683)?.includes('PHASE_C_TEMPLATE_METADATA_CHANGED'));
  assert.ok(issues(10682)?.includes('MOCKUPIFY_AUTH_FAILED'));
});
