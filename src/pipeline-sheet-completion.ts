import { productionStage } from './process-diagnostics.js';
import { starsRow15 } from './stars-supervised.js';
import { WorkerError } from './model.js';
import { markTrackedMasterInput, savePendingIntegration, verifyPendingIntegration, pendingIntegrationKey } from './pending-integrations.js';
import type { PendingIntegration, TrackedCompletionSheet } from './pending-integrations.js';
import type { verifyPipelineCompletion } from './production-pipeline-verification.js';
import { assertCurrentMockupHandoff } from './production-mockupify-upload-policy.js';
import type { Store } from './store.js';
import type { SupervisedSourceRow } from './mockupify-writer-model.js';
import { resolveRegisteredSheetSource } from './production-completion-source.js';

type Verification = Pick<Awaited<ReturnType<typeof verifyPipelineCompletion>>, 'hextomVerified' | 'digest' | 'assignment'> &
  { skuStage: string; finalSkuVerified?: boolean };
const verifiedFinalSkus = (result: Verification) => result.finalSkuVerified === undefined ?
  result.hextomVerified && result.skuStage === 'hextom' : result.finalSkuVerified && result.skuStage === 'final';
type CompletionStore = Pick<Store, 'getMockupifyJournal' | 'updateMockupifyJournal' | 'hasVerifiedMockupifyDurability'>;

export async function completeTrackedProduction(store: CompletionStore, id: string, options: {
  verify: () => Promise<Verification>; guard: () => void; sheet: TrackedCompletionSheet;
  artworkJournal?: string | undefined; headerRow?: number | undefined; clock?: () => number;
  readCurrentSource?: () => Promise<SupervisedSourceRow[]>;
}) {
  const { verify, guard, sheet, clock = Date.now } = options;
  guard();
  let journal = store.getMockupifyJournal(id);
  // A completed receipt proves both readbacks occurred. The sheet row is
  // allowed to disappear afterwards, so it must not be used as a lookup key.
  if (journal.trackedCompletion?.completedAt !== undefined) {
    return { status: 'already_complete' as const, key: journal.trackedCompletion.key };
  }
  if (!store.hasVerifiedMockupifyDurability()) {
    throw new WorkerError('MOCKUPIFY_DURABLE_STORAGE_REQUIRED', 'Verify recoverable SQLite storage before completing the sheet.');
  }
  const first = await verify();
  if (!verifiedFinalSkus(first)) {
    throw new WorkerError(first.finalSkuVerified === undefined ? 'MASTER_INPUT_HEXTOM_NOT_VERIFIED' : 'MASTER_INPUT_FINAL_SKUS_NOT_VERIFIED',
      'Verify every final Shopify variant before completing Master Input.');
  }
  const { assignment } = first;
  if (assignment.rowNumber < 12 || assignment.productSku === starsRow15.productSku) {
    throw new WorkerError('MASTER_INPUT_COMPLETION_PROTECTED_ROW', 'This completion route excludes protected Master Input rows.');
  }
  const plan = journal.plan;
  const asset = plan.productionRow?.mockupAsset;
  const finished = asset && assertCurrentMockupHandoff(plan, options.artworkJournal);
  if (!finished && !plan.stars?.artworkApprovalDigest) {
    throw new WorkerError('MASTER_INPUT_ARTWORK_RECEIPT_REQUIRED', 'Require durable evidence of the production artwork before completion.');
  }
  const prior = journal.trackedCompletion;
  if (prior && prior.verificationDigest !== first.digest) {
    throw new WorkerError('MASTER_INPUT_COMPLETION_CHANGED', 'Review changes to the verified Shopify product before finishing sheet writeback.');
  }
  const record: PendingIntegration = {
    artworkSku: assignment.artworkSku, productSku: assignment.productSku, title: plan.source.title ?? '',
    designer: plan.review.designerAttribution, sourceRow: assignment.rowNumber, productGid: assignment.productId,
    shopDomain: plan.review.shop.domain, correlationId: id, completedAt: prior?.firstVerifiedAt ?? clock(),
    synchronizedAt: clock(), ...(finished ? { artworkDriveId: finished.driveFileId, artworkSha256: finished.currentProductionSha256 } : {}),
  };
  const key = pendingIntegrationKey(record);
  if (prior && prior.key !== key) throw new WorkerError('PENDING_INTEGRATIONS_CONFLICT', 'The tracked relationship differs from the verified assignment.');
  const receipt = await productionStage('PENDING_SAVE_READBACK', () => savePendingIntegration(record, sheet, guard));
  guard();
  if (!prior) {
    const trackedCompletion = { key: receipt.key, verificationDigest: first.digest,
      firstVerifiedAt: record.completedAt, backlogVerifiedAt: clock() };
    journal = store.updateMockupifyJournal({ ...journal, trackedCompletion }, {
      event: 'pending_integrations_readback', ...trackedCompletion, sourceRow: record.sourceRow,
      artworkSku: record.artworkSku, productSku: record.productSku, productGid: record.productGid,
    });
  }
  const latest = await verify();
  if (!verifiedFinalSkus(latest) || latest.digest !== first.digest || latest.assignment.rowNumber !== assignment.rowNumber) {
    throw new WorkerError('MASTER_INPUT_COMPLETION_CHANGED', 'Source or Shopify readback changed after saving the tracking record.');
  }
  if (finished) {
    const current = assertCurrentMockupHandoff(plan, options.artworkJournal);
    if (current.driveFileId !== finished.driveFileId || current.currentProductionSha256 !== finished.currentProductionSha256) {
      throw new WorkerError('MOCKUPIFY_HANDOFF_SUPERSEDED', 'Finished artwork changed during completion.');
    }
  }
  await productionStage('PENDING_REVERIFY', () => verifyPendingIntegration(record, sheet));
  const verifyBinding = options.readCurrentSource ? async () => {
    if (resolveRegisteredSheetSource(plan, await options.readCurrentSource!()).sourceRow !== record.sourceRow) {
      throw new WorkerError('MASTER_INPUT_COMPLETION_ROW_CHANGED', 'The verified source moved during completion. Refresh before writing.');
    }
  } : undefined;
  await productionStage('MASTER_INPUT_WRITE_READBACK', () => markTrackedMasterInput(record, sheet, guard, options.headerRow, verifyBinding));
  const trackedCompletion = { ...journal.trackedCompletion!, completedAt: clock() };
  store.updateMockupifyJournal({ ...journal, trackedCompletion }, {
    event: 'tracked_master_input_completion', ...trackedCompletion, sourceRow: record.sourceRow,
    artworkSku: record.artworkSku, productSku: record.productSku, productGid: record.productGid,
  });
  return { status: 'complete' as const, key: receipt.key };
}
