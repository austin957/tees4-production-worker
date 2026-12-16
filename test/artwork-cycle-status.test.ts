import assert from 'node:assert/strict';
import { test } from 'node:test';
import { artworkCycleOutcome, scheduledArtworkGroupBudgetMs, scheduledArtworkHardBudgetMs } from '../src/artwork-cycle-status.js';

test('scheduled discovery keeps protected and unchanged-ineligible artwork held without aborting eligible work', () => {
  const report = {
    mode: 'dry_run',
    blockers: [
      { issue: 'PROTECTED_SHEET_ROW' },
      { issue: 'PROTECTED_TEST_ARTWORK_SKU' },
      { issue: 'ARTWORK_LEGACY_OUTPUT_REVIEW_REQUIRED' },
      { issue: 'ARTWORK_EXISTING_PRODUCT_OR_DISPATCH' },
      { issue: 'PROTECTED_COMPLETED_PRODUCT' },
    ],
    results: [
      { status: 'READY' },
      { status: 'BLOCKED', issue: 'ARTWORK_ORIGINAL_NOT_FOUND' },
      { status: 'BLOCKED', issue: 'ARTWORK_SOURCE_CHANGED_SINCE_DISCOVERY' },
      { status: 'BLOCKED', issue: 'ARTWORK_APPROVED_REVISION_MISMATCH' },
      { status: 'BLOCKED', issue: 'ARTWORK_UPSCALE_APPROVAL_REQUIRED' },
    ],
  };
  assert.deepEqual(artworkCycleOutcome(report, true), { failed: false, held: 9, records: 5 });
  assert.deepEqual(artworkCycleOutcome(report, false), { failed: true, held: 0, records: 5 });
});

test('scheduled upload failures and unknown blockers always fail', () => {
  for (const issue of ['ARTWORK_DESTINATION_CONFLICT', 'ARTWORK_DESTINATION_CHECKSUM', 'ARTWORK_UPLOAD_READBACK_PENDING',
    'ARTWORK_UPLOAD_TIMEOUT_UNCERTAIN', 'ARTWORK_ATTRIBUTION_MISMATCH']) {
    const report = { mode: 'drive_create_only', blockers: [], results: [{ status: 'BLOCKED', issue }] };
    assert.equal(artworkCycleOutcome(report, true).failed, true, issue);
  }
  assert.equal(artworkCycleOutcome({ status: 'BLOCKED', results: [] }, true).failed, true);
  assert.equal(artworkCycleOutcome({ results: [], blockers: [{ issue: 'UNKNOWN_BLOCKER' }] }, true).failed, true);
});

test('scheduled Artwork checkpoints unfinished backlog before the process backstop', () => {
  assert.equal(scheduledArtworkGroupBudgetMs + 2 * 60_000, scheduledArtworkHardBudgetMs);
  const report = { results: [{ status: 'UPLOADED' }, { status: 'DEFERRED', issue: 'ARTWORK_CYCLE_BUDGET', remainingGroups: 11 }] };
  assert.deepEqual(artworkCycleOutcome(report, true), { failed: false, held: 0, records: 2 });
});
