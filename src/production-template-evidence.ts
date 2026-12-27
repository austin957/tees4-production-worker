import { isDeepStrictEqual } from 'node:util';
import { integer, object, onlyKeys, readJson, requiredText } from './config.js';
import { mockupifyDigest } from './mockupify-writer-model.js';
import { mockupifyCorrelation, readApprovedMockupifyConfig } from './mockupify-preparation.js';
import { matchesInitialDescription } from './mockupify-description.js';
import { handoffSnapshotDigest, verifiedExport } from './mockupify-sku-replacement.js';
import { WorkerError } from './model.js';
import { shopifyGid } from './shopify-readonly.js';
import type { ProductRead } from './shopify-readonly.js';
import { MockupifyReadFailure, type mockupifyReadOnly } from './mockupify-readonly.js';
import type { Store } from './store.js';
import type { AdmissionPolicy } from './production-admission-policy.js';
import { standingTultexStyles } from './production-admission-policy.js';
import type { VerifiedSupplierColors } from './production-supplier-color-mapping.js';
import { masterInput } from './sheets.js';

type Reader = ReturnType<typeof mockupifyReadOnly>;
export type TemplateReview = Awaited<ReturnType<Reader['listProductsForExportReview']>>;

// PR 35, decisions 8109719745 and 8110066219. Exact metadata includes the supplier and catalog digests.
export const hoodiePlacement = '9a414697e9043985f0ff121fa73a2bd025ace987bd4d564424d321994699ec98';
const standingMetadata = new Map([
  [10681, '81bba3441f9962ac8af4cf7119f7dd3cc1b3e962f6746148679fbad0c5c8d9ee'],
  [10679, 'f0c111e6fc212f3dd56dc5b7387d747f3b916681c6f2ec6235802c2f660ef6b7'],
  [10680, 'fb6d1566d3656785c5197e21632db0e2c2084fa53fbfeca9de9d22159f52d9a2'],
  [10682, '5440543d2dc1d48d415b4ec34c282f9d23c87b6999fa4e13396794998cf7ef41'],
  [10683, '8c36584860e3721cda1603945699a52e578c98bb3c1a1740559077e9f99ecb18'],
  [10684, '731e838996a9902ba2184478584247719bd15ddfe8bd9e2c3d0ded5261250286'],
]);

export function matchesStandingTemplate(id: number, digest: string) {
  return standingMetadata.get(id) === digest;
}

const week = 7 * 86_400_000;

function hold(message: string): never {
  throw new WorkerError('PHASE_C_TEMPLATE_EVIDENCE_INVALID', message);
}

export function templateCatalogDigest(template: TemplateReview['catalog'][number]) {
  return mockupifyDigest({ ...template,
    colors: template.colors.map(color => ({ ...color, sizes: [...color.sizes].sort() })).sort((a, b) => a.id - b.id),
  });
}

export function readTemplateEvidence(path: string, now: number, standingWindow = false) {
  const row = object(readJson(path, 'Owner-reviewed template evidence'), 'Owner-reviewed template evidence');
  const dashboardOnly = row.schemaVersion === 2;
  onlyKeys(row, ['schemaVersion', 'shopId', 'shopDomain', 'templateId', 'garment', 'title', 'type', 'description', 'tags',
    'titleProjection', 'catalogDigest', 'dashboard', 'review',
    ...(dashboardOnly ? ['retailPrice', 'supplierColorMappingsDigest'] : ['reference', 'grantApprovedAt'])], 'Owner-reviewed template evidence');
  const grantApprovedAt = dashboardOnly ? 1 : integer(row.grantApprovedAt, 'Standing grant approval time', 1, now);
  const dashboard = object(row.dashboard, 'Template dashboard observation');
  onlyKeys(dashboard, ['observedAt', 'reference', ...(dashboardOnly ? ['verifiedBy', 'livePublications', 'stagedPublications'] : [])], 'Template dashboard observation');
  const observedAt = integer(dashboard.observedAt, 'Template dashboard observation time', grantApprovedAt, now);
  const review = object(row.review, 'Template owner review');
  onlyKeys(review, ['by', 'evidence', 'reviewedAt', 'expiresAt'], 'Template owner review');
  const reviewedAt = integer(review.reviewedAt, 'Template review time', observedAt, now);
  const shopDomain = requiredText(row.shopDomain, 'Shopify domain');
  const catalogDigest = requiredText(row.catalogDigest, 'Reviewed template catalog digest');
  if ((row.schemaVersion !== 1 && !dashboardOnly) || row.description !== '' || row.titleProjection !== 'design_title_then_template_title' ||
      !/^[a-z0-9-]+\.myshopify\.com$/u.test(shopDomain) || !/^[a-f0-9]{64}$/u.test(catalogDigest) ||
      !Array.isArray(row.tags) || !row.tags.includes('adjust') || new Set(row.tags).size !== row.tags.length ||
      row.tags.some(tag => typeof tag !== 'string' || !tag || tag.trim() !== tag || tag.includes(','))) {
    hold('Require an exact template declaration, catalog digest and supported title projection.');
  }
  const record = {
    shopId: shopifyGid(row.shopId, 'Shop'), shopDomain,
    templateId: integer(row.templateId, 'Template ID', 1, Number.MAX_SAFE_INTEGER),
    garment: requiredText(row.garment, 'Approved garment mapping'),
    title: requiredText(row.title, 'Observed template title'), type: requiredText(row.type, 'Observed template type'),
    description: '', tags: [...row.tags as string[]].sort(), titleProjection: row.titleProjection, catalogDigest,
    dashboard: { observedAt, reference: requiredText(dashboard.reference, 'Dashboard evidence reference') },
    review: { by: requiredText(review.by, 'Reviewer'), evidence: requiredText(review.evidence, 'Owner approval reference'),
      reviewedAt, expiresAt: integer(review.expiresAt, 'Template review expiry', standingWindow ? reviewedAt + 1 : now + 1, observedAt + week) },
  };
  if (dashboardOnly) {
    const retailPrice = requiredText(row.retailPrice, 'Owner-approved standing retail');
    const supplierColorMappingsDigest = requiredText(row.supplierColorMappingsDigest, 'Verified supplier mappings SHA-256');
    if (!standingTultexStyles.has(record.templateId) || record.templateId === 10681 ||
        !/^(?:0|[1-9]\d{0,6})\.\d{2}$/u.test(retailPrice) || retailPrice === '0.00' ||
        !/^[a-f0-9]{64}$/u.test(supplierColorMappingsDigest) || dashboard.livePublications !== 0 || dashboard.stagedPublications !== 0) {
      hold('Require the exact dashboard-only template, approved retail, supplier digest and zero live and staged publications.');
    }
    const authorization = { ...record, schemaVersion: 2 as const, retailPrice, supplierColorMappingsDigest,
      dashboard: { ...record.dashboard, verifiedBy: requiredText(dashboard.verifiedBy, 'Independent dashboard verifier'),
        livePublications: 0, stagedPublications: 0 } };
    const digest = mockupifyDigest(authorization);
    if (standingWindow && record.review.expiresAt <= now && !matchesStandingTemplate(record.templateId, digest)) {
      throw new WorkerError('PHASE_C_TEMPLATE_REVIEW_EXPIRED', 'Require review for this changed or unknown template.');
    }
    return { ...authorization, digest };
  }
  const reference = object(row.reference, 'Independently verified export');
  onlyKeys(reference, ['productSku', 'exportId', 'batchId', 'designId', 'productGid'], 'Independently verified export');
  const authorization = { ...record, schemaVersion: 1 as const, grantApprovedAt,
    reference: { productSku: requiredText(reference.productSku, 'Reference Product SKU'),
      exportId: integer(reference.exportId, 'Reference export ID', 1, Number.MAX_SAFE_INTEGER),
      batchId: integer(reference.batchId, 'Reference batch ID', 1, Number.MAX_SAFE_INTEGER),
      designId: integer(reference.designId, 'Reference design ID', 1, Number.MAX_SAFE_INTEGER),
      productGid: shopifyGid(reference.productGid, 'Product') },
  };
  const digest = mockupifyDigest(authorization);
  if (record.review.expiresAt <= now && !matchesStandingTemplate(record.templateId, digest)) {
    throw new WorkerError('PHASE_C_TEMPLATE_REVIEW_EXPIRED', 'Require review for this changed or unknown template.');
  }
  return { ...authorization, digest };
}

export type TemplateEvidence = ReturnType<typeof readTemplateEvidence>;

export function assertTemplateEvidenceGrant(evidence: TemplateEvidence, policy: AdmissionPolicy, rule: AdmissionPolicy['templates'][number]) {
  if (policy.creationWindow && rule.id === 10681 && (rule.price !== '33.99' || !matchesStandingTemplate(rule.id, evidence.digest))) {
    hold('Require the exact reviewed hoodie and retail price.');
  }
  if (evidence.shopId !== policy.shopId || evidence.shopDomain !== policy.shopDomain ||
      (policy.creationWindow ? evidence.review.reviewedAt > policy.approvedAt :
        evidence.schemaVersion !== 1 || evidence.grantApprovedAt !== policy.approvedAt || evidence.review.expiresAt > policy.expiresAt) ||
      evidence.templateId !== rule.id || evidence.garment !== rule.garment || evidence.digest !== rule.metadataDigest) {
    hold('The template evidence must match the exact standing grant, expiry, mapping and approved digest.');
  }
  if (evidence.schemaVersion === 2 && (!policy.creationWindow || evidence.review.by !== policy.owner ||
      evidence.retailPrice !== rule.price || evidence.review.expiresAt > policy.expiresAt)) {
    hold('Require template-level approval by the standing policy owner for the same retail and authorization interval.');
  }
}

export function templateSupplierMappingsDigest(templateId: number, colors: VerifiedSupplierColors) {
  const entries = [...colors.values()].filter(color => color.templateId === templateId).sort((a, b) => a.code.localeCompare(b.code));
  return entries.length ? mockupifyDigest(entries) : null;
}

export function verifyTemplateSupplierEvidence(evidence: TemplateEvidence, colors?: VerifiedSupplierColors) {
  // Dashboard and live catalog independently matched on Dec 27. Retain the original grant digest
  // for journal compatibility. The reference on this schema-1 record is historical only.
  const expected = evidence.schemaVersion === 2 ? evidence.supplierColorMappingsDigest :
    evidence.templateId === 10681 && matchesStandingTemplate(10681, evidence.digest) &&
    evidence.catalogDigest === '0d4b4831b539a62c49fbde3d2d8930a9c07662c4b72bc803d7dd3b1511e8b1ba'
      ? '8508b8bdf4b74eb89b362b633f4b744a80236d0d31bf52376110463664afd98f' : undefined;
  if (!colors || !expected || templateSupplierMappingsDigest(evidence.templateId, colors) !== expected) {
    hold('The template authorization must pin the exact separately approved supplier-color entries.');
  }
}

export function verifyTemplateCatalog(evidence: TemplateEvidence, live: TemplateReview) {
  const { templateId, garment, title, type, description, tags } = evidence;
  const approved = readApprovedMockupifyConfig().config.mappings.find(mapping => mapping.templateId === templateId);
  const matches = live.catalog.filter(entry => entry.id === templateId);
  const template = matches[0];
  const fields = live.templateFields;
  if (!approved || approved.garment !== garment || approved.templateTitle !== title || approved.templateType !== type ||
      matches.length !== 1 || !template || template.library || template.title !== title || template.type !== type ||
      templateCatalogDigest(template) !== evidence.catalogDigest || !fields) {
    hold('The installed catalog or approved garment mapping changed. Refresh the template evidence.');
  }
  if ((fields.fields.includes('description') && fields.description !== description) ||
      (fields.fields.includes('tags') && (!fields.tags || !isDeepStrictEqual([...fields.tags].sort(), tags)))) {
    hold('Explicit Mockupify metadata contradicts the owner-reviewed template.');
  }
}

export function classifyReferenceFailure(templateId: number,
  ref: Extract<TemplateEvidence, { schemaVersion: 1 }>['reference'], error: unknown) {
  if (templateId === 10681 && ref.exportId === 20216 && ref.batchId === 6156 && ref.designId === 70333 &&
      ref.productSku === '7216454957-320' && ref.productGid === 'gid://shopify/Product/10504471642403' &&
      error instanceof MockupifyReadFailure && error.status === 404 && error.endpoint === '/api/exports/20216/' &&
      error.requestDigest === '8b4a5e08d2896bf742128adbc63fd6ce9673f80b5f44a78b5ea8b13a7acbc1d1') {
    return new WorkerError('PHASE_C_10681_REFERENCE_UNAVAILABLE', 'Hold template 10681. Reference export 20216 returned HTTP 404.');
  }
  return error;
}

export async function verifyTemplateReference(evidence: Extract<TemplateEvidence, { schemaVersion: 1 }>, store: Pick<Store, 'inspectMockupifyJournal'>,
  client: Pick<Reader, 'getExport'>) {
  const ids = evidence.reference;
  const identity = mockupifyCorrelation(masterInput.spreadsheetId, ids.productSku);
  const record = store.inspectMockupifyJournal(identity.correlationId);
  const { journal, history } = record;
  const handoff = journal.skuHandoff;
  const plan = journal.plan;
  const upload = journal.claims.upload_design?.request;
  if (!handoff || handoff.exportId !== ids.exportId || handoff.assignment.productId !== ids.productGid ||
      handoff.assignment.shopId !== evidence.shopId || handoff.assignment.productSku !== ids.productSku ||
      plan.review.shop.domain !== evidence.shopDomain || plan.source.garment !== evidence.garment ||
      plan.correlation.mockupifyTemplateId !== evidence.templateId ||
      journal.batchId !== ids.batchId || journal.designId !== ids.designId || upload?.operation !== 'upload_design') {
    hold('The reference must match the existing independently verified Shopify handoff and settled export.');
  }
  const proof = verifiedExport(handoff.assignment, record, identity);
  const detail = await client.getExport(ids.exportId).catch((error: unknown) => {
    throw classifyReferenceFailure(evidence.templateId, ids, error);
  });
  if (!proof.matchesExport(detail)) hold('The reference export no longer matches the verified Shopify handoff.');
  const readback = history.findLast(event => event && typeof event === 'object' && 'event' in event &&
    event.event === 'shopify_reconciliation' && 'ready' in event && event.ready === true) as
    { verified?: { gid: string; metadataMatches: boolean; snapshot: ProductRead | null }[] } | undefined;
  const observed = readback?.verified?.find(item => item.gid === ids.productGid && item.metadataMatches)?.snapshot;
  const { fields } = upload;
  const expectedTags = projectedTemplateTags(fields.search_tags, evidence.tags);
  if (!observed || observed.id !== ids.productGid || observed.publishedAt !== null || observed.hasSalesChannelPublication !== false ||
      handoffSnapshotDigest(observed, handoff.priceReview) !== handoff.productSnapshotDigest ||
      fields.extra_title !== '' || observed.title !== `${fields.title} ${evidence.title}` ||
      !isDeepStrictEqual([...observed.tags].sort(), expectedTags) ||
      typeof observed.descriptionHtml !== 'string' || !matchesInitialDescription(observed.descriptionHtml, fields.description)) {
    hold('The pinned independent Shopify readback must confirm exact template projection and zero publications.');
  }
}

export function projectedTemplateTags(searchTags: string, templateTags: readonly string[]) {
  return [...new Set([...searchTags.split(',').map(tag => tag.trim()).filter(Boolean), ...templateTags])].sort();
}
