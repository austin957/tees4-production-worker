import type { DatabaseSync } from 'node:sqlite';
import { WorkerError } from './model.js';
import type { PostHextomRecoveryPlan } from './shopify-post-hextom-recovery.js';
import type { ProductRead } from './shopify-readonly.js';
import type { ShopifyRecoveryPause } from './shopify-sku-hextom.js';
import type { SkuBulkResponse } from './shopify-sku-write-adapter.js';
import { shopifyRecoverySchema, shopifySkuSchema } from './store-schema.js';

export type RecoveryApproval = {
  plan: PostHextomRecoveryPlan;
  snapshot: ProductRead;
  installationId: string;
  by: string;
  evidence: string;
  approvedAt: number;
  expiresAt: number;
};
type RecoveryClaim = {
  operationId: string;
  planDigest: string;
  approvalSequence: number;
  installationId: string;
  claimedAt: number;
  requestDigest: string;
  hextomPause: ShopifyRecoveryPause;
};
export type RecoveryEvent =
  | { event: 'shopify_response'; at: number; response: SkuBulkResponse }
  | { event: 'held'; at: number; phase: 'before_send' | 'mutation' | 'readback'; code: string }
  | { event: 'verified_complete'; at: number; snapshot: ProductRead };

export class ShopifyRecoveryJournal {
  constructor(private readonly db: DatabaseSync, private readonly transaction: <T>(run: () => T) => T) {}

  private initialized(): boolean {
    return this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'shopify_recovery_dispatches'").get() !== undefined;
  }

  inspect(operationId: string) {
    if (!this.initialized()) return { approvals: [], claim: null, events: [] };
    const approvals = this.db.prepare(
      'SELECT sequence, body FROM shopify_recovery_approvals WHERE operation_id = ? ORDER BY sequence',
    ).all(operationId).map(row => ({ sequence: Number(row.sequence), ...JSON.parse(row.body as string) as RecoveryApproval }));
    const dispatch = this.db.prepare('SELECT body FROM shopify_recovery_dispatches WHERE operation_id = ?').get(operationId);
    const claim = dispatch ? JSON.parse(dispatch.body as string) as RecoveryClaim : null;
    const events = this.db.prepare('SELECT body FROM shopify_recovery_events WHERE operation_id = ? ORDER BY sequence')
      .all(operationId).map(row => JSON.parse(row.body as string) as RecoveryEvent);
    return { approvals, claim, events };
  }

  assertUnclaimed(plan: PostHextomRecoveryPlan) {
    if (this.initialized() && this.db.prepare(
      'SELECT 1 FROM shopify_recovery_dispatches WHERE operation_id = ? OR (shop_id = ? AND product_id = ?)',
    ).get(plan.operationId, plan.shopId, plan.productId)) {
      throw new WorkerError('SKU_RECOVERY_ALREADY_CLAIMED', 'A recovery claim already exists. Use read-only reconciliation.');
    }
  }

  private assertOriginalDispatchSettled(plan: PostHextomRecoveryPlan) {
    const unresolved = this.db.prepare(`
      SELECT 1 FROM shopify_sku_dispatches AS d
      WHERE d.shop_id = ? AND d.product_id = ? AND d.cancelled_before_send = 0
        AND NOT EXISTS (
          SELECT 1 FROM shopify_sku_events e WHERE e.plan_id = d.plan_id
            AND json_extract(e.body, '$.dispatchId') = d.id
            AND json_extract(e.body, '$.event') = 'readback'
            AND json_extract(e.body, '$.status') IN ('VERIFIED_COMPLETE', 'VERIFIED_REJECTED')
        )
    `).get(plan.shopId, plan.productId);
    if (unresolved) {
      throw new WorkerError('SKU_RECOVERY_ORIGINAL_DISPATCH_UNRESOLVED', 'Resolve the original SKU dispatch before claiming recovery.');
    }
  }

  approve(approval: RecoveryApproval, assertBinding: () => void) {
    return this.transaction(() => {
      this.db.exec(shopifySkuSchema + shopifyRecoverySchema);
      this.assertUnclaimed(approval.plan);
      assertBinding();
      const { lastInsertRowid } = this.db.prepare('INSERT INTO shopify_recovery_approvals(operation_id, body) VALUES (?, ?)')
        .run(approval.plan.operationId, JSON.stringify(approval));
      return { sequence: Number(lastInsertRowid), ...approval };
    });
  }

  requireApproval(operationId: string, planDigest: string, sequence: number, now: number) {
    const approval = this.inspect(operationId).approvals.at(-1);
    if (!approval || approval.sequence !== sequence || approval.plan.digest !== planDigest ||
      approval.plan.operationId !== operationId || now < approval.approvedAt || now >= approval.expiresAt) {
      throw new WorkerError('SKU_RECOVERY_APPROVAL_REQUIRED', 'The latest separate owner approval for this exact plan must be current.');
    }
    return approval;
  }

  claim(plan: PostHextomRecoveryPlan, claim: RecoveryClaim, assertPreflight: () => void): void {
    this.transaction(() => {
      this.assertUnclaimed(plan);
      this.assertOriginalDispatchSettled(plan);
      this.requireApproval(plan.operationId, claim.planDigest, claim.approvalSequence, claim.claimedAt);
      assertPreflight();
      this.db.prepare(`
        INSERT INTO shopify_recovery_dispatches(operation_id, shop_id, product_id, approval_sequence, body) VALUES (?, ?, ?, ?, ?)
      `).run(plan.operationId, plan.shopId, plan.productId, claim.approvalSequence, JSON.stringify(claim));
    });
  }

  append(operationId: string, event: RecoveryEvent): void {
    this.db.prepare('INSERT INTO shopify_recovery_events(operation_id, body) VALUES (?, ?)')
      .run(operationId, JSON.stringify(event));
  }
}
