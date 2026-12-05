import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { inspectArtworkPng } from '../dist/src/artwork-png.js';
import { batchStages } from '../dist/src/batch-stages.js';
import { integer, object, onlyKeys, readJson, requiredText, settings } from '../dist/src/config.js';
import { readMasterInputSupervisedRows } from '../dist/src/google-sheets.js';
import { parseMockupifyReview } from '../dist/src/mockupify-pilot.js';
import { assertMockupifyPng, mockupifyCorrelation, readMockupifyPng } from '../dist/src/mockupify-preparation.js';
import { mockupifyReadOnly } from '../dist/src/mockupify-readonly.js';
import { readApproval } from '../dist/src/mockupify-writer-cli.js';
import { mockupifyDigest, mockupifyOperations } from '../dist/src/mockupify-writer-model.js';
import { SupervisedMockupifyWriter } from '../dist/src/mockupify-writer.js';
import { readQueueArtworkReview } from '../dist/src/production-artwork-cli.js';
import { readArtworkConfig } from '../dist/src/production-artwork-config.js';
import { readPreparationEvidence } from '../dist/src/production-preparation-input.js';
import { productionWidths } from '../dist/src/production-artwork-resize.js';
import { readArtworkHistory, runProductionCommand } from '../dist/src/production-cli.js';
import { ShopifyReadonlyClient, shopifyExportReadConfig } from '../dist/src/shopify-readonly.js';
import { masterInput } from '../dist/src/sheets.js';
import { assertProductionRowPlan, assertStarsPlan, hasStarsRoyalSmall, parseStarsObservation, starsArtworkSku, starsAssignments, starsOriginalSha256, starsRow15, starsRow15ColorNames } from '../dist/src/stars-supervised.js';
import { Store } from '../dist/src/store.js';
import { verifyExportEvidence } from './prepare-stars-stripes-sparks-admission.mjs';

const fail = code => { throw Object.assign(new Error(code), { code }); };
const stage = batchStages(event => console.error(JSON.stringify(event)), name =>
  name === 'STARS_PHASE_C' ? 24 * 60_000 : name === 'SHOPIFY_PRODUCT_DETAILS' ? 15 * 60_000 : name === 'POST' ? 15_000 : 180_000);

export function packetPaths(path) {
  const packet = object(readJson(path, 'Stars supervised input'), 'Stars supervised input');
  onlyKeys(packet, ['png', 'artworkKind', 'artworkReport', 'manifest', 'config', 'metadataReview', 'exportEvidence', 'providerAttestation'], 'Stars supervised input');
  const local = key => resolve(dirname(resolve(path)), requiredText(packet[key], key));
  return Object.assign(local, { artworkKind: packet.artworkKind, attestation: packet.providerAttestation !== undefined,
    legacyReview: packet.metadataReview !== undefined || packet.exportEvidence !== undefined });
}

async function readArtwork(member, local, source) {
  const config = local('config');
  const report = await readQueueArtworkReview(local('artworkReport'), { config }, process.env,
    readMasterInputSupervisedRows, Date.now, undefined, digest => readArtworkHistory(process.env, digest));
  const stars = !member.general;
  if (report.productSku !== member.productSku || report.artworkSku !== (stars ? starsArtworkSku : source.artworkSku) || !report.checked ||
      (stars && report.checked.original.sha256 !== starsOriginalSha256) || !report.checked.original.revisionId ||
      readArtworkConfig(config).garmentVariations.get(stars ? member.garment : source.garment) !== report.variation) {
    fail(report.issue ?? 'STARS_MEMBER_ARTWORK_RECEIPT_REQUIRED');
  }
  const bytes = readMockupifyPng(local('png'));
  assertMockupifyPng(bytes, report.checked.approval.sha256);
  const { width, height } = inspectArtworkPng(bytes, { staticOnly: true, expectedDpi: 300 });
  if (member === starsRow15 && (local.artworkKind !== 'lossy' || !report.lossyApproval ||
      report.lossyApproval.original.sha256 !== member.productionPngSha256 || report.checked.approval.sha256 !== member.pngSha256 ||
      report.variation !== 'Adult' || bytes.length !== member.pngBytes || width !== member.width || height !== member.height)) {
    fail('STARS_ROW_15_APPROVED_PNG_REQUIRED');
  }
  if (width !== productionWidths[report.variation]) {
    fail('STARS_ARTWORK_VARIATION_DIMENSIONS');
  }
  const { original, approval, sourceDigest } = report.checked;
  return { bytes, report, digest: mockupifyDigest({ original, approval, sourceDigest, variation: report.variation,
    reportedSha256: report.reportedSha256, derivedFromSha256: report.derivedFromSha256,
    ...(report.lossyApproval && (member === starsRow15 || member.general) ? { receipt: report.lossyApproval.receipt } : {}) }) };
}

function assertCurrentArtwork(plan, { report, digest }) {
  const evidence = plan.stars ?? plan.productionRow;
  if (!evidence || evidence.artworkApprovalDigest !== digest || evidence.variation !== report.variation ||
      plan.sourceEvidence !== report.checked.currentSourceDigest || plan.artwork.preparedSha256 !== report.checked.approval.sha256 ||
      plan.artwork.originalRef !== `drive:${report.checked.original.fileId}@revision:${report.checked.original.revisionId}`) {
    fail('STARS_ARTWORK_APPROVAL_CHANGED');
  }
}

export function row15Manifest(local) {
  const entry = readPreparationEvidence(local('manifest')).get(starsRow15.productSku);
  if (!entry?.artwork || entry.namedColors?.templateId !== starsRow15.templateId ||
      entry.artwork.lossyReview !== local('artworkReport') || entry.artwork.preparedSha256 !== starsRow15.pngSha256 ||
      entry.expectedShopifyTitle?.value !== starsRow15.title) fail('STARS_ROW_15_PHASE_C_MANIFEST_REQUIRED');
  return entry;
}

async function checkAdmission(member, local, shopify, existingStore) {
  if (!existingStore.hasVerifiedMockupifyDurability()) fail('MOCKUPIFY_DURABLE_STORAGE_REQUIRED');
  const manifest = member === starsRow15 ? row15Manifest(local) : member.general ?
    readPreparationEvidence(local('manifest')).get(member.productSku) : undefined;
  if (member.general && !manifest?.artwork) fail('PRODUCTION_ROW_ARTWORK_REQUIRED');
  const siblings = member.general ? await stage('VERIFIED_SIBLINGS', async () => {
    const shop = await shopify.verifyShop();
    const writer = new SupervisedMockupifyWriter({ store: existingStore, env: process.env, shopify });
    return writer.verifiedArtworkSiblings(manifest.artworkSku, member.productSku, shop);
  }) : undefined;
  const fresh = await stage('STARS_PHASE_C', () => runProductionCommand('production-prepare', [member.productSku],
    { evidence: local('manifest'), config: local('config') }, process.env, Date.now, undefined, stage, siblings));
  const { plan: phaseC } = fresh;
  const art = await stage('STARS_APPROVED_PNG', () => readArtwork(member, local, phaseC.source));
  if (member.general && (!manifest?.artwork || phaseC.expectedShopify.title?.value !== phaseC.source.title ||
      manifest.artwork.originalSha256 !== art.report.checked.original.sha256 ||
      (manifest.artwork.lossyReview !== undefined && (manifest.artwork.lossyReview !== local('artworkReport') || !art.report.lossyApproval)) ||
      mockupifyDigest(manifest) !== mockupifyDigest(readPreparationEvidence(local('manifest')).get(member.productSku)))) {
    fail('PRODUCTION_ROW_ARTWORK_OR_SOURCE_CHANGED');
  }
  if (fresh.state !== 'AWAITING_OWNER_REVIEW' || fresh.executionAuthorized !== false || !fresh.coverage.complete ||
      fresh.planDigest !== mockupifyDigest(phaseC) || phaseC.artwork.bytes !== art.bytes.length ||
      phaseC.sourceDigest !== art.report.checked.currentSourceDigest ||
      phaseC.artwork.preparedSha256 !== art.report.checked.approval.sha256) fail('STARS_PHASE_C_ADMISSION_MISMATCH');
  const shop = await shopify.verifyShop();
  if (shop.id !== phaseC.expectedShopify.shopId || shop.domain !== phaseC.expectedShopify.domain) fail('STARS_SHOP_MISMATCH');
  await shopify.verifyExportPublicationAccess();
  if (member === starsRow15) {
    const { source, colors, mappings, artwork, expectedShopify } = phaseC;
    const byName = new Map(manifest.namedColors.colors.map(color => [color.name, color]));
    if (!hasStarsRoyalSmall(colors.map(color => ({ ...color, id: color.mockupifyColorId })))) fail('STARS_ROYAL_SMALL_API_DISCREPANCY');
    if (mockupifyDigest(manifest) !== mockupifyDigest(row15Manifest(local)) ||
        source.sourceRow !== member.row || source.productSku !== member.productSku || source.artworkSku !== starsArtworkSku ||
        source.garment !== member.garment || source.title !== member.title || source.vendor !== member.vendor ||
        source.sheetArtworkName !== member.sheetArtworkName || source.completion !== null ||
        mappings.template.id !== member.templateId || artwork.originalSha256 !== starsOriginalSha256 ||
        artwork.originalRef !== `drive:${art.report.checked.original.fileId}@revision:${art.report.checked.original.revisionId}` ||
        !isDeepStrictEqual(colors.map(color => color.name), starsRow15ColorNames) ||
        !isDeepStrictEqual(colors.map(({ sizes, price, ...color }) => color), starsRow15ColorNames.map(name => byName.get(name))) ||
        expectedShopify.shopId !== member.shopId || expectedShopify.domain !== member.shopDomain ||
        expectedShopify.title?.value !== member.title || expectedShopify.variants.length !== member.variantCount) {
      fail('STARS_PHASE_C_ADMISSION_MISMATCH');
    }
  }
  return { art, fresh, manifest };
}

export function previewAdmission({ fresh }, member) {
  const { plan, planDigest, coverage, writeDeferral } = fresh;
  const { correlation } = plan.mockupify;
  return {
    state: 'AWAITING_OWNER_REVIEW', executionAuthorized: false, phaseCPlanDigest: planDigest, coverage, writeDeferral,
    source: { row: member.row, productSku: member.productSku, artworkSku: starsArtworkSku, garment: member.garment },
    batch: { name: correlation.batchName, id: null, expectedProductCount: 1, designReference: correlation.designReference },
    templateId: member.templateId,
    artwork: { preparedSha256: member.pngSha256, productionSha256: member.productionPngSha256,
      bytes: member.pngBytes, width: member.width, height: member.height, dpi: member.dpi },
    colors: plan.colors.map(({ name, mockupifyColorId, sizes }) => ({ name, mockupifyColorId, sizes })),
    expectedShopify: { shopId: member.shopId, domain: member.shopDomain, title: member.title, vendor: member.vendor,
      description: plan.source.description, designerAttribution: plan.artwork.designerAttribution, sourceTags: plan.source.tags,
      status: 'ACTIVE', requiredTag: 'adjust', livePublications: 0, stagedPublications: 0,
      variants: plan.expectedShopify.variants.map(({ options }) => ({ options })),
      retailPrices: null, priceEvidenceRequired: true },
    pending: ['Independent Mockupify shop linkage and initial Shopify output review',
      'Authoritative local journal registration, fresh operation preflight and separate owner approval for each operation'],
  };
}

export function parseProviderAttestation(value, now, row15 = false) {
  const input = object(value, 'Independent provider attestation');
  onlyKeys(input, ['verifiedBy', 'verifiedAt', 'review', 'output', 'ownerRetailReview', 'preparation'], 'Independent provider attestation');
  const verifiedBy = requiredText(input.verifiedBy, 'Operator who checked the installed account');
  const verifiedAt = integer(input.verifiedAt, 'When the provider was checked (Unix milliseconds)', 1, now);
  if (input.ownerRetailReview !== undefined && (!row15 || input.ownerRetailReview !== true)) fail('PROVIDER_PRICE_POLICY_INVALID');
  const ownerRetailReview = input.ownerRetailReview === true;
  const deferredHold = row15 && input.review?.publicationSafety === null;
  const review = parseMockupifyReview(input.review, deferredHold, ownerRetailReview);
  const output = object(input.output, 'Observed initial output');
  onlyKeys(output, ['reference', 'shopId', 'templateId', 'colorIds', 'livePublications', 'stagedPublications',
    'remainsUnpublishedUntilReview'], 'Observed initial output');
  // The review in this record is itself the operator's attested initial output.
  const provider = { ...output, product: review.product };
  return { review, provider, ownerRetailReview, digest: mockupifyDigest({ verifiedBy, verifiedAt, review, provider, ownerRetailReview, preparation: input.preparation }) };
}

function readProviderEvidence(local, member) {
  if (local.attestation) {
    if (local.legacyReview) fail('SUPERVISED_PROVIDER_EVIDENCE_CONFLICT');
    return parseProviderAttestation(readJson(local('providerAttestation'), 'Independent provider attestation'), Date.now(), member === starsRow15);
  }
  const review = parseMockupifyReview(readJson(local('metadataReview'), 'Initial product metadata'));
  const provider = readJson(local('exportEvidence'), 'Independent Mockupify initial output evidence');
  return { review, provider, digest: mockupifyDigest(provider) };
}

async function providerReads(member, local, shopify) {
  const input = readPreparationEvidence(local('manifest')).get(member.productSku);
  if (!input?.namedColors && member === starsRow15) fail('STARS_ROW_15_PHASE_C_MANIFEST_REQUIRED');
  const { catalog, templateFields } = await mockupifyReadOnly().listProductsForExportReview(member.templateId);
  const selected = member === starsRow15 ? input.namedColors.colors : null;
  const templates = catalog.filter(template => template.id === member.templateId && !template.library);
  const template = templates[0];
  if (templates.length !== 1 || selected && selected.some(color =>
      template.colors.filter(live => live.name === color.name && live.id === color.mockupifyColorId).length !== 1)) {
    fail('MOCKUPIFY_CATALOG_CHANGED');
  }
  const shop = await shopify.verifyShop();
  await shopify.verifyExportPublicationAccess();
  if (member === starsRow15 && (shop.id !== member.shopId || shop.domain !== member.shopDomain)) fail('STARS_SHOP_MISMATCH');
  return { state: 'PROVIDER_READS', executionAuthorized: false, shop, publicationReadAccess: true,
    template: { ...template, colors: template.colors.filter(color => !selected || selected.some(item => item.mockupifyColorId === color.id)) },
    templateFields, catalogPricesAreRetailEvidence: false,
    attestationRequiredFor: ['Mockupify linked shop', 'Initial Shopify output and channel defaults', 'Current Hextom hold before export'] };
}

function admissionPlan(member, local, { art, fresh, manifest }) {
  const { plan: phaseC } = fresh;
  const { review, provider, digest, ownerRetailReview } = readProviderEvidence(local, member);
  verifyExportEvidence(phaseC, review, provider, undefined, undefined,
    member.general ? { templateId: phaseC.mappings.template.id } : member, ownerRetailReview);
  const plan = {
    mode: 'production', correlation: phaseC.mockupify.correlation, source: phaseC.source,
    review, sourceEvidence: phaseC.sourceDigest,
    artwork: { originalRef: phaseC.artwork.originalRef, originalSha256: phaseC.artwork.originalSha256, preparedSha256: phaseC.artwork.preparedSha256 },
    ...(member.general ? { productionRow: { phaseCPlanDigest: fresh.planDigest, artworkApprovalDigest: art.digest,
      exportEvidenceDigest: digest, variation: art.report.variation, preparationEvidenceDigest: mockupifyDigest(manifest) } } :
      { stars: { phaseCPlanDigest: fresh.planDigest, artworkApprovalDigest: art.digest, exportEvidenceDigest: digest,
        variation: art.report.variation, ...(manifest ? { namedColorEvidenceDigest: mockupifyDigest(manifest) } : {}),
        ...(ownerRetailReview ? { ownerRetailReview: true } : {}) } }),
    colors: phaseC.colors.map(({ sizes, price, ...color }) => color),
    catalogColors: phaseC.colors.map(({ mockupifyColorId: id, name, sizes, price }) => ({ id, name, sizes, price })),
  };
  (member.general ? assertProductionRowPlan : assertStarsPlan)(plan);
  assertCurrentArtwork(plan, art);
  return plan;
}

export async function runSupervisedRow(args, authorizeProductionRow, guardDispatch) {
  const { positionals, values } = parseArgs({ args, allowPositionals: true, options: {
    register: { type: 'boolean' }, execute: { type: 'boolean' }, approval: { type: 'string' }, observation: { type: 'string' },
    'plan-digest': { type: 'string' },
  } });
  const [sku, action, path] = positionals;
  const member = starsAssignments.find(entry => entry.productSku === sku) ??
    (authorizeProductionRow && sku?.trim() ? { general: true, productSku: sku } : fail('STARS_ASSIGNMENT_SCOPE'));
  const preview = action === 'preview';
  const providerRead = action === 'provider-read';
  const admission = action === 'admit';
  const registration = admission && values.register;
  const reviewedRegistration = registration && (member === starsRow15 || member.general);
  if (positionals.length !== 3 || !path || !(providerRead && !member.general || (preview && member === starsRow15) || admission || mockupifyOperations.includes(action)) ||
      ((preview || providerRead || admission) && (values.execute || values.approval || values.observation)) ||
      ((preview || providerRead) && values.register) || reviewedRegistration && !values['plan-digest'] ||
      values['plan-digest'] && !registration ||
      (!preview && !providerRead && !admission && (values.register || !values.observation || !!values.execute !== !!values.approval))) {
    fail('STARS_WRITER_USAGE');
  }
  const local = packetPaths(path);
  const databasePath = requiredText(process.env.TEES4_DATABASE, 'Absolute authoritative TEES4_DATABASE');
  if (resolve(databasePath) !== databasePath) fail('STARS_ABSOLUTE_AUTHORITATIVE_DATABASE_REQUIRED');
  const { exportMarginMinutes } = settings(process.env);
  const shopify = new ShopifyReadonlyClient(shopifyExportReadConfig(process.env));
  if (providerRead) return providerReads(member, local, shopify);
  const identity = mockupifyCorrelation(masterInput.spreadsheetId, member.productSku);
  if (preview || admission) {
    const store = new Store(databasePath, { existing: true, readOnly: true });
    let evidence;
    try { evidence = await checkAdmission(member, local, shopify, store); }
    finally { store.close(); }
    if (preview) return previewAdmission(evidence, member);
    const plan = admissionPlan(member, local, evidence);
    const planDigest = mockupifyDigest(plan);
    const report = { productSku: member.productSku, ...identity, planDigest,
      phaseCPlanDigest: evidence.fresh.planDigest, executionAuthorized: false };
    if (!registration) return { ...report, state: 'ADMISSION_REVIEW', reviewPlan: plan,
      ...(member === starsRow15 ? { preview: previewAdmission(evidence, member) } : {}) };
    if (values['plan-digest'] !== undefined && values['plan-digest'] !== planDigest) fail('STARS_ADMISSION_REVIEW_CHANGED');
    const writable = new Store(databasePath, { existing: true });
    try {
      if (!writable.hasVerifiedMockupifyDurability()) fail('MOCKUPIFY_DURABLE_STORAGE_REQUIRED');
      guardDispatch?.();
      return { ...report, state: 'LOCAL_PLAN_REGISTERED', journal: writable.registerMockupifyPlan(plan) };
    } finally { writable.close(); }
  }

  const observation = parseStarsObservation(readJson(values.observation, 'Current provider observation'));
  const proof = async current => {
    const art = await readArtwork(member, local, current.source);
    assertCurrentArtwork(current, art);
    const { review, digest } = readProviderEvidence(local, member);
    if (member === starsRow15 && mockupifyDigest(row15Manifest(local)) !== current.stars.namedColorEvidenceDigest) {
      fail('STARS_PHASE_C_MANIFEST_CHANGED');
    }
    if (member.general && mockupifyDigest(readPreparationEvidence(local('manifest')).get(member.productSku)) !==
        current.productionRow.preparationEvidenceDigest) fail('PRODUCTION_ROW_PREPARATION_CHANGED');
    if (!isDeepStrictEqual(review, current.review) || digest !== (current.stars ?? current.productionRow).exportEvidenceDigest) {
      fail('STARS_INITIAL_OUTPUT_REVIEW_CHANGED');
    }
    return art;
  };
  const store = new Store(databasePath, { existing: true, readOnly: !values.execute });
  try {
    const journal = store.getMockupifyJournal(identity.correlationId);
    (member.general ? assertProductionRowPlan : assertStarsPlan)(journal.plan);
    const writer = new SupervisedMockupifyWriter({ store, env: process.env, mode: 'production', shopify, exportMarginMinutes, batchStage: stage,
      starsPreflight: { observation, verifyArtwork: proof }, guardDispatch,
      ...(member.general ? { authorizeProductionRow: () => authorizeProductionRow(store, journal.plan) } : {}) });
    const png = action === 'upload_design' ? readMockupifyPng(local('png')) : undefined;
    if (!values.execute) {
      const operation = await writer.reviewStarsOperation(identity.correlationId, action, png);
      return { state: 'OPERATION_REVIEW', executionAuthorized: false, productSku: member.productSku, ...identity, ...operation };
    }
    const result = await writer.dispatch(identity.correlationId, action, readApproval(values.approval), png);
    const reconciliationRequired = result.claims[action]?.state === 'uncertain';
    if (reconciliationRequired) process.exitCode = 1;
    return { journal: result, reconciliationRequired };
  } finally { store.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(JSON.stringify(await runSupervisedRow(process.argv.slice(2)), null, 2)); }
  catch (error) {
    console.log(JSON.stringify({ state: 'BLOCKED', executionAuthorized: false,
      issue: /^[A-Z][A-Z0-9_]+$/u.test(error.code ?? '') ? error.code : 'STARS_WRITER_FAILED' }, null, 2));
    process.exitCode = 1;
  }
}
