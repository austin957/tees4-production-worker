import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import sharp from 'sharp';
import { assertCurrentMockupHandoff, assertProductionMockupPreview } from '../src/production-mockupify-upload-policy.js';
import { standingMockupPreviewPolicy } from '../src/production-mockupify-standing-policy.js';
import type { SupervisedMockupifyPlan } from '../src/mockupify-writer-model.js';

const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
async function fixture() {
  const data = Buffer.alloc(20 * 20 * 4);
  for (let i = 0; i < 400; i++) {
    data[i * 4] = 100; data[i * 4 + 1] = 20; data[i * 4 + 2] = 220;
    data[i * 4 + 3] = i % 2 === 0 ? 0 : 255;
  }
  const png = await sharp(data, { raw: { width: 20, height: 20, channels: 4 } })
    .withDensity(300).png({ palette: true, colours: 256 }).toBuffer();
  const sha = hash(png);
  const plan = {
    source: { productSku: '123-202', artworkSku: '123' },
    correlation: { preparedArtworkSha256: sha },
    artwork: { preparedSha256: sha },
    productionRow: {
      variation: 'Adult',
      mockupAsset: {
        status: 'MOCKUP_ASSET_METHOD_APPROVED',
        policy: standingMockupPreviewPolicy.policy,
        mockupSha256: sha, productionSha256: 'b'.repeat(64),
        driveFileId: 'source-file', variation: 'Adult',
        width: 20, height: 20, bytes: png.length,
      },
    },
  } as unknown as SupervisedMockupifyPlan;
  return { png, plan };
}

test('a source-pinned standing-approved palette PNG is accepted as a mockup-only input', async () => {
  const { png, plan } = await fixture();
  assert.equal(assertProductionMockupPreview(plan, png).verified, true);
  assert.equal(assertProductionMockupPreview(plan, png).writeAuthorized, false);
});

test('standing approval cannot authorize changed artwork, wrong variation or missing source pin', async () => {
  const { png, plan } = await fixture();
  const altered = structuredClone(plan);
  altered.productionRow!.mockupAsset!.productionSha256 = 'not-a-sha';
  assert.throws(() => assertProductionMockupPreview(altered, png),
    { code: 'MOCKUPIFY_MOCKUP_ASSET_PROVENANCE' });
  const wrongVariation = structuredClone(plan);
  wrongVariation.productionRow!.mockupAsset!.variation = 'Youth';
  assert.throws(() => assertProductionMockupPreview(wrongVariation, png),
    { code: 'MOCKUPIFY_MOCKUP_ASSET_PROVENANCE' });
  const missing = structuredClone(plan);
  delete missing.productionRow!.mockupAsset;
  assert.throws(() => assertProductionMockupPreview(missing, png),
    { code: 'MOCKUPIFY_MOCKUP_ASSET_PROVENANCE' });
});

test('standing mockup approval never replaces a current upload-journal source pin', async () => {
  const { plan } = await fixture();
  assert.throws(() => assertCurrentMockupHandoff(plan, undefined),
    { code: 'MOCKUPIFY_HANDOFF_JOURNAL_REQUIRED' });
  assert.throws(() => assertCurrentMockupHandoff(plan, 'relative/journal.sqlite'),
    { code: 'MOCKUPIFY_HANDOFF_JOURNAL_REQUIRED' });
});
