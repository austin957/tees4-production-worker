import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { isDeepStrictEqual } from 'node:util';
import { inspectArtworkPng } from '../dist/src/artwork-png.js';
import { batchStages } from '../dist/src/batch-stages.js';
import { object, onlyKeys, readJson, requiredText, settings } from '../dist/src/config.js';
import { readMasterInputSupervisedRows } from '../dist/src/google-sheets.js';
import { parseMockupifyReview } from '../dist/src/mockupify-pilot.js';
import { assertMockupifyPng, mockupifyCorrelation, readMockupifyPng } from '../dist/src/mockupify-preparation.js';
import { readApproval } from '../dist/src/mockupify-writer-cli.js';
import { mockupifyDigest, mockupifyOperations } from '../dist/src/mockupify-writer-model.js';
import { previewMockupifyOperation, SupervisedMockupifyWriter } from '../dist/src/mockupify-writer.js';
import { readQueueArtworkReview } from '../dist/src/production-artwork-cli.js';
import { readArtworkConfig } from '../dist/src/production-artwork-config.js';
import { productionWidths } from '../dist/src/production-artwork-resize.js';
import { readArtworkHistory, runProductionCommand } from '../dist/src/production-cli.js';
import { ShopifyReadonlyClient, shopifyExportReadConfig } from '../dist/src/shopify-readonly.js';
import { masterInput } from '../dist/src/sheets.js';
import { assertStarsObservation, assertStarsPlan, parseStarsObservation, starsArtworkSku, starsAssignment, starsOriginalSha256 } from '../dist/src/stars-supervised.js';
import { Store } from '../dist/src/store.js';
import { verifyExportEvidence } from './prepare-stars-stripes-sparks-admission.mjs';

const fail = code => { throw Object.assign(new Error(code), { code }); };
const stage = batchStages(event => console.error(JSON.stringify(event)), name =>
  name === 'STARS_PHASE_C' ? 24 * 60_000 : name === 'SHOPIFY_PRODUCT_DETAILS' ? 15 * 60_000 : name === 'POST' ? 15_000 : 180_000);

function packetPaths(path) {
  const packet = object(readJson(path, 'Stars supervised input'), 'Stars supervised input');
  onlyKeys(packet, ['png', 'artworkKind', 'artworkReport', 'manifest', 'config', 'metadataReview', 'exportEvidence'], 'Stars supervised input');
  return key => resolve(dirname(resolve(path)), requiredText(packet[key], key));
}

async function readArtwork(member, local) {
  const config = local('config');
  const report = await readQueueArtworkReview(local('artworkReport'), { config }, process.env,
    readMasterInputSupervisedRows, Date.now, undefined, digest => readArtworkHistory(process.env, digest));
  if (report.productSku !== member.productSku || report.artworkSku !== starsArtworkSku || !report.checked ||
      report.checked.original.sha256 !== starsOriginalSha256 || !report.checked.original.revisionId ||
      readArtworkConfig(config).garmentVariations.get(member.garment) !== report.variation) {
    fail(report.issue ?? 'STARS_MEMBER_ARTWORK_RECEIPT_REQUIRED');
  }
  const bytes = readMockupifyPng(local('png'));
  assertMockupifyPng(bytes, report.checked.approval.sha256);
  if (inspectArtworkPng(bytes, { staticOnly: true, expectedDpi: 300 }).width !== productionWidths[report.variation]) {
    fail('STARS_ARTWORK_VARIATION_DIMENSIONS');
  }
  const { original, approval, sourceDigest } = report.checked;
  return { bytes, report, digest: mockupifyDigest({ original, approval, sourceDigest, variation: report.variation,
    reportedSha256: report.reportedSha256, derivedFromSha256: report.derivedFromSha256 }) };
}

function assertCurrentArtwork(plan, { report, digest }) {
  if (!plan.stars || plan.stars.artworkApprovalDigest !== digest || plan.stars.variation !== report.variation ||
      plan.sourceEvidence !== report.checked.currentSourceDigest || plan.artwork.preparedSha256 !== report.checked.approval.sha256 ||
      plan.artwork.originalRef !== `drive:${report.checked.original.fileId}@revision:${report.checked.original.revisionId}`) {
    fail('STARS_ARTWORK_APPROVAL_CHANGED');
  }
}

async function admit(member, local, shopify, existingStore) {
  if (!existingStore.hasVerifiedMockupifyDurability()) fail('MOCKUPIFY_DURABLE_STORAGE_REQUIRED');
  const art = await stage('STARS_APPROVED_PNG', () => readArtwork(member, local));
  const fresh = await stage('STARS_PHASE_C', () => runProductionCommand('production-prepare', [member.productSku],
    { evidence: local('manifest'), config: local('config') }, process.env, Date.now, undefined, stage));
  const { plan: phaseC } = fresh;
  if (!fresh.coverage.complete || fresh.planDigest !== mockupifyDigest(phaseC) ||
      phaseC.artwork.bytes !== art.bytes.length) fail('STARS_PHASE_C_ADMISSION_MISMATCH');
  const review = parseMockupifyReview(readJson(local('metadataReview'), 'Stars initial product metadata'));
  const provider = readJson(local('exportEvidence'), 'Independent Mockupify initial output evidence');
  verifyExportEvidence(phaseC, review, provider, undefined, undefined, member);
  await shopify.verifyExportPublicationAccess();
  const plan = {
    mode: 'production', correlation: phaseC.mockupify.correlation, source: phaseC.source,
    review, sourceEvidence: phaseC.sourceDigest,
    artwork: { originalRef: phaseC.artwork.originalRef, originalSha256: phaseC.artwork.originalSha256, preparedSha256: phaseC.artwork.preparedSha256 },
    stars: { phaseCPlanDigest: fresh.planDigest, artworkApprovalDigest: art.digest, exportEvidenceDigest: mockupifyDigest(provider),
      variation: art.report.variation },
    colors: phaseC.colors.map(({ sizes, price, ...color }) => color),
    catalogColors: phaseC.colors.map(({ mockupifyColorId: id, name, sizes, price }) => ({ id, name, sizes, price })),
  };
  assertStarsPlan(plan);
  assertCurrentArtwork(plan, art);
  return plan;
}

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    register: { type: 'boolean' }, execute: { type: 'boolean' }, approval: { type: 'string' }, observation: { type: 'string' },
  } });
  const [sku, action, path] = positionals;
  const member = starsAssignment(sku);
  const registration = action === 'admit';
  if (positionals.length !== 3 || !path || (!registration && !mockupifyOperations.includes(action)) ||
      (registration && (values.execute || values.approval || values.observation)) ||
      (!registration && (values.register || !values.observation || !!values.execute !== !!values.approval))) {
    fail('STARS_WRITER_USAGE');
  }
  const local = packetPaths(path);
  delete process.env.TEES4_AUTOMATIC_SKU_POLICY_FILE;
  delete process.env.TEES4_AUTOMATIC_SKU_HEXTOM_FILE;
  const databasePath = requiredText(process.env.TEES4_DATABASE, 'Absolute authoritative TEES4_DATABASE');
  if (resolve(databasePath) !== databasePath) fail('STARS_ABSOLUTE_AUTHORITATIVE_DATABASE_REQUIRED');
  const { exportMarginMinutes } = settings(process.env);
  const shopify = new ShopifyReadonlyClient(shopifyExportReadConfig(process.env));
  const readonly = new Store(databasePath, { existing: true, readOnly: true });
  const identity = mockupifyCorrelation(masterInput.spreadsheetId, member.productSku);
  let journal;
  let plan;
  try {
    if (registration) plan = await admit(member, local, shopify, readonly);
    else journal = readonly.getMockupifyJournal(identity.correlationId);
  } finally { readonly.close(); }
  if (registration) {
    const report = { productSku: member.productSku, ...identity, planDigest: mockupifyDigest(plan), executionAuthorized: false };
    if (!values.register) return { ...report, state: 'ADMISSION_REVIEW' };
    const store = new Store(databasePath, { existing: true });
    try {
      if (!store.hasVerifiedMockupifyDurability()) fail('MOCKUPIFY_DURABLE_STORAGE_REQUIRED');
      return { ...report, state: 'LOCAL_PLAN_REGISTERED', journal: store.registerMockupifyPlan(plan) };
    } finally { store.close(); }
  }

  assertStarsPlan(journal.plan);
  const observation = parseStarsObservation(readJson(values.observation, 'Current provider observation'));
  assertStarsObservation(journal, action, observation, Date.now(), exportMarginMinutes);
  if (journal.claims[action]) fail('MOCKUPIFY_ALREADY_CLAIMED');
  const preview = previewMockupifyOperation(journal, action, undefined, observation);
  const proof = async current => {
    const art = await readArtwork(member, local);
    assertCurrentArtwork(current, art);
    const review = parseMockupifyReview(readJson(local('metadataReview'), 'Stars initial product metadata'));
    const provider = readJson(local('exportEvidence'), 'Independent initial output evidence');
    if (!isDeepStrictEqual(review, current.review) || mockupifyDigest(provider) !== current.stars.exportEvidenceDigest) {
      fail('STARS_INITIAL_OUTPUT_REVIEW_CHANGED');
    }
    return art;
  };
  if (!values.execute) {
    await stage('STARS_APPROVED_PNG', () => proof(journal.plan));
    assertStarsObservation(journal, action, observation, Date.now(), exportMarginMinutes);
    return { state: 'OPERATION_REVIEW', executionAuthorized: false, productSku: member.productSku, ...identity, ...preview };
  }
  const approval = readApproval(values.approval);
  if (approval.operation !== action || approval.digest !== preview.approvalDigest || approval.expiresAt <= Date.now()) {
    fail('MOCKUPIFY_APPROVAL_REQUIRED');
  }
  const store = new Store(databasePath, { existing: true });
  try {
    const writer = new SupervisedMockupifyWriter({ store, env: process.env, mode: 'production', shopify, exportMarginMinutes, batchStage: stage,
      starsPreflight: { observation, verifyArtwork: proof } });
    const result = await writer.dispatch(identity.correlationId, action, approval,
      action === 'upload_design' ? readMockupifyPng(local('png')) : undefined);
    const reconciliationRequired = result.claims[action]?.state === 'uncertain';
    if (reconciliationRequired) process.exitCode = 1;
    return { journal: result, reconciliationRequired };
  } finally { store.close(); }
}

try { console.log(JSON.stringify(await main(), null, 2)); }
catch (error) {
  console.log(JSON.stringify({ state: 'BLOCKED', executionAuthorized: false,
    issue: /^[A-Z][A-Z0-9_]+$/u.test(error.code ?? '') ? error.code : 'STARS_WRITER_FAILED' }, null, 2));
  process.exitCode = 1;
}
