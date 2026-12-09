import assert from 'node:assert/strict';
import { test } from 'node:test';
import { artworkCycleOutcome } from '../src/artwork-cycle-status.js';

test('scheduled discovery keeps protected and unchanged-ineligible artwork held without aborting eligible work', () => {
  const report = {
    mode: 'dry_run',
    blockers: [
      { issue: 'PROTECTED_SHEET_ROW' },
      { issue: 'PROTECTED_TEST_ARTWORK_SKU' },
      { issue: 'ARTWORK_LEGACY_OUTPUT_REVIEW_REQUIRED' },
    ],
    results: [
      { status: 'READY' },
      { status: 'BLOCKED', issue: 'ARTWORK_ORIGINAL_NOT_FOUND' },
      { status: 'BLOCKED', issue: 'ARTWORK_SOURCE_CHANGED_SINCE_DISCOVERY' },
      { status: 'BLOCKED', issue: 'ARTWORK_APPROVED_REVISION_MISMATCH' },
    ],
  };
  assert.deepEqual(artworkCycleOutcome(report, true), { failed: false, held: 6, records: 4 });
  assert.deepEqual(artworkCycleOutcome(report, false), { failed: true, held: 0, records: 4 });
});

test('scheduled upload failures and unknown blockers always fail', () => {
  for (const issue of ['ARTWORK_DESTINATION_CHECKSUM', 'ARTWORK_UPLOAD_READBACK_PENDING',
    'ARTWORK_UPLOAD_TIMEOUT_UNCERTAIN', 'ARTWORK_ATTRIBUTION_MISMATCH']) {
    const report = { mode: 'drive_create_only', blockers: [], results: [{ status: 'BLOCKED', issue }] };
    assert.equal(artworkCycleOutcome(report, true).failed, true, issue);
  }
  assert.equal(artworkCycleOutcome({ status: 'BLOCKED', results: [] }, true).failed, true);
  assert.equal(artworkCycleOutcome({ results: [], blockers: [{ issue: 'UNKNOWN_BLOCKER' }] }, true).failed, true);
});
