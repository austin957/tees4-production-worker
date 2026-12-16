import { lockOwnerStatus, processLockToken } from './process-identity.js';
import type { DatabaseSync } from 'node:sqlite';
import type { ProductionItem } from './production-discovery.js';
import type { MockupifyJournal, MockupifyOperation } from './mockupify-writer-model.js';
import { WorkerError } from './model.js';

export const pipelineStages = ['discovered', 'source_verified', 'artwork_ready', 'batch_created', 'design_uploaded',
  'export_started', 'shopify_verified', 'base_sku_verified', 'hextom_verified', 'final_skus_verified', 'completed'] as const;
type Stage = typeof pipelineStages[number];
export type PipelineEvidence = Partial<Record<Stage, string>>;
export type PipelineRow = { productSku: string; artworkSku: string; row: number; sourceDigest: string };
export type PipelineEntry = { row: PipelineRow; stages: PipelineEvidence; issue: string | null; at: number; completionClaim?: { digest: string; owner: string; evidence: string; at: number } };

export function eligiblePipelineRow(item: ProductionItem): PipelineRow | null {
  const { source, productSku, artworkSku } = item;
  if (!source || source.kind !== 'live' || source.rowNumbers.length !== 1 || source.columnI !== null || !productSku || !artworkSku ||
      item.state !== 'AWAITING_EXPORT' || item.exportAssessment !== 'NO_MATCH_IN_COMPLETE_SCAN' || item.potentialDuplicate ||
      item.bindingId || item.shopifyProductId || item.dispatches.length || item.observations.length || item.candidates?.length) return null;
  return { productSku, artworkSku, row: source.rowNumbers[0]!, sourceDigest: source.digest };
}

export function nextPipelineOperation(journal: MockupifyJournal): MockupifyOperation | null {
  if (journal.publicationObserved || journal.exportStatus === 'held' || Object.values(journal.claims)
    .some(claim => claim.state === 'dispatching' || claim.state === 'uncertain')) {
    throw new WorkerError('PIPELINE_RECONCILE_REQUIRED', 'Reconcile the existing claim or held product before advancing this row.');
  }
  if (journal.claims.start_export) return null;
  if (journal.claims.upload_design) return 'start_export';
  return journal.claims.create_batch ? 'upload_design' : 'create_batch';
}

export const pipelineLedgerSchema = `
  CREATE TABLE IF NOT EXISTS production_pipeline_control (
    id INTEGER PRIMARY KEY CHECK (id = 1), paused INTEGER NOT NULL, token TEXT, operator_evidence TEXT
  ) STRICT;
  INSERT OR IGNORE INTO production_pipeline_control VALUES (1, 0, NULL, NULL);
  CREATE TABLE IF NOT EXISTS production_pipeline_rows (
    product_sku TEXT PRIMARY KEY, body TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS production_pipeline_events (
    sequence INTEGER PRIMARY KEY, product_sku TEXT NOT NULL, body TEXT NOT NULL
  ) STRICT;
`;

export const pipelineRecoverySchema = `
  CREATE TABLE IF NOT EXISTS production_pipeline_recovery (
    token TEXT PRIMARY KEY, recovered_at INTEGER NOT NULL, reason TEXT NOT NULL, operator_evidence TEXT
  ) STRICT;
`;

export const pipelineSchema = pipelineLedgerSchema + pipelineRecoverySchema;

export class ProductionPipeline {
  constructor(private db: DatabaseSync, private transaction: <T>(work: () => T) => T) {}

  private installed() {
    return !!this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'production_pipeline_control'").get();
  }

  private control() {
    const row = this.installed() && this.db.prepare('SELECT * FROM production_pipeline_control WHERE id = 1').get();
    return { paused: !!row && row.paused === 1, token: row ? row.token as string | null : null };
  }

  status() {
    const { paused, token } = this.control();
    const rows = this.installed() ? this.db.prepare('SELECT body FROM production_pipeline_rows ORDER BY product_sku')
      .all().map(entry => JSON.parse(entry.body as string) as PipelineEntry) : [];
    return { paused, running: token !== null, rows };
  }

  pause() {
    this.transaction(() => {
      this.db.exec(pipelineSchema);
      this.db.exec('UPDATE production_pipeline_control SET paused = 1 WHERE id = 1');
    });
  }

  resume(stoppedEvidence?: string) {
    this.transaction(() => {
      this.db.exec(pipelineSchema);
      const { token } = this.control();
      if (token) this.recover(token, stoppedEvidence);
      this.db.prepare('UPDATE production_pipeline_control SET paused = 0, token = NULL, operator_evidence = COALESCE(?, operator_evidence) WHERE id = 1')
        .run(stoppedEvidence ?? null);
    });
  }

  acquire() {
    const lock = processLockToken();
    return this.transaction(() => {
      this.db.exec(pipelineSchema);
      const { paused, token } = this.control();
      if (paused) throw new WorkerError('PIPELINE_PAUSED', 'The production runner is paused.');
      if (token) this.recover(token);
      this.db.prepare('UPDATE production_pipeline_control SET token = ? WHERE id = 1').run(lock);
      return lock;
    });
  }

  private recover(token: string, stoppedEvidence?: string) {
    const status = lockOwnerStatus(token);
    if (status !== 'process_exited' && status !== 'pid_reused' && !(status === 'legacy' && stoppedEvidence?.trim())) {
      throw new WorkerError('PIPELINE_RUN_ACTIVE', 'The current pipeline owner has not been verified stopped.');
    }
    this.db.prepare('INSERT INTO production_pipeline_recovery VALUES (?, ?, ?, ?)').run(token, Date.now(),
      status === 'legacy' ? 'operator_verified_legacy' : status, stoppedEvidence ?? null);
  }

  guard(lock: string) {
    const { paused, token } = this.control();
    if (paused || token !== lock) throw new WorkerError('PIPELINE_PAUSED_OR_LOCK_LOST', 'The runner has paused or lost its exclusive lock.');
  }

  release(lock: string) {
    this.db.prepare('UPDATE production_pipeline_control SET token = NULL WHERE id = 1 AND token = ?').run(lock);
  }

  claimCompletion(lock: string, row: PipelineRow, claim: NonNullable<PipelineEntry['completionClaim']>) {
    this.transaction(() => {
      this.guard(lock);
      const current = this.db.prepare('SELECT body FROM production_pipeline_rows WHERE product_sku = ?').get(row.productSku);
      const entry = current && JSON.parse(current.body as string) as PipelineEntry;
      if (!entry || entry.row.sourceDigest !== row.sourceDigest || !entry.stages.hextom_verified || entry.completionClaim) {
        throw new WorkerError('PIPELINE_COMPLETION_RECONCILE', 'Verify final Hextom SKUs and reconcile any prior completion claim before writing.');
      }
      const body = JSON.stringify({ ...entry, completionClaim: claim });
      this.db.prepare('UPDATE production_pipeline_rows SET body = ? WHERE product_sku = ?').run(body, row.productSku);
      this.db.prepare('INSERT INTO production_pipeline_events(product_sku, body) VALUES (?, ?)').run(row.productSku, body);
    });
  }

  record(lock: string, row: PipelineRow, stages: PipelineEvidence, issue: string | null, at: number, trackAttempt = false) {
    return this.transaction(() => {
      const { token } = this.control();
      if (token !== lock) throw new WorkerError('PIPELINE_PAUSED_OR_LOCK_LOST', 'The runner lost its exclusive lock.');
      const old = this.db.prepare('SELECT body FROM production_pipeline_rows WHERE product_sku = ?').get(row.productSku);
      const before = old ? JSON.parse(old.body as string) as PipelineEntry : undefined;
      if (before && (before.row.row !== row.row || before.row.artworkSku !== row.artworkSku || before.row.sourceDigest !== row.sourceDigest)) {
        issue = 'PIPELINE_SOURCE_CHANGED';
        stages = {};
        row = before.row;
      }
      const entry: PipelineEntry = { row, stages: { ...before?.stages, ...Object.fromEntries(Object.entries(stages).filter(([key]) =>
        before?.stages[key as Stage] === undefined)) }, issue, at,
        ...(before?.completionClaim ? { completionClaim: before.completionClaim } : {}) };
      if (before && JSON.stringify({ ...before, at }) === JSON.stringify(entry)) {
        if (!trackAttempt || before.at === at) return before;
        this.db.prepare('UPDATE production_pipeline_rows SET body = ? WHERE product_sku = ?').run(JSON.stringify(entry), row.productSku);
        return entry;
      }
      const body = JSON.stringify(entry);
      this.db.prepare(`INSERT INTO production_pipeline_rows VALUES (?, ?)
        ON CONFLICT(product_sku) DO UPDATE SET body = excluded.body`).run(row.productSku, body);
      this.db.prepare('INSERT INTO production_pipeline_events(product_sku, body) VALUES (?, ?)').run(row.productSku, body);
      return entry;
    });
  }
}

export async function runPipelineRows<T>(ledger: ProductionPipeline, lock: string, rows: PipelineEntry[],
  advance: (entry: PipelineEntry) => Promise<T>, clock = Date.now) {
  const results = [];
  for (const entry of rows) {
    ledger.guard(lock);
    try { results.push(await advance(entry)); }
    catch (error) {
      const issue = error instanceof Error && 'code' in error && typeof error.code === 'string' &&
        /^[A-Z][A-Z0-9_]+$/u.test(error.code) ? error.code : 'PIPELINE_FAILED';
      results.push(ledger.record(lock, entry.row, { discovered: entry.row.sourceDigest }, issue, clock()));
    }
  }
  return results;
}
