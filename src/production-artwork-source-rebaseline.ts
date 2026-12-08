import { isDeepStrictEqual } from 'node:util';
import { resolve } from 'node:path';
import { lstatSync } from 'node:fs';
import { ArtworkUploadJournal } from './artwork-upload-journal.js';
import { integer, requiredText } from './config.js';
import { googleDriveArtwork } from './google-drive-artwork.js';
import { readMasterInputArtworkCreditRows } from './google-sheets.js';
import type { MasterInputArtworkRow } from './google-sheets.js';
import { resolveMasterInputArtworkCredit } from './master-input-artwork-credit.js';
import { WorkerError } from './model.js';
import { mockupifyDigest } from './mockupify-writer-model.js';
import { readArtworkConfig } from './production-artwork-config.js';
import { assertSheetReference, inspectSource, locateArtworkOriginal } from './production-artwork-intake.js';
import { parseArtworkSourceNotes } from './production-artwork-source.js';

// Shared originals are permitted only when every linked SKU explicitly identifies the same
// file and filename, and all linked SKUs have identical verified designer credit.
export function validateRebaselineReferences(
  sku: string, fileId: string, filename: string,
  rows: readonly MasterInputArtworkRow[],
  records: ReturnType<typeof readArtworkConfig>['attributions'],
  driveCredits: readonly string[],
) {
  const linked = rows.filter(row => row.artworkSku && parseArtworkSourceNotes(row.notes).ids.includes(fileId));
  const skus = [...new Set(linked.map(row => row.artworkSku!))];
  const own = rows.filter(row => row.artworkSku === sku);
  if (!own.length || !skus.includes(sku)) {
    throw new WorkerError('ARTWORK_RECONCILE_REFERENCES', 'Target SKU has no explicit source reference.');
  }
  const ownerCredit = resolveMasterInputArtworkCredit(sku, rows, records, driveCredits);
  if (ownerCredit.status !== 'verified' || !ownerCredit.attribution) {
    throw new WorkerError('ARTWORK_RECONCILE_ATTRIBUTION', 'Target designer attribution is not verified.');
  }
  for (const linkedSku of skus) {
    const siblings = rows.filter(row => row.artworkSku === linkedSku);
    if (!siblings.every(row => {
      const refs = parseArtworkSourceNotes(row.notes);
      return !refs.invalidReference && refs.ids.length === 1 && refs.ids[0] === fileId &&
        refs.filenames.length === 1 && refs.filenames[0] === filename;
    })) {
      throw new WorkerError('ARTWORK_RECONCILE_REFERENCES', 'Each linked SKU must consistently reference the exact Drive file and filename.');
    }
    const credit = resolveMasterInputArtworkCredit(linkedSku, rows, records, driveCredits);
    if (credit.status !== 'verified' || credit.attribution?.value !== ownerCredit.attribution.value) {
      throw new WorkerError('ARTWORK_RECONCILE_SHARED_ATTRIBUTION', 'Shared original has incomplete or conflicting designer attribution.');
    }
  }
  return { sharedArtworkSkus: skus, credit: ownerCredit.attribution };
}

// An operator-only, per-SKU source reapproval. Never called by a scheduled artwork cycle.
export async function reconcileObservedArtworkSource(values: Record<string, unknown>, env: NodeJS.ProcessEnv,
  clock = Date.now, readRows = readMasterInputArtworkCreditRows, createDrive = googleDriveArtwork) {
  const sku = requiredText(values['artwork-sku'], 'Exact Artwork SKU');
  if (!/^[A-Za-z0-9_-]+$/u.test(sku)) throw new WorkerError('ARTWORK_RECONCILE_SKU', 'Supply an exact Artwork SKU.');
  const approve = values.approve === true;
  const config = readArtworkConfig(requiredText(values.config ?? env.TEES4_PRODUCTION_ARTWORK_CONFIG, 'Artwork config'));
  const policy = config.automaticProduction;
  if (!policy) throw new WorkerError('ARTWORK_RECONCILE_POLICY', 'Automatic artwork policy is required.');
  const folderId = policy.sourceFolderId;
  const scope = config.folders.find(folder => folder.id === folderId && folder.slots.includes('original'));
  if (!scope) throw new WorkerError('ARTWORK_RECONCILE_POLICY', 'Original folder is not in the approved configuration.');
  const journalPath = resolve(requiredText(env.TEES4_ARTWORK_UPLOAD_JOURNAL, 'Existing artwork journal path'));
  if (!lstatSync(journalPath, { throwIfNoEntry: false })?.isFile()) {
    throw new WorkerError('ARTWORK_RECONCILE_JOURNAL', 'Existing artwork upload journal is required.');
  }
  const journal = new ArtworkUploadJournal(journalPath, !approve);
  try {
    const previous = journal.sourceFingerprint(folderId, sku);
    if (!previous) throw new WorkerError('ARTWORK_RECONCILE_NO_OBSERVATION', 'No prior source fingerprint exists.');
    const queue = journal.sourceReviews(sku, 100).filter(row => row.issue === 'ARTWORK_SOURCE_CHANGED_SINCE_DISCOVERY');
    if (!queue.length) throw new WorkerError('ARTWORK_RECONCILE_NOT_QUEUED', 'A current source-change review is required.');
    if (config.approvedLinks.some(pin => pin.artworkSku === sku) || journal.visualSourcePin(folderId, sku) ||
        journal.standingSourceApproval(folderId, sku)) {
      throw new WorkerError('ARTWORK_RECONCILE_EXISTING_PIN', 'Existing source approvals must be reviewed separately.');
    }
    const header = values['header-row'] === undefined ? 1 :
      integer(Number(values['header-row']), 'Header row', 1, 1_000_000);
    const garmentHeader = requiredText(values['garment-header'] ?? 'Product', 'Garment header');
    const read = () => readRows(header, garmentHeader);
    const rows = await read();
    const siblings = rows.filter(row => row.artworkSku === sku);
    if (!siblings.length || siblings.some(row => row.completion !== null)) {
      throw new WorkerError('ARTWORK_RECONCILE_SHEET', 'Current incomplete Master Input assignments are required.');
    }
    const drive = createDrive([{ id: folderId, driveId: scope.driveId }]);
    const files = await drive.list(folderId);
    const found = locateArtworkOriginal(sku, siblings, files);
    if (found.issue || !found.file || found.candidates.length !== 1) {
      throw new WorkerError('ARTWORK_RECONCILE_CANDIDATE', 'Only one exact unambiguous original is accepted.');
    }
    const file = found.file;
    assertSheetReference(siblings, file);
    const references = validateRebaselineReferences(sku, file.id, file.name, rows, config.attributions, file.attributions);
    const source = await inspectSource(drive, folderId, file);
    if (source.issue || !source.sha256 || !source.image || !file.version || !file.revisionId) {
      throw new WorkerError('ARTWORK_RECONCILE_SOURCE', 'Original image is not completely verified.');
    }
    const current = mockupifyDigest([file.id, file.version, file.revisionId, source.sha256]);
    if (previous === current) {
      throw new WorkerError('ARTWORK_RECONCILE_UNCHANGED', 'Source already matches historical observation.');
    }
    const sheetDigest = mockupifyDigest(rows.filter(row => references.sharedArtworkSkus.includes(row.artworkSku ?? '')));
    const preview = { mode: approve ? 'approved_source_reconciliation' : 'read_only_preview',
      artworkSku: sku, folderId, previousFingerprint: previous, currentFingerprint: current,
      fileId: file.id, filename: file.name, version: file.version, revisionId: file.revisionId,
      sha256: source.sha256, width: source.image.width, height: source.image.height,
      sheetRows: siblings.map(row => row.sourceRow), sharedArtworkSkus: references.sharedArtworkSkus,
      sheetDigest, designer: references.credit.value,
      mayUpload: false };
    if (!approve) return preview;
    const expected = requiredText(values['expected-current-fingerprint'], 'Expected current fingerprint');
    const approvedBy = requiredText(values['approved-by'], 'Approver identity');
    const reason = requiredText(values.reason, 'Reapproval rationale');
    if (!/^[a-f0-9]{64}$/u.test(expected) || expected !== current || reason.length < 12 || approvedBy.length < 3) {
      throw new WorkerError('ARTWORK_RECONCILE_OPERATOR_APPROVAL', 'Explicit current fingerprint, approver, and meaningful rationale are required.');
    }
    const [freshRows, freshFiles] = await Promise.all([read(), drive.list(folderId)]);
    const freshSiblings = freshRows.filter(row => row.artworkSku === sku);
    const freshSharedRows = freshRows.filter(row => references.sharedArtworkSkus.includes(row.artworkSku ?? ''));
    const originalSharedRows = rows.filter(row => references.sharedArtworkSkus.includes(row.artworkSku ?? ''));
    const updated = freshFiles.find(entry => entry.id === file.id);
    if (!isDeepStrictEqual(freshSiblings, siblings) || !isDeepStrictEqual(freshSharedRows, originalSharedRows) || !updated ||
        !isDeepStrictEqual([updated.id, updated.version, updated.revisionId, updated.name],
          [file.id, file.version, file.revisionId, file.name]) ||
        freshFiles.filter(entry => entry.name === file.name).length !== 1) {
      throw new WorkerError('ARTWORK_RECONCILE_DRIFT', 'Master Input or Drive metadata changed during approval.');
    }
    validateRebaselineReferences(sku, file.id, file.name, freshRows, config.attributions, updated.attributions);
    const freshSource = await inspectSource(drive, folderId, updated);
    if (freshSource.issue || freshSource.sha256 !== source.sha256) {
      throw new WorkerError('ARTWORK_RECONCILE_DRIFT', 'Source bytes changed during approval.');
    }
    journal.reconcileSourceFingerprint({ now: clock(), folderId, artworkSku: sku, previous, current,
      fileId: file.id, version: file.version, revisionId: file.revisionId, sha256: source.sha256,
      approvedBy, reason, sheetDigest });
    return preview;
  } finally { journal.close(); }
}
