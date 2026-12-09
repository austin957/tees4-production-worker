import { DatabaseSync } from 'node:sqlite';
import { lstatSync } from 'node:fs';

export type ArtworkUploadHandoff = {
  artworkSku: string;
  variation: string;
  status: 'UPLOADED' | 'REUSED';
  outputSha256: string;
  sourceSha256: string;
  driveFileId: string;
  sizeBytes: number;
  recordedAt: number;
};

/** Select only the latest outcome for each artwork and variation.
 * An interrupted or blocked later attempt invalidates a historical success.
 * A schedule deferral leaves the last verified receipt available for live revalidation.
 * This is evidence to verify, never an authorization to export.
 */
export function latestArtworkUploadHandoffs(runs: { recorded_at: number; report: string }[], includeSourcePin = false) {
  const latest = new Map<string, (ArtworkUploadHandoff & {
    sourcePin?: { fileId: string; revisionId: string; version: string; sha256: string };
  }) | null>();
  for (const run of [...runs].sort((a, b) => a.recorded_at - b.recorded_at)) {
    let parsed: unknown;
    try { parsed = JSON.parse(run.report); } catch { continue; }
    if (!parsed || typeof parsed !== 'object' || !('results' in parsed) ||
        !Array.isArray(parsed.results)) continue;
    for (const row of parsed.results) {
      if (!row || typeof row !== 'object' || typeof row.artworkSku !== 'string' ||
          typeof row.variation !== 'string') continue;
      if ((row.status === 'DEFERRED' && row.issue === 'PRODUCTION_WINDOW') ||
          row.sourceObservationRebaseline?.previewOnly === true) continue;
      const key = row.artworkSku + '\u0000' + row.variation;
      const valid = (row.status === 'UPLOADED' || row.status === 'REUSED') &&
        typeof row.driveFileId === 'string' && row.driveFileId.length > 0 &&
        /^[a-f0-9]{64}$/u.test(row.output?.sha256 ?? '') &&
        /^[a-f0-9]{64}$/u.test(row.source?.sha256 ?? '') &&
        Number.isSafeInteger(row.output?.sizeBytes) && row.output.sizeBytes > 0;
      latest.set(key, valid ? {
        artworkSku: row.artworkSku, variation: row.variation, status: row.status,
        driveFileId: row.driveFileId, outputSha256: row.output.sha256,
        sourceSha256: row.source.sha256, sizeBytes: row.output.sizeBytes,
        recordedAt: run.recorded_at,
        ...(includeSourcePin && [row.source.fileId, row.source.revisionId, row.source.version].every(
          value => typeof value === 'string' && value.trim()) ? {
            sourcePin: { fileId: row.source.fileId, revisionId: row.source.revisionId, version: row.source.version, sha256: row.source.sha256 },
          } : {}),
      } : null);
    }
  }
  return [...latest.values()].filter(value => value !== null);
}

export function readArtworkUploadHandoffs(path: string, includeSourcePin = false) {
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) return [];
  const db = new DatabaseSync(path, { readOnly: true, timeout: 5000 });
  try {
    const runs = db.prepare('SELECT recorded_at, report FROM artwork_runs ORDER BY recorded_at, id')
      .all() as { recorded_at: number; report: string }[];
    return latestArtworkUploadHandoffs(runs, includeSourcePin);
  } finally {
    db.close();
  }
}
