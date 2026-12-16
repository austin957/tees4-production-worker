import { isDeepStrictEqual } from 'node:util';
import { mockupifyCorrelation } from './mockupify-preparation.js';
import { mockupifyDigest } from './mockupify-writer-model.js';
import type { SupervisedSourceRow } from './mockupify-writer-model.js';
import { assertSupervisedPhaseC, inspectSupervisedSource } from './production-mockupify-supervised.js';
import { masterInput } from './sheets.js';
import { Store } from './store.js';

const columns: Record<keyof SupervisedSourceRow, string | null> = {
  sourceRow: null, sheetArtworkName: 'A', title: 'B', description: 'C', vendor: 'D', garment: 'E',
  rawColors: 'F', tags: 'G', productSku: 'H', completion: 'I', artworkSku: 'K',
};

function differenceKind(field: string, registered: unknown, current: unknown, bothPresent: boolean) {
  if (!bothPresent) return 'reader_field_shape';
  if (field === 'completion') return 'completion_state_changed';
  if (typeof registered === 'string' && typeof current === 'string') {
    const normalize = (value: string) => value.replace(/\r\n?/g, '\n').trim().normalize('NFC');
    if (normalize(registered) === normalize(current)) return 'formatting_only';
    if (field === 'tags' && isDeepStrictEqual(registered.split(',').map(normalize).sort(),
      current.split(',').map(normalize).sort())) return 'tag_order_or_spacing';
  }
  return 'value_changed';
}

export async function diagnoseRegisteredMockupifySource(path: string, productSku: string,
  readSource: () => Promise<SupervisedSourceRow[]>) {
  const { correlationId } = mockupifyCorrelation(masterInput.spreadsheetId, productSku);
  const store = new Store(path, { existing: true, readOnly: true });
  try {
    const { plan } = store.getMockupifyJournal(correlationId);
    assertSupervisedPhaseC(plan);
    const { correlation, source: registered } = plan;
    const rows = await readSource();
    const { skuMatches, physicalMatches, source } = inspectSupervisedSource(rows, { ...correlation, garment: registered.garment });
    const current = physicalMatches.length === 1 ? physicalMatches[0]! : null;
    const differences = current ? [...new Set([...Object.keys(registered), ...Object.keys(current)])].flatMap(field => {
      const key = field as keyof SupervisedSourceRow;
      const registeredPresent = Object.hasOwn(registered, key);
      const currentPresent = Object.hasOwn(current, key);
      if (registeredPresent === currentPresent && isDeepStrictEqual(registered[key], current[key])) return [];
      return [{ field, column: Object.hasOwn(columns, key) ? columns[key] : null,
        kind: differenceKind(field, registered[key], current[key], registeredPresent && currentPresent),
        registered: registered[key] ?? null, current: current[key] ?? null, registeredPresent, currentPresent }];
    }) : [];
    const identityMatches = correlation.spreadsheetId === masterInput.spreadsheetId && source !== undefined;
    return { mode: 'read_only', productSku, correlationId, registeredRow: correlation.sourceRow,
      sourceMatches: identityMatches && isDeepStrictEqual(source, registered), identityMatches,
      matchingSkuRows: skuMatches.map(row => row.sourceRow), physicalRowMatches: physicalMatches.length,
      registeredSourceDigest: plan.sourceEvidence ?? null,
      currentSourceDigest: current ? mockupifyDigest([masterInput, [current]]) : null,
      differences };
  } finally { store.close(); }
}
