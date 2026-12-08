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
