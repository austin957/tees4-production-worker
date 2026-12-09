import { kittensStandingVersion, previousMatchingDriveVersion, standingVersionFingerprint } from './artwork-standing-version.js';
import type { StandingVersionEvidence } from './artwork-standing-version.js';
import { isDeepStrictEqual } from 'node:util';
import { resolve } from 'node:path';
import { lstatSync } from 'node:fs';
import { ArtworkUploadJournal } from './artwork-upload-journal.js';
import { integer, requiredText } from './config.js';
import type { DriveArtworkFile } from './google-drive-artwork.js';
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
      matchedPreviousVersion: previousMatchingDriveVersion(previous, file.id, file.version, file.revisionId, source.sha256) ?? null,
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

export function validateKittensStandingReferences(file: DriveArtworkFile, rows: readonly MasterInputArtworkRow[],
  records: ReturnType<typeof readArtworkConfig>['attributions']) {
  const { fileId, filename, artworkSkus, designer } = kittensStandingVersion;
  const shared = validateRebaselineReferences(artworkSkus[0], fileId, filename, rows, records, file.attributions);
  if (file.id !== fileId || file.name !== filename || shared.credit.value !== designer ||
      !isDeepStrictEqual(shared.sharedArtworkSkus.toSorted(), [...artworkSkus]) ||
      rows.some(row => !row.artworkSku && parseArtworkSourceNotes(row.notes).ids.includes(fileId))) {
    throw new WorkerError('ARTWORK_STANDING_VERSION_SHARED_SCOPE', 'Only the reviewed Adult and Youth Artwork SKUs with the verified designer are accepted.');
  }
  return shared;
}

// This operator command advances only the explicitly reviewed shared 4 → 6 metadata change.
export async function reconcileStandingArtworkVersion(values: Record<string, unknown>, env: NodeJS.ProcessEnv,
  clock = Date.now, readRows: (header: number, garmentHeader: string) => Promise<MasterInputArtworkRow[]> = readMasterInputArtworkCreditRows,
  createDrive = googleDriveArtwork, inspectOriginal = inspectSource) {
  const { fileId, filename, artworkSkus, designer, revisionId, sha256, fromVersion, toVersion } = kittensStandingVersion;
  const approve = values.approve === true;
  if (values['file-id'] !== fileId || (!approve && ['review-digest', 'approved-by', 'reason'].some(key => values[key] !== undefined))) {
    throw new WorkerError('ARTWORK_STANDING_VERSION_SCOPE', 'Use the exact shared-original file ID and supply approval arguments only with --approve.');
  }
  const configPath = requiredText(values.config ?? env.TEES4_PRODUCTION_ARTWORK_CONFIG, 'Reviewed artwork config');
  const config = readArtworkConfig(configPath);
  const policy = config.automaticProduction;
  const folder = config.folders.find(entry => entry.id === policy?.sourceFolderId && entry.slots.includes('original'));
  const authorization = policy?.standingSourceApproval;
  if (!folder?.driveId || authorization?.policy !== 'master-input-authorized-v1' || folder.driveId !== policy?.destination.driveId) {
    throw new WorkerError('ARTWORK_STANDING_VERSION_POLICY', 'Require the existing authorized original folder and standing policy.');
  }
  const folderId = folder.id;
  const journalPath = resolve(requiredText(env.TEES4_ARTWORK_UPLOAD_JOURNAL, 'Existing artwork upload journal path'));
  if (!lstatSync(journalPath, { throwIfNoEntry: false })?.isFile()) {
    throw new WorkerError('ARTWORK_RECONCILE_JOURNAL', 'Existing artwork upload journal is required.');
  }
  const journal = new ArtworkUploadJournal(journalPath, true);
  try {
    const originalApprovals = journal.standingSourceRecords(fileId);
    const authorizationDigest = mockupifyDigest(authorization);
    if (originalApprovals.length !== artworkSkus.length || originalApprovals.some(({ authorization: recorded, pin }, index) =>
        recorded !== authorizationDigest || pin.artworkSku !== artworkSkus[index] || pin.folderId !== folderId ||
        pin.fileId !== fileId || pin.slot !== 'original' || pin.version !== fromVersion ||
        pin.revisionId !== revisionId || pin.sha256 !== sha256 || pin.approvedBy !== authorization.approvedBy ||
        pin.evidence !== authorization.evidence)) {
      throw new WorkerError('ARTWORK_STANDING_VERSION_APPROVAL_REQUIRED', 'Both exact version-4 standing approvals must exist under the current policy.');
    }
    if (config.approvedLinks.some(pin => pin.slot === 'original' && (pin.fileId === fileId ||
          artworkSkus.some(sku => sku === pin.artworkSku))) ||
        artworkSkus.some(sku => journal.visualSourcePin(folderId, sku))) {
      throw new WorkerError('ARTWORK_STANDING_VERSION_PIN_CONFLICT', 'Resolve any manual or visual source approvals before changing standing evidence.');
    }
    if (journal.standingVersionTransition(folderId, fileId)) {
      throw new WorkerError('ARTWORK_STANDING_VERSION_ALREADY_RECONCILED', 'This version transition is already recorded.');
    }
    const previousFingerprint = standingVersionFingerprint(fileId, fromVersion, revisionId, sha256);
    const currentFingerprint = standingVersionFingerprint(fileId, toVersion, revisionId, sha256);
    if (artworkSkus.some(sku => {
      const observed = journal.sourceFingerprint(folderId, sku);
      return observed !== null && observed !== previousFingerprint && observed !== currentFingerprint;
    })) {
      throw new WorkerError('ARTWORK_STANDING_VERSION_OBSERVATION_CONFLICT', 'A linked SKU has a conflicting source observation.');
    }
    const header = values['header-row'] === undefined ? 1 : integer(Number(values['header-row']), 'Header row', 1, 1_000_000);
    const garmentHeader = requiredText(values['garment-header'] ?? 'Product', 'Garment header');
    const drive = createDrive([{ id: folderId, driveId: folder.driveId }]);
    const inspect = async (): Promise<StandingVersionEvidence> => {
      const [rows, files] = await Promise.all([readRows(header, garmentHeader), drive.list(folderId)]);
      const matching = files.filter(file => file.id === fileId || file.name === filename);
      const file = matching[0];
      if (matching.length !== 1 || !file || file.id !== fileId || file.name !== filename ||
          !isDeepStrictEqual(file.parents, [folderId]) || file.driveId !== folder.driveId ||
          file.revisionId !== revisionId || file.version !== toVersion) {
        throw new WorkerError('ARTWORK_STANDING_VERSION_SOURCE_MISMATCH', 'The authorized Drive file, head revision or target version does not match.');
      }
      const shared = validateKittensStandingReferences(file, rows, config.attributions);
      for (const { pin } of originalApprovals) {
        const current = locateArtworkOriginal(pin.artworkSku, rows.filter(row => row.artworkSku === pin.artworkSku), files,
          { ...pin, version: toVersion });
        if (current.issue || current.file?.id !== fileId || current.candidates.length !== 1) {
          throw new WorkerError('ARTWORK_STANDING_VERSION_CANDIDATE_CONFLICT', 'The exact source must pass the existing artwork identity and folder checks.');
        }
      }
      const source = await inspectOriginal(drive, folderId, file);
      if (source.issue || source.sha256 !== sha256 || source.image?.width !== 4000 || source.image.height !== 4000) {
        throw new WorkerError('ARTWORK_STANDING_VERSION_BYTES_MISMATCH', 'Require a freshly inspected 4000 × 4000 PNG with the exact approved SHA-256.');
      }
      return { folderId, driveId: folder.driveId, fileId, filename, revisionId, sha256, fromVersion, toVersion, designer,
        width: source.image.width, height: source.image.height, originals: originalApprovals,
        sheetDigest: mockupifyDigest(rows.filter(row => shared.sharedArtworkSkus.includes(row.artworkSku ?? ''))) };
    };
    const evidence = await inspect();
    const reviewDigest = mockupifyDigest(evidence);
    const report = { evidence, reviewDigest, artworkSkus, executionAuthorized: false, mayUpload: false };
    if (!approve) return { ...report, mode: 'read_only_preview' };
    const supplied = requiredText(values['review-digest'], 'Exact reviewed transition digest');
    const approvedBy = requiredText(values['approved-by'], 'Approving operator');
    const reason = requiredText(values.reason, 'Reconciliation rationale');
    if (supplied !== reviewDigest || approvedBy.length < 3 || reason.length < 12) {
      throw new WorkerError('ARTWORK_STANDING_VERSION_OPERATOR_APPROVAL', 'Supply the exact preview digest, operator name and rationale.');
    }
    if (mockupifyDigest(await inspect()) !== reviewDigest || !isDeepStrictEqual(config, readArtworkConfig(configPath))) {
      throw new WorkerError('ARTWORK_STANDING_VERSION_DRIFT', 'Drive, Master Input or the approved configuration changed during reconciliation.');
    }
    const approval = { approvedAt: clock(), approvedBy, reason };
    const writable = new ArtworkUploadJournal(journalPath, false, true);
    try {
      writable.recordStandingVersionTransition({ ...evidence, reviewDigest, ...approval });
    } finally { writable.close(); }
    return { ...report, mode: 'standing_version_reconciled', approval };
  } finally { journal.close(); }
}
