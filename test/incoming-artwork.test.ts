import assert from 'node:assert/strict';
import test from 'node:test';
import { incomingArtworkFolder, matchIncomingArtwork } from '../src/incoming-artwork.js';
import type { DriveArtworkFile } from '../src/google-drive-artwork.js';
import type { MasterInputArtworkSourceRow } from '../src/google-sheets.js';

const row = (notes: string | null, rowNumber = 15): MasterInputArtworkSourceRow => ({
  rowNumber, productSku: '9412568726-202', artworkSku: '9412568726',
  artworkName: 'Stars, Stripes & Sparks', description: null, vendor: null, notes,
});
const file = (id: string, mimeType = 'image/png') => ({ id, mimeType } as DriveArtworkFile);

test('new artwork inbox is the verified shared drive, not a legacy approved original folder', () => {
  assert.deepEqual(incomingArtworkFolder, {
    id: '1Dy_xUy5Q5Q9RZnqJyf2hCdG02bcXv8j_', driveId: '0ANRupME4E-UlUk9PVA',
  });
});

test('matches exact Drive file ID in Master Input notes, never just filename', () => {
  assert.deepEqual(matchIncomingArtwork([row('Affiliate submission x · Drive file file_123 · original 33.png')],
    [file('file_123'), file('other')]), [{
      sourceRow: 15, productSku: '9412568726-202', artworkSku: '9412568726',
      fileId: 'file_123', status: 'matched_exact_file_id',
    }]);
});

test('holds missing, ambiguous, and unlinked records', () => {
  const result = matchIncomingArtwork([row('Drive file missing', 15),
    row('Drive file one · Drive file two', 16), row('Design 33.png', 17)],
    [file('one'), file('two')]);
  assert.deepEqual(result.map(x => x.status), ['source_file_missing', 'source_file_ambiguous', 'source_file_unlinked']);
});

test('cannot select an unsupported file or a row with missing production identity', () => {
  assert.equal(matchIncomingArtwork([row('Drive file preview')], [file('preview', 'image/jpeg')])[0]?.status, 'source_file_missing');
  assert.deepEqual(matchIncomingArtwork([{ ...row('Drive file file_123'), productSku: null }], [file('file_123')]), []);
});
