import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { StagingManifest } from './production-mockupify-dispatch-plan.js';

/**
 * Evidence reconciliation only. This is NOT a Phase C preparation manifest and
 * grants no permission to upload designs, create Mockupify batches or export.
 *
 * The finished production PNG is not proof of its original source revision.
 * Original provenance must be independently verified, even for a file already
 * present in the approved production destination.
 */
export type PhaseCArtworkEvidence = {
  artworkSku: string;
  variation: 'Adult' | 'Youth' | 'Toddler' | 'Infant';
  designId: string;
  designName: string;
  designer: string;
  productionDriveFileId: string;
  productionSha256: string;
  mockupifySha256: string;
  originalDriveFileId: string | null;
  originalSha256: string | null;
  sourceVerified: boolean;
};

export type PhaseCArtworkReconciliation = {
  mode: 'read_only';
  executionAuthorized: false;
  artworkSku: string;
  variation: string;
  status: 'PROVENANCE_VERIFIED' | 'HOLD';
  blockers: string[];
  proof: {
    designId: string;
    designer: string;
    productionDriveFileId: string;
    productionSha256: string;
    mockupifySha256: string;
    originalDriveFileId: string | null;
    originalSha256: string | null;
  };
};

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const hash = /^[a-f0-9]{64}$/u;

/**
 * Reconcile independently supplied authoritative identity and original-source
 * observations with a locally staged image. Never manufacture source approval.
 */
export function reconcilePhaseCArtwork(
  input: PhaseCArtworkEvidence,
  manifest: StagingManifest,
  readCandidate: (path: string) => Buffer = path => readFileSync(path),
): PhaseCArtworkReconciliation {
  const blockers: string[] = [];
  if (!input.designId.trim() || !input.designName.trim() || !input.designer.trim()) {
    blockers.push('DESIGN_REGISTRY_OR_ATTRIBUTION_REQUIRED');
  }
  if (manifest.schemaVersion !== 1 || manifest.mode !== 'local_mockupify_staging' ||
      manifest.executionAuthorized !== false || manifest.artworkSku !== input.artworkSku) {
    blockers.push('MOCKUP_STAGING_IDENTITY_MISMATCH');
  }
  const matches = manifest.outputs.filter(row =>
    row.artworkSku === input.artworkSku && row.variation === input.variation);
  if (matches.length !== 1) blockers.push('MOCKUP_STAGING_VARIATION_NOT_UNIQUE');
  const output = matches.length === 1 ? matches[0]! : null;
  if (output) {
    if (!['MOCKUP_ASSET_METHOD_APPROVED', 'LOSSLESS_MOCKUPIFY_READY'].includes(output.status)) {
      blockers.push('MOCKUP_ASSET_METHOD_NOT_APPROVED');
    }
    if (output.driveFileId !== input.productionDriveFileId ||
        output.productionSha256 !== input.productionSha256 ||
        output.mockupifySha256 !== input.mockupifySha256 ||
        !hash.test(input.productionSha256) || !hash.test(input.mockupifySha256)) {
      blockers.push('PRODUCTION_STAGING_PROVENANCE_MISMATCH');
    }
    if (!output.candidatePath) blockers.push('MOCKUP_ASSET_NOT_STAGED');
    else {
      try {
        const bytes = readCandidate(output.candidatePath);
        if (bytes.length !== output.candidateBytes || sha256(bytes) !== output.mockupifySha256) {
          blockers.push('MOCKUP_ASSET_CHECKSUM_MISMATCH');
        }
      } catch { blockers.push('MOCKUP_ASSET_READ_FAILED'); }
    }
  }
  if (!input.productionDriveFileId.trim()) blockers.push('PRODUCTION_DRIVE_ID_REQUIRED');
  if (!input.sourceVerified || !input.originalDriveFileId?.trim() ||
      !input.originalSha256 || !hash.test(input.originalSha256)) {
    blockers.push('ORIGINAL_SOURCE_VERIFICATION_REQUIRED');
  }
  // A complete local handoff is not export authorization. Fresh Drive, Sheets,
  // catalog, duplicate, and Phase C policy checks remain mandatory.
  return {
    mode: 'read_only',
    executionAuthorized: false,
    artworkSku: input.artworkSku,
    variation: input.variation,
    status: blockers.length ? 'HOLD' : 'PROVENANCE_VERIFIED',
    blockers: [...new Set(blockers)],
    proof: {
      designId: input.designId,
      designer: input.designer,
      productionDriveFileId: input.productionDriveFileId,
      productionSha256: input.productionSha256,
      mockupifySha256: input.mockupifySha256,
      originalDriveFileId: input.originalDriveFileId,
      originalSha256: input.originalSha256,
    },
  };
}
