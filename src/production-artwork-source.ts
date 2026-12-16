import { conflictingDriveCredit, verifyArtworkAttribution } from './artwork-attribution.js';
import { artworkName, classifyArtwork } from './artwork-classification.js';
import { integer, requiredText } from './config.js';
import { driveId, googleDriveArtwork } from './google-drive-artwork.js';
import type { DriveArtworkFile } from './google-drive-artwork.js';
import { readMasterInputArtworkSourceRows } from './google-sheets.js';
import type { MasterInputArtworkSourceRow } from './google-sheets.js';
import { WorkerError } from './model.js';
import { artworkMatchReasons, artworkSlotMetadataConflicts, artworkSourceStems, checkArtworkLink, skuToken } from './production-artwork.js';
import { readArtworkConfig } from './production-artwork-config.js';

const unique = <T>(values: T[]) => [...new Set(values)];
const validSku = (value: string | null): value is string => !!value && value.trim() === value && value.isWellFormed() &&
  !/[\p{Cc}\p{Cf}]/u.test(value) && !/^#/u.test(value);

function idFromReference(value: string) {
  if (driveId(value) && value.length >= 10) return value;
  try {
    const url = new URL(value);
    if (url.origin !== 'https://drive.google.com' || url.username || url.password) return null;
    const match = /^\/file\/d\/([\w-]+)(?:\/|$)/u.exec(url.pathname);
    const id = match?.[1] ?? (url.pathname === '/open' || url.pathname === '/uc' ? url.searchParams.get('id') : null);
    return driveId(id) ? id : null;
  } catch { return null; }
}

export function parseArtworkSourceNotes(notes: string | null) {
  const ids: string[] = [];
  const filenames: string[] = [];
  const submissions: string[] = [];
  const contributors: string[] = [];
  let invalidReference = false;
  for (const field of (notes ?? '').split(/[·\r\n]+|[;|](?=\s*(?:drive file|original file(?:name| name)?|(?:affiliate )?submission|contributor)\b)/iu)) {
    const text = field.trim();
    const drive = /^drive file(?: id| url| link)?(?:\s*[:=]\s*|\s+|$)(.*)$/iu.exec(text);
    const original = /^original file(?:name| name)?(?:\s*[:=]\s*|\s+|$)(.*)$/iu.exec(text);
    const submission = /^(?:affiliate )?submission(?: id)?(?:\s*[:=]\s*|\s+)(.+)$/iu.exec(text);
    const contributor = /^contributor(?: id)?(?:\s*[:=]\s*|\s+)(.+)$/iu.exec(text);
    if (drive) {
      const id = idFromReference(drive[1]!.trim());
      if (id) ids.push(id); else invalidReference = true;
    } else if (original) {
      const name = original[1]!.trim();
      if (name) filenames.push(name); else invalidReference = true;
    } else if (submission) {
      submissions.push(submission[1]!.trim());
    } else if (contributor) {
      contributors.push(contributor[1]!.trim());
    } else {
      for (const url of text.matchAll(/https:\/\/drive\.google\.com\/[^\s<>()\[\],]+/gu)) {
        const id = idFromReference(url[0]);
        if (id) ids.push(id); else invalidReference = true;
      }
    }
  }
  return { ids: unique(ids), filenames: unique(filenames), submissions: unique(submissions), contributors: unique(contributors), invalidReference };
}

type Config = ReturnType<typeof readArtworkConfig>;

function assessGroup(artworkSku: string, rows: MasterInputArtworkSourceRow[], files: DriveArtworkFile[], config: Config,
  folder: Config['folders'][number], productSkuCounts: ReadonlyMap<string, number>) {
  const parsed = rows.map(row => ({ row, notes: parseArtworkSourceNotes(row.notes) }));
  const ids = unique(parsed.flatMap(entry => entry.notes.ids));
  const filenames = unique(parsed.flatMap(entry => entry.notes.filenames));
  const artworkNames = unique(rows.flatMap(row => row.artworkName ? [row.artworkName] : []));
  const submissions = unique(parsed.flatMap(entry => entry.notes.submissions));
  const contributors = unique(parsed.flatMap(entry => entry.notes.contributors));
  const pins = config.approvedLinks.filter(pin => pin.artworkSku === artworkSku && pin.slot === 'original');
  const pinIds = unique(pins.filter(pin => pin.folderId === folder.id).map(pin => pin.fileId));
  const identity = { names: new Set(artworkNames.map(artworkName)), token: skuToken(artworkSku) };
  const issues = new Set<string>();
  if (!ids.length) issues.add('MISSING_DRIVE_FILE_ID');
  if (!ids.length && !filenames.length) issues.add('MISSING_DRIVE_REFERENCE');
  if (!artworkNames.length) issues.add('MISSING_ARTWORK_NAME');
  if (parsed.some(entry => entry.notes.invalidReference)) issues.add('UNPARSED_DRIVE_REFERENCE');
  if (ids.length > 1 || filenames.length > 1 || submissions.length > 1 || contributors.length > 1 ||
      identity.names.size > 1 || pins.length > 1) issues.add('CONFLICTING_SOURCE_IDENTITIES');
  if (ids.length && pins.some(pin => pin.folderId !== folder.id || !ids.includes(pin.fileId))) {
    issues.add('NOTES_CONFLICT_WITH_APPROVED_SOURCE');
  }
  if (rows.some(row => !validSku(row.productSku) || (productSkuCounts.get(row.productSku) ?? 0) > 1)) {
    issues.add('PRODUCT_SKU_REVIEW_REQUIRED');
  }
  for (const id of unique([...ids, ...pins.filter(pin => pin.folderId === folder.id).map(pin => pin.fileId)])) {
    if (!files.some(file => file.id === id)) issues.add('REFERENCED_FILE_NOT_IN_FOLDER');
  }
  if (filenames.some(name => !files.some(file => file.name === name))) issues.add('RECORDED_FILENAME_NOT_IN_FOLDER');
  if (filenames.some(name => files.filter(file => file.name === name).length > 1)) issues.add('AMBIGUOUS_NOTES_FILENAME');

  const candidates = files.flatMap(file => {
    const stem = artworkName(file.name);
    const pin = pins.find(pin => pin.folderId === folder.id && pin.fileId === file.id) ?? null;
    const referred = ids.includes(file.id);
    const reasons = [...artworkMatchReasons(identity, artworkSku, file, stem, artworkSourceStems(folder, stem), pin),
      ...(referred ? ['NOTES_FILE_ID'] : []), ...(filenames.includes(file.name) ? ['NOTES_FILENAME'] : [])];
    if (!reasons.length) return [];
    if (referred && filenames.length && !filenames.includes(file.name)) issues.add('NOTES_FILE_ID_FILENAME_CONFLICT');
    const classification = classifyArtwork(folder, file, pin, null);
    const metadataConflict = file.artworkSkus.some(sku => sku !== artworkSku) ||
      classification.slot !== null && artworkSlotMetadataConflicts(file, classification.slot);
    if ((referred || pin) && metadataConflict) issues.add('DRIVE_SOURCE_METADATA_CONFLICT');
    const pinIssue = pin && checkArtworkLink({ file, artworkSku, sha256: null }, pin);
    if (pinIssue) issues.add(pinIssue);
    return [{ fileId: file.id, filename: file.name, mimeType: file.mimeType, version: file.version, revisionId: file.revisionId,
      reasons, slot: classification.slot, possibleSlots: classification.possibleSlots, classificationIssue: classification.issue, metadataConflict, pinIssue }];
  });
  if (!candidates.length) issues.add('NO_FILE_EVIDENCE_IN_FOLDER');
  if (candidates.length > 1) issues.add('COMPETING_FILE_CANDIDATES');
  const exactFile = candidates.find(file => ids.length === 1 && ids[0] === file.fileId);
  const possibleOriginal = exactFile?.mimeType === 'image/png' && !exactFile.metadataConflict && !exactFile.pinIssue &&
    (exactFile.slot === 'original' || exactFile.slot === null && exactFile.possibleSlots.includes('original') &&
      exactFile.classificationIssue === 'ARTWORK_VARIATION_UNRESOLVED');
  if (exactFile && (!possibleOriginal || exactFile.slot !== 'original')) issues.add('REFERENCED_ORIGINAL_UNVERIFIED');
  const { attribution, status } = verifyArtworkAttribution({ artworkSku, records: config.attributions, rows, companyRows: rows });
  const attributionRecorded = attribution !== null;
  const attributionMatchesSheet = status === 'verified';
  if (status === 'conflict' && !attribution) issues.add('CONFLICTING_DESIGNER_ATTRIBUTION');
  else if (!attributionMatchesSheet) issues.add(attributionRecorded ? 'ATTRIBUTION_MISMATCH' : 'ATTRIBUTION_REVIEW_REQUIRED');
  const driveCredits = candidates.flatMap(candidate => files.find(file => file.id === candidate.fileId)?.attributions ?? []);
  if (conflictingDriveCredit(attribution?.value, driveCredits)) issues.add('CONFLICTING_DESIGNER_ATTRIBUTION');

  return { artworkSku, rows, parsed, ids, filenames, artworkNames, submissions, contributors, pinIds, pins, issues, candidates,
    exactFile, possibleOriginal, attributionRecorded, attributionMatchesSheet,
    attributionValue: attribution?.value ?? null, companyAttribution: attribution?.sheetVendor ? attribution : null };
}

const sharingConflicts = ['CONFLICTING_SOURCE_IDENTITIES', 'NOTES_CONFLICT_WITH_APPROVED_SOURCE', 'NOTES_FILE_ID_FILENAME_CONFLICT',
  'DRIVE_SOURCE_METADATA_CONFLICT', 'UNPARSED_DRIVE_REFERENCE', 'REFERENCED_FILE_NOT_IN_FOLDER',
  'AMBIGUOUS_NOTES_FILENAME', 'COMPETING_FILE_CANDIDATES', 'ARTWORK_APPROVED_REVISION_MISMATCH',
  'ATTRIBUTION_MISMATCH', 'CONFLICTING_DESIGNER_ATTRIBUTION', 'PRODUCT_SKU_REVIEW_REQUIRED'];

export async function runArtworkSourceReconcile(values: Record<string, unknown>, env: NodeJS.ProcessEnv,
  readRows = readMasterInputArtworkSourceRows, createDrive = googleDriveArtwork) {
  const config = readArtworkConfig(requiredText(values.config ?? env.TEES4_PRODUCTION_ARTWORK_CONFIG, 'Artwork configuration path'));
  const folderId = requiredText(values['folder-id'], 'Authorized original Drive folder ID');
  const folder = config.folders.find(entry => entry.id === folderId && entry.slots.includes('original'));
  if (!folder) throw new WorkerError('ARTWORK_RECONCILE_FOLDER', 'Choose the designated original or mixed folder from the reviewed configuration.');
  const headerRow = values['header-row'] === undefined ? 1 : integer(typeof values['header-row'] === 'string' &&
    /^\d+$/u.test(values['header-row']) ? Number(values['header-row']) : NaN, 'Header row', 1, 1_000_000);
  const selected = values['artwork-sku'] === undefined ? [] :
    unique((Array.isArray(values['artwork-sku']) ? values['artwork-sku'] : [values['artwork-sku']]).map(sku => requiredText(sku, 'Exact Artwork SKU')));
  const rows = await readRows(headerRow);
  const bySku = new Map<string, MasterInputArtworkSourceRow[]>();
  const productSkuCounts = new Map<string, number>();
  for (const row of rows) {
    if (validSku(row.productSku)) productSkuCounts.set(row.productSku, (productSkuCounts.get(row.productSku) ?? 0) + 1);
    if (!validSku(row.artworkSku)) continue;
    if (!bySku.has(row.artworkSku)) bySku.set(row.artworkSku, []);
    bySku.get(row.artworkSku)!.push(row);
  }
  const files = await createDrive([folder]).list(folder.id);
  const groups = [...bySku].map(([sku, members]) => assessGroup(sku, members, files, config, folder, productSkuCounts));
  const byFile = new Map<string, typeof groups>();
  for (const group of groups) for (const id of unique([...group.ids, ...group.pinIds])) {
    if (!byFile.has(id)) byFile.set(id, []);
    byFile.get(id)!.push(group);
  }
  const sharedSources = [...byFile].filter(([, members]) => members.length > 1).flatMap(([fileId, members]) => {
    const first = members[0]!;
    const attributionConflicts = new Set(members.map(group => group.attributionValue).filter(value => value !== null)).size > 1;
    const possible = !attributionConflicts && first.submissions.length === 1 && first.contributors.length === 1 && first.artworkNames.length === 1 &&
      members.every(group => group.possibleOriginal && group.exactFile?.fileId === fileId && group.filenames.length === 1 &&
        group.parsed.some(({ notes }) => notes.ids.includes(fileId) && notes.filenames.includes(group.filenames[0]!) &&
          notes.submissions.includes(first.submissions[0]!) && notes.contributors.includes(first.contributors[0]!)) &&
        group.submissions.length === 1 && group.submissions[0] === first.submissions[0] &&
        group.contributors.length === 1 && group.contributors[0] === first.contributors[0] &&
        group.artworkNames.length === 1 && group.artworkNames[0] === first.artworkNames[0] &&
        !sharingConflicts.some(issue => group.issues.has(issue)));
    const status = possible ? 'SHARED_SOURCE_POSSIBLE' : 'SHARED_SOURCE_CONFLICT';
    for (const member of members) {
      member.issues.add(status);
      if (attributionConflicts) member.issues.add('SHARED_SOURCE_ATTRIBUTION_CONFLICT');
    }
    return !selected.length || members.some(member => selected.includes(member.artworkSku)) ?
      [{ fileId, filename: files.find(file => file.id === fileId)?.name ?? null, status,
        artworkSkus: members.map(member => member.artworkSku),
        productSkus: unique(members.flatMap(member => member.rows.flatMap(row => validSku(row.productSku) ? [row.productSku] : []))) }] : [];
  });
  const results = groups.filter(group => !selected.length || selected.includes(group.artworkSku)).map(group => ({
    artworkSku: group.artworkSku,
    businessApproval: 'present_in_master_input',
    sourceVerification: 'metadata_only',
    artworkNames: group.artworkNames,
    productSkus: unique(group.rows.flatMap(row => validSku(row.productSku) ? [row.productSku] : [])),
    rows: group.parsed.map(({ row, notes }) => ({ rowNumber: row.rowNumber, productSku: row.productSku,
      driveFileIds: notes.ids, originalFilenames: notes.filenames, submissionRecorded: notes.submissions.length > 0,
      contributorRecorded: notes.contributors.length > 0 })),
    candidates: group.candidates,
    existingOriginalPins: group.pins.map(pin => ({ folderId: pin.folderId, fileId: pin.fileId, version: pin.version,
      revisionId: pin.revisionId, recordedSha256: pin.sha256 })),
    attribution: { recorded: group.attributionRecorded, matchesMasterInput: group.attributionMatchesSheet,
      ...(group.companyAttribution ? { value: group.companyAttribution.value } : {}) },
    findings: [...group.issues].sort(),
  }));
  return { schemaVersion: 1, mode: 'read_only', executionAuthorized: false, folderId, folderFiles: files.length,
    scannedArtworkSkus: bySku.size, missingRequestedArtworkSkus: selected.filter(sku => !bySku.has(sku)),
    unresolvedArtworkSkuRows: rows.filter(row => !validSku(row.artworkSku)).map(row => row.rowNumber),
    sharedSources, results };
}
