import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { googleDriveArtwork } from '../src/google-drive-artwork.js';
import { readMasterInputArtworkSourceRows } from '../src/google-sheets.js';
import type { MasterInputArtworkSourceRow } from '../src/google-sheets.js';
import { runArtworkSourceReconcile } from '../src/production-artwork-source.js';

const folderId = 'fixture-original-folder';
const sameFile = 'fixture-file-shared';
const sha256 = 'f1'.repeat(32);
const info = 'Designed by Fixture';
const sheetHeaders = ['Artwork Name(From Google Drive)', '', 'Product Description', 'Vendor', '', '', '', 'Product SKU', '', '', 'Artwork SKU',
  '', '', '', '', 'Notes'];

test('reads Notes from physical Master Input rows without changing existing source fields', async () => {
  const notes = 'Affiliate submission fixture-submission · contributor fixture-contributor · Drive file fixture-file-shared · original file 33.png';
  const row = ['Fixture Artwork', '', info, 'Tees 4', '', '', '', '000001', '', '', '00042', '', '', '', '', notes];
  const rows = await readMasterInputArtworkSourceRows(1, async url => {
    assert.equal(url.origin, 'https://sheets.googleapis.com');
    assert.ok(decodeURIComponent(url.pathname).endsWith("/values/'Master Input'!A1:P"));
    assert.equal(url.searchParams.get('valueRenderOption'), 'FORMATTED_VALUE');
    return { values: [sheetHeaders, [], row] };
  });
  assert.deepEqual(rows, [{ rowNumber: 3, productSku: '000001', artworkSku: '00042', artworkName: 'Fixture Artwork', description: info, vendor: 'Tees 4', notes }]);
  await assert.rejects(readMasterInputArtworkSourceRows(1, async () => ({ values: [sheetHeaders.slice(0, 15)] })),
    { code: 'SHEET_HEADER_MISMATCH' });
});

test('finds shared-source candidates outside a targeted filter and holds competing or stale references', async t => {
  const root = mkdtempSync(join(tmpdir(), 'tees4-reconcile-artwork-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = join(root, 'artwork-config.json');
  const approvedLinks = [{
    artworkSku: '00001', folderId, fileId: sameFile, version: '7', revisionId: 'rev7', sha256, slot: 'original',
    approvedBy: 'Fixture owner', evidence: 'Fixture review', ownerEmail: 'fixture@example.invalid',
  }];
  writeFileSync(config, JSON.stringify({
    schemaVersion: 1, folders: [{ id: folderId, role: 'mixed', variations: ['Adult'] }],
    garmentVariations: { 'Adult Shirt': 'Adult' }, approvedLinks,
    attributions: [{ artworkSku: '00001', value: info, evidence: 'Fixture attribution' }],
  }));
  const configBytes = readFileSync(config);
  const notes = (file: string, name = '33.png', submission = 'fixture-submission') =>
    `Affiliate submission ${submission} · contributor fixture-contributor · Drive file ${file} · original file ${name}`;
  const row = (rowNumber: number, artworkSku: string, value: string | null, name = 'Fixture Artwork'): MasterInputArtworkSourceRow => ({
    rowNumber, artworkSku, productSku: 'fixture-product-' + rowNumber, artworkName: name, description: info, vendor: null, notes: value,
  });
  const rows = [row(2, '00001', notes(sameFile)), row(3, '00002', notes(`https://drive.google.com/file/d/${sameFile}/view`)),
    row(4, '00002', null), row(5, '00003', null, 'Absent'), row(6, '00004', notes('fixture-missing-file', 'Missing.png')),
    row(7, '00005', notes('fixture-file-other', 'Not that filename.png')),
    row(8, '00006', 'Drive file https://example.invalid/file/d/fixture-fake/view', 'Malformed')];
  const file = (id: string, name: string, version = '7') => ({ id, name, mimeType: 'image/png', parents: [folderId], trashed: false,
    version, headRevisionId: 'rev' + version, owners: [{ emailAddress: 'fixture@example.invalid' }] });
  let revision = '7';
  const requests: URL[] = [];
  const drive: typeof googleDriveArtwork = folders => googleDriveArtwork(folders, async (url, type) => {
    assert.equal(type, 'json');
    requests.push(url);
    if (url.pathname.endsWith('/' + folderId)) {
      return { id: folderId, name: 'Fixture folder', mimeType: 'application/vnd.google-apps.folder', trashed: false };
    }
    assert.equal(url.pathname, '/drive/v3/files');
    return { files: [file(sameFile, '33.png', revision), file('fixture-file-other', 'Other.png')] };
  });
  const run = (skus?: string[]) => runArtworkSourceReconcile({ config, 'folder-id': folderId,
    ...(skus ? { 'artwork-sku': skus } : {}) }, {}, async () => rows, drive);
  const focused = await run(['00001', '00000']);
  assert.deepEqual(focused.missingRequestedArtworkSkus, ['00000']);
  assert.deepEqual(focused.results.map(result => result.artworkSku), ['00001']);
  assert.equal(focused.executionAuthorized, false);
  assert.deepEqual(focused.sharedSources, [{ fileId: sameFile, filename: '33.png', status: 'SHARED_SOURCE_POSSIBLE',
    artworkSkus: ['00001', '00002'], productSkus: ['fixture-product-2', 'fixture-product-3', 'fixture-product-4'] }]);
  assert.equal(focused.results[0]?.businessApproval, 'present_in_master_input');
  assert.equal(focused.results[0]?.existingOriginalPins[0]?.recordedSha256, sha256);
  assert.equal(focused.results[0]?.attribution.matchesMasterInput, true);
  assert.ok(!JSON.stringify(focused).includes('fixture-submission') && !JSON.stringify(focused).includes('fixture-contributor'));
  const full = await run();
  const groups = new Map(full.results.map(group => [group.artworkSku, group]));
  assert.ok(groups.get('00002')?.findings.includes('REFERENCED_ORIGINAL_UNVERIFIED'));
  assert.ok(groups.get('00003')?.findings.includes('MISSING_DRIVE_REFERENCE'));
  assert.ok(groups.get('00003')?.findings.includes('NO_FILE_EVIDENCE_IN_FOLDER'));
  assert.ok(groups.get('00004')?.findings.includes('REFERENCED_FILE_NOT_IN_FOLDER'));
  assert.ok(groups.get('00005')?.findings.includes('NOTES_FILE_ID_FILENAME_CONFLICT'));
  assert.ok(groups.get('00006')?.findings.includes('UNPARSED_DRIVE_REFERENCE'));

  rows[1]!.notes = notes(sameFile, '33.png', 'different-submission');
  assert.equal((await run()).sharedSources[0]?.status, 'SHARED_SOURCE_CONFLICT');
  rows[1]!.notes = notes(sameFile);
  rows[2]!.notes = notes('fixture-file-other', 'Other.png');
  const competing = await run();
  assert.equal(competing.sharedSources[0]?.status, 'SHARED_SOURCE_CONFLICT');
  assert.ok(competing.results.find(group => group.artworkSku === '00002')?.findings.includes('CONFLICTING_SOURCE_IDENTITIES'));
  rows[2]!.notes = null;
  revision = '8';
  const changed = await run();
  assert.equal(changed.sharedSources[0]?.status, 'SHARED_SOURCE_CONFLICT');
  assert.ok(changed.results[0]?.findings.includes('ARTWORK_APPROVED_REVISION_MISMATCH'));
  assert.equal(changed.results[0]?.candidates[0]?.revisionId, 'rev8');
  assert.deepEqual(readFileSync(config), configBytes);
  assert.ok(requests.every(url => !url.searchParams.has('alt')));

  writeFileSync(config, JSON.stringify({ ...JSON.parse(configBytes.toString()), attributions: [
    { artworkSku: '00001', value: 'Tees-4', sheetVendor: 'Tees 4', evidence: 'Fixture company-owner confirmation' },
  ] }));
  rows[0]!.vendor = 'Tees 4';
  rows[0]!.description = 'Fixture marketing copy';
  rows.push({ ...rows[0]!, rowNumber: 9, productSku: 'fixture-product-9' });
  assert.deepEqual((await run(['00001'])).results[0]?.attribution, { recorded: true, matchesMasterInput: true, value: 'Tees-4' });
  rows.at(-1)!.vendor = null;
  const conflict = (await run(['00001'])).results[0]!;
  assert.equal(conflict.attribution.matchesMasterInput, false);
  assert.ok(conflict.findings.includes('ATTRIBUTION_MISMATCH'));
});
