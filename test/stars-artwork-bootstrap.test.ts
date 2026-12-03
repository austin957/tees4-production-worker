import assert from 'node:assert/strict';
import test from 'node:test';

const { bootstrapStarsArtworkConfig } = await import(new URL('../../scripts/bootstrap-stars-artwork-config.mjs', import.meta.url).href);
const { assignment } = await import(new URL('../../scripts/review-stars-stripes-sparks.mjs', import.meta.url).href);
const source = { folderId: 'reviewed-folder', fileId: 'reviewed-file', revisionId: 'reviewed-revision', driveOwnerName: 'Verified File Owner' };

function fixture() {
  const rows = [{
    sourceRow: 15, productSku: assignment.productSku, artworkSku: assignment.artworkSku, title: assignment.title,
    sheetArtworkName: assignment.sheetArtworkName, vendor: assignment.vendor, garment: assignment.garment, completion: null,
    description: 'Artwork credit has a separate evidence record.',
    rawColors: 'Black, Coal, Charcoal, Heather Charcoal, Heather Graphite, Navy, Deep Blue, Indigo, Heather Indigo Blue, Royal, Heather Royal, Burgundy, Heather Burgundy, Cardinal, Forest Green, Military Green, Purple, Cassis, Brown, Teal',
  }];
  const notes = [{
    rowNumber: 15, productSku: assignment.productSku, artworkSku: assignment.artworkSku,
    artworkName: assignment.sheetArtworkName, vendor: assignment.vendor, notes: null as string | null,
  }];
  const file = {
    id: source.fileId, name: assignment.sheetArtworkName + '.png', mimeType: 'image/png', revisionId: source.revisionId,
    version: '12', driveId: null, parents: [source.folderId], owners: [{ name: source.driveOwnerName, email: 'owner@example.invalid' }],
  };
  return { rows, notes, file, deps: { readRows: async () => rows, readNotes: async () => notes, createDrive: () => ({
    list: async () => [file], stat: async () => structuredClone(file), download: async () => Buffer.from('changed original'),
  }) } };
}

test('Row 15 bootstrap rejects a shifted row and changed Drive revision, folder or owner', async () => {
  const shifted = fixture();
  shifted.rows[0]!.sourceRow++;
  await assert.rejects(bootstrapStarsArtworkConfig(source, undefined, shifted.deps), { code: 'STARS_MASTER_INPUT_SCOPE_CHANGED' });

  for (const sourceChange of [{ revisionId: 'another-revision' }, { parents: ['another-folder'] }]) {
    const changed = fixture();
    Object.assign(changed.file, sourceChange);
    await assert.rejects(bootstrapStarsArtworkConfig(source, undefined, changed.deps), { code: 'STARS_DRIVE_SOURCE_IDENTITY_CHANGED' });
  }

  const owner = fixture();
  owner.file.owners[0]!.name = 'Different Owner';
  await assert.rejects(bootstrapStarsArtworkConfig(source, undefined, owner.deps), { code: 'STARS_DRIVE_OWNER_UNVERIFIED' });
});

test('Row 15 bootstrap rejects conflicting Notes and the exact Drive file linked to another SKU', async () => {
  const conflict = fixture();
  conflict.notes[0]!.notes = 'Drive file ID: another-file';
  await assert.rejects(bootstrapStarsArtworkConfig(source, undefined, conflict.deps), { code: 'STARS_MASTER_INPUT_SOURCE_REFERENCE_CONFLICT' });

  const shared = fixture();
  shared.notes.push({ ...shared.notes[0]!, rowNumber: 42, artworkSku: 'other-sku', artworkName: 'Other',
    notes: 'Drive file ID: ' + source.fileId });
  await assert.rejects(bootstrapStarsArtworkConfig(source, undefined, shared.deps), { code: 'STARS_SOURCE_SHARED_WITH_ANOTHER_ARTWORK_SKU' });
});

test('Row 15 bootstrap independently rejects modified bytes even when approval evidence is missing', async () => {
  const { deps } = fixture();
  await assert.rejects(bootstrapStarsArtworkConfig(source, undefined, deps), { code: 'STARS_DRIVE_SHA256_MISMATCH' });
});

test('Row 15 title is sourced from verified Master Input Column B, not pending output evidence', async () => {
  const { reviewedStarsTitle } = await import(new URL('../../scripts/record-stars-stripes-sparks-artwork.mjs', import.meta.url).href);
  const { rows } = fixture();
  const accepted = reviewedStarsTitle(rows, 'verified-source-digest', undefined, undefined);
  assert.equal(accepted.value, 'Stars, Stripes & Sparks');
  assert.match(accepted.evidence, /Column B \(Product Title\)/);
  assert.match(accepted.evidence, /physical row 15/);

  assert.throws(() => reviewedStarsTitle(rows, 'verified-source-digest',
    { value: 'Unreviewed title', evidence: 'old' }, undefined), { code: 'STARS_EXISTING_TITLE_EVIDENCE_MISMATCH' });
  assert.throws(() => reviewedStarsTitle(rows, 'verified-source-digest', undefined,
    { product: { title: 'Incorrect Shopify title' } }), { code: 'STARS_REVIEWED_TITLE_MISMATCH' });

  const changed = fixture();
  changed.rows[0]!.title = 'Tampered title';
  assert.throws(() => reviewedStarsTitle(changed.rows, 'verified-source-digest', undefined, undefined),
    { code: 'STARS_MASTER_INPUT_SCOPE_CHANGED' });
  const missingDescription = fixture();
  missingDescription.rows[0]!.description = '';
  assert.throws(() => reviewedStarsTitle(missingDescription.rows, 'verified-source-digest', undefined, undefined),
    { code: 'STARS_MASTER_INPUT_SCOPE_CHANGED' });
});
