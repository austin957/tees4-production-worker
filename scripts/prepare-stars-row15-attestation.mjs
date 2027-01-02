import { accountFetch } from '../dist/src/mockupify-account.js';
import { linkSync, lstatSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { readJson, requiredText } from '../dist/src/config.js';
import { readMasterInputSupervisedRows } from '../dist/src/google-sheets.js';
import { mockupifyReadOnly } from '../dist/src/mockupify-readonly.js';
import { mockupifyDigest } from '../dist/src/mockupify-writer-model.js';
import { ShopifyReadonlyClient, shopifyExportReadConfig } from '../dist/src/shopify-readonly.js';
import { hasStarsRoyalSmall, starsRoyalSmall, starsRow15 } from '../dist/src/stars-supervised.js';
import { verifyExportEvidence } from './prepare-stars-stripes-sparks-admission.mjs';
import { verifyCatalog, verifySource } from './review-stars-stripes-sparks.mjs';
import { packetPaths, parseProviderAttestation, row15Manifest } from './stars-supervised-writer.mjs';

const ownerConfirmation = 'https://github.com/austin957/tees4-production-worker/pull/17#issuecomment-7447020049';
const fail = (code, details) => { throw Object.assign(new Error(code), { code, details }); };
const cacheHeaders = ['date', 'age', 'cache-control', 'etag', 'cf-cache-status', 'x-cache', 'x-request-id'];

async function readCatalog() {
  const responses = [];
  const client = mockupifyReadOnly(process.env, async (url, options) => {
    const response = await accountFetch(url, options);
    responses.push({ status: response.status, page: url.searchParams.get('page') ?? '1',
      headers: Object.fromEntries(cacheHeaders.flatMap(key => {
        const value = response.headers.get(key);
        return value === null ? [] : [[key, value]];
      })) });
    return response;
  }, undefined, true);
  try {
    return { ...await client.listProductsForExportReview(starsRow15.templateId), observedAt: Date.now(), responses };
  } catch (error) {
    return { issue: error.code ?? 'MOCKUPIFY_READ_FAILED', observedAt: Date.now(), responses };
  }
}

const matrix = colors => colors.map(color => ({ id: color.id, name: color.name, sizes: [...color.sizes].sort() }));

export function checkedRow15Catalog(samples, approved, approvedPreview) {
  const summaries = samples.map(sample => {
    const template = sample.catalog?.find(entry => entry.id === starsRow15.templateId);
    const colors = approved.map(color => template?.colors.find(candidate =>
      candidate.name === color.name && candidate.id === color.mockupifyColorId)).filter(Boolean);
    return { observedAt: sample.observedAt, responses: sample.responses, issue: sample.issue,
      variantCount: template && colors.reduce((count, color) => count + color.sizes.length, 0),
      royalSizes: colors.find(color => color.name === starsRoyalSmall.name)?.sizes ?? null,
      royalSmall: hasStarsRoyalSmall(colors) };
  });
  const details = { templateId: starsRow15.templateId, royalColorId: starsRoyalSmall.id, expectedSize: starsRoyalSmall.size,
    dashboardEvidence: ownerConfirmation, expectedVariants: starsRow15.variantCount, samples: summaries };
  if (samples.length !== 2 || samples.some(sample => sample.issue)) fail('STARS_CATALOG_READS_UNAVAILABLE', details);
  if (summaries.some(sample => !sample.royalSmall)) {
    fail(summaries.every(sample => !sample.royalSmall) ? 'STARS_ROYAL_SMALL_API_DISCREPANCY' : 'STARS_ROYAL_SMALL_API_INCONSISTENT', details);
  }
  let reads;
  try { reads = samples.map(verifyCatalog); }
  catch (error) { fail(error.code ?? 'STARS_CATALOG_UNVERIFIED', details); }
  if (reads.some(read => read.colors.length !== approved.length || read.colors.some((color, index) =>
    color.name !== approved[index].name || color.id !== approved[index].mockupifyColorId))) fail('STARS_APPROVED_COLOR_MAPPING_CHANGED', details);
  if (!isDeepStrictEqual(matrix(reads[0].colors), matrix(reads[1].colors))) fail('STARS_CATALOG_API_INCONSISTENT', details);
  const colors = reads[1].colors;
  if (approvedPreview) {
    if (approvedPreview.state !== 'AWAITING_OWNER_REVIEW' || approvedPreview.executionAuthorized !== false ||
        approvedPreview.source?.productSku !== starsRow15.productSku || approvedPreview.artwork?.preparedSha256 !== starsRow15.pngSha256 ||
        !Array.isArray(approvedPreview.colors) || !isDeepStrictEqual(matrix(colors), matrix(approvedPreview.colors.map(color =>
          ({ ...color, id: color.mockupifyColorId }))))) fail('STARS_APPROVED_MATRIX_CHANGED', details);
  }
  return { colors, diagnostic: details, matrixDigest: mockupifyDigest(matrix(colors)),
    approvedPreviewDigest: approvedPreview ? mockupifyDigest(approvedPreview) : null };
}

export function createRow15Attestation({ row, manifest, shop, checked, metadata, verifiedAt }) {
  const offer = requiredText(metadata.reference, 'Reference for reviewed initial title, description, vendor, tags and Active status');
  if (shop.id !== starsRow15.shopId || shop.domain !== starsRow15.shopDomain) fail('STARS_SHOP_MISMATCH');
  const credit = 'Designed by ' + manifest.designerAttribution;
  const description = row.description.split(/\r\n|\n|\r/u).includes(credit) ? row.description : row.description + '\n\n' + credit;
  const variants = checked.colors.flatMap(color => color.sizes.map(Size => ({ options: { Color: color.name, Size }, price: null })));
  const evidence = {
    verifiedBy: requiredText(metadata.verifiedBy, 'Attesting operator'),
    verifiedAt, ownerRetailReview: true,
    review: {
      artworkRegistryName: row.sheetArtworkName, designerAttribution: manifest.designerAttribution,
      design: { title: row.title, description, vendor: row.vendor, search_tags: row.tags ?? '', extra_title: '', extra_price: '0.00' },
      shop: { id: shop.id, domain: shop.domain, connectionEvidence: 'Operator-attested Mockupify linked shop. ' + ownerConfirmation },
      product: { title: row.title, descriptionHtml: requiredText(metadata.descriptionHtml, 'Reviewed initial Shopify HTML'),
        vendor: row.vendor, tags: metadata.tags, status: 'ACTIVE', variants },
      exclusiveBatchControlEvidence: requiredText(metadata.exclusiveBatchControlEvidence, 'Operator evidence of exclusive batch control'),
      initialDescriptionEvidence: offer,
      publicationSafety: null,
    },
    output: { reference: 'Operator-attested unpublished export settings. ' + ownerConfirmation + '\nReviewed initial metadata. ' + offer,
      shopId: shop.id, templateId: starsRow15.templateId, colorIds: checked.colors.map(color => color.id),
      livePublications: 0, stagedPublications: 0, remainsUnpublishedUntilReview: true },
    preparation: { catalog: checked.diagnostic, matrixDigest: checked.matrixDigest, approvedPreviewDigest: checked.approvedPreviewDigest,
      linkedShop: { source: 'operator_attestation', reference: ownerConfirmation },
      publicationDefaults: { source: 'operator_attestation', reference: ownerConfirmation },
      hextom: { source: 'historical_operator_attestation', reference: ownerConfirmation, freshHoldRecorded: false },
      variants: { source: 'two_current_mockupify_catalog_reads', retailPrices: 'owner_review_after_export' },
    },
  };
  const parsed = parseProviderAttestation(evidence, verifiedAt, true);
  verifyExportEvidence({ source: row, artwork: { designerAttribution: manifest.designerAttribution },
    expectedShopify: { shopId: shop.id, domain: shop.domain, title: manifest.expectedShopifyTitle },
    colors: checked.colors.map(color => ({ ...color, mockupifyColorId: color.id })) },
  parsed.review, parsed.provider, undefined, undefined, starsRow15, true);
  return evidence;
}

function publishNew(path, evidence) {
  const directory = mkdtempSync(join(dirname(path), '.stars-attestation-'));
  try {
    const staged = join(directory, 'attestation.json');
    writeFileSync(staged, JSON.stringify(evidence, null, 2) + '\n', { flag: 'wx', mode: 0o600, flush: true });
    try { linkSync(staged, path); }
    catch (error) { if (error.code === 'EEXIST') fail('STARS_ATTESTATION_ALREADY_EXISTS'); throw error; }
  } finally { rmSync(directory, { recursive: true, force: true }); }
}

async function operatorMetadata(path) {
  if (path) return readJson(path, 'Reviewed Row 15 metadata');
  if (!process.stdin.isTTY) fail('STARS_ATTESTATION_METADATA_REQUIRED');
  const prompt = createInterface({ input: process.stdin, output: process.stderr });
  try {
    console.error('Linked shop and unpublished settings use your existing PR confirmation.\nSupply only the remaining reviewed metadata and batch-control details.');
    const verifiedBy = await prompt.question('Attesting operator: ');
    const reference = await prompt.question('Evidence reference for the expected initial title, description, vendor, tags and Active status: ');
    const descriptionHtml = await prompt.question('Exact initial Shopify description HTML on one line (include designer credit): ');
    const tags = (await prompt.question('Exact final Shopify tags, comma-separated (include adjust): ')).split(',').map(tag => tag.trim());
    const exclusiveBatchControlEvidence = await prompt.question('Exclusive isolated batch control reference: ');
    const confirmation = await prompt.question('Type CONFIRM to attest to this reviewed metadata and batch control: ');
    if (confirmation !== 'CONFIRM') fail('STARS_ATTESTATION_NOT_CONFIRMED');
    return { verifiedBy, reference, descriptionHtml, tags, exclusiveBatchControlEvidence };
  } finally { prompt.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { positionals, values } = parseArgs({ allowPositionals: true, options: {
      metadata: { type: 'string' }, 'approved-preview': { type: 'string' }, 'diagnose-only': { type: 'boolean' },
    } });
    if (positionals.length !== 1 || values['diagnose-only'] && values.metadata) fail('STARS_ATTESTATION_USAGE');
    const local = packetPaths(positionals[0]);
    if (!local.attestation || local.legacyReview) fail('STARS_ATTESTATION_PACKET_REQUIRED');
    const manifest = row15Manifest(local);
    const output = local('providerAttestation');
    if (!values['diagnose-only'] && lstatSync(output, { throwIfNoEntry: false })) fail('STARS_ATTESTATION_ALREADY_EXISTS');
    const samples = [await readCatalog(), await readCatalog()];
    const prior = values['approved-preview'] && readJson(values['approved-preview'], 'Saved approved Row 15 preview');
    const checked = checkedRow15Catalog(samples, manifest.namedColors.colors, prior);
    if (values['diagnose-only']) {
      console.log(JSON.stringify({ state: 'ROW15_API_MATRIX_VERIFIED', executionAuthorized: false, ...checked }, null, 2));
    } else {
      const shopify = new ShopifyReadonlyClient(shopifyExportReadConfig(process.env));
      const shop = await shopify.verifyShop();
      await shopify.verifyExportPublicationAccess();
      const row = verifySource(await readMasterInputSupervisedRows());
      const metadata = await operatorMetadata(values.metadata);
      const evidence = createRow15Attestation({ row, manifest, shop, checked, metadata, verifiedAt: Date.now() });
      publishNew(output, evidence);
      console.log(JSON.stringify({ state: 'ROW15_ATTESTATION_PREPARED', executionAuthorized: false, output,
        variantCount: evidence.review.product.variants.length, hextomHoldFresh: false, ...checked.diagnostic }, null, 2));
    }
  } catch (error) {
    console.log(JSON.stringify({ state: 'BLOCKED', executionAuthorized: false, issue: error.code ?? 'STARS_ATTESTATION_FAILED',
      ...(error.details ? { diagnostic: error.details } : {}) }, null, 2));
    process.exitCode = 1;
  }
}
