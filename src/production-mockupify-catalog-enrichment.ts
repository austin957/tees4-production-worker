import { verifyCatalogRetailPrices } from './production-retail-price-approval.js';
import { supplierColorKey } from './production-supplier-color-mapping.js';
import type { VerifiedSupplierColors } from './production-supplier-color-mapping.js';
import { mockupifyDigest } from './mockupify-writer-model.js';
import type { SupervisedSourceRow } from './mockupify-writer-model.js';
import { readApprovedMockupifyConfig } from './mockupify-preparation.js';
import type { mockupifyReadOnly } from './mockupify-readonly.js';
import type { planMockupifyDispatchHandoffs } from './production-mockupify-dispatch-plan.js';

type Handoff = ReturnType<typeof planMockupifyDispatchHandoffs>;
type Catalog = Awaited<ReturnType<ReturnType<typeof mockupifyReadOnly>['listProducts']>>;

/**
 * Catalog-first enrichment. Source/garment comes from Master Input; available
 * sizes, catalog prices and Mockupify color IDs come from the authenticated
 * current Mockupify catalog. Supplier numeric color codes are never guessed.
 * This is NOT retail-price or product-export authorization.
 */
export function enrichMockupifyCatalogHandoffs(handoff: Handoff, rows: SupervisedSourceRow[], catalog: Catalog,
  verifiedSupplierColors: VerifiedSupplierColors = new Map(), retailApprovals: ReadonlyMap<string, string> = new Map()) {
  const approved = readApprovedMockupifyConfig();
  const products = handoff.items.filter(item =>
    item.decision === 'MOCKUP_ASSET_READY_FOR_WRITER_INTEGRATION' && item.productSku && item.artworkSku);
  const results = products.map(item => {
    const matches = rows.filter(row => row.productSku === item.productSku);
    const row = matches.length === 1 ? matches[0] : null;
    const blockers: string[] = [];
    if (!row || row.artworkSku !== item.artworkSku || row.completion !== null) blockers.push('MASTER_INPUT_ROW_UNVERIFIED');
    const mapping = row ? approved.config.mappings.find(entry => entry.garment === row.garment) : undefined;
    if (!mapping) blockers.push('APPROVED_TEMPLATE_MAPPING_REQUIRED');
    const templates = mapping ? catalog.filter(template => template.id === mapping.templateId) : [];
    const template = templates.length === 1 ? templates[0] : null;
    if (!template || template.library !== false || template.title !== mapping?.templateTitle ||
      template.type !== mapping?.templateType) blockers.push('MOCKUPIFY_TEMPLATE_CATALOG_MISMATCH');

    const requestedColors = row?.rawColors?.split(',').map(color => color.trim()) ?? [];
    if (!requestedColors.length || requestedColors.some(color => !color) ||
        new Set(requestedColors).size !== requestedColors.length) blockers.push('MASTER_INPUT_COLOR_SELECTION_INVALID');
    const selected = requestedColors.map(name => {
      const numeric = /^\d+$/u.test(name);
      const verified = numeric && template ? verifiedSupplierColors.get(supplierColorKey(template.id, name)) : undefined;
      if (numeric && !verified) {
        blockers.push('SUPPLIER_COLOR_CODE_MAPPING_REQUIRED');
        return null;
      }
      const resolvedName = verified?.mockupifyColorName ?? name;
      const found = template?.colors.filter(color => color.name === resolvedName) ?? [];
      if (found.length !== 1) {
        blockers.push('MOCKUPIFY_COLOR_NOT_UNIQUE_OR_UNAVAILABLE');
        return null;
      }
      const color = found[0]!;
      if (!color.sizes.length || new Set(color.sizes).size !== color.sizes.length ||
          color.sizes.some(size => !size.trim()) ||
          !/^\d+(?:\.\d{1,2})?$/u.test(color.price)) blockers.push('MOCKUPIFY_COLOR_CATALOG_INVALID');
      return { name: color.name, mockupifyColorId: color.id, sizes: color.sizes,
        catalogPrice: color.price, evidence: verified
          ? `Mockupify live catalog; supplier code ${name} independently reviewed by ${verified.approvedBy}: ${verified.evidence}`
          : 'Mockupify authenticated live template catalog' };
    }).filter((value): value is NonNullable<typeof value> => value !== null);
    // Live Mockupify catalog prices are distinct from verified Tees-4 retail prices.
    // A complete catalog mapping can proceed to pricing/Phase C verification,
    // but cannot authorize batch/upload/export operations by itself.
    const unique = [...new Set(blockers)];
    const retail = verifyCatalogRetailPrices(item.productSku!, selected, retailApprovals);
    return {
      productSku: item.productSku, artworkSku: item.artworkSku,
      garment: row?.garment ?? null, sourceRow: row?.sourceRow ?? null,
      template: template ? { id: template.id, title: template.title, type: template.type } : null,
      requestedSupplierCodes: requestedColors.filter(color => /^\d+$/u.test(color)),
      colorChoices: template ? template.colors.map(color => ({ id: color.id, name: color.name })) : [],
      colors: selected, retailPriceVerification: retail, catalogVariantCount: selected.reduce((total, color) => total + color.sizes.length, 0),
      mockup: item.mockup, mockupAssetProof: item.mockupAssetProof,
      correlation: item.correlation,
      status: unique.length ? 'HOLD_CATALOG_REVIEW' as const : retail.status === 'RETAIL_VERIFIED' ?
        'RETAIL_APPROVED_AWAITING_PHASE_C' as const : 'CATALOG_RESOLVED_AWAITING_RETAIL_AND_PHASE_C' as const,
      blockers: unique.length ? unique : retail.status === 'RETAIL_VERIFIED' ?
        ['FRESH_PHASE_C_VERIFICATION_REQUIRED'] :
        [retail.status === 'RETAIL_CATALOG_PRICE_MISMATCH' ? 'RETAIL_CATALOG_PRICE_MISMATCH' : 'RETAIL_PRICING_POLICY_REQUIRED',
          'FRESH_PHASE_C_VERIFICATION_REQUIRED'],
      externalWrites: 0,
    };
  });
  const mappingNeeds = new Map<string, { garment: string; templateId: number; code: string; productSkus: string[]; choices: { id: number; name: string }[] }>();
  for (const item of results) {
    if (!item.template || !item.garment) continue;
    for (const code of item.requestedSupplierCodes) {
      const key = supplierColorKey(item.template.id, code);
      if (verifiedSupplierColors.has(key)) continue;
      const existing = mappingNeeds.get(key);
      if (existing) { if (item.productSku && !existing.productSkus.includes(item.productSku)) existing.productSkus.push(item.productSku); }
      else mappingNeeds.set(key, { garment: item.garment, templateId: item.template.id, code,
        productSkus: item.productSku ? [item.productSku] : [], choices: item.colorChoices });
    }
  }
  return {
    schemaVersion: 1, mode: 'read_only', executionAuthorized: false,
    stage: 'mockupify_catalog_enrichment',
    supplierColorMappingRequired: [...mappingNeeds.values()],
    mappingFingerprint: approved.approval.fingerprint,
    digest: mockupifyDigest(results),
    summary: {
      mapped: results.filter(item => item.status !== 'HOLD_CATALOG_REVIEW').length,
      retailApproved: results.filter(item => item.status === 'RETAIL_APPROVED_AWAITING_PHASE_C').length,
      blocked: results.filter(item => item.status === 'HOLD_CATALOG_REVIEW').length,
    }, results,
  };
}
