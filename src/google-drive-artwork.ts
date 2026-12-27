import { createHash } from 'node:crypto';
import { guardUnattendedRequest } from './production-schedule.js';
import { GoogleAuth } from 'google-auth-library';
import { Readable } from 'node:stream';
import { artworkDeadline, ArtworkReadRetry, artworkRetryAfter, googleArtworkAuthOptions, retryArtworkRead } from './artwork-network.js';
import { isDeepStrictEqual } from 'node:util';
import { WorkerError } from './model.js';

export const driveArtworkScope = 'https://www.googleapis.com/auth/drive.readonly';
export const maxArtworkBytes = 25_000_000;
const folderMime = 'application/vnd.google-apps.folder';
const fields = 'id,name,mimeType,parents,driveId,version,headRevisionId,sha256Checksum,size,trashed,createdTime,modifiedTime,owners(emailAddress,displayName),capabilities(canDownload),properties,appProperties,imageMediaMetadata(width,height)';
const origin = 'https://www.googleapis.com';
const maxPages = 1000;

export interface AuthorizedArtworkFolder { id: string; driveId: string | null }
export interface DriveArtworkFile {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
  driveId: string | null;
  version: string | null;
  sha256Checksum?: string;
  revisionId: string | null;
  size: number | null;
  createdTime?: string | null;
  modifiedTime: string | null;
  owners: { email: string | null; name: string | null }[];
  canDownload: boolean;
  artworkSkus: string[];
  artworkRoles: string[];
  artworkVariations: string[];
  attributions: string[];
  reportedDimensions: { width: number; height: number } | null;
}

export type DriveRead = (url: URL, type: 'json' | 'stream') => Promise<unknown>;

export function driveId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]+$/.test(value);
}

function invalid(): never {
  throw new WorkerError('DRIVE_ARTWORK_RESPONSE', 'Drive returned malformed or incomplete artwork metadata.');
}
function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return invalid();
  return value as Record<string, unknown>;
}
function text(value: unknown): string {
  if (typeof value !== 'string' || !value) return invalid();
  return value;
}
function nullableText(value: unknown) {
  return value == null ? null : text(value);
}
function decimal(value: unknown) {
  if (value == null) return null;
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return invalid();
  return value;
}

function metadata(raw: unknown): DriveArtworkFile {
  const value = record(raw);
  const { id, parents = [], driveId: sharedDriveId, owners = [] } = value;
  if (!driveId(id) || value.trashed !== false || !Array.isArray(parents) || !parents.every(driveId) ||
      (sharedDriveId != null && !driveId(sharedDriveId)) || !Array.isArray(owners)) return invalid();
  const size = decimal(value.size);
  const dimensions = value.imageMediaMetadata == null ? null : record(value.imageMediaMetadata);
  const properties = [value.properties, value.appProperties].filter(item => item != null).map(record);
  const property = (key: string) => [...new Set(properties.flatMap(bag => bag[key] == null ? [] : [text(bag[key])]))].sort();
  return {
    id, name: text(value.name), mimeType: text(value.mimeType), parents: [...parents].sort(), driveId: sharedDriveId ?? null,
    ...(typeof value.sha256Checksum === "string" ? { sha256Checksum: value.sha256Checksum } : {}),
    version: decimal(value.version), revisionId: nullableText(value.headRevisionId),
    size: size === null ? null : Number.isSafeInteger(Number(size)) ? Number(size) : invalid(),
    ...(value.createdTime === undefined ? {} : { createdTime: nullableText(value.createdTime) }),
    modifiedTime: nullableText(value.modifiedTime), owners: owners.map(owner => {
      const entry = record(owner);
      return { email: nullableText(entry.emailAddress), name: nullableText(entry.displayName) };
    }).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    canDownload: value.capabilities != null && record(value.capabilities).canDownload === true,
    artworkSkus: property('artworkSku'), artworkRoles: property('artworkRole'), artworkVariations: property('artworkVariation'),
    attributions: property('designerAttribution'),
    reportedDimensions: dimensions && typeof dimensions.width === 'number' && typeof dimensions.height === 'number' &&
      Number.isSafeInteger(dimensions.width) && Number.isSafeInteger(dimensions.height) && dimensions.width > 0 && dimensions.height > 0
      ? { width: dimensions.width, height: dimensions.height } : null,
  };
}

async function* responseBytes(body: NonNullable<Response['body']>) {
  const reader = body.getReader();
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return;
      yield chunk.value;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export function authenticatedArtworkRead(options: {
  headers?: (url: URL) => Promise<HeadersInit>; fetcher?: typeof fetch; timeoutMs?: number; sleep?: (delay: number) => Promise<void>;
} = {}): DriveRead {
  const auth = new GoogleAuth({ scopes: [driveArtworkScope], clientOptions: googleArtworkAuthOptions });
  const { headers = url => auth.getRequestHeaders(url), fetcher = fetch, timeoutMs = 20_000, sleep } = options;
  return (url, type) => retryArtworkRead(async () => {
    let stage = 'AUTH';
    try {
      return await artworkDeadline(timeoutMs, new WorkerError('DRIVE_ARTWORK_TIMEOUT',
        'Drive authentication, headers, or response exceeded its deadline.', true), async signal => {
        guardUnattendedRequest();
        const authenticated = await headers(url);
        signal.throwIfAborted();
        guardUnattendedRequest();
        stage = 'READ';
        const response = await fetcher(url, { headers: authenticated, method: 'GET', redirect: 'error', signal });
        if (response.ok) {
          if (type === 'json') return await response.json();
          if (!response.body) throw new WorkerError('DRIVE_ARTWORK_RESPONSE', 'Drive returned no download body.');
          return Readable.from(responseBytes(response.body));
        }
        const retryAfter = response.headers.get('retry-after');
        const details = response.status === 403 ? await response.json().catch(() => null) : null;
        if (response.status !== 403) void response.body?.cancel().catch(() => undefined);
        const reasons: unknown = details?.error?.errors;
        const quota = response.status === 429 || response.status === 403 && (retryAfter !== null || Array.isArray(reasons) &&
          reasons.some(error => ['rateLimitExceeded', 'userRateLimitExceeded'].includes(error?.reason)));
        if (quota || response.status === 408 || response.status >= 500) {
          throw new ArtworkReadRetry(quota ? 'DRIVE_ARTWORK_RATE_LIMIT' : 'DRIVE_ARTWORK_TRANSIENT',
            'Drive throttled or failed the read. Retry later if the issue persists.', artworkRetryAfter(retryAfter));
        }
        throw new WorkerError('DRIVE_ARTWORK_ACCESS', 'Drive rejected the read. Check credentials and folder access.');
      });
    } catch (error) {
      if (error instanceof WorkerError) throw error;
      throw new WorkerError(stage === 'AUTH' ? 'DRIVE_ARTWORK_AUTH_UNAVAILABLE' : 'DRIVE_ARTWORK_TRANSIENT',
        'Drive could not complete the authenticated read.', true);
    }
    // The download adapter retries a full transfer, including its body, under a separate deadline.
  }, type === 'stream' ? 1 : 3, sleep);
}

export function googleDriveArtwork(authorized: readonly AuthorizedArtworkFolder[], read = authenticatedArtworkRead(), downloadTimeoutMs = 75_000) {
  const folders = new Map(authorized.map(folder => [folder.id, folder]));
  const checked = new Set<string>();
  const seen = new Map<string, Set<string>>();
  const url = (path: string, query: Record<string, string>) => {
    const target = new URL('/drive/v3/' + path, origin);
    target.search = new URLSearchParams({ supportsAllDrives: 'true', ...query }).toString();
    return target;
  };
  const get = async (id: string) => metadata(await read(url('files/' + id, { fields }), 'json'));
  function folder(id: string) {
    const entry = folders.get(id);
    if (!entry || !driveId(id) || (entry.driveId !== null && !driveId(entry.driveId))) {
      throw new WorkerError('DRIVE_ARTWORK_UNAUTHORIZED_FOLDER', 'Use only explicitly authorized artwork folders.');
    }
    return entry;
  }
  function assertChild(file: DriveArtworkFile, id: string, scope: AuthorizedArtworkFolder, includeContainers = false) {
    if (file.id !== id || file.driveId !== scope.driveId || file.parents.length !== 1 || file.parents[0] !== scope.id ||
        (!includeContainers && !isDriveArtworkEntry(file))) {
      throw new WorkerError('DRIVE_ARTWORK_UNAUTHORIZED_FILE', 'Drive file no longer belongs to the authorized folder.');
    }
  }
  function assertListed(folderId: string, id: string) {
    const scope = folder(folderId);
    if (!driveId(id) || !checked.has(folderId) || !seen.get(folderId)?.has(id)) {
      throw new WorkerError('DRIVE_ARTWORK_UNAUTHORIZED_FILE', 'Only files previously listed in an authorized folder may be read.');
    }
    return scope;
  }


  const legacy = new Map<string, { file: DriveArtworkFile; path: string[] }>();
  async function verifyLegacy(id: string) {
    const entry = legacy.get(id)!;
    for (const [index, parent] of entry.path.entries()) {
      const dir = await get(parent);
      if (dir.id !== parent || dir.mimeType !== folderMime || dir.driveId !== entry.file.driveId ||
          (index && !isDeepStrictEqual(dir.parents, [entry.path[index - 1]]))) return invalid();
    }
    const current = await get(id);
    if (!isDeepStrictEqual(entry.file, current)) return invalid();
    return current;
  }
  const adapter = {
    async list(folderId: string, includeContainers = false): Promise<DriveArtworkFile[]> {
      const scope = folder(folderId);
      if (folderId === canonicalSource) legacy.clear();
      checked.delete(folderId);
      seen.delete(folderId);
      return artworkDeadline(120_000, new WorkerError('DRIVE_ARTWORK_LIST_TIMEOUT',
        'Drive did not complete the folder inventory within its deadline.', true), async signal => {
        const info = await get(scope.id);
        signal.throwIfAborted();
        if (info.id !== scope.id || info.mimeType !== folderMime || info.driveId !== scope.driveId) {
          throw new WorkerError('DRIVE_ARTWORK_UNAUTHORIZED_FOLDER', 'Drive folder identity or shared-drive scope does not match the configuration.');
        }
        const all = new Map<string, DriveArtworkFile>();
        const tokens = new Set<string>();
        let pageToken: string | undefined;
        for (let page = 0; page < maxPages; page++) {
          const body = record(await read(url('files', {
            q: `'${scope.id}' in parents and trashed = false` + (includeContainers ? '' :
              ` and mimeType != '${folderMime}' and mimeType != 'application/vnd.google-apps.shortcut'`),
            fields: `nextPageToken,incompleteSearch,files(${fields})`, pageSize: '1000', includeItemsFromAllDrives: 'true',
            ...(scope.driveId ? { corpora: 'drive', driveId: scope.driveId } : { corpora: 'user' }),
            ...(pageToken ? { pageToken } : {}),
          }), 'json'));
          signal.throwIfAborted();
          if (body.incompleteSearch !== undefined && body.incompleteSearch !== false || !Array.isArray(body.files)) return invalid();
          for (const raw of body.files) {
            const file = metadata(raw);
            assertChild(file, file.id, scope, includeContainers);
            const previous = all.get(file.id);
            if (previous && !isDeepStrictEqual(previous, file)) {
              throw new WorkerError('DRIVE_ARTWORK_FILE_CONFLICT', 'A repeated Drive file ID returned different metadata during listing.');
            }
            if (!previous) all.set(file.id, file);
          }
          if (body.nextPageToken == null) {
            checked.add(folderId);
            seen.set(folderId, new Set(all.keys()));
            return [...all.values()];
          }
          pageToken = text(body.nextPageToken);
          if (tokens.has(pageToken)) return invalid();
          tokens.add(pageToken);
        }
        throw new WorkerError('DRIVE_ARTWORK_PAGINATION_LIMIT', 'Drive artwork folder pagination did not complete.');
      });
    },

    async stat(folderId: string, id: string) {
      if (folderId === canonicalSource && legacy.has(id)) return verifyLegacy(id);
      const scope = assertListed(folderId, id);
      const file = await get(id);
      assertChild(file, id, scope);
      return file;
    },

    async download(folderId: string, file: DriveArtworkFile) {

      const fallback = folderId === canonicalSource && legacy.has(file.id);
      if (fallback) {
        if (!isDeepStrictEqual(file, await verifyLegacy(file.id))) return invalid();
      } else assertChild(file, file.id, assertListed(folderId, file.id));
      if (!file.canDownload || file.size === null || file.size <= 0 || file.size > maxArtworkBytes) {
        throw new WorkerError('DRIVE_ARTWORK_DOWNLOAD_BLOCKED', 'The file must be downloadable with a known size within the inspection limit.');
      }
      return retryArtworkRead(() => artworkDeadline(downloadTimeoutMs, new WorkerError('DRIVE_ARTWORK_DOWNLOAD_TIMEOUT',
        'The artwork transfer exceeded its deadline.', true), async signal => {
        const response = await read(url('files/' + file.id, { alt: 'media' }), 'stream');
        if (!(response instanceof Readable)) return invalid();
        if (signal.aborted) {
          response.destroy();
          signal.throwIfAborted();
        }
        const cancel = () => response.destroy();
        signal.addEventListener('abort', cancel, { once: true });
        const parts: Buffer[] = [];
        let length = 0;
        try {
          for await (const part of response as AsyncIterable<Uint8Array>) {
            if (!(part instanceof Uint8Array)) return invalid();
            length += part.byteLength;
            if (length > file.size!) throw new WorkerError('DRIVE_ARTWORK_DOWNLOAD_SIZE_CHANGED', 'The artwork exceeded the expected byte count.');
            parts.push(Buffer.isBuffer(part) ? part : Buffer.from(part));
          }
          if (length !== file.size) throw new WorkerError('DRIVE_ARTWORK_DOWNLOAD_INTERRUPTED', 'The artwork download ended early.', true);
          const bytes = Buffer.concat(parts, length);
          if (fallback) {
            if (createHash('sha256').update(bytes).digest('hex') !== file.sha256Checksum) return invalid();
            await verifyLegacy(file.id);
            console.error(JSON.stringify({ event: 'legacy_artwork_verified', root: legacySource, parent: file.parents[0],
              id: file.id, version: file.version, revision: file.revisionId, sha256: file.sha256Checksum }));
          }
          return bytes;
        } catch (error) {
          if (error instanceof WorkerError) throw error;
          throw new WorkerError('DRIVE_ARTWORK_DOWNLOAD_INTERRUPTED', 'The artwork download was interrupted.', true);
        } finally {
          signal.removeEventListener('abort', cancel);
          response.destroy();
        }
      }), 2);
    },
  };
  if (folders.has(canonicalSource)) legacyReaders.set(adapter, async choose => {
    if (!checked.has(canonicalSource)) return invalid();
    const root = await get(legacySource);
    const pending = [[legacySource]];
    const visited = new Set<string>([legacySource]);
    const files: DriveArtworkFile[] = [];
    const paths = new Map<string, string[]>();
    for (const path of pending) {
      const id = path.at(-1)!;
      const reader = googleDriveArtwork([{ id, driveId: root.driveId }], read, downloadTimeoutMs);
      for (const item of await reader.list(id, true)) {
        if (visited.has(item.id)) return invalid();
        visited.add(item.id);
        if (item.mimeType === folderMime) pending.push([...path, item.id]);
        else if (isDriveArtworkEntry(item)) {
          files.push(item);
          paths.set(item.id, path);
        }
      }
    }
    const file = choose(files);
    if (!file) return;
    if (!files.includes(file) || !file.revisionId || !file.version || !/^[a-f0-9]{64}$/.test(file.sha256Checksum ?? '') ||
        seen.get(canonicalSource)?.has(file.id)) return invalid();
    legacy.set(file.id, { file, path: paths.get(file.id)! });
    await verifyLegacy(file.id);
  });
  return adapter;
}

export const canonicalSource = '1Dy_xUy5Q5Q9RZnqJyf2hCdG02bcXv8j_';
const legacySource = '1F9EupLQSmsQX7MY6z8xtIcnSmPmL01eO';
const legacyReaders = new WeakMap<object, (select: (files: DriveArtworkFile[]) => DriveArtworkFile | null) => Promise<void>>();
export function legacyReader(drive: object) { return legacyReaders.get(drive); }

export function isDriveArtworkEntry(file: DriveArtworkFile) {
  return file.mimeType !== folderMime && file.mimeType !== 'application/vnd.google-apps.shortcut';
}
