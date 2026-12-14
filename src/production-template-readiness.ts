import { asWorkerError, WorkerError } from './model.js';
import { readApprovedMockupifyConfig } from './mockupify-preparation.js';
import { inspectStandingTemplateMetadata, standingTultexStyles } from './production-admission-policy.js';
import type { AdmissionPolicy } from './production-admission-policy.js';
import type { VerifiedSupplierColors } from './production-supplier-color-mapping.js';
import { templateCatalogDigest, templateSupplierMappingsDigest } from './production-template-evidence.js';
import type { TemplateReview } from './production-template-evidence.js';

const approvedRetail = new Map([
  [10679, '19.99'], [10681, '33.99'], [10684, '18.99'], [10683, '21.99'], [10680, '17.99'], [10682, '29.99'],
]);

export function assertScheduledTemplateSet(policy: AdmissionPolicy) {
  const approved = readApprovedMockupifyConfig().config.mappings;
  if (!policy.creationWindow || policy.templates.length !== standingTultexStyles.size || policy.templates.some(rule =>
    !rule.metadataEvidence || !standingTultexStyles.has(rule.id) || !approved.some(mapping => mapping.templateId === rule.id && mapping.garment === rule.garment))) {
    throw new WorkerError('PHASE_C_SIX_TEMPLATE_POLICY_REQUIRED', 'Authorize all six exact Tultex garment and installed template pairs before scheduling.');
  }
  if (policy.templates.some(rule => rule.price !== approvedRetail.get(rule.id))) {
    throw new WorkerError('PHASE_C_SCHEDULED_RETAIL_MISMATCH', 'Match all six owner-approved retail prices before scheduling.');
  }
}

export async function reviewTemplateReadiness(policy: AdmissionPolicy, colors: VerifiedSupplierColors, options: {
  read: (id: number) => Promise<TemplateReview>;
  verifyMetadata: (live: TemplateReview, rule: AdmissionPolicy['templates'][number]) => Promise<unknown>;
}) {
  const approved = readApprovedMockupifyConfig().config.mappings;
  let policyIssue: string | null = null;
  try { assertScheduledTemplateSet(policy); }
  catch (error) { policyIssue = asWorkerError(error).code; }
  const templates = [];
  for (const [id, style] of standingTultexStyles) {
    const mapping = approved.find(entry => entry.templateId === id)!;
    const rule = policy.templates.find(entry => entry.id === id && entry.garment === mapping.garment);
    const blockers: string[] = rule ? [] : ['PHASE_C_TEMPLATE_RULE_REQUIRED'];
    if (rule && !rule.metadataEvidence) blockers.push('PHASE_C_TEMPLATE_APPROVAL_REQUIRED');
    const base = { templateId: id, style, garment: mapping.garment, approvedRetail: rule?.price ?? null, blockers,
      supplierColorMappingsDigest: templateSupplierMappingsDigest(id, colors) };
    try {
      const live = await options.read(id);
      const { template, providerFields, descriptionState, standingMetadata, standingMetadataBlockers } = inspectStandingTemplateMetadata(live, id);
      if (!template || template.library || template.title !== mapping.templateTitle || template.type !== mapping.templateType) {
        blockers.push('PHASE_C_INSTALLED_TEMPLATE_MISMATCH');
        templates.push({ ...base, providerFields });
        continue;
      }
      let verifiedMetadataDigest: string | null = null;
      if (rule) {
        try {
          await options.verifyMetadata(live, rule);
          verifiedMetadataDigest = rule.metadataDigest;
        } catch (error) { blockers.push(asWorkerError(error).code); }
      }
      const supplierColors = [...colors.values()].filter(color => color.templateId === id).sort((a, b) => a.code.localeCompare(b.code)).map(color => {
        const matches = template.colors.filter(entry => entry.name === color.mockupifyColorName);
        const option = matches.length === 1 ? matches[0] : undefined;
        const issue = !option || !option.sizes.length ? 'SUPPLIER_COLOR_UNAVAILABLE' :
          live.catalog.flatMap(entry => entry.colors).filter(entry => entry.id === option.id).length !== 1 ? 'SUPPLIER_COLOR_ID_AMBIGUOUS' :
          !rule || option.price !== rule.price ? 'RETAIL_CATALOG_PRICE_MISMATCH' : null;
        return { code: color.code, name: color.mockupifyColorName, colorId: option?.id ?? null,
          catalogPrice: option?.price ?? null, sizes: option?.sizes ?? [], issue };
      });
      if (!supplierColors.some(color => color.issue === null)) blockers.push('PHASE_C_VERIFIED_SUPPLIER_COLOR_REQUIRED');
      templates.push({ ...base, providerFields, descriptionState, providerMetadataBlockers: standingMetadataBlockers,
        providerMetadataDigest: standingMetadata?.digest ?? null, catalogDigest: templateCatalogDigest(template),
        verifiedMetadataDigest, catalogPrices: [...new Set(template.colors.map(color => color.price))].sort(), supplierColors });
    } catch (error) {
      blockers.push(asWorkerError(error).code);
      templates.push(base);
    }
  }
  return { mode: 'read_only', executionAuthorized: false, ready: !policyIssue && templates.every(row => !row.blockers.length),
    policyIssue, templates };
}
