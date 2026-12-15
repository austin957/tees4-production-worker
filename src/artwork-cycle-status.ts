export const scheduledArtworkHardBudgetMs = 13 * 60_000;

// Leave time for the current provider request, its durable evidence, and the run receipt.
export const scheduledArtworkGroupBudgetMs = scheduledArtworkHardBudgetMs - 2 * 60_000;

// A scheduled artwork cycle may encounter ineligible or intentionally held items.
// Those holds must remain visible but must not stop eligible, independently approved
// artwork from being processed. Unknown failures still fail the scheduler.
const expectedHolds = new Set([
  'ARTWORK_ORIGINAL_NOT_FOUND',
  'ARTWORK_SOURCE_CHANGED_SINCE_DISCOVERY',
  'ARTWORK_APPROVED_REVISION_MISMATCH',
  'ARTWORK_LEGACY_OUTPUT_REVIEW_REQUIRED',
  'ARTWORK_EXISTING_PRODUCT_OR_DISPATCH',
  'ARTWORK_UPSCALE_APPROVAL_REQUIRED',
  'PROTECTED_COMPLETED_PRODUCT',
  'PROTECTED_TEST_ARTWORK_SKU',
  'PROTECTED_SHEET_ROW',
]);

type ArtworkRecord = { status?: unknown; issue?: unknown };
export function artworkCycleOutcome(report: unknown, scheduled: boolean) {
  if (!report || typeof report !== 'object') return { failed: true, held: 0, records: 0 };
  const value = report as { status?: unknown; results?: unknown; blockers?: unknown };
  const results = Array.isArray(value.results) ? value.results as ArtworkRecord[] : [];
  const blockers = Array.isArray(value.blockers) ? value.blockers as ArtworkRecord[] : [];
  let failed = value.status === 'BLOCKED';
  let held = 0;
  for (const item of [...results, ...blockers]) {
    if (!item || typeof item !== 'object') { failed = true; continue; }
    const blocked = item.status === 'BLOCKED' || blockers.includes(item);
    if (!blocked) continue;
    const expected = scheduled && typeof item.issue === 'string' && expectedHolds.has(item.issue);
    if (expected) held++;
    else failed = true;
  }
  return { failed, held, records: results.length };
}
