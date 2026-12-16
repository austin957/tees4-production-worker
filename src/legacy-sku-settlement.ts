import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { onlyKeys, object, requiredText } from './config.js';
import type { parseExportDetail } from './mockupify-readonly.js';
import { mockupifyDigest } from './mockupify-writer-model.js';
import { WorkerError } from './model.js';
import { readProductionRegistry } from './production-registry.js';
import { adjustTag, readStableShopifyProduct } from './shopify-readonly.js';
import type { ShopifyReadonlyClient } from './shopify-readonly.js';
import { legacySettlementShopId as shopId, legacySettlementTarget, legacyTerminalAcknowledgment } from './shopify-sku-journal.js';
import type { LegacySettlementEvent } from './shopify-sku-journal.js';
import { skuUpdateAcknowledged } from './shopify-sku-write-adapter.js';
import { Store } from './store.js';

const approvalLifetimeMs = 15 * 60_000;
type Target = NonNullable<ReturnType<typeof legacySettlementTarget>>;
type Reader = Pick<ShopifyReadonlyClient, 'verifyShop' | 'productForExport'>;
type Approval = { dispatchId: string; digest: string; by: string; source: string; approvedAt: number; expiresAt: number };

export function parseLegacySettlementApproval(value: unknown): Approval {
  const approval = object(value, 'Legacy dispatch settlement approval');
  onlyKeys(approval, ['dispatchId', 'digest', 'by', 'source', 'approvedAt', 'expiresAt'], 'Legacy dispatch settlement approval');
  const { approvedAt, expiresAt } = approval;
  if (!Number.isSafeInteger(approvedAt) || !Number.isSafeInteger(expiresAt)) {
    throw new WorkerError('LEGACY_SETTLEMENT_APPROVAL', 'Supply explicit approval and expiry times in epoch milliseconds.');
  }
  return { dispatchId: requiredText(approval.dispatchId, 'Approved dispatch ID'), digest: requiredText(approval.digest, 'Approved evidence digest'),
    by: requiredText(approval.by, 'Approving owner'), source: requiredText(approval.source, 'Owner approval reference'),
    approvedAt: approvedAt as number, expiresAt: expiresAt as number };
}

function capture(store: Store, target: Target) {
  const { plan, approvals, events } = store.shopifySkuJournal.inspect(target.planId);
  const dispatch = store.shopifySkuJournal.dispatchForProduct(shopId, target.productGid);
  const { journal, history } = store.inspectMockupifyJournal(target.correlationId);
  const binding = store.getProductBinding(plan.bindingId);
  if (!dispatch || dispatch.id !== target.dispatchId || dispatch.planId !== plan.id || plan.id !== target.planId ||
    plan.shopId !== shopId || plan.productId !== target.productGid || plan.productSku !== target.sku ||
    plan.provenance.correlationId !== target.correlationId || plan.provenance.exportId !== target.exportId ||
    binding.status !== 'approved' || binding.shopId !== shopId || binding.productId !== target.productGid ||
    binding.productSku !== target.sku || binding.artworkSku !== plan.artworkSku || binding.rowNumber !== plan.rowNumber ||
    journal.plan.review.shop.id !== shopId || journal.plan.correlation.productSku !== target.sku ||
    journal.exportId !== target.exportId || !journal.exportTerminal || journal.claims.start_export?.state !== 'acknowledged' ||
    journal.batchId !== plan.provenance.batchId || journal.designId !== plan.provenance.designId ||
    journal.observedProductGids.length !== 1 || journal.observedProductGids[0] !== target.productGid ||
    (journal.shopifyProductGid !== null && journal.shopifyProductGid !== target.productGid)) {
    throw new WorkerError('LEGACY_SETTLEMENT_IDENTITY', 'The original plan, dispatch, binding, and terminal export must all identify the admitted product.');
  }
  const archived = history.some(event => {
    const observation = event as { event?: string; detail?: ReturnType<typeof parseExportDetail> } | null;
    const detail = observation?.detail;
    const entry = detail?.products?.[0];
    return observation?.event === 'mockupify_export_read' && detail?.id === target.exportId && detail.status === 'finished' &&
      detail.batch?.id === plan.provenance.batchId && detail.products.length === 1 && entry?.status === 'created' &&
      entry.design.id === plan.provenance.designId && entry.shopifyProductGid === target.productGid;
  });
  const claims = events.filter(event => event.event === 'claimed').filter(event => event.dispatchId === dispatch.id);
  const acknowledgments = events.filter(event => event.event === 'shopify_response').filter(event => event.dispatchId === dispatch.id);
  const readbacks = events.filter(event => event.event === 'readback').filter(event => event.dispatchId === dispatch.id);
  const receipts = events.filter(event => event.event === legacyTerminalAcknowledgment);
  const claim = claims[0];
  const acknowledgment = acknowledgments[0];
  const readback = readbacks[0];
  const approved = approvals.find(approval => approval.sequence === dispatch.approvalSequence);
  const baseSkus = new Map(readback?.variants.map(variant => [variant.variantId, variant]));
  if (!archived || plan.variants.length !== target.count || !plan.hextomShapeDigest || !approved?.forLive ||
    claims.length !== 1 || !claim?.live || claim.live.hextomPause.shopId !== shopId ||
    claim.live.hextomPause.productId !== target.productGid || claim.approvalSequence !== dispatch.approvalSequence ||
    dispatch.claimedAt !== claim.at || claim.at < approved.approvedAt || claim.at >= approved.expiresAt ||
    acknowledgments.length !== 1 || !acknowledgment || acknowledgment.at < claim.at || !skuUpdateAcknowledged(plan, acknowledgment.response) ||
    readbacks.length !== 1 || !readback || readback.at < acknowledgment.at || readback.status !== 'AWAITING_HEXTOM' ||
    !readback.hextomPauseVerified || readback.variants.length !== target.count || baseSkus.size !== target.count ||
    !plan.variants.every(variant => baseSkus.get(variant.variantId)?.status === 'AT_TARGET' &&
      baseSkus.get(variant.variantId)?.observedSku === variant.targetSku) ||
    events.some(event => 'dispatchId' in event && (event.dispatchId !== dispatch.id ||
      ['dispatch_error', 'readback_error', 'cancelled_before_send'].includes(event.event))) || receipts.length > 1 ||
    (receipts[0] && (receipts[0].productGid !== target.productGid || receipts[0].exportId !== target.exportId))) {
    throw new WorkerError('LEGACY_SETTLEMENT_HISTORY', 'Require one unambiguous live claim, full Shopify acknowledgment, and verified base-SKU readback.');
  }
  return { plan, binding, receipt: receipts[0], durableHashes: {
    dispatch: mockupifyDigest(dispatch), skuJournal: mockupifyDigest({ plan, approvals, events: events.filter(event => event.event !== legacyTerminalAcknowledgment) }),
    binding: mockupifyDigest(binding), exportJournal: mockupifyDigest(journal), exportHistory: mockupifyDigest(history),
  } };
}

async function observe(store: Store, target: Target, reader: Reader) {
  const { plan, receipt, durableHashes } = capture(store, target);
  const domain = store.inspectMockupifyJournal(target.correlationId).journal.plan.review.shop.domain;
  const verifyShop = async () => {
    const shop = await reader.verifyShop();
    if (shop.id !== shopId || shop.domain !== domain) throw new WorkerError('SHOPIFY_SHOP_MISMATCH', 'Use the verified original Shopify shop.');
  };
  await verifyShop();
  const product = await readStableShopifyProduct({ product: id => reader.productForExport(id) }, target.productGid);
  await verifyShop();
  if (!product || product.id !== target.productGid || product.status !== 'ACTIVE' || product.tags.includes(adjustTag) ||
    typeof product.hasSalesChannelPublication !== 'boolean' || product.options.length !== 2 ||
    !product.options.some(option => option.name === 'Color' && option.position === 1) ||
    !product.options.some(option => option.name === 'Size' && option.position === 2) || product.variants.length !== target.count) {
    throw new WorkerError('LEGACY_SETTLEMENT_SHOPIFY', 'Require a stable, complete Shopify product snapshot with exact option positions and final SKUs.');
  }
  const observed = new Map(product.variants.map(variant => [variant.id, variant]));
  const variants = plan.variants.map(({ variantId, color, size }) => ({ variantId, color, size, sku: `${target.sku}-${color}-${size}` }));
  if (observed.size !== target.count || new Set(variants.map(variant => variant.variantId)).size !== target.count ||
    new Set(variants.map(variant => variant.sku)).size !== target.count || variants.some(({ variantId, color, size, sku }) => {
      const actual = observed.get(variantId);
      return !/^gid:\/\/shopify\/ProductVariant\/[1-9][0-9]*$/u.test(variantId) || !color || !size || !actual || actual.sku !== sku ||
        actual.selectedOptions.length !== 2 || !actual.selectedOptions.some(option => option.name === 'Color' && option.value === color) ||
        !actual.selectedOptions.some(option => option.name === 'Size' && option.value === size);
    })) throw new WorkerError('LEGACY_SETTLEMENT_VARIANTS', 'A live variant ID, option pair, or exact final SKU differs from the approved plan.');
  const shopifyDigest = mockupifyDigest(product);
  const digest = mockupifyDigest({ target, durableHashes, shopifyDigest });
  const current = capture(store, target);
  if (mockupifyDigest(current.durableHashes) !== mockupifyDigest(durableHashes) ||
    mockupifyDigest(current.receipt ?? null) !== mockupifyDigest(receipt ?? null)) {
    throw new WorkerError('LEGACY_SETTLEMENT_STALE', 'Durable evidence changed during Shopify readback.');
  }
  return { digest, shopifyDigest, durableHashes, variants, published: product.hasSalesChannelPublication || product.publishedAt !== null, receipt };
}

export async function settleLegacySkuDispatch(store: Store, dispatchId: string, reader: Reader,
  execution?: { approval: Approval; backupPath: string }, clock = Date.now) {
  const target = legacySettlementTarget(dispatchId);
  if (!target) throw new WorkerError('LEGACY_SETTLEMENT_SCOPE', 'Only the three reviewed legacy dispatch IDs are admitted.');
  const observation = await observe(store, target, reader);
  const report = { ...target, ...observation, productCompletionRecorded: false, externalWritesAuthorized: false };
  if (observation.receipt || !execution) return { ...report, status: observation.receipt ? 'already_acknowledged' : 'preview' };

  const { approval, backupPath } = execution;
  const assertOwnerApproval = () => {
    const now = clock();
    if (approval.dispatchId !== target.dispatchId || approval.digest !== observation.digest ||
      now < approval.approvedAt || now >= approval.expiresAt || approval.expiresAt - approval.approvedAt > approvalLifetimeMs) {
      throw new WorkerError('LEGACY_SETTLEMENT_APPROVAL', 'Fresh owner approval must match the exact dispatch and evidence digest.');
    }
  };
  assertOwnerApproval();
  if (!isAbsolute(backupPath)) throw new WorkerError('LEGACY_SETTLEMENT_BACKUP', 'Supply a new absolute SQLite backup file path.');
  const assertIdle = () => {
    if (!store.hasVerifiedMockupifyDurability() || store.productionPipeline.status().running) {
      throw new WorkerError('LEGACY_SETTLEMENT_DURABILITY', 'Require current database durability and an idle production dispatcher.');
    }
  };
  assertIdle();
  await store.backupTo(backupPath);
  const backup = new Store(backupPath, { existing: true, readOnly: true });
  try {
    const url = pathToFileURL(backupPath);
    url.searchParams.set('mode', 'ro');
    using database = new DatabaseSync(url, { readOnly: true });
    const integrity = database.prepare('PRAGMA quick_check').all();
    if (integrity.length !== 1 || integrity[0]?.quick_check !== 'ok' ||
      mockupifyDigest(capture(backup, target).durableHashes) !== mockupifyDigest(observation.durableHashes)) {
      throw new WorkerError('LEGACY_SETTLEMENT_BACKUP', 'The SQLite backup does not preserve the reviewed durable records.');
    }
  } finally { backup.close(); }
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(backupPath)) hash.update(bytes);
  const backupSha256 = hash.digest('hex');
  const current = await observe(store, target, reader);
  if (current.digest !== observation.digest) throw new WorkerError('LEGACY_SETTLEMENT_STALE', 'Evidence changed after backup.');
  if (current.receipt) return { ...report, receipt: current.receipt, status: 'already_acknowledged' };
  const receipt: LegacySettlementEvent = {
    event: legacyTerminalAcknowledgment, at: clock(), dispatchId, productGid: target.productGid, exportId: target.exportId,
    evidenceDigest: observation.digest, shopifyDigest: observation.shopifyDigest, durableHashes: observation.durableHashes,
    backupSha256, by: approval.by, source: approval.source, approvedAt: approval.approvedAt, expiresAt: approval.expiresAt,
  };
  store.shopifySkuJournal.acknowledgeLegacyDispatch(target.planId, receipt, () => {
    assertOwnerApproval();
    assertIdle();
    const final = capture(store, target);
    if (final.receipt || mockupifyDigest(final.durableHashes) !== mockupifyDigest(observation.durableHashes)) {
      throw new WorkerError('LEGACY_SETTLEMENT_STALE', 'The reviewed journal changed before acknowledgement.');
    }
  });
  return { ...report, status: 'acknowledged', receipt, backupPath, backupSha256 };
}

export function legacySkuSettlementStatus(store: Store, databasePath: string) {
  const { dispatches, exports } = readProductionRegistry(databasePath, shopId);
  const unresolvedDispatches = dispatches.filter(dispatch => !dispatch.settled && !dispatch.terminalAcknowledged);
  const unresolvedExports = exports.flatMap(({ journal }) => {
    const unsettled = Object.entries(journal.claims).filter(([, claim]) => !['acknowledged', 'recovered'].includes(claim.state))
      .map(([operation, claim]) => ({ operation, state: claim.state as string }));
    if ((journal.claims.start_export || journal.exportId !== null) && !journal.exportTerminal) {
      unsettled.push({ operation: 'start_export', state: 'nonterminal' });
    }
    if (journal.directFinalization && !journal.directFinalization.verifiedAt) {
      unsettled.push({ operation: 'direct_sku_finalization', state: 'unverified' });
    }
    if (journal.automaticSkuClaim) {
      const { history } = store.inspectMockupifyJournal(journal.plan.correlation.correlationId);
      const verified = history.some(event => {
        const item = event as { event?: string; at?: number; status?: string; verifiedCount?: number } | null;
        return item?.event === 'automatic_sku_readback' && item.status === 'AWAITING_HEXTOM' &&
          (item.at ?? 0) >= journal.automaticSkuClaim!.at && (item.verifiedCount ?? 0) > 0 &&
          item.verifiedCount === journal.skuHandoff?.variants.length;
      });
      if (!verified) unsettled.push({ operation: 'automatic_sku', state: 'unverified' });
    }
    return unsettled.length ? [{ productSku: journal.plan.correlation.productSku, exportId: journal.exportId, unsettled }] : [];
  });
  const { running, paused } = store.productionPipeline.status();
  const durabilityAdmitted = store.hasVerifiedMockupifyDurability();
  return { registryGatePassed: durabilityAdmitted && !running && !paused && !unresolvedDispatches.length && !unresolvedExports.length,
    durabilityAdmitted, running, paused, dispatches, unresolvedDispatches, unresolvedExports };
}
