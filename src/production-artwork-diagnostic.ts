import { artworkName, classifyArtwork } from './artwork-classification.js';
import { artworkSnapshotDigest } from './artwork-evidence-storage.js';
import { integer, requiredText } from './config.js';
import { googleDriveArtwork, isDriveArtworkEntry } from './google-drive-artwork.js';
import { WorkerError } from './model.js';
import { activeArtworkAssignments, artworkMatchReasons, artworkSlotMetadataConflicts, artworkSourceStems, checkArtworkLink, pendingArtworkAssignments, skuToken } from './production-artwork.js';
import { readArtworkConfig } from './production-artwork-config.js';
import type { ProductionQueue } from './production-queue.js';

function formatKey(name: string) {
  return name.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, '');
}

function reviewKeys(stem: string) {
  const key = formatKey(stem);
  const suffix = /[\s_-]+(?:copy|final|v\d+|\(\d+\))$/iu;
  const withoutSuffix = stem.normalize('NFKC').trim().replace(suffix, '');
  const copyKey = formatKey(withoutSuffix);
  return { key, copyKey: copyKey === key ? '' : copyKey };
}

function sampleName(name: string) {
  // Keep formatting clues while removing addresses, long identifiers and control characters.
  const redacted = name.toWellFormed().normalize('NFC').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/(?:https?:\/\/|www\.)[^\s]+/giu, '[link]')
    .replace(/[\p{L}\p{N}.+_-]+@[\p{L}\p{N}.-]+/gu, '[email]')
    .replace(/\p{Nd}{4,}/gu, '[number]')
    .replace(/[A-Za-z0-9_-]{20,}/g, '[identifier]');
  const characters = [...redacted];
  return characters.length <= 80 ? redacted : characters.slice(0, 79).join('') + '…';
}

export async function runArtworkDiagnostic(values: Record<string, unknown>, env: NodeJS.ProcessEnv, queue: ProductionQueue | undefined,
  createDrive = googleDriveArtwork) {
  const snapshot = queue?.snapshot();
  if (!queue || !snapshot || snapshot.scan?.status !== 'complete' || snapshot.coverage?.complete !== true) {
    throw new WorkerError('ARTWORK_DIAGNOSTIC_QUEUE_REQUIRED', 'Use the scratch queue with a completed catalog snapshot.');
  }
  const config = readArtworkConfig(requiredText(values.config ?? env.TEES4_PRODUCTION_ARTWORK_CONFIG,
    'TEES4_PRODUCTION_ARTWORK_CONFIG or --config'));
  const folderId = requiredText(values['folder-id'], 'Authorized original Drive folder ID');
  const folder = config.folders.find(entry => entry.id === folderId && entry.slots.includes('original'));
  if (!folder) {
    throw new WorkerError('ARTWORK_DIAGNOSTIC_FOLDER', 'Choose one original or mixed folder in the reviewed artwork configuration.');
  }
  const limit = values['sample-limit'] === undefined ? 5 : integer(typeof values['sample-limit'] === 'string' &&
    /^\d+$/.test(values['sample-limit']) ? Number(values['sample-limit']) : NaN, 'Diagnostic sample limit', 1, 10);
  const sources = queue.readSourceObservations(snapshot.items.flatMap(item => item.source ? [item.source.digest] : []));
  const assignments = activeArtworkAssignments(snapshot, sources, config);
  const sourceHeld = pendingArtworkAssignments(snapshot, sources, config).filter(({ item, row }) =>
    item.state === 'AWAITING_SOURCE' && item.issues.includes('MISSING_ARTWORK_OR_GARMENT_DETAILS') &&
    item.source?.kind === 'live' && item.source.rowNumbers.length === 1 && row?.sourceRow === item.source.rowNumbers[0] &&
    !item.potentialDuplicate && !!item.artworkSku && row?.completion === null && !row.sheetArtworkName?.trim());
  const bySku = new Map<string, {
    rows: number[]; rawNames: Set<string>; names: Set<string>; reviewNames: Set<string>; token: RegExp; missingNames: number;
    original: boolean; unclassified: boolean; otherSlot: boolean; hits: number; hints: { file: string; kind: string }[];
  }>();
  const pinIssues = new Map<string, number>();
  const pinsByFile = new Map<string, Map<string, typeof config.approvedLinks[number]>>();
  for (const pin of config.approvedLinks.filter(pin => pin.folderId === folderId)) {
    const pins = pinsByFile.get(pin.fileId) ?? new Map();
    // Match the discovery path's first explicit link for each file and Artwork SKU.
    if (!pins.has(pin.artworkSku)) pins.set(pin.artworkSku, pin);
    pinsByFile.set(pin.fileId, pins);
  }
  for (const { item, row } of assignments) {
    const sku = item.artworkSku!;
    let group = bySku.get(sku);
    if (!group) {
      group = { rows: [], rawNames: new Set(), names: new Set(), reviewNames: new Set(), token: skuToken(sku), missingNames: 0,
        original: false, unclassified: false, otherSlot: false, hits: 0, hints: [] };
      bySku.set(sku, group);
    }
    group.rows.push(row!.sourceRow);
    const name = row!.sheetArtworkName;
    if (name && artworkName(name).trim()) {
      group.rawNames.add(name);
      const stem = artworkName(name);
      group.names.add(stem);
      const key = formatKey(stem);
      if (key) group.reviewNames.add(key);
    } else {
      group.missingNames++;
    }
  }

  const listed = await createDrive([folder]).list(folderId);
  const files = listed.filter(isDriveArtworkEntry).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const totals = { eligibleFiles: files.length, pngFiles: 0, exactFilenameFiles: 0, exactStemFiles: 0,
    matchedFiles: 0, unmatchedFiles: 0, unmatchedPngFiles: 0, unmatchedFilesWithNamingHints: 0,
    matchedOriginalFiles: 0, matchedUnclassifiedFiles: 0 };
  const unmatchedFiles: { name: string; png: boolean; namingHint: boolean }[] = [];
  const fileList = values['list-files'] === true ? [] as { name: string; png: boolean; match: string; namingHint: boolean }[] : null;
  for (const file of files) {
    const png = file.mimeType === 'image/png';
    if (png) totals.pngFiles++;
    const stem = artworkName(file.name);
    const sourceStems = artworkSourceStems(folder, stem);
    const { key, copyKey } = reviewKeys(stem);
    let matched = false;
    let namingHint = false;
    let exactFilename = false;
    let exactStem = false;
    let original = false;
    let unclassified = false;
    for (const [sku, group] of bySku) {
      if (group.rawNames.has(file.name)) exactFilename = true;
      if (group.names.has(stem)) exactStem = true;
      const pin = pinsByFile.get(file.id)?.get(sku) ?? null;
      const reasons = artworkMatchReasons(group, sku, file, stem, sourceStems, pin);
      if (reasons.length) {
        matched = true;
        group.hits++;
        const issue = pin && checkArtworkLink({ file, artworkSku: sku, sha256: null }, pin);
        if (issue) pinIssues.set(issue, (pinIssues.get(issue) ?? 0) + 1);
        const classification = classifyArtwork(folder, file, pin, null);
        if (classification.slot === null || artworkSlotMetadataConflicts(file, classification.slot)) {
          group.unclassified = unclassified = true;
        } else if (classification.slot === 'original') {
          group.original = original = true;
        } else {
          group.otherSlot = true;
        }
        continue;
      }
      const formatMatch = group.reviewNames.has(key);
      if (formatMatch || group.reviewNames.has(copyKey)) {
        namingHint = true;
        if (group.hints.length < 2) group.hints.push({ file: sampleName(file.name),
          kind: formatMatch ? 'case_spacing_or_punctuation' : 'possible_copy_or_export_suffix' });
      }
    }
    if (fileList) fileList.push({ name: sampleName(file.name), png, namingHint,
      match: original ? 'original_candidate' : unclassified ? 'found_unclassified' : matched ? 'other_slot_only' : 'unmatched' });
    if (exactFilename) totals.exactFilenameFiles++;
    if (exactStem) totals.exactStemFiles++;
    if (original) totals.matchedOriginalFiles++;
    if (unclassified) totals.matchedUnclassifiedFiles++;
    if (matched) {
      totals.matchedFiles++;
    } else {
      totals.unmatchedFiles++;
      if (png) totals.unmatchedPngFiles++;
      if (namingHint) totals.unmatchedFilesWithNamingHints++;
      if (unmatchedFiles.length < limit) unmatchedFiles.push({ name: sampleName(file.name), png, namingHint });
    }
  }

  const byDiagnosis = { original_candidate: 0, found_unclassified: 0, other_slot_only: 0,
    likely_filename_mismatch: 0, missing_source_name: 0, no_file_evidence_in_folder: 0 };
  const affectedAssignments = [];
  for (const group of bySku.values()) {
    const diagnosis = group.original ? 'original_candidate' : group.unclassified ? 'found_unclassified' :
      group.otherSlot ? 'other_slot_only' : group.hints.length ? 'likely_filename_mismatch' :
      !group.names.size ? 'missing_source_name' : 'no_file_evidence_in_folder';
    byDiagnosis[diagnosis]++;
    if (diagnosis !== 'original_candidate' && affectedAssignments.length < limit) {
      affectedAssignments.push({ diagnosis, assignmentCount: group.rows.length, sheetRows: group.rows.slice(0, 3),
        cachedNames: [...group.rawNames].slice(0, 2).map(sampleName), exactCandidates: group.hits, hints: group.hints });
    }
  }
  if (artworkSnapshotDigest(snapshot) !== artworkSnapshotDigest(queue.snapshot())) {
    throw new WorkerError('ARTWORK_QUEUE_CHANGED', 'The scratch queue changed during the folder diagnostic.');
  }
  const groups = [...bySku.values()];
  return {
    schemaVersion: 1, mode: 'read_only', executionAuthorized: false, folderId,
    scan: { run: snapshot.scan.run, finishedAt: snapshot.scan.finishedAt },
    totals, activeAssignments: assignments.length, artworkSkus: bySku.size,
    assignmentsMissingSourceNames: groups.reduce((count, group) => count + group.missingNames, 0),
    artworkSkusWithoutSourceNames: groups.filter(group => !group.names.size).length,
    artworkSkusWithConflictingSourceNames: groups.filter(group => group.names.size > 1).length,
    sourceHeldAssignmentsMissingNames: sourceHeld.length,
    sourceHeldArtworkSkusMissingNames: new Set(sourceHeld.map(({ item }) => item.artworkSku)).size,
    observedPinIssues: Object.fromEntries(pinIssues),
    byDiagnosis, ...(fileList ? { files: fileList } : {}), samples: { unmatchedFiles, affectedAssignments,
      sourceHeldRows: sourceHeld.slice(0, limit).map(({ row }) => row!.sourceRow) },
  };
}
