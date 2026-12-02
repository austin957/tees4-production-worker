import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { electricianMockupifyPilotPreview, inspectElectricianPhaseCPlan } from '../src/electrician-mockupify-pilot.js';
import { mockupifyCorrelation, readApprovedMockupifyConfig } from '../src/mockupify-preparation.js';
import { mockupifyDigest } from '../src/mockupify-writer-model.js';
import { masterInput } from '../src/sheets.js';
import { Store } from '../src/store.js';
import { FakeMockupify, input, png, review } from './mockupify-writer-fixture.js';

const preview = electricianMockupifyPilotPreview([]);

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

test('a caller cannot paste the accepted digest over a different Phase C packet', t => {
  const directory = mkdtempSync(join(tmpdir(), 'tees4 electrician packet '));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'phase-c.json');
  writeFileSync(path, JSON.stringify({ mode: 'read_only', executionAuthorized: false, state: 'AWAITING_OWNER_REVIEW',
    plan: phaseCFixture(), planDigest: preview.phaseC.acceptedPlanDigest }));
  assert.throws(() => electricianMockupifyPilotPreview([path, join(directory, 'no-file.png')]),
    { code: 'MOCKUPIFY_ELECTRICIAN_EVIDENCE_MISMATCH' });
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
