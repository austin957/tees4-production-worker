import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { parseFragment } from 'parse5';
import { inspectArtworkPng } from '../dist/src/artwork-png.js';
import { batchStages } from '../dist/src/batch-stages.js';
import { object, onlyKeys, readJson, requiredText, settings } from '../dist/src/config.js';
import { verifyElectricianMultipart } from '../dist/src/electrician-mockupify-pilot.js';
import { isMockupifyDesignText } from '../dist/src/mockupify-design-upload.js';
import { normalizeDescriptionText } from '../dist/src/mockupify-description.js';
import { parseMockupifyReview } from '../dist/src/mockupify-pilot.js';
import { assertMockupifyPng, mockupifyCorrelation, readApprovedMockupifyConfig, readMockupifyPng } from '../dist/src/mockupify-preparation.js';
import { mockupifyDigest, mockupifyRequestDigest } from '../dist/src/mockupify-writer-model.js';
import { runProductionCommand } from '../dist/src/production-cli.js';
import { assertExportWindow, exportVerificationMargin, hasExportVerificationTime } from '../dist/src/production-schedule.js';
import { ShopifyReadonlyClient, shopifyExportReadConfig } from '../dist/src/shopify-readonly.js';
import { masterInput } from '../dist/src/sheets.js';
import { Store } from '../dist/src/store.js';
import { assignment, verifySource } from './review-stars-stripes-sparks.mjs';

const fail = code => { throw Object.assign(new Error(code), { code }); };
const nonempty = value => typeof value === 'string' && !!value.trim();
const exactHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
const commands = new Map([
  ['lossy', ['production-artwork-lossy-status', 'lossy_visual_approval_current']],
  ['lossless', ['production-artwork-optimization-status', 'derived_visual_approval_current']],
]);

export function verifyTransferredArtwork(png, status, approvalStatus) {
  const { pinnedOriginal, approval, derived } = status;
  if (status.status !== approvalStatus || status.executionAuthorized !== false || status.productSku !== assignment.productSku ||
      status.artworkSku !== assignment.artworkSku || status.variation !== 'Adult' || !exactHash(pinnedOriginal?.sha256) ||
      !nonempty(pinnedOriginal.revisionId) || !nonempty(pinnedOriginal.fileId) || !nonempty(pinnedOriginal.folderId) ||
      !exactHash(approval?.sha256) || derived?.sha256 !== approval.sha256 || derived.sizeBytes !== png.length ||
      derived.dpi !== 300 || derived.width !== 3300) fail('STARS_APPROVED_ARTWORK_REQUIRED');
  assertMockupifyPng(png, approval.sha256);
  const dimensions = inspectArtworkPng(png, { staticOnly: true, expectedDpi: 300 });
  if (dimensions.width !== derived.width || dimensions.height !== derived.height) fail('STARS_TRANSFERRED_PNG_CHANGED');
  return { ...dimensions, dpi: 300, bytes: png.length, sha256: approval.sha256 };
}

function normalizedPrice(price) {
  if (typeof price !== 'string' || !/^\d+(?:\.\d{1,2})?$/u.test(price)) fail('STARS_RETAIL_PRICE_INVALID');
  const [whole, cents = ''] = price.split('.');
  return whole.replace(/^0+(?=\d)/u, '') + '.' + cents.padEnd(2, '0');
}

function renderedText(node) {
  if (node.nodeName === '#text') return node.value;
  if (['script', 'style', 'template'].includes(node.tagName) || node.attrs?.some(attribute => attribute.name === 'hidden')) return '';
  const text = (node.childNodes ?? []).map(renderedText).join('');
  return ['br', 'div', 'p', 'li'].includes(node.tagName) ? ' ' + text + ' ' : text;
}

export function verifyExportEvidence(plan, review, provider, now, margin, member = assignment, ownerRetailReview = false) {
  const pod = object(provider, 'Independent Mockupify output evidence');
  onlyKeys(pod, ['reference', 'shopId', 'templateId', 'colorIds', 'livePublications', 'stagedPublications',
    'remainsUnpublishedUntilReview', 'product'], 'Independent Mockupify output evidence');
  const colorIds = plan.colors.map(color => color.mockupifyColorId);
  if (!nonempty(pod.reference) || pod.shopId !== review.shop.id || pod.templateId !== member.templateId ||
      !isDeepStrictEqual(pod.colorIds, colorIds) || pod.livePublications !== 0 || pod.stagedPublications !== 0 ||
      pod.remainsUnpublishedUntilReview !== true) fail('STARS_PUBLICATION_EVIDENCE_REQUIRED');
  const { source, expectedShopify, artwork } = plan;
  if (!nonempty(source.description)) fail('STARS_SOURCE_DESCRIPTION_REQUIRED');
  const { product, design, publicationSafety } = review;
  const expectedTitle = expectedShopify.title?.value;
  const credit = 'Designed by ' + review.designerAttribution;
  const description = source.description.split(/\r\n|\n|\r/u).includes(credit) ? source.description : source.description + '\n\n' + credit;
  const htmlText = normalizeDescriptionText(renderedText(parseFragment(product.descriptionHtml ?? '')));
  if ((review.artworkRegistryName !== source.sheetArtworkName && !nonempty(review.artworkNameResolution)) ||
      review.shop.id !== expectedShopify.shopId || review.shop.domain !== expectedShopify.domain ||
      review.designerAttribution !== artwork.designerAttribution || !nonempty(expectedTitle) || product.title !== expectedTitle ||
      design.title !== source.title || design.description !== description || design.vendor !== source.vendor ||
      design.search_tags !== (source.tags ?? '') || !Object.values(design).every(isMockupifyDesignText) ||
      !/^-?\d{1,8}(?:\.\d{1,2})?$/u.test(design.extra_price) ||
      design.search_tags.split(',').some(tag => tag.trim() === 'adjust') ||
      product.vendor !== source.vendor || !product.tags.includes('adjust') || new Set(product.tags).size !== product.tags.length ||
      !product.tags.every(nonempty) || !htmlText.includes(normalizeDescriptionText(source.description)) ||
      !htmlText.includes(credit) || !nonempty(review.initialDescriptionEvidence)) {
    fail('STARS_REVIEWED_SHOPIFY_METADATA_MISMATCH');
  }
  const pairs = plan.colors.flatMap(color => color.sizes.map(Size => mockupifyDigest({ Color: color.name, Size }))).sort();
  const retail = variants => {
    if (!Array.isArray(variants) || variants.length !== (member.variantCount ?? pairs.length)) fail('STARS_RETAIL_MATRIX_MISMATCH');
    const keys = variants.map(variant => mockupifyDigest(variant.options)).sort();
    if (!isDeepStrictEqual(pairs, keys) || new Set(keys).size !== keys.length) fail('STARS_RETAIL_MATRIX_MISMATCH');
    return variants.map(variant => mockupifyDigest({ options: variant.options, price: ownerRetailReview && variant.price === null ? null : normalizedPrice(variant.price) })).sort();
  };
  const actual = object(pod.product, 'Initial Shopify product evidence');
  const metadata = value => ({ title: value.title, descriptionHtml: value.descriptionHtml, vendor: value.vendor,
    status: value.status, tags: Array.isArray(value.tags) && [...value.tags].sort() });
  if (!isDeepStrictEqual(metadata(actual), metadata(product)) || !isDeepStrictEqual(retail(actual.variants), retail(product.variants))) {
    fail('STARS_INITIAL_SHOPIFY_OUTPUT_MISMATCH');
  }
  if (now === undefined) return { reference: pod.reference };
  const hold = publicationSafety?.hextomHold;
  const exportMargin = exportVerificationMargin(margin, publicationSafety?.minimumMinutes);
  assertExportWindow(now, exportMargin);
  if (!publicationSafety || !hold || !nonempty(hold.source) || hold.noPendingWork !== true || hold.noInFlightWork !== true ||
      hold.verifiedAt < publicationSafety.startsAt || hold.verifiedAt > now ||
      !hasExportVerificationTime(now, publicationSafety.startsAt, publicationSafety.endsAt, exportMargin)) {
    fail('STARS_HEXTOM_HOLD_UNVERIFIED');
  }
  return { reference: pod.reference, effectiveExportMarginMinutes: exportMargin };
}

async function main(path) {
  const packet = object(readJson(path, 'Stars supervised review packet'), 'Stars supervised review packet');
  onlyKeys(packet, ['png', 'artworkKind', 'artworkReport', 'manifest', 'config', 'metadataReview', 'exportEvidence'], 'Stars supervised review packet');
  const localPath = key => resolve(dirname(resolve(path)), requiredText(packet[key], key));
  const check = commands.get(packet.artworkKind);
  if (!check) fail('STARS_ARTWORK_REVIEW_KIND_REQUIRED');
  // These commands only inspect a receipt and build a fresh read-only plan.
  delete process.env.TEES4_AUTOMATIC_SKU_POLICY_FILE;
  delete process.env.TEES4_AUTOMATIC_SKU_HEXTOM_FILE;
  const stage = batchStages(event => console.error(JSON.stringify(event)), name => {
    if (name === 'STARS_PHASE_C') return 24 * 60_000;
    if (name === 'SHOPIFY_PRODUCT_DETAILS') return 15 * 60_000;
    return 180_000;
  });
  const config = localPath('config');
  const approved = await stage('STARS_APPROVED_PNG', () => runProductionCommand(check[0], [], { report: localPath('artworkReport'), config }));
  const png = readMockupifyPng(localPath('png'));
  const transfer = verifyTransferredArtwork(png, approved, check[1]);
  // This status is emitted after a receipt-to-file check, even if a subsequent live check blocks.
  console.error(JSON.stringify({ event: 'stars_transferred_png_verified', ...transfer }));
  const fresh = await stage('STARS_PHASE_C', () => runProductionCommand('production-prepare', [assignment.productSku], {
    evidence: localPath('manifest'), config,
  }, process.env, Date.now, undefined, stage));
  const plan = fresh.plan;
  const identity = mockupifyCorrelation(masterInput.spreadsheetId, assignment.productSku);
  const ref = `drive:${approved.pinnedOriginal.fileId}@revision:${approved.pinnedOriginal.revisionId}`;
  if (fresh.state !== 'AWAITING_OWNER_REVIEW' || fresh.executionAuthorized !== false || !fresh.coverage?.complete ||
      !plan || fresh.planDigest !== mockupifyDigest(plan) || plan.sourceDigest !== approved.currentSourceDigest ||
      plan.artwork.originalRef !== ref || plan.artwork.originalSha256 !== approved.pinnedOriginal.sha256 ||
      plan.artwork.preparedSha256 !== transfer.sha256 || plan.artwork.bytes !== transfer.bytes ||
      plan.mappings.template.id !== assignment.templateId || plan.mockupify.correlation.correlationId !== identity.correlationId ||
      plan.mockupify.correlation.batchName !== identity.batchName ||
      plan.mockupify.correlation.designReference !== identity.designReference ||
      plan.colors.length !== 20 || new Set(plan.colors.map(color => color.mockupifyColorId)).size !== 20 ||
      plan.colors.some(color => 'code' in color) ||
      plan.colors.reduce((sum, color) => sum + color.sizes.length, 0) !== assignment.variantCount) fail('STARS_PHASE_C_ADMISSION_MISMATCH');
  verifySource([plan.source]);
  if (!isDeepStrictEqual(plan.colors.map(color => color.name), plan.source.rawColors.split(',').map(name => name.trim()))) {
    fail('STARS_PHASE_C_ADMISSION_MISMATCH');
  }
  const review = parseMockupifyReview(readJson(localPath('metadataReview'), 'Stars metadata review'));
  const { databasePath, exportMarginMinutes } = settings(process.env);
  const shopify = new ShopifyReadonlyClient(shopifyExportReadConfig(process.env));
  const shop = await stage('STARS_SHOPIFY_PUBLICATION_READ', async () => {
    const shop = await shopify.verifyShop();
    await shopify.verifyExportPublicationAccess();
    return shop;
  });
  if (shop.id !== review.shop.id || shop.domain !== review.shop.domain) fail('STARS_SHOP_MISMATCH');
  const provider = readJson(localPath('exportEvidence'), 'Independent Stars export evidence');
  const exportReview = verifyExportEvidence(plan, review, provider, Date.now(), exportMarginMinutes);
  const store = new Store(databasePath, { existing: true, readOnly: true });
  try {
    try {
      store.getMockupifyJournal(identity.correlationId);
      fail('STARS_EXISTING_JOURNAL_REQUIRES_RECONCILIATION');
    } catch (error) {
      if (error.code !== 'MOCKUPIFY_JOURNAL_NOT_FOUND') throw error;
    }
    const durability = store.mockupifyDurabilityStatus();
    if (!durability.admitted) fail('MOCKUPIFY_DURABLE_STORAGE_REQUIRED');
    const request = { operation: 'create_batch', path: '/api/batches/', json: { name: identity.batchName } };
    const placeholder = { operation: 'upload_design', path: '/api/designs/',
      fields: { ...review.design, batch: 1, design_id: identity.designReference },
      file: { name: 'review.png', type: 'image/png', sha256: transfer.sha256 } };
    if (!await verifyElectricianMultipart(placeholder, png)) fail('MOCKUPIFY_MULTIPART_MISMATCH');
    const evidence = { assignment, correlationId: identity.correlationId, phaseCPlanDigest: fresh.planDigest,
      sourceDigest: plan.sourceDigest, original: approved.pinnedOriginal, preparedPng: transfer, visualApproval: approved.approval,
      artworkReviewDigest: mockupifyDigest({ original: approved.original, derived: approved.derived, approval: approved.approval }),
      review, exportReview,
      providerEvidenceDigest: mockupifyDigest(provider) };
    return { state: 'EXACT_ADMISSION_REVIEW_PACKET', executionAuthorized: false, automaticSkuEnabled: false,
      evidence, admissionReviewDigest: mockupifyDigest(evidence), durabilityAdmitted: true,
      operations: {
        create_batch: { request, requestDigest: mockupifyRequestDigest(request), approvalDigest: null },
        upload_design: { path: '/api/designs/', fields: { ...placeholder.fields, batch: null }, file: placeholder.file,
          multipartRoundTripVerified: true, requestDigest: null, approvalDigest: null },
        start_export: { path: '/api/exports/', batch: null, colors: plan.colors.map(color => color.mockupifyColorId),
          requestDigest: null, approvalDigest: null },
      },
      remainingGate: 'REVIEW_PACKET_AND_BIND_EXACT_WRITER_SCOPE_BEFORE_ANY_OPERATION_APPROVAL',
    };
  } finally { store.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 3) fail('STARS_REVIEW_PACKET_PATH_REQUIRED');
    console.log(JSON.stringify(await main(process.argv[2]), null, 2));
  } catch (error) {
    console.log(JSON.stringify({ state: 'BLOCKED', executionAuthorized: false, automaticSkuEnabled: false,
      issue: error.code ?? 'STARS_EVIDENCE_CHECK_FAILED' }, null, 2));
    process.exitCode = 1;
  }
}
