import { canonicalSource, legacyReader } from './google-drive-artwork.js';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { artworkName, sourceArtworkName } from './artwork-classification.js';
import { inspectArtworkPngResolution } from './artwork-png.js';
import type { DriveArtworkFile, googleDriveArtwork } from './google-drive-artwork.js';
import type { MasterInputArtworkRow } from './google-sheets.js';
import { WorkerError } from './model.js';
import { artworkMatchReasons, artworkSlotMetadataConflicts, checkArtworkLink, readStableArtwork, skuToken } from './production-artwork.js';
import type { ApprovedArtworkLink, ArtworkVariation, StandingSourceApproval } from './production-artwork-config.js';
import { productionWidths } from './production-artwork-resize.js';
import { parseArtworkSourceNotes } from './production-artwork-source.js';

type Candidate = ReturnType<typeof describeCandidate>;
export type SourceInspection = Awaited<ReturnType<typeof inspectSource>>;
export type ArtworkSourceReview = {
  folderId: string;
  artworkSku: string;
  variation: ArtworkVariation;
  assignments: { rowNumber: number; productSku: string }[];
  issue: string;
  source: SourceInspection | null;
  candidates: Candidate[];
  targetWidth: number;
  effectiveDpi: number | null;
  findings: string[];
};

function describeCandidate(file: DriveArtworkFile, reasons: string[]) {
  return { fileId: file.id, filename: file.name, mimeType: file.mimeType, version: file.version,
    revisionId: file.revisionId, createdTime: file.createdTime ?? null, reasons };
}

export async function inspectSource(drive: ReturnType<typeof googleDriveArtwork>, folderId: string, file: DriveArtworkFile) {
  const source = { ...describeCandidate(file, []), sha256: null as string | null,
    image: null as ReturnType<typeof inspectArtworkPngResolution> | null, issue: null as string | null };
  if (!file.version || !file.revisionId) return { ...source, issue: 'ARTWORK_REVISION_UNAVAILABLE' };
  if (file.mimeType !== 'image/png') return { ...source, issue: 'ARTWORK_UNSUPPORTED_TYPE' };
  try {
    const bytes = await readStableArtwork(drive, folderId, file);
    source.sha256 = createHash('sha256').update(bytes).digest('hex');
    source.image = inspectArtworkPngResolution(bytes);
    if (file.reportedDimensions && !isDeepStrictEqual({ width: source.image.width, height: source.image.height }, file.reportedDimensions)) {
      source.issue = 'ARTWORK_DIMENSION_CONFLICT';
    }
  } catch (error) {
    if (!(error instanceof WorkerError)) throw error;
    source.issue = error.code;
  }
  return source;
}

export function assertSheetReference(siblings: MasterInputArtworkRow[], file: DriveArtworkFile) {
  for (const row of siblings) {
    const references = parseArtworkSourceNotes(row.notes);
    const explicit = references.ids.length > 0 || references.filenames.length > 0;
    if (references.invalidReference || references.ids.some(id => id !== file.id) ||
        references.filenames.some(name => name !== file.name) ||
        !explicit && (!row.sheetArtworkName || sourceArtworkName(row.sheetArtworkName) !== sourceArtworkName(file.name))) {
      throw new WorkerError('ARTWORK_SHEET_REFERENCE_CONFLICT', 'The original must agree with the exact sheet reference or the normalized artwork filename.');
    }
  }
}

export function locateArtworkOriginal(artworkSku: string, rows: MasterInputArtworkRow[], files: DriveArtworkFile[], pin?: ApprovedArtworkLink) {
  const notes = rows.map(row => parseArtworkSourceNotes(row.notes));
  const ids = new Set(notes.flatMap(note => note.ids));
  const filenames = new Set(notes.flatMap(note => note.filenames));
  const names = new Set(rows.flatMap(row => row.sheetArtworkName ? [artworkName(row.sheetArtworkName)] : []));
  const pinnedName = files.find(file => file.id === pin?.fileId)?.name;
  const normalizedNames = new Set(rows.flatMap(row => row.sheetArtworkName ? [sourceArtworkName(row.sheetArtworkName)] : []));
  const matchNames = new Set([...names, ...(pinnedName ? [artworkName(pinnedName)] : [])]);
  const normalizedMatches = new Set([...normalizedNames, ...(pinnedName ? [sourceArtworkName(pinnedName)] : [])]);
  const identity = { names: matchNames, token: skuToken(artworkSku) };
  const matches = files.flatMap(file => {
    const reasons = artworkMatchReasons(identity, artworkSku, file, artworkName(file.name), [], pin?.fileId === file.id ? pin : null);
    if (!reasons.includes('EXACT_SOURCE_ARTWORK_NAME') && normalizedMatches.has(sourceArtworkName(file.name))) {
      reasons.push('NORMALIZED_SOURCE_ARTWORK_NAME');
    }
    if (ids.has(file.id)) reasons.push('NOTES_FILE_ID');
    if (filenames.has(file.name)) reasons.push('NOTES_FILENAME');
    return reasons.length ? [{ file, reasons }] : [];
  }).sort((a, b) => a.file.id.localeCompare(b.file.id));
  const candidates = matches.map(({ file, reasons }) => describeCandidate(file, reasons));
  // An explicit source ID can identify a likely candidate for inspection even when a second match blocks approval.
  const preferred = matches.find(({ file }) => file.id === (ids.size === 1 ? [...ids][0] : pin?.fileId));
  const file = matches.length === 1 ? matches[0]!.file : preferred?.file ?? null;
  const exactReference = !!file && notes.some(note => note.ids.includes(file.id) && note.filenames.includes(file.name));
  // A complete sheet reference outranks a display-title match. A second file
  // claiming the SKU or the recorded original filename still needs review.
  const hasCompetingSource = matches.some(match => match.file.id !== file?.id &&
    (!exactReference || match.reasons.some(reason => ![
      'EXACT_SOURCE_ARTWORK_NAME', 'NORMALIZED_SOURCE_ARTWORK_NAME',
    ].includes(reason))));
  let issue: string | null = null;
  if (notes.some(note => note.invalidReference) || ids.size > 1 || filenames.size > 1 || normalizedNames.size > 1) {
    issue = 'ARTWORK_SHEET_REFERENCE_CONFLICT';
  } else if ([...ids].some(id => !files.some(entry => entry.id === id)) ||
      [...filenames].some(name => !files.some(entry => entry.name === name)) ||
      (pin && !files.some(entry => entry.id === pin.fileId)) || !matches.length) {
    issue = 'ARTWORK_ORIGINAL_NOT_FOUND';
  } else if (file && (ids.size && !ids.has(file.id) || filenames.size && !filenames.has(file.name) || pin && pin.fileId !== file.id)) {
    issue = 'ARTWORK_SHEET_REFERENCE_CONFLICT';
  } else if (hasCompetingSource) {
    issue = 'ARTWORK_ORIGINAL_AMBIGUOUS';
  } else if (file && (file.artworkSkus.some(sku => sku !== artworkSku) || artworkSlotMetadataConflicts(file, 'original'))) {
    issue = 'ARTWORK_LOCAL_METADATA_CONFLICT';
  } else if (file && pin) {
    issue = checkArtworkLink({ file, artworkSku, sha256: null }, pin);
  }
  const findings: string[] = [];
  if ([...ids].some(id => !files.some(entry => entry.id === id)) || pin && !files.some(entry => entry.id === pin.fileId)) {
    findings.push('ARTWORK_EXACT_ID_ABSENT_FROM_ORIGINAL_FOLDER');
  }
  if ([...filenames].some(name => !files.some(entry => entry.name === name))) {
    findings.push('ARTWORK_EXACT_FILENAME_ABSENT_FROM_ORIGINAL_FOLDER');
  }
  if (!matches.length && !ids.size && !filenames.size && !pin) findings.push('ARTWORK_NO_EXACT_SHEET_NAME_OR_SKU_MATCH');
  return { file, candidates, issue, exactReference, findings };
}

export function artworkSourceQuality(source: SourceInspection | null, variation: ArtworkVariation) {
  const targetWidth = productionWidths[variation];
  const effectiveDpi = source?.image ? Math.round(source.image.width * 30000 / targetWidth) / 100 : null;
  const needsUpscale = !!source?.image && source.image.width < targetWidth;
  return { targetWidth, effectiveDpi, needsUpscale };
}

export function standingSourcePin(options: {
  authorization: StandingSourceApproval; artworkSku: string; folderId: string; now: number;
  file: DriveArtworkFile; source: SourceInspection; exactReference: boolean; observedChange: boolean;
  credit: string; referencedByAnotherSku: boolean;
}) {
  const { authorization, artworkSku, folderId, now, file, source, exactReference, observedChange, credit, referencedByAnotherSku } = options;
  const createdAt = Date.parse(file.createdTime ?? '');
  const effectiveAt = Date.parse(authorization.effectiveAt);
  const masterInputAuthorized = authorization.policy === 'master-input-authorized-v1';
  // The owner authorizes production by placing a row in Master Input. Source identity is
  // still independently established from the sheet and the exact Drive revision.
  // Legacy standing approval continues to require a newly created, explicitly tagged file.
  if (observedChange || !source.image || !source.sha256 || source.issue ||
      !file.version || !file.revisionId ||
      (masterInputAuthorized
        ? (referencedByAnotherSku || file.artworkSkus.some(sku => sku !== artworkSku) ||
          file.artworkRoles.some(role => role !== 'original') ||
          (file.attributions.length > 0 && (file.attributions.length !== 1 || file.attributions[0] !== credit)))
        : (!exactReference || referencedByAnotherSku || !Number.isFinite(createdAt) ||
          createdAt < effectiveAt || createdAt > now ||
          file.artworkSkus.length !== 1 || file.artworkSkus[0] !== artworkSku ||
          file.artworkRoles.length !== 1 || file.artworkRoles[0] !== 'original' ||
          file.attributions.length !== 1 || file.attributions[0] !== credit))) return null;
  const ownerEmail = file.driveId ? null : file.owners.length === 1 ? file.owners[0]!.email : null;
  if (!file.driveId && !ownerEmail) return null;
  return { folderId, artworkSku, fileId: file.id, slot: 'original', version: file.version, revisionId: file.revisionId,
    sha256: source.sha256, approvedBy: authorization.approvedBy, evidence: authorization.evidence, ownerEmail } satisfies ApprovedArtworkLink;
}

export async function resolveOriginal(drive: ReturnType<typeof googleDriveArtwork>, folder: string,
  artworkSku: string, rows: MasterInputArtworkRow[], files: DriveArtworkFile[], pin?: ApprovedArtworkLink,
  workerLedgerRows?: readonly MasterInputArtworkRow[], collisionRows = workerLedgerRows) {
  let result = locateArtworkOriginal(artworkSku, rows, files, pin);
  // Only standing Master Input admission supplies the complete ledger. Never
  // disambiguate an orphan, a second SKU claim, or two copies of the same bytes.
  if (collisionRows && result.issue === 'ARTWORK_ORIGINAL_AMBIGUOUS' && result.exactReference && result.file) {
    const selected = result.file;
    const owners = new Map<string, string>();
    const hashes = new Set<string>();
    const matches: DriveArtworkFile[] = [];
    for (const candidate of result.candidates) {
      const file = files.find(f => f.id === candidate.fileId);
      if (!file || file.name !== selected.name || file.mimeType !== 'image/png' || !file.version || !file.revisionId ||
          !file.sha256Checksum || !/^[a-f0-9]{64}$/.test(file.sha256Checksum) || hashes.has(file.sha256Checksum) ||
          artworkSlotMetadataConflicts(file, 'original') ||
          (file !== selected && candidate.reasons.some(reason => ![
            'NOTES_FILENAME', 'EXACT_SOURCE_ARTWORK_NAME', 'NORMALIZED_SOURCE_ARTWORK_NAME',
          ].includes(reason)))) return result;
      const linked = collisionRows.filter(r => parseArtworkSourceNotes(r.notes).ids.includes(file.id));
      if (!linked.length) return result;
      for (const { artworkSku: sku } of linked) {
        if (!sku || (sku === artworkSku && file !== selected) || (owners.has(sku) && owners.get(sku) !== file.id)) return result;
        owners.set(sku, file.id);
      }
      if (file.artworkSkus.some(sku => owners.get(sku) !== file.id)) return result;
      hashes.add(file.sha256Checksum);
      matches.push(file);
    }
    if (owners.get(artworkSku) !== selected.id) return result;
    for (const row of collisionRows) {
      const owner = row.artworkSku && owners.get(row.artworkSku);
      if (!owner) continue;
      const refs = parseArtworkSourceNotes(row.notes);
      if (refs.invalidReference || refs.ids.length !== 1 || refs.ids[0] !== owner ||
          refs.filenames.length !== 1 || refs.filenames[0] !== selected.name) return result;
    }
    for (const file of matches) {
      const bytes = await readStableArtwork(drive, folder, file);
      if (createHash('sha256').update(bytes).digest('hex') !== file.sha256Checksum) return result;
    }
    // Reapply metadata, pin and revision checks that follow the ambiguity guard.
    return { ...locateArtworkOriginal(artworkSku, rows, [selected], pin),
      independentOriginals: structuredClone(matches.filter(file => file !== selected)) };
  }
  const fallback = legacyReader(drive);
  if (folder !== canonicalSource || !fallback || result.issue !== 'ARTWORK_ORIGINAL_NOT_FOUND' || result.candidates.length) return result;
  await fallback(entries => {
    result = locateArtworkOriginal(artworkSku, rows, entries, pin);
    // Worker admission only. The legacy reader still verifies ancestry, revision and downloaded bytes.
    const file = result.file;
    const sha = file?.sha256Checksum;
    const identity = 'harmony:sha256:' + sha;
    const ledgerMatch = !pin && workerLedgerRows && file && sha && /^[a-f0-9]{64}$/.test(sha) &&
      file.mimeType === 'image/png' && result.candidates[0]?.reasons.includes('EXACT_SOURCE_ARTWORK_NAME') &&
      rows.length > 0 && rows.every(row => row.artworkSku === artworkSku && row.sheetArtworkName &&
        artworkName(row.sheetArtworkName) === artworkName(file.name) && row.ledgerCredits?.length &&
        row.ledgerCredits.every(c => c.artworkId === identity)) &&
      !workerLedgerRows.some(other => other.artworkSku !== artworkSku &&
        (other.ledgerCredits?.some(c => c.artworkId === identity) ||
          parseArtworkSourceNotes(other.notes).ids.includes(file.id))) &&
      !files.some(f => f.sha256Checksum === sha) &&
      !entries.some(f => f.id !== file.id && f.sha256Checksum === sha);
    if (result.issue || !result.file || result.candidates.length !== 1 ||
        (!ledgerMatch && !result.candidates[0]!.reasons.some(reason => ['NOTES_FILE_ID', 'NOTES_FILENAME',
          'EXACT_ARTWORK_SKU_METADATA', 'EXACT_ARTWORK_SKU_TOKEN'].includes(reason) || result.file?.id === pin?.fileId))) {
      result = { ...result, file: null, issue: result.issue ?? 'ARTWORK_SHEET_REFERENCE_CONFLICT' };
      return null;
    }
    assertSheetReference(rows, result.file);
    return result.file;
  }).catch(error => {
    if (error instanceof WorkerError && error.code.startsWith('ARTWORK_')) throw error;
    throw new WorkerError('ARTWORK_LEGACY_UNAVAILABLE', 'Verify legacy root access, exact ancestry, revision and SHA-256.', true);
  });
  return result;
}
