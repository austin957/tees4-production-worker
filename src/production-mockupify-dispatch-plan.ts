import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { mockupifyCorrelation, mockupifyDesignPngMaxBytes } from './mockupify-preparation.js';
import { mockupifyDigest } from './mockupify-writer-model.js';
import { standingMockupPreviewPolicy } from './production-mockupify-standing-policy.js';
import type { planProductCreationAutomation } from './production-product-automation.js';
import { masterInput } from './sheets.js';
import { WorkerError } from './model.js';

type Admission = ReturnType<typeof planProductCreationAutomation>;
export type StagingOutput = {
  artworkSku: string; variation: string; driveFileId: string;
  productionSha256: string; mockupifySha256: string; candidateBytes: number;
  status: string; candidatePath: string | null;
  dimensions?: { width: number; height: number };
  standingApproval?: { policy: string; reviewRequired: boolean; providerWriteAuthorized: boolean };
};
export type StagingManifest = {
  schemaVersion: number; mode: string; executionAuthorized: boolean;
  artworkSku: string; standingMethodApproval?: string; outputs: StagingOutput[];
};

const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const hexDigest = /^[a-f0-9]{64}$/u;

export function readMockupifyStagingManifest(path: string): StagingManifest {
  const file = resolve(path);
  let parsed: StagingManifest;
  try {
    if (statSync(file).size > 512_000) throw new Error('manifest too large');
    parsed = JSON.parse(readFileSync(file, 'utf8')) as StagingManifest;
  } catch {
    throw new WorkerError('MOCKUPIFY_DISPATCH_MANIFEST_READ', 'Supply one readable bounded Mockupify staging manifest.');
  }
  if (parsed.schemaVersion !== 1 || parsed.mode !== 'local_mockupify_staging' ||
      parsed.executionAuthorized !== false || !/^[A-Za-z0-9_-]+$/u.test(parsed.artworkSku) ||
      !Array.isArray(parsed.outputs) || !parsed.outputs.length || parsed.outputs.length > 4) {
    throw new WorkerError('MOCKUPIFY_DISPATCH_MANIFEST_INVALID', 'Staging manifest scope, status or assignments are invalid.');
  }
  const seen = new Set<string>();
  for (const output of parsed.outputs) {
    if (output.artworkSku !== parsed.artworkSku || !['Adult', 'Youth', 'Toddler', 'Infant'].includes(output.variation) ||
        seen.has(output.variation) || !hexDigest.test(output.productionSha256) ||
        !hexDigest.test(output.mockupifySha256) ||
        typeof output.driveFileId !== 'string' || !output.driveFileId.trim() ||
        !Number.isSafeInteger(output.candidateBytes) || output.candidateBytes < 8) {
      throw new WorkerError('MOCKUPIFY_DISPATCH_MANIFEST_INVALID', 'Staged artwork identity, variation, source or size is invalid.');
    }
    seen.add(output.variation);
    if (output.status !== 'MOCKUP_ASSET_METHOD_APPROVED' && output.status !== 'LOSSLESS_MOCKUPIFY_READY') continue;
    if (output.candidateBytes > mockupifyDesignPngMaxBytes) {
      throw new WorkerError('MOCKUPIFY_DISPATCH_SIZE', 'Approved mockup asset exceeds Mockupify upload limit.');
    }
    if (output.status === 'MOCKUP_ASSET_METHOD_APPROVED' &&
        (parsed.standingMethodApproval !== standingMockupPreviewPolicy.policy ||
         output.standingApproval?.policy !== standingMockupPreviewPolicy.policy ||
         output.standingApproval.reviewRequired !== false ||
         output.standingApproval.providerWriteAuthorized !== false)) {
      throw new WorkerError('MOCKUPIFY_DISPATCH_POLICY_MISMATCH', 'The mockup-only standing approval is missing or changed.');
    }
    if (!output.candidatePath || resolve(dirname(file), output.candidatePath) !== resolve(output.candidatePath)) {
      throw new WorkerError('MOCKUPIFY_DISPATCH_FILE_PATH', 'Approved mockup PNG must have an exact absolute local path.');
    }
  }
  return parsed;
}

export function planMockupifyDispatchHandoffs(admission: Admission, manifests: StagingManifest[],
  readCandidate: (path: string) => Buffer = path => readFileSync(path)) {
  const byVariation = new Map<string, StagingOutput>();
  const duplicate = new Set<string>();
  for (const manifest of manifests) {
    for (const output of manifest.outputs) {
      const key = output.artworkSku + '\u0000' + output.variation;
      if (byVariation.has(key)) duplicate.add(key);
      byVariation.set(key, output);
    }
  }
  const items = admission.items.map(item => {
    const variation = item.handoff?.variation ?? null;
    const key = item.artworkSku + '\u0000' + variation;
    const output = byVariation.get(key);
    const blockers = [] as string[];
    if (!admission.scanVerified) blockers.push('CURRENT_SHOPIFY_SCAN_REQUIRED');
    if (item.decision !== 'ARTWORK_HANDOFF_REVIEW' && item.decision !== 'READY_TO_PREPARE') {
      blockers.push('PRODUCT_QUEUE_NOT_ELIGIBLE');
    }
    if (!variation || !output || duplicate.has(key)) blockers.push('APPROVED_MOCKUP_ASSET_REQUIRED');
    else if (item.handoff && (output.driveFileId !== item.handoff.driveFileId ||
      output.productionSha256 !== item.handoff.outputSha256)) blockers.push('PRODUCTION_ARTWORK_CHANGED');
    if (output) {
      if (output.status !== 'MOCKUP_ASSET_METHOD_APPROVED' &&
          output.status !== 'LOSSLESS_MOCKUPIFY_READY') blockers.push('MOCKUP_METHOD_NOT_APPROVED');
      if (output.status === 'MOCKUP_ASSET_METHOD_APPROVED' &&
          (output.standingApproval?.policy !== standingMockupPreviewPolicy.policy ||
           output.standingApproval.reviewRequired !== false)) blockers.push('MOCKUP_METHOD_NOT_APPROVED');
      if (!output.candidatePath) blockers.push('MOCKUP_PNG_MISSING');
      else if (!blockers.includes('MOCKUP_METHOD_NOT_APPROVED')) {
        try {
          const bytes = readCandidate(output.candidatePath);
          if (bytes.length !== output.candidateBytes || bytes.length > mockupifyDesignPngMaxBytes ||
              digest(bytes) !== output.mockupifySha256 || !bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) {
            blockers.push('MOCKUP_PNG_CHECKSUM_MISMATCH');
          }
        } catch { blockers.push('MOCKUP_PNG_UNREADABLE'); }
      }
    }
    // No Phase C evidence or general-production writer exists yet; do not mistake
    // a validated mockup for authorization to create a batch or Shopify product.
    if (!blockers.length) blockers.push('FRESH_PHASE_C_AND_UNATTENDED_WRITER_REQUIRED');
    const identity = item.productSku ? mockupifyCorrelation(masterInput.spreadsheetId, item.productSku) : null;
    return {
      productSku: item.productSku, artworkSku: item.artworkSku, variation,
      decision: blockers.length === 1 && blockers[0] === 'FRESH_PHASE_C_AND_UNATTENDED_WRITER_REQUIRED'
        ? 'MOCKUP_ASSET_READY_FOR_WRITER_INTEGRATION' : 'HOLD',
      blockers,
      mockup: output ? { path: output.candidatePath, sha256: output.mockupifySha256, sizeBytes: output.candidateBytes } : null,
      mockupAssetProof: blockers.length === 1 && blockers[0] === 'FRESH_PHASE_C_AND_UNATTENDED_WRITER_REQUIRED' &&
        output?.status === 'MOCKUP_ASSET_METHOD_APPROVED' && output.dimensions && variation ? {
          status: 'MOCKUP_ASSET_METHOD_APPROVED' as const,
          policy: standingMockupPreviewPolicy.policy,
          mockupSha256: output.mockupifySha256, productionSha256: output.productionSha256,
          driveFileId: output.driveFileId, variation,
          width: output.dimensions.width, height: output.dimensions.height,
          bytes: output.candidateBytes,
        } : null,
      correlation: identity && { correlationId: identity.correlationId, batchName: identity.batchName,
        designReference: identity.designReference },
      plannedOperations: ['create_batch', 'upload_design', 'start_export', 'verify_shopify_readback'],
    };
  });
  return { schemaVersion: 1, mode: 'read_only', executionAuthorized: false,
    stage: 'mockupify_dispatch_handoff', digest: mockupifyDigest(items),
    summary: { assetsReady: items.filter(item => item.decision === 'MOCKUP_ASSET_READY_FOR_WRITER_INTEGRATION').length,
      held: items.filter(item => item.decision === 'HOLD').length }, items };
}
