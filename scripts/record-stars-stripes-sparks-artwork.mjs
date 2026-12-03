import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isIndexedArtworkPng, inspectArtworkPng } from '../dist/src/artwork-png.js';
import { object, onlyKeys, readJson, requiredText } from '../dist/src/config.js';
import { googleDriveArtwork } from '../dist/src/google-drive-artwork.js';
import { readMasterInputSupervisedRows } from '../dist/src/google-sheets.js';
import { mockupifyReadOnly } from '../dist/src/mockupify-readonly.js';
import { readMockupifyPng, assertMockupifyPng } from '../dist/src/mockupify-preparation.js';
import { readPreparationEvidence } from '../dist/src/production-preparation-input.js';
import { runProductionCommand } from '../dist/src/production-cli.js';
import { parseArtworkConfig, readArtworkConfig } from '../dist/src/production-artwork-config.js';
import { verifyLocalArtworkSource } from '../dist/src/production-artwork.js';
import { bootstrapStarsArtworkConfig } from './bootstrap-stars-artwork-config.mjs';
import { assignment, verifyCatalog, verifySource } from './review-stars-stripes-sparks.mjs';
import { masterInput } from '../dist/src/sheets.js';

export const approvedSha256 = 'c26788ae32ba768bafd766f13471ad45e0c87d2f4af824e518fe715a539f979b';
const originalSha256 = 'f2e5c54c9af76be54aa5e63617bd6435c8297218551881a1c7f619dd54dcf2a7';
const derivativeApprovedOn = '2026-12-03';
const fail = code => { throw Object.assign(new Error(code), { code }); };
const emit = value => console.log(JSON.stringify(value, null, 2));
const format = value => JSON.stringify(value, null, 2) + '\n';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

export function checkCandidate(bytes) {
  assertMockupifyPng(bytes, approvedSha256);
  if (inspectArtworkPng(bytes, { staticOnly: true, expectedDpi: 300 }).width !== 3300) fail('STARS_ADULT_WIDTH_MISMATCH');
  return isIndexedArtworkPng(bytes) ? 'lossy' : 'lossless';
}

export function checkParentRequest(request) {
  if (request?.productSku !== assignment.productSku || request.artworkSku !== assignment.artworkSku ||
      request.rowNumber !== assignment.row || request.variation !== 'Adult' || request.sourceName !== assignment.sheetArtworkName + '.png') {
    fail('STARS_PARENT_ARTWORK_SCOPE_MISMATCH');
  }
}

// Source titles come from the same live, verified Master Input row that supplies
// description, vendor and tags for the production plan. Metadata review remains an
// independent check, never an alternate source for the title.
export function reviewedStarsTitle(rows, sourceDigest, priorTitle, metadataReview) {
  const liveRow = verifySource(rows);
  if (priorTitle && priorTitle.value !== liveRow.title) fail('STARS_EXISTING_TITLE_EVIDENCE_MISMATCH');
  if (metadataReview && metadataReview.product?.title !== liveRow.title) fail('STARS_REVIEWED_TITLE_MISMATCH');
  return {
    value: liveRow.title,
    evidence: `Master Input ${masterInput.spreadsheetId}, physical row ${assignment.row}, Column B (Product Title); verified source digest ${sourceDigest}`,
  };
}

async function saveNew(path, content) {
  try { await writeFile(path, content, { flag: 'wx', mode: 0o600 }); }
  catch (error) {
    if (error.code !== 'EEXIST' || !(await readFile(path)).equals(Buffer.from(content))) throw error;
  }
  return path;
}

export function planParentReview(rawConfig, enlargementApproval) {
  const reviewed = parseArtworkConfig(rawConfig);
  const pins = reviewed.approvedLinks.filter(pin => pin.artworkSku === assignment.artworkSku && pin.slot === 'original');
  const attributions = reviewed.attributions.filter(record => record.artworkSku === assignment.artworkSku);
  const pin = pins[0];
  if (pins.length !== 1 || !pin.revisionId || pin.sha256 !== originalSha256) fail('STARS_REVIEWED_ORIGINAL_PIN_REQUIRED');
  if (attributions.length !== 1) fail('STARS_REVIEWED_ATTRIBUTION_REQUIRED');
  if (reviewed.garmentVariations.get(assignment.garment) !== 'Adult') fail('STARS_ADULT_GARMENT_MAPPING_REQUIRED');
  const request = { row: String(assignment.row), 'product-sku': assignment.productSku, 'artwork-sku': assignment.artworkSku,
    'file-id': pin.fileId, 'source-name': assignment.sheetArtworkName + '.png', attribution: attributions[0].value, variation: 'Adult' };
  if (pin.upscaleApproval?.variations.includes('Adult')) return { request, isolatedConfig: null };
  if (!enlargementApproval) fail('STARS_ENLARGEMENT_APPROVER_AND_REFERENCE_REQUIRED');
  const approval = object(enlargementApproval, 'Recorded enlargement approval');
  onlyKeys(approval, ['approvedBy', 'evidence'], 'Recorded enlargement approval');
  const upscaleApproval = { approvedBy: requiredText(approval.approvedBy, 'Recorded enlargement approver'),
    evidence: requiredText(approval.evidence, 'Recorded enlargement evidence reference'), variations: ['Adult'] };
  // Preserve other links in the copy so shared-source conflict checks still apply.
  const pinIndex = reviewed.approvedLinks.indexOf(pin);
  const isolatedConfig = { ...rawConfig, approvedLinks: rawConfig.approvedLinks.map((entry, index) =>
    index === pinIndex ? { ...entry, upscaleApproval } : entry) };
  parseArtworkConfig(isolatedConfig);
  return { request, isolatedConfig };
}

function approvalFields(ownerApproval, needsCommit, needsReference) {
  const entry = object(ownerApproval, 'Existing owner visual approval details');
  const by = requiredText(entry.approvedBy, 'Recorded approver');
  const on = requiredText(entry.approvedOn, 'Recorded approval date');
  const time = Date.parse(on + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(on) || !Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== on ||
      time > Date.now() || (needsCommit && !/^[a-f0-9]{40}$/u.test(entry.workerCommit ?? '')) ||
      (needsReference && !(typeof entry.evidence === 'string' && entry.evidence.trim()))) fail('STARS_APPROVAL_RECORD_DETAILS_REQUIRED');
  return { 'approved-by': by, 'approved-on': on, ...(needsCommit ? { 'worker-commit': entry.workerCommit } : {}),
    ...(needsReference ? { evidence: entry.evidence } : {}) };
}

async function run(path) {
  delete process.env.TEES4_AUTOMATIC_SKU_POLICY_FILE;
  delete process.env.TEES4_AUTOMATIC_SKU_HEXTOM_FILE;
  const input = object(readJson(path, 'Stars receipt setup'), 'Stars receipt setup');
  onlyKeys(input, ['png', 'parentReport', 'config', 'manifest', 'artworkReport', 'metadataReview', 'exportEvidence',
    'ownerApproval', 'parentApproval', 'catalogReport', 'enlargementApproval', 'bootstrapSource'], 'Stars receipt setup');
  const root = dirname(resolve(path));
  const at = (key, fallback) => resolve(root, requiredText(input[key] ?? fallback, key));
  const png = at('png', '9412568726-Adult-Mockupify-REVIEW.png');
  const kind = checkCandidate(readMockupifyPng(png));
  const lossy = kind === 'lossy';
  let config;
  if (input.bootstrapSource) {
    if (input.config) fail('STARS_CHOOSE_REVIEWED_CONFIG_OR_BOOTSTRAP');
    const bootstrap = await bootstrapStarsArtworkConfig(input.bootstrapSource, input.enlargementApproval);
    if (!bootstrap.rawConfig) return { state: 'SOURCE_REVIEW_EVIDENCE_REQUIRED', verifiedTransferredSha256: approvedSha256, ...bootstrap };
    config = await saveNew(join(root, 'stars-row-15-artwork-config.json'), format(bootstrap.rawConfig));
  } else {
    config = at('config', process.env.TEES4_PRODUCTION_ARTWORK_CONFIG);
  }
  const output = join(root, 'stars-approved-' + approvedSha256.slice(0, 12));
  const parentOutput = join(root, 'stars-row-15-parent-review');
  const parent = at('parentReport', join(parentOutput, 'local-artwork-review.json'));
  if (basename(parent) !== 'local-artwork-review.json') fail('STARS_PARENT_REVIEW_REQUIRED');
  const planned = planParentReview(readJson(config, 'Reviewed source configuration'), input.enlargementApproval);
  if (planned.isolatedConfig) {
    config = await saveNew(join(root, 'stars-row-15-artwork-config.json'), format(planned.isolatedConfig));
  }
  const generatorFile = join(parentOutput, 'generator-commit.json');
  if (!existsSync(parent)) {
    if (input.parentReport) fail('STARS_NAMED_PARENT_REVIEW_NOT_FOUND');
    await runProductionCommand('production-artwork-review', [], { ...planned.request, config, output: parentOutput });
    const commit = process.env.TEES4_STARS_SETUP_COMMIT;
    if (/^[a-f0-9]{40}$/u.test(commit ?? '')) await saveNew(generatorFile, format({ commit }));
  }
  const parentData = object(readJson(parent, 'Approved Adult parent review'), 'Approved Adult parent review');
  checkParentRequest(parentData.request);
  if (parentData.original?.sha256 !== originalSha256) fail('STARS_PARENT_ORIGINAL_SHA256_MISMATCH');
  const parentReceiptPath = join(dirname(parent), 'local-artwork-approval.json');
  if (!existsSync(parentReceiptPath)) {
    const parentPng = join(dirname(parent), assignment.artworkSku + '-Adult.png');
    if (parentData.pngPath !== parentPng || hash(await readFile(parentPng)) !== parentData.generated?.sha256) {
      fail('STARS_PARENT_PNG_SHA256_MISMATCH');
    }
    const generator = !input.parentReport && existsSync(generatorFile) ? readJson(generatorFile, 'Recorded generator commit').commit : undefined;
    if (!input.parentApproval || !input.parentApproval.sha256 || input.parentApproval.sha256 !== parentData.generated?.sha256) {
      return { state: 'PARENT_VISUAL_RECEIPT_REQUIRED', verifiedTransferredSha256: approvedSha256,
        config, parentReport: parent, parentPng, parentSha256: parentData.generated.sha256, parentWorkerCommit: generator,
        missing: ['OWNER_VISUAL_APPROVAL_BOUND_TO_EXACT_RESIZED_PARENT_SHA256'] };
    }
    if (generator && input.parentApproval.workerCommit && input.parentApproval.workerCommit !== generator) fail('STARS_PARENT_GENERATOR_MISMATCH');
    await runProductionCommand('production-artwork-approve', [], {
      config, report: parent, ...approvalFields({ ...input.parentApproval, workerCommit: generator ?? input.parentApproval.workerCommit },
        true, false), sha256: input.parentApproval.sha256,
    });
  }
  const parentStatus = await runProductionCommand('production-artwork-approval-status', [], { config, report: parent });
  checkParentRequest(parentStatus.request);
  const report = at('artworkReport', join(output, lossy ? 'local-artwork-lossy-review.json' : 'local-artwork-optimization.json'));
  if (!existsSync(report)) {
    if (input.artworkReport) fail('STARS_NAMED_DERIVATIVE_REPORT_NOT_FOUND');
    const stage = await runProductionCommand(lossy ? 'production-artwork-lossy-stage' : 'production-artwork-optimize', [],
      { config, report: parent, output, candidate: png });
    if (stage.reportPath !== report || stage.derived?.sha256 !== approvedSha256) fail('STARS_STAGED_FILE_MISMATCH');
  }
  const saved = object(readJson(report, 'Derivative review'), 'Derivative review');
  if (saved.productSku !== assignment.productSku || saved.artworkSku !== assignment.artworkSku || saved.variation !== 'Adult' ||
      saved.original?.reportSha256 !== parentStatus.reportSha256 || saved.derived?.sha256 !== approvedSha256) {
    fail('STARS_DERIVATIVE_SCOPE_MISMATCH');
  }
  const receipt = join(dirname(report), lossy ? 'local-artwork-lossy-approval.json' : 'local-artwork-optimization-approval.json');
  if (!existsSync(receipt)) {
    if (!input.ownerApproval) return { state: 'DERIVATIVE_REVIEW_STAGED', verifiedTransferredSha256: approvedSha256,
      artworkReport: report, derivativeApprovedOn, missing: lossy ? ['DERIVATIVE_APPROVER_AND_EVIDENCE_REFERENCE'] :
        ['DERIVATIVE_APPROVER_AND_GENERATING_WORKER_COMMIT'] };
    await runProductionCommand(lossy ? 'production-artwork-lossy-approve' : 'production-artwork-optimization-approve', [], {
      config, report, ...approvalFields({ approvedOn: derivativeApprovedOn, ...input.ownerApproval }, !lossy, lossy), sha256: approvedSha256,
      ...(lossy ? { 'original-sha256': parentStatus.approval.sha256 } : {}),
    });
  }
  const checked = await runProductionCommand(lossy ? 'production-artwork-lossy-status' : 'production-artwork-optimization-status',
    [], { config, report });
  if (checked.status !== (lossy ? 'lossy_visual_approval_current' : 'derived_visual_approval_current') ||
      checked.approval.sha256 !== approvedSha256) fail('STARS_DERIVATIVE_RECEIPT_INVALID');

  const manifest = join(dirname(report), 'stars-phase-c-evidence.json');
  const metadataReview = at('metadataReview', 'reviewed-metadata.json');
  const exportEvidence = at('exportEvidence', 'verified-mockupify-output.json');
  const admissionInput = join(root, 'stars-admission-input.json');
  await saveNew(admissionInput, format({ png, artworkKind: kind, artworkReport: report, config, manifest, metadataReview, exportEvidence }));
  const missing = [
    ...(!existsSync(metadataReview) ? ['REVIEWED_SHOPIFY_METADATA_RETAIL_AND_HEXTOM_HOLD'] : []),
    ...(!existsSync(exportEvidence) ? ['INDEPENDENT_MOCKUPIFY_INITIAL_OUTPUT_AND_PUBLICATION_EVIDENCE'] : []),
  ];
  if (!existsSync(manifest)) {
    const artworkConfig = readArtworkConfig(config);
    const source = await verifyLocalArtworkSource(parentStatus.request, artworkConfig, googleDriveArtwork(artworkConfig.folders),
      readMasterInputSupervisedRows, Date.now);
    if (source.original.sha256 !== hash(source.originalBytes) || source.original.sha256 !== checked.pinnedOriginal.sha256 ||
        source.original.revisionId !== checked.pinnedOriginal.revisionId) fail('STARS_PINNED_SOURCE_CHANGED');
    const originalPath = await saveNew(join(dirname(report), 'stars-verified-drive-original.png'), source.originalBytes);
    const prior = input.manifest ? readPreparationEvidence(at('manifest')).get(assignment.productSku) : undefined;
    if (input.manifest && (!prior || prior.artworkSku !== assignment.artworkSku ||
        prior.sheetArtworkName !== assignment.sheetArtworkName || prior.designerAttribution !== source.attribution.value)) {
      fail('STARS_EXISTING_MANIFEST_SCOPE_MISMATCH');
    }
    let namedColors = prior?.namedColors;
    let observedColors;
    let evidence;
    if (!namedColors && input.catalogReport) {
      const catalog = object(readJson(at('catalogReport'), 'Existing Stars catalog review'), 'Existing Stars catalog review');
      if (catalog.assignment?.productSku !== assignment.productSku || catalog.liveCatalog?.templateId !== assignment.templateId ||
          catalog.liveCatalog.variantCount !== assignment.variantCount || catalog.sourceDigest !== checked.currentSourceDigest ||
          catalog.liveCatalog.colors.length !== 20 || new Set(catalog.liveCatalog.colors.map(color => color.id)).size !== 20) {
        fail('STARS_EXISTING_CATALOG_EVIDENCE_MISMATCH');
      }
      observedColors = catalog.liveCatalog.colors;
      evidence = at('catalogReport');
    } else if (!namedColors) {
      try {
        const catalog = verifyCatalog(await mockupifyReadOnly().listProductsForExportReview(assignment.templateId));
        observedColors = catalog.colors;
        evidence = await saveNew(join(dirname(report), 'stars-observed-catalog.json'), format(catalog));
      } catch (error) {
        return { state: 'ARTWORK_RECEIPT_READY', verifiedTransferredSha256: approvedSha256, artworkReport: report,
          receiptPath: checked.receiptPath, admissionInput, missing: [...missing, 'CURRENT_MOCKUPIFY_CATALOG'], catalogIssue: error.code ?? 'MOCKUPIFY_READ_FAILED' };
      }
    }
    namedColors ??= { templateId: assignment.templateId,
      colors: observedColors.map(color => ({ name: color.name, mockupifyColorId: color.id, evidence })) };
    // Master Input Column B is the authoritative intended product title. The independently
    // reviewed initial Shopify output remains a separate admission gate, not a title source.
    const expectedShopifyTitle = reviewedStarsTitle(await readMasterInputSupervisedRows(), checked.currentSourceDigest,
      prior?.expectedShopifyTitle, existsSync(metadataReview) && readJson(metadataReview, 'Stars metadata review'));

    const body = {
      schemaVersion: 1,
      assignments: [{
        productSku: assignment.productSku, artworkSku: assignment.artworkSku, sheetArtworkName: assignment.sheetArtworkName,
        designerAttribution: source.attribution.value,
        artwork: { originalPath, preparedPath: checked.pngPath,
          originalRef: `drive:${source.original.fileId}@revision:${source.original.revisionId}`,
          originalSha256: source.original.sha256, preparedSha256: approvedSha256, ...(lossy ? { lossyReview: report } : {}) },
        namedColors, expectedShopifyTitle,
      }],
    };
    const destination = expectedShopifyTitle ? manifest : join(dirname(manifest), 'stars-phase-c-evidence.draft.json');
    await saveNew(destination, format(body));
    if (destination !== manifest && !existsSync(manifest)) missing.push('FINAL_PHASE_C_EXPECTED_SHOPIFY_TITLE');
  }
  return { state: missing.length ? 'ADMISSION_INPUT_PREPARED_EVIDENCE_PENDING' : 'ADMISSION_INPUT_PREPARED',
    verifiedTransferredSha256: approvedSha256, artworkReport: report, receiptPath: checked.receiptPath, admissionInput, missing };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 3) fail('STARS_RECEIPT_SETUP_INPUT_REQUIRED');
    emit({ ...(await run(process.argv[2])), executionAuthorized: false, automaticSkuEnabled: false });
  } catch (error) {
    emit({ state: 'BLOCKED', issue: error.code ?? 'STARS_RECEIPT_SETUP_FAILED', executionAuthorized: false, automaticSkuEnabled: false });
    process.exitCode = 1;
  }
}
