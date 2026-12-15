import { assertProductionWindow, guardUnattendedRequest } from './production-schedule.js';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { GoogleAuth, Impersonated, UserRefreshClient } from 'google-auth-library';
import { driveId, maxArtworkBytes } from './google-drive-artwork.js';
import { artworkDeadline, ArtworkReadRetry, artworkRetryAfter, googleArtworkAuthOptions, retryArtworkRead } from './artwork-network.js';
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
  const auth = new GoogleAuth({ keyFilename, scopes: ['https://www.googleapis.com/auth/drive'], clientOptions: googleArtworkAuthOptions });
  return authenticatedRequest(url => auth.getRequestHeaders(url));
}

function authenticatedRequest(getHeaders: (url: URL) => Promise<HeadersInit>): DriveWrite {
  return async (url, init) => {
    guardUnattendedRequest();
    let authenticated: HeadersInit;
    try {
      authenticated = await artworkDeadline(20_000, new WorkerError('ARTWORK_UPLOAD_AUTH_TIMEOUT',
        'Drive uploader token refresh exceeded its deadline.', true), () => getHeaders(url));
    } catch (error) {
      if (error instanceof WorkerError) throw error;
      throw new WorkerError('ARTWORK_UPLOAD_AUTH_FAILED', 'Check the renewable Drive uploader credentials and connectivity.');
    }
    init.signal?.throwIfAborted();
    guardUnattendedRequest();
    const headers = new Headers(authenticated);
    new Headers(init.headers).forEach((value, key) => headers.set(key, value));
    return fetch(url, { ...init, headers, redirect: 'error' });
  };
}

const driveWriterScope = 'https://www.googleapis.com/auth/drive';

// The scheduled workload-only mode must never silently fall back to a human
// authorized_user refresh token or a user-backed impersonation credential.
export function assertWorkloadGoogleCredential(path: string, role: 'reader' | 'uploader') {
  let credential: unknown;
  try { credential = JSON.parse(readFileSync(path, 'utf8')); }
  catch { throw new WorkerError('ARTWORK_WORKLOAD_CREDENTIAL_INVALID', `Cannot read the ${role} workload credential.`); }
  if (!credential || typeof credential !== 'object' || Array.isArray(credential) ||
      !['service_account', 'external_account'].includes((credential as { type?: string }).type ?? '')) {
    throw new WorkerError('ARTWORK_WORKLOAD_CREDENTIAL_REQUIRED',
      `The ${role} must use a service account or Workload Identity Federation, not a human OAuth credential.`);
  }
}


export function renewableArtworkWrite(keyFilename: string): DriveWrite {
  try {
    const credential = JSON.parse(readFileSync(keyFilename, 'utf8'));
    // Service-account and Workload Identity Federation credentials are short-lived
    // workload identities, not a user refresh token subject to session reauth.
    // GoogleAuth refreshes their access tokens automatically.
    if (credential.type === 'service_account' || credential.type === 'external_account') {
      const auth = new GoogleAuth({ keyFilename, scopes: [driveWriterScope], clientOptions: googleArtworkAuthOptions });
      return authenticatedRequest(url => auth.getRequestHeaders(url));
    }
    const impersonating = credential.type === 'impersonated_service_account';
    const user = impersonating ? credential.source_credentials : credential;
    if (user?.type !== 'authorized_user' || user.private_key || credential.private_key ||
        (user.universe_domain && user.universe_domain !== 'googleapis.com')) throw new Error();
    const client = new UserRefreshClient(googleArtworkAuthOptions);
    client.fromJSON(user);
    if (!impersonating) return authenticatedRequest(url => client.getRequestHeaders(url));

    const principal = /^https:\/\/iamcredentials\.googleapis\.com\/v1\/projects\/-\/serviceAccounts\/([a-z0-9-]+@[a-z0-9.-]+\.gserviceaccount\.com):generateAccessToken$/
      .exec(credential.service_account_impersonation_url)?.[1];
    if (!principal) throw new Error();
    const delegated = new Impersonated({ sourceClient: client, targetPrincipal: principal, targetScopes: [driveWriterScope], ...googleArtworkAuthOptions });
    return authenticatedRequest(url => delegated.getRequestHeaders(url));
  } catch {
    throw new WorkerError('ARTWORK_UPLOAD_REFRESH_CREDENTIAL', 'Use a workload service account, Workload Identity Federation, or the existing protected OAuth credential during migration.');
  }
}

export async function verifyArtworkWriterAccess(destination: AuthorizedArtworkFolder, write: DriveWrite) {
  try {
    const url = new URL(`https://www.googleapis.com/drive/v3/files/${destination.id}`);
    url.search = new URLSearchParams({ supportsAllDrives: 'true', fields: 'id,driveId,mimeType,trashed,capabilities(canAddChildren)' }).toString();
    const folder = await retryArtworkRead(() => artworkDeadline(35_000, new WorkerError('ARTWORK_UPLOAD_VERIFY_TIMEOUT',
      'Drive uploader access verification timed out.', true), async signal => {
      const response = await write(url, { method: 'GET', signal });
      if (!response.ok) {
        void response.body?.cancel().catch(() => undefined);
        if (response.status === 429 || response.status === 408 || response.status >= 500) {
          throw new ArtworkReadRetry('ARTWORK_UPLOAD_VERIFY_TRANSIENT', 'Drive could not verify uploader access.',
            artworkRetryAfter(response.headers.get('Retry-After')));
        }
        throw new Error();
      }
      return response.json();
    }));
    if (folder.id !== destination.id || folder.driveId !== destination.driveId ||
        folder.mimeType !== 'application/vnd.google-apps.folder' || folder.trashed !== false ||
        folder.capabilities?.canAddChildren !== true) throw new Error();
  } catch (error) {
    if (error instanceof WorkerError) throw error;
    throw new WorkerError('ARTWORK_UPLOAD_REFRESH_FAILED', 'The renewable uploader could not authenticate with create access to the approved destination.');
  }
}

const driveWriteTimeoutMs = 75_000;
// A resumable create consists of a session POST and one upload PUT.
export const driveCreateReserveMs = 2 * driveWriteTimeoutMs + 15_000;

export function googleDriveArtworkWriter(sourceFolderId: string, destination: AuthorizedArtworkFolder, keyFilename: string,
  write = authenticatedWriter(keyFilename), timeoutMs = driveWriteTimeoutMs, clock?: () => number): ArtworkCreateWriter {
  destinationArtworkUpload(sourceFolderId, destination);
  async function request<T>(url: URL, init: RequestInit, consume: (response: Response) => T | Promise<T>) {
    const read = init.method === 'GET';
    if (!read && clock) assertProductionWindow(clock(), timeoutMs + 10_000);
    return artworkDeadline(timeoutMs, new WorkerError(read ? 'ARTWORK_UPLOAD_RESERVATION_TIMEOUT' : 'ARTWORK_UPLOAD_TIMEOUT_UNCERTAIN',
      read ? 'Drive did not return an ID before the deadline.' : 'Drive create timed out. Reconcile the reserved ID before retrying.', read),
    async signal => {
      let response: Response;
      try {
        response = await write(url, { ...init, signal });
      } catch (error) {
        if (error instanceof WorkerError) throw error;
        throw new WorkerError('ARTWORK_UPLOAD_REQUEST_UNCERTAIN', 'Drive did not confirm the request. Reconcile before retrying.', read);
      }
      if (!response.ok) {
        const retryAfter = artworkRetryAfter(response.headers.get('Retry-After'));
        const errors: unknown = response.status === 403 && (await response.json().catch(() => null))?.error?.errors;
        const quota = Array.isArray(errors) && errors.some(error =>
          ['rateLimitExceeded', 'userRateLimitExceeded'].includes(error?.reason));
        if (response.status !== 403) void response.body?.cancel().catch(() => undefined);
        if (response.status === 409) throw new WorkerError('ARTWORK_UPLOAD_ID_CONFLICT', 'The reserved Drive ID already exists. Verify by reading Drive.');
        if (response.status === 429 || response.status === 408 || quota || response.status >= 500) {
          const message = 'Drive throttled or failed the request. Reconcile before retrying.';
          throw read ? new ArtworkReadRetry('ARTWORK_UPLOAD_RETRYABLE', message, retryAfter) : new WorkerError('ARTWORK_UPLOAD_RETRYABLE', message);
        }
        if (response.status === 401 || response.status === 403 || response.status === 404) {
          throw new WorkerError('ARTWORK_UPLOAD_ACCESS', 'Check the separate writer identity and its access to the finished folder.');
        }
        throw new WorkerError('ARTWORK_UPLOAD_REJECTED', 'Drive rejected the create request.');
      }
      return consume(response);
    });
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
    return request(url, { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body }, responseJson);
  }

  async function uploadLargePng(id: string, metadata: UploadPlan['request']['metadata'], bytes: Buffer) {
    const url = new URL('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id');
    const location = await request(url, { method: 'POST', headers: {
      'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': 'image/png',
      'X-Upload-Content-Length': String(bytes.length),
    }, body: JSON.stringify({ ...metadata, id }) }, response => {
      void response.body?.cancel().catch(() => undefined);
      return response.headers.get('location');
    });
    const session = location ? URL.parse(location) : null;
    if (!session || session.origin !== url.origin || session.username || session.password ||
        session.pathname !== url.pathname || !session.searchParams.get('upload_id')) {
      throw new WorkerError('ARTWORK_UPLOAD_REQUEST_UNCERTAIN', 'Drive did not return a valid create session.');
    }
    // PUT goes to the new-file upload session established by POST. No update endpoint is used.
    return request(session, { method: 'PUT', headers: { 'Content-Type': 'image/png' },
      body: Uint8Array.from(bytes) }, responseJson);
  }

  return {
    async reserveId() {
      const url = new URL('https://www.googleapis.com/drive/v3/files/generateIds?count=1&space=drive&type=files');
      const result = await retryArtworkRead(() => request(url, { method: 'GET' }, responseJson), 2);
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
