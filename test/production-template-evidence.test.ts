import { mockupifyDigest } from '../src/mockupify-writer-model.js';
import { hoodiePlacement, matchesStandingTemplate } from '../src/production-template-evidence.js';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parseAdmissionPolicy } from '../src/production-admission-policy.js';
import { MockupifyReadFailure } from '../src/mockupify-readonly.js';
import { isSkippableAdmissionIssue } from '../src/production-mockupify-authorized-cycle.js';
import { WorkerError } from '../src/model.js';
import { classifyReferenceFailure, assertTemplateEvidenceGrant, readTemplateEvidence, templateCatalogDigest, templateSupplierMappingsDigest, verifyTemplateCatalog, verifyTemplateSupplierEvidence } from '../src/production-template-evidence.js';
import { masterInput } from '../src/sheets.js';
import { readApprovedMockupifyConfig } from '../src/mockupify-preparation.js';
import { parseVerifiedSupplierColors } from '../src/production-supplier-color-mapping.js';

const now = Date.parse('2026-01-01T00:10:00Z');
const shopId = 'gid://shopify/Shop/100';
const shopDomain = 'fictional.myshopify.com';
const template = { id: 10681, title: 'Hoodie', type: 'Unisex Hoodie', library: false,
  colors: [{ id: 343, name: 'Fixture', price: '33.99', sizes: ['S', 'M'] }] };
const omitted = { catalog: [template], templateFields: { fields: ['id', 'title', 'type', 'colors', 'library'], description: null, tags: null } };

test('reusable template evidence pins catalog and grant while rejecting explicit provider contradictions', t => {
  const root = mkdtempSync(join(tmpdir(), 'tees4-template-evidence-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'template.json');
  const input = {
    schemaVersion: 1, shopId, shopDomain, templateId: template.id, garment: 'Adult Sweatshirt',
    title: template.title, type: template.type, description: '', tags: ['hoodie', 'adjust'], catalogDigest: templateCatalogDigest(template),
    titleProjection: 'design_title_then_template_title', grantApprovedAt: now - 300,
    dashboard: { observedAt: now - 200, reference: 'Fixture dashboard evidence' },
    review: { by: 'Fixture reviewer', evidence: 'Fixture owner approval', reviewedAt: now - 100, expiresAt: now + 1_000 },
    reference: { productSku: 'fixture-320', productGid: 'gid://shopify/Product/24', batchId: 31, designId: 32, exportId: 33 },
  };
  const read = (value: unknown = input) => {
    writeFileSync(path, JSON.stringify(value));
    return readTemplateEvidence(path, now);
  };
  const evidence = read();
  assert.equal(read({ ...input, tags: [...input.tags].reverse() }).digest, evidence.digest);
  assert.throws(() => read({ ...input, tags: ['adjust', 'adjust'] }), { code: 'PHASE_C_TEMPLATE_EVIDENCE_INVALID' });
  assert.throws(() => read({ ...input, review: { ...input.review, expiresAt: now } }));
  assert.throws(() => read({ ...input, dashboard: { ...input.dashboard, reference: '' } }));
  assert.throws(() => read({ ...input, dashboard: { ...input.dashboard, observedAt: input.grantApprovedAt - 1 } }));

  const rule = { id: template.id, garment: input.garment, price: '33.99', metadataDigest: evidence.digest, metadataEvidence: path };
  const rawPolicy = { schemaVersion: 2, enabled: true, owner: 'Fixture owner', evidence: 'Fixture grant', shopId, shopDomain,
    spreadsheetId: masterInput.spreadsheetId, approvedAt: input.grantApprovedAt, expiresAt: now + 2_000,
    observation: join(root, 'observation.json'), maxProducts: 1, templates: [rule] };
  const policy = parseAdmissionPolicy(rawPolicy, now);
  assert.doesNotThrow(() => assertTemplateEvidenceGrant(evidence, policy, policy.templates[0]!));
  assert.throws(() => assertTemplateEvidenceGrant(evidence, { ...policy, shopId: 'gid://shopify/Shop/999' }, rule),
    { code: 'PHASE_C_TEMPLATE_EVIDENCE_INVALID' });
  const renewed = parseAdmissionPolicy({ ...rawPolicy, approvedAt: now - 50, expiresAt: now + 3_000,
    templates: [{ ...rule, metadataDigest: 'a'.repeat(64) }] }, now);
  assert.equal(renewed.digest, policy.digest);
  assert.throws(() => assertTemplateEvidenceGrant(evidence, renewed, renewed.templates[0]!),
    { code: 'PHASE_C_TEMPLATE_EVIDENCE_INVALID' });
  const later = now + 86_400_000;
  const { maxProducts: _quota, expiresAt: _expiry, ...originalGrant } = rawPolicy;
  const standing = parseAdmissionPolicy({ ...originalGrant, schemaVersion: 3,
    approvedAt: later, creationMode: 'owner-authorized-window-v1' }, later);
  assert.equal(standing.expiresAt, Number.MAX_SAFE_INTEGER);
  read();
  assert.throws(() => readTemplateEvidence(path, later));
  // A fixture grant cannot stand in for the reviewed 10681 baseline.
  assert.throws(() => readTemplateEvidence(path, later, standing.creationWindow),
    { code: 'PHASE_C_TEMPLATE_REVIEW_EXPIRED' });
  assert.throws(() => assertTemplateEvidenceGrant(evidence, standing, rule),
    { code: 'PHASE_C_TEMPLATE_EVIDENCE_INVALID' });
  assert.throws(() => assertTemplateEvidenceGrant(evidence, standing, { ...rule, metadataDigest: 'a'.repeat(64) }),
    { code: 'PHASE_C_TEMPLATE_EVIDENCE_INVALID' });
  assert.doesNotThrow(() => verifyTemplateCatalog(evidence, omitted));
  assert.doesNotThrow(() => verifyTemplateCatalog(evidence, { ...omitted,
    templateFields: { fields: ['description', 'tags'], description: '', tags: ['adjust', 'hoodie'] } }));
  for (const fields of [
    { fields: ['description'], description: null, tags: null },
    { fields: ['description'], description: 'Contradiction', tags: null },
    { fields: ['tags'], description: null, tags: null },
    { fields: ['tags'], description: null, tags: ['adjust', 'different'] },
  ]) {
    assert.throws(() => verifyTemplateCatalog(evidence, { ...omitted, templateFields: fields }),
      { code: 'PHASE_C_TEMPLATE_EVIDENCE_INVALID' });
  }
  const changed = { ...template, colors: [{ ...template.colors[0]!, price: '35.99' }] };
  for (const catalog of [[], [template, template], [{ ...template, title: 'Changed' }], [changed]]) {
    assert.throws(() => verifyTemplateCatalog(evidence, { ...omitted, catalog }), { code: 'PHASE_C_TEMPLATE_EVIDENCE_INVALID' });
  }
});

test('dashboard-only standing approval pins the five templates without needing an export reference', t => {
  const root = mkdtempSync(join(tmpdir(), 'tees4-dashboard-evidence-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'template.json');
  const approved = readApprovedMockupifyConfig().config.mappings.filter(entry => [10679, 10684, 10683, 10680, 10682].includes(entry.templateId));
  assert.equal(approved.length, 5);
  for (const mapping of approved) {
    const id = mapping.templateId;
    const liveTemplate = { ...template, id, title: mapping.templateTitle, type: mapping.templateType };
    const live = { ...omitted, catalog: [liveTemplate] };
    const colors = parseVerifiedSupplierColors({ schemaVersion: 1,
      entries: [{ templateId: id, code: '00', mockupifyColorName: 'Fixture', approvedBy: 'Fixture owner', evidence: 'Fixture crosswalk' }] });
    const input = { schemaVersion: 2, shopId, shopDomain, templateId: id, garment: mapping.garment,
      title: mapping.templateTitle, type: mapping.templateType, description: '', tags: ['fixture', 'adjust'],
      titleProjection: 'design_title_then_template_title', catalogDigest: templateCatalogDigest(liveTemplate), retailPrice: '33.99',
      supplierColorMappingsDigest: templateSupplierMappingsDigest(id, colors),
      dashboard: { observedAt: now - 400, verifiedBy: 'Fixture verifier', reference: 'Fixture dashboard record', livePublications: 0, stagedPublications: 0 },
      review: { by: 'Fixture owner', reviewedAt: now - 300, evidence: 'Fixture owner approval', expiresAt: now + 400 } };
    const read = (value: unknown = input, at = now) => {
      writeFileSync(path, JSON.stringify(value));
      return readTemplateEvidence(path, at, true);
    };
    const evidence = read();
    assert.equal(evidence.schemaVersion, 2);
    assert.equal('reference' in evidence, false);
    const rule = { id, garment: mapping.garment, price: '33.99', metadataDigest: evidence.digest, metadataEvidence: path };
    const policy = parseAdmissionPolicy({ schemaVersion: 3, enabled: true, creationMode: 'owner-authorized-window-v1', owner: 'Fixture owner',
      evidence: 'Fixture grant', shopId, shopDomain, spreadsheetId: masterInput.spreadsheetId, approvedAt: now - 200,
      observation: join(root, 'shop.json'), templates: [rule] }, now);
    assert.doesNotThrow(() => assertTemplateEvidenceGrant(evidence, policy, rule));
    assert.doesNotThrow(() => verifyTemplateCatalog(evidence, live));
    assert.doesNotThrow(() => verifyTemplateSupplierEvidence(evidence, colors));
    assert.throws(() => verifyTemplateSupplierEvidence(evidence, new Map()), { code: 'PHASE_C_TEMPLATE_EVIDENCE_INVALID' });
    assert.throws(() => verifyTemplateCatalog(evidence, { ...live, templateFields: { fields: ['tags'], description: null, tags: ['adjust'] } }),
      { code: 'PHASE_C_TEMPLATE_EVIDENCE_INVALID' });
    assert.throws(() => verifyTemplateCatalog(evidence, { ...live, catalog: [{ ...liveTemplate, colors: [{ ...template.colors[0]!, sizes: ['S'] }] }] }),
      { code: 'PHASE_C_TEMPLATE_EVIDENCE_INVALID' });
    assert.throws(() => assertTemplateEvidenceGrant(evidence, policy, { ...rule, price: '31.99' }), { code: 'PHASE_C_TEMPLATE_EVIDENCE_INVALID' });
    assert.throws(() => assertTemplateEvidenceGrant(evidence, { ...policy, owner: 'Someone else' }, rule), { code: 'PHASE_C_TEMPLATE_EVIDENCE_INVALID' });
    assert.throws(() => read(input, input.review.expiresAt), { code: 'PHASE_C_TEMPLATE_REVIEW_EXPIRED' });
    assert.throws(() => read({ ...input, dashboard: { ...input.dashboard, stagedPublications: 1 } }));
    assert.throws(() => read({ ...input, dashboard: { ...input.dashboard, verifiedBy: '' } }));
    assert.throws(() => read({ ...input, templateId: 10681 }));
  }
});

test('only the pinned 10681 missing detail becomes a row hold', () => {
  const ref = { exportId: 20216, batchId: 6156, designId: 70333, productSku: '7216454957-320',
    productGid: 'gid://shopify/Product/10504471642403' };
  const failure = (status: number, path: '/api/exports/20216/' | '/api/exports/20270/' = '/api/exports/20216/', query = '') =>
    new MockupifyReadFailure(path, status, new URL(path + query, 'https://fixture.invalid'));
  const missing = failure(404);
  const hold = classifyReferenceFailure(10681, ref, missing);
  assert.ok(hold instanceof WorkerError && isSkippableAdmissionIssue(hold.code));
  assert.equal(classifyReferenceFailure(10680, ref, missing), missing);
  for (const key of Object.keys(ref)) {
    assert.equal(classifyReferenceFailure(10681, { ...ref, [key]: 0 }, missing), missing);
  }
  for (const error of [failure(401), failure(403), failure(429), failure(500), failure(404, '/api/exports/20270/'),
    failure(404, undefined, '?page=2'), new WorkerError('MOCKUPIFY_HTTP_ERROR', '404')]) {
    assert.equal(classifyReferenceFailure(10681, ref, error), error);
    assert.equal(isSkippableAdmissionIssue(error.code), false);
  }
});

test('standing hoodie approval pins every dashboard color, size count and placement', () => {
  const rows = JSON.parse(readFileSync('docs/pr35-10681.json', 'utf8')) as number[][];
  assert.equal(rows.length, 23);
  assert.equal(new Set(rows.map(row => row[0])).size, 23);
  assert.equal(rows.reduce((sum, row) => sum + row[3]!, 0), 179);
  assert.equal(mockupifyDigest(rows), hoodiePlacement);
  rows[0]![6] = -1;
  assert.notEqual(mockupifyDigest(rows), hoodiePlacement);
  const digest = '81bba3441f9962ac8af4cf7119f7dd3cc1b3e962f6746148679fbad0c5c8d9ee';
  assert.ok(matchesStandingTemplate(10681, digest));
  assert.ok(!matchesStandingTemplate(10682, digest));
  assert.ok(!matchesStandingTemplate(10681, hoodiePlacement));
});
