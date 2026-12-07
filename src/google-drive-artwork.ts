import { GoogleAuth } from 'google-auth-library';
import { Readable } from 'node:stream';
import { setTimeout as wait } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { WorkerError } from './model.js';

export const driveArtworkScope = 'https://www.googleapis.com/auth/drive.readonly';
export const maxArtworkBytes = 25_000_000;
const folderMime = 'application/vnd.google-apps.folder';
const fields = 'id,name,mimeType,parents,driveId,version,headRevisionId,size,trashed,createdTime,modifiedTime,owners(emailAddress,displayName),capabilities(canDownload),properties,appProperties,imageMediaMetadata(width,height)';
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

function authenticatedRead(): DriveRead {
  const auth = new GoogleAuth({ scopes: [driveArtworkScope] });
  return async (url, type) => {
    try {
      const headers = await auth.getRequestHeaders(url);
      for (let attempt = 0; ; attempt++) {
        const response = await fetch(url, { headers, method: 'GET', redirect: 'error', signal: AbortSignal.timeout(60_000) });
        if (response.ok) {
          if (type === 'json') return await response.json();
          if (!response.body) throw new Error('Drive returned no response body');
          return Readable.from(responseBytes(response.body));
        }
        const retryAfter = response.headers.get('retry-after');
        const errorBody = response.status === 403 ? await response.json().catch(() => null) : null;
        if (response.status !== 403) await response.body?.cancel();
        const reasons: unknown = errorBody?.error?.errors;
        const quota = response.status === 403 && (retryAfter !== null || Array.isArray(reasons) &&
          reasons.some(error => ['rateLimitExceeded', 'userRateLimitExceeded'].includes(error?.reason)));
        if (response.status !== 429 && response.status !== 503 && !quota) throw new Error('Drive rejected the request');
        const requested = retryAfter && (/^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now());
        const delay = Math.max(requested || 0, 1000 * 2 ** attempt);
        if (attempt >= 2 || delay > 30_000) {
          throw new WorkerError('DRIVE_ARTWORK_RATE_LIMIT', 'Drive is throttling artwork reads. Retry the inventory later.');
        }
        await wait(delay);
      }
    } catch (error) {
      if (error instanceof WorkerError) throw error;
      throw new WorkerError('DRIVE_ARTWORK_ACCESS', 'Drive read access failed. Check ADC, the read-only scope, folder membership, and connectivity.');
    }
  };
}

export function googleDriveArtwork(authorized: readonly AuthorizedArtworkFolder[], read = authenticatedRead()) {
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

  return {
    async list(folderId: string, includeContainers = false): Promise<DriveArtworkFile[]> {
      const scope = folder(folderId);
      checked.delete(folderId);
      seen.delete(folderId);
      const info = await get(scope.id);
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
    },

    async stat(folderId: string, id: string) {
      const scope = assertListed(folderId, id);
      const file = await get(id);
      assertChild(file, id, scope);
      return file;
    },

    async download(folderId: string, file: DriveArtworkFile) {
      const scope = assertListed(folderId, file.id);
      assertChild(file, file.id, scope);
      if (!file.canDownload || file.size === null || file.size <= 0 || file.size > maxArtworkBytes) {
        throw new WorkerError('DRIVE_ARTWORK_DOWNLOAD_BLOCKED', 'The file must be downloadable with a known size within the inspection limit.');
      }
      const response = await read(url('files/' + file.id, { alt: 'media' }), 'stream');
      if (!(response instanceof Readable)) return invalid();
      const parts: Buffer[] = [];
      let length = 0;
      try {
        for await (const part of response as AsyncIterable<Uint8Array>) {
          if (!(part instanceof Uint8Array)) return invalid();
          length += part.byteLength;
          if (length > file.size) throw new Error('Size changed');
          parts.push(Buffer.isBuffer(part) ? part : Buffer.from(part));
        }
      } catch {
        response.destroy();
        throw new WorkerError('DRIVE_ARTWORK_DOWNLOAD_INTERRUPTED', 'Drive artwork download did not finish with the expected byte count.');
      }
      if (length !== file.size) {
        throw new WorkerError('DRIVE_ARTWORK_DOWNLOAD_INTERRUPTED', 'Drive artwork download did not finish with the expected byte count.');
      }
      return Buffer.concat(parts, length);
    },
  };
}

export function isDriveArtworkEntry(file: DriveArtworkFile) {
  return file.mimeType !== folderMime && file.mimeType !== 'application/vnd.google-apps.shortcut';
}
