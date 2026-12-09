import { integer, object, onlyKeys, requiredText } from './config.js';
import type { MockupifyJournal, StarsProviderObservation } from './mockupify-writer-model.js';
import { mockupifyDigest } from './mockupify-writer-model.js';
import { WorkerError } from './model.js';
import { artworkVariations } from './production-artwork-config.js';
import type { ArtworkVariation } from './production-artwork-config.js';
import { parseStarsObservation } from './stars-supervised.js';
import { masterInput } from './sheets.js';

const minute = 60_000;
const followUps = ['7216454957-202LS', '2874528761-235', '2874528761-320Y'];

const invalid = (message: string): never => {
  throw new WorkerError('GENERAL_POLICY_INVALID', message);
};

export function readGeneralPolicy(value: unknown, now: number) {
  const row = object(value, 'Owner general product admission policy');
  onlyKeys(row, ['schemaVersion', 'enabled', 'owner', 'evidence', 'approvedAt', 'expiresAt', 'spreadsheetId', 'tab', 'shopId',
    'shopDomain', 'mockupifyAccount', 'artworkScope', 'colorMappingDigest', 'templateMappingDigest', 'limits', 'products', 'verifiedFollowUps'], 'General policy');
  if (row.enabled !== true || row.schemaVersion !== 1 || row.spreadsheetId !== masterInput.spreadsheetId || row.tab !== masterInput.tab ||
      row.artworkScope !== 'configured-original-pins' || !Array.isArray(row.products) || !row.products.length || row.products.length > 20 ||
      !Array.isArray(row.verifiedFollowUps) || row.verifiedFollowUps.length !== followUps.length) {
    return invalid('Bind the policy to the authoritative sheet, exact artwork scope, garment pricing and verified limited rollout.');
  }
  const approvedAt = integer(row.approvedAt, 'Approval time', 1, now);
  const expiresAt = integer(row.expiresAt, 'Policy expiration', now + 1, approvedAt + 7 * 24 * 60 * minute);
  const limits = object(row.limits, 'Cycle limits');
  onlyKeys(limits, ['admit', 'operations', 'outstanding'], 'Cycle limits');
  const products = row.products.map(item => {
    const rule = object(item, 'Approved garment and retail rule');
    onlyKeys(rule, ['garment', 'templateId', 'variation', 'retail', 'titleSuffix', 'templateTags', 'descriptionMode', 'evidence'], 'Garment and retail rule');
    const variation = artworkVariations.find(candidate => candidate === rule.variation);
    if (!variation || typeof rule.retail !== 'string' || !/^(?:0|[1-9]\d{0,5})\.\d{2}$/u.test(rule.retail) ||
        Number(rule.retail) <= 0 || typeof rule.titleSuffix !== 'string' || rule.titleSuffix !== rule.titleSuffix.trim() ||
        !Array.isArray(rule.templateTags) || rule.descriptionMode !== 'uploaded_design_only') return invalid('Supply an exact price, garment variation and verified template title/tags.');
    const templateTags = rule.templateTags.map(tag => requiredText(tag, 'Exact template tag'));
    if (new Set(templateTags).size !== templateTags.length || !templateTags.includes('adjust')) {
      return invalid('Verify unique template tags including the exact adjust tag for the SKU handoff.');
    }
    return { garment: requiredText(rule.garment, 'Exact Master Input garment'),
      templateId: integer(rule.templateId, 'Mockupify template ID', 1, Number.MAX_SAFE_INTEGER),
      variation, retail: rule.retail, titleSuffix: rule.titleSuffix, templateTags,
      evidence: requiredText(rule.evidence, 'Owner pricing and output policy evidence') };
  });
  if (new Set(products.map(rule => rule.garment)).size !== products.length) return invalid('Approve one rule per exact garment.');
  const verifiedFollowUps = row.verifiedFollowUps.map(item => {
    const proof = object(item, 'Verified limited rollout product');
    onlyKeys(proof, ['sku', 'exportId', 'productGid'], 'Verified limited rollout product');
    const sku = requiredText(proof.sku, 'Verified follow-up SKU');
    return { sku, exportId: integer(proof.exportId, 'Mockupify export ID', 1, Number.MAX_SAFE_INTEGER),
      productGid: gid(proof.productGid, 'Product') };
  });
  if (!followUps.every(sku => verifiedFollowUps.some(proof => proof.sku === sku)) ||
      new Set(verifiedFollowUps.map(proof => proof.productGid)).size !== followUps.length ||
      new Set(verifiedFollowUps.map(proof => proof.exportId)).size !== followUps.length) {
    return invalid('Bind all three independently verified follow-up products and exports.');
  }
  const shopDomain = requiredText(row.shopDomain, 'Shopify shop domain');
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/u.test(shopDomain)) return invalid('Supply the exact Shopify myshopify.com domain.');
  return {
    owner: requiredText(row.owner, 'Approving owner'), evidence: requiredText(row.evidence, 'Owner authorization evidence'),
    approvedAt, expiresAt, shopId: gid(row.shopId, 'Shop'), shopDomain,
    mockupifyAccount: requiredText(row.mockupifyAccount, 'Approved Mockupify account reference'),
    colorMappingDigest: sha(row.colorMappingDigest), templateMappingDigest: sha(row.templateMappingDigest),
    limits: { admit: integer(limits.admit, 'Maximum new admissions', 1, 10),
      operations: integer(limits.operations, 'Maximum provider operations', 1, 10),
      outstanding: integer(limits.outstanding, 'Maximum concurrent incomplete products', 1, 30) },
    products, verifiedFollowUps,
  };
}

function gid(value: unknown, type: 'Shop' | 'Product') {
  const result = requiredText(value, 'Exact Shopify GID');
  if (!new RegExp(`^gid://shopify/${type}/[1-9]\\d*$`, 'u').test(result)) return invalid('Supply an exact Shopify GID.');
  return result;
}

function sha(value: unknown) {
  const result = requiredText(value, 'Approved mapping digest');
  if (!/^[a-f0-9]{64}$/u.test(result)) return invalid('Supply a reviewed SHA-256 mapping digest.');
  return result;
}

export type GeneralPolicy = ReturnType<typeof readGeneralPolicy>;
export type GeneralProductRule = GeneralPolicy['products'][number];

export function generalRule(policy: GeneralPolicy, garment: string | null, template: number, variation: ArtworkVariation) {
  const rule = policy.products.find(entry => entry.garment === garment);
  if (!rule || rule.templateId !== template || rule.variation !== variation) {
    throw new WorkerError('GENERAL_GARMENT_OUTSIDE_POLICY', 'This garment, template and artwork variation have no standing approval.');
  }
  return rule;
}

export function generalScopeDigest(policy: GeneralPolicy, rule: GeneralProductRule) {
  return mockupifyDigest({ rule, shopId: policy.shopId, shopDomain: policy.shopDomain,
    mockupifyAccount: policy.mockupifyAccount, colorMappingDigest: policy.colorMappingDigest,
    templateMappingDigest: policy.templateMappingDigest });
}

export function generalProviderObservation(value: unknown, policy: GeneralPolicy, journal: MockupifyJournal,
  now: number, margin: number): StarsProviderObservation {
  const row = object(value, 'Independent provider and Hextom observation');
  onlyKeys(row, ['policyDigest', 'account', 'shopId', 'shopDomain', 'observedAt', 'connectionEvidence',
    'exclusiveBatchControlEvidence', 'unpublishedUntilReview', 'exclusiveNewBatchControl', 'verifiedTemplateIds', 'publication', 'hextom'], 'Independent provider observation');
  const observedAt = integer(row.observedAt, 'Provider observation time', Math.max(1, now - 15 * minute), now);
  if (row.policyDigest !== mockupifyDigest(policy) || row.account !== policy.mockupifyAccount ||
      row.shopId !== policy.shopId || row.shopDomain !== policy.shopDomain || row.unpublishedUntilReview !== true ||
      row.exclusiveNewBatchControl !== true || !Array.isArray(row.verifiedTemplateIds) ||
      !policy.products.every(rule => (row.verifiedTemplateIds as unknown[]).includes(rule.templateId))) {
    throw new WorkerError('GENERAL_PROVIDER_SCOPE', 'Refresh independent evidence for the authorized Mockupify account, shop, and exact policy.');
  }
  const observation = parseStarsObservation({
    observedAt, shopId: row.shopId, shopDomain: row.shopDomain,
    correlationId: journal.plan.correlation.correlationId, batchId: journal.batchId, designId: journal.designId,
    connectionEvidence: row.connectionEvidence, exclusiveBatchControlEvidence: row.exclusiveBatchControlEvidence,
    publication: row.publication, hextom: row.hextom,
  });
  const { publication, hextom } = observation;
  if (!publication || !hextom || publication.verifiedAt > now || hextom.verifiedAt > now ||
      now - publication.verifiedAt > 15 * minute || now - hextom.verifiedAt > 15 * minute ||
      !Number.isSafeInteger(margin) || margin < 60 || hextom.holdUntil - now <= margin * minute) {
    throw new WorkerError('GENERAL_PROVIDER_HOLD_UNVERIFIED', 'Verify zero publications and a fresh paused, empty Hextom hold covering the safety margin.');
  }
  return observation;
}
