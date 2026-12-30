import { object, onlyKeys } from './config.js';

function publicationIds(value: unknown, count?: number): value is string[] {
  return Array.isArray(value) && (count === undefined || value.length === count)
    && new Set(value).size === value.length
    && value.every(id => typeof id === 'string' && /^gid:\/\/shopify\/Publication\/[1-9]\d*$/.test(id));
}

// Diagnostics only. Supplied snapshots never confer permission or prove durable completion.
export function lifecycleShadow(input: unknown, shopId: string, productId: string) {
  const data = object(input, 'Publication snapshot');
  onlyKeys(data, ['shopId', 'productId', 'exportId', 'status', 'tags', 'scopes', 'complete',
    'destinations', 'filters', 'connected', 'published', 'staged'], 'Publication snapshot');
  const holds: string[] = [];
  if (data.shopId !== shopId || data.productId !== productId ||
      typeof data.exportId !== 'string' || !/^[1-9]\d*$/.test(data.exportId) || data.exportId === '20304') {
    holds.push('EXPORT_IDENTITY_OR_PROTECTION');
  }
  if (data.status !== 'ACTIVE' || !Array.isArray(data.tags) || !data.tags.includes('adjust')
    || data.tags.some(tag => typeof tag !== 'string' || (tag !== 'adjust' && tag.toLowerCase() === 'adjust'))) {
    holds.push('STATUS_OR_TAG');
  }
  const scopes = data.scopes;
  if (!Array.isArray(scopes) || !['read_products', 'write_products', 'read_publications', 'write_publications']
    .every(scope => scopes.includes(scope))) holds.push('SCOPES_INCOMPLETE');
  const { destinations, filters, connected, published, staged } = data;
  if (data.complete !== true || !publicationIds(destinations, 6) || !publicationIds(filters, 4)
    || !publicationIds(connected) || !publicationIds(published) || !publicationIds(staged, 0)
    || ![...destinations, ...filters, ...published].every(id => connected.includes(id))
    || published.some(id => filters.includes(id) || destinations.includes(id))) {
    holds.push('PUBLICATION_EVIDENCE_CONFLICT');
  }
  holds.push('AUTHORITATIVE_MAPPING_AND_OWNERSHIP_REQUIRED');
  return { publicationEnabled: false, removeAdjust: false, holds, tagHold: 'DURABLE_MAINTENANCE_READBACKS_REQUIRED' };
}
