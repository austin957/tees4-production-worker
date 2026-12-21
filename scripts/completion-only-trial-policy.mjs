// Offline decision model. It has no task, environment, database, or provider adapter.
export const trial = Object.freeze({
  workerRevision: '236b61ffb9e416325d95d7bb06a9b2bc84921edf',
  start: '2026-12-22T10:00:00-06:00',
  end: '2026-12-22T11:00:00-06:00',
  slots: 4,
  exportMarginMinutes: 60,
});

const start = Date.parse(trial.start);
const end = Date.parse(trial.end);
const tick = 15 * 60_000;
export const initialState = () => ({ lastSlot: -1, stopped: false });
const complete = row => row.exactJournalBinding === true && row.finalSkus === true &&
  row.masterInput === true && row.pendingIntegrations === true;

export function decide(state, evidence) {
  const { now, slot } = evidence;
  if (state.stopped || !Number.isSafeInteger(now) || now < start || now >= end ||
      !Number.isInteger(slot) || slot !== Math.floor((now - start) / tick) || slot <= state.lastSlot) {
    return { state, action: 'no_launch' };
  }
  const consumed = { ...state, lastSlot: slot };
  const stop = reason => ({ state: { ...consumed, stopped: true }, action: 'stop', reason });
  if (evidence.approval !== true || evidence.workerRevision !== trial.workerRevision ||
      evidence.taskMatches !== true || evidence.freshPreflight !== true ||
      evidence.exportMarginMinutes !== trial.exportMarginMinutes) return stop('preflight');
  if (!evidence.claims || !evidence.activeExportIds) return stop('missing_evidence');
  const outstanding = evidence.claims.filter(row => !complete(row));
  if (outstanding.length > 1) return stop('outstanding_cap');
  for (const row of outstanding) {
    if (row.state !== 'acknowledged' || row.exactJournalBinding !== true ||
        !Number.isSafeInteger(row.exportId) || row.exportId <= 0 || !row.sku) return stop('unverified_claim');
  }
  if (evidence.activeExportIds.some(id => id !== outstanding[0]?.exportId)) return stop('unexpected_provider_work');
  if (evidence.lock !== 'clear' && evidence.lock !== 'busy') return stop('unknown_lock');
  if (evidence.lock === 'busy' || evidence.activeExportIds.length) return { state: consumed, action: 'defer' };
  const prior = outstanding[0];
  return prior ? { state: consumed, action: 'completion_only', exportId: prior.exportId, sku: prior.sku } :
    { state: consumed, action: 'bounded_progression' };
}
