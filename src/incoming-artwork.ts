import { googleDriveArtwork, type DriveArtworkFile } from './google-drive-artwork.js';

/**
 * Incoming artwork is a distinct inbox. Existing approved source pins remain
 * authoritative for in-flight jobs until explicitly migrated and reverified.
 */
export const incomingArtworkFolder = Object.freeze({
  id: '1Dy_xUy5Q5Q9RZnqJyf2hCdG02bcXv8j_',
  driveId: '0ANRupME4E-UlUk9PVA',
});

export async function listIncomingArtwork(): Promise<DriveArtworkFile[]> {
  const drive = googleDriveArtwork([incomingArtworkFolder]);
  return drive.list(incomingArtworkFolder.id);
}
