import { WorkerError } from './model.js';
import { mockupifyDigest } from './mockupify-writer-model.js';
import { compareDescription } from './product-description.js';
import { shadowProductMaintenance } from './product-maintenance.js';
import type { ProductRead } from './shopify-readonly.js';

export type MaintenanceRead = ProductRead & { publicationIds: string[] };
export type MaintenanceStep = 'sku' | 'content' | 'publication' | 'cleanup';
export interface MaintenanceCheckpoint {
  initial: MaintenanceRead;
  policyDigest: string;
  receipts: { step: MaintenanceStep; digest: string; claimedAt: number; verifiedAt?: number }[];
}

// The grouped runner admits this adapter only with a simulated journal and transport.
export interface MaintenanceRehearsal {
  policy(productId: string): { garment: string; spangle: boolean; fragment: string; separator: '' | ' '; destinations: string[] };
  apply(step: 'content' | 'publication', target: MaintenanceRead): Promise<void>;
}

export function maintenanceDigest({ updatedAt: _timestamp, ...product }: ProductRead) {
  return mockupifyDigest(product);
}

export function maintenanceTargets(shopId: string, productSku: string, initial: MaintenanceRead, adapter: MaintenanceRehearsal,
  targets: { variantId: string; targetSku: string }[]) {
  const policy = adapter.policy(initial.id);
  if (!productSku.endsWith('-' + policy.garment) ||
      !initial.descriptionHtml || !initial.tags.includes('adjust') || initial.tags.includes('master') ||
      initial.publicationIds?.length !== 0 || initial.hasSalesChannelPublication !== false || initial.publishedAt !== null ||
      policy.destinations.length !== 6 || new Set(policy.destinations).size !== 6 ||
      policy.destinations.some(id => !/^gid:\/\/shopify\/Publication\/[1-9]\d*$/.test(id))) {
    throw new WorkerError('MAINTENANCE_SCOPE', 'Require verified unpublished product and six distinct rehearsal destinations.');
  }
  const report = shadowProductMaintenance({ shopId, productId: initial.id, garment: policy.garment,
    currency: 'USD', spangle: policy.spangle, sizeOptionName: 'Size',
    variants: initial.variants.map(v => ({ ...v, compareAtPrice: null, approvedBasePrice: v.price })) });
  const skus = new Map(targets.map(v => [v.variantId, v.targetSku]));
  const sku = { ...initial, variants: initial.variants.map(v => ({ ...v, sku: skus.get(v.id!)! })) };
  const byId = new Map(sku.variants.map(v => [v.id, v]));
  const prices = new Map(report.variants.map(v => [v.id, v.expected]));
  const content = { ...sku, descriptionHtml: compareDescription(initial.descriptionHtml, initial.descriptionHtml,
    policy.fragment, policy.separator).expected, variants: report.expectedOrder.map(id => {
      const price = prices.get(id);
      if (!price || !skus.has(id)) throw new WorkerError('MAINTENANCE_POLICY_HOLD', 'Unresolved size or pricing evidence.');
      return { ...byId.get(id)!, ...price };
    }) };
  const publication = { ...content, publicationIds: [...policy.destinations], hasSalesChannelPublication: true };
  const cleanup = { ...publication, tags: publication.tags.filter(tag => tag !== 'adjust') };
  const stages = { sku, content, publication, cleanup };
  return { stages, policyDigest: mockupifyDigest([shopId, report.policyVersion, policy, stages]) };
}
