import { isDeepStrictEqual } from 'node:util';
import { mockupifyInitialSku } from './mockupify-writer-model.js';
import type { DispatchEvidence } from './production-registry.js';
import { verifyHextom } from './shopify-hextom.js';
import type { ProductRead } from './shopify-readonly.js';

export const actions = {
  AWAITING_SOURCE: 'Resolve missing Master Input artwork or assignment evidence.',
  AWAITING_EXPORT: 'Prepare a read-only Mockupify plan and verify export provenance before any dispatch.',
  AWAITING_BINDING: 'Review independent export and Master Input evidence for an owner-confirmed Shopify binding.',
  PRE_HEXTOM: 'Review exact variant SKUs and the required preparation before Hextom.',
  HEXTOM_PENDING: 'Wait for Hextom and rediscover with an independent Shopify readback.',
  POST_HEXTOM_REVIEW: 'Review the tag, column I, and variant exceptions with the operator.',
  SKU_RECOVERY_REQUIRED: 'Review per-variant SKU corrections and reconcile any prior dispatch before considering recovery.',
  COMPLETED: 'Verify continued completion with read-only Shopify discovery as needed.',
  MANUAL_REVIEW: 'Resolve the listed evidence conflicts before advancing the item.',
} as const;

export type ProductionState = keyof typeof actions;
export type Finding = { state: ProductionState; issues: string[] };
export const finding = (state: ProductionState, ...issues: string[]): Finding => ({ state, issues });

type Comparison = ReturnType<typeof verifyHextom>;

function variantIdentities(product: ProductRead, check: Comparison) {
  const [color, size] = product.options.slice().sort((a, b) => a.position - b.position);
  if (product.options.length !== 2 || color?.position !== 1 || color.name !== 'Color' ||
      size?.position !== 2 || size.name !== 'Size' || !check.variants.length ||
      check.duplicateVariantIds.length || check.duplicateExpectedSkus.length) return null;
  const identities: [string, string, string][] = [];
  for (const [index, variant] of check.variants.entries()) {
    const { id, option1, option2 } = variant;
    if (!id || !/^gid:\/\/shopify\/ProductVariant\/[1-9][0-9]*$/.test(id) || !option1 || !option2 ||
        product.variants[index]?.selectedOptions.length !== 2 ||
        !color.values.includes(option1) || !size.values.includes(option2)) return null;
    identities.push([id, option1, option2]);
  }
  return identities.sort(([a], [b]) => a.localeCompare(b));
}

export function verifiedBoundVariantIds(product: ProductRead, approvedSnapshot: ProductRead, comparison: Comparison, base: string) {
  const current = variantIdentities(product, comparison);
  const approved = variantIdentities(approvedSnapshot, verifyHextom(approvedSnapshot, base));
  return current !== null && approved !== null && isDeepStrictEqual(current, approved) ? current.map(([id]) => id) : null;
}

export function classifyBoundProduct(evidence: {
  product: ProductRead;
  approvedSnapshot: ProductRead;
  base: string;
  completion: string | null;
  liveSource: boolean;
  designId: number | null;
  colorPolicy?: boolean;
  dispatches: DispatchEvidence[];
}) {
  const { product, approvedSnapshot, base, completion, liveSource, designId, dispatches } = evidence;
  const comparison = verifyHextom(product, base);
  const { counts, issues, variantCount, hasAdjustTag, variants } = comparison;
  const verifiedIds = verifiedBoundVariantIds(product, approvedSnapshot, comparison, base);
  const variantIds = verifiedIds ?? [];
  if (evidence.colorPolicy) {
    const rows = variants.map(v => {
      const expectedSku = v.option1 ? base + '-' + v.option1 : null;
      return { ...v, expectedSku, status: expectedSku && v.currentSku === expectedSku ?
        'TRANSFORMED' as const : 'UNEXPECTED_SKU' as const };
    });
    const valid = verifiedIds && product.status === 'ACTIVE' && !hasAdjustTag && completion === 'Yes' &&
      !dispatches.some(d => !d.settled) && rows.every(v => v.status === 'TRANSFORMED');
    return { finding: valid ? finding('COMPLETED') : finding('MANUAL_REVIEW', 'STANDING_BINDING_CHANGED'), variantIds, variants: rows };
  }
  const classify = () => {
    if (!verifiedIds) {
      return finding('MANUAL_REVIEW', 'VARIANT_ID_OR_COLOR_SIZE_CHANGED', ...issues);
    }
    if (dispatches.some(dispatch => !dispatch.settled)) return finding('MANUAL_REVIEW', 'UNRESOLVED_SKU_DISPATCH', ...issues);
    if (comparison.status === 'VERIFIED_COMPLETE' && !hasAdjustTag) return finding('COMPLETED');
    if (dispatches.some(dispatch => dispatch.kind === 'recovery')) return finding('MANUAL_REVIEW', 'RECOVERY_DISPATCH_ALREADY_CLAIMED', ...issues);
    if (product.status !== 'ACTIVE') return finding('MANUAL_REVIEW', 'SHOPIFY_PRODUCT_NOT_ACTIVE', ...issues);
    if (completion !== null && completion !== 'Yes') return finding('MANUAL_REVIEW', 'INVALID_COLUMN_I', ...issues);

    const initialOrFinal = counts.INITIAL + counts.TRANSFORMED === variantCount;
    if (hasAdjustTag && counts.TRANSFORMED === variantCount) return finding('POST_HEXTOM_REVIEW', 'ADJUST_REMAINS_ON_FINAL_SKUS');
    if (hasAdjustTag && initialOrFinal && completion === 'Yes') return finding('HEXTOM_PENDING', ...issues);
    if (hasAdjustTag && counts.TRANSFORMED > 0 && initialOrFinal) {
      return finding('POST_HEXTOM_REVIEW', 'COLUMN_I_READINESS_UNCONFIRMED', ...issues);
    }

    const mockupifyInitial = designId !== null && variants.every(variant =>
      variant.currentSku === mockupifyInitialSku(designId, variant.option1!, variant.option2!));
    if (hasAdjustTag && completion === null && (counts.INITIAL + counts.MISSING_SKU === variantCount || mockupifyInitial)) {
      if (dispatches.length) return finding('MANUAL_REVIEW', 'INITIAL_DISPATCH_ALREADY_CLAIMED', ...issues);
      if (!liveSource) return finding('MANUAL_REVIEW', 'LIVE_SOURCE_REQUIRED_FOR_PREPARATION', ...issues);
      return finding('PRE_HEXTOM', ...(mockupifyInitial ? ['VERIFIED_MOCKUPIFY_INITIAL_SKUS'] : issues));
    }
    if (hasAdjustTag && completion === 'Yes') return finding('POST_HEXTOM_REVIEW', 'COLUMN_I_YES_WITH_SKU_EXCEPTIONS', ...issues);
    if (hasAdjustTag) return finding('MANUAL_REVIEW', 'UNCONFIRMED_PRE_HEXTOM_SKUS', ...issues);

    const repeatedMockupify = designId !== null && variants.some(variant =>
      variant.currentSku === `${mockupifyInitialSku(designId, variant.option1!, variant.option2!)}-${variant.option1}-${variant.option2}`);
    const processingEvidence = completion === 'Yes' || counts.TRANSFORMED > 0 || counts.DUPLICATE_TRANSFORMATION > 0 || repeatedMockupify;
    if (!processingEvidence) return finding('MANUAL_REVIEW', 'HEXTOM_STAGE_UNCONFIRMED', ...issues);
    if (counts.UNEXPECTED_SKU || counts.DUPLICATE_TRANSFORMATION || counts.MISSING_SKU) {
      return finding('SKU_RECOVERY_REQUIRED', ...(repeatedMockupify ? ['REPEATED_MOCKUPIFY_SUFFIX'] : []), ...issues);
    }
    return finding('POST_HEXTOM_REVIEW', ...issues);
  };
  return { finding: classify(), variantIds, variants };
}
