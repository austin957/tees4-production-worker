import { createHash } from 'node:crypto';
import { link, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { artworkOutputRoot, artworkSnapshotDigest, checkArtworkDirectory, checkArtworkFile, latestArtworkScan,
  managedArtworkCurrent, managedArtworkManifest } from './artwork-evidence-storage.js';
import { integer, requiredText } from './config.js';
import { googleDriveArtwork, maxArtworkBytes } from './google-drive-artwork.js';
import { readApprovedMockupifyConfig } from './mockupify-preparation.js';
import { mockupifyDigest } from './mockupify-writer-model.js';
import { asWorkerError, WorkerError } from './model.js';
import { artworkVariations, readArtworkConfig } from './production-artwork-config.js';
import { discoverProductionArtwork, reviewProductionArtwork } from './production-artwork.js';
import type { ArtworkAssignment } from './production-artwork.js';
import { maxDiscoveryAgeMs } from './production-preparation.js';
import { readPreparationEvidence } from './production-preparation-input.js';
import type { ProductionQueue } from './production-queue.js';

type Snapshot = ReturnType<ProductionQueue['snapshot']>;
type Report = {
  schemaVersion: 1;
  snapshot: string;
  verifiedAt: string;
  status: 'complete' | 'failed';
  manifestPath: string | null;
  manifestDigest?: string;
  skippedAssignments: number;
  assignments: ArtworkAssignment[];
  automaticProduction?: NonNullable<Awaited<ReturnType<typeof discoverProductionArtwork>>['automaticProduction']>;
  error?: string;
};

function summarize(report: Report, current: boolean, limit?: number) {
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

async function status(root: string, snapshot: Snapshot, now: number, limit?: number) {
  const latest = latestArtworkScan(root);
  if (!latest) return emptyStatus('no_scan');
  const path = join(latest, 'report.json');
  if (!checkArtworkFile(path)) return emptyStatus('interrupted');
  try {
    const report = JSON.parse(await readFile(path, 'utf8')) as Report;
    if (report.schemaVersion !== 1 || !Array.isArray(report.assignments) || !['complete', 'failed'].includes(report.status)) {
      throw new WorkerError('ARTWORK_REPORT_INVALID', 'The saved artwork report is invalid.');
    }
    const age = typeof snapshot.scan?.finishedAt === 'number' ? now - snapshot.scan.finishedAt : Infinity;
    const current = report.snapshot === artworkSnapshotDigest(snapshot) && age >= 0 && age < maxDiscoveryAgeMs && (report.status === 'failed' ||
      typeof report.manifestDigest === 'string' && managedArtworkCurrent(join(latest, managedArtworkManifest),
        report.manifestDigest, report.snapshot));
    return { ...summarize({ ...report, manifestPath: join(latest, managedArtworkManifest) }, current, limit), reportPath: path };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyStatus('interrupted');
    throw error;
  }
}

async function createScanDirectory(root: string, now: number) {
  const started = String(now).padStart(13, '0');
  for (let sequence = 0; sequence <= 999_999; sequence++) {
    const directory = join(root, `scan-${started}-${String(sequence).padStart(6, '0')}`);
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
  const temporary = path + '.tmp';
  await writeFile(temporary, JSON.stringify(value, null, 2), { flag: 'wx', mode: 0o600 });
  // Link atomically without replacing an existing report.
  await link(temporary, path);
  await unlink(temporary);
}

function configuredArtworkOutput(values: Record<string, unknown>, env: NodeJS.ProcessEnv) {
  const databases = [env.TEES4_PRODUCTION_QUEUE_DATABASE, env.TEES4_DATABASE ?? '.tees4/worker.sqlite']
    .flatMap(path => path ? [path, ...['-wal', '-shm', '-journal'].map(suffix => path + suffix)] : []);
  const backups: unknown = env.TEES4_PRODUCTION_ARTWORK_BACKUP_DIRECTORIES === undefined ? [] :
    JSON.parse(env.TEES4_PRODUCTION_ARTWORK_BACKUP_DIRECTORIES);
  if (!Array.isArray(backups) || !backups.every(path => typeof path === 'string' && path.trim())) {
    throw new WorkerError('ARTWORK_BACKUP_DIRECTORIES', 'Configure backup locations as a JSON array of local directory paths.');
  }
  return artworkOutputRoot(requiredText(values.output ?? env.TEES4_PRODUCTION_ARTWORK_OUTPUT_DIRECTORY,
    'TEES4_PRODUCTION_ARTWORK_OUTPUT_DIRECTORY or --output'), [...databases, ...backups]);
}

export async function runLocalArtworkReview(values: Record<string, unknown>, env: NodeJS.ProcessEnv,
  readSource: Parameters<typeof reviewProductionArtwork>[3], clock: () => number, createDrive = googleDriveArtwork) {
  const variation = artworkVariations.find(entry => entry === values.variation);
  if (!variation) throw new WorkerError('CLI_USAGE', 'Supply an exact Adult, Youth, Toddler or Infant variation.');
  const request = {
    rowNumber: integer(typeof values.row === 'string' && /^\d+$/.test(values.row) ? Number(values.row) : NaN, 'Master Input row', 2, 1_000_000),
    productSku: requiredText(values['product-sku'], 'Exact Product SKU'),
    artworkSku: requiredText(values['artwork-sku'], 'Exact Artwork SKU'),
    fileId: requiredText(values['file-id'], 'Exact approved Drive file ID'),
    sourceName: requiredText(values['source-name'], 'Exact approved Drive filename'),
    attribution: requiredText(values.attribution, 'Exact designer attribution'),
    variation,
  };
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

export async function runArtworkCommand(command: 'production-artwork-discover' | 'production-artwork-status',
  values: Record<string, unknown>, env: NodeJS.ProcessEnv, queue: ProductionQueue | undefined, clock: () => number, createDrive = googleDriveArtwork) {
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
  const approvedGarments = new Set(readApprovedMockupifyConfig().config.mappings.map(mapping => mapping.garment));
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
  let report: Report;
  let candidates: Awaited<ReturnType<typeof discoverProductionArtwork>>['candidates'];
  try {
    const result = await discoverProductionArtwork({
      snapshot, sources, config, phaseCInputs, approvedGarments, clock,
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
