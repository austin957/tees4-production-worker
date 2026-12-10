import { isDeepStrictEqual } from 'node:util';
import { integer, object, onlyKeys, readJson, requiredText } from './config.js';
import { mockupifyDigest } from './mockupify-writer-model.js';
import { mockupifyCorrelation, readApprovedMockupifyConfig } from './mockupify-preparation.js';
import { matchesInitialDescription } from './mockupify-description.js';
import { handoffSnapshotDigest, verifiedExport } from './mockupify-sku-replacement.js';
import { WorkerError } from './model.js';
import { shopifyGid } from './shopify-readonly.js';
import type { ProductRead } from './shopify-readonly.js';
import type { mockupifyReadOnly } from './mockupify-readonly.js';
import type { Store } from './store.js';
import type { AdmissionPolicy } from './production-admission-policy.js';
import { masterInput } from './sheets.js';

type Reader = ReturnType<typeof mockupifyReadOnly>;
export type TemplateReview = Awaited<ReturnType<Reader['listProductsForExportReview']>>;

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
  onlyKeys(row, ['schemaVersion', 'shopId', 'shopDomain', 'templateId', 'garment', 'title', 'type', 'description', 'tags',
    'titleProjection', 'catalogDigest', 'grantApprovedAt', 'dashboard', 'review', 'reference'], 'Owner-reviewed template evidence');
  const grantApprovedAt = integer(row.grantApprovedAt, 'Standing grant approval time', 1, now);
  const dashboard = object(row.dashboard, 'Template dashboard observation');
  onlyKeys(dashboard, ['observedAt', 'reference'], 'Template dashboard observation');
  const observedAt = integer(dashboard.observedAt, 'Template dashboard observation time', grantApprovedAt, now);
  const review = object(row.review, 'Template owner review');
  onlyKeys(review, ['by', 'evidence', 'reviewedAt', 'expiresAt'], 'Template owner review');
  const reviewedAt = integer(review.reviewedAt, 'Template review time', observedAt, now);
  const reference = object(row.reference, 'Independently verified export');
  onlyKeys(reference, ['productSku', 'exportId', 'batchId', 'designId', 'productGid'], 'Independently verified export');
  const shopDomain = requiredText(row.shopDomain, 'Shopify domain');
  const catalogDigest = requiredText(row.catalogDigest, 'Reviewed template catalog digest');
  if (row.schemaVersion !== 1 || row.description !== '' || row.titleProjection !== 'design_title_then_template_title' ||
      !/^[a-z0-9-]+\.myshopify\.com$/u.test(shopDomain) || !/^[a-f0-9]{64}$/u.test(catalogDigest) ||
      !Array.isArray(row.tags) || !row.tags.includes('adjust') || new Set(row.tags).size !== row.tags.length ||
      row.tags.some(tag => typeof tag !== 'string' || !tag || tag.trim() !== tag || tag.includes(','))) {
    hold('Require an exact template declaration, catalog digest and supported title projection.');
  }
  const record = {
    schemaVersion: 1,
    shopId: shopifyGid(row.shopId, 'Shop'), shopDomain,
    templateId: integer(row.templateId, 'Template ID', 1, Number.MAX_SAFE_INTEGER),
    garment: requiredText(row.garment, 'Approved garment mapping'),
    title: requiredText(row.title, 'Observed template title'), type: requiredText(row.type, 'Observed template type'),
    description: '', tags: [...row.tags as string[]].sort(), titleProjection: row.titleProjection, catalogDigest, grantApprovedAt,
    dashboard: { observedAt, reference: requiredText(dashboard.reference, 'Dashboard evidence reference') },
    review: { by: requiredText(review.by, 'Reviewer'), evidence: requiredText(review.evidence, 'Owner approval reference'),
      reviewedAt, expiresAt: integer(review.expiresAt, 'Template review expiry', standingWindow ? reviewedAt + 1 : now + 1, observedAt + week) },
    reference: { productSku: requiredText(reference.productSku, 'Reference Product SKU'),
      exportId: integer(reference.exportId, 'Reference export ID', 1, Number.MAX_SAFE_INTEGER),
      batchId: integer(reference.batchId, 'Reference batch ID', 1, Number.MAX_SAFE_INTEGER),
      designId: integer(reference.designId, 'Reference design ID', 1, Number.MAX_SAFE_INTEGER),
      productGid: shopifyGid(reference.productGid, 'Product') },
  };
  return { ...record, digest: mockupifyDigest(record) };
}

export type TemplateEvidence = ReturnType<typeof readTemplateEvidence>;

export function assertTemplateEvidenceGrant(evidence: TemplateEvidence, policy: AdmissionPolicy, rule: AdmissionPolicy['templates'][number]) {
  if (evidence.shopId !== policy.shopId || evidence.shopDomain !== policy.shopDomain ||
      (policy.creationWindow ? evidence.review.reviewedAt > policy.approvedAt :
        evidence.grantApprovedAt !== policy.approvedAt || evidence.review.expiresAt > policy.expiresAt) ||
      evidence.templateId !== rule.id || evidence.garment !== rule.garment || evidence.digest !== rule.metadataDigest) {
    hold('The template evidence must match the exact standing grant, expiry, mapping and approved digest.');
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

export async function verifyTemplateReference(evidence: TemplateEvidence, store: Pick<Store, 'inspectMockupifyJournal'>,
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
  if (!proof.matchesExport(await client.getExport(ids.exportId))) hold('The reference export no longer matches the verified Shopify handoff.');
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
