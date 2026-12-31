import { WorkerError } from './model.js';
import { mockupifyDigest } from './mockupify-writer-model.js';
import { compareDescription } from './product-description.js';
import { shadowProductMaintenance } from './product-maintenance.js';
import type { ProductRead } from './shopify-readonly.js';

export type MaintenanceRead = ProductRead & { publicationIds: string[] };
// Template 10683 uses the 202ls tag while Master Input stores the 202LS SKU suffix.
export function maintenanceGarment(productSku: string) {
  const suffix = productSku.split('-').at(-1)!;
  return suffix === '202LS' ? '202ls' : suffix;
}
export const nativeSteps = ['sku', 'description', 'prices', 'order', 'publication', 'cleanup'] as const;
export const rehearsalSteps = ['sku', 'content', 'publication', 'cleanup'] as const;
export type MaintenanceStep = typeof nativeSteps[number] | 'content';
export interface NativeMaintenance {
  requireNewExport(claimedAt: number): void;
  policy(initial: MaintenanceRead, productSku: string, template: number, reviewed: readonly string[]): ReturnType<MaintenanceRehearsal['policy']>;
  apply(step: 'description' | 'prices' | 'order' | 'publication', target: MaintenanceRead): Promise<void>;
}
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
  return mockupifyDigest({ ...product, publishedAt: product.hasSalesChannelPublication ? true : product.publishedAt });
}

// Shopify derives Size values in first occurrence order after bulk reorder.
// Keep the immutable dispatch plan (and its receipt hashes) separate from readback.
export function orderedReadback<T extends ProductRead>(target: T): T {
  const sizes = target.options.filter(o => o.name === 'Size');
  const size = sizes[0];
  const values = new Set<string>();
  for (const variant of target.variants) {
    const selected = variant.selectedOptions.filter(o => o.name === 'Size');
    if (selected.length !== 1 || !size?.values.includes(selected[0]!.value)) {
      throw new WorkerError('MAINTENANCE_DRIFT', 'Ambiguous Size membership.');
    }
    values.add(selected[0]!.value);
  }
  if (sizes.length !== 1 || !size || values.size !== size.values.length) {
    throw new WorkerError('MAINTENANCE_DRIFT', 'Incomplete Size membership.');
  }
  return { ...target, options: target.options.map(o => o === size ? { ...o, values: [...values] } : o) };
}

export function maintenanceTargets(shopId: string, productSku: string, initial: MaintenanceRead, policy: ReturnType<MaintenanceRehearsal['policy']>,
  targets: { variantId: string; targetSku: string }[]) {

  if (!productSku.includes('-') || maintenanceGarment(productSku) !== policy.garment ||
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
  const pricesById = new Map(report.variants.map(v => [v.id, v.expected]));
  const content = { ...sku, descriptionHtml: compareDescription(initial.descriptionHtml, initial.descriptionHtml,
    policy.fragment, policy.separator).expected, variants: report.expectedOrder.map(id => {
      const price = pricesById.get(id);
      if (!price || !skus.has(id)) throw new WorkerError('MAINTENANCE_POLICY_HOLD', 'Unresolved size or pricing evidence.');
      return { ...byId.get(id)!, ...price };
    }) };
  const publication = { ...content, publicationIds: [...policy.destinations], hasSalesChannelPublication: true };
  const cleanup = { ...publication, tags: publication.tags.filter(tag => tag !== 'adjust') };
  const description = { ...sku, descriptionHtml: content.descriptionHtml };
  const prices = { ...description, variants: sku.variants.map(v => ({ ...v, ...pricesById.get(v.id!)! })) };
  const stages = { sku, description, prices, order: content, content, publication, cleanup };
  return { stages, policyDigest: mockupifyDigest([shopId, report.policyVersion, policy, stages]) };
}
