import { conflictingDriveCredit, normalizeDesignerCredit as displayCredit, verifyArtworkAttribution } from './artwork-attribution.js';
import type { MasterInputArtworkRow } from './google-sheets.js';
import type { ArtworkAttribution } from './production-artwork-config.js';
import { parseArtworkSourceNotes } from './production-artwork-source.js';

type Credit = { status: 'verified' | 'missing' | 'conflict'; attribution: ArtworkAttribution | null };

// The owner reviewed this exact artwork. The linked test contributor was the submitter, and Tees-4 designed the artwork.
const gingerbreadCorrection = {
  skus: ['7742861266', '7958681710'],
  fileId: '1VIwEkNZMXAmlMswHI9_EQ0UAf9SIw9l8',
  filename: 'And then i just snapped.png',
  submission: 'attempt_fdbf50a2745512c89b3990185e397ca4f032142a4ec621030f4ea02725dcc527',
  contributor: 'cmvt4s2cn0000oa3qzconleyq',
  previousCredit: 'test test',
  evidence: 'Tees-4 owner confirmed company design and ownership for this exact Gingerbread Meltdown original and both Artwork SKUs on 2026-12-07.',
};

export function resolveMasterInputArtworkCredit(artworkSku: string, rows: readonly MasterInputArtworkRow[],
  records: readonly ArtworkAttribution[], driveCredits: readonly string[] = []): Credit {
  const siblings = rows.filter(row => row.artworkSku === artworkSku);
  const reviewed = records.filter(record => record.artworkSku === artworkSku);
  const conflict = { attribution: null, status: 'conflict' } as const;
  const missing = { attribution: null, status: 'missing' } as const;
  if (!siblings.length) return missing;
  if (reviewed.length > 1) return conflict;
  const notes = siblings.map(row => parseArtworkSourceNotes(row.notes));
  const vendor = displayCredit(siblings[0]!.vendor);
  if (siblings.some(row => displayCredit(row.vendor) !== vendor)) return conflict;
  const ledger = siblings[0]!.ledgerCredits ?? [];
  const ids = new Set(ledger.map(row => row.artworkId));
  const contributors = new Set(ledger.map(row => row.contributor));
  const designers = new Set(ledger.map(row => displayCredit(row.designer)));
  if (ids.size > 1 || ids.has(null) || contributors.size > 1 || designers.size > 1 || notes.some(note => note.submissions.length > 1 ||
      note.contributors.length > 1 || (ledger.length > 0 && (note.submissions.some(id => !ids.has('affiliate:' + id)) ||
        note.contributors.some(id => !contributors.has(id)))))) return conflict;

  const correction = gingerbreadCorrection;
  const corrected = correction.skus.includes(artworkSku) && vendor === 'Tees-4' &&
    notes.every(note => !note.invalidReference && note.ids.length === 1 && note.ids[0] === correction.fileId &&
      note.filenames.length === 1 && note.filenames[0] === correction.filename && note.submissions.includes(correction.submission) &&
      note.contributors.includes(correction.contributor)) && ids.has('affiliate:' + correction.submission) &&
    contributors.has(correction.contributor) && (designers.has(correction.previousCredit) || designers.has('Tees-4'));
  const ledgerCredit = [...designers][0];
  if (ledgerCredit && vendor && ledgerCredit !== vendor && !corrected) return conflict;

  const sheetCredit = corrected ? 'Tees-4' : ledgerCredit;
  if (sheetCredit) {
    if ((reviewed[0] && displayCredit(reviewed[0].value) !== sheetCredit) ||
        conflictingDriveCredit(sheetCredit, driveCredits)) return conflict;
    return { status: 'verified', attribution: reviewed[0] ? { ...reviewed[0], value: sheetCredit } :
      { artworkSku, value: sheetCredit, evidence: corrected ? correction.evidence :
        'Design Input Master Artwork Production Ledger designer matched to the Master Input Artwork SKU.' } };
  }

  // A storefront Vendor or an intake contributor alone does not establish designer credit.
  return verifyArtworkAttribution({ artworkSku, records, rows: siblings, companyRows: siblings, exactDescription: true, driveCredits });
}
