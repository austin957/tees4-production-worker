import type { DatabaseSync } from 'node:sqlite';
import type { ProductRead } from './shopify-readonly.js';

export class ShopifyCatalogCache {
  constructor(private db: DatabaseSync, private transaction: <T>(work: () => T) => T) {}

  load(shopId: string) {
    const products = new Map<string, ProductRead>();
    if (!this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'shopify_catalog_detail_cache_v1'").get()) return products;
    for (const row of this.db.prepare('SELECT product_id, updated_at, body FROM shopify_catalog_detail_cache_v1 WHERE shop_id = ?').all(shopId)) {
      try {
        const product = JSON.parse(String(row.body)) as ProductRead;
        if (product.id === row.product_id && product.updatedAt === row.updated_at &&
            Array.isArray(product.variants) && Array.isArray(product.tags)) products.set(product.id, product);
      } catch {
        // A damaged entry is a cache miss.
      }
    }
    return products;
  }

  save(shopId: string, products: ProductRead[], indexedIds: Set<string>, cachedIds: Iterable<string>) {
    this.transaction(() => {
      this.db.exec(`CREATE TABLE IF NOT EXISTS shopify_catalog_detail_cache_v1 (
        shop_id TEXT NOT NULL, product_id TEXT NOT NULL, updated_at TEXT NOT NULL, body TEXT NOT NULL,
        PRIMARY KEY (shop_id, product_id)
      ) STRICT`);
      const save = this.db.prepare(`INSERT INTO shopify_catalog_detail_cache_v1 VALUES (?, ?, ?, ?)
        ON CONFLICT(shop_id, product_id) DO UPDATE SET updated_at = excluded.updated_at, body = excluded.body`);
      for (const product of products) save.run(shopId, product.id, product.updatedAt, JSON.stringify(product));
      const remove = this.db.prepare('DELETE FROM shopify_catalog_detail_cache_v1 WHERE shop_id = ? AND product_id = ?');
      for (const id of cachedIds) if (!indexedIds.has(id)) remove.run(shopId, id);
    });
  }
}
