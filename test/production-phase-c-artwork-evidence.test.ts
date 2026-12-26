import { assertStandingColorScope } from '../src/production-supplier-color-mapping.js';
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { reconcilePhaseCArtwork, type PhaseCArtworkEvidence } from '../src/production-phase-c-artwork-evidence.js';
import type { StagingManifest } from '../src/production-mockupify-dispatch-plan.js';

const bytes = Buffer.from('staged-demo-image');
const sha = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');
function fixture() {
  const evidence: PhaseCArtworkEvidence = {
    artworkSku: '7216454957', variation: 'Adult',
    designId: 'affiliate:attempt-example', designName: 'Cozy Kittens Holiday Squad', designer: 'test test',
    productionDriveFileId: 'production-file-id', productionSha256: sha('production'),
    mockupifySha256: sha(bytes), originalDriveFileId: null, originalSha256: null, sourceVerified: false,
  };
  const manifest: StagingManifest = {
    schemaVersion: 1, mode: 'local_mockupify_staging',
    executionAuthorized: false, artworkSku: evidence.artworkSku,
    outputs: [{
      artworkSku: evidence.artworkSku, variation: 'Adult',
      driveFileId: evidence.productionDriveFileId,
      productionSha256: evidence.productionSha256,
      mockupifySha256: evidence.mockupifySha256,
      status: 'MOCKUP_ASSET_METHOD_APPROVED',
      candidateBytes: bytes.length, candidatePath: '/verified/mockup.png',
    }],
  };
  return { evidence, manifest };
}

test('verified production assets do not authorize missing original-source provenance', () => {
  const { evidence, manifest } = fixture();
  const result = reconcilePhaseCArtwork(evidence, manifest, () => bytes);
  assert.equal(result.mode, 'read_only');
  assert.equal(result.executionAuthorized, false);
  assert.equal(result.status, 'HOLD');
  assert.deepEqual(result.blockers, ['ORIGINAL_SOURCE_VERIFICATION_REQUIRED']);
});

test('independently verified original source clears only the provenance reconciliation hold', () => {
  const { evidence, manifest } = fixture();
  evidence.sourceVerified = true;
  evidence.originalDriveFileId = 'original-file-id';
  evidence.originalSha256 = sha('original');
  const result = reconcilePhaseCArtwork(evidence, manifest, () => bytes);
  assert.equal(result.status, 'PROVENANCE_VERIFIED');
  assert.equal(result.executionAuthorized, false);
  assert.deepEqual(result.blockers, []);
});

test('incorrect staging variation, production checksum, and mockup bytes all fail closed', () => {
  const { evidence, manifest } = fixture();
  evidence.sourceVerified = true;
  evidence.originalDriveFileId = 'original-id';
  evidence.originalSha256 = sha('original');
  evidence.productionSha256 = sha('changed');
  const result = reconcilePhaseCArtwork(evidence, manifest, () => Buffer.from('tampered'));
  assert.equal(result.status, 'HOLD');
  assert.ok(result.blockers.includes('PRODUCTION_STAGING_PROVENANCE_MISMATCH'));
  assert.ok(result.blockers.includes('MOCKUP_ASSET_CHECKSUM_MISMATCH'));
});

test('production asset cannot be relabeled as the other garment variation', () => {
  const { evidence, manifest } = fixture();
  evidence.variation = 'Youth';
  const result = reconcilePhaseCArtwork(evidence, manifest, () => bytes);
  assert.equal(result.status, 'HOLD');
  assert.ok(result.blockers.includes('MOCKUP_STAGING_VARIATION_NOT_UNIQUE'));
});

import sharp from 'sharp';
import { resolveStagedPhaseCColors, resolveStandingPhaseCColors, verifyStagedPhaseCArtwork } from '../src/production-phase-c-artwork-evidence.js';
import type { MasterInputArtworkRow } from '../src/google-sheets.js';
import type { DriveArtworkFile } from '../src/google-drive-artwork.js';
import type { ArtworkConfig } from '../src/production-artwork-config.js';
import { isSkippableAdmissionIssue } from '../src/production-mockupify-authorized-cycle.js';
import { standingMockupPreviewPolicy } from '../src/production-mockupify-standing-policy.js';

test('mockup-only evidence verifies the shared original revision, bytes, variation and authoritative attribution', async () => {
  const png = await sharp({ create: { width: 1800, height: 1800, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .withMetadata({ density: 300 }).png({ palette: true }).toBuffer();
  const sourceBytes = Buffer.from('fixture original bytes');
  const original = { fileId: 'fixture-original-source', revisionId: 'revision-1', filename: '2.png', artworkName: 'Fixture Kittens',
    designer: 'Fixture Designer', sha256: sha(sourceBytes) };
  const rows: MasterInputArtworkRow[] = [
    { sourceRow: 50, productSku: '7216454957-202LS', artworkSku: '7216454957', garment: 'Adult LongSleeve Shirt',
      sheetArtworkName: original.artworkName, title: 'Fixture long sleeve', description: 'Designed by Fixture Designer',
      vendor: 'Fixture vendor', rawColors: '01', tags: null, completion: null, notes: 'Drive file ID: ' + original.fileId },
    { sourceRow: 51, productSku: '2874528761-235', artworkSku: '2874528761', garment: 'Youth Shirt',
      sheetArtworkName: original.artworkName, title: 'Fixture youth tee', description: null,
      vendor: 'Fixture vendor', rawColors: '01', tags: null, completion: null, notes: 'Drive file ID: ' + original.fileId,
      ledgerCredits: [{ artworkId: 'fixture-design', contributor: null, designer: original.designer }] },
  ];
  const { notes: _notes, ...row } = rows[0]!;
  const file: DriveArtworkFile = {
    id: original.fileId, name: original.filename, mimeType: 'image/png', parents: ['fixture-folder'], driveId: null,
    version: '1', revisionId: original.revisionId, size: sourceBytes.length, modifiedTime: null, owners: [], canDownload: true,
    artworkSkus: ['2874528761', '7216454957'], artworkRoles: ['original'], artworkVariations: [],
    attributions: [original.designer], reportedDimensions: null,
  };
  const config: ArtworkConfig = {
    folders: [{ id: 'fixture-folder', driveId: null, role: 'original', variation: null, slots: ['original'], classificationRules: [] }],
    garmentVariations: new Map([['Adult LongSleeve Shirt', 'Adult'], ['Youth Shirt', 'Youth']]),
    approvedLinks: [], attributions: [], automaticProduction: null,
  };
  const policy = standingMockupPreviewPolicy.policy;
  const asset = { artworkSku: row.artworkSku!, variation: 'Adult' as const, productionSha256: sha('fixture production'), mockupSha256: sha(png) };
  const manifest: StagingManifest = { artworkSku: asset.artworkSku, schemaVersion: 1, mode: 'local_mockupify_staging',
    standingMethodApproval: policy, executionAuthorized: false, outputs: [{
      artworkSku: asset.artworkSku, variation: 'Adult', productionSha256: asset.productionSha256, mockupifySha256: asset.mockupSha256,
      driveFileId: 'fixture-finished', candidateBytes: png.length, candidatePath: '/fixture.png',
      status: 'MOCKUP_ASSET_METHOD_APPROVED', dimensions: { width: 1800, height: 1800 },
      standingApproval: { policy, reviewRequired: false, providerWriteAuthorized: false },
    }] };
  const options = { row, rows, config, manifests: [manifest], readCandidate: () => png, createDrive: () => ({
    list: async () => [file], stat: async () => file, download: async () => sourceBytes,
  }) };
  const verify = (overrides: Partial<typeof options> = {}) => verifyStagedPhaseCArtwork({ ...options, ...overrides }, original, [asset]);
  const evidence = await verify();
  assert.equal(evidence.scope, 'mockup_only');
  assert.equal(evidence.executionAuthorized, false);
  assert.equal(evidence.preparedSha256, sha(png));
  const alteredPng = Buffer.from(png);
  alteredPng[alteredPng.length - 1] = alteredPng[alteredPng.length - 1]! ^ 1;
  await assert.rejects(verify({ readCandidate: () => alteredPng }), { code: 'MOCKUPIFY_PNG_EVIDENCE_MISMATCH' });
  config.garmentVariations.set(row.garment!, 'Youth');
  await assert.rejects(verify(), { code: 'PHASE_C_MOCKUP_VARIATION_MISMATCH' });
  config.garmentVariations.set(row.garment!, 'Adult');
  file.revisionId = 'revision-2';
  await assert.rejects(verify(), { code: 'ARTWORK_APPROVED_REVISION_MISMATCH' });
  file.revisionId = original.revisionId;
  rows[1]!.ledgerCredits![0]!.designer = 'Conflicting Designer';
  await assert.rejects(verify(), { code: 'PHASE_C_SHARED_ATTRIBUTION_CONFLICT' });
  rows[1]!.ledgerCredits![0]!.designer = original.designer;
  rows[1]!.notes = 'Drive file ID: fixture-other-source';
  await assert.rejects(verify(), { code: 'PHASE_C_SHARED_ORIGINAL_CONFLICT' });
});

test('one unavailable selected supplier color holds the whole product', () => {
  const row = { rawColors: '01, 02' } as Parameters<typeof resolveStagedPhaseCColors>[0];
  const catalog = [{ id: 10, library: false, colors: [{ id: 20, name: 'Fixture red', price: '17.99', sizes: ['Small'] }] }];
  const mappings = new Map([['10:01', { templateId: 10, code: '01', mockupifyColorName: 'Fixture red', approvedBy: 'Fixture', evidence: 'Fixture' }],
    ['10:02', { templateId: 10, code: '02', mockupifyColorName: 'Fixture blue', approvedBy: 'Fixture', evidence: 'Fixture' }]]);
  assert.throws(() => resolveStagedPhaseCColors(row, 10, catalog, mappings), { code: 'SUPPLIER_COLOR_UNAVAILABLE' });
});

test('standing color evidence supports exact live names and retains template-specific supplier codes', () => {
  const row = { rawColors: 'Fixture teal', productSku: '123-213', artworkSku: '123' } as Parameters<typeof resolveStagedPhaseCColors>[0];
  const color = { id: 20, name: 'Fixture teal', price: '17.99', sizes: ['Small'] };
  const catalog = [{ id: 10, library: false, colors: [color] }];
  const mappings = new Map([['10:04', { templateId: 10, code: '04', mockupifyColorName: color.name,
    approvedBy: 'Fixture', evidence: 'Fixture evidence' }]]);

  assert.partialDeepStrictEqual(resolveStandingPhaseCColors(row, 10, catalog, mappings), {
    chosen: [{ selection: color.name, color }],
    evidence: { supplierColors: [], namedColors: { templateId: 10, colors: [{ name: color.name, mockupifyColorId: 20 }] } },
  });
  assert.partialDeepStrictEqual(resolveStandingPhaseCColors({ ...row, rawColors: '04' }, 10, catalog, mappings), {
    chosen: [{ selection: '04', color }],
    evidence: { supplierColors: [{ code: '04', style: '213', name: color.name }] },
  });
  for (const [rawColors, code] of [['04, Fixture teal', 'PREPARATION_COLOR_EVIDENCE'],
    ['00', 'SUPPLIER_COLOR_CODE_MAPPING_REQUIRED'], ['Fixture Teal', 'SUPPLIER_COLOR_UNAVAILABLE']] as const) {
    assert.throws(() => resolveStandingPhaseCColors({ ...row, rawColors }, 10, catalog, mappings), { code });
    assert.equal(isSkippableAdmissionIssue(code), true);
  }
  assert.equal(isSkippableAdmissionIssue('PIPELINE_RECONCILE_REQUIRED'), false);
  assert.equal(isSkippableAdmissionIssue('RETAIL_CATALOG_PRICE_MISMATCH'), false);
});

test('standing exclusions hold named, mapped, mixed and previously staged selections by template and outgoing ID', () => {
  const row = { productSku: 'fixture-202', artworkSku: 'fixture' } as Parameters<typeof resolveStandingPhaseCColors>[0];
  for (const [templateId, id, name] of [[10679, 20094, 'Coral'], [10679, 20099, 'Fuchsia'],
    [10679, 20117, 'Heather Orange'], [10679, 20128, 'Lime'], [10679, 20134, 'Orange'], [10684, 20248, 'Fucshia']] as const) {
    const allowed = { id: 1, name: 'Fixture', price: '19.99', sizes: ['Small'] };
    const catalog = [{ id: templateId, library: false, colors: [allowed, { ...allowed, id, name }] }];
    const mappings = new Map([[`${templateId}:99`, { templateId, code: '99', mockupifyColorName: name,
      approvedBy: 'Fixture', evidence: 'Fixture' }]]);
    const hold = { code: 'SUPPLIER_COLOR_UNAVAILABLE' };
    for (const rawColors of [name, 'Fixture,' + name, '99']) {
      assert.throws(() => resolveStandingPhaseCColors({ ...row, rawColors }, templateId, catalog, mappings), hold);
    }
    assert.throws(() => assertStandingColorScope(templateId, [allowed], [id]), hold);
    assert.throws(() => assertStandingColorScope(templateId, [{ ...allowed, id }]), hold);
    assert.throws(() => assertStandingColorScope(templateId, [{ ...allowed, name }]), hold);
    assert.doesNotThrow(() => assertStandingColorScope(10680, [{ ...allowed, name }], [1]));
    assert.equal(resolveStandingPhaseCColors({ ...row, rawColors: 'Fixture' }, templateId, catalog, mappings).chosen.length, 1);
  }
});
