import { DatabaseSync } from 'node:sqlite';
import type { ProductRead } from './shopify-readonly.js';

export const catalogDetailCacheSchema = `
  CREATE TABLE IF NOT EXISTS shopify_catalog_detail_cache_v1 (
    shop_id TEXT NOT NULL, product_id TEXT NOT NULL, updated_at TEXT NOT NULL, body TEXT NOT NULL,
    PRIMARY KEY (shop_id, product_id)
  ) STRICT;
`;

const cacheApplicationId = 0x54434331;

export class ShopifyCatalogCache {
  private db: DatabaseSync | undefined;

  constructor(private path: string, private readOnly: boolean) {}

  close() {
    this.db?.close();
  }

  async scan<T>(shopId: string, work: (cache?: CatalogDetailScan) => Promise<T>) {
    if (this.readOnly) return work();
    if (!this.db) {
      const db = new DatabaseSync(this.path, { timeout: 5000 });
      try {
        const id = db.prepare('PRAGMA application_id').get()?.application_id;
        if (id === 0 && !db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) {
          db.exec(`BEGIN IMMEDIATE; ${catalogDetailCacheSchema} PRAGMA application_id = ${cacheApplicationId}; COMMIT;`);
        } else if (id !== cacheApplicationId) {
          throw new Error('The Shopify catalog cache path is already used by another database.');
        }
        this.db = db;
      } catch (error) {
        db.close();
        throw error;
      }
    }
    const db = this.db;
    db.exec('BEGIN IMMEDIATE');
    try {
      const read = db.prepare(`SELECT body FROM shopify_catalog_detail_cache_v1
        WHERE shop_id = ? AND product_id = ? AND updated_at = ?`);
      const save = db.prepare(`INSERT INTO shopify_catalog_detail_cache_v1 VALUES (?, ?, ?, ?)
        ON CONFLICT(shop_id, product_id) DO UPDATE SET updated_at = excluded.updated_at, body = excluded.body`);
      let verifiedIds: ReadonlySet<string> | undefined;
      const result = await work({
        get(id, updatedAt) {
          const row = read.get(shopId, id, updatedAt);
          if (!row) return;
          try {
            const product = JSON.parse(String(row.body)) as ProductRead;
            if (product.id === id && product.updatedAt === updatedAt &&
                Array.isArray(product.variants) && Array.isArray(product.tags)) return product;
          } catch {
            // A damaged entry is a cache miss.
          }
        },
        put(product) {
          save.run(shopId, product.id, product.updatedAt, JSON.stringify(product));
        },
        delete(id) {
          db.prepare('DELETE FROM shopify_catalog_detail_cache_v1 WHERE shop_id = ? AND product_id = ?').run(shopId, id);
        },
        verified(ids) { verifiedIds = ids; },
      });
      if (verifiedIds) {
        const remove = db.prepare('DELETE FROM shopify_catalog_detail_cache_v1 WHERE shop_id = ? AND product_id = ?');
        for (const { product_id } of db.prepare('SELECT product_id FROM shopify_catalog_detail_cache_v1 WHERE shop_id = ?').all(shopId)) {
          if (!verifiedIds.has(String(product_id))) remove.run(shopId, product_id!);
        }
      }
      db.exec(verifiedIds ? 'COMMIT' : 'ROLLBACK');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
}

export interface CatalogDetailScan {
  get(id: string, updatedAt: string): ProductRead | undefined;
  put(product: ProductRead): void;
  delete(id: string): void;
  verified(ids: ReadonlySet<string>): void;
}
