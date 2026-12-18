import type { ArtworkUploadEvidence, ArtworkUploadJournal } from './artwork-upload-journal.js';
import type { AuthorizedArtworkFolder, googleDriveArtwork } from './google-drive-artwork.js';
import { driveArtworkNameKey } from './google-drive-artwork-upload.js';
import { recoverArtworkWorkbookOwner, withMasterInputCoordination } from './master-input-coordination.js';
import { lockOwnerStatus, processLockToken } from './process-identity.js';
import { verifyExistingArtwork } from './production-artwork-automatic.js';
import { guardUnattendedRequest } from './production-schedule.js';

export async function withRecoverableArtworkLock<T>(journal: ArtworkUploadJournal, destination: AuthorizedArtworkFolder,
  openDrive: () => ReturnType<typeof googleDriveArtwork>, run: (owner: string) => Promise<T>,
  call?: Parameters<typeof recoverArtworkWorkbookOwner>[1]) {
  journal.initializeWorkbookRecovery();
  const writesSettled = (owner: string) => journal.workbookOwner(owner)?.workbookWrite === 0 &&
    journal.pendingWorkbookUploads(owner).length === 0;
  const durability = {
    recordOwner: (owner: string) => journal.recordWorkbookOwner(owner, processLockToken()),
    recordWorkbookWrite: (owner: string) => journal.recordWorkbookWrite(owner),
    writesSettled,
  };
  const acquire = () => withMasterInputCoordination('artwork', run, call, durability);
  const initial = await acquire();
  if (initial.acquired || initial.holder !== 'artwork') return initial;

  const recovered = await recoverArtworkWorkbookOwner(async owner => {
    const receipt = journal.workbookOwner(owner);
    if (receipt?.workbookWrite !== 0) return false;
    const status = lockOwnerStatus(receipt.token);
    if (status !== 'process_exited' && status !== 'pid_reused') return false;

    for (const pending of journal.pendingWorkbookUploads(owner)) {
      if (pending.operationId !== pending.claimOperationId || pending.reservedId !== pending.claimReservedId) return false;
      const evidence = JSON.parse(pending.evidence) as ArtworkUploadEvidence;
      if (evidence.destination.id !== destination.id || evidence.destination.driveId !== destination.driveId ||
          evidence.name !== evidence.artworkSku + '.png' || !/^[a-f0-9]{64}$/u.test(evidence.outputSha256) ||
          pending.key !== JSON.stringify([destination.driveId, destination.id, driveArtworkNameKey(evidence.name)])) return false;
      try {
        await verifyExistingArtwork(openDrive(), destination, { ...evidence, driveFileId: pending.reservedId });
      } catch {
        // An absent file, timeout, or conflicting readback cannot establish the outcome.
        return false;
      }
      guardUnattendedRequest();
      journal.verify(pending.key, pending.operationId, pending.reservedId);
    }
    return writesSettled(owner);
  }, call);
  return recovered ? acquire() : initial;
}

