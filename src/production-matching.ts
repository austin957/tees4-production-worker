import type { SupervisedSourceRow } from './mockupify-writer-model.js';
import { shopifyMetadataSignals } from './shopify-matching.js';
import type { ProductRead } from './shopify-readonly.js';

export const exportAssessments = [
  'EXISTING_PRODUCT_VERIFIED', 'POSSIBLE_EXISTING_PRODUCT', 'NO_MATCH_IN_COMPLETE_SCAN',
  'INSUFFICIENT_EVIDENCE', 'SCAN_INCOMPLETE',
] as const;

export type ExportAssessment = typeof exportAssessments[number];
export type CandidateConfidence = 'STANDING_APPROVED' | 'OWNER_APPROVED' | 'RECORDED_LINK' | 'SKU_SIGNAL' | 'METADATA_SIGNAL' | 'PRIOR_OBSERVATION';

export interface ProductionCandidate {
  productId: string;
  confidence: CandidateConfidence;
  reasons: string[];
  product: Pick<ProductRead, 'title' | 'handle' | 'vendor' | 'productType' | 'status' | 'tags'> | null;
  variantCount: number | null;
  options: ProductRead['options'];
  matchingVariants: ProductRead['variants'];
}

export const normalizeProductIdentity = (text: string | null) => (text ?? '').trim().replace(/\s+/gu, ' ').toLowerCase();
export const productIdentitySlug = (text: string | null) => normalizeProductIdentity(text).replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/gu, '');
const normalize = normalizeProductIdentity;
const slug = productIdentitySlug;

export function candidateConfidence(reasons: string[]): CandidateConfidence {
  if (reasons.includes('STANDING_APPROVED_BINDING')) return 'STANDING_APPROVED';
  if (reasons.includes('OWNER_APPROVED_BINDING')) return 'OWNER_APPROVED';
  if (reasons.some(reason => ['PROPOSED_BINDING', 'STALE_BINDING', 'RECORDED_MOCKUPIFY_EXPORT'].includes(reason))) return 'RECORDED_LINK';
  if (reasons.some(reason => ['EXACT_PRODUCT_SKU', 'PRODUCT_SKU_COLOR_SIZE', 'EXACT_ARTWORK_SKU', 'ARTWORK_SKU_COLOR_SIZE'].includes(reason))) {
    return 'SKU_SIGNAL';
  }
  return reasons.every(reason => reason === 'PRIOR_OBSERVATION') ? 'PRIOR_OBSERVATION' : 'METADATA_SIGNAL';
}

function skuClues(product: ProductRead) {
  const color = product.options.find(option => option.position === 1 && option.name === 'Color');
  const size = product.options.find(option => option.position === 2 && option.name === 'Size');
  return product.variants.flatMap(variant => {
    if (!variant.sku) return [];
    const colors = variant.selectedOptions.filter(option => option.name === 'Color');
    const sizes = variant.selectedOptions.filter(option => option.name === 'Size');
    const colorValue = colors[0]?.value;
    const sizeValue = sizes[0]?.value;
    const suffix = colors.length === 1 && sizes.length === 1 && colorValue && sizeValue &&
      color?.values.includes(colorValue) && size?.values.includes(sizeValue) ? `-${colorValue}-${sizeValue}` : null;
    const base = suffix && variant.sku.endsWith(suffix) ? variant.sku.slice(0, -suffix.length) : null;
    return [{ variant, sku: variant.sku, base }];
  });
}

export function indexProductionSources(sources: Map<string, { rows: SupervisedSourceRow[] }>, assignments: Set<string>) {
  const byArtwork = new Map<string, Set<string>>();
  const byTitle = new Map<string, Set<string>>();
  const byHandle = new Map<string, Set<string>>();
  const byGarment = new Map<string, Set<string>>();
  const add = (map: Map<string, Set<string>>, key: string | null, sku: string) => {
    if (!key) return;
    if (!map.has(key)) map.set(key, new Set());
    map.get(key)!.add(sku);
  };
  for (const [sku, source] of sources) {
    for (const row of source.rows) {
      add(byArtwork, row.artworkSku, sku);
      add(byTitle, normalize(row.title), sku);
      add(byHandle, slug(row.title), sku);
      add(byGarment, normalize(row.garment), sku);
    }
  }

  return (product: ProductRead, reserved: boolean) => {
    const matches = new Map<string, { reasons: Set<string>; variants: Set<ProductRead['variants'][number]> }>();
    const mark = (sku: string, reason: string, variant?: ProductRead['variants'][number]) => {
      if (!matches.has(sku)) matches.set(sku, { reasons: new Set(), variants: new Set() });
      const match = matches.get(sku)!;
      match.reasons.add(reason);
      if (variant) match.variants.add(variant);
    };
    const clues = skuClues(product);
    for (const { variant, sku, base } of clues) {
      if (assignments.has(sku)) mark(sku, 'EXACT_PRODUCT_SKU', variant);
      if (base && assignments.has(base)) mark(base, 'PRODUCT_SKU_COLOR_SIZE', variant);
    }
    // An explicit registry link or a product-SKU clue narrows weak, shared artwork and metadata signals.
    if (reserved || matches.size) return matches;
    for (const { variant, sku, base } of clues) {
      for (const assignment of byArtwork.get(sku) ?? []) mark(assignment, 'EXACT_ARTWORK_SKU', variant);
      if (base) for (const assignment of byArtwork.get(base) ?? []) mark(assignment, 'ARTWORK_SKU_COLOR_SIZE', variant);
    }
    for (const tag of product.tags) {
      if (tag !== 'adjust') for (const assignment of byArtwork.get(tag) ?? []) mark(assignment, 'ARTWORK_SKU_TAG');
    }
    const metadata = new Set([...(byTitle.get(normalize(product.title)) ?? []), ...(byHandle.get(slug(product.handle)) ?? []),
      ...(byGarment.get(normalize(product.productType)) ?? []), ...matches.keys()]);
    for (const sku of metadata) {
      for (const row of sources.get(sku)!.rows) {
        const signals = shopifyMetadataSignals({ ...row, colors: row.rawColors }, product).map(signal => signal.code);
        if (slug(row.title) && slug(row.title) === slug(product.handle)) signals.push('TITLE_HANDLE_MATCH');
        if (matches.has(sku) || signals.includes('TITLE_MATCH') || signals.includes('TITLE_HANDLE_MATCH') ||
            (signals.includes('GARMENT_MATCH') && signals.includes('COLORS_MATCH') &&
             (signals.includes('VENDOR_MATCH') || signals.includes('TAG_OVERLAP')))) {
          for (const reason of signals) mark(sku, reason);
        }
      }
    }
    return matches;
  };
}
