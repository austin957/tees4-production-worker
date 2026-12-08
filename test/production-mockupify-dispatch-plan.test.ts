import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planMockupifyDispatchHandoffs } from '../src/production-mockupify-dispatch-plan.js';
import type { StagingManifest } from '../src/production-mockupify-dispatch-plan.js';
import { planProductCreationAutomation } from '../src/production-product-automation.js';
import { mockupifyCorrelation } from '../src/mockupify-preparation.js';
import { masterInput } from '../src/sheets.js';
import { standingMockupPreviewPolicy } from '../src/production-mockupify-standing-policy.js';
import { createHash } from 'node:crypto';

const data = Buffer.from([137,80,78,71,13,10,26,10,1]);
const hash = createHash('sha256').update(data).digest('hex');
const productionHash = 'b'.repeat(64);
function admission(existingId: string | null = null) {
  return planProductCreationAutomation({
    scan: { status: 'complete' }, coverage: { complete: true }, discoveryIssue: null,
    registry: 'read', diagnostics: [], results: [
      { productSku: '123-202', artworkSku: '123', status: 'ARTWORK_DISCOVERY_REQUIRED',
        queueState: 'AWAITING_EXPORT', source: { kind: 'live' }, blockers: ['ARTWORK_PRESENCE_UNVERIFIED'],
        artwork: { variation: 'Adult' }, shopify: { productId: existingId, bindingId: null,
          potentialDuplicate: false, assessment: 'NO_MATCH_IN_COMPLETE_SCAN', candidates: [], observations: [] },
        claims: { sku: [], mockupify: [] } },
    ],
  }, [{ artworkSku: '123', variation: 'Adult', status: 'UPLOADED',
    driveFileId: 'drive-one', sizeBytes: 123456,
    outputSha256: productionHash, sourceSha256: 'a'.repeat(64), recordedAt: 1 }]);
}
const output = {
  artworkSku: '123', variation: 'Adult', driveFileId: 'drive-one', productionSha256: productionHash,
  mockupifySha256: hash, candidateBytes: data.length,
  status: 'MOCKUP_ASSET_METHOD_APPROVED', candidatePath: '/private/123.png',
  standingApproval: { policy: standingMockupPreviewPolicy.policy, reviewRequired: false,
    providerWriteAuthorized: false },
};
const manifest: StagingManifest = { schemaVersion: 1, mode: 'local_mockupify_staging',
  executionAuthorized: false, artworkSku: '123',
  standingMethodApproval: standingMockupPreviewPolicy.policy, outputs: [output] };

test('verified approved mockup asset can be paired with exact product and deterministic batch plan', () => {
  const result = planMockupifyDispatchHandoffs(admission(), [manifest], () => data);
  assert.equal(result.executionAuthorized, false);
  assert.equal(result.summary.assetsReady, 1);
  assert.equal(result.items[0]?.decision, 'MOCKUP_ASSET_READY_FOR_WRITER_INTEGRATION');
  assert.deepEqual(result.items[0]?.blockers, ['FRESH_PHASE_C_AND_UNATTENDED_WRITER_REQUIRED']);
  assert.equal(result.items[0]?.correlation?.batchName,
    mockupifyCorrelation(masterInput.spreadsheetId, '123-202').batchName);
});

test('never send duplicate, existing, altered source or incorrect mockup bytes to Mockupify', () => {
  const variants = [
    [admission('gid://shopify/Product/123'), [manifest], data],
    [admission(), [manifest, manifest], data],
    [admission(), [{ ...manifest, outputs: [{ ...output, productionSha256: 'c'.repeat(64) }] }], data],
    [admission(), [manifest], Buffer.from([1,2,3])],
  ] as [ReturnType<typeof admission>, StagingManifest[], Buffer][];
  for (const [plan, manifests, bytes] of variants) {
    const result = planMockupifyDispatchHandoffs(plan, [...manifests], () => bytes);
    assert.equal(result.executionAuthorized, false);
    assert.equal(result.summary.assetsReady, 0);
    assert.equal(result.items[0]?.decision, 'HOLD');
  }
});
