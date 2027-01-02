import { mockupifyDigest } from './mockupify-writer-model.js';
import type { SupervisedMockupifyPlan, SupervisedSourceRow } from './mockupify-writer-model.js';
import { WorkerError } from './model.js';
import { masterInput } from './sheets.js';

export function resolveRegisteredSheetSource(plan: SupervisedMockupifyPlan, rows: SupervisedSourceRow[]) {
  const { correlation, source } = plan;
  const matching = rows.filter(row => row.productSku === correlation.productSku);
  const row = matching[0];
  if (!row || correlation.spreadsheetId !== masterInput.spreadsheetId ||
      source.productSku !== correlation.productSku || source.artworkSku !== correlation.artworkSku ||
      matching.length !== 1 || rows.filter(candidate => candidate.sourceRow === row.sourceRow).length !== 1 ||
      row.artworkSku !== correlation.artworkSku || row.sourceRow < 12 ||
      (row.completion !== null && row.completion !== 'Yes') ||
      mockupifyDigest([masterInput, [{ ...row, sourceRow: source.sourceRow, completion: null }]]) !== plan.sourceEvidence) {
    throw new WorkerError('PIPELINE_SOURCE_CHANGED', 'Require one current Master Input row matching the exact registered assignment.');
  }
  return row;
}
