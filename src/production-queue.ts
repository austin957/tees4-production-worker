import { closeSync, mkdirSync, openSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { mockupifyDigest } from './mockupify-writer-model.js';
import type { SupervisedSourceRow } from './mockupify-writer-model.js';
import { asWorkerError, WorkerError } from './model.js';
import type { ProductionItem } from './production-discovery.js';
import { masterInput } from './sheets.js';

const applicationId = 0x54455334;
const schema = `
  CREATE TABLE IF NOT EXISTS production_scan (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    shop_id TEXT NOT NULL,
    run INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('running', 'failed', 'complete')),
    finished_at INTEGER,
    last_complete_at INTEGER,
    last_error TEXT
  ) STRICT;
  CREATE TABLE IF NOT EXISTS production_source_evidence (
    digest TEXT PRIMARY KEY,
    product_sku TEXT,
    first_seen_at INTEGER NOT NULL,
    rows TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS production_source_latest (
    product_sku TEXT PRIMARY KEY,
    digest TEXT NOT NULL REFERENCES production_source_evidence(digest)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS production_queue (
    id TEXT PRIMARY KEY,
    body TEXT NOT NULL
  ) STRICT;
`;

export type SourceObservation = { digest: string; rows: SupervisedSourceRow[] };

export function fileIdentity(path: string): string | undefined {
  const stat = statSync(path, { bigint: true, throwIfNoEntry: false });
  return stat && `${stat.dev}:${stat.ino}`;
}

function validateQueue(db: DatabaseSync) {
  if (db.prepare('PRAGMA application_id').get()?.application_id !== applicationId ||
      db.prepare('PRAGMA user_version').get()?.user_version !== 1) {
    throw new WorkerError('PRODUCTION_QUEUE_FILE', 'Use a dedicated Phase A queue database or a fresh queue path.');
  }
}

export class ProductionQueue {
  private readonly db: DatabaseSync;

  constructor(path: string, readOnly = false) {
    const url = pathToFileURL(path);
    url.searchParams.set('mode', 'ro');
    if (readOnly) {
      const reader = new DatabaseSync(url, { readOnly: true, timeout: 5000 });
      try {
        validateQueue(reader);
        this.db = reader;
        return;
      } catch (error) {
        reader.close();
        throw error;
      }
    }

    mkdirSync(dirname(path), { recursive: true });
    let created = false;
    try {
      closeSync(openSync(path, 'wx', 0o600));
      created = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      // Reject a foreign database before opening any write-capable connection to it.
      new ProductionQueue(path, true).close();
    }
    url.searchParams.set('mode', 'rw');
    const db = new DatabaseSync(url, { timeout: 5000 });
    this.db = db;
    try {
      db.exec('PRAGMA synchronous = FULL');
      if (created) this.transaction(() => db.exec(`${schema} PRAGMA application_id = ${applicationId}; PRAGMA user_version = 1;`));
      validateQueue(db);
    } catch (error) {
      db.close();
      throw error;
    }
  }

  close() { this.db.close(); }

  private transaction<T>(work: () => T, readOnly = false): T {
    this.db.exec(readOnly ? 'BEGIN' : 'BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  begin(shopId: string): number {
    const row = this.db.prepare(`
      INSERT INTO production_scan(singleton, shop_id, run, status) VALUES (1, ?, 1, 'running')
      ON CONFLICT(singleton) DO UPDATE SET run = run + 1, status = 'running', finished_at = NULL, last_error = NULL
      WHERE shop_id = excluded.shop_id RETURNING run
    `).get(shopId);
    if (!row) throw new WorkerError('PRODUCTION_QUEUE_SHOP', 'This queue belongs to a different Shopify shop.');
    return row.run as number;
  }

  private assertCurrent(run: number) {
    if (!this.db.prepare("SELECT 1 FROM production_scan WHERE run = ? AND status = 'running'").get(run)) {
      throw new WorkerError('PRODUCTION_SCAN_SUPERSEDED', 'A newer production discovery run has started.');
    }
  }

  captureSource(run: number, groups: Map<string | null, SupervisedSourceRow[]>, now: number) {
    return this.transaction(() => {
      this.assertCurrent(run);
      const insert = this.db.prepare('INSERT OR IGNORE INTO production_source_evidence VALUES (?, ?, ?, ?)');
      const update = this.db.prepare(`
        INSERT INTO production_source_latest VALUES (?, ?) ON CONFLICT(product_sku) DO UPDATE SET digest = excluded.digest
      `);
      for (const [sku, rows] of groups) {
        const digest = mockupifyDigest([masterInput, rows]);
        insert.run(digest, sku, now, JSON.stringify(rows));
        if (sku !== null) update.run(sku, digest);
      }
      const latest = new Map<string, SourceObservation>();
      for (const row of this.db.prepare(`SELECT l.product_sku, e.digest, e.rows FROM production_source_latest l
        JOIN production_source_evidence e ON l.digest = e.digest ORDER BY l.product_sku`).all()) {
        latest.set(row.product_sku as string, { digest: row.digest as string, rows: JSON.parse(row.rows as string) as SupervisedSourceRow[] });
      }
      const artworkHistory = new Map<string, Set<string>>();
      for (const row of this.db.prepare(`
        SELECT DISTINCT e.product_sku, json_extract(r.value, '$.artworkSku') AS artwork_sku
        FROM production_source_evidence e, json_each(e.rows) r
        WHERE e.product_sku IS NOT NULL AND json_extract(r.value, '$.artworkSku') IS NOT NULL
      `).all()) {
        const sku = row.product_sku as string;
        if (!artworkHistory.has(sku)) artworkHistory.set(sku, new Set());
        artworkHistory.get(sku)!.add(row.artwork_sku as string);
      }
      return { latest, artworkHistory };
    });
  }

  publish(run: number, items: ProductionItem[], now: number) {
    this.transaction(() => {
      this.assertCurrent(run);
      const save = this.db.prepare(`INSERT INTO production_queue VALUES (?, ?)
        ON CONFLICT(id) DO UPDATE SET body = excluded.body`);
      const remove = this.db.prepare('DELETE FROM production_queue WHERE id = ?');
      const currentIds = new Set(items.map(item => item.id));
      for (const row of this.db.prepare('SELECT id FROM production_queue').all()) {
        if (!currentIds.has(row.id as string)) remove.run(row.id!);
      }
      for (const item of items) save.run(item.id, JSON.stringify(item));
      this.db.prepare(`UPDATE production_scan SET status = 'complete', finished_at = ?, last_complete_at = ? WHERE run = ?`)
        .run(now, now, run);
    });
  }

  fail(run: number, error: unknown, now: number) {
    this.db.prepare(`UPDATE production_scan SET status = 'failed', finished_at = ?, last_error = ?
      WHERE run = ? AND status = 'running'`).run(now, asWorkerError(error).code, run);
  }

  snapshot() {
    return this.transaction(() => {
      const scan = this.db.prepare(`SELECT shop_id AS shopId, run, status, finished_at AS finishedAt,
        last_complete_at AS lastCompleteAt, last_error AS lastError FROM production_scan`).get();
      const items = this.db.prepare('SELECT body FROM production_queue ORDER BY id').all()
        .map(row => JSON.parse(row.body as string) as ProductionItem);
      return { scan: scan ?? null, items };
    }, true);
  }
}
