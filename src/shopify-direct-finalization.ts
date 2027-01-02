import { requireExclusiveProductWrite } from './production-schedule.js';
import { productionStage } from './process-diagnostics.js';
import { isDeepStrictEqual } from 'node:util';
import { WorkerError } from './model.js';
import { assertProductionWindow, unattendedCheckpointReserveMs } from './production-schedule.js';
import { readDirectSkuEvidence } from './production-pipeline-verification.js';
import { verifyAutomaticSkuAuthority } from './shopify-sku-automatic.js';
import { skuBulkUpdateRequest, skuWriteScope } from './shopify-sku-write-adapter.js';
import type { FinalSkuWriter } from './shopify-sku-write-adapter.js';
import type { Store } from './store.js';

type Evidence = Parameters<typeof readDirectSkuEvidence>[2] &
  Pick<Parameters<typeof verifyAutomaticSkuAuthority>[1], 'readPolicy'> & {
    completionOnly?: boolean;
    guard(): void;
    assertSkuOwners(productId: string, expected: ReadonlyMap<string, string>): Promise<void>;
  };

export async function finalizeShopifySkus(store: Store, id: string, evidence: Evidence,
  createWriter: () => FinalSkuWriter, clock = Date.now) {
  const protect = () => {
    evidence.guard();
    assertProductionWindow(clock(), unattendedCheckpointReserveMs);
  };
  protect();
  const authority = verifyAutomaticSkuAuthority(store, evidence, clock());
  if (!store.hasVerifiedMockupifyDurability()) {
    throw new WorkerError('MOCKUPIFY_DURABLE_STORAGE_REQUIRED', 'Verify recoverable journal storage before Shopify finalization.');
  }
  const guard = () => {
    protect();
    if (verifyAutomaticSkuAuthority(store, evidence, clock()).digest !== authority.digest) {
      throw new WorkerError('AUTOMATIC_SKU_AUTHORIZATION_CHANGED', 'The owner authorization changed during direct finalization.');
    }
  };
  let state = await readDirectSkuEvidence(store, id, evidence);
  if (evidence.completionOnly && state.journal.directFinalization && !state.finished) {
    throw new WorkerError('FINAL_SKU_RECONCILIATION_REQUIRED', 'An earlier finalization claim requires authoritative completion readback before any further writes.');
  }
  const { assignment, digest } = state;
  const { productId } = assignment;
  const writer = createWriter();
  const verifyWriter = async () => {
    guard();
    const shop = await writer.verifyShop();
    if (shop.id !== authority.shopId || shop.domain !== state.journal.plan.review.shop.domain ||
        shop.installationId !== authority.installationId || !shop.scopes.includes(skuWriteScope)) {
      throw new WorkerError('SKU_EXECUTION_INSTALLATION_UNAUTHORIZED', 'Require the exact authorized Shopify writer.');
    }
    guard();
  };
  const duplicateCheck = () => state.journal.plan.productionRow?.finalSkuPolicy === 'product-color-v1' ? Promise.resolve() : productionStage('SHOPIFY_FINAL_OWNERS', () =>
    evidence.assertSkuOwners(productId, new Map(state.targets.map(row => [row.targetSku, row.variantId]))));
  const refresh = async () => {
    guard();
    const latest = await readDirectSkuEvidence(store, id, evidence);
    if (latest.digest !== digest || !isDeepStrictEqual(latest.source, state.source)) {
      throw new WorkerError('FINAL_SKU_READBACK_CHANGED', 'The product or Master Input source changed during finalization.');
    }
    if (latest.tagPresent) requireExclusiveProductWrite(clock(), 'adjust', false);
    state = latest;
  };
  if (state.journal.directFinalization && state.journal.directFinalization.digest !== digest) {
    throw new WorkerError('FINAL_SKU_CLAIM_CHANGED', 'The existing durable finalization claim differs from Shopify.');
  }
  if (state.journal.directFinalization?.verifiedAt !== undefined && !state.finished) {
    throw new WorkerError('FINAL_SKU_READBACK_CHANGED', 'A previously verified SKU or adjust tag changed after finalization.');
  }
  if (state.tagPresent) requireExclusiveProductWrite(clock(), 'adjust', false);
  if (!state.journal.directFinalization) {
    await duplicateCheck();
    await refresh();
    const directFinalization = { digest, claimedAt: clock(), publishedAt: state.product.publishedAt };
    store.updateMockupifyJournal({ ...state.journal, directFinalization }, {
      event: 'direct_final_skus_claimed', ...directFinalization, productId, exportId: state.handoff.exportId,
      policyDigest: authority.digest, variants: state.targets,
    });
    await refresh();
  }
  if (state.tagPresent) {
    await verifyWriter();
    await refresh();
    guard();
    if (state.tagPresent) await productionStage('SHOPIFY_REMOVE_ADJUST', () => writer.removeAdjustTag(productId));
    await refresh();
    if (state.tagPresent) throw new WorkerError('FINAL_SKU_TAG_UNCERTAIN', 'Shopify still exposes the adjust tag. Final SKU writes are held.');
  }
  await duplicateCheck();
  if (!state.finished) {
    await verifyWriter();
    await refresh();
    if (state.tagPresent) throw new WorkerError('FINAL_SKU_TAG_CONFLICT', 'The adjust tag was restored before the SKU write.');
    const pending = state.targets.filter(row => row.observedSku !== row.targetSku);
    if (pending.length) {
      store.updateMockupifyJournal(state.journal, { event: 'direct_final_skus_dispatched',
        at: clock(), productId, exportId: state.handoff.exportId, variants: pending });
      guard();
      await productionStage('SHOPIFY_UPDATE_SKUS', () => writer.updateSkus(skuBulkUpdateRequest(productId, pending)));
    }
  }
  await refresh();
  if (!state.finished) {
    throw new WorkerError('FINAL_SKU_READBACK_INCOMPLETE', 'Shopify did not return every expected final SKU. Retry from a fresh read.');
  }
  await duplicateCheck();
  await refresh();
  guard();
  if (!state.finished) throw new WorkerError('FINAL_SKU_READBACK_CHANGED', 'Final Shopify SKUs changed during verification.');
  if (state.journal.directFinalization!.verifiedAt === undefined) {
    const verifiedAt = clock();
    store.updateMockupifyJournal({ ...state.journal, directFinalization: { ...state.journal.directFinalization!, verifiedAt } }, {
      event: 'direct_final_skus_verified', at: verifiedAt, digest, productId, exportId: state.handoff.exportId,
      variants: state.targets,
    });
  }
  return { status: 'FINAL_SKUS_VERIFIED' as const, verifiedCount: state.targets.length };
}
