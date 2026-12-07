import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { ArtworkUploadJournal } from '../src/artwork-upload-journal.js';
import { startArtworkReviewServer } from '../src/artwork-review-server.js';
import { artworkReviewService } from '../src/artwork-review-service.js';
import type { DriveArtworkFile } from '../src/google-drive-artwork.js';
import type { MasterInputArtworkRow } from '../src/google-sheets.js';
import { parseArtworkConfig } from '../src/production-artwork-config.js';
import type { ArtworkVariation } from '../src/production-artwork-config.js';

const png = await sharp({ create: { width: 3000, height: 160, channels: 4, background: '#7447a8a0' } }).png().toBuffer();
const checksum = createHash('sha256').update(png).digest('hex');
const root = 'originals';
const operator = 'FIXTURE\\operator';

async function setup() {
  const directory = mkdtempSync(join(tmpdir(), 'tees4-artwork-review-'));
  const path = join(directory, 'artwork.sqlite');
  const journal = new ArtworkUploadJournal(path);
  const files: DriveArtworkFile[] = [];
  const rows: MasterInputArtworkRow[] = [];
  const config = parseArtworkConfig({ schemaVersion: 1,
    garmentVariations: { Tee: 'Adult', Youth: 'Youth', Toddler: 'Toddler', Infant: 'Infant' },
    automaticProduction: { filenameTemplate: '{ArtworkSKU}-{Variation}.png', sourceFolderId: root,
      destinationFolderId: 'finished', sharedDriveId: 'shared' } });
  function file(id: string, name: string) {
    const file: DriveArtworkFile = { id, name, mimeType: 'image/png', parents: [root], driveId: 'shared', version: '4',
      revisionId: 'exact-revision', size: png.length, modifiedTime: null, owners: [], canDownload: true,
      artworkSkus: [], artworkRoles: ['original'], artworkVariations: [], attributions: ['Fixture Designer'], reportedDimensions: null };
    files.push(file);
    return file;
  }
  function row(rowNumber: number, sku: string, garment: string, variation: ArtworkVariation, original?: DriveArtworkFile) {
    const productSku = sku + '-' + variation;
    rows.push({ sourceRow: rowNumber, artworkSku: sku, productSku, sheetArtworkName: original?.name ?? 'Missing', garment,
      title: 'Example ' + variation, description: 'Fixture Designer.', vendor: 'Example Vendor', notes: original ? 'Drive file ID: ' + original.id : null,
      completion: null, rawColors: null, tags: null });
    if (!config.attributions.some(credit => credit.artworkSku === sku)) {
      config.attributions.push({ artworkSku: sku, value: 'Fixture Designer', evidence: 'Fixture approval' });
    }
    journal.recordSourceReview(123, { folderId: root, artworkSku: sku, variation, assignments: [{ rowNumber, productSku }],
      issue: original ? 'ARTWORK_SOURCE_APPROVAL_REQUIRED' : 'ARTWORK_ORIGINAL_NOT_FOUND', candidates: [],
      findings: [], targetWidth: variation === 'Adult' ? 3300 : 2700, effectiveDpi: original ? 272.73 : null,
      source: original ? { fileId: original.id, filename: original.name, mimeType: original.mimeType, version: original.version,
        revisionId: original.revisionId, createdTime: null, reasons: [],
        sha256: checksum, image: { width: 3000, height: 160, resolution: null }, issue: null } : null });
  }
  const drive = { list: async () => structuredClone(files), stat: async (_folder: string, id: string) =>
    structuredClone(files.find(file => file.id === id)!), download: async () => png };
  const service = artworkReviewService({ journal, config: () => config, folderId: root, readRows: async () => structuredClone(rows),
    drive, operator, clock: () => 12000 });
  const { server, url } = await startArtworkReviewServer(service, operator, 0);
  const queue = async () => (await (await fetch(url + '/api/queue')).json()) as {
    entries: Awaited<ReturnType<typeof service.queue>>; actionToken: string };
  const preview = async (entry: { id: string; snapshot: string }) => fetch(url + '/api/preview?' +
    new URLSearchParams({ id: entry.id, snapshot: entry.snapshot }));
  const submit = async (action: string, entries: { id: string; snapshot: string; ticket?: string | null }[], token: string,
    note = '', variation?: string, origin = url) => fetch(url + '/api/decisions', { method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Artwork-Action': token },
    body: JSON.stringify({ action, entries, note, variation }) });
  return { journal, path, url, row, rows, config, file, queue, preview, submit, async close() {
    await new Promise<void>(resolve => server.close(() => resolve()));
    journal.close();
    rmSync(directory, { recursive: true, force: true });
  } };
}

test('the loopback UI shows one exact original, requires a preview and keeps upscale approval separate', async () => {
  const f = await setup();
  try {
    const source = f.file('fixture-shared-source', 'Shared Design.png');
    f.row(12, 'design-one', 'Tee', 'Adult', source);
    f.row(13, 'design-one', 'Youth', 'Youth', source);
    f.row(14, 'design-two', 'Toddler', 'Toddler', source);
    f.row(16, 'design-two', 'Infant', 'Infant', source);
    f.row(17, 'missing-design', 'Tee', 'Adult');
    assert.match(await (await fetch(f.url)).text(), /Artwork review/);
    const { entries, actionToken } = await f.queue();
    const item = entries.find(entry => entry.status === 'pending')!;
    assert.deepEqual(item.skus, ['design-one', 'design-two']);
    assert.deepEqual(item.assignments.map(row => row.title).sort(), ['Example Adult', 'Example Infant', 'Example Toddler', 'Example Youth']);
    assert.equal(entries.find(entry => entry.status === 'missing')?.source, null);
    assert.equal((await f.submit('approve', [item], actionToken)).status, 409);
    const image = await f.preview(item);
    assert.equal(image.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
    const selected = { ...item, ticket: image.headers.get('X-Artwork-Preview') };
    assert.equal((await f.submit('approve', [selected], actionToken, '', undefined, 'https://outside.example')).status, 403);
    assert.equal((await f.submit('approve', [selected], actionToken)).status, 200);
    const alternate = new ArtworkUploadJournal(f.path);
    try {
      for (const sku of item.skus) {
        const pin = alternate.visualSourcePin(root, sku)!;
        assert.equal(pin.approvedBy, operator);
        assert.equal(pin.sha256, checksum);
        assert.equal(pin.revisionId, 'exact-revision');
        assert.equal(alternate.withVisualUpscale(pin, 'Adult').upscaleApproval, undefined);
      }
    } finally { alternate.close(); }
    const approved = (await f.queue()).entries.find(entry => entry.status === 'approved')!;
    assert.deepEqual(approved.upscales, [{ artworkSku: 'design-one', variation: 'Adult' }]);
    const newImage = await f.preview(approved);
    const upscale = { ...approved, ticket: newImage.headers.get('X-Artwork-Preview') };
    await newImage.arrayBuffer();
    assert.equal((await f.submit('upscale', [upscale], actionToken, 'Owner reviewed enlargement', 'Youth')).status, 409);
    assert.equal((await f.submit('upscale', [upscale], actionToken, 'Owner reviewed enlargement', 'Adult')).status, 200);
    assert.deepEqual(f.journal.withVisualUpscale(f.journal.visualSourcePin(root, 'design-one')!, 'Adult').upscaleApproval?.variations, ['Adult']);
  } finally { await f.close(); }
});

test('bulk approval rechecks every file and writes nothing if any preview changed', async () => {
  const f = await setup();
  try {
    const first = f.file('fixture-original-first', 'First.png');
    const second = f.file('fixture-original-second', 'Second.png');
    f.row(12, 'first', 'Youth', 'Youth', first);
    f.row(13, 'second', 'Youth', 'Youth', second);
    const { entries, actionToken } = await f.queue();
    const selected = [];
    for (const entry of entries) {
      const response = await f.preview(entry);
      await response.arrayBuffer();
      selected.push({ id: entry.id, snapshot: entry.snapshot, ticket: response.headers.get('X-Artwork-Preview') });
    }
    second.version = '5';
    assert.equal((await f.submit('approve', selected, actionToken)).status, 409);
    assert.deepEqual(f.journal.visualDecisions(root), []);
    second.version = '4';
    assert.equal((await f.submit('approve', selected, actionToken)).status, 200);
    assert.equal(f.journal.visualDecisions(root).length, 2);
    assert.equal((await f.submit('approve', selected, actionToken)).status, 409);
  } finally { await f.close(); }
});

test('correction and rejection decisions persist without granting source approval', async () => {
  const f = await setup();
  try {
    f.row(12, 'missing', 'Youth', 'Youth');
    const source = f.file('fixture-rejected-file', 'Rejected.png');
    f.row(13, 'rejected', 'Youth', 'Youth', source);
    const { entries, actionToken } = await f.queue();
    assert.equal((await f.submit('correction', [entries.find(row => row.status === 'missing')!], actionToken, 'Add exact Drive link')).status, 200);
    assert.equal((await f.submit('reject', [entries.find(row => row.status === 'pending')!], actionToken, 'Wrong composition')).status, 200);
    assert.deepEqual((await f.queue()).entries.map(row => row.status), ['errors', 'errors']);
    assert.equal(f.journal.visualSourcePin(root, 'missing'), undefined);
    assert.equal(f.journal.visualSourcePin(root, 'rejected'), undefined);
  } finally { await f.close(); }
});


test('one visual approval credits the owner-confirmed original across both Gingerbread SKUs', async () => {
  const f = await setup();
  try {
    const file = f.file('1VIwEkNZMXAmlMswHI9_EQ0UAf9SIw9l8', 'And then i just snapped.png');
    file.attributions = [];
    f.row(192, '7742861266', 'Tee', 'Adult', file);
    f.row(193, '7958681710', 'Youth', 'Youth', file);
    f.config.attributions = [];
    const submission = 'attempt_fdbf50a2745512c89b3990185e397ca4f032142a4ec621030f4ea02725dcc527';
    const contributor = 'cmvt4s2cn0000oa3qzconleyq';
    for (const row of f.rows) {
      row.vendor = 'Tees 4';
      row.description = 'An ordinary product description.';
      row.notes = 'Affiliate submission ' + submission + ' · contributor ' + contributor +
        ' · Drive file ' + file.id + ' · original file ' + file.name;
      row.ledgerCredits = [{ artworkId: 'affiliate:' + submission, contributor, designer: 'test test' }];
    }
    const { entries: [entry], actionToken } = await f.queue();
    assert.ok(entry);
    assert.deepEqual(entry.attributions.map(row => row.credit), ['Tees-4', 'Tees-4']);
    const preview = await f.preview(entry);
    await preview.arrayBuffer();
    assert.equal((await f.submit('approve', [{ ...entry, ticket: preview.headers.get('X-Artwork-Preview') }], actionToken)).status, 200);
    const [receipt] = f.journal.visualDecisions(root);
    assert.deepEqual(receipt?.skus, ['7742861266', '7958681710']);
    assert.equal(f.journal.visualDecisions(root).length, 1);
    assert.equal(f.config.attributions.length, 0);
  } finally { await f.close(); }
});

test('the workbook supplies matching affiliate designer credit and holds genuine disagreements', async () => {
  const f = await setup();
  try {
    const file = f.file('fixture-affiliate-original', 'Affiliate Original.png');
    f.row(12, 'affiliate-sku', 'Youth', 'Youth', file);
    f.config.attributions = [];
    const row = f.rows[0]!;
    row.vendor = 'Fixture Designer';
    row.description = 'A description without a byline.';
    row.ledgerCredits = [{ artworkId: 'affiliate:fixture', contributor: 'fixture-affiliate', designer: 'Fixture Designer' }];
    const { entries: [entry] } = await f.queue();
    assert.equal(entry?.attributions[0]?.credit, 'Fixture Designer');
    row.vendor = 'Tees 4';
    const mismatch = (await f.queue()).entries[0]!;
    assert.equal(mismatch.status, 'errors');
    assert.ok(mismatch.issues.includes('ARTWORK_ATTRIBUTION_MISMATCH'));
    assert.equal(mismatch.attributions[0]?.credit, null);
    row.ledgerCredits = [];
    const missing = (await f.queue()).entries[0]!;
    assert.ok(missing.issues.includes('ARTWORK_ATTRIBUTION_APPROVAL_REQUIRED'));
    assert.equal(missing.attributions[0]?.credit, null);
  } finally { await f.close(); }
});
