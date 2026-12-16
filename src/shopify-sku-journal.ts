import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { WorkerError } from './model.js';
import type { SkuReplacementPlan } from './shopify-sku-execution.js';
import type { VerifiedHextomPause } from './shopify-sku-hextom.js';
import type { SkuBulkResponse } from './shopify-sku-write-adapter.js';
import { shopifySkuSchema } from './store-schema.js';

type Approval = { by: string; source: string; approvedAt: number; expiresAt: number; forLive?: true };
export type Dispatch = { id: string; planId: string; approvalSequence: number; claimedAt: number };
export type LiveDispatchEvidence = { installationId: string; hextomPause: VerifiedHextomPause };
type VariantResult = {
  variantId: string;
  observedSku: string | null;
  status: 'AT_TARGET' | 'AT_ORIGINAL' | 'UNEXPECTED' | 'MISSING' | 'DUPLICATE';
};

// This acknowledges a completed external dispatch. It is deliberately not a
// product completion or a replacement for an existing readback.
export const legacyTerminalAcknowledgment = 'legacy_dispatch_terminal_acknowledged';
export const legacySettlementShopId = 'gid://shopify/Shop/76973965603';
const legacySettlementTargets = [
  { dispatchId: 'f4c69e96-934e-4e4e-a5af-ef199123bb1e', planId: '0be6b60eb3b91a617a1d5a5488db945fb01e32bb4e59bc7f3fc27a3188281bd3',
    correlationId: 'ef9c9c4c0562372b853f1f34d3efcc1026899ca0e4c8cd48b9745a7b485b2fc4',
    exportId: 20220, sku: '7941046079-320', productGid: 'gid://shopify/Product/10521617400099', count: 9 },
  { dispatchId: '48abbddd-6160-42e6-8adc-c2cb7869dd6b', planId: '6953c1fad2d74dac777f9bfca59495db08279ab4044f12487d116cd5c12ff518',
    correlationId: 'ced0c5fb5cf84e39f7ac7c0fd503ac12a84c47aafcdbb7f14d377d9a8be6b47a',
    exportId: 20216, sku: '7216454957-320', productGid: 'gid://shopify/Product/10504471642403', count: 18 },
  { dispatchId: '44639b35-a225-4ae6-bc61-b55c3231ae7c', planId: 'f2d91a7565d18e1e25c3a3d9d919a8e96d1e1d065afd74789c5dcb8c7504cb45',
    correlationId: '2bc2130b15f534bdaa8f7bbc78399bb3e67614657772e01f6637d3aebcb67f86',
    exportId: 20212, sku: '7392638536-202', productGid: 'gid://shopify/Product/10484926873891', count: 140 },
] as const;

export function legacySettlementTarget(dispatchId: string) {
  return legacySettlementTargets.find(target => target.dispatchId === dispatchId);
}

export type LegacySettlementEvent = {
  event: typeof legacyTerminalAcknowledgment;
  at: number;
  dispatchId: string;
  productGid: string;
  exportId: number;
  evidenceDigest: string;
  shopifyDigest: string;
  durableHashes: Record<'dispatch' | 'skuJournal' | 'binding' | 'exportJournal' | 'exportHistory', string>;
  backupSha256: string;
  by: string;
  source: string;
  approvedAt: number;
  expiresAt: number;
};

type JournalEvent =
  | { event: 'approved'; at: number; approvalSequence: number }
  | { event: 'blocked'; at: number; code: string }
  | { event: 'claimed'; at: number; dispatchId: string; approvalSequence: number; live?: LiveDispatchEvidence }
  | { event: 'cancelled_before_send'; at: number; dispatchId: string; code: string }
  | { event: 'shopify_response'; at: number; dispatchId: string; response: SkuBulkResponse }
  | { event: 'dispatch_error' | 'readback_error'; at: number; dispatchId: string; code: string }
  | { event: 'readback'; at: number; dispatchId: string; status: string; variants: VariantResult[]; hextomPauseVerified?: boolean }
  | LegacySettlementEvent;

export class ShopifySkuJournal {
  constructor(private readonly db: DatabaseSync, private readonly transaction: <T>(run: () => T) => T) {}

  private latestApproval(planId: string) {
    const row = this.db.prepare(
      'SELECT sequence, body FROM shopify_sku_approvals WHERE plan_id = ? ORDER BY sequence DESC LIMIT 1',
    ).get(planId);
    if (!row) throw new WorkerError('SKU_EXECUTION_APPROVAL_REQUIRED', 'A separate SKU execution approval is required.');
    return { sequence: Number(row.sequence), ...JSON.parse(row.body as string) as Approval };
  }

  approve(plan: SkuReplacementPlan, approval: Approval, assertEvidence: () => void) {
    return this.transaction(() => {
      assertEvidence();
      this.db.exec(shopifySkuSchema);
      this.assertNoDispatch(plan);
      const body = JSON.stringify(plan);
      this.db.prepare(`
        INSERT INTO shopify_sku_plans SELECT ?, ?, ?
        WHERE NOT EXISTS (SELECT 1 FROM shopify_sku_plans WHERE id = ?)
      `).run(plan.id, plan.bindingId, body, plan.id);
      if (JSON.stringify(this.getPlan(plan.id)) !== body) {
        throw new WorkerError('SKU_EXECUTION_PLAN_CHANGED', 'The stored plan differs from the reviewed plan.');
      }
      const { lastInsertRowid } = this.db.prepare('INSERT INTO shopify_sku_approvals(plan_id, body) VALUES (?, ?)')
        .run(plan.id, JSON.stringify(approval));
      const approvalSequence = Number(lastInsertRowid);
      this.append(plan.id, { event: 'approved', at: approval.approvedAt, approvalSequence });
      return { planId: plan.id, approvalSequence, ...approval };
    });
  }

  getPlan(planId: string): SkuReplacementPlan {
    const initialized = this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'shopify_sku_plans'").get();
    const row = initialized && this.db.prepare('SELECT body FROM shopify_sku_plans WHERE id = ?').get(planId);
    if (!row) throw new WorkerError('SKU_EXECUTION_APPROVAL_REQUIRED', 'No separately approved plan matches that ID.');
    return JSON.parse(row.body as string) as SkuReplacementPlan;
  }

  assertApproval(planId: string, sequence: number, now: number, forLive = false): void {
    const approval = this.latestApproval(planId);
    if ((approval.forLive === true) !== forLive) {
      throw new WorkerError('SKU_EXECUTION_APPROVAL_MODE', 'A separate SKU approval for this execution mode is required.');
    }
    if (approval.sequence !== sequence || now < approval.approvedAt || now >= approval.expiresAt) {
      throw new WorkerError('SKU_EXECUTION_APPROVAL_CHANGED', 'SKU execution approval has expired or changed.');
    }
  }

  assertNoDispatch(plan: SkuReplacementPlan): void {
    if (this.hasProductDispatch(plan.shopId, plan.productId)) {
      throw new WorkerError('SKU_EXECUTION_ALREADY_CLAIMED', 'A dispatch already exists for this Shopify product. Use read-only reconciliation.');
    }
  }

  dispatchForProduct(shopId: string, productId: string) {
    if (!this.hasProductDispatch(shopId, productId)) return undefined;
    const row = this.db.prepare(`SELECT id, plan_id, approval_sequence, claimed_at FROM shopify_sku_dispatches
      WHERE shop_id = ? AND product_id = ? AND cancelled_before_send = 0`).get(shopId, productId);
    return row && { id: row.id as string, planId: row.plan_id as string, approvalSequence: Number(row.approval_sequence),
      claimedAt: Number(row.claimed_at) };
  }

  hasProductDispatch(shopId: string, productId: string): boolean {
    if (!this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'shopify_sku_dispatches'").get()) return false;
    return !!this.db.prepare(`
      SELECT id FROM shopify_sku_dispatches WHERE shop_id = ? AND product_id = ? AND cancelled_before_send = 0
    `).get(shopId, productId);
  }

  claim(plan: SkuReplacementPlan, sequence: number, now: number, assertEvidence: () => void, live?: LiveDispatchEvidence): Dispatch {
    return this.transaction(() => {
      this.assertNoDispatch(plan);
      assertEvidence();
      this.assertApproval(plan.id, sequence, now, live !== undefined);
      const id = randomUUID();
      this.db.prepare(`
        INSERT INTO shopify_sku_dispatches (id, plan_id, approval_sequence, shop_id, product_id, claimed_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(id, plan.id, sequence, plan.shopId, plan.productId, now);
      this.append(plan.id, { event: 'claimed', at: now, dispatchId: id, approvalSequence: sequence, ...(live ? { live } : {}) });
      return { id, planId: plan.id, approvalSequence: sequence, claimedAt: now };
    });
  }

  cancelBeforeSend(dispatch: Dispatch, now: number, code: string): void {
    this.transaction(() => {
      this.db.prepare('UPDATE shopify_sku_dispatches SET cancelled_before_send = 1 WHERE id = ?').run(dispatch.id);
      this.append(dispatch.planId, { event: 'cancelled_before_send', at: now, dispatchId: dispatch.id, code });
    });
  }

  dispatchFor(planId: string): Dispatch {
    const row = this.db.prepare(`
      SELECT id, approval_sequence, claimed_at FROM shopify_sku_dispatches WHERE plan_id = ? AND cancelled_before_send = 0
    `).get(planId);
    if (!row) throw new WorkerError('SKU_EXECUTION_NOT_DISPATCHED', 'No SKU dispatch exists for this plan.');
    return { id: row.id as string, planId, approvalSequence: Number(row.approval_sequence), claimedAt: Number(row.claimed_at) };
  }

  append(planId: string, event: JournalEvent): void {
    this.db.prepare('INSERT INTO shopify_sku_events(plan_id, body) VALUES (?, ?)').run(planId, JSON.stringify(event));
  }

  acknowledgeLegacyDispatch(planId: string, event: LegacySettlementEvent, assertCurrent: () => void): void {
    const target = legacySettlementTarget(event.dispatchId);
    if (!target || target.planId !== planId || target.productGid !== event.productGid || target.exportId !== event.exportId) {
      throw new WorkerError('LEGACY_SETTLEMENT_SCOPE', 'The receipt does not match a reviewed legacy dispatch.');
    }
    this.transaction(() => {
      assertCurrent();
      if (this.inspect(planId).events.some(prior => prior.event === legacyTerminalAcknowledgment)) {
        throw new WorkerError('LEGACY_SETTLEMENT_ALREADY_ACKNOWLEDGED', 'The legacy dispatch already has a terminal receipt.');
      }
      this.append(planId, event);
    });
  }

  inspect(planId: string) {
    const plan = this.getPlan(planId);
    const approvals = this.db.prepare('SELECT sequence, body FROM shopify_sku_approvals WHERE plan_id = ? ORDER BY sequence')
      .all(planId).map(row => ({ sequence: Number(row.sequence), ...JSON.parse(row.body as string) as Approval }));
    const events = this.db.prepare('SELECT body FROM shopify_sku_events WHERE plan_id = ? ORDER BY sequence')
      .all(planId).map(row => JSON.parse(row.body as string) as JournalEvent);
    return { plan, approvals, events };
  }
}
