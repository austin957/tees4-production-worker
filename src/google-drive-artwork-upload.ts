import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { GoogleAuth, Impersonated, UserRefreshClient } from 'google-auth-library';
import { driveId, maxArtworkBytes } from './google-drive-artwork.js';
import { WorkerError } from './model.js';
import { mockupifyDigest } from './mockupify-writer-model.js';
import type { AuthorizedArtworkFolder } from './google-drive-artwork.js';

// Drive permits duplicate names. This key is for review and reconciliation, not a Drive uniqueness constraint.
export const driveArtworkNameKey = (name: string) => name.normalize('NFKC').toLowerCase();

export function destinationArtworkUpload(sourceFolderId: string, destination: AuthorizedArtworkFolder) {
  if (sourceFolderId === destination.id || !destination.driveId) {
    throw new WorkerError('ARTWORK_UPLOAD_DESTINATION', 'Configure a distinct shared-drive destination for finished artwork.');
  }
  return {
    plan(name: string, provenance: { artworkSku: string; variation: string; sourceSha256: string; fileId: string;
      version: string | null; revisionId: string | null; outputSha256: string }) {
      const operationId = mockupifyDigest(['drive-artwork-create-v1', sourceFolderId, destination, name, provenance]);
      return {
        operationId, operation: 'create_only' as const, executionAuthorized: false as const, status: 'UPLOAD_DISABLED' as const,
        sourceFolderId, destination, name, ...provenance,
        request: {
          method: 'POST', path: '/upload/drive/v3/files', query: { uploadType: 'multipart', supportsAllDrives: 'true' },
          metadata: { name, parents: [destination.id], mimeType: 'image/png',
            appProperties: { artworkSku: provenance.artworkSku, artworkRole: 'production', artworkVariation: provenance.variation,
              sourceFileId: provenance.fileId, sourceSha256: provenance.sourceSha256, outputSha256: provenance.outputSha256, operationId } },
        },
      };
    },
    async upload(): Promise<never> {
      throw new WorkerError('ARTWORK_UPLOAD_DISABLED', 'Finished artwork uploads require a separately authorized implementation stage.');
    },
  };
}

type UploadPlan = ReturnType<ReturnType<typeof destinationArtworkUpload>['plan']>;
export interface ArtworkCreateWriter {
  reserveId(): Promise<string>;
  create(id: string, plan: UploadPlan, bytes: Buffer): Promise<void>;
}

type DriveWrite = (url: URL, init: RequestInit) => Promise<Response>;

function authenticatedWriter(keyFilename: string): DriveWrite {
  // The writer is a separate identity with Contributor access to the destination only.
  const auth = new GoogleAuth({ keyFilename, scopes: ['https://www.googleapis.com/auth/drive'] });
  return authenticatedRequest(url => auth.getRequestHeaders(url));
}

function authenticatedRequest(getHeaders: (url: URL) => Promise<HeadersInit>): DriveWrite {
  return async (url, init) => {
    const headers = new Headers(await getHeaders(url));
    new Headers(init.headers).forEach((value, key) => headers.set(key, value));
    return fetch(url, { ...init, headers, redirect: 'error', signal: AbortSignal.timeout(60_000) });
  };
}

const driveWriterScope = 'https://www.googleapis.com/auth/drive';

export function renewableArtworkWrite(keyFilename: string): DriveWrite {
  try {
    const credential = JSON.parse(readFileSync(keyFilename, 'utf8'));
    const impersonating = credential.type === 'impersonated_service_account';
    const user = impersonating ? credential.source_credentials : credential;
    if (user?.type !== 'authorized_user' || user.private_key || credential.private_key ||
        (user.universe_domain && user.universe_domain !== 'googleapis.com')) throw new Error();
    const client = new UserRefreshClient();
    client.fromJSON(user);
    if (!impersonating) return authenticatedRequest(url => client.getRequestHeaders(url));

    const principal = /^https:\/\/iamcredentials\.googleapis\.com\/v1\/projects\/-\/serviceAccounts\/([a-z0-9-]+@[a-z0-9.-]+\.gserviceaccount\.com):generateAccessToken$/
      .exec(credential.service_account_impersonation_url)?.[1];
    if (!principal) throw new Error();
    const delegated = new Impersonated({ sourceClient: client, targetPrincipal: principal, targetScopes: [driveWriterScope] });
    return authenticatedRequest(url => delegated.getRequestHeaders(url));
  } catch {
    throw new WorkerError('ARTWORK_UPLOAD_REFRESH_CREDENTIAL', 'Use the existing protected Google OAuth refresh credential or user-backed Google service account impersonation.');
  }
}

export async function verifyArtworkWriterAccess(destination: AuthorizedArtworkFolder, write: DriveWrite) {
  try {
    const url = new URL(`https://www.googleapis.com/drive/v3/files/${destination.id}`);
    url.search = new URLSearchParams({ supportsAllDrives: 'true', fields: 'id,driveId,mimeType,trashed,capabilities(canAddChildren)' }).toString();
    const response = await write(url, { method: 'GET' });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error();
    }
    const folder = await response.json();
    if (folder.id !== destination.id || folder.driveId !== destination.driveId ||
        folder.mimeType !== 'application/vnd.google-apps.folder' || folder.trashed !== false ||
        folder.capabilities?.canAddChildren !== true) throw new Error();
  } catch {
    throw new WorkerError('ARTWORK_UPLOAD_REFRESH_FAILED', 'The renewable uploader could not authenticate with create access to the approved destination.');
  }
}

export function googleDriveArtworkWriter(sourceFolderId: string, destination: AuthorizedArtworkFolder, keyFilename: string,
  write = authenticatedWriter(keyFilename)): ArtworkCreateWriter {
  destinationArtworkUpload(sourceFolderId, destination);
  async function request(url: URL, init: RequestInit) {
    let response: Response;
    try {
      response = await write(url, init);
    } catch {
      throw new WorkerError('ARTWORK_UPLOAD_REQUEST_UNCERTAIN', 'Drive did not confirm the request. Reconcile before retrying.');
    }
    if (!response.ok) {
      const errors: unknown = response.status === 403 && (await response.clone().json().catch(() => null))?.error?.errors;
      const quota = Array.isArray(errors) && errors.some(error =>
        ['rateLimitExceeded', 'userRateLimitExceeded'].includes(error?.reason));
      await response.body?.cancel();
      if (response.status === 409) throw new WorkerError('ARTWORK_UPLOAD_ID_CONFLICT', 'The reserved Drive ID already exists. Verify by reading Drive.');
      if (response.status === 429 || quota || response.status >= 500) {
        throw new WorkerError('ARTWORK_UPLOAD_RETRYABLE', 'Drive throttled or failed the request. Reconcile before retrying.');
      }
      if (response.status === 401 || response.status === 403 || response.status === 404) {
        throw new WorkerError('ARTWORK_UPLOAD_ACCESS', 'Check the separate writer identity and its access to the finished folder.');
      }
      throw new WorkerError('ARTWORK_UPLOAD_REJECTED', 'Drive rejected the create request.');
    }
    return response;
  }

  async function responseJson(response: Response) {
    return response.json().catch(() => {
      throw new WorkerError('ARTWORK_UPLOAD_REQUEST_UNCERTAIN', 'Drive returned an unreadable response. Reconcile before retrying.');
    });
  }

  async function uploadSmallPng(id: string, metadata: UploadPlan['request']['metadata'], bytes: Buffer) {
    const boundary = randomUUID();
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
        JSON.stringify({ ...metadata, id }) + `\r\n--${boundary}\r\nContent-Type: image/png\r\n\r\n`),
      bytes, Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const url = new URL('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id');
    return responseJson(await request(url, { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body }));
  }

  async function uploadLargePng(id: string, metadata: UploadPlan['request']['metadata'], bytes: Buffer) {
    const url = new URL('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id');
    const response = await request(url, { method: 'POST', headers: {
      'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': 'image/png',
      'X-Upload-Content-Length': String(bytes.length),
    }, body: JSON.stringify({ ...metadata, id }) });
    const location = response.headers.get('location');
    await response.body?.cancel();
    const session = location ? URL.parse(location) : null;
    if (!session || session.origin !== url.origin || session.username || session.password ||
        session.pathname !== url.pathname || !session.searchParams.get('upload_id')) {
      throw new WorkerError('ARTWORK_UPLOAD_REQUEST_UNCERTAIN', 'Drive did not return a valid create session.');
    }
    // PUT goes to the new-file upload session established by POST. No update endpoint is used.
    return responseJson(await request(session, { method: 'PUT', headers: { 'Content-Type': 'image/png' },
      body: Uint8Array.from(bytes) }));
  }

  return {
    async reserveId() {
      const url = new URL('https://www.googleapis.com/drive/v3/files/generateIds?count=1&space=drive&type=files');
      const result = await responseJson(await request(url, { method: 'GET' }));
      if (!Array.isArray(result?.ids) || result.ids.length !== 1 || !driveId(result.ids[0])) {
        throw new WorkerError('ARTWORK_UPLOAD_ID_INVALID', 'Drive did not supply one valid create ID.');
      }
      return result.ids[0];
    },

    async create(id, plan, bytes) {
      const metadata = plan.request.metadata;
      if (!driveId(id) || plan.sourceFolderId !== sourceFolderId || plan.destination.id !== destination.id ||
          plan.destination.driveId !== destination.driveId || metadata.parents.length !== 1 || metadata.parents[0] !== destination.id ||
          metadata.name !== plan.name || metadata.mimeType !== 'image/png' || bytes.length > maxArtworkBytes ||
          createHash('sha256').update(bytes).digest('hex') !== plan.outputSha256) {
        throw new WorkerError('ARTWORK_UPLOAD_REQUEST_INVALID', 'The create request does not match the checked file and authorized destination.');
      }
      const result = await (bytes.length > 5_000_000 ? uploadLargePng(id, metadata, bytes) : uploadSmallPng(id, metadata, bytes));
      if (result?.id !== id) {
        throw new WorkerError('ARTWORK_UPLOAD_REQUEST_UNCERTAIN', 'Drive did not confirm the reserved ID. Reconcile before retrying.');
      }
    },
  };
}
