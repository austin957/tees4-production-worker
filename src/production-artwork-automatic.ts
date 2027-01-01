import { previousMatchingDriveVersion, standingVersionFingerprint } from './artwork-standing-version.js';
import { validateKittensStandingReferences, validateRebaselineReferences } from './production-artwork-source-rebaseline.js';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { RunBatchStage } from './batch-stages.js';
import { artworkDeadline } from './artwork-network.js';
import { artworkStages } from './artwork-progress.js';
import type { ArtworkProgress } from './artwork-progress.js';
import { conflictingDriveCredit } from './artwork-attribution.js';
import type { ArtworkUploadClaim, ArtworkUploadJournal } from './artwork-upload-journal.js';
import { resolveMasterInputArtworkCredit } from './master-input-artwork-credit.js';
import type { MasterInputArtworkRow } from './google-sheets.js';
import type { DriveArtworkFile, googleDriveArtwork } from './google-drive-artwork.js';
import { maxArtworkBytes } from './google-drive-artwork.js';
import { destinationArtworkUpload, driveArtworkNameKey, driveCreateReserveMs } from './google-drive-artwork-upload.js';
import type { ArtworkCreateWriter } from './google-drive-artwork-upload.js';
import { mockupifyDigest } from './mockupify-writer-model.js';
import { WorkerError } from './model.js';
import { checkArtworkLink, verifyLocalArtworkSource } from './production-artwork.js';
import type { ApprovedArtworkLink, ArtworkConfig, ArtworkVariation } from './production-artwork-config.js';
import { assertSheetReference, artworkSourceQuality, inspectSource, resolveOriginal, standingSourcePin } from './production-artwork-intake.js';
import type { SourceInspection } from './production-artwork-intake.js';
import { parseArtworkSourceNotes } from './production-artwork-source.js';
import { assertProductionWindow, ProductionWriteDeferred } from './production-schedule.js';
import { resizeProductionArtwork } from './production-artwork-resize.js';
import { discoveryIssue, hasNearbyShopifyEvidence, hasRecordedMockupifyOperation, nearbyEvidence } from './production-preparation.js';
import type { ProductionQueue } from './production-queue.js';
import type { ProductionRegistry } from './production-registry.js';
import { masterInput } from './sheets.js';
import { starsRow15 } from './stars-supervised.js';

type Drive = ReturnType<typeof googleDriveArtwork>;
type Snapshot = ReturnType<ProductionQueue['snapshot']>;
type UploadPlan = ReturnType<ReturnType<typeof destinationArtworkUpload>['plan']>;
type Assignment = { row: MasterInputArtworkRow; productSku: string; variation: ArtworkVariation };
type Group = { artworkSku: string; variation: ArtworkVariation; assignments: Assignment[] };
type Readiness = { snapshot: Snapshot; registry: ProductionRegistry };
type Blocker = { rowNumber: number; productSku: string | null; artworkSku: string | null; issue: string };
type Reconciliation = { status: 'REUSED' | 'UPLOADED'; driveFileId: string } | { status: 'READY' | 'RETRY_WAIT'; retryAt?: number };
// Owner-designated historical test designs, excluded by Artwork SKU even if sheet rows move.
const excludedTestArtworkSkus = new Set(['9412568726', '1872146404', '8951008594', '2476119646', '6389032815']);
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const stop = (code: string, message: string): never => { throw new WorkerError(code, message); };

function supervisedRow({ notes: _notes, ledgerCredits: _credits, ...row }: MasterInputArtworkRow) {
  return row;
}

function assignmentPlan(rows: MasterInputArtworkRow[], { snapshot, registry }: Readiness, config: ArtworkConfig,
  now: number, selected?: string, standingAdmission = false) {
  const scanIssue = discoveryIssue(snapshot, now);
  const itemsBySku = new Map(snapshot.items.filter(item => item.productSku !== null).map(item => [item.productSku, item]));
  const counts = new Map<string | null, number>();
  for (const row of rows) counts.set(row.productSku, (counts.get(row.productSku) ?? 0) + 1);
  const groups = new Map<string, Group>();
  const blockers: Blocker[] = [];
  for (const row of rows) {
    const { productSku, artworkSku, sourceRow, completion } = row;
    if (selected && artworkSku !== selected || !productSku && !artworkSku && !row.sheetArtworkName) continue;
    const block = (issue: string) => blockers.push({ rowNumber: sourceRow, productSku, artworkSku, issue });
    if (sourceRow < 12) { block('PROTECTED_SHEET_ROW'); continue; }
    if (!standingAdmission && artworkSku && excludedTestArtworkSkus.has(artworkSku)) { block('PROTECTED_TEST_ARTWORK_SKU'); continue; }
    if (!standingAdmission && sourceRow === starsRow15.row || productSku === starsRow15.productSku || completion !== null) { block('PROTECTED_COMPLETED_PRODUCT'); continue; }
    if (!productSku || productSku.trim() !== productSku || counts.get(productSku) !== 1 || !artworkSku) {
      block('ARTWORK_ASSIGNMENT_IDENTITY'); continue;
    }
    if (scanIssue) { block(scanIssue); continue; }
    const item = itemsBySku.get(productSku);
    if (!item || item.artworkSku !== artworkSku || item.source?.kind !== 'live' ||
        !isDeepStrictEqual(item.source.rowNumbers, [sourceRow]) ||
        item.source.digest !== mockupifyDigest([masterInput, [supervisedRow(row)]])) {
      block('ARTWORK_ASSIGNMENT_SCAN_MISMATCH'); continue;
    }
    const evidence = nearbyEvidence(item, registry);
    if (item.state !== 'AWAITING_EXPORT' || item.exportAssessment !== 'NO_MATCH_IN_COMPLETE_SCAN' ||
        hasNearbyShopifyEvidence(item, evidence) || hasRecordedMockupifyOperation(evidence.journals) || evidence.dispatches.length) {
      block('ARTWORK_EXISTING_PRODUCT_OR_DISPATCH'); continue;
    }
    const variation = config.garmentVariations.get(row.garment ?? '');
    if (!variation) { block('ARTWORK_GARMENT_MAPPING_REQUIRED'); continue; }
    const key = JSON.stringify([artworkSku, variation]);
    const group = groups.get(key) ?? { artworkSku, variation, assignments: [] };
    group.assignments.push({ row, productSku, variation });
    groups.set(key, group);
  }
  return { groups, blockers };
}

type FinishedArtwork = Pick<UploadPlan, 'destination' | 'name' | 'artworkSku' | 'variation' | 'outputSha256'>;
export type VerifiedArtwork = Omit<FinishedArtwork, 'destination'> & { driveFileId: string };

async function verifyDestination(drive: Drive, plan: FinishedArtwork, expectedId?: string | null, requireExisting = false) {
  const files = await drive.list(plan.destination.id, true);
  const matches = files.filter(file => driveArtworkNameKey(file.name) === driveArtworkNameKey(plan.name) || file.id === expectedId);
  if (!matches.length) {
    if (requireExisting) stop('ARTWORK_VERIFIED_FILE_MISSING', 'The previously verified output is missing from the destination.');
    return null;
  }
  const file = matches[0]!;
  if (matches.length !== 1 || file.name !== plan.name || file.mimeType !== 'image/png' || expectedId && file.id !== expectedId ||
      file.artworkSkus.some(sku => sku !== plan.artworkSku) || file.artworkRoles.some(role => role !== 'production') ||
      file.artworkVariations.some(variation => variation !== plan.variation)) {
    stop('ARTWORK_DESTINATION_CONFLICT', 'The finished folder has a conflicting file, name, or prior create ID.');
  }
  const before = await drive.stat(plan.destination.id, file.id);
  if (!isDeepStrictEqual(before, file)) stop('ARTWORK_DESTINATION_CHANGED', 'The destination file changed during verification.');
  const bytes = await drive.download(plan.destination.id, before);
  const after = await drive.stat(plan.destination.id, file.id);
  if (!isDeepStrictEqual(before, after)) {
    stop('ARTWORK_DESTINATION_CHECKSUM', 'The destination file changed during readback.');
  }
  if (sha256(bytes) !== plan.outputSha256) {
    // A just-created Drive file can temporarily return inconsistent readback bytes.
    // Recheck the SAME file, with unchanged metadata, before failing closed.
    // Never retry the create as a response to a checksum discrepancy.
    const beforeRetry = await drive.stat(plan.destination.id, file.id);
    if (!isDeepStrictEqual(before, beforeRetry)) {
      stop('ARTWORK_DESTINATION_CHECKSUM', 'The destination file changed before checksum retry.');
    }
    const retryBytes = await drive.download(plan.destination.id, beforeRetry);
    const afterRetry = await drive.stat(plan.destination.id, file.id);
    if (!isDeepStrictEqual(beforeRetry, afterRetry) || sha256(retryBytes) !== plan.outputSha256) {
      stop('ARTWORK_DESTINATION_CHECKSUM', 'The destination file did not match the generated PNG checksum after a bounded readback retry.');
    }
  }
  return file.id;
}

export async function verifyExistingArtwork(drive: Drive, destination: FinishedArtwork['destination'], artwork: VerifiedArtwork) {
  await verifyDestination(drive, { destination, ...artwork }, artwork.driveFileId, true);
  return { ...artwork, status: 'REUSED' as const };
}

function artworkClaimKey(destination: FinishedArtwork['destination'], name: string) {
  return JSON.stringify([destination.driveId, destination.id, driveArtworkNameKey(name)]);
}

async function deliver(options: { plan: UploadPlan; drive: Drive; bytes: Buffer; journal: ArtworkUploadJournal;
  writer?: ArtworkCreateWriter | undefined; clock: () => number; assertCurrent: () => Promise<void>; knownOutput?: VerifiedArtwork | undefined; stage: RunBatchStage }): Promise<Reconciliation> {
  const { plan, drive, bytes, journal, writer, clock, assertCurrent, knownOutput, stage } = options;
  const key = artworkClaimKey(plan.destination, plan.name);
  let claim = journal.read(key);
  const verifyClaim = (current: ArtworkUploadClaim | undefined) => {
    const expectedId = current?.verifiedId ?? current?.reservedId;
    // An already verified create may have an older operation ID when a Drive
    // version changes without changing the approved source bytes. Reuse only
    // after verifyDestination checks the exact file, name, and output checksum.
    // An unfinished claim remains bound to its original operation ID.
    if (current && current.operationId !== plan.operationId && !current.verifiedId ||
        knownOutput && (knownOutput.outputSha256 !== plan.outputSha256 || expectedId && expectedId !== knownOutput.driveFileId)) {
      stop('ARTWORK_UPLOAD_CLAIM_CONFLICT', 'A different approved source or output already claimed this finished filename.');
    }
    return verifyDestination(drive, plan, knownOutput?.driveFileId ?? expectedId, !!(knownOutput || current?.verifiedId));
  };
  const existing = await stage('DESTINATION_RECONCILIATION', () => verifyClaim(claim));
  if (existing) {
    // Preserve the successful historical operation receipt when reusing it.
    if (writer && (!claim?.verifiedId || claim.operationId === plan.operationId)) {
      await stage('JOURNAL_VERIFIED_OUTPUT_COMMIT', () => journal.verify(key, plan.operationId, existing));
    }
    return { status: claim?.reservedId && !claim.verifiedId ? 'UPLOADED' : 'REUSED', driveFileId: existing };
  }
  if (!writer) return { status: 'READY' };
  if (claim && claim.retryAt > clock()) return { status: 'RETRY_WAIT', retryAt: claim.retryAt };

  assertProductionWindow(clock(), driveCreateReserveMs);
  if (!claim) {
    const reservedId = await stage('DRIVE_RESERVE_FILE_ID', () => writer.reserveId());
    claim = await stage('JOURNAL_RESERVED_ID_COMMIT', () => journal.reserve(key, plan.operationId, reservedId));
  }
  await stage('RECHECK_SOURCE_AND_SHEET', assertCurrent);
  const reconciled = await stage('DESTINATION_RECHECK', () => verifyClaim(claim));
  if (reconciled) {
    await stage('JOURNAL_VERIFIED_OUTPUT_COMMIT', () => journal.verify(key, plan.operationId, reconciled));
    return { status: claim.reservedId && !claim.verifiedId ? 'UPLOADED' : 'REUSED', driveFileId: reconciled };
  }
  const attempt = claim;
  const reservedId = attempt.reservedId;
  if (!reservedId || !await stage('JOURNAL_UPLOAD_ATTEMPT_COMMIT', () => {
    assertProductionWindow(clock(), driveCreateReserveMs);
    return journal.beginAttempt(key, attempt, clock());
  })) {
    return { status: 'RETRY_WAIT' };
  }

  let writeIssue: WorkerError | null = null;
  try {
    await stage('DRIVE_UPLOAD', () => {
      assertProductionWindow(clock(), driveCreateReserveMs);
      return writer.create(reservedId, plan, bytes);
    });
  } catch (error) {
    if (!(error instanceof WorkerError)) throw error;
    writeIssue = error;
  }
  const created = await stage('DESTINATION_READBACK_VERIFICATION', () => verifyClaim(claim));
  if (!created) {
    if (writeIssue) throw writeIssue;
    return stop('ARTWORK_UPLOAD_READBACK_PENDING', 'Drive has not returned the reserved file in a complete destination listing.');
  }
  await stage('JOURNAL_VERIFIED_OUTPUT_COMMIT', () => journal.verify(key, plan.operationId, created));
  return { status: 'UPLOADED', driveFileId: created };
}

export async function runAutomaticArtwork(options: {
  config: ArtworkConfig; readRows: () => Promise<MasterInputArtworkRow[]>; readiness: () => Readiness; drive: Drive;
  journal: ArtworkUploadJournal; clock: () => number; writer?: ArtworkCreateWriter | undefined; selected?: string | undefined;
  selectedVariation?: ArtworkVariation;
  standingAdmission?: boolean;
  knownOutput?: VerifiedArtwork | undefined; verifySchedule?: (() => Promise<unknown>) | undefined; progress?: ArtworkProgress | undefined;
  groupDeadline?: number | undefined;
}) {
  const { config, readRows, readiness, journal, clock, writer, selected, knownOutput, verifySchedule, progress, groupDeadline } = options;
  const phase = artworkStages(progress);
  const drive = options.drive;
  const policy = config.automaticProduction;
  if (!policy || policy.filenameTemplate !== '{ArtworkSKU}.png' && policy.filenameTemplate !== '{ArtworkSKU}-{Variation}.png') {
    return stop('ARTWORK_AUTOMATIC_CONFIGURATION', 'Configure the approved original and finished folders and the standard production filename.');
  }
  const startedAt = clock();
  const report = { mode: writer ? 'drive_create_only' : 'dry_run', selectedArtworkSku: selected ?? null, startedAt, blockers: [] as Blocker[], results: [] as unknown[], scheduleVerification: null as unknown };
  try {
    if (verifySchedule) report.scheduleVerification = await phase('VERIFY_SCHEDULED_ACCESS', verifySchedule);
    const rows = await phase('SHEETS_ARTWORK_AND_CREDIT_READ', readRows);
    const { groups, blockers } = await phase('SOURCE_DISCOVERY', (_signal, count) => {
      const plan = assignmentPlan(rows, readiness(), config, clock(), selected, options.standingAdmission);
      count({ rows: rows.length, eligibleGroups: plan.groups.size, blockedRows: plan.blockers.length });
      return plan;
    });
    report.blockers = blockers;
    // One SKU-only filename cannot represent multiple size-specific PNG bytes.
    // Hold every conflicting variation before any upload claim or Drive create.
    const variationsBySku = new Map<string, Set<ArtworkVariation>>();
    for (const group of groups.values()) {
      const sizes = variationsBySku.get(group.artworkSku) ?? new Set<ArtworkVariation>();
      sizes.add(group.variation);
      variationsBySku.set(group.artworkSku, sizes);
    }
    for (const [key, group] of groups) {
      if (policy.filenameTemplate === '{ArtworkSKU}.png' && (variationsBySku.get(group.artworkSku)?.size ?? 0) > 1) {
        for (const assignment of group.assignments) blockers.push({ rowNumber: assignment.row.sourceRow,
          productSku: assignment.productSku, artworkSku: group.artworkSku, issue: 'ARTWORK_FILENAME_VARIATION_COLLISION' });
        groups.delete(key);
      }
    }
    // Do not create a SKU-only duplicate beside a legacy size-suffixed output.
    // Existing Drive file IDs and upload journal claims are never renamed or rewritten.
    const finishedFiles = policy.filenameTemplate === '{ArtworkSKU}.png' && groups.size ?
      await phase('DRIVE_LEGACY_OUTPUT_LIST', () => drive.list(policy.destination.id, true)) : [];
    for (const [key, group] of groups) {
      const legacyNames = ['Adult', 'Youth', 'Toddler', 'Infant'].map(size =>
        driveArtworkNameKey(`${group.artworkSku}-${size}.png`));
      if (finishedFiles.some(file => legacyNames.includes(driveArtworkNameKey(file.name)))) {
        for (const assignment of group.assignments) blockers.push({ rowNumber: assignment.row.sourceRow,
          productSku: assignment.productSku, artworkSku: group.artworkSku, issue: 'ARTWORK_LEGACY_OUTPUT_REVIEW_REQUIRED' });
        groups.delete(key);
      }
    }
    // One complete original inventory per cycle. Each approved source is independently rechecked around its download.
    let inventory: Promise<DriveArtworkFile[]> | undefined;
    const list = () => inventory ??= phase('DRIVE_ORIGINAL_FOLDER_LIST', () => drive.list(policy.sourceFolderId));
    const inspected = new Map<string, Promise<SourceInspection>>();
    const inspect = (file: DriveArtworkFile, reader: Drive) => {
      let pending = inspected.get(file.id);
      if (!pending) {
        const metadataDigest = mockupifyDigest(file);
        const saved = journal.sourceInspection(policy.sourceFolderId, file.id, metadataDigest);
        pending = saved ? Promise.resolve(saved) : inspectSource(reader, policy.sourceFolderId, file).then(inspection => {
          // Cache inspection evidence for the queue. Delivery independently checks the source bytes against its pin.
          if (inspection.sha256) journal.recordSourceInspection(policy.sourceFolderId, file.id, metadataDigest, inspection);
          return inspection;
        });
        inspected.set(file.id, pending);
      }
      return pending;
    };
    const fingerprint = (file: DriveArtworkFile, checksum: string) => standingVersionFingerprint(file.id, file.version!, file.revisionId!, checksum);
    const authorization = policy.standingSourceApproval;
    const authorizationDigest = authorization ? mockupifyDigest(authorization) : null;
    const explicitReferences = new Map<string, Set<string>>();
    for (const row of rows) if (row.artworkSku) {
      for (const id of parseArtworkSourceNotes(row.notes).ids) {
        const skus = explicitReferences.get(id) ?? new Set<string>();
        skus.add(row.artworkSku);
        explicitReferences.set(id, skus);
      }
    }
    const deliveryGroups = [...groups];
    if (groupDeadline !== undefined) {
      // Scheduled uploads use a SKU-only filename. Prioritize unverified outputs
      // on the next run, while retaining ordinary Drive readback for reused files.
      const verified = new Set(deliveryGroups.filter(([, group]) =>
        journal.read(artworkClaimKey(policy.destination, `${group.artworkSku}.png`))?.verifiedId).map(([key]) => key));
      deliveryGroups.sort(([a], [b]) => Number(verified.has(a)) - Number(verified.has(b)));
    }
    for (const [index, [key, group]] of deliveryGroups.entries()) {
      if (groupDeadline !== undefined && clock() >= groupDeadline) {
        report.results.push({ status: 'DEFERRED', issue: 'ARTWORK_CYCLE_BUDGET', remainingGroups: deliveryGroups.length - index });
        break;
      }
      const { artworkSku, variation, assignments } = group;
      if (options.selectedVariation && options.selectedVariation !== variation) continue;
      const stage = artworkStages(progress, { artworkSku, variation });
      const tracedDrive: Drive = {
        ...drive,
        list: (id, includeContainers) => id === policy.sourceFolderId ? list() :
          stage('DRIVE_OUTPUT_FOLDER_LIST', () => drive.list(id, includeContainers)),
        download: (id, file) => stage(id === policy.sourceFolderId ? 'DRIVE_SOURCE_DOWNLOAD' : 'DRIVE_OUTPUT_DOWNLOAD',
          () => drive.download(id, file)),
        stat: (id, fileId) => stage(id === policy.sourceFolderId ? 'DRIVE_SOURCE_METADATA' : 'DRIVE_OUTPUT_METADATA',
          () => drive.stat(id, fileId)),
      };
      const targets = assignments.map(({ row, productSku }) => ({ rowNumber: row.sourceRow, productSku }));
      const result = { artworkSku, variation, assignments: targets };
      const siblings = rows.filter(row => row.artworkSku === artworkSku);
      const configuredPins = config.approvedLinks.filter(pin => pin.artworkSku === artworkSku && pin.slot === 'original');
      const visual = !configuredPins.length ? journal.visualSourcePin(policy.sourceFolderId, artworkSku) : undefined;
      const sourcePin = configuredPins[0] ?? visual;
      const reviewed = sourcePin && journal.withVisualUpscale(sourcePin, variation);
      const pins = configuredPins.length > 1 ? configuredPins : reviewed ? [reviewed] : [];
      let stored: ReturnType<ArtworkUploadJournal['standingSourceApproval']>;
      // A source can legitimately serve separate Adult and Youth Artwork SKUs. Treat
      // another SKU's explicit Notes reference as authorized only when every row
      // for that SKU identifies the same Drive ID and filename, and the verified
      // designer credit agrees. An implicit, incomplete, or conflicting reference
      // still requires individual source review.
      const sharedSourceHasConflict = (file: DriveArtworkFile, currentRows: MasterInputArtworkRow[] = rows) => {
        const transition = stored?.versionTransition;
        if (transition) {
          try {
            validateKittensStandingReferences(file, currentRows, config.attributions);
            return transition.driveId !== file.driveId || !isDeepStrictEqual(file.parents, [transition.folderId]);
          } catch (error) {
            if (!(error instanceof WorkerError)) throw error;
            return true;
          }
        }
        const linked = [...new Set(currentRows.filter(row => row.artworkSku && row.artworkSku !== artworkSku &&
          parseArtworkSourceNotes(row.notes).ids.includes(file.id)).map(row => row.artworkSku!))];
        const ownerCredit = resolveMasterInputArtworkCredit(artworkSku, currentRows, config.attributions, file.attributions);
        return linked.some(sku => {
          const otherRows = currentRows.filter(row => row.artworkSku === sku);
          const otherCredit = resolveMasterInputArtworkCredit(sku, currentRows, config.attributions, file.attributions);
          return ownerCredit.status !== 'verified' || otherCredit.status !== 'verified' ||
            ownerCredit.attribution?.value !== otherCredit.attribution?.value ||
            !otherRows.length || otherRows.some(row => {
              const refs = parseArtworkSourceNotes(row.notes);
              return refs.invalidReference || refs.ids.length !== 1 || refs.ids[0] !== file.id ||
                refs.filenames.length !== 1 || refs.filenames[0] !== file.name;
            });
        });
      };
      const initialCredit = resolveMasterInputArtworkCredit(artworkSku, rows, config.attributions);
      const credit = initialCredit.attribution;
      const assertCredit = () => {
        if (initialCredit.status === 'conflict') stop('ARTWORK_ATTRIBUTION_MISMATCH', 'Reconcile conflicting Master Input designer records.');
        return credit ?? stop('ARTWORK_ATTRIBUTION_APPROVAL_REQUIRED', 'Record reviewed designer attribution for the Artwork SKU.');
      };
      const sharedSheetDigest = (file: DriveArtworkFile, currentRows: MasterInputArtworkRow[]) => {
        const { sharedArtworkSkus } = validateRebaselineReferences(artworkSku, file.id, file.name, currentRows,
          config.attributions, file.attributions);
        return mockupifyDigest(currentRows.filter(row => sharedArtworkSkus.includes(row.artworkSku ?? '')));
      };
      const standingWorker = options.standingAdmission && authorization?.policy === 'master-input-authorized-v1';
      const assessSource = async () => {
        const location = await resolveOriginal(drive, policy.sourceFolderId, artworkSku, siblings, await list(), pins[0] ?? stored?.pin,
          undefined, standingWorker ? rows : undefined);
        const source = location.file ? await inspect(location.file, tracedDrive) : null;
        const quality = artworkSourceQuality(source, variation);
        const unchanged = !location.file || !source?.sha256 || !location.file.version || !location.file.revisionId ||
          journal.observeSource(policy.sourceFolderId, artworkSku, fingerprint(location.file, source.sha256));
        const issue = location.issue ?? source?.issue ?? (!unchanged ? 'ARTWORK_SOURCE_CHANGED_SINCE_DISCOVERY' :
          quality.needsUpscale ? 'ARTWORK_UPSCALE_APPROVAL_REQUIRED' : null);
        return { ...location, source, quality, unchanged, issue };
      };
      let assessment: Awaited<ReturnType<typeof assessSource>> | undefined;
      try {
        if (!pins.length) stored = journal.standingSourceApproval(policy.sourceFolderId, artworkSku);
        let pin: ApprovedArtworkLink | undefined = pins[0];
        let proposedStandingPin = false;
        let rebaseline: { previous: string; fromVersion: string; sheetDigest: string } | undefined;
        if (!pins.length) {
          assessment = await stage('LOCATE_AND_INSPECT_ORIGINAL', assessSource);
          const { file, source, exactReference, unchanged, issue } = assessment;
          if (issue === 'ARTWORK_SOURCE_CHANGED_SINCE_DISCOVERY' && !stored &&
              authorization?.policy === 'master-input-authorized-v1' && file?.version && file.revisionId && source?.sha256) {
            const previous = journal.sourceFingerprint(policy.sourceFolderId, artworkSku);
            const fromVersion = previous && previousMatchingDriveVersion(previous, file.id, file.version, file.revisionId, source.sha256);
            if (previous && fromVersion) rebaseline = { previous, fromVersion, sheetDigest: sharedSheetDigest(file, rows) };
          }
          if (issue && !rebaseline) stop(issue, 'The discovered source requires manual review.');
          assertCredit();
          if (authorization && authorizationDigest && file && source && credit && policy.namingApproval &&
              (authorization.policy === 'master-input-authorized-v1' || config.attributions.some(record => record.artworkSku === artworkSku))) {
            const candidate = standingSourcePin({ authorization, artworkSku, folderId: policy.sourceFolderId, now: clock(),
              file, source, exactReference, observedChange: !unchanged && !rebaseline, credit: credit.value,
              referencedByAnotherSku: sharedSourceHasConflict(file) ||
                config.approvedLinks.some(link => link.fileId === file.id && link.folderId === policy.sourceFolderId && link.artworkSku !== artworkSku &&
                  !(explicitReferences.get(file.id)?.has(link.artworkSku))) });
            if (stored && (stored.authorization !== authorizationDigest || !isDeepStrictEqual(stored.pin, candidate))) {
              stop('ARTWORK_STANDING_APPROVAL_CONFLICT', 'The prior standing approval requires manual review.');
            }
            if (candidate) {
              if (!stored && !writer && authorization.policy !== 'master-input-authorized-v1') {
                stop('ARTWORK_STANDING_APPROVAL_ELIGIBLE', 'Dry run identified a candidate for the authorized policy.');
              }
              pin = stored?.pin ?? candidate;
              proposedStandingPin = !stored;
            }
          }
        }
        if (pins.length > 1 || !pin?.revisionId || !pin.version || pin.folderId !== policy.sourceFolderId) {
          throw new WorkerError('ARTWORK_SOURCE_APPROVAL_REQUIRED', 'Approve the exact original file, Drive version and revision, and SHA-256.');
        }
        const canonical = await list();
        const listed = canonical.find(candidate => candidate.id === pin.fileId);
        const fallback = listed ? undefined : assessment ?? await resolveOriginal(drive, policy.sourceFolderId, artworkSku, siblings, canonical, pin);
        const file = listed ?? (fallback && !fallback.issue && fallback.file?.id === pin.fileId ? fallback.file : undefined);
        if (!file) throw new WorkerError('ARTWORK_ORIGINAL_NOT_FOUND', 'The approved original is absent from the authorized folder.');
        assertSheetReference(siblings, file);
        const exactSheetReference = siblings.some(row => {
          const notes = parseArtworkSourceNotes(row.notes);
          return notes.ids.includes(file.id) && notes.filenames.includes(file.name);
        });
        const attribution = resolveMasterInputArtworkCredit(artworkSku, rows, config.attributions, file.attributions);
        const verifiedCredit = assertCredit();
        if (attribution.status !== 'verified') stop('ARTWORK_ATTRIBUTION_MISMATCH', 'Designer attribution does not match all pending assignments.');
        const sourceConfig = { ...config, approvedLinks: configuredPins[0] === pin ? config.approvedLinks :
          [...config.approvedLinks.filter(link => link !== configuredPins[0]), pin],
          attributions: [...config.attributions.filter(entry => entry.artworkSku !== artworkSku), verifiedCredit] };
        const first = targets[0]!;
        const independent = assessment && 'independentOriginals' in assessment ? assessment.independentOriginals : [];
        const sourceDrive: Drive = !independent.length ? tracedDrive : {
          ...tracedDrive,
          async list(id, containers) {
            const entries = await tracedDrive.list(id, containers);
            return id === policy.sourceFolderId
              ? entries.filter(entry => !independent.some(other => isDeepStrictEqual(other, entry)))
              : entries;
          },
        };
        const verified = await stage('VERIFY_SOURCE_APPROVAL', () => verifyLocalArtworkSource({ ...first, artworkSku, variation,
          fileId: file.id, sourceName: file.name, attribution: verifiedCredit.value }, sourceConfig, listed ? sourceDrive : {
          ...tracedDrive,
          async list(id, containers) {
            if (id !== policy.sourceFolderId) return tracedDrive.list(id, containers);
            const current = await drive.list(id);
            const resolved = await resolveOriginal(drive, id, artworkSku, siblings, current, pin);
            if (resolved.issue || !isDeepStrictEqual(resolved.file, file) || current.some(entry => entry.id === file.id)) {
              throw new WorkerError('ARTWORK_STANDING_SOURCE_CHANGED', 'Recheck the exact legacy original and canonical precedence.');
            }
            return [...current, file];
          },
        },
        async () => rows.map(supervisedRow), clock, { verifyCredit: () => attribution.status === 'verified', exactSheetReference }));
        if (!rebaseline && !journal.observeSource(policy.sourceFolderId, artworkSku, fingerprint(file, pin.sha256)) && !pins.length) {
          stop('ARTWORK_SOURCE_CHANGED_SINCE_DISCOVERY', 'The source observation changed during verification.');
        }
        const { bytes, ...png } = await stage('GENERATE_ARTWORK', () =>
          artworkDeadline(90_000, new WorkerError('ARTWORK_GENERATION_TIMEOUT', 'PNG generation exceeded its deadline.'),
            () => resizeProductionArtwork(verified.originalBytes, variation, !!verified.upscaleApproval, clock)));
        const evidence = { ...result, name: verified.name, source: verified.original,
          sourceApproval: visual ? 'visual' : pins.length ? 'manual' : authorization?.policy,
          ...(stored?.versionTransition && !pins.length ? { sourceVersionTransition: {
            fromVersion: stored.versionTransition.fromVersion, toVersion: stored.versionTransition.toVersion,
            reviewDigest: stored.versionTransition.reviewDigest,
          } } : {}),
          ...(rebaseline ? { sourceObservationRebaseline: { previousFingerprint: rebaseline.previous,
            currentFingerprint: fingerprint(file, pin.sha256), fromVersion: rebaseline.fromVersion, toVersion: pin.version,
            ...(writer ? {} : { previewOnly: true }) } } : {}),
          attribution: verifiedCredit.value,
          attributionEvidence: verifiedCredit.evidence, namingApproval: policy.namingApproval,
          upscaleApproval: png.upscaled ? verified.upscaleApproval : null, output: { ...png, sizeBytes: bytes.length } };
        if (bytes.length > maxArtworkBytes || !policy.namingApproval) {
          report.results.push({ ...evidence, status: 'BLOCKED',
            issue: !policy.namingApproval ? 'ARTWORK_NAMING_APPROVAL_REQUIRED' : 'ARTWORK_UPLOAD_SIZE_LIMIT' });
          continue;
        }
        const plan = destinationArtworkUpload(policy.sourceFolderId, policy.destination).plan(verified.name, {
          artworkSku, variation, sourceSha256: pin.sha256, fileId: file.id, version: pin.version, revisionId: pin.revisionId,
          outputSha256: png.sha256,
        });
        const assertCurrent = async () => {
          const current = await stage('SHEETS_PRE_UPLOAD_READ', readRows);
          const currentGroup = assignmentPlan(current, readiness(), config, clock(), selected, options.standingAdmission).groups.get(key);
          if (!isDeepStrictEqual(currentGroup, group) || !isDeepStrictEqual(current.filter(row => row.artworkSku === artworkSku), siblings)) {
            stop('ARTWORK_ASSIGNMENTS_CHANGED', 'Master Input assignments or existing-product evidence changed before upload.');
          }
          if (visual && !isDeepStrictEqual(visual, journal.visualSourcePin(policy.sourceFolderId, artworkSku))) {
            stop('ARTWORK_VISUAL_APPROVAL_CHANGED', 'The visual approval changed before delivery.');
          }
          if (!pins.length) {
            if (stored?.versionTransition && !isDeepStrictEqual(stored, journal.standingSourceApproval(policy.sourceFolderId, artworkSku))) {
              stop('ARTWORK_STANDING_VERSION_AUDIT_CONFLICT', 'The standing version transition changed before delivery.');
            }
            const currentLocation = await resolveOriginal(drive, policy.sourceFolderId, artworkSku, siblings,
              await stage('DRIVE_ORIGINAL_FOLDER_RELIST', () => drive.list(policy.sourceFolderId)), pin,
              undefined, standingWorker ? current : undefined);
            if (currentLocation.issue || (authorization?.policy !== 'master-input-authorized-v1' && !currentLocation.exactReference) ||
                !isDeepStrictEqual(independent, 'independentOriginals' in currentLocation ? currentLocation.independentOriginals : []) ||
                !isDeepStrictEqual(currentLocation.file, file) ||
                sharedSourceHasConflict(file, current)) {
              stop('ARTWORK_STANDING_SOURCE_CHANGED', 'The original or its sheet references changed before standing approval or delivery.');
            }
          }
          if (rebaseline && sharedSheetDigest(file, current) !== rebaseline.sheetDigest) {
            stop('ARTWORK_STANDING_SOURCE_CHANGED', 'Shared Master Input references changed before rebaselining.');
          }
          const latest = await tracedDrive.stat(policy.sourceFolderId, file.id);
          if (!isDeepStrictEqual(latest, file) || checkArtworkLink({ file: latest, artworkSku, sha256: null }, pin) ||
              conflictingDriveCredit(verifiedCredit.value, latest.attributions)) {
            stop('ARTWORK_REVISION_CHANGED', 'The approved source changed before upload.');
          }
        };
        if (proposedStandingPin && authorizationDigest && writer) {
          await assertCurrent();
          journal.recordStandingSourceApproval(clock(), authorizationDigest, pin, rebaseline);
        }
        await stage('JOURNAL_SOURCE_REVIEW_RESOLUTION', () => journal.resolveSourceReview(clock(), policy.sourceFolderId, artworkSku, variation));
        try {
          const delivery = await deliver({ plan, drive: tracedDrive, bytes, journal, writer, clock, assertCurrent, stage,
            knownOutput: knownOutput && driveArtworkNameKey(knownOutput.name) === driveArtworkNameKey(plan.name) ? knownOutput : undefined });
          report.results.push({ ...evidence, operationId: plan.operationId, ...delivery });
        } catch (error) {
          if (error instanceof ProductionWriteDeferred) throw error;
          if (!(error instanceof WorkerError)) throw error;
          report.results.push({ ...evidence, operationId: plan.operationId, status: 'BLOCKED', issue: error.code });
        }
      } catch (error) {
        if (!(error instanceof WorkerError)) throw error;
        if (error instanceof ProductionWriteDeferred) {
          report.results.push({ ...result, status: 'DEFERRED', issue: error.code, retryAt: error.retryAt });
          continue;
        }
        let inspectionIssue: string | null = null;
        try { assessment ??= await stage('LOCATE_AND_INSPECT_ORIGINAL', assessSource); }
        catch (inspectionError) {
          if (!(inspectionError instanceof WorkerError)) throw inspectionError;
          inspectionIssue = inspectionError.code;
        }
        const findings = [...new Set([assessment?.issue, inspectionIssue, ...(assessment?.findings ?? [])].filter((issue): issue is string => !!issue && issue !== error.code))];
        await stage('JOURNAL_SOURCE_REVIEW_COMMIT', () => journal.recordSourceReview(clock(), { folderId: policy.sourceFolderId, ...result, issue: error.code, findings,
          source: assessment?.source ? { ...assessment.source,
            reasons: assessment.candidates.find(candidate => candidate.fileId === assessment?.source?.fileId)?.reasons ?? [] } : null,
          candidates: assessment?.candidates ?? [],
          targetWidth: artworkSourceQuality(null, variation).targetWidth, effectiveDpi: assessment?.quality.effectiveDpi ?? null }));
        report.results.push({ ...result, status: 'BLOCKED', issue: error.code, sourceReviewQueued: true });
      }
    }
    return report;
  } catch (error) {
    report.results.push({ status: 'BLOCKED', issue: error instanceof WorkerError ? error.code : 'ARTWORK_AUTOMATIC_FAILED' });
    throw error;
  } finally {
    await phase('JOURNAL_RUN_COMMIT', () => journal.recordRun(clock(), report));
  }
}
