import { googleDriveArtwork, type DriveArtworkFile } from './google-drive-artwork.js';
import { readMasterInputArtworkSourceRows, type MasterInputArtworkSourceRow } from './google-sheets.js';

/**
 * Dedicated incoming artwork inbox. Historic approvedLinks are untouched.
 * New assignment discovery must bind the exact Drive file ID from Master Input,
 * never guess from filename or artwork SKU alone.
 */
export const incomingArtworkFolder = Object.freeze({
  id: '1Dy_xUy5Q5Q9RZnqJyf2hCdG02bcXv8j_',
  driveId: '0ANRupME4E-UlUk9PVA',
});

export async function listIncomingArtwork(): Promise<DriveArtworkFile[]> {
  const drive = googleDriveArtwork([incomingArtworkFolder]);
  return drive.list(incomingArtworkFolder.id);
}

export interface IncomingArtworkMatch {
  sourceRow: number;
  productSku: string;
  artworkSku: string;
  fileId: string | null;
  status: 'matched_exact_file_id' | 'source_file_missing' | 'source_file_ambiguous' | 'source_file_unlinked';
}

/** Non-authorizing discovery preview: mismatches are review items, never silently selected files. */
export function matchIncomingArtwork(rows: readonly MasterInputArtworkSourceRow[], files: readonly DriveArtworkFile[]): IncomingArtworkMatch[] {
  const available = new Set(files.filter(file => file.mimeType === 'image/png').map(file => file.id));
  return rows.flatMap(row => {
    if (!row.productSku || !row.artworkSku) return [];
    const noted = row.notes?.matchAll(/\bDrive file ([A-Za-z0-9_-]+)\b/g) ?? [];
    const ids = [...new Set([...noted].map(match => match[1]!).filter(Boolean))];
    const status: IncomingArtworkMatch['status'] = ids.length === 0 ? 'source_file_unlinked' :
      ids.length > 1 ? 'source_file_ambiguous' :
      available.has(ids[0]!) ? 'matched_exact_file_id' : 'source_file_missing';
    return [{ sourceRow: row.rowNumber, productSku: row.productSku, artworkSku: row.artworkSku,
      fileId: ids.length === 1 ? ids[0]! : null, status }];
  });
}

export async function previewIncomingArtwork(): Promise<{
  executionAuthorized: false; folderId: string; driveId: string;
  filesListed: number; results: IncomingArtworkMatch[];
}> {
  const [rows, files] = await Promise.all([readMasterInputArtworkSourceRows(), listIncomingArtwork()]);
  return { executionAuthorized: false, folderId: incomingArtworkFolder.id, driveId: incomingArtworkFolder.driveId,
    filesListed: files.length, results: matchIncomingArtwork(rows, files) };
}
