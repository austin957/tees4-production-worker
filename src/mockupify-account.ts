import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { WorkerError } from './model.js';

// One installed TEES-4 account. Never partition by API key, endpoint or worker DB.
const directory = process.platform === 'win32' ? join(homedir(), 'AppData', 'Local') : homedir();
const account = join(directory, 'Tees4-Production-Worker', 'mockupify-account-v1.sqlite');
const hour = 3600000;
function defer(): never {
  throw new WorkerError('MOCKUPIFY_RATE_LIMITED', 'Defer until shared Mockupify capacity is available.', true);
}
export class AccountBudget {
  constructor(private readonly file: string, private readonly clock = Date.now) {}
  private atomic<T>(fn: (db: DatabaseSync, now: number) => T) {
    mkdirSync(dirname(this.file), { recursive: true });
    const db = new DatabaseSync(this.file);
    try {
      db.exec('PRAGMA busy_timeout=3000; BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS requests(at INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS gates(name TEXT PRIMARY KEY, token TEXT, until_ms INTEGER NOT NULL)');
      const value = fn(db, this.clock());
      db.exec('COMMIT');
      return value;
    } finally { db.close(); }
  }
  checkCooldown() {
    this.atomic((db, now) => {
      if (db.prepare("SELECT 1 FROM gates WHERE name='cooldown' AND until_ms > ?").get(now)) defer();
    });
  }
  reserve() {
    this.atomic((db, now) => {
      db.prepare('DELETE FROM requests WHERE at <= ?').run(now - hour);
      if (db.prepare("SELECT 1 FROM gates WHERE name='cooldown' AND until_ms > ?").get(now) ||
          db.prepare('SELECT 1 FROM requests LIMIT 1 OFFSET 899').get()) defer();
      db.prepare('INSERT INTO requests VALUES(?)').run(now);
    });
  }
  limited(header: string | null) {
    this.atomic((db, now) => {
      const parsed = header && /^\d+$/.test(header) ? now + Number(header) * 1000 : Date.parse(header ?? '');
      const until = Number.isSafeInteger(parsed) ? Math.max(now + 60000, parsed) : now + hour;
      db.prepare("INSERT INTO gates VALUES('cooldown',NULL,?) ON CONFLICT(name) DO UPDATE SET until_ms=max(until_ms,excluded.until_ms)").run(until);
    });
  }
  async exclusive<T>(name: string, work: () => Promise<T>) {
    const token = randomUUID();
    this.atomic((db, now) => {
      if (!db.prepare('INSERT INTO gates VALUES(?,?,?) ON CONFLICT(name) DO UPDATE SET token=excluded.token,until_ms=excluded.until_ms WHERE until_ms<=?')
        .run(name, token, now + hour, now).changes) defer();
    });
    try { return await work(); }
    finally { this.atomic(db => db.prepare('DELETE FROM gates WHERE name=? AND token=?').run(name, token)); }
  }
}
export const sharedBudget = new AccountBudget(account);
export const accountFetch: typeof fetch = async (input, init) => {
  sharedBudget.reserve();
  const response = await fetch(input, init);
  if (response.status === 429) sharedBudget.limited(response.headers.get('retry-after'));
  return response;
};
