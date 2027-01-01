import { groupArtworkReaders } from '../src/production-export-group.js';
import { readStableArtwork } from '../src/production-artwork.js';
import { canonicalSource, legacyReader } from '../src/google-drive-artwork.js';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { authenticatedArtworkRead, googleDriveArtwork } from '../src/google-drive-artwork.js';
import { destinationArtworkUpload, googleDriveArtworkWriter } from '../src/google-drive-artwork-upload.js';
import { authenticatedSheetsReader } from '../src/google-sheets.js';
import type { MasterInputArtworkRow } from '../src/google-sheets.js';
import { resolveOriginal } from '../src/production-artwork-intake.js';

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

test('legacy Worker admission requires a unique exact name and unanimous ledger digest without weakening Artwork', async () => {
  const root = '1F9EupLQSmsQX7MY6z8xtIcnSmPmL01eO';
  const sha = createHash('sha256').update('PNG').digest('hex');
  const file = { id: 'fixture', name: 'Ironworker flag.png', mimeType: 'image/png', parents: [root],
    version: '2', headRevisionId: 'rev', sha256Checksum: sha, trashed: false, size: '3', capabilities: { canDownload: true } };
  const candidates = [file];
  const drive = googleDriveArtwork([{ id: canonicalSource, driveId: null }], async (url, kind) => {
    if (kind === 'stream') return Readable.from([Buffer.from('PNG')]);
    const id = url.pathname.split('/').at(-1)!;
    const q = url.searchParams.get('q');
    if (q) return { files: q.includes(root) ? candidates : [] };
    if (id === file.id) return file;
    return { id, name: id, parents: [], trashed: false, mimeType: 'application/vnd.google-apps.folder' };
  });
  const credit = { artworkId: 'harmony:sha256:' + sha, contributor: null, designer: 'Fixture' };
  const row = { artworkSku: '1234567890', sheetArtworkName: 'Ironworker flag', notes: null,
    ledgerCredits: [credit] } as MasterInputArtworkRow;
  const find = async (siblings: MasterInputArtworkRow[], all?: MasterInputArtworkRow[]) =>
    resolveOriginal(drive, canonicalSource, '1234567890', siblings, await drive.list(canonicalSource), undefined, all);
  assert.equal((await find([row])).issue, 'ARTWORK_SHEET_REFERENCE_CONFLICT');
  assert.equal((await find([row], [row])).file?.id, file.id);
  for (const other of [{ ...row, ledgerCredits: [] }, { ...row, ledgerCredits: [credit, { ...credit, artworkId: 'wrong' }] },
    { ...row, sheetArtworkName: 'Other' }]) assert.ok((await find([row, other], [row, other])).issue);
  assert.ok((await find([row], [row, { ...row, artworkSku: '9999999999' }])).issue);
  candidates.push({ ...file, id: 'second', name: 'Other.png' });
  assert.ok((await find([row], [row])).issue);
  candidates[1]!.name = file.name;
  assert.ok((await find([row], [row])).issue);
});

test('legacy source is read-only and checks membership, revision and checksum on every download', async () => {
  const root = '1F9EupLQSmsQX7MY6z8xtIcnSmPmL01eO';
  const folder = (id: string, parents: string[]) => ({ id, name: id, parents, trashed: false, mimeType: 'application/vnd.google-apps.folder' });
  const nested = folder('nested', [root]);
  const file = { id: 'png', name: '123.png', mimeType: 'image/png', parents: ['nested'], version: '2', headRevisionId: 'rev',
    sha256Checksum: createHash('sha256').update('PNG').digest('hex'), trashed: false, size: '3', capabilities: { canDownload: true } };
  let bytes = 'PNG', calls = 0;
  const drive = googleDriveArtwork([{ id: canonicalSource, driveId: null }], async (url, kind) => {
    if (kind === 'stream') return Readable.from([Buffer.from(bytes)]);
    const id = url.pathname.split('/').at(-1)!;
    const q = url.searchParams.get('q');
    if (id === canonicalSource) return folder(id, []);
    if (q?.includes(canonicalSource)) return { files: [] };
    calls++;
    if (id === root) return folder(root, []);
    if (id === 'nested') return nested;
    if (id === file.id) return file;
    return { files: q?.includes(root) ? [nested] : [file] };
  });
  await drive.list(canonicalSource);
  assert.equal(calls, 0);
  const group = groupArtworkReaders(drive);
  assert.equal(group.drive, drive);
  assert.ok(legacyReader(group.drive));
  await legacyReader(group.drive)!(entries => entries[0]!);
  const pinned = await drive.stat(canonicalSource, file.id);
  assert.deepEqual(await drive.download(canonicalSource, pinned), Buffer.from('PNG'));
  assert.deepEqual(await readStableArtwork(group.drive, canonicalSource, pinned, group.originalDownload), Buffer.from('PNG'));
  bytes = 'BAD';
  await assert.rejects(readStableArtwork(group.drive, canonicalSource, pinned, group.originalDownload));
  await assert.rejects(drive.download(canonicalSource, pinned));
  file.headRevisionId = 'changed';
  await assert.rejects(drive.stat(canonicalSource, file.id));
  file.headRevisionId = 'rev';
  nested.parents = ['outside'];
  await assert.rejects(drive.stat(canonicalSource, file.id));
});
