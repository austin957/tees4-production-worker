import type { DatabaseSync } from 'node:sqlite';
import { WorkerError } from './model.js';
import type { ArtworkGroupPlan } from './production-group.js';
import { assertSameGroupPlan } from './production-group.js';
import type { MockupifyApproval, MockupifyPost } from './mockupify-writer-model.js';
import { mockupifyDigest, mockupifyRequestDigest } from './mockupify-writer-model.js';

function stop(code: string, message: string): never { throw new WorkerError(code, message); }

type Operation = MockupifyPost['operation'];
type Claim = { scope: string; request: MockupifyPost; claimedAt: number; approval: MockupifyApproval; expectedDesigns: ExpectedDesign[] };
type ExpectedDesign = { scope: string; id: number; reference: string };
export type GroupRequest = { scope: string; request: MockupifyPost; expectedDesigns: ExpectedDesign[]; approvalDigest: string };
export type GroupReadback = { id: number; batchId: number; batchName: string; createdAt: number;
  designsCount?: number; designReference?: string; artworkSha256?: string; colorIds?: number[]; designIds?: number[] };

function transaction<T>(db: DatabaseSync, action: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const value = action();
    db.exec('COMMIT');
    return value;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

// Explicit, additive migration. Legacy worker tables and PRAGMA user_version are outside its scope.
export function migrateArtworkGroupJournal(db: DatabaseSync) {
  return transaction(db, () => {
    db.exec(`CREATE TABLE IF NOT EXISTS artwork_group_schema (version INTEGER PRIMARY KEY CHECK(version > 0)) STRICT;`);
    const versions = db.prepare('SELECT version FROM artwork_group_schema').all();
    if (versions.length === 1 && versions[0]!.version === 1) return;
    if (versions.length) stop('GROUP_SCHEMA_UNSUPPORTED', 'Use a worker that supports the group journal version.');
    db.exec(`
      CREATE TABLE artwork_group_plans (
        group_id TEXT PRIMARY KEY, plan_digest TEXT NOT NULL, body TEXT NOT NULL CHECK(json_valid(body))
      ) STRICT;
      CREATE TABLE artwork_group_members (
        spreadsheet_id TEXT NOT NULL, product_sku TEXT NOT NULL, group_id TEXT NOT NULL REFERENCES artwork_group_plans(group_id),
        PRIMARY KEY (spreadsheet_id, product_sku)
      ) STRICT;
      CREATE TABLE artwork_group_claims (
        group_id TEXT NOT NULL REFERENCES artwork_group_plans(group_id), operation TEXT NOT NULL, scope TEXT NOT NULL,
        body TEXT NOT NULL CHECK(json_valid(body)), PRIMARY KEY(group_id, operation, scope)
      ) STRICT;
      CREATE TABLE artwork_group_acknowledgements (
        group_id TEXT NOT NULL, operation TEXT NOT NULL, scope TEXT NOT NULL,
        remote_id INTEGER NOT NULL CHECK(remote_id > 0), body TEXT NOT NULL CHECK(json_valid(body)),
        PRIMARY KEY(group_id, operation, scope), UNIQUE(operation, remote_id),
        FOREIGN KEY(group_id, operation, scope) REFERENCES artwork_group_claims(group_id, operation, scope)
      ) STRICT;
      CREATE TABLE artwork_group_observations (
        sequence INTEGER PRIMARY KEY, group_id TEXT NOT NULL REFERENCES artwork_group_plans(group_id),
        recorded_at INTEGER NOT NULL, body TEXT NOT NULL CHECK(json_valid(body))
      ) STRICT;
      INSERT INTO artwork_group_schema VALUES (1);
    `);
  });
}

export class ArtworkGroupJournal {
  constructor(private readonly db: DatabaseSync) {
    db.exec('PRAGMA foreign_keys = ON; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000;');
    migrateArtworkGroupJournal(db);
  }

  freeze(plan: ArtworkGroupPlan) {
    assertSameGroupPlan(plan, plan);
    transaction(this.db, () => {
      const stored = this.db.prepare('SELECT plan_digest FROM artwork_group_plans WHERE group_id = ?').get(plan.group.groupId);
      if (stored && stored.plan_digest !== plan.planDigest) stop('GROUP_ALREADY_FROZEN', 'Reconcile the frozen group before replacing it.');
      if (!stored) {
        this.db.prepare('INSERT INTO artwork_group_plans VALUES (?, ?, ?)').run(plan.group.groupId, plan.planDigest, JSON.stringify(plan));
        const reserve = this.db.prepare('INSERT INTO artwork_group_members VALUES (?, ?, ?) ON CONFLICT DO NOTHING');
        for (const design of plan.designs) {
          if (!reserve.run(plan.group.spreadsheetId, design.productSku, plan.group.groupId).changes) {
            stop('GROUP_MEMBER_ALREADY_RESERVED', 'Reconcile this Product SKU in its existing group.');
          }
        }
      }
    });
  }

  plan(groupId: string): ArtworkGroupPlan {
    const row = this.db.prepare('SELECT body FROM artwork_group_plans WHERE group_id = ?').get(groupId);
    return row ? JSON.parse(row.body as string) as ArtworkGroupPlan : stop('GROUP_PLAN_REQUIRED', 'Freeze the reviewed group plan first.');
  }

  private remoteId(groupId: string, operation: Operation, scope: string): number | undefined {
    return this.db.prepare('SELECT remote_id FROM artwork_group_acknowledgements WHERE group_id = ? AND operation = ? AND scope = ?')
      .get(groupId, operation, scope)?.remote_id as number | undefined;
  }

  claimEntry(groupId: string, operation: Operation, scope: string) {
    const claim = this.db.prepare('SELECT body FROM artwork_group_claims WHERE group_id = ? AND operation = ? AND scope = ?')
      .get(groupId, operation, scope);
    return claim ? { claim: JSON.parse(claim.body as string) as Claim, remoteId: this.remoteId(groupId, operation, scope) } : null;
  }

  preview(groupId: string, operation: Operation, scope: string): GroupRequest {
    const plan = this.plan(groupId);
    assertSameGroupPlan(plan, plan);
    const { group, designs, exportPartitions } = plan;
    let request: MockupifyPost;
    let expectedDesigns: ExpectedDesign[] = [];
    if (!designs.length || exportPartitions.length !== 1) stop('GROUP_BATCH_SELECTION_UNSAFE', 'Use one compatible review partition per isolated batch.');
    const batch = this.remoteId(groupId, 'create_batch', groupId);
    if (operation === 'create_batch' && scope === groupId) {
      request = { operation, path: '/api/batches/', json: { name: group.batchName } };
    } else if (operation === 'upload_design' && batch !== undefined) {
      const design = designs.find(member => member.designScope === scope);
      if (!design) return stop('GROUP_DESIGN_SCOPE', 'Use a frozen member design scope.');
      request = { operation, path: '/api/designs/', fields: { ...design.review.design, batch, design_id: design.designReference },
        file: { name: 'review.png', type: 'image/png', sha256: design.artworkSha256 } };
      expectedDesigns = designs.flatMap(member => {
        const id = this.remoteId(groupId, 'upload_design', member.designScope);
        return id === undefined ? [] : [{ scope: member.designScope, id, reference: member.designReference }];
      });
    } else if (operation === 'start_export' && batch !== undefined && exportPartitions[0]!.exportScope === scope) {
      expectedDesigns = designs.map(member => {
        const id = this.remoteId(groupId, 'upload_design', member.designScope);
        if (id === undefined) return stop('GROUP_DESIGN_ACKNOWLEDGEMENT_REQUIRED', 'Reconcile every intended design before previewing the export.');
        return { scope: member.designScope, id, reference: member.designReference };
      });
      request = { operation, path: '/api/exports/', json: { batch, colors: exportPartitions[0]!.colorIds } };
    } else return stop('GROUP_OPERATION_SCOPE', 'Use the frozen scope and acknowledged previous operations.');
    const approvalDigest = mockupifyDigest(['artwork-group-simulation-v1', plan.planDigest, scope, mockupifyRequestDigest(request), expectedDesigns]);
    return { scope, request, expectedDesigns, approvalDigest };
  }

  claim(groupId: string, preview: GroupRequest, approval: MockupifyApproval, clock: () => number) {
    return transaction(this.db, () => {
      const operation = preview.request.operation;
      const existing = this.db.prepare(`
        SELECT 1 FROM artwork_group_claims c LEFT JOIN artwork_group_acknowledgements a USING(group_id, operation, scope)
        WHERE c.group_id = ? AND (a.remote_id IS NULL OR (c.operation = ? AND c.scope = ?))
      `).get(groupId, operation, preview.scope);
      if (existing) stop('GROUP_OPERATION_ALREADY_CLAIMED', 'Inspect and reconcile the existing group claim. Do not send it again.');
      const current = this.preview(groupId, operation, preview.scope);
      const now = clock();
      if (mockupifyDigest(current) !== mockupifyDigest(preview) || approval.operation !== operation ||
          approval.digest !== current.approvalDigest || !approval.by.trim() || !approval.evidence.trim() ||
          !Number.isSafeInteger(approval.expiresAt) || approval.expiresAt <= now) {
        stop('GROUP_APPROVAL_INVALID', 'Supply an unexpired owner approval for the exact operation and current membership.');
      }
      const claim: Claim = { scope: current.scope, request: current.request, claimedAt: now, approval, expectedDesigns: current.expectedDesigns };
      this.db.prepare('INSERT INTO artwork_group_claims VALUES (?, ?, ?, ?)').run(groupId, operation, current.scope, JSON.stringify(claim));
      return claim;
    });
  }

  acknowledge(groupId: string, operation: Operation, scope: string, observation: GroupReadback) {
    return transaction(this.db, () => {
      const entry = this.claimEntry(groupId, operation, scope);
      if (!entry) return stop('GROUP_CLAIM_REQUIRED', 'Reconcile an existing operation claim only.');
      const { request } = entry.claim;
      const batchName = this.plan(groupId).group.batchName;
      const identity = Number.isSafeInteger(observation.id) && observation.id > 0 && observation.batchName === batchName &&
        Number.isSafeInteger(observation.createdAt) && observation.createdAt >= entry.claim.claimedAt - 1000 &&
        (request.operation === 'create_batch' ? observation.batchId === observation.id && observation.designsCount === 0 :
          request.operation === 'upload_design' ? observation.batchId === request.fields.batch &&
            observation.designReference === request.fields.design_id && observation.artworkSha256 === request.file.sha256 :
            observation.batchId === request.json.batch &&
            mockupifyDigest(observation.colorIds ?? null) === mockupifyDigest(request.json.colors) &&
            mockupifyDigest(observation.designIds?.toSorted((a, b) => a - b) ?? null) ===
              mockupifyDigest(entry.claim.expectedDesigns.map(design => design.id).sort((a, b) => a - b)));
      if (!identity || entry.remoteId !== undefined && entry.remoteId !== observation.id) {
        stop('GROUP_READBACK_CONFLICT', 'Remote identity does not match the durable group operation.');
      }
      if (entry.remoteId === undefined) this.db.prepare('INSERT INTO artwork_group_acknowledgements VALUES (?, ?, ?, ?, ?)')
        .run(groupId, operation, scope, observation.id, JSON.stringify(observation));
      return observation.id;
    });
  }

  observe(groupId: string, at: number, result: unknown) {
    this.db.prepare('INSERT INTO artwork_group_observations (group_id, recorded_at, body) VALUES (?, ?, ?)')
      .run(groupId, at, JSON.stringify(result));
  }

  private observations(groupId: string): unknown[] {
    return this.db.prepare('SELECT body FROM artwork_group_observations WHERE group_id = ? ORDER BY sequence').all(groupId)
      .map(row => JSON.parse(row.body as string) as unknown);
  }

  recordReadback<T>(groupId: string, at: number, evaluate: (history: unknown[]) => T): T {
    return transaction(this.db, () => {
      const members = evaluate(this.observations(groupId));
      this.observe(groupId, at, { event: 'export_readback', members });
      return members;
    });
  }
}
