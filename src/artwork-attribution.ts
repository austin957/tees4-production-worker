import type { ArtworkAttribution } from './production-artwork-config.js';

export const isCompanyArtworkCredit = (credit: string, vendor: string) => credit === 'Tees-4' && vendor === 'Tees 4';

export function normalizeDesignerCredit(value: string | null | undefined) {
  return value === 'Tees 4' || value === 'Tees-4' ? 'Tees-4' : value;
}

export function conflictingDriveCredit(credit: string | null | undefined, observed: readonly string[]) {
  const credits = new Set(observed.map(normalizeDesignerCredit));
  return credits.size > 1 || !!credit && credits.size === 1 && !credits.has(normalizeDesignerCredit(credit));
}

type AttributionRow = { artworkSku: string | null; description: string | null; vendor: string | null };

type Verification = { attribution: ArtworkAttribution | null; status: 'verified' | 'missing' | 'conflict' };

export function verifyArtworkAttribution(options: {
  artworkSku: string | null;
  records: readonly ArtworkAttribution[];
  rows: readonly AttributionRow[];
  companyRows?: readonly AttributionRow[] | undefined;
  expectedCredit?: string;
  allowUnconfiguredCredit?: boolean;
  exactDescription?: boolean;
  driveCredits?: readonly string[];
}): Verification {
  const { artworkSku, records, rows, companyRows, expectedCredit, allowUnconfiguredCredit, exactDescription, driveCredits = [] } = options;
  const reviewed = records.filter(record => record.artworkSku === artworkSku);
  const attribution = reviewed.length === 1 ? reviewed[0]! : null;
  const credit = attribution?.value ?? (allowUnconfiguredCredit ? expectedCredit : undefined);
  if (reviewed.length > 1 || conflictingDriveCredit(credit, driveCredits)) {
    return { attribution, status: 'conflict' };
  }
  if (!credit || !rows.length) return { attribution, status: 'missing' };
  if (expectedCredit !== undefined && credit !== expectedCredit) return { attribution, status: 'conflict' };
  if (attribution?.sheetVendor !== undefined) {
    if (!isCompanyArtworkCredit(attribution.value, attribution.sheetVendor)) return { attribution, status: 'conflict' };
    const siblings = companyRows?.filter(row => row.artworkSku === artworkSku);
    if (!siblings?.length) return { attribution, status: 'missing' };
    return { attribution, status: [...rows, ...siblings].every(row => row.vendor === attribution.sheetVendor) ?
      'verified' : 'conflict' };
  }
  if (rows.some(row => !row.description)) return { attribution, status: 'missing' };
  const matches = rows.every(row => exactDescription ? row.description!.split(/\r?\n|(?<=[.!?])\s+/u).some(line => {
    const text = line.trim();
    return text === credit || text === credit + '.';
  }) : row.description!.includes(credit));
  return { attribution, status: matches ? 'verified' : 'conflict' };
}
