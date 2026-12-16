import { isAbsolute } from 'node:path';
import { integer, object, onlyKeys, requiredText } from './config.js';
import { WorkerError } from './model.js';
import { mockupifyDigest, standingRegistrationScope } from './mockupify-writer-model.js';
import type { SupervisedMockupifyPlan, SupervisedSourceRow } from './mockupify-writer-model.js';
import { isRegistrationPilotSku } from './production-mockupify-registration.js';
import { masterInput } from './sheets.js';
import { shopifyGid } from './shopify-readonly.js';
import { starsRow15 } from './stars-supervised.js';

type Reader = ReturnType<typeof import('./mockupify-readonly.js').mockupifyReadOnly>;
export const standingTultexStyles: ReadonlyMap<number, string> = new Map([
  [10679, '202'], [10681, '320'], [10684, '213'], [10683, '202LS'], [10680, '235'], [10682, '320Y'],
]);

export function admissionHold(code: string, message: string): never {
  throw new WorkerError(code, message);
}

export function parseAdmissionPolicy(value: unknown, now: number) {
  const row = object(value, 'Owner standing admission policy');
  const continuous = row.schemaVersion === 3;
  const creationWindow = continuous && row.creationMode === 'owner-authorized-window-v1';
  if (row.creationMode !== undefined && !creationWindow) admissionHold('PHASE_C_POLICY_INVALID', 'Use the explicit v3 owner-authorized creation window.');

  onlyKeys(row, ['schemaVersion', 'enabled', 'owner', 'evidence', 'shopId', 'shopDomain', 'spreadsheetId',
    'observation', 'approvedAt', 'expiresAt', ...(continuous ? ['creationMode'] : ['maxProducts']), 'templates'], 'Owner standing admission policy');
  const approvedAt = integer(row.approvedAt, 'Policy approval time', 1, now);
  const expiresAt = creationWindow && row.expiresAt === undefined ? Number.MAX_SAFE_INTEGER :
    integer(row.expiresAt, 'Policy expiration', now + 1, creationWindow ? Number.MAX_SAFE_INTEGER : approvedAt + 7 * 86_400_000);
  const shopDomain = requiredText(row.shopDomain, 'Connected Shopify domain');
  const observation = requiredText(row.observation, 'Independent shop observation path');
  if ((!continuous && row.schemaVersion !== 2) || row.enabled !== true || row.spreadsheetId !== masterInput.spreadsheetId ||
      !/^[a-z0-9-]+\.myshopify\.com$/u.test(shopDomain) || !isAbsolute(observation) ||
      !Array.isArray(row.templates) || !row.templates.length || row.templates.length > (continuous ? 6 : 5)) {
    admissionHold('PHASE_C_POLICY_INVALID', 'Enable a bounded standing policy for the exact shop, Master Input spreadsheet, and reviewed templates.');
  }
  const templates = row.templates.map(value => {
    const rule = object(value, 'Reviewed template');
    onlyKeys(rule, ['id', 'garment', 'price', 'metadataDigest', 'metadataEvidence'], 'Reviewed template');
    const price = requiredText(rule.price, 'Approved retail price');
    const metadataDigest = requiredText(rule.metadataDigest, 'Reviewed template metadata digest');
    if (!/^(?:0|[1-9]\d{0,6})\.\d{2}$/u.test(price) || price === '0.00' ||
        !/^[a-f0-9]{64}$/u.test(metadataDigest)) {
      admissionHold('PHASE_C_POLICY_INVALID', 'Supply a positive approved price and reviewed template metadata digest.');
    }
    const metadataEvidence = rule.metadataEvidence === undefined ? undefined : requiredText(rule.metadataEvidence, 'Template evidence path');
    if (metadataEvidence && !isAbsolute(metadataEvidence)) admissionHold('PHASE_C_POLICY_INVALID', 'Use an absolute template evidence path.');
    return { ...(metadataEvidence ? { metadataEvidence } : {}), id: integer(rule.id, 'Mockupify template ID', 1, Number.MAX_SAFE_INTEGER),
      garment: requiredText(rule.garment, 'Exact Master Input garment'), price, metadataDigest };
  });
  if (new Set(templates.map(template => template.garment)).size !== templates.length ||
      new Set(templates.map(template => template.id)).size !== templates.length) {
    admissionHold('PHASE_C_POLICY_INVALID', 'Standing template assignments must be unique.');
  }
  const scope = { shopId: shopifyGid(row.shopId, 'Shop'), shopDomain, spreadsheetId: masterInput.spreadsheetId };
  const grant = { ...scope,
    owner: requiredText(row.owner, 'Approving owner'), evidence: requiredText(row.evidence, 'Authorization reference'),
    maxProducts: continuous ? 1 : integer(row.maxProducts, 'Total newly admitted products for this policy', 1, 3), templates };
  // Renewal keeps the admission count and existing journals under the same grant.
  const quotaScope = templates.map(({ metadataEvidence, metadataDigest, ...rule }) => metadataEvidence ?
    { ...rule, metadataSource: 'reviewed_evidence' } : { ...rule, metadataDigest });
  return { ...grant, continuous, creationWindow, approvedAt, expiresAt, observation, digest: continuous ? mockupifyDigest({ ...scope, schemaVersion: 3 }) :
    mockupifyDigest({ ...grant, templates: quotaScope }) };
}

export type AdmissionPolicy = ReturnType<typeof parseAdmissionPolicy>;

export function standingRowAdmission(policy: AdmissionPolicy, source: SupervisedSourceRow) {
  const { productSku, artworkSku } = source;
  if (source.sourceRow < 12 || productSku === starsRow15.productSku || source.completion !== null) {
    return { issue: 'PHASE_C_PROTECTED_SOURCE_ROW' } as const;
  }
  if (productSku && isRegistrationPilotSku(productSku)) return { issue: 'PHASE_C_RESERVED_REGISTRATION_SKU' } as const;
  if (!productSku || !artworkSku || !/^[A-Za-z0-9_-]+$/u.test(productSku) || !/^[A-Za-z0-9_-]+$/u.test(artworkSku) ||
      !productSku.startsWith(artworkSku + '-') || !source.title?.trim() || !source.description?.trim() ||
      !source.vendor?.trim() || !source.sheetArtworkName?.trim()) {
    return { issue: 'PHASE_C_INVALID_SOURCE_ROW' } as const;
  }
  const template = policy.templates.find(rule => rule.garment === source.garment);
  if (!template) return { issue: 'PHASE_C_UNSUPPORTED_GARMENT' } as const;
  if (policy.creationWindow && (!standingTultexStyles.has(template.id) ||
      productSku !== `${artworkSku}-${standingTultexStyles.get(template.id)}`)) {
    return { issue: 'PHASE_C_GARMENT_SKU_MISMATCH' } as const;
  }
  return { template } as const;
}

export function admissionTemplate(policy: AdmissionPolicy, source: SupervisedSourceRow) {
  return standingRowAdmission(policy, source).template;
}

export function assertStandingAdmissionPlan(policy: AdmissionPolicy, plan: SupervisedMockupifyPlan) {
  const template = admissionTemplate(policy, plan.source);
  if (!template || plan.productionRow?.registrationScope !== standingRegistrationScope ||
      (plan.productionRow.continuousCreation === true) !== policy.continuous ||
      plan.productionRow.standingPolicyDigest !== policy.digest || template.id !== plan.correlation.mockupifyTemplateId ||
      plan.review.shop.id !== policy.shopId || plan.review.shop.domain !== policy.shopDomain ||
      !plan.catalogColors.length || plan.catalogColors.some(color => color.price !== template.price)) {
    admissionHold('PHASE_C_POLICY_PLAN_MISMATCH', 'The current standing grant must cover the exact registered source, shop, template, and prices.');
  }
}

type TemplateReview = Awaited<ReturnType<Reader['listProductsForExportReview']>>;

export function inspectStandingTemplateMetadata(result: TemplateReview, id: number) {
  const matches = result.catalog.filter(entry => entry.id === id);
  const template = matches.length === 1 ? matches[0]! : null;
  const fields = template ? result.templateFields : null;
  const descriptionState = fields?.description === '' ? 'empty' : typeof fields?.description === 'string' ? 'nonempty' :
    fields?.fields.includes('description') ? 'invalid' : 'unavailable';
  const tags = fields?.tags ?? null;
  const blockers = [];
  if (!template || template.library) blockers.push('INSTALLED_TEMPLATE_REQUIRED');
  if (descriptionState !== 'empty') blockers.push('TEMPLATE_DESCRIPTION_NOT_VERIFIED_EMPTY');
  if (!tags || !tags.includes('adjust') || new Set(tags).size !== tags.length ||
      tags.some(tag => !tag || tag.trim() !== tag)) blockers.push('TEMPLATE_TAGS_NOT_VERIFIED');

  const metadata = template && tags && !blockers.length ?
    { id, title: template.title, type: template.type, description: '', tags: [...tags].sort() } : null;
  return { template, matchCount: matches.length, providerFields: fields?.fields ?? [], declaredTags: tags,
    descriptionState, standingMetadataBlockers: blockers,
    ...(metadata ? { standingMetadata: { ...metadata, digest: mockupifyDigest(metadata) } } : {}) };
}

export function reviewedTemplateMetadata(result: TemplateReview, id: number) {
  const { standingMetadata, standingMetadataBlockers } = inspectStandingTemplateMetadata(result, id);
  if (!standingMetadata) {
    admissionHold('PHASE_C_TEMPLATE_METADATA_UNVERIFIED',
      'Standing projection requires one installed template, a verified empty description, and known unique tags including adjust. ' +
      'See mockupify-template-review for missing evidence (' + standingMetadataBlockers.join(', ') + ').');
  }
  return standingMetadata;
}
