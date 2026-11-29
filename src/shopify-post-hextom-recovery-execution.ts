import { isDeepStrictEqual } from 'node:util';
import { requiredText } from './config.js';
import type { MasterInputSkuRow } from './google-sheets.js';
import { mockupifyDigest } from './mockupify-writer-model.js';
import { WorkerError } from './model.js';
import { assertSkuWindow } from './production-schedule.js';
import { capturePostHextomSkuRecovery } from './shopify-post-hextom-recovery.js';
import type { PostHextomRecoveryPlan } from './shopify-post-hextom-recovery.js';
import { readStableShopifyProduct } from './shopify-readonly.js';
import type { ProductRead, ShopifyReadonlyClient } from './shopify-readonly.js';
import { verifyRecoveryHextomPause } from './shopify-sku-hextom.js';
import type { HextomPauseReader } from './shopify-sku-hextom.js';
import { mutationTimeoutMs, skuBulkUpdateRequest, skuUpdateAcknowledged, skuWriteScope } from './shopify-sku-write-adapter.js';
import type { SkuWriter } from './shopify-sku-write-adapter.js';
import type { Store } from './store.js';

export const pilotRecovery = {
  bindingId: '3e66387c-df11-4d88-ba05-cd498def29cb',
  operationId: 'post_hextom_sku_recovery:v1:e000931a1c28243198e6a3a976863370af285b9658225e826df9ceecc83c0e3a',
  planDigest: '22c24f0e7843ba913d6fc8f6a24de11563601fc245ef7031aadc6f44a968764a',
};
const approvalLifetimeMs = 15 * 60_000;
const readbackReserveMs = 60_000;

type RecoveryStore = Pick<Store, 'getProductBinding' | 'shopifyRecoveryJournal' | 'hasVerifiedMockupifyDurability'>;
type RecoveryReader = Pick<ShopifyReadonlyClient, 'verifyShop' | 'productForExport'>;
type Evidence = { shopify: RecoveryReader; readMasterInput: () => Promise<MasterInputSkuRow[]> };
type ReviewedPlan = { operationId: string; planDigest: string };

export function assertRecoveryScope(reviewed: ReviewedPlan, expectedDigest = pilotRecovery.planDigest) {
  if (reviewed.operationId !== pilotRecovery.operationId || reviewed.planDigest !== expectedDigest) {
    throw new WorkerError('SKU_RECOVERY_PLAN_CHANGED', 'The exact admitted pilot recovery operation ID and plan digest are required.');
  }
}

async function capture(store: RecoveryStore, reviewed: ReviewedPlan, evidence: Evidence, clock: () => number) {
  const { report: { plan }, snapshot } = await capturePostHextomSkuRecovery(store, pilotRecovery.bindingId, {
    verifyShop: () => evidence.shopify.verifyShop(), product: id => evidence.shopify.productForExport(id),
  }, evidence.readMasterInput, clock);
  if (plan.digest !== reviewed.planDigest || plan.operationId !== reviewed.operationId ||
    plan.variants.length !== 14 || typeof snapshot.descriptionHtml !== 'string' ||
    typeof snapshot.hasSalesChannelPublication !== 'boolean' || snapshot.variants.some(variant => !variant.price)) {
    throw new WorkerError('SKU_RECOVERY_PLAN_CHANGED', 'The live plan or complete Shopify snapshot differs from the admitted evidence.');
  }
  return { plan, snapshot };
}

function assertBinding(store: RecoveryStore, plan: PostHextomRecoveryPlan) {
  if (mockupifyDigest(store.getProductBinding(plan.bindingId)) !== plan.bindingDigest) {
    throw new WorkerError('SKU_RECOVERY_BINDING_CHANGED', 'The approved binding changed during dispatch preparation.');
  }
}

function assertDurable(store: RecoveryStore) {
  if (!store.hasVerifiedMockupifyDurability()) {
    throw new WorkerError('SKU_RECOVERY_DURABILITY_REQUIRED', 'Current SQLite durability verification for this database and schema is required.');
  }
}

export async function approvePostHextomSkuRecovery(
  store: RecoveryStore, options: ReviewedPlan & { by: string; evidence: string; installationId: string },
  evidence: Evidence, clock = Date.now, expectedDigest = pilotRecovery.planDigest,
) {
  assertRecoveryScope(options, expectedDigest);
  const by = requiredText(options.by, 'Recovery owner');
  const reference = requiredText(options.evidence, 'Recovery owner approval evidence');
  if (!/^gid:\/\/shopify\/AppInstallation\/[1-9][0-9]*$/.test(options.installationId)) {
    throw new WorkerError('SKU_RECOVERY_INSTALLATION', 'Supply the independently verified writer AppInstallation GID.');
  }
  const { plan, snapshot } = await capture(store, options, evidence, clock);
  const approvedAt = clock();
  const { sequence, expiresAt } = store.shopifyRecoveryJournal.approve(
    { plan, snapshot, by, evidence: reference, installationId: options.installationId, approvedAt, expiresAt: approvedAt + approvalLifetimeMs },
    () => assertBinding(store, plan));
  return { operationId: plan.operationId, planDigest: plan.digest, approvalSequence: sequence, approvedAt, expiresAt };
}

function unchangedExceptSkus({ updatedAt: _updatedAt, variants, ...product }: ProductRead) {
  return { ...product, variants: variants.map(({ sku: _sku, ...variant }) => variant)
    .sort((a, b) => (a.id ?? '').localeCompare(b.id ?? '')) };
}

async function observe(plan: PostHextomRecoveryPlan, baseline: ProductRead, shopify: RecoveryReader) {
  const checkShop = async () => {
    const shop = await shopify.verifyShop();
    if (shop.id !== plan.shopId || shop.domain !== plan.shopDomain) {
      throw new WorkerError('SHOPIFY_SHOP_MISMATCH', 'The recovery reader is authenticated to another shop.');
    }
  };
  await checkShop();
  const snapshot = await readStableShopifyProduct({ product: id => shopify.productForExport(id) }, plan.productId);
  await checkShop();
  if (!snapshot || snapshot.id !== plan.productId) {
    throw new WorkerError('SHOPIFY_PRODUCT_CHANGED', 'Recovery readback requires two matching snapshots of the exact product.');
  }
  const byId = new Map(snapshot.variants.map(variant => [variant.id, variant.sku]));
  const variants = plan.variants.map(variant => ({
    ...variant, observedSku: byId.get(variant.variantId) ?? null,
  }));
  const unchanged = isDeepStrictEqual(unchangedExceptSkus(snapshot), unchangedExceptSkus(baseline));
  return { snapshot, variants, unchanged,
    allTargets: unchanged && variants.every(variant => variant.observedSku === variant.expectedFinalSku) };
}

function errorCode(error: unknown, fallback: string) {
  return error instanceof WorkerError ? error.code : fallback;
}

export async function executePostHextomSkuRecovery(
  store: RecoveryStore, options: ReviewedPlan & { enabled: boolean; execute: boolean; approvalSequence: number },
  evidence: Evidence & { readPause: HextomPauseReader }, writer: SkuWriter, clock = Date.now,
  expectedDigest = pilotRecovery.planDigest,
) {
  if (options.enabled !== true || options.execute !== true) {
    throw new WorkerError('SKU_RECOVERY_DISABLED', 'Recovery requires explicit enablement and --execute.');
  }
  assertRecoveryScope(options, expectedDigest);
  const journal = store.shopifyRecoveryJournal;
  const approval = journal.requireApproval(options.operationId, options.planDigest, options.approvalSequence, clock());
  const { plan } = approval;
  journal.assertUnclaimed(plan);
  assertSkuWindow(clock());
  assertDurable(store);
  const hold = verifyRecoveryHextomPause(evidence.readPause, plan, clock, mutationTimeoutMs + readbackReserveMs);
  const identity = await writer.verifyShop();
  if (identity.id !== plan.shopId || identity.domain !== plan.shopDomain) {
    throw new WorkerError('SHOPIFY_SHOP_MISMATCH', 'The recovery writer is authenticated to another shop.');
  }
  if (identity.installationId !== approval.installationId) {
    throw new WorkerError('SKU_RECOVERY_INSTALLATION', 'The verified writer installation differs from the owner approval.');
  }
  if (!identity.scopes.includes(skuWriteScope)) {
    throw new WorkerError('SKU_EXECUTION_WRITE_SCOPE_REQUIRED', 'The verified recovery writer requires write_products.');
  }

  const fresh = await capture(store, options, evidence, clock);
  if (!isDeepStrictEqual(fresh.plan, plan) || !isDeepStrictEqual(fresh.snapshot, approval.snapshot)) {
    throw new WorkerError('SKU_RECOVERY_PLAN_CHANGED', 'The complete Shopify snapshot or recovery plan changed after owner review.');
  }
  const target = { productId: plan.productId, variants: fresh.plan.variants.map(({ variantId, expectedFinalSku }) =>
    ({ variantId, targetSku: expectedFinalSku })) };
  const request = skuBulkUpdateRequest(target.productId, target.variants);
  function checkHold(minimum = 0) {
    if (verifyRecoveryHextomPause(evidence.readPause, plan, clock, minimum).digest !== hold.digest) {
      throw new WorkerError('SKU_EXECUTION_HEXTOM_HOLD', 'The product-specific Hextom hold changed after preflight.');
    }
  }
  journal.claim(plan, {
    operationId: plan.operationId, planDigest: plan.digest, approvalSequence: options.approvalSequence,
    installationId: approval.installationId, claimedAt: clock(), requestDigest: mockupifyDigest(request), hextomPause: hold,
  }, () => {
    assertBinding(store, plan);
    checkHold(mutationTimeoutMs + readbackReserveMs);
    assertSkuWindow(clock());
  });

  let phase: 'before_send' | 'mutation' | 'readback' = 'before_send';
  try {
    assertDurable(store);
    assertBinding(store, plan);
    journal.requireApproval(plan.operationId, plan.digest, options.approvalSequence, clock());
    checkHold(mutationTimeoutMs + readbackReserveMs);
    assertSkuWindow(clock());
    phase = 'mutation';
    const response = await writer.updateSkus(request);
    journal.append(plan.operationId, { event: 'shopify_response', at: clock(), response });
    if (!skuUpdateAcknowledged(target, response)) {
      throw new WorkerError('SKU_RECOVERY_ACKNOWLEDGMENT_INCOMPLETE', 'Shopify did not acknowledge all exact SKUs.');
    }
    phase = 'readback';
    checkHold();
    const readback = await observe(plan, approval.snapshot, evidence.shopify);
    checkHold();
    if (!readback.allTargets) {
      throw new WorkerError('SKU_RECOVERY_READBACK_MISMATCH', 'Shopify readback differs from the approved recovery result.');
    }
    journal.append(plan.operationId, { event: 'verified_complete', at: clock(), snapshot: readback.snapshot });
    return { operationId: plan.operationId, status: 'VERIFIED_COMPLETE', variants: readback.variants };
  } catch (error) {
    journal.append(plan.operationId, { event: 'held', at: clock(), phase, code: errorCode(error, 'SKU_RECOVERY_UNCERTAIN') });
    throw new WorkerError('SKU_RECOVERY_RECONCILIATION_REQUIRED', 'The recovery claim is retained. Inspect it and run read-only reconciliation.');
  }
}

export async function reconcilePostHextomSkuRecovery(store: Pick<RecoveryStore, 'shopifyRecoveryJournal'>,
  reviewed: ReviewedPlan, shopify: RecoveryReader, expectedDigest = pilotRecovery.planDigest) {
  assertRecoveryScope(reviewed, expectedDigest);
  const { claim, approvals, events } = store.shopifyRecoveryJournal.inspect(reviewed.operationId);
  const approval = approvals.find(entry => entry.sequence === claim?.approvalSequence);
  if (!claim || !approval || claim.planDigest !== reviewed.planDigest) {
    throw new WorkerError('SKU_RECOVERY_NOT_DISPATCHED', 'No recovery claim exists for the exact plan.');
  }
  const evidence = { claim, events };
  try {
    const result = await observe(approval.plan, approval.snapshot, shopify);
    const previouslyVerified = events.some(event => event.event === 'verified_complete');
    const status = !result.unchanged ? 'HELD_PRODUCT_CHANGED' : !result.allTargets ? 'HELD_READBACK_MISMATCH'
      : previouslyVerified ? 'VERIFIED_COMPLETE' : 'TARGETS_OBSERVED_COMPLETION_UNVERIFIED';
    return { mode: 'read_only', operationId: reviewed.operationId, status, ...evidence, observedSnapshot: result.snapshot, variants: result.variants };
  } catch (error) {
    return { mode: 'read_only', operationId: reviewed.operationId, status: 'HELD_READBACK_UNAVAILABLE',
      ...evidence, code: errorCode(error, 'SKU_RECOVERY_READBACK_FAILED') };
  }
}
