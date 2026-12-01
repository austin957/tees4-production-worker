import { lstatSync, mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { readJson } from './config.js';
import { mockupifyDigest } from './mockupify-writer-model.js';
import { WorkerError } from './model.js';
import type { ProductionQueue } from './production-queue.js';

type Snapshot = ReturnType<ProductionQueue['snapshot']>;
export const managedArtworkManifest = 'phase-c-evidence.json';
const scanName = /^scan-\d{13}-\d{6}$/;
export const inventoryName = /^inventory-\d{13}-\d{6}$/;

export function artworkSnapshotDigest(snapshot: Snapshot) {
  return mockupifyDigest([snapshot.scan, snapshot.coverage, snapshot.items, snapshot.pending]);
}

function invalid(): never {
  throw new WorkerError('ARTWORK_OUTPUT_DIRECTORY', 'Use a dedicated evidence directory with real directory components, separate from SQLite and backup storage.');
}

export function checkArtworkDirectory(path: string, create = false) {
  const root = parse(path).root;
  let directory = root;
  let identity = '';
  for (const part of path.slice(root.length).split(sep).filter(Boolean)) {
    directory = join(directory, part);
    let info = lstatSync(directory, { throwIfNoEntry: false, bigint: true });
    if (!info && create) {
      try { mkdirSync(directory, { mode: 0o700 }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
      info = lstatSync(directory, { bigint: true });
    }
    if (!info) return null;
    if (!info.isDirectory() || info.isSymbolicLink()) return invalid();
    identity += `/${info.dev}:${info.ino}`;
  }
  return identity || invalid();
}

function canonical(path: string): string {
  try { return realpathSync.native(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return join(canonical(dirname(path)), basename(path));
  }
}

function contains(root: string, path: string) {
  const name = relative(root, path);
  return !name || (name !== '..' && !name.startsWith('..' + sep) && !isAbsolute(name));
}

export function artworkOutputRoot(path: string, protectedPaths: string[], entryName = scanName) {
  if (path.split(/[\\/]/u).includes('..')) return invalid();
  const root = resolve(path);
  if (checkArtworkDirectory(root) !== null && readdirSync(root).some(name => !entryName.test(name))) return invalid();
  if (entryName === inventoryName) {
    for (let parent = dirname(root); dirname(parent) !== parent; parent = dirname(parent)) {
      if (checkArtworkDirectory(parent) !== null && readdirSync(parent).some(name => scanName.test(name) ||
          ['local-artwork-review.json', 'local-artwork-approval.json', 'local-artwork-optimization.json',
            'local-artwork-lossy-review.json', 'local-artwork-lossy-approval.json', managedArtworkManifest].includes(name))) {
        return invalid();
      }
    }
  }
  for (const entry of protectedPaths) {
    for (const location of [resolve(entry), canonical(resolve(entry))]) {
      if (contains(root, location) || contains(location, root)) return invalid();
    }
  }
  return root;
}

export function latestArtworkScan(root: string, entryName = scanName) {
  if (checkArtworkDirectory(root) === null) return null;
  // Include scan-named symlinks so they cannot hide an attempted successor to an older report.
  const latest = readdirSync(root).filter(name => entryName.test(name)).sort().at(-1);
  if (!latest) return null;
  const directory = join(root, latest);
  if (checkArtworkDirectory(directory) === null) return invalid();
  return directory;
}

export function checkArtworkFile(path: string, maxBytes = Infinity) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  return !!info?.isFile() && info.size <= maxBytes;
}

export function managedArtworkCurrent(path: string, digest: string, snapshot: string) {
  const directory = dirname(path);
  try {
    if (basename(path) !== managedArtworkManifest || latestArtworkScan(dirname(directory)) !== directory ||
        !checkArtworkFile(path) || !checkArtworkFile(join(directory, 'report.json'))) return false;
    const report = readJson(join(directory, 'report.json'), 'Drive artwork scan report') as Record<string, unknown>;
    return report?.schemaVersion === 1 && report.status === 'complete' && report.snapshot === snapshot &&
      report.manifestDigest === digest && mockupifyDigest(readJson(path, 'Drive artwork preparation manifest')) === digest;
  } catch {
    return false;
  }
}
