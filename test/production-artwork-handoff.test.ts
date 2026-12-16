import assert from 'node:assert/strict';
import { test } from 'node:test';
import { latestArtworkUploadHandoffs } from '../src/production-artwork-handoff.js';
import { planProductCreationAutomation } from '../src/production-product-automation.js';

const digest = 'a'.repeat(64);
const source = 'b'.repeat(64);
const uploaded = {
  artworkSku: '123', variation: 'Adult', status: 'UPLOADED', driveFileId: 'file-1',
  output: { sha256: digest, sizeBytes: 1000 }, source: { sha256: source },
};
const report = (at: number, results: unknown[]) =>
  ({ recorded_at: at, report: JSON.stringify({ results }) });

test('only most recent successful verified upload receipt is an artwork handoff', () => {
  assert.deepEqual(latestArtworkUploadHandoffs([report(1, [uploaded])]), [{
    artworkSku: '123', variation: 'Adult', status: 'UPLOADED', driveFileId: 'file-1',
    outputSha256: digest, sourceSha256: source, sizeBytes: 1000, recordedAt: 1,
  }]);
  assert.deepEqual(latestArtworkUploadHandoffs([
    report(1, [uploaded]), report(2, [{ artworkSku: '123', variation: 'Adult',
      status: 'BLOCKED', issue: 'ARTWORK_SOURCE_CHANGED_SINCE_DISCOVERY' }]),
  ]), []);
  assert.deepEqual(latestArtworkUploadHandoffs([report(1, [
    { ...uploaded, output: { sha256: 'invalid', sizeBytes: 1000 } },
  ])]), []);
});

test('journal handoff never authorizes export or bypasses duplicate checks', () => {
  const candidate = {
    productSku: '123-202', artworkSku: '123', status: 'ARTWORK_DISCOVERY_REQUIRED',
    queueState: 'AWAITING_EXPORT', source: { kind: 'live' }, blockers: ['ARTWORK_PRESENCE_UNVERIFIED'],
    artwork: { variation: 'Adult' },
    shopify: { productId: null, bindingId: null, assessment: 'NO_MATCH_IN_COMPLETE_SCAN',
      potentialDuplicate: false, candidates: [], observations: [] },
    claims: { sku: [], mockupify: [] },
  };
  const scan = { scan: { status: 'complete' }, coverage: { complete: true },
    discoveryIssue: null, registry: 'read', diagnostics: [], results: [candidate] };
  const handoffs = latestArtworkUploadHandoffs([report(1, [uploaded])]);
  const result = planProductCreationAutomation(scan, handoffs);
  assert.equal(result.summary.artworkHandoffsToReview, 1);
  assert.equal(result.items[0]?.decision, 'ARTWORK_HANDOFF_REVIEW');
  assert.equal(result.executionAuthorized, false);
  const existing = planProductCreationAutomation({ ...scan, results: [
    { ...candidate, shopify: { ...candidate.shopify, productId: 'gid://shopify/Product/123' } },
  ] }, handoffs);
  assert.equal(existing.summary.artworkHandoffsToReview, 0);
  assert.equal(existing.items[0]?.decision, 'HOLD');
});

test('standing preview uses only the current receipt pin and never guesses missing revision evidence', () => {
  const pin = { fileId: 'original', revisionId: 'revision', version: '12', sha256: source };
  const pinned = { ...uploaded, source: pin };
  assert.deepEqual(latestArtworkUploadHandoffs([report(1, [pinned])], true)[0]?.sourcePin, pin);
  assert.equal(latestArtworkUploadHandoffs([report(1, [pinned])])[0]?.sourcePin, undefined);
  assert.equal(latestArtworkUploadHandoffs([report(1, [pinned]), report(2, [uploaded])], true)[0]?.sourcePin, undefined);
});
