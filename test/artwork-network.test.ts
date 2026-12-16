import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { authenticatedArtworkRead, googleDriveArtwork } from '../src/google-drive-artwork.js';
import { destinationArtworkUpload, googleDriveArtworkWriter } from '../src/google-drive-artwork-upload.js';
import { authenticatedSheetsReader } from '../src/google-sheets.js';

const readerUrl = new URL('https://www.googleapis.com/drive/v3/files/fixture');
const never = <T>() => new Promise<T>(() => {});
const noDelay = async () => {};

test('stalled Drive credential refresh is retried within the budget and never sends the read', async () => {
  let auth = 0;
  let reads = 0;
  const read = authenticatedArtworkRead({
    headers: () => { auth++; return never(); },
    fetcher: async () => { reads++; return Response.json({}); },
    timeoutMs: 10, sleep: noDelay,
  });
  await assert.rejects(() => read(readerUrl, 'json'), { code: 'DRIVE_ARTWORK_TIMEOUT' });
  assert.equal(auth, 3);
  assert.equal(reads, 0);
});

test('a stalled Sheets client acquisition returns a bounded error', async () => {
  let attempts = 0;
  const read = authenticatedSheetsReader({ getClient: () => { attempts++; return never(); } }, 10, noDelay);
  await assert.rejects(() => read(new URL('https://sheets.googleapis.com/v4/spreadsheets/fixture')), { code: 'GOOGLE_SHEETS_TIMEOUT' });
  assert.equal(attempts, 3);
});

test('Drive retries temporary read failures and holds permanent access errors', async () => {
  let requests = 0;
  const read = authenticatedArtworkRead({ headers: async () => ({}), sleep: noDelay,
    fetcher: async () => ++requests === 1 ? new Response(null, { status: 503 }) : Response.json({ id: 'fixture' }) });
  assert.deepEqual(await read(readerUrl, 'json'), { id: 'fixture' });
  assert.equal(requests, 2);

  const denied = authenticatedArtworkRead({ headers: async () => ({}), sleep: noDelay,
    fetcher: async () => { requests++; return Response.json({}, { status: 403 }); } });
  await assert.rejects(() => denied(readerUrl, 'json'), { code: 'DRIVE_ARTWORK_ACCESS' });
  assert.equal(requests, 3);
});

test('a stalled Drive download body is destroyed before retrying the whole transfer', async () => {
  const scope = { id: 'originals', driveId: 'shared' };
  const artwork = { id: 'file', name: 'file.png', mimeType: 'image/png', driveId: 'shared', parents: ['originals'],
    trashed: false, size: '3', capabilities: { canDownload: true } };
  const stalled = new Readable({ read() {} });
  let attempts = 0;
  const drive = googleDriveArtwork([scope], async (url, type) => {
    if (type === 'stream') return ++attempts === 1 ? stalled : Readable.from([Buffer.from('PNG')]);
    if (url.pathname.endsWith('/originals')) return { id: 'originals', name: 'Originals', driveId: 'shared', mimeType: 'application/vnd.google-apps.folder', trashed: false };
    return { files: [artwork] };
  }, 15);
  const [file] = await drive.list(scope.id);
  assert.deepEqual(await drive.download(scope.id, file!), Buffer.from('PNG'));
  assert.equal(stalled.destroyed, true);
  assert.equal(attempts, 2);
});

test('a Drive upload with stalled response body is reported as uncertain without replaying it', async () => {
  const folder = { id: 'output', driveId: 'shared' };
  const bytes = Buffer.from('artwork');
  const plan = destinationArtworkUpload('originals', folder).plan('fixture-Adult.png', {
    artworkSku: 'fixture', variation: 'Adult', sourceSha256: 'fixture', fileId: 'source', version: '1', revisionId: 'revision',
    outputSha256: createHash('sha256').update(bytes).digest('hex'),
  });
  const signals: (AbortSignal | null | undefined)[] = [];
  const writer = googleDriveArtworkWriter('originals', folder, 'unused', async (_url, init) => {
    signals.push(init.signal);
    return new Response(new ReadableStream({ pull() { return never(); } }));
  }, 15);
  await assert.rejects(() => writer.create('durable-id', plan, bytes), { code: 'ARTWORK_UPLOAD_TIMEOUT_UNCERTAIN' });
  assert.equal(signals.length, 1);
  assert.equal(signals[0]?.aborted, true);
});
