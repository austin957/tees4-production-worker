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
