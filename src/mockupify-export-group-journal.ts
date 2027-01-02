import { verifyPreparation } from './mockupify-preparation-worker.js';
import { checkSchema } from './mockupify-durability.js';
import { exportGroupSchema } from './mockupify-group-schema.js';
export { exportGroupSchema } from './mockupify-group-schema.js';
import { groupInventory, sealUploadRejection } from './export-group-inventory.mjs';
import { originalFromPlan } from './production-admission-artwork.js';
import type { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { WorkerError } from './model.js';
import { masterInput } from './sheets.js';
import { mockupifyCorrelation, readApprovedMockupifyConfig } from './mockupify-preparation.js';
import { mockupifyDigest } from './mockupify-writer-model.js';
import { assertStandingAdmissionPlan, standingTultexStyles } from './production-admission-policy.js';
import type { MockupifyClaim, MockupifyJournal, MockupifyOperation, SupervisedMockupifyPlan } from './mockupify-writer-model.js';

import type { AdmissionPolicy } from './production-admission-policy.js';
import { quarantine6240, reserved6240, verified6240, permits6240 } from './quarantine-6240.mjs';

export interface ExportGroup {
  id: string;
  digest: string;
  batchName: string;
  designReference: string;
  batchId: number | null;
  designId: number | null;
  exportId: number | null;
  claims: Partial<Record<MockupifyOperation, MockupifyClaim>>;
  terminal: boolean;
  revision: number;
}

export interface GroupChild {
  maintenance?: import('./group-maintenance.js').MaintenanceCheckpoint;
  groupId: string;
  templateId: number;
  journal: MockupifyJournal;
  issue: string | null;
  finishedArtwork?: { driveFileId: string; productionSha256: string; preparationDigest: string };
  tagClaimedAt?: number;
  skuDispatchAt?: number;
}

function fail(code: string, message: string): never { throw new WorkerError(code, message); }

// Explicit provisioning only, never run on Store open. DDL is additive so old
// binaries retain all conflict triggers. Never drop tables on rollback.
export function provisionExportGroups(db: DatabaseSync) {
  db.exec('BEGIN IMMEDIATE');
  try {
    checkSchema(db);
    const control = db.prepare('SELECT token, paused FROM production_pipeline_control WHERE id=1').get();
    if (!control || control.token !== null || control.paused !== 0 || db.prepare('PRAGMA foreign_key_check').get()) {
      fail('EXPORT_GROUP_MIGRATION_BUSY', 'Require an idle checked Worker database.');
    }
    if (!groupInventory(db)) db.exec(exportGroupSchema());
    checkSchema(db);
    const result = groupInventory(db);
    if (!result || result.pending) fail('EXPORT_GROUP_CAPACITY', 'Reconcile the existing group first.');
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function exportGroupDigest(plans: readonly SupervisedMockupifyPlan[]) {
  return mockupifyDigest([...plans].sort((a, b) => a.correlation.productSku.localeCompare(b.correlation.productSku)));
}

export function exportGroupIdentity(plans: readonly SupervisedMockupifyPlan[]) {
  const first = plans[0]!;
  return mockupifyDigest(['export-group-v1', first.review.shop.id, first.source.artworkSku, exportGroupDigest(plans)]);
}

const historicalPins = new Map([
  [20208, ['1f63e5bd0713fad62ce4454e56475bd2984918cc911ecea1e6ef8c849f35acf3', '89a33a7f7b388601ba53abb3b76f11394e08e63cd16f9a06b1c2288e43275a89']],
  [20212, ['49ce668d39d405f3af154d8348948d73dece9dc31243553d266ffd77ef603c31', '2d90357dc9d484b0dd9f0f1b7037067ad690c1442b3a17a39df0987f75e8ecfb']],
  [20216, ['fc5e6ae7ed2663987950b255c22e521d28e3ee93f151923f61a397fc56c247db', 'b18c5488d02caec5aebf5817ece87f8145613925de15fd659fbd2a1c2426bc2b']],
]);

export function conflictingSingleExport(db: DatabaseSync, shop: string, skip: string | null, historical: readonly string[]) {
  const conflicts = db.prepare(`SELECT correlation_id,product_sku,batch_id,design_id,export_id,body FROM mockupify_writer_journal j WHERE correlation_id IS NOT ? AND
    (EXISTS (SELECT 1 FROM json_each(j.body,'$.claims') c WHERE json_extract(c.value,'$.state') IS NULL OR
      json_extract(c.value,'$.state') NOT IN ('acknowledged','recovered')) OR
      ((export_id IS NOT NULL OR json_type(body,'$.claims.start_export') IS NOT NULL) AND
        (json_extract(body,'$.exportTerminal') IS NOT 1 OR json_extract(body,'$.trackedCompletion.completedAt') IS NULL)))`).all(skip);
  return conflicts.some(row => {
    const id = String(row.correlation_id);
    if (!historical.includes(id)) return true;
    const journal = JSON.parse(String(row.body)) as MockupifyJournal;
    const pair = historicalPins.get(journal.exportId ?? 0);
    if (!pair || row.export_id !== journal.exportId || row.batch_id !== journal.batchId || row.design_id !== journal.designId ||
        row.product_sku !== journal.plan.correlation.productSku || journal.plan.correlation.correlationId !== id || journal.plan.review.shop.id !== shop ||
        !journal.exportTerminal || journal.publicationObserved || journal.directFinalization || journal.automaticSkuClaim ||
        Object.values(journal.claims).some(c => c.state !== 'acknowledged') || mockupifyDigest(journal) !== pair[0]) return true;
    const history = db.prepare('SELECT body FROM mockupify_writer_events WHERE correlation_id = ? ORDER BY sequence')
      .all(id).map(e => JSON.parse(String(e.body)));
    return mockupifyDigest(history) !== pair[1];
  });
}

// Closed vocabulary. These are checkpoint procedures, never dispatch permissions.
export const recoveryProcedures = {
  ARTWORK_DESTINATION_CHECKSUM: 'verify-reserved-artwork',
  NATIVE_MAINTENANCE_HOLD: 'recheck-grant-and-maintenance',
  EXPORT_GROUP_SHOPIFY_UNSTABLE: 'require-stable-product',
  MOCKUPIFY_CONNECTION_FAILED: 'reconcile-export-detail',
} as const;

export class MockupifyExportGroupJournal {
  constructor(private readonly db: DatabaseSync, private readonly transaction: <T>(run: () => T) => T,
    private readonly reserveRequest: (at: number, exporting: boolean) => number, readonly mode: SupervisedMockupifyPlan['mode'] = 'simulate',
    private readonly verifiedHolds?: () => readonly string[]) {}

  pending() {
    const id = groupInventory(this.db)?.pending;
    return id ? this.read(String(id)) : undefined;
  }

  assertActive(id: string) {
    if (groupInventory(this.db)?.quarantined.some(q => q.id === id)) {
      fail('QUARANTINED_UNSETTLED', 'Preserve the isolated design claim and every reservation.');
    }
  }

  register(plans: readonly SupervisedMockupifyPlan[], policy: AdmissionPolicy, now: number) {
    const sorted = [...plans].sort((a, b) => a.correlation.productSku.localeCompare(b.correlation.productSku));
    const first = sorted[0];
    const digest = exportGroupDigest(sorted);
    const targets = sorted.map(p => ({ productSku: p.correlation.productSku, templateId: p.correlation.mockupifyTemplateId }));
    if (!first || sorted.length < 2 || sorted.length > 4 || !policy.continuous || !policy.creationWindow ||
        policy.expiresAt <= now || now < policy.approvedAt) {
      fail('EXPORT_GROUP_SCOPE', 'Require two to four eligible rows under the current standing policy.');
    }
    for (const plan of sorted) assertStandingAdmissionPlan(policy, plan);
    if (this.mode === 'production') {
      const pin = originalFromPlan(first);
      if (!/^[a-f0-9]{64}$/.test(pin.sha256) || sorted.some(p => !isDeepStrictEqual(originalFromPlan(p), pin))) {
        fail('EXPORT_GROUP_INCOMPATIBLE', 'Require the same Drive file, revision, version and checksum.');
      }
    }
    const asset = first.productionRow?.mockupAsset;
    const approvedTemplates = readApprovedMockupifyConfig().config.mappings;
    const colorIds = sorted.flatMap(p => p.correlation.mockupifyColorIds);
    if (!asset || asset.status !== 'MOCKUP_ASSET_METHOD_APPROVED' || !/^[a-f0-9]{64}$/.test(asset.mockupSha256) ||
        (!asset.preparation && !/^[a-f0-9]{64}$/.test(asset.productionSha256 ?? '')) || !Number.isSafeInteger(asset.bytes) || asset.bytes < 1 || asset.bytes > 1_500_000 ||
        !first.source.artworkSku || !first.review.designerAttribution.trim() ||
        new Set(targets.map(t => t.productSku)).size !== sorted.length || new Set(targets.map(t => t.templateId)).size !== sorted.length ||
        new Set(sorted.map(p => p.source.sourceRow)).size !== sorted.length || !colorIds.length || colorIds.length > 500 ||
        new Set(colorIds).size !== colorIds.length || sorted.some(p => {
          const c = p.correlation;
          const row = p.source;
          const expected = p.review.product.variants;
          const receipt = p.productionRow?.mockupAsset;
          if (receipt?.preparation) verifyPreparation(p);
          const tags = [...new Set((row.tags ?? '').split(',').map(t => t.trim()).filter(t => t && t !== 'adjust'))];
          const description = row.description?.includes(p.review.designerAttribution) ? row.description :
            row.description + '\n\nDesigned by ' + p.review.designerAttribution;
          const design = p.review.design;
          return design.title !== row.title || design.description !== description || design.vendor !== row.vendor ||
            design.extra_title !== '' || design.search_tags !== tags.join(', ') || p.review.product.vendor !== row.vendor ||
            p.mode !== this.mode || reserved6240({ plan: p }) || p.review.design.extra_price !== '0.00' ||
            row.title !== first.source.title || row.description !== first.source.description ||
            row.vendor !== first.source.vendor || row.tags !== first.source.tags ||
            row.sheetArtworkName !== first.source.sheetArtworkName || !row.rawColors?.trim() ||
            p.sourceEvidence !== mockupifyDigest([masterInput, [row]]) || p.stars || p.electricianBatch || p.productionRow?.continuousCreation !== true ||
            row.artworkSku !== first.source.artworkSku ||
            c.spreadsheetId !== masterInput.spreadsheetId || c.correlationId !== mockupifyCorrelation(c.spreadsheetId, c.productSku).correlationId ||
            c.sourceRow !== row.sourceRow || row.sourceRow < 12 || c.productSku !== row.productSku || c.artworkSku !== row.artworkSku ||
            row.completion !== null ||
            !p.sourceEvidence || !standingTultexStyles.has(c.mockupifyTemplateId) ||
            !c.productSku.endsWith(`-${standingTultexStyles.get(c.mockupifyTemplateId)}`) ||
            !approvedTemplates.some(template => template.templateId === c.mockupifyTemplateId && template.garment === row.garment) ||
            !c.mockupifyColorIds.length || c.mockupifyColorIds.some(id => !Number.isSafeInteger(id) || id <= 0) ||
            !expected?.length || expected.some(v => !v.options.Color || !v.options.Size || !v.price || !/^\d+\.\d{2}$/.test(v.price)) ||
            !receipt || !receipt.variation.trim() || receipt.variation !== p.productionRow.variation ||
            !isDeepStrictEqual({ ...receipt, variation: asset.variation }, asset) || !isDeepStrictEqual(p.artwork, first.artwork) ||
            receipt?.mockupSha256 !== p.artwork.preparedSha256 || !isDeepStrictEqual(p.review.design, first.review.design) ||
            p.review.designerAttribution !== first.review.designerAttribution || !isDeepStrictEqual(p.review.shop, first.review.shop);
        })) fail('EXPORT_GROUP_INCOMPATIBLE', 'Require distinct approved templates, exact source rows, and one shared reviewed artwork and design payload.');
    const id = exportGroupIdentity(sorted);
    const group: ExportGroup = { id, digest,
      batchName: `tees4-group-${id.slice(0, 32)}`, designReference: id.slice(0, 32),
      batchId: null, designId: null, exportId: null, claims: {}, terminal: false, revision: 0 };
    return this.transaction(() => {
      if (this.db.prepare('SELECT 1 FROM mockupify_export_groups WHERE id = ?').get(id)) {
        this.assertActive(id);
        const existing = this.read(id).group;
        return existing;
      }
      this.assertCapacity(first, id);
      if (this.pending()) fail('EXPORT_GROUP_CAPACITY', 'Resume the existing group before registering another.');
      this.db.prepare('INSERT INTO mockupify_export_groups (id,revision,body) VALUES (?,0,?)').run(id, JSON.stringify(group));
      for (const plan of sorted) {
        const journal: MockupifyJournal = { plan, revision: 0, batchId: null, designId: null, exportId: null,
          exportTerminal: false, exportStatus: 'unobserved', observedProductGids: [], shopifyProductGid: null, claims: {} };
        const child: GroupChild = { groupId: id, templateId: plan.correlation.mockupifyTemplateId, journal, issue: null };
        this.db.prepare(`INSERT INTO mockupify_export_group_children
          (group_id,product_sku,source_row,template_id,revision,body) VALUES (?,?,?,?,0,?)`)
          .run(id, plan.correlation.productSku, plan.source.sourceRow, child.templateId, JSON.stringify(child));
      }
      this.event(id, null, { event: 'registered', at: now });
      return group;
    });
  }

  read(id: string): { group: ExportGroup; children: GroupChild[] } {
    const row = this.db.prepare('SELECT body FROM mockupify_export_groups WHERE id = ?').get(id);
    if (!row) return fail('EXPORT_GROUP_NOT_FOUND', 'No matching export group.');
    return { group: JSON.parse(String(row.body)) as ExportGroup, children: this.db.prepare(
      'SELECT body FROM mockupify_export_group_children WHERE group_id = ? ORDER BY product_sku').all(id)
      .map(child => JSON.parse(String(child.body)) as GroupChild) };
  }

  private assertCapacity(plan: SupervisedMockupifyPlan, groupId: string) {
    const proof = verified6240(this.db);
    const skip = permits6240(proof, plan.review.shop.id, plan.productionRow?.standingPolicyDigest)
      ? quarantine6240.correlation : null;
    // Match only the reviewed immutable journal + event pairs. The fresh registry also verifies
    // the paired Artwork dispatch proof. Never exempt a claim, incomplete export or different body.
    const historical = this.mode === 'production' ? this.verifiedHolds?.() ?? [] : [];
    const inventory = groupInventory(this.db);
    if (!inventory || inventory.quarantined.some(q => q.id === groupId || !q.artwork || q.artwork === plan.source.artworkSku) ||
        conflictingSingleExport(this.db, plan.review.shop.id, skip, historical) ||
        (inventory.pending && inventory.pending !== groupId)) {
      fail('EXPORT_GROUP_CAPACITY', 'Reconcile outstanding claims and complete every prior garment first.');
    }
  }

  claim(group: ExportGroup, claim: MockupifyClaim, guard: () => void) {
    return this.transaction(() => {
      const op = claim.request.operation;
      if (group.claims[op]) return fail('EXPORT_GROUP_ALREADY_CLAIMED', 'Reconcile the existing operation without replaying it.');
      this.assertCapacity(this.read(group.id).children[0]!.journal.plan, group.id);
      guard();
      const budgetSequence = this.reserveRequest(claim.claimedAt, op === 'start_export');
      const recorded = { ...claim, budgetSequence };
      return this.saveGroup({ ...group, claims: { ...group.claims, [op]: recorded } }, { event: 'claimed', op, at: claim.claimedAt });
    });
  }

  beginTransport(group: ExportGroup, operation: MockupifyOperation, digest: string, guard: () => void) {
    this.transaction(() => {
      const current = this.read(group.id).group;
      const claim = current.claims[operation];
      if (this.mode !== 'production' || !isDeepStrictEqual(current, group) || claim?.state !== 'dispatching' ||
          claim.requestDigest !== digest || this.db.prepare(`SELECT 1 FROM mockupify_export_group_events
            WHERE group_id=? AND json_extract(body,'$.event')='transport' AND json_extract(body,'$.operation')=?`).get(group.id, operation)) {
        fail('EXPORT_GROUP_ALREADY_CLAIMED', 'Require a fresh durable transport claim.');
      }
      guard();
      this.event(group.id, null, { event: 'transport', operation, digest });
    });
  }

  private saveGroup(group: ExportGroup, event: object) {
    this.assertActive(group.id);
    if (reserved6240(group)) fail('QUARANTINED_UNSETTLED', 'Reserved historical provider identity.');
    const next = { ...group, revision: group.revision + 1 };
    const result = this.db.prepare(`UPDATE mockupify_export_groups SET batch_id=?,design_id=?,export_id=?,revision=?,body=?
      WHERE id=? AND revision=? AND (batch_id IS NULL OR batch_id=?) AND (design_id IS NULL OR design_id=?)
      AND (export_id IS NULL OR export_id=?) AND (json_extract(body, '$.terminal')=0 OR ?=1)`)
      .run(group.batchId, group.designId, group.exportId, next.revision, JSON.stringify(next), group.id, group.revision,
        group.batchId, group.designId, group.exportId, Number(group.terminal));
    if (result.changes !== 1) fail('EXPORT_GROUP_CHANGED', 'Reload the durable group before continuing.');
    const detail = event as { event?: string; operation?: string; diagnostic?: { phase: string; status: number; timeout: boolean } };
    const local = this.mode === 'production' && detail.event === 'uncertain' && detail.operation === 'upload_design' &&
      detail.diagnostic?.phase === 'response' && !detail.diagnostic.timeout && [413, 422].includes(detail.diagnostic.status);
    this.event(group.id, null, local ? sealUploadRejection(this.db, group.id, event) : event);
    return next;
  }

  saveObserved(group: ExportGroup, children: GroupChild[], event: object, outcome?: () => void) {
    return this.transaction(() => {
      const next = this.saveGroup(group, event);
      for (const child of children) this.saveChild(child, event);
      outcome?.();
      return next;
    });
  }

  updateGroup(group: ExportGroup, event: object) {
    return this.transaction(() => this.saveGroup(group, event));
  }

  updateChild(child: GroupChild, event: object, outcome?: () => void) {
    return this.transaction(() => {
      const next = this.saveChild(child, event);
      outcome?.();
      return next;
    });
  }

  private saveChild(child: GroupChild, event: object) {
    this.assertActive(child.groupId);
    const j = child.journal;
    const prior = this.read(child.groupId).children.find(c => c.templateId === child.templateId);
    if (!prior || prior.journal.trackedCompletion?.completedAt !== undefined ||
        (prior.finishedArtwork && !isDeepStrictEqual(prior.finishedArtwork, child.finishedArtwork)) ||
        !isDeepStrictEqual(prior.journal.plan, j.plan)) fail('EXPORT_GROUP_CHILD_CHANGED', 'Preserve completed and registered assignments.');
    if (reserved6240(j)) fail('QUARANTINED_UNSETTLED', 'Reserved historical garment.');
    const sku = j.plan.correlation.productSku;
    if (j.skuHandoff) {
      const variantIds = new Set(j.skuHandoff.variants.map(variant => variant.variantId));
      const siblings = this.read(child.groupId).children.filter(member => member.templateId !== child.templateId);
      if (siblings.some(sibling => sibling.journal.skuHandoff?.variants.some(variant => variantIds.has(variant.variantId)))) {
        fail('EXPORT_GROUP_VARIANT_COLLISION', 'A Shopify variant GID is already assigned to the other garment.');
      }
    }
    const next = { ...child, journal: { ...j, revision: j.revision + 1 } };
    const result = this.db.prepare(`UPDATE mockupify_export_group_children SET shopify_gid=COALESCE(?,shopify_gid),revision=?,body=?
      WHERE group_id=? AND product_sku=? AND revision=? AND (shopify_gid IS NULL OR ? IS NULL OR shopify_gid=?)`)
      .run(j.shopifyProductGid, next.journal.revision, JSON.stringify(next), child.groupId, sku, j.revision,
        j.shopifyProductGid, j.shopifyProductGid);
    if (result.changes !== 1) fail('EXPORT_GROUP_CHILD_CHANGED', 'Reload the durable garment before continuing.');
    this.event(child.groupId, sku, event);
    return next;
  }

  private event(id: string, sku: string | null, body: object) {
    return this.db.prepare('INSERT INTO mockupify_export_group_events (group_id,product_sku,body) VALUES (?,?,?)')
      .run(id, sku, JSON.stringify(body)).lastInsertRowid;
  }

  // One extra read budget for the entire acknowledged export, including restarts.
  recheck(group: ExportGroup, sku: string | null, reason: 'export_get_reset' | 'shopify_timestamp',
    clock: () => number, guard: () => void) {
    const claim = group.claims.start_export;
    if (!group.exportId || !claim || !['acknowledged', 'recovered'].includes(claim.state)) return;
    const check = () => {
      guard();
      this.assertActive(group.id);
      const live = this.read(group.id);
      if (!isDeepStrictEqual(live.group, group) || (sku !== null && !live.children.some(c =>
          c.journal.plan.correlation.productSku === sku && !c.issue && !c.journal.trackedCompletion?.completedAt))) {
        fail('EXPORT_GROUP_SCOPE', 'Readback requires the same unfinished export.');
      }
    };
    const write = (state: 'attempt' | 'read_confirmed' | 'stopped') => this.event(group.id, sku, {
      event: 'bounded_read_v1', state, reason, at: clock(), exportId: group.exportId,
      digest: group.digest, requestDigest: claim.requestDigest,
    });
    check();
    const reserved = this.transaction(() => {
      if (this.db.prepare(`SELECT 1 FROM mockupify_export_group_events
        WHERE group_id=? AND json_extract(body,'$.event')='bounded_read_v1' LIMIT 1`).get(group.id)) return false;
      write('attempt');
      return true;
    });
    if (reserved) return { check, finish: (ok: boolean) => { check(); write(ok ? 'read_confirmed' : 'stopped'); } };
  }

  // Events are diagnostic only. A restart always re-enters the guarded reader
  // or finalizer, including after interruption between attempt and outcome.
  async reconcileKnown<T>(group: ExportGroup, sku: string | null, clock: () => number,
    guard: () => void, resume: (settle?: (verified: boolean) => void) => Promise<T>): Promise<T> {
    const claim = group.claims.start_export;
    if (!group.exportId || !claim || !['acknowledged', 'recovered'].includes(claim.state)) return resume();
    const prior = this.db.prepare(`SELECT sequence,body FROM mockupify_export_group_events
      WHERE group_id=? AND product_sku IS ? AND json_extract(body,'$.event')='production_recovery_v1'
      ORDER BY sequence DESC LIMIT 1`).get(group.id, sku);
    const last = prior && JSON.parse(String(prior.body));
    const pending = last && last.exportId === group.exportId && last.digest === group.digest &&
      last.requestDigest === claim.requestDigest && ['attempt', 'blocked', 'pending'].includes(last.state) &&
      typeof last.code === 'string' && Object.hasOwn(recoveryProcedures, last.code);
    let previous = pending ? prior?.sequence : null;
    const record = (code: keyof typeof recoveryProcedures, state: 'attempt' | 'blocked' | 'stopped' | 'verified' | 'pending' | 'held') => {
      guard();
      this.assertActive(group.id);
      previous = Number(this.event(group.id, sku, { event: 'production_recovery_v1', code, procedure: recoveryProcedures[code],
        exportId: group.exportId, digest: group.digest, requestDigest: claim.requestDigest,
        previous, state, at: clock() }));
    };
    if (pending) record(last.code, 'attempt');
    let settled = false;
    let result: T;
    try {
      result = await resume(pending ? verified => {
        record(last.code, verified ? 'verified' : 'held');
        settled = true;
      } : undefined);
    } catch (error) {
      if (error instanceof WorkerError && Object.hasOwn(recoveryProcedures, error.code)) {
        record(error.code as keyof typeof recoveryProcedures, 'blocked');
      } else if (pending) record(last.code, 'stopped');
      throw error;
    }
    if (pending && !settled) record(last.code, 'pending');
    return result;
  }
}
