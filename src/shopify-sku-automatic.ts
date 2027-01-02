import { isDeepStrictEqual } from 'node:util';
import { integer, object, onlyKeys, requiredText } from './config.js';
import { mockupifyCorrelation } from './mockupify-preparation.js';
import { handoffSnapshotDigest, readUnpublishedSkuProduct, verifiedExport, verifySkuSource } from './mockupify-sku-replacement.js';
import type { SkuReplacementEvidence } from './mockupify-sku-replacement.js';
import { mockupifyDigest } from './mockupify-writer-model.js';
import type { MockupifyJournal } from './mockupify-writer-model.js';
import type { parseExportDetail } from './mockupify-readonly.js';
import { WorkerError } from './model.js';
import { requireExclusiveProductWrite, assertSkuWindow, sameProductionWindow } from './production-schedule.js';
import { shopifyGid } from './shopify-readonly.js';
import { verifyRecoveryHextomPause } from './shopify-sku-hextom.js';
import { starsSafety } from './stars-supervised.js';
import { mutationTimeoutMs, skuBulkUpdateRequest, skuUpdateAcknowledged, skuWriteScope } from './shopify-sku-write-adapter.js';
import type { SkuWriter } from './shopify-sku-write-adapter.js';
import type { Store } from './store.js';

type AutomaticEvidence = SkuReplacementEvidence & {
  readExport: (id: number) => Promise<ReturnType<typeof parseExportDetail>>;
  readPolicy: () => unknown;
  readShopHold?: () => unknown;
  guard?: () => void;
};

export function verifyAutomaticSkuAuthority(store: Store, evidence: Pick<AutomaticEvidence, 'shopId' | 'readPolicy'>, now: number) {
  const value = object(evidence.readPolicy(), 'Automatic SKU policy');
  onlyKeys(value, ['enabled', 'shopId', 'installationId', 'owner', 'approvalReference', 'pilotPlanId', 'approvedAt', 'expiresAt'], 'Automatic SKU policy');
  const approvedAt = integer(value.approvedAt, 'Approval time', 1, Number.MAX_SAFE_INTEGER);
  const expiresAt = integer(value.expiresAt, 'Expiry time', 1, Number.MAX_SAFE_INTEGER);
  const shopId = shopifyGid(value.shopId, 'Shop');
  const installationId = requiredText(value.installationId, 'Shopify writer installation');
  if (!/^gid:\/\/shopify\/AppInstallation\/[1-9][0-9]*$/u.test(installationId)) {
    throw new WorkerError('SKU_EXECUTION_INSTALLATION_UNAUTHORIZED', 'The owner must authorize an exact Shopify writer installation.');
  }
  const pilotPlanId = requiredText(value.pilotPlanId, 'Supervised pilot SKU plan');
  const owner = requiredText(value.owner, 'Approving owner');
  const approvalReference = requiredText(value.approvalReference, 'Owner approval reference');
  if (value.enabled !== true || now < approvedAt || now >= expiresAt || evidence.shopId !== shopId) {
    throw new WorkerError('AUTOMATIC_SKU_DISABLED', 'A current owner authorization for this Shopify shop is required.');
  }
  const { plan, approvals, events } = store.shopifySkuJournal.inspect(pilotPlanId);
  const dispatch = store.shopifySkuJournal.dispatchFor(pilotPlanId);
  const approved = approvals.find(approval => approval.sequence === dispatch.approvalSequence && approval.forLive === true);
  const claimed = events.find(event => event.event === 'claimed' && event.dispatchId === dispatch.id);
  const response = events.findLast(event => event.event === 'shopify_response' && event.dispatchId === dispatch.id);
  const readback = events.findLast(event => event.event === 'readback' && event.dispatchId === dispatch.id);
  if (plan.shopId !== shopId || !plan.hextomShapeDigest || !approved ||
      claimed?.event !== 'claimed' || claimed.live?.installationId !== installationId ||
      response?.event !== 'shopify_response' || !skuUpdateAcknowledged(plan, response.response) ||
      readback?.event !== 'readback' || readback.at > approvedAt || readback.status !== 'AWAITING_HEXTOM' ||
      !readback.hextomPauseVerified || readback.variants.length !== plan.variants.length ||
      !plan.variants.every(variant => readback.variants.some(row =>
        row.variantId === variant.variantId && row.status === 'AT_TARGET' && row.observedSku === variant.targetSku))) {
    throw new WorkerError('AUTOMATIC_SKU_PILOT_REQUIRED', 'A supervised live success for this shop and writer installation must precede authorization.');
  }
  return { approvedAt, expiresAt, shopId, installationId, owner, approvalReference, pilotPlanId,
    pilotProductId: plan.productId, digest: mockupifyDigest(value) };
}

function currentHold(evidence: Pick<AutomaticEvidence, 'readShopHold'>, journal: MockupifyJournal, clock: () => number, minimumRemaining = mutationTimeoutMs) {
  if (!evidence.readShopHold) throw new WorkerError('SKU_EXECUTION_HEXTOM_HOLD', 'The legacy SKU route requires independent hold evidence.');
  const { assignment } = journal.skuHandoff!;
  const observation = journal.claims.start_export?.starsObservation;
  const safety = observation ? starsSafety(observation) : journal.plan.review.publicationSafety;
  const exportStarted = journal.claims.start_export!.claimedAt;
  const now = clock();
  const { heldSince, ...value } = object(evidence.readShopHold(), 'Automatic Hextom shop hold');
  if (!safety?.hextomHold || safety.hextomHold.verifiedAt > exportStarted ||
      safety.hextomHold.verifiedAt < safety.startsAt || !safety.hextomHold.noPendingWork || !safety.hextomHold.noInFlightWork ||
      typeof heldSince !== 'number' || !Number.isSafeInteger(heldSince) || heldSince > exportStarted ||
      typeof value.verifiedAt !== 'number' || value.verifiedAt < heldSince ||
      now < safety.startsAt || safety.endsAt <= now + minimumRemaining ||
      'productId' in value) {
    throw new WorkerError('SKU_EXECUTION_HEXTOM_HOLD', 'Verify a continuous shop-wide Hextom hold from export through SKU verification.');
  }
  verifyRecoveryHextomPause(() => ({ ...value, productId: assignment.productId }), assignment, clock, minimumRemaining);
  return mockupifyDigest({ heldSince, ...value });
}

function protection(evidence: Pick<AutomaticEvidence, 'readShopHold'>, journal: MockupifyJournal, clock: () => number,
  mode: 'window' | 'hold', minimumRemaining = mutationTimeoutMs) {
  if (mode === 'hold') return { holdDigest: currentHold(evidence, journal, clock, minimumRemaining) };
  const exported = journal.claims.start_export;
  const observation = exported?.starsObservation;
  const grant = observation?.creationWindow;
  const now = clock();
  if (!journal.plan.productionRow?.continuousCreation || !exported || !grant || observation.hextom ||
      !grant.templateIds.includes(journal.plan.correlation.mockupifyTemplateId) ||
      grant.approvedAt > exported.claimedAt || grant.expiresAt <= now + minimumRemaining ||
      !sameProductionWindow(exported.claimedAt, now + minimumRemaining)) {
    throw new WorkerError('AUTOMATIC_SKU_HANDOFF_WINDOW', 'The authorized continuous export and SKU readback must fit within one production window.');
  }
  return { productionWindowDigest: mockupifyDigest({ startedAt: exported.claimedAt, grant }) };
}

export async function processAutomaticSku(store: Store, initial: MockupifyJournal, evidence: AutomaticEvidence,
  createWriter: () => SkuWriter, clock = Date.now) {
  const id = initial.plan.correlation.correlationId;
  if (initial.automaticSkuClaim) return { status: 'SKU_DISPATCH_RECORDED' };
  const handoff = initial.skuHandoff;
  if (!handoff || initial.exportStatus !== 'validated_for_binding_review') return { status: 'NOT_ELIGIBLE' };
  let current = initial;
  let sent = false;
  try {
    const authority = verifyAutomaticSkuAuthority(store, evidence, clock());
    assertSkuWindow(clock());
    const { assignment, variants } = handoff;
    const exportStarted = initial.claims.start_export?.claimedAt;
    if (exportStarted === undefined || exportStarted < authority.approvedAt || exportStarted >= authority.expiresAt ||
        assignment.productId === authority.pilotProductId) {
      throw new WorkerError('AUTOMATIC_SKU_EXPORT_OUTSIDE_AUTHORIZATION', 'Only exports dispatched within the authorized interval are eligible.');
    }
    if (!store.hasVerifiedMockupifyDurability()) {
      throw new WorkerError('MOCKUPIFY_DURABLE_STORAGE_REQUIRED', 'Verified restorable journal storage is required.');
    }
    const record = store.inspectMockupifyJournal(id);
    store.assertPostExportSkuAssignment(id, handoff);
    const proof = verifiedExport(assignment, record, mockupifyCorrelation(assignment.spreadsheetId, assignment.productSku));
    if (proof.pilot || handoff.exportId !== proof.provenance.exportId ||
        !proof.matchesExport(await evidence.readExport(handoff.exportId))) {
      throw new WorkerError('MOCKUPIFY_PROVENANCE_REQUIRED', 'The exact finished export must still match the recorded Shopify product.');
    }
    const mode = initial.claims.start_export?.starsObservation?.creationWindow && !evidence.readShopHold ? 'window' : 'hold';
    const observedProtection = protection(evidence, initial, clock, mode);
    const writer = createWriter();
    const shop = await writer.verifyShop();
    if (shop.id !== authority.shopId || shop.domain !== initial.plan.review.shop.domain ||
        shop.installationId !== authority.installationId || !shop.scopes.includes(skuWriteScope)) {
      throw new WorkerError('SKU_EXECUTION_INSTALLATION_UNAUTHORIZED', 'The connected Shopify writer must match the authorized installation.');
    }
    const source = await verifySkuSource(evidence, assignment);
    const product = await readUnpublishedSkuProduct(evidence, assignment.productId);
    if (product.tags.some(tag => tag.toLowerCase() === 'adjust')) requireExclusiveProductWrite(clock(), 'adjust', false);
    if (handoffSnapshotDigest(product, handoff.priceReview) !== handoff.productSnapshotDigest ||
        !isDeepStrictEqual(source, await verifySkuSource(evidence, assignment)) ||
        variants.some(variant => variant.targetSku !== source.targetSku)) {
      throw new WorkerError('SKU_HANDOFF_CHANGED', 'The exported product or current Master Input assignment differs from the verified handoff.');
    }
    const request = skuBulkUpdateRequest(assignment.productId, variants);
    const guard = () => {
      evidence.guard?.();
      assertSkuWindow(clock());
      if (authority.digest !== verifyAutomaticSkuAuthority(store, evidence, clock()).digest ||
          !isDeepStrictEqual(observedProtection, protection(evidence, initial, clock, mode))) {
        throw new WorkerError('AUTOMATIC_SKU_AUTHORIZATION_CHANGED', 'The owner authorization or the SKU handoff evidence changed during preflight.');
      }
    };
    guard();
    current = store.claimAutomaticSku(initial, { at: clock(), policyDigest: authority.digest, requestDigest: mockupifyDigest(request),
      ...observedProtection, owner: authority.owner, approvalReference: authority.approvalReference, pilotPlanId: authority.pilotPlanId,
      installationId: authority.installationId });
    if (mode === 'window') {
      const latest = await readUnpublishedSkuProduct(evidence, assignment.productId);
      if (latest.tags.some(tag => tag.toLowerCase() === 'adjust')) requireExclusiveProductWrite(clock(), 'adjust', false);
      if (!isDeepStrictEqual(product, latest)) {
        throw new WorkerError('SKU_HANDOFF_CHANGED', 'Shopify changed after the SKU claim. Reconcile before any further action.');
      }
    }
    guard();
    sent = true;
    const response = await writer.updateSkus(request);
    if (!skuUpdateAcknowledged({ productId: assignment.productId, variants }, response)) {
      throw new WorkerError('SKU_EXECUTION_RECONCILIATION_REQUIRED', 'Shopify did not acknowledge every proposed SKU.');
    }
    current = store.updateMockupifyJournal(current, { event: 'automatic_sku_acknowledged', at: clock(), variantCount: variants.length });
    const readback = await readUnpublishedSkuProduct(evidence, assignment.productId);
    const original = new Map(variants.map(variant => [variant.variantId, variant.currentSku]));
    const verifiedCount = readback.variants.filter(variant => variant.id !== null && original.has(variant.id) && variant.sku === source.targetSku).length;
    const originalShape = { ...readback, variants: readback.variants.map(variant => ({
      ...variant, sku: original.get(variant.id ?? '') ?? variant.sku,
    })) };
    if (verifiedCount !== variants.length || handoffSnapshotDigest(originalShape, handoff.priceReview) !== handoff.productSnapshotDigest ||
        !isDeepStrictEqual(source, await verifySkuSource(evidence, assignment)) ||
        !isDeepStrictEqual(observedProtection, protection(evidence, initial, clock, mode, 0))) {
      throw new WorkerError('AUTOMATIC_SKU_READBACK_HELD', 'The independently read product, SKUs, or SKU handoff evidence changed.');
    }
    store.updateMockupifyJournal(current, { event: 'automatic_sku_readback', at: clock(), status: 'AWAITING_HEXTOM', verifiedCount });
    return { status: 'AWAITING_HEXTOM', verifiedCount };
  } catch (error) {
    const issue = error instanceof WorkerError ? error.code : 'AUTOMATIC_SKU_IO_ERROR';
    const latest = store.getMockupifyJournal(id);
    const status = sent ? 'RECONCILIATION_REQUIRED' : 'HELD_FOR_REVIEW';
    if (latest.revision === current.revision) {
      store.updateMockupifyJournal(current, { event: 'automatic_sku_held', at: clock(), status, issue });
    }
    return { status, issue };
  }
}

// A lost response is reconciled by exact readback under the claim's original safety mode.
export async function reconcileAutomaticSku(store: Store, initial: MockupifyJournal,
  evidence: Omit<AutomaticEvidence, 'readPolicy'>, clock = Date.now) {
  const id = initial.plan.correlation.correlationId;
  const handoff = initial.skuHandoff;
  const claim = initial.automaticSkuClaim;
  if (!handoff || !claim || evidence.shopId !== handoff.assignment.shopId ||
      initial.publicationObserved || !store.hasVerifiedMockupifyDurability()) {
    throw new WorkerError('AUTOMATIC_SKU_RECONCILIATION_REQUIRED', 'Use the authoritative journal and exact unpublished handoff.');
  }
  const { assignment, variants } = handoff;
  const record = store.inspectMockupifyJournal(id);
  if (record.journal.revision !== initial.revision) {
    throw new WorkerError('AUTOMATIC_SKU_RECONCILIATION_REQUIRED', 'Refresh the exact journal before reconciliation.');
  }
  const proof = verifiedExport(assignment, record, mockupifyCorrelation(assignment.spreadsheetId, assignment.productSku));
  const request = skuBulkUpdateRequest(assignment.productId, variants);
  if (claim.requestDigest !== mockupifyDigest(request) || !proof.matchesExport(await evidence.readExport(handoff.exportId))) {
    throw new WorkerError('MOCKUPIFY_PROVENANCE_REQUIRED', 'The durable request and live export must still match the handoff.');
  }
  store.assertPostExportSkuAssignment(id, handoff);
  const verifyProtection = () => {
    const mode = claim.productionWindowDigest ? 'window' : 'hold';
    const checked = protection(evidence, initial, clock, mode, 0);
    if (mode === 'window' && checked.productionWindowDigest !== claim.productionWindowDigest) {
      throw new WorkerError('AUTOMATIC_SKU_RECONCILIATION_REQUIRED', 'The recorded production window changed.');
    }
  };
  verifyProtection();
  const source = await verifySkuSource(evidence, assignment);
  const product = await readUnpublishedSkuProduct(evidence, assignment.productId);
  const original = new Map(variants.map(variant => [variant.variantId, variant.currentSku]));
  const count = product.variants.filter(variant => variant.id && original.has(variant.id) && variant.sku === source.targetSku).length;
  const originalShape = { ...product, variants: product.variants.map(variant => ({
    ...variant, sku: original.get(variant.id ?? '') ?? variant.sku,
  })) };
  if (count !== variants.length || handoffSnapshotDigest(originalShape, handoff.priceReview) !== handoff.productSnapshotDigest ||
      !isDeepStrictEqual(source, await verifySkuSource(evidence, assignment))) {
    return { status: 'RECONCILIATION_REQUIRED', verifiedCount: count };
  }
  verifyProtection();
  store.assertPostExportSkuAssignment(id, handoff);
  if (!record.history.some(event => event && typeof event === 'object' && 'event' in event && event.event === 'automatic_sku_readback')) {
    store.updateMockupifyJournal(initial, { event: 'automatic_sku_readback', at: clock(), status: 'AWAITING_HEXTOM', verifiedCount: count,
      reconciledWithoutResend: true });
  }
  return { status: 'AWAITING_HEXTOM', verifiedCount: count };
}
