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
  groupId: string;
  templateId: number;
  journal: MockupifyJournal;
  issue: string | null;
  tagClaimedAt?: number;
  skuDispatchAt?: number;
}

function fail(code: string, message: string): never { throw new WorkerError(code, message); }

const claimsSchema = `
CREATE TABLE IF NOT EXISTS mockupify_export_groups (
  id TEXT PRIMARY KEY,
  batch_id INTEGER UNIQUE,
  design_id INTEGER UNIQUE,
  export_id INTEGER UNIQUE,
  revision INTEGER NOT NULL,
  body TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS mockupify_export_group_children (
  group_id TEXT NOT NULL REFERENCES mockupify_export_groups(id),
  product_sku TEXT PRIMARY KEY,
  source_row INTEGER NOT NULL UNIQUE,
  template_id INTEGER NOT NULL,
  shopify_gid TEXT UNIQUE,
  revision INTEGER NOT NULL,
  body TEXT NOT NULL,
  UNIQUE(group_id, template_id)
) STRICT;
CREATE TABLE IF NOT EXISTS mockupify_export_group_events (
  sequence INTEGER PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES mockupify_export_groups(id),
  product_sku TEXT,
  body TEXT NOT NULL
) STRICT;
`;

const legacySkuTables = ['mockupify_writer_journal', 'mockupify_export_preparations', 'mockupify_export_reservations', 'product_bindings'];
const rowMatch = `json_extract(body, '$.plan.correlation.spreadsheetId') = '${masterInput.spreadsheetId}' AND
            json_extract(body, '$.plan.correlation.sourceRow') = NEW.source_row`;
const legacyGid = `json_extract(body, '$.shopifyProductGid') = NEW.shopify_gid OR
    EXISTS (SELECT 1 FROM json_each(body, '$.observedProductGids') WHERE value = NEW.shopify_gid)`;

function guards(): string {
  const sql: string[] = [];
  for (const event of ['INSERT', 'UPDATE']) {
    const prior = event === 'INSERT' ? '' : "AND json_type(OLD.body, '$.claims.' || c.key) IS NULL";
    sql.push(`CREATE TRIGGER IF NOT EXISTS export_group_single_dispatch_${event.toLowerCase()} BEFORE ${event} ON mockupify_writer_journal
      WHEN EXISTS (SELECT 1 FROM json_each(NEW.body, '$.claims') c WHERE 1=1 ${prior})
        AND EXISTS (SELECT 1 FROM mockupify_export_group_children
          WHERE json_extract(body, '$.journal.trackedCompletion.completedAt') IS NULL)
      BEGIN SELECT RAISE(ABORT, 'A grouped Mockupify export requires reconciliation'); END;`);
    const suffix = event.toLowerCase();
    for (const table of legacySkuTables) {
      const extra = table === 'mockupify_writer_journal' ? ` OR source_row = json_extract(NEW.body, '$.plan.correlation.sourceRow')
        OR shopify_gid = json_extract(NEW.body, '$.shopifyProductGid')
        OR shopify_gid IN (SELECT value FROM json_each(NEW.body, '$.observedProductGids'))` :
        table === 'mockupify_export_preparations' ? ` OR (NEW.spreadsheet_id = '${masterInput.spreadsheetId}'
          AND source_row = json_extract(NEW.body, '$.sourceRow'))` :
        table === 'product_bindings' ? ' OR source_row = NEW.row_number OR shopify_gid = NEW.product_id' : '';
      sql.push(`CREATE TRIGGER IF NOT EXISTS export_group_${table}_${suffix} BEFORE ${event} ON ${table}
        WHEN EXISTS (SELECT 1 FROM mockupify_export_group_children WHERE product_sku = NEW.product_sku${extra})
        BEGIN SELECT RAISE(ABORT, 'Mockupify export group owns this assignment'); END;`);
    }
    sql.push(`CREATE TRIGGER IF NOT EXISTS export_group_child_${suffix} BEFORE ${event} ON mockupify_export_group_children
      WHEN ${legacySkuTables.map(table => `EXISTS (SELECT 1 FROM ${table} WHERE product_sku = NEW.product_sku${
        table === 'mockupify_writer_journal' ? ` OR (${rowMatch}) OR (${legacyGid})` :
        table === 'mockupify_export_preparations' ? ` OR (spreadsheet_id = '${masterInput.spreadsheetId}'
          AND json_extract(body, '$.sourceRow') = NEW.source_row)` :
        table === 'product_bindings' ? ' OR row_number = NEW.source_row OR product_id = NEW.shopify_gid' : ''})`).join(' OR ')}
      BEGIN SELECT RAISE(ABORT, 'Existing production record owns this assignment'); END;`);
    for (const [table, other] of [['mockupify_writer_journal', 'mockupify_export_groups'],
      ['mockupify_export_groups', 'mockupify_writer_journal']]) {
      sql.push(`CREATE TRIGGER IF NOT EXISTS export_group_ids_${table}_${suffix} BEFORE ${event} ON ${table}
        WHEN EXISTS (SELECT 1 FROM ${other} WHERE batch_id = NEW.batch_id OR design_id = NEW.design_id OR export_id = NEW.export_id)
        BEGIN SELECT RAISE(ABORT, 'Mockupify provider identity is already reserved'); END;`);
    }
  }
  return sql.join('\n');
}

export function exportGroupSchema() {
  return claimsSchema + guards();
}

export function exportGroupDigest(plans: readonly SupervisedMockupifyPlan[]) {
  return mockupifyDigest([...plans].sort((a, b) => a.correlation.productSku.localeCompare(b.correlation.productSku)));
}

export function exportGroupIdentity(plans: readonly SupervisedMockupifyPlan[]) {
  const first = plans[0]!;
  return mockupifyDigest(['export-group-v1', first.review.shop.id, first.source.artworkSku, exportGroupDigest(plans)]);
}

export class MockupifyExportGroupJournal {
  constructor(private readonly db: DatabaseSync, private readonly transaction: <T>(run: () => T) => T,
    private readonly reserveRequest: (at: number, exporting: boolean) => number) {}

  pending() {
    const row = this.db.prepare(`SELECT group_id FROM mockupify_export_group_children
      WHERE json_extract(body, '$.journal.trackedCompletion.completedAt') IS NULL LIMIT 1`).get();
    return row ? this.read(String(row.group_id)) : undefined;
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
    const asset = first.productionRow?.mockupAsset;
    const approvedTemplates = readApprovedMockupifyConfig().config.mappings;
    const colorIds = sorted.flatMap(p => p.correlation.mockupifyColorIds);
    if (!asset || asset.status !== 'MOCKUP_ASSET_METHOD_APPROVED' || !/^[a-f0-9]{64}$/.test(asset.mockupSha256) ||
        !/^[a-f0-9]{64}$/.test(asset.productionSha256) || !Number.isSafeInteger(asset.bytes) || asset.bytes < 1 || asset.bytes > 1_500_000 ||
        !first.source.artworkSku || !first.review.designerAttribution.trim() ||
        new Set(targets.map(t => t.productSku)).size !== sorted.length || new Set(targets.map(t => t.templateId)).size !== sorted.length ||
        new Set(sorted.map(p => p.source.sourceRow)).size !== sorted.length || !colorIds.length || colorIds.length > 500 ||
        new Set(colorIds).size !== colorIds.length || sorted.some(p => {
          const c = p.correlation;
          const row = p.source;
          const expected = p.review.product.variants;
          const receipt = p.productionRow?.mockupAsset;
          const tags = [...new Set((row.tags ?? '').split(',').map(t => t.trim()).filter(t => t && t !== 'adjust'))];
          const description = row.description?.includes(p.review.designerAttribution) ? row.description :
            row.description + '\n\nDesigned by ' + p.review.designerAttribution;
          const design = p.review.design;
          return design.title !== row.title || design.description !== description || design.vendor !== row.vendor ||
            design.extra_title !== '' || design.search_tags !== tags.join(', ') || p.review.product.vendor !== row.vendor ||
            p.mode !== 'simulate' || reserved6240({ plan: p }) || p.review.design.extra_price !== '0.00' ||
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
        const existing = this.read(id).group;
        return existing;
      }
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

  claim(group: ExportGroup, claim: MockupifyClaim, guard: () => void) {
    return this.transaction(() => {
      const op = claim.request.operation;
      if (group.claims[op]) return fail('EXPORT_GROUP_ALREADY_CLAIMED', 'Reconcile the existing operation without replaying it.');
      const proof = verified6240(this.db);
      const { plan } = this.read(group.id).children[0]!.journal;
      const skip = permits6240(proof, plan.review.shop.id, plan.productionRow?.standingPolicyDigest)
        ? quarantine6240.correlation : null;
      if (this.db.prepare(`SELECT 1 FROM mockupify_writer_journal j WHERE correlation_id IS NOT ? AND
        (EXISTS (SELECT 1 FROM json_each(j.body,'$.claims') c WHERE json_extract(c.value,'$.state') IS NULL OR
          json_extract(c.value,'$.state') NOT IN ('acknowledged','recovered')) OR
          ((export_id IS NOT NULL OR json_type(body,'$.claims.start_export') IS NOT NULL) AND
            (json_extract(body,'$.exportTerminal') IS NOT 1 OR json_extract(body,'$.trackedCompletion.completedAt') IS NULL)))`).get(skip) ||
        this.db.prepare(`SELECT 1 FROM mockupify_export_group_children WHERE group_id <> ?
          AND json_extract(body,'$.journal.trackedCompletion.completedAt') IS NULL`).get(group.id)) {
        fail('EXPORT_GROUP_CAPACITY', 'Reconcile outstanding claims and complete every prior garment first.');
      }
      guard();
      const budgetSequence = this.reserveRequest(claim.claimedAt, op === 'start_export');
      const recorded = { ...claim, budgetSequence };
      return this.saveGroup({ ...group, claims: { ...group.claims, [op]: recorded } }, { event: 'claimed', op, at: claim.claimedAt });
    });
  }

  private saveGroup(group: ExportGroup, event: object) {
    if (reserved6240(group)) fail('QUARANTINED_UNSETTLED', 'Reserved historical provider identity.');
    const next = { ...group, revision: group.revision + 1 };
    const result = this.db.prepare(`UPDATE mockupify_export_groups SET batch_id=?,design_id=?,export_id=?,revision=?,body=?
      WHERE id=? AND revision=? AND (batch_id IS NULL OR batch_id=?) AND (design_id IS NULL OR design_id=?)
      AND (export_id IS NULL OR export_id=?) AND (json_extract(body, '$.terminal')=0 OR ?=1)`)
      .run(group.batchId, group.designId, group.exportId, next.revision, JSON.stringify(next), group.id, group.revision,
        group.batchId, group.designId, group.exportId, Number(group.terminal));
    if (result.changes !== 1) fail('EXPORT_GROUP_CHANGED', 'Reload the durable group before continuing.');
    this.event(group.id, null, event);
    return next;
  }

  saveObserved(group: ExportGroup, children: GroupChild[], event: object) {
    return this.transaction(() => {
      const next = this.saveGroup(group, event);
      for (const child of children) this.saveChild(child, event);
      return next;
    });
  }

  updateGroup(group: ExportGroup, event: object) {
    return this.transaction(() => this.saveGroup(group, event));
  }

  updateChild(child: GroupChild, event: object) {
    return this.transaction(() => this.saveChild(child, event));
  }

  private saveChild(child: GroupChild, event: object) {
    const j = child.journal;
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
    this.db.prepare('INSERT INTO mockupify_export_group_events (group_id,product_sku,body) VALUES (?,?,?)')
      .run(id, sku, JSON.stringify(body));
  }
}
