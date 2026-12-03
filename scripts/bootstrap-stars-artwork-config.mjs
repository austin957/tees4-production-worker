import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { inspectArtworkPng } from '../dist/src/artwork-png.js';
import { object, onlyKeys, requiredText } from '../dist/src/config.js';
import { driveId, googleDriveArtwork } from '../dist/src/google-drive-artwork.js';
import { readMasterInputArtworkSourceRows, readMasterInputSupervisedRows } from '../dist/src/google-sheets.js';
import { verifyLocalArtworkSource } from '../dist/src/production-artwork.js';
import { artworkName } from '../dist/src/artwork-classification.js';
import { parseArtworkSourceNotes } from '../dist/src/production-artwork-source.js';
import { parseArtworkConfig } from '../dist/src/production-artwork-config.js';
import { assignment, verifySource } from './review-stars-stripes-sparks.mjs';

const fail = code => { throw Object.assign(new Error(code), { code }); };
const sourceName = assignment.sheetArtworkName + '.png';
const originalSha256 = 'f2e5c54c9af76be54aa5e63617bd6435c8297218551881a1c7f619dd54dcf2a7';

function assertNotes(rows, fileId) {
  const row = rows.find(entry => entry.rowNumber === assignment.row);
  if (row?.productSku !== assignment.productSku || row.artworkSku !== assignment.artworkSku ||
      row.artworkName !== assignment.sheetArtworkName || row.vendor !== assignment.vendor) {
    fail('STARS_MASTER_INPUT_NOTES_SCOPE_CHANGED');
  }
  for (const entry of rows) {
    const { ids, filenames, invalidReference } = parseArtworkSourceNotes(entry.notes);
    if (entry.artworkSku === assignment.artworkSku) {
      if (entry.artworkName !== assignment.sheetArtworkName || invalidReference ||
          ids.some(id => id !== fileId) || filenames.some(name => name !== sourceName)) {
        fail('STARS_MASTER_INPUT_SOURCE_REFERENCE_CONFLICT');
      }
    } else if (ids.includes(fileId) || filenames.includes(sourceName) ||
        (entry.artworkName && artworkName(entry.artworkName) === artworkName(sourceName))) {
      fail('STARS_SOURCE_SHARED_WITH_ANOTHER_ARTWORK_SKU');
    }
  }
}

function reviewFields(input, kind, keys) {
  const entry = object(input, kind);
  onlyKeys(entry, keys, kind);
  return Object.fromEntries(keys.filter(key => key !== 'sheetVendor' || entry[key] !== undefined)
    .map(key => [key, requiredText(entry[key], kind + ' ' + key)]));
}

export async function bootstrapStarsArtworkConfig(input, enlargementApproval, {
  readRows = readMasterInputSupervisedRows, readNotes = readMasterInputArtworkSourceRows,
  createDrive = googleDriveArtwork, clock = Date.now,
} = {}) {
  const source = object(input, 'Row 15 verified source');
  onlyKeys(source, ['folderId', 'fileId', 'revisionId', 'driveOwnerName', 'sourceApproval', 'attribution'], 'Row 15 verified source');
  const { folderId, fileId, revisionId, driveOwnerName } = source;
  if (![folderId, fileId, revisionId].every(driveId) || folderId === fileId) fail('STARS_EXACT_DRIVE_IDENTIFIERS_REQUIRED');
  requiredText(driveOwnerName, 'Previously verified Drive owner name');
  const folders = [{ id: folderId, driveId: null, role: 'mixed', variations: ['Adult'] }];
  const drive = createDrive(folders);
  const [rows, notes, files] = await Promise.all([readRows(), readNotes(), drive.list(folderId)]);
  verifySource(rows);
  assertNotes(notes, fileId);
  const file = files.find(entry => entry.id === fileId);
  if (!file || file.name !== sourceName || file.mimeType !== 'image/png' || file.revisionId !== revisionId ||
      !file.version || file.driveId !== null || !isDeepStrictEqual(file.parents, [folderId])) {
    fail('STARS_DRIVE_SOURCE_IDENTITY_CHANGED');
  }
  if (file.owners.length !== 1 || file.owners[0].name !== driveOwnerName || !file.owners[0].email) {
    fail('STARS_DRIVE_OWNER_UNVERIFIED');
  }
  const ownerEmail = file.owners[0].email;
  const missing = [
    ...(!source.sourceApproval ? ['REVIEWED_SOURCE_LINK_APPROVER_AND_EVIDENCE'] : []),
    ...(!source.attribution ? ['REVIEWED_DESIGNER_CREDIT_AND_EVIDENCE'] : []),
    ...(!enlargementApproval ? ['RECORDED_ADULT_ENLARGEMENT_APPROVER_AND_EVIDENCE'] : []),
  ];
  if (missing.length) {
    const before = await drive.stat(folderId, fileId);
    if (!isDeepStrictEqual(file, before)) fail('STARS_DRIVE_SOURCE_CHANGED_DURING_VERIFICATION');
    const bytes = await drive.download(folderId, before);
    if (!isDeepStrictEqual(before, await drive.stat(folderId, fileId))) fail('STARS_DRIVE_SOURCE_CHANGED_DURING_VERIFICATION');
    if (createHash('sha256').update(bytes).digest('hex') !== originalSha256) fail('STARS_DRIVE_SHA256_MISMATCH');
    const dimensions = inspectArtworkPng(bytes);
    return { missing, observedSource: { filename: file.name, revisionId: file.revisionId, driveVersion: file.version,
      sha256: originalSha256, dimensions, masterInputRow: assignment.row } };
  }
  const approval = reviewFields(source.sourceApproval, 'Reviewed source-link approval', ['approvedBy', 'evidence']);
  const attribution = reviewFields(source.attribution, 'Reviewed designer credit', ['value', 'evidence', 'sheetVendor']);
  const enlargement = reviewFields(enlargementApproval, 'Recorded enlargement approval', ['approvedBy', 'evidence']);
  const rawConfig = {
    schemaVersion: 1, folders, garmentVariations: { [assignment.garment]: 'Adult' },
    approvedLinks: [{ artworkSku: assignment.artworkSku, folderId, fileId, slot: 'original', revisionId,
      sha256: originalSha256, ownerEmail, ...approval, upscaleApproval: { ...enlargement, variations: ['Adult'] } }],
    attributions: [{ artworkSku: assignment.artworkSku, ...attribution }],
  };
  const config = parseArtworkConfig(rawConfig);
  const request = { rowNumber: assignment.row, productSku: assignment.productSku, artworkSku: assignment.artworkSku,
    fileId, sourceName, attribution: attribution.value, variation: 'Adult' };
  const currentRows = async () => {
    const result = await readRows();
    verifySource(result);
    return result;
  };
  const verified = await verifyLocalArtworkSource(request, config, drive, currentRows, clock);
  assertNotes(await readNotes(), fileId);
  await verified.assertCurrentSource();
  return { rawConfig, missing };
}
