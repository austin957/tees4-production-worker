import { assertProductionWindow } from './production-schedule.js';
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { link, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { assertLosslessArtworkPng, inspectArtworkPng, inspectLossyPalettePng, isIndexedArtworkPng, optimizeArtworkPng } from './artwork-png.js';
import { artworkOutputRoot, artworkSnapshotDigest, checkArtworkDirectory, checkArtworkFile, inventoryName, latestArtworkScan,
  managedArtworkCurrent, managedArtworkManifest } from './artwork-evidence-storage.js';
import { integer, object, readJson, requiredText } from './config.js';
import { readMasterInputSupervisedRows } from './google-sheets.js';
import { googleDriveArtwork, maxArtworkBytes } from './google-drive-artwork.js';
import { mockupifyDesignPngMaxBytes, readApprovedMockupifyConfig } from './mockupify-preparation.js';
import { mockupifyDigest } from './mockupify-writer-model.js';
import { asWorkerError, WorkerError } from './model.js';
import { artworkVariations, parseArtworkConfig, productionArtworkName, readArtworkConfig } from './production-artwork-config.js';
import { artworkSourceDigest, discoverProductionArtwork, reviewProductionArtwork, verifyLocalArtworkSource } from './production-artwork.js';
import type { ArtworkAssignment, Candidate } from './production-artwork.js';
import type { SupervisedSourceRow } from './mockupify-writer-model.js';
import { masterInput } from './sheets.js';
import { productionWidths } from './production-artwork-resize.js';
import { discoveryIssue, maxDiscoveryAgeMs } from './production-preparation.js';
import { readPreparationEvidence } from './production-preparation-input.js';
import type { ProductionQueue } from './production-queue.js';

type Snapshot = ReturnType<ProductionQueue['snapshot']>;
export type ArtworkScanReport = {
  schemaVersion: 1;
  snapshot: string;
  verifiedAt: string;
  status: 'complete' | 'failed';
  manifestPath: string | null;
  manifestDigest?: string;
  skippedAssignments: number;
  candidates?: Candidate[];
  assignments: ArtworkAssignment[];
  automaticProduction?: NonNullable<Awaited<ReturnType<typeof discoverProductionArtwork>>['automaticProduction']>;
  error?: string;
};

function summarize(report: ArtworkScanReport, current: boolean, limit?: number) {
  const items = report.assignments;
  const has = (item: ArtworkAssignment, ...issues: string[]) => issues.some(issue => item.issues.includes(issue));
  const count = (predicate: (item: ArtworkAssignment) => boolean) => items.filter(predicate).length;
  return {
    mode: 'read_only', executionAuthorized: false, status: !current ? 'stale' : report.status, verifiedAt: report.verifiedAt,
    manifestPath: current && report.status === 'complete' ? report.manifestPath : null,
    totals: {
      assignments: items.length, skippedAssignments: report.skippedAssignments,
      verifiedArtwork: count(item => item.state === 'VERIFIED_ARTWORK'),
      possibleMatchesRequiringReview: count(item => item.state !== 'VERIFIED_ARTWORK' &&
        item.originalCandidates.length + item.productionCandidates.length + (item.ambiguousCandidates?.length ?? 0) > 0),
      missingArtwork: count(item => has(item, 'MISSING_ORIGINAL_ARTWORK', 'MISSING_PRODUCTION_ARTWORK')),
      conflictingRevisions: count(item => item.state === 'CONFLICTING_REVISION'),
      missingAttribution: count(item => has(item, 'MISSING_DESIGNER_ATTRIBUTION')),
      conflictingAttribution: count(item => item.state === 'CONFLICTING_ATTRIBUTION'),
      missingProductionVariations: count(item => has(item, 'MISSING_PRODUCTION_ARTWORK', 'MISSING_GARMENT_VARIATION')),
      missingSupplierColorMappings: count(item => has(item, 'MISSING_SUPPLIER_COLOR_MAPPING')),
      draftManifestAssignments: count(item => item.manifestIncluded),
    },
    ...(report.error ? { error: report.error } : {}),
    ...(report.automaticProduction ? { automaticProduction: {
      generated: report.automaticProduction.results.filter(result => result.generated).length,
      plannedUploads: report.automaticProduction.results.filter(result => result.uploadPlan).length,
      uploadAuthorized: false,
    } } : {}),
    ...(limit === undefined ? {} : { details: items.slice(0, limit), truncated: items.length > limit }),
  };
}

const emptyStatus = (status: 'no_scan' | 'interrupted') => ({ mode: 'read_only', executionAuthorized: false, status, manifestPath: null });

export async function readLatestArtworkReport(root: string, snapshot: Snapshot, now: number) {
  const latest = latestArtworkScan(root);
  if (!latest) return { status: 'no_scan' as const };
  const reportPath = join(latest, 'report.json');
  if (!checkArtworkFile(reportPath)) return { status: 'interrupted' as const };
  try {
    const report = JSON.parse(await readFile(reportPath, 'utf8')) as ArtworkScanReport;
    if (report.schemaVersion !== 1 || !Array.isArray(report.assignments) || !['complete', 'failed'].includes(report.status)) {
      throw new WorkerError('ARTWORK_REPORT_INVALID', 'The saved artwork report is invalid.');
    }
    const age = typeof snapshot.scan?.finishedAt === 'number' ? now - snapshot.scan.finishedAt : Infinity;
    const manifestPath = join(latest, managedArtworkManifest);
    const current = report.snapshot === artworkSnapshotDigest(snapshot) && age >= 0 && age < maxDiscoveryAgeMs &&
      (report.status === 'failed' || typeof report.manifestDigest === 'string' &&
        managedArtworkCurrent(manifestPath, report.manifestDigest, report.snapshot));
    return { status: current ? report.status : 'stale' as const, report, reportPath, manifestPath };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { status: 'interrupted' as const };
    throw error;
  }
}

async function status(root: string, snapshot: Snapshot, now: number, limit?: number) {
  const saved = await readLatestArtworkReport(root, snapshot, now);
  if (!saved.report) return emptyStatus(saved.status);
  return { ...summarize({ ...saved.report, manifestPath: saved.manifestPath }, saved.status !== 'stale', limit),
    reportPath: saved.reportPath };
}

async function createScanDirectory(root: string, now: number, prefix = 'scan') {
  const started = String(now).padStart(13, '0');
  for (let sequence = 0; sequence <= 999_999; sequence++) {
    const directory = join(root, `${prefix}-${started}-${String(sequence).padStart(6, '0')}`);
    try {
      await mkdir(directory, { mode: 0o700 });
      return directory;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  throw new WorkerError('ARTWORK_OUTPUT_DIRECTORY', 'Could not allocate a dedicated artwork scan directory.');
}

async function publishReport(path: string, value: unknown) {
  const temporary = path + '.' + randomUUID() + '.tmp';
  await writeFile(temporary, JSON.stringify(value, null, 2), { flag: 'wx', mode: 0o600, flush: true });
  // Link atomically without replacing an existing report.
  try { await link(temporary, path); }
  finally { await unlink(temporary); }
}

export function configuredArtworkOutput(values: Record<string, unknown>, env: NodeJS.ProcessEnv, inventory = false) {
  const databases = [env.TEES4_PRODUCTION_QUEUE_DATABASE, env.TEES4_DATABASE ?? '.tees4/worker.sqlite']
    .flatMap(path => path ? [path, ...['-wal', '-shm', '-journal'].map(suffix => path + suffix)] : []);
  const backups: unknown = env.TEES4_PRODUCTION_ARTWORK_BACKUP_DIRECTORIES === undefined ? [] :
    JSON.parse(env.TEES4_PRODUCTION_ARTWORK_BACKUP_DIRECTORIES);
  if (!Array.isArray(backups) || !backups.every(path => typeof path === 'string' && path.trim())) {
    throw new WorkerError('ARTWORK_BACKUP_DIRECTORIES', 'Configure backup locations as a JSON array of local directory paths.');
  }
  const protectedEvidence = inventory ? [env.TEES4_PRODUCTION_ARTWORK_OUTPUT_DIRECTORY,
    env.TEES4_PRODUCTION_PREPARATION_EVIDENCE, values.config ?? env.TEES4_PRODUCTION_ARTWORK_CONFIG]
    .filter((path): path is string => typeof path === 'string') : [];
  return artworkOutputRoot(requiredText(values.output ?? (inventory ? undefined : env.TEES4_PRODUCTION_ARTWORK_OUTPUT_DIRECTORY),
    inventory ? 'Dedicated inventory --output directory' : 'TEES4_PRODUCTION_ARTWORK_OUTPUT_DIRECTORY or --output'),
  [...databases, ...backups, ...protectedEvidence], inventory ? inventoryName : undefined);
}

function localArtworkRequest(request: Record<string, unknown>) {
  const variation = artworkVariations.find(entry => entry === request.variation);
  if (!variation) throw new WorkerError('CLI_USAGE', 'Supply an exact Adult, Youth, Toddler or Infant variation.');
  return {
    rowNumber: integer(request.rowNumber, 'Master Input row', 2, 1_000_000),
    productSku: requiredText(request.productSku, 'Exact Product SKU'),
    artworkSku: requiredText(request.artworkSku, 'Exact Artwork SKU'),
    fileId: requiredText(request.fileId, 'Exact approved Drive file ID'),
    sourceName: requiredText(request.sourceName, 'Exact approved Drive filename'),
    attribution: requiredText(request.attribution, 'Exact designer attribution'),
    variation,
  };
}

export async function runLocalArtworkReview(values: Record<string, unknown>, env: NodeJS.ProcessEnv,
  readSource: Parameters<typeof reviewProductionArtwork>[3], clock: () => number, createDrive = googleDriveArtwork) {
  const request = localArtworkRequest({
    rowNumber: typeof values.row === 'string' && /^\d+$/.test(values.row) ? Number(values.row) : NaN,
    productSku: values['product-sku'], artworkSku: values['artwork-sku'], fileId: values['file-id'],
    sourceName: values['source-name'], attribution: values.attribution, variation: values.variation,
  });
  const output = configuredArtworkOutput({ output: requiredText(values.output, 'New local review directory') }, env);
  if (checkArtworkDirectory(output) !== null) {
    throw new WorkerError('ARTWORK_LOCAL_OUTPUT_EXISTS', 'Use a new directory for each local artwork review.');
  }
  const config = readArtworkConfig(requiredText(values.config ?? env.TEES4_PRODUCTION_ARTWORK_CONFIG,
    'TEES4_PRODUCTION_ARTWORK_CONFIG or --config'));
  const { bytes, name, ...evidence } = await reviewProductionArtwork(request, config, createDrive(config.folders), readSource, clock);
  checkArtworkDirectory(dirname(output), true);
  try {
    await mkdir(output, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    throw new WorkerError('ARTWORK_LOCAL_OUTPUT_EXISTS', 'Use a new directory for each local artwork review.');
  }
  const identity = checkArtworkDirectory(output);
  const assertLocation = () => {
    if (identity === null || checkArtworkDirectory(output) !== identity) {
      throw new WorkerError('ARTWORK_OUTPUT_DIRECTORY', 'The local artwork review directory changed.');
    }
  };
  const temp = join(output, 'review-png.tmp');
  const pngPath = join(output, name);
  assertLocation();
  await writeFile(temp, bytes, { mode: 0o600, flag: 'wx' });
  if (createHash('sha256').update(await readFile(temp)).digest('hex') !== evidence.generated.sha256) {
    throw new WorkerError('ARTWORK_STAGED_CHECKSUM', 'The local PNG did not match its SHA-256 after writing.');
  }
  assertLocation();
  await link(temp, pngPath);
  await unlink(temp);
  const reportPath = join(output, 'local-artwork-review.json');
  const report = { mode: 'local_artwork_review', executionAuthorized: false, request, verifiedAt: new Date(clock()).toISOString(),
    ...evidence, pngPath, reportPath };
  assertLocation();
  await publishReport(reportPath, report);
  return report;
}

const maxLocalReviewPngBytes = 260_000_000;
const driveVersionPattern = /^[1-9][0-9]{0,19}$/u;
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
export type ReadArtworkSourceHistory = (digest: string) => SupervisedSourceRow[] | undefined;

function approvalDetails(value: Record<string, unknown>) {
  const approvedBy = requiredText(value.approvedBy, 'Business owner who visually approved this PNG');
  const approvedOn = requiredText(value.approvedOn, 'Owner approval date');
  const workerCommit = requiredText(value.workerCommit, 'Commit used to generate the approved PNG');
  const sha256 = requiredText(value.sha256, 'Owner-reviewed PNG SHA-256');
  const date = new Date(approvedOn + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(approvedOn) || !Number.isFinite(date.getTime()) ||
      date.toISOString().slice(0, 10) !== approvedOn || !/^[a-f0-9]{40}$/.test(workerCommit) || !/^[a-f0-9]{64}$/.test(sha256)) {
    throw new WorkerError('ARTWORK_APPROVAL_INPUT', 'Supply a valid approval date, full worker commit and exact lowercase PNG SHA-256.');
  }
  return { approvedBy, approvedOn, workerCommit, sha256 };
}

export async function runLocalArtworkApproval(record: boolean, values: Record<string, unknown>, env: NodeJS.ProcessEnv,
  readSource: Parameters<typeof verifyLocalArtworkSource>[3], clock: () => number, createDrive = googleDriveArtwork,
  readHistory?: ReadArtworkSourceHistory, proposedConfig?: ReturnType<typeof parseArtworkConfig>) {
  const reportPath = resolve(requiredText(values.report, 'Path to local-artwork-review.json'));
  const directory = dirname(reportPath);
  const identity = checkArtworkDirectory(directory);
  const receiptPath = join(directory, 'local-artwork-approval.json');
  const invalid = (message: string): never => { throw new WorkerError('ARTWORK_VISUAL_APPROVAL_INVALID', message); };
  const readReviewFile = async (path: string, maxBytes: number) => {
    if (!identity || checkArtworkDirectory(directory) !== identity || !checkArtworkFile(path, maxBytes)) {
      return invalid('Use intact regular files in the original local artwork review directory.');
    }
    return readFile(path);
  };
  const readJsonFile = async (path: string) => {
    const bytes = await readReviewFile(path, 256_000);
    try { return { value: object(JSON.parse(bytes.toString('utf8')), 'Local artwork evidence'), digest: hash(bytes) }; }
    catch { return invalid('The local artwork evidence file is malformed.'); }
  };
  if (basename(reportPath) !== 'local-artwork-review.json') return invalid('Supply the exact local artwork review report.');
  const { value: report, digest: reportSha256 } = await readJsonFile(reportPath);
  const savedFile = record ? null : await readJsonFile(receiptPath);
  const saved = savedFile?.value;
  const approval = approvalDetails(saved ? object(saved.approval, 'Visual approval') : {
    approvedBy: values['approved-by'], approvedOn: values['approved-on'], workerCommit: values['worker-commit'], sha256: values.sha256,
  });
  const generated = object(report.generated, 'Generated artwork evidence');
  const reportedOriginal = object(report.original, 'Reviewed original evidence');
  const reportedAttribution = object(report.attribution, 'Reviewed attribution evidence');
  if (report.mode !== 'local_artwork_review' || report.executionAuthorized !== false || generated.sha256 !== approval.sha256) {
    return invalid('The report must describe the exact PNG the owner visually approved.');
  }
  if (saved && saved.reportSha256 !== reportSha256) return invalid('The reviewed report changed after approval.');
  const request = localArtworkRequest(object(report.request, 'Local artwork request'));
  const config = proposedConfig ?? readArtworkConfig(requiredText(values.config ?? env.TEES4_PRODUCTION_ARTWORK_CONFIG,
    'TEES4_PRODUCTION_ARTWORK_CONFIG or --config'));
  const checked = await verifyLocalArtworkSource(request, config, createDrive(config.folders), readSource, clock);
  const { sourceDigest: currentSourceDigest, artworkDigest, original, attribution } = checked;
  const sourceDigest = report.sourceDigest;
  const pngPath = join(directory, checked.name);
  const width = productionWidths[request.variation];
  const dimensions = original.dimensions!;
  const upscaled = width > dimensions.width;
  const height = Math.max(1, Math.round(dimensions.height * width / dimensions.width));
  const hasArtworkIdentity = report.artworkDigest !== undefined || report.originalApprovalDigest !== undefined;
  let reviewedOriginal = original;
  let reviewedPinDigest = checked.originalApprovalDigest;
  let driveVersionVerification;
  if (reportedOriginal.version !== original.version) {
    // Current Drive evidence has already been downloaded and checked against the current pin.
    // Substitute only the historic version when reconstructing the original approval and its digest.
    const earlier = reportedOriginal.version;
    const current = original.version;
    const revision = original.revisionId;
    if (!saved || typeof earlier !== 'string' || typeof current !== 'string' || !driveVersionPattern.test(earlier) ||
        !driveVersionPattern.test(current) || BigInt(current) <= BigInt(earlier) || checked.originalPin.version !== current ||
        !revision || revision !== reportedOriginal.revisionId || !original.sha256 || original.sha256 !== reportedOriginal.sha256) {
      return invalid('A metadata-only change requires an approved prior review, a pinned newer version and the exact verified revision and SHA-256.');
    }
    reviewedOriginal = { ...original, version: earlier };
    reviewedPinDigest = mockupifyDigest({ ...checked.originalPin, version: earlier });
    if (!hasArtworkIdentity) {
      const previous = env.TEES4_PRODUCTION_ARTWORK_PREVIOUS_CONFIG;
      if (!previous) throw new WorkerError('ARTWORK_VISUAL_APPROVAL_PREVIOUS_CONFIG_REQUIRED',
        'Set TEES4_PRODUCTION_ARTWORK_PREVIOUS_CONFIG to the preserved source configuration for the legacy review.');
      const oldPins = readArtworkConfig(previous).approvedLinks.filter(pin => pin.artworkSku === request.artworkSku && pin.slot === 'original');
      if (oldPins.length !== 1 || mockupifyDigest(oldPins[0]) !== reviewedPinDigest) {
        return invalid('The current and preserved original pins differ in more than their Drive version.');
      }
    }
    driveVersionVerification = { kind: 'metadata_only' as const, fileId: original.fileId, folderId: original.folderId,
      reviewedVersion: earlier, verifiedVersion: current, revisionId: revision, sha256: original.sha256,
      reviewedPinDigest, verifiedPinDigest: checked.originalApprovalDigest, reportSha256 };
  }
  if (typeof sourceDigest !== 'string' || !/^[a-f0-9]{64}$/u.test(sourceDigest) ||
      (hasArtworkIdentity && (report.artworkDigest !== artworkDigest || report.originalApprovalDigest !== reviewedPinDigest)) ||
      mockupifyDigest(reportedOriginal) !== mockupifyDigest(reviewedOriginal) ||
      mockupifyDigest(reportedAttribution) !== mockupifyDigest(attribution) || report.upscaleApproval === undefined ||
      mockupifyDigest(report.upscaleApproval) !== mockupifyDigest(upscaled ? checked.upscaleApproval : null) ||
      (upscaled && !checked.upscaleApproval) || generated.width !== width || generated.height !== height ||
      generated.dpi !== 300 || generated.upscaled !== upscaled) {
    return invalid('The report differs from the current Master Input or approved Drive source evidence.');
  }
  const receipt = { schemaVersion: 1, scope: 'visual_review_only', executionAuthorized: false,
    recordedAt: saved ? requiredText(saved.recordedAt, 'Receipt timestamp') : new Date(clock()).toISOString(),
    approval, reportSha256, request, sourceDigest, original: reviewedOriginal, output: { name: checked.name, width, height, dpi: 300 } };
  if (saved && mockupifyDigest(saved) !== mockupifyDigest(receipt)) return invalid('The saved receipt differs from the verified evidence.');
  let sourceVerification: 'exact_source' | 'artwork_identity' | 'verified_historical_source' = 'exact_source';
  if (sourceDigest !== currentSourceDigest) {
    if (hasArtworkIdentity) sourceVerification = 'artwork_identity';
    else {
      if (!saved) return invalid('The legacy review has no approval and no longer matches the current Master Input row.');
      const pastRows = readHistory?.(sourceDigest);
      if (!pastRows) {
        throw new WorkerError('ARTWORK_VISUAL_APPROVAL_HISTORY_REQUIRED',
          'Use the isolated queue containing the exact pre-edit source observation, or obtain a new visual review.');
      }
      if (pastRows.length !== 1 || mockupifyDigest([masterInput, pastRows]) !== sourceDigest ||
          artworkSourceDigest(pastRows[0]!) !== artworkDigest) {
        return invalid('The historical Master Input observation cannot verify that only product copy changed.');
      }
      sourceVerification = 'verified_historical_source';
    }
  }
  await checked.assertCurrentSource();
  // The maximum generated image is 32 million pixels, including RGBA and 16-bit inputs.
  const png = await readReviewFile(pngPath, maxLocalReviewPngBytes);
  if (isIndexedArtworkPng(png)) return invalid('Use a separate lossy review for an indexed-color production PNG.');
  if (hash(png) !== approval.sha256 || hash(await readReviewFile(reportPath, 256_000)) !== reportSha256) {
    return invalid('The PNG or local review report changed.');
  }
  if (savedFile && hash(await readReviewFile(receiptPath, 256_000)) !== savedFile.digest) return invalid('The approval receipt changed.');
  const observed = inspectArtworkPng(png, { staticOnly: true, expectedDpi: 300 });
  if (observed.width !== width || observed.height !== height) return invalid('The approved PNG dimensions differ from the review.');
  if (record) {
    if (checkArtworkDirectory(directory) !== identity) return invalid('The local artwork review directory changed.');
    try { await publishReport(receiptPath, receipt); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      throw new WorkerError('ARTWORK_VISUAL_APPROVAL_EXISTS', 'This review already has an approval receipt. Use approval status to verify it.');
    }
  }
  return { ...receipt, status: 'visual_approval_current', receiptPath, currentSourceDigest, sourceVerification,
    ...(driveVersionVerification ? { driveVersionVerification } : {}) };
}

export async function proposeArtworkDriveVersion(values: Record<string, unknown>, env: NodeJS.ProcessEnv,
  readSource: Parameters<typeof verifyLocalArtworkSource>[3], clock: () => number, createDrive = googleDriveArtwork,
  readHistory?: ReadArtworkSourceHistory) {
  const previousPath = resolve(requiredText(values.config, 'Preserved approved artwork configuration'));
  const reportPath = resolve(requiredText(values.report, 'Approved local artwork review report'));
  const output = resolve(requiredText(values.output, 'New proposed configuration JSON path'));
  const current = requiredText(values['observed-version'], 'Observed Drive version');
  const directory = dirname(output);
  const identity = checkArtworkDirectory(directory);
  if (!identity || !output.endsWith('.json') || lstatSync(output, { throwIfNoEntry: false })) {
    throw new WorkerError('ARTWORK_VERSION_PROPOSAL_OUTPUT', 'Supply a new JSON filename in an existing local directory.');
  }
  if (basename(reportPath) !== 'local-artwork-review.json' || !checkArtworkDirectory(dirname(reportPath)) ||
      !checkArtworkFile(reportPath, 256_000) || !checkArtworkFile(previousPath)) {
    throw new WorkerError('ARTWORK_VISUAL_APPROVAL_INVALID', 'Use the intact local artwork review and preserved approved configuration.');
  }

  const priorBytes = await readFile(previousPath);
  const raw = object(JSON.parse(priorBytes.toString('utf8')), 'Approved artwork configuration');
  const previous = parseArtworkConfig(raw);
  const review = object(readJson(reportPath, 'Local artwork review'), 'Local artwork review');
  const request = localArtworkRequest(object(review.request, 'Local artwork request'));
  const matches = previous.approvedLinks.filter(pin => pin.artworkSku === request.artworkSku && pin.slot === 'original');
  const original = matches[0];
  const earlier = original?.version;
  const reportedOriginal = object(review.original, 'Reviewed original');
  if (matches.length !== 1 || !original || original.fileId !== request.fileId || !original.revisionId ||
      !earlier || reportedOriginal.version !== earlier || !driveVersionPattern.test(earlier) ||
      !driveVersionPattern.test(current) || BigInt(current) <= BigInt(earlier)) {
    throw new WorkerError('ARTWORK_VERSION_PROPOSAL_INVALID', 'The preserved original pin must match the approved review and have a strictly older version.');
  }
  const links = raw.approvedLinks as Record<string, unknown>[];
  const pinIndex = previous.approvedLinks.indexOf(original);
  const proposed = { ...raw, approvedLinks: links.map((link, index) => index === pinIndex ? { ...link, version: current } : link) };
  const parsed = parseArtworkConfig(proposed);
  const verified = await runLocalArtworkApproval(false, { report: reportPath }, {
    ...env, TEES4_PRODUCTION_ARTWORK_PREVIOUS_CONFIG: previousPath,
  }, readSource, clock, createDrive, readHistory, parsed);
  const audit = verified.driveVersionVerification;
  if (!audit || audit.reviewedVersion !== earlier || audit.verifiedVersion !== current ||
      audit.reviewedPinDigest !== mockupifyDigest(original) || hash(await readFile(previousPath)) !== hash(priorBytes)) {
    throw new WorkerError('ARTWORK_VERSION_PROPOSAL_INVALID', 'The preserved configuration or verified version evidence changed.');
  }
  if (checkArtworkDirectory(directory) !== identity) {
    throw new WorkerError('ARTWORK_VERSION_PROPOSAL_OUTPUT', 'The proposal directory changed during verification.');
  }
  try { await publishReport(output, proposed); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    throw new WorkerError('ARTWORK_VERSION_PROPOSAL_OUTPUT', 'The proposed configuration already exists.');
  }
  return { status: 'awaiting_owner_review' as const, executionAuthorized: false, proposalPath: output,
    request, original: { ...verified.original, version: current }, driveVersionVerification: audit };
}

function parentApprovalDigest({ currentSourceDigest: _current, sourceVerification: _verification, driveVersionVerification: _drive, ...approval }:
  Awaited<ReturnType<typeof runLocalArtworkApproval>>) {
  // The derivative report binds the historic receipt view, which predates live verification fields.
  return mockupifyDigest(approval);
}

type OptimizationCommand = 'production-artwork-optimize' | 'production-artwork-optimization-approve' |
  'production-artwork-optimization-status';
const optimizationReportName = 'local-artwork-optimization.json';
const optimizationReceiptName = 'local-artwork-optimization-approval.json';
const lossyReportName = 'local-artwork-lossy-review.json';
const lossyReceiptName = 'local-artwork-lossy-approval.json';
const lossyPngName = (name: string) => name.replace(/\.png$/u, '.mockupify-lossy.png');

type LossyCommand = 'production-artwork-lossy-stage' | 'production-artwork-lossy-approve' | 'production-artwork-lossy-status';
export type VerifiedLossyArtwork = Extract<Awaited<ReturnType<typeof runLocalLossyArtwork>>, { status: 'lossy_visual_approval_current' }>;

export async function runLocalLossyArtwork(command: LossyCommand, values: Record<string, unknown>,
  env: NodeJS.ProcessEnv, readSource: Parameters<typeof verifyLocalArtworkSource>[3], clock: () => number,
  createDrive = googleDriveArtwork, readHistory?: ReadArtworkSourceHistory) {
  const stage = command === 'production-artwork-lossy-stage';
  const record = command === 'production-artwork-lossy-approve';
  const input = resolve(requiredText(values.report, 'Local artwork report path'));
  const invalid = (): never => {
    throw new WorkerError('ARTWORK_LOSSY_EVIDENCE', 'Use the intact lossy review and the current, separately approved production PNG.');
  };
  const read = async (path: string, limit: number) => {
    const directory = dirname(path);
    const identity = checkArtworkDirectory(directory);
    if (!identity || !checkArtworkFile(path, limit)) return invalid();
    const bytes = await readFile(path);
    return bytes.length <= limit && identity === checkArtworkDirectory(directory) ? bytes : invalid();
  };
  const readEvidence = async (path: string) => {
    const bytes = await read(path, 256_000);
    try { return { value: object(JSON.parse(bytes.toString('utf8')), 'Local artwork evidence'), sha256: hash(bytes) }; }
    catch { return invalid(); }
  };
  if (basename(input) !== (stage ? 'local-artwork-review.json' : lossyReportName)) return invalid();
  const saved = stage ? null : await readEvidence(input);
  const parentPath = stage ? input :
    resolve(requiredText(object(saved!.value.original, 'Approved production PNG').reportPath, 'Original review report path'));
  const current = await runLocalArtworkApproval(false, { ...values, report: parentPath }, env, readSource, clock, createDrive, readHistory);
  const parentReport = await readEvidence(parentPath);
  if (parentReport.sha256 !== current.reportSha256) return invalid();

  const directory = stage ? configuredArtworkOutput({ output: requiredText(values.output, 'New lossy review directory') }, env) : dirname(input);
  const name = lossyPngName(current.output.name);
  const pngPath = join(directory, name);
  const reportPath = join(directory, lossyReportName);
  const receiptPath = join(directory, lossyReceiptName);
  if (stage && directory === dirname(parentPath)) return invalid();
  const candidatePath = stage ? resolve(requiredText(values.candidate, 'Owner-reviewable palette PNG path')) : pngPath;
  if ((lstatSync(candidatePath, { throwIfNoEntry: false })?.size ?? 0) > mockupifyDesignPngMaxBytes) {
    throw new WorkerError('MOCKUPIFY_ARTWORK_TOO_LARGE', 'The lossy PNG must fit within 1,500,000 bytes.');
  }
  const candidate = await read(candidatePath, mockupifyDesignPngMaxBytes);
  const dimensions = inspectLossyPalettePng(candidate);
  const sha256 = hash(candidate);
  if (sha256 === current.approval.sha256 || dimensions.width !== current.output.width ||
      dimensions.height !== current.output.height || dimensions.dpi !== current.output.dpi) return invalid();
  const { productSku, artworkSku, variation } = current.request;
  const report = { schemaVersion: 1, mode: 'local_artwork_lossy_review', executionAuthorized: false,
    productSku, artworkSku, variation, sourceDigest: current.sourceDigest, pinnedOriginal: current.original,
    attribution: object(parentReport.value.attribution, 'Reviewed attribution'),
    original: { reportPath: parentPath, reportSha256: current.reportSha256, approvalDigest: parentApprovalDigest(current),
      name: current.output.name, sha256: current.approval.sha256 },
    derived: { name, sha256, sizeBytes: candidate.length, ...dimensions, format: 'indexed_color_transparent_png' } };
  if (stage) {
    checkArtworkDirectory(dirname(directory), true);
    await mkdir(directory, { mode: 0o700 });
    const identity = checkArtworkDirectory(directory);
    await writeFile(pngPath, candidate, { flag: 'wx', mode: 0o600, flush: true });
    if (hash(await read(pngPath, mockupifyDesignPngMaxBytes)) !== sha256 || checkArtworkDirectory(directory) !== identity) return invalid();
    await publishReport(reportPath, report);
    return { ...report, status: 'awaiting_lossy_visual_approval' as const, pngPath, reportPath };
  }
  if (mockupifyDigest(saved!.value) !== mockupifyDigest(report)) return invalid();
  const savedReceipt = record ? null : (await readEvidence(receiptPath)).value;
  const details = savedReceipt ? object(savedReceipt.approval, 'Lossy visual approval') : {
    approvedBy: values['approved-by'], approvedOn: values['approved-on'], evidence: values.evidence, sha256: values.sha256,
  };
  const approvedOn = requiredText(details.approvedOn, 'Owner approval date');
  const date = new Date(approvedOn + 'T00:00:00Z');
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== approvedOn ||
      date.getTime() > clock() || details.sha256 !== sha256 ||
      (record && values['original-sha256'] !== report.original.sha256)) return invalid();
  const approval = { approvedBy: requiredText(details.approvedBy, 'Approving business owner'), approvedOn,
    evidence: requiredText(details.evidence, 'Reference to the owner approval for these exact lossy bytes'), sha256 };
  const receipt = { schemaVersion: 1, scope: 'lossy_palette_visual_review_only', executionAuthorized: false,
    recordedAt: savedReceipt ? requiredText(savedReceipt.recordedAt, 'Receipt timestamp') : new Date(clock()).toISOString(),
    reportSha256: saved!.sha256, originalSha256: report.original.sha256, approval };
  if (savedReceipt && mockupifyDigest(savedReceipt) !== mockupifyDigest(receipt)) return invalid();
  if (record) {
    try { await publishReport(receiptPath, receipt); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      throw new WorkerError('ARTWORK_VISUAL_APPROVAL_EXISTS', 'This lossy PNG already has a receipt. Use lossy status to verify it.');
    }
  }
  return { ...report, status: 'lossy_visual_approval_current' as const, pngPath, reportPath, receiptPath, approval, receipt,
    currentSourceDigest: current.currentSourceDigest, sourceVerification: current.sourceVerification,
    ...(current.driveVersionVerification ? { driveVersionVerification: current.driveVersionVerification } : {}) };
}

export async function runLocalArtworkOptimization(command: OptimizationCommand, values: Record<string, unknown>,
  env: NodeJS.ProcessEnv, readSource: Parameters<typeof verifyLocalArtworkSource>[3], clock: () => number,
  createDrive = googleDriveArtwork, readHistory?: ReadArtworkSourceHistory) {
  const generate = command === 'production-artwork-optimize';
  const record = command === 'production-artwork-optimization-approve';
  const inputPath = resolve(requiredText(values.report, 'Local artwork report path'));
  const invalid = (): never => {
    throw new WorkerError('ARTWORK_OPTIMIZATION_EVIDENCE', 'The optimization requires the intact original approval, derived PNG and review evidence.');
  };
  const readLocalFile = async (path: string, limit: number) => {
    if (!checkArtworkDirectory(dirname(path)) || !checkArtworkFile(path, limit)) return invalid();
    const bytes = await readFile(path);
    return bytes.length <= limit ? bytes : invalid();
  };
  const readEvidence = async (path: string) => {
    const bytes = await readLocalFile(path, 256_000);
    try { return { value: object(JSON.parse(bytes.toString('utf8')), 'Local optimization evidence'), sha256: hash(bytes) }; }
    catch { return invalid(); }
  };
  if (!generate && basename(inputPath) !== optimizationReportName) return invalid();
  const savedReport = generate ? null : await readEvidence(inputPath);
  const originalReportPath = generate ? inputPath :
    requiredText(object(savedReport!.value.original, 'Approved production PNG').reportPath, 'Original approval report path');
  const current = await runLocalArtworkApproval(false, { ...values, report: originalReportPath }, env, readSource, clock, createDrive, readHistory);
  const source = await readLocalFile(join(dirname(current.receiptPath), current.output.name), maxLocalReviewPngBytes);
  if (hash(source) !== current.approval.sha256) return invalid();

  const directory = generate ? configuredArtworkOutput({ output: requiredText(values.output, 'New optimization directory') }, env) : dirname(inputPath);
  const pngName = current.output.name.replace(/\.png$/u, '.mockupify-lossless.png');
  const pngPath = join(directory, pngName);
  const reportPath = join(directory, optimizationReportName);
  const receiptPath = join(directory, optimizationReceiptName);
  const original = { reportPath: resolve(originalReportPath), reportSha256: current.reportSha256,
    approvalDigest: parentApprovalDigest(current), name: current.output.name, sha256: current.approval.sha256, sizeBytes: source.length };
  const { productSku, artworkSku, variation } = current.request;
  const base = { schemaVersion: 1, mode: 'local_artwork_optimization', executionAuthorized: false,
    productSku, artworkSku, variation, original };

  const candidatePath = generate && values.candidate !== undefined ?
    resolve(requiredText(values.candidate, 'Previously reviewed lossless PNG path')) : null;
  if (generate && candidatePath === null) assertProductionWindow(clock(), 90_000);
  const derived = generate && candidatePath === null ? optimizeArtworkPng(source) :
    await readLocalFile(candidatePath ?? pngPath, maxLocalReviewPngBytes);
  if (!derived) return { ...base, status: 'no_smaller_lossless_png', derived: null, reportPath: null };
  assertLosslessArtworkPng(source, derived);
  const report = { ...base,
    derived: { name: pngName, sha256: hash(derived), sizeBytes: derived.length, width: current.output.width,
      height: current.output.height, dpi: current.output.dpi },
    destination: { endpoint: 'POST /api/designs/', field: 'file', documentedLimit: '1.5 MB', maxBytes: mockupifyDesignPngMaxBytes,
      status: derived.length > mockupifyDesignPngMaxBytes ? 'exceeds_worker_ceiling' : 'within_worker_ceiling' },
  };
  if (generate) {
    checkArtworkDirectory(dirname(directory), true);
    try { await mkdir(directory, { mode: 0o700 }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      throw new WorkerError('ARTWORK_LOCAL_OUTPUT_EXISTS', 'Use a new directory for each local artwork optimization.');
    }
    const identity = checkArtworkDirectory(directory);
    await writeFile(pngPath, derived, { flag: 'wx', mode: 0o600, flush: true });
    if (hash(await readLocalFile(pngPath, maxLocalReviewPngBytes)) !== report.derived.sha256 ||
        checkArtworkDirectory(directory) !== identity) return invalid();
    await publishReport(reportPath, report);
    return { ...report, status: 'awaiting_derived_visual_review', pngPath, reportPath };
  }

  if (mockupifyDigest(savedReport!.value) !== mockupifyDigest(report)) return invalid();
  const savedReceipt = record ? null : (await readEvidence(receiptPath)).value;
  const approval = approvalDetails(savedReceipt ? object(savedReceipt.approval, 'Derived visual approval') : {
    approvedBy: values['approved-by'], approvedOn: values['approved-on'], workerCommit: values['worker-commit'], sha256: values.sha256,
  });
  if (approval.sha256 !== report.derived.sha256) return invalid();
  const receipt = { schemaVersion: 1, scope: 'derived_visual_review_only', executionAuthorized: false,
    reportSha256: savedReport!.sha256, sourceSha256: original.sha256, approval };
  if (savedReceipt && mockupifyDigest(savedReceipt) !== mockupifyDigest(receipt)) return invalid();
  if (record) {
    try { await publishReport(receiptPath, receipt); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      throw new WorkerError('ARTWORK_VISUAL_APPROVAL_EXISTS', 'This derived PNG already has an approval receipt. Use optimization status to verify it.');
    }
  }
  return { ...report, status: 'derived_visual_approval_current', pngPath, reportPath, receiptPath,
    approval, sourceDigest: current.sourceDigest, pinnedOriginal: current.original,
    currentSourceDigest: current.currentSourceDigest, sourceVerification: current.sourceVerification,
    ...(current.driveVersionVerification ? { driveVersionVerification: current.driveVersionVerification } : {}) };
}

// Explicit report inputs use the same approval verification as the standalone status commands.
export async function readQueueArtworkReview(path: string, values: Record<string, unknown>, env: NodeJS.ProcessEnv,
  readSource: Parameters<typeof verifyLocalArtworkSource>[3], clock: () => number, createDrive = googleDriveArtwork,
  readHistory?: ReadArtworkSourceHistory) {
  const reportPath = resolve(path);
  const directory = dirname(reportPath);
  const optimized = basename(reportPath) === optimizationReportName;
  const lossy = basename(reportPath) === lossyReportName;
  if ((!optimized && !lossy && basename(reportPath) !== 'local-artwork-review.json') ||
      !checkArtworkDirectory(directory) || !checkArtworkFile(reportPath, 256_000)) {
    throw new WorkerError('ARTWORK_REPORT_INVALID', 'Use a regular local artwork review or derivative report.');
  }
  const report = object(JSON.parse(await readFile(reportPath, 'utf8')), 'Artwork review report');
  if (report.mode !== (lossy ? 'local_artwork_lossy_review' : optimized ? 'local_artwork_optimization' : 'local_artwork_review') ||
      report.executionAuthorized !== false) {
    throw new WorkerError('ARTWORK_REPORT_INVALID', 'Use the original worker-generated local review report.');
  }
  const request = optimized || lossy ? report : object(report.request, 'Artwork review assignment');
  const productSku = requiredText(request.productSku, 'Product SKU');
  const artworkSku = requiredText(request.artworkSku, 'Artwork SKU');
  const variation = artworkVariations.find(entry => entry === request.variation);
  const name = variation && productionArtworkName({ filenameTemplate: '{ArtworkSKU}-{Variation}.png' }, artworkSku, variation);
  if (!variation || !name) throw new WorkerError('ARTWORK_REPORT_INVALID', 'The review is missing an exact artwork assignment.');
  const pngPath = join(directory, lossy ? lossyPngName(name) : optimized ? name.replace(/\.png$/u, '.mockupify-lossless.png') : name);
  const info = lstatSync(pngPath, { throwIfNoEntry: false });
  const sizeBytes = info?.isFile() ? info.size : null;
  const receiptPath = join(directory, lossy ? lossyReceiptName : optimized ? optimizationReceiptName : 'local-artwork-approval.json');
  const png = object(optimized || lossy ? report.derived : report.generated, 'Artwork review PNG');

  let issue: string | null = sizeBytes === null ? 'ARTWORK_REVIEW_FILE_UNAVAILABLE' : 'ARTWORK_VISUAL_APPROVAL_REQUIRED';
  let checked: { sourceDigest: string; currentSourceDigest: string; approval: Omit<ReturnType<typeof approvalDetails>, 'workerCommit'>;
    original: Awaited<ReturnType<typeof verifyLocalArtworkSource>>['original'] } | null = null;
  let lossyApproval: VerifiedLossyArtwork | undefined;
  if (sizeBytes !== null && lstatSync(receiptPath, { throwIfNoEntry: false })) {
    try {
      if (lossy) {
        const result = await runLocalLossyArtwork('production-artwork-lossy-status',
          { ...values, report: reportPath }, env, readSource, clock, createDrive, readHistory);
        if (result.status === 'lossy_visual_approval_current' && result.productSku === productSku &&
            result.artworkSku === artworkSku && result.variation === variation && result.derived.sha256 === png.sha256) {
          lossyApproval = result;
          checked = { sourceDigest: result.sourceDigest, currentSourceDigest: result.currentSourceDigest,
            approval: result.approval, original: result.pinnedOriginal };
        }
      } else if (optimized) {
        const result = await runLocalArtworkOptimization('production-artwork-optimization-status',
          { ...values, report: reportPath }, env, readSource, clock, createDrive, readHistory);
        if ('approval' in result && result.approval && result.pinnedOriginal && result.sourceDigest && result.currentSourceDigest &&
            result.productSku === productSku && result.artworkSku === artworkSku && result.variation === variation &&
            result.derived.sha256 === png.sha256) {
          checked = { sourceDigest: result.sourceDigest, currentSourceDigest: result.currentSourceDigest,
            approval: result.approval, original: result.pinnedOriginal };
        }
      } else {
        const result = await runLocalArtworkApproval(false, { ...values, report: reportPath }, env, readSource, clock, createDrive, readHistory);
        if (result.request.productSku === productSku && result.request.artworkSku === artworkSku && result.request.variation === variation &&
            result.approval.sha256 === png.sha256) checked = result;
      }
      issue = checked ? null : 'ARTWORK_VISUAL_APPROVAL_INVALID';
    } catch (error) {
      issue = asWorkerError(error).code;
    }
  }
  const parent = optimized || lossy ? object(report.original, 'Approved production PNG') : null;
  return { productSku, artworkSku, variation, reportPath, pngPath, sizeBytes, optimized, issue, checked,
    ...(lossy ? { lossy, lossyApproval } : {}),
    derivedFromSha256: typeof parent?.sha256 === 'string' ? parent.sha256 : null,
    reportedSha256: typeof png.sha256 === 'string' ? png.sha256 : null };
}

const inventoryReportName = 'inventory.json';
const inventoryReportLimit = 64_000_000;

type ArtworkInventoryReport = {
  schemaVersion: 1;
  mode: 'artwork_inventory';
  executionAuthorized: false;
  snapshot: string;
  configDigest: string;
  verifiedAt: number;
  artworkSku: string | null;
  assignments: ArtworkAssignment[];
  candidates: Candidate[];
};

function inventoryConfigDigest(config: ReturnType<typeof readArtworkConfig>) {
  return mockupifyDigest({ ...config, garmentVariations: [...config.garmentVariations] });
}

function readInventoryReport(path: string) {
  const invalid = () => { throw new WorkerError('ARTWORK_INVENTORY_REPORT', 'Use a complete inventory.json in its dedicated inventory directory.'); };
  if (basename(path) !== inventoryReportName || !inventoryName.test(basename(dirname(path))) ||
      !checkArtworkDirectory(dirname(path)) || !checkArtworkFile(path, inventoryReportLimit)) return invalid();
  const envelope = object(readJson(path, 'artwork inventory report'), 'Artwork inventory report');
  const report = envelope.report as ArtworkInventoryReport;
  if (report?.schemaVersion !== 1 || report.mode !== 'artwork_inventory' || report.executionAuthorized !== false ||
      !Number.isSafeInteger(report.verifiedAt) || !Array.isArray(report.assignments) || !Array.isArray(report.candidates) ||
      report.assignments.some(entry => entry.manifestIncluded !== false || entry.generatedArtwork !== undefined) ||
      report.candidates.some(candidate => candidate.stagedPath !== null) || envelope.digest !== mockupifyDigest(report)) return invalid();
  return report;
}

export function readCurrentArtworkInventory(path: string, snapshot: Snapshot, config: ReturnType<typeof readArtworkConfig> | null, now: number) {
  const report = readInventoryReport(resolve(path));
  if (!config || report.configDigest !== inventoryConfigDigest(config) || report.snapshot !== artworkSnapshotDigest(snapshot) ||
      discoveryIssue(snapshot, now) || now < report.verifiedAt || now - report.verifiedAt >= maxDiscoveryAgeMs) {
    throw new WorkerError('ARTWORK_INVENTORY_STALE', 'Use an inventory for the current queue snapshot and the exact reviewed artwork configuration.');
  }
  return report;
}

export async function runArtworkInventory(values: Record<string, unknown>, env: NodeJS.ProcessEnv, queue: ProductionQueue | undefined,
  clock: () => number, createDrive = googleDriveArtwork, readSource = () => readMasterInputSupervisedRows()) {
  const output = configuredArtworkOutput(values, env, true);
  const snapshot = queue?.snapshot();
  if (!queue || !snapshot || discoveryIssue(snapshot, clock())) {
    throw new WorkerError('ARTWORK_INVENTORY_QUEUE_REQUIRED', 'Use an existing queue with current, complete Shopify coverage.');
  }
  const config = readArtworkConfig(requiredText(values.config ?? env.TEES4_PRODUCTION_ARTWORK_CONFIG,
    'TEES4_PRODUCTION_ARTWORK_CONFIG or --config'));
  const artworkSku = values['artwork-sku'] === undefined ? null : requiredText(values['artwork-sku'], 'Exact Artwork SKU');
  const sources = queue.readSourceObservations(snapshot.items.flatMap(item => item.source ? [item.source.digest] : []));
  const snapshotId = artworkSnapshotDigest(snapshot);
  const latest = latestArtworkScan(output, inventoryName);
  const previousPath = latest && join(latest, inventoryReportName);
  const previous = previousPath && checkArtworkFile(previousPath) ? readInventoryReport(previousPath).candidates : [];
  const liveAttributionRows = config.attributions.some(record => record.sheetVendor && (!artworkSku || record.artworkSku === artworkSku)) ?
    await readSource() : undefined;
  const result = await discoverProductionArtwork({ snapshot, sources, config, drive: createDrive(config.folders), clock, liveAttributionRows,
    inventory: { artworkSku, previous } });
  if (artworkSku && !result.assignments.length) {
    throw new WorkerError('ARTWORK_INVENTORY_ASSIGNMENT', 'No active assignment matches that exact Artwork SKU in this queue.');
  }
  const counts = (items: ArtworkAssignment[]) => {
    const blockers = new Map<string, number>();
    for (const item of items) for (const issue of item.issues) blockers.set(issue, (blockers.get(issue) ?? 0) + 1);
    return { assignments: items.length, artworkSkus: new Set(items.map(item => item.artworkSku)).size,
      byBlocker: Object.fromEntries([...blockers].sort(([a], [b]) => a.localeCompare(b))) };
  };
  const summary = { ...counts(result.assignments), ...result.inventory!,
    byVariation: Object.fromEntries([...artworkVariations, null].map(variation => [variation ?? 'Unmapped',
      counts(result.assignments.filter(item => item.variation === variation))])) };
  const verifiedAt = clock();
  if (artworkSnapshotDigest(queue.snapshot()) !== snapshotId || discoveryIssue(snapshot, verifiedAt)) {
    throw new WorkerError('ARTWORK_QUEUE_CHANGED', 'The queue changed or expired during inventory.');
  }
  const report: ArtworkInventoryReport = { schemaVersion: 1, mode: 'artwork_inventory', executionAuthorized: false,
    snapshot: snapshotId, configDigest: inventoryConfigDigest(config), verifiedAt, artworkSku,
    assignments: result.assignments, candidates: result.candidates };
  const envelope = { digest: mockupifyDigest(report), report, summary };
  if (Buffer.byteLength(JSON.stringify(envelope, null, 2)) > inventoryReportLimit) {
    throw new WorkerError('ARTWORK_INVENTORY_REPORT_LIMIT', 'The inventory report exceeds the local report size limit.');
  }
  configuredArtworkOutput(values, env, true);
  const rootIdentity = checkArtworkDirectory(output, true);
  const directory = await createScanDirectory(output, verifiedAt, 'inventory');
  if (checkArtworkDirectory(output) !== rootIdentity || !checkArtworkDirectory(directory)) {
    throw new WorkerError('ARTWORK_OUTPUT_DIRECTORY', 'The inventory directory changed during discovery.');
  }
  const reportPath = join(directory, inventoryReportName);
  await publishReport(reportPath, envelope);
  return { mode: report.mode, executionAuthorized: false, artworkSku, summary, reportPath };
}

export async function runArtworkCommand(command: 'production-artwork-discover' | 'production-artwork-status',
  values: Record<string, unknown>, env: NodeJS.ProcessEnv, queue: ProductionQueue | undefined, clock: () => number, createDrive = googleDriveArtwork, readSource = () => readMasterInputSupervisedRows()) {
  const output = configuredArtworkOutput(values, env);
  const limit = values.limit === undefined ? undefined : integer(
    typeof values.limit === 'string' && /^\d+$/.test(values.limit) ? Number(values.limit) : NaN, 'Artwork detail limit', 1, 50);
  const snapshot = queue?.snapshot() ?? { scan: null, items: [], coverage: null, pending: [] };
  if (command === 'production-artwork-status') return status(output, snapshot, clock(), limit);
  if (!queue || !snapshot.scan) throw new WorkerError('ARTWORK_QUEUE_REQUIRED', 'Run production discovery before artwork discovery.');

  const config = readArtworkConfig(requiredText(values.config ?? env.TEES4_PRODUCTION_ARTWORK_CONFIG,
    'TEES4_PRODUCTION_ARTWORK_CONFIG or --config'));
  const phaseCInputs = readPreparationEvidence(values.evidence === undefined ? env.TEES4_PRODUCTION_PREPARATION_EVIDENCE :
    requiredText(values.evidence, 'Phase C preparation evidence path'));
  const approvedTemplates = new Map(readApprovedMockupifyConfig().config.mappings.map(mapping => [mapping.garment, mapping.templateId]));
  const sources = queue.readSourceObservations(snapshot.items.flatMap(item => item.source ? [item.source.digest] : []));
  for (const source of snapshot.pending) sources.set(source.digest, source.rows);
  const rootIdentity = checkArtworkDirectory(output, true);
  const directory = await createScanDirectory(output, clock());
  const scanIdentity = checkArtworkDirectory(directory);
  const assertLocation = () => {
    if (checkArtworkDirectory(output) !== rootIdentity || checkArtworkDirectory(directory) !== scanIdentity) {
      throw new WorkerError('ARTWORK_OUTPUT_DIRECTORY', 'The artwork evidence directory changed during discovery.');
    }
  };
  const reportPath = join(directory, 'report.json');
  const fileOptions = { mode: 0o600, flag: 'wx' };
  const staged = new Map<string, string>();
  const snapshotId = artworkSnapshotDigest(snapshot);
  let report: ArtworkScanReport;
  let candidates: Awaited<ReturnType<typeof discoverProductionArtwork>>['candidates'];
  try {
    const result = await discoverProductionArtwork({
      snapshot, sources, config, phaseCInputs, approvedTemplates, clock,
      liveAttributionRows: config.attributions.some(record => record.sheetVendor) ? await readSource() : undefined,
      drive: createDrive(config.folders),
      async readStaged(name) {
        assertLocation();
        const path = join(directory, name);
        if (!/^[a-f0-9]{64}\.png$/.test(name) || !checkArtworkFile(path, maxArtworkBytes)) {
          throw new WorkerError('ARTWORK_STAGED_SOURCE_UNAVAILABLE', 'The staged original must be a regular PNG inside the scan directory.');
        }
        return readFile(path);
      },
      async stage(digest, bytes) {
        const saved = staged.get(digest);
        if (saved) return saved;
        const name = `${digest}.png`;
        assertLocation();
        const path = join(directory, name);
        await writeFile(path, bytes, fileOptions);
        const savedBytes = await readFile(path);
        if (createHash('sha256').update(savedBytes).digest('hex') !== digest) {
          throw new WorkerError('ARTWORK_STAGED_CHECKSUM', 'The staged file did not match its SHA-256 after writing.');
        }
        staged.set(digest, name);
        return name;
      },
    });
    if (artworkSnapshotDigest(queue.snapshot()) !== snapshotId) {
      throw new WorkerError('ARTWORK_QUEUE_CHANGED', 'The production queue changed during artwork discovery.');
    }
    assertLocation();
    const manifestPath = join(directory, managedArtworkManifest);
    const manifest = { ...result.manifest, driveArtwork: { snapshot: snapshotId } };
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2), fileOptions);
    candidates = result.candidates;
    report = { schemaVersion: 1, snapshot: snapshotId, verifiedAt: new Date(clock()).toISOString(), status: 'complete', manifestPath, manifestDigest: mockupifyDigest(manifest),
      skippedAssignments: result.skippedAssignments, assignments: result.assignments,
      ...(result.automaticProduction ? { automaticProduction: result.automaticProduction } : {}) };
  } catch (error) {
    report = { schemaVersion: 1, snapshot: snapshotId, verifiedAt: new Date(clock()).toISOString(), status: 'failed', manifestPath: null,
      skippedAssignments: 0, assignments: [], error: asWorkerError(error).code };
    assertLocation();
    await publishReport(reportPath, report);
    throw error;
  }
  assertLocation();
  await publishReport(reportPath, { ...report, candidates });
  const current = managedArtworkCurrent(report.manifestPath!, report.manifestDigest!, artworkSnapshotDigest(queue.snapshot()));
  return { ...summarize(report, current, limit), reportPath };
}
