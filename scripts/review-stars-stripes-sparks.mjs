import { pathToFileURL } from 'node:url';
import { batchStages } from '../dist/src/batch-stages.js';
import { readMasterInputSupervisedRows } from '../dist/src/google-sheets.js';
import { mockupifyCorrelation, readApprovedMockupifyConfig } from '../dist/src/mockupify-preparation.js';
import { mockupifyReadOnly } from '../dist/src/mockupify-readonly.js';
import { mockupifyDigest, mockupifyRequestDigest } from '../dist/src/mockupify-writer-model.js';
import { masterInput } from '../dist/src/sheets.js';

export const assignment = {
  row: 15, productSku: '9412568726-202', artworkSku: '9412568726', title: 'Stars, Stripes & Sparks',
  sheetArtworkName: 'elctrician tool flag', garment: 'Adult Shirt', vendor: 'Tees 4', templateId: 10679,
  variantCount: 156,
};
const names = [
  'Black', 'Coal', 'Charcoal', 'Heather Charcoal', 'Heather Graphite', 'Navy', 'Deep Blue', 'Indigo',
  'Heather Indigo Blue', 'Royal', 'Heather Royal', 'Burgundy', 'Heather Burgundy', 'Cardinal',
  'Forest Green', 'Military Green', 'Purple', 'Cassis', 'Brown', 'Teal',
];
const fail = code => { throw Object.assign(new Error(code), { code }); };

export function verifySource(rows) {
  const matching = rows.filter(row => row.productSku === assignment.productSku);
  const row = matching[0];
  if (matching.length !== 1 || rows.filter(row => row.sourceRow === assignment.row).length !== 1 ||
      row.sourceRow !== assignment.row || row.artworkSku !== assignment.artworkSku || row.title !== assignment.title ||
      row.sheetArtworkName !== assignment.sheetArtworkName || row.vendor !== assignment.vendor ||
      row.garment !== assignment.garment || row.completion !== null || !row.description?.trim() ||
      mockupifyDigest(row.rawColors?.split(',').map(name => name.trim()) ?? null) !== mockupifyDigest(names)) {
    fail('STARS_MASTER_INPUT_SCOPE_CHANGED');
  }
  return row;
}

export function verifyCatalog({ catalog, templateFields }) {
  const mapping = readApprovedMockupifyConfig().config.mappings.find(row => row.garment === assignment.garment);
  const templates = catalog.filter(row => row.id === assignment.templateId);
  const [template] = templates;
  if (mapping?.templateId !== assignment.templateId || templates.length !== 1 || template.library ||
      template.title !== mapping.templateTitle || template.type !== mapping.templateType) fail('STARS_TEMPLATE_CHANGED');
  const allColors = catalog.flatMap(row => row.colors);
  const colors = names.map(name => {
    const matches = template.colors.filter(color => color.name === name);
    const [color] = matches;
    if (matches.length !== 1 || !Number.isSafeInteger(color.id) || color.id < 1 ||
        allColors.filter(item => item.id === color.id).length !== 1 || !color.sizes.length ||
        new Set(color.sizes).size !== color.sizes.length || color.sizes.some(size => !size || size.trim() !== size) ||
        !/^\d+(?:\.\d{1,2})?$/u.test(color.price)) fail('STARS_TEMPLATE_COLOR_OR_SIZE_UNVERIFIED');
    return { name, id: color.id, sizes: color.sizes, catalogBasePrice: color.price };
  });
  const variantCount = colors.reduce((sum, color) => sum + color.sizes.length, 0);
  if (variantCount !== assignment.variantCount) fail('STARS_VARIANT_COUNT_MISMATCH');
  return { templateId: template.id, templateTitle: template.title, templateFields, variantCount, colors };
}

async function main() {
  const correlation = mockupifyCorrelation(masterInput.spreadsheetId, assignment.productSku);
  const request = { operation: 'create_batch', path: '/api/batches/', json: { name: correlation.batchName } };
  const stage = batchStages(event => console.error(JSON.stringify(event)));
  const [source, catalog, conflicts] = await Promise.allSettled([
    stage('STARS_SOURCE', async () => verifySource(await readMasterInputSupervisedRows())),
    stage('STARS_TEMPLATE', async () => verifyCatalog(await mockupifyReadOnly().listProductsForExportReview(assignment.templateId))),
    stage('STARS_REMOTE_CONFLICTS', async () => {
      const read = mockupifyReadOnly();
      const [batches, designs, exports] = await Promise.all([read.listBatches(), read.listDesigns(), read.listExports()]);
      const exactBatches = batches.filter(batch => batch.name === correlation.batchName);
      const ids = new Set(exactBatches.map(batch => batch.id));
      return {
        batches: exactBatches.map(batch => batch.id),
        designs: designs.filter(design => design.designReference === correlation.designReference ||
          ids.has(design.batchId) || design.title === assignment.title).map(design => design.id),
        exports: exports.filter(entry => entry.batch && (ids.has(entry.batch.id) ||
          entry.batch.name === correlation.batchName)).map(entry => entry.id),
      };
    }),
  ]);
  const value = result => result.status === 'fulfilled' ? result.value : null;
  const error = result => result.status === 'rejected' ? result.reason?.code ?? 'READ_FAILED' : null;
  const row = value(source);
  const currentCatalog = value(catalog);
  return {
    state: 'OWNER_REVIEW_REQUIRED', executionAuthorized: false, automaticSkuEnabled: false,
    assignment, correlation, approvedProductionPng: null,
    liveMasterInput: row, sourceDigest: row && mockupifyDigest([masterInput, [row]]),
    liveCatalog: currentCatalog, remoteConflicts: value(conflicts),
    readErrors: { source: error(source), catalog: error(catalog), remoteConflicts: error(conflicts) },
    operationPreviews: {
      create_batch: { request, requestDigest: mockupifyRequestDigest(request), approvalDigest: null },
      upload_design: { path: '/api/designs/', batch: null, designReference: correlation.designReference,
        sourceMetadata: row && { title: row.title, description: row.description, vendor: row.vendor, tags: row.tags },
        approvedPngSha256: null, requestDigest: null },
      start_export: { path: '/api/exports/', batch: null, colors: currentCatalog?.colors.map(color => color.id) ?? null,
        requestDigest: null },
    },
    requiredBeforeDispatch: ['REVIEWED_ORIGINAL_FOLDER_REVISION_AND_ATTRIBUTION', 'APPROVED_ADULT_PNG_AND_PHASE_C_PLAN',
      'FRESH_COMPLETE_SHOPIFY_DUPLICATE_CHECK_AND_LOCAL_JOURNAL_CLEARANCE', 'VERIFIED_INITIAL_SHOPIFY_METADATA_RETAIL_AND_PUBLICATION',
      'INDEPENDENT_HEXTOM_HOLD_AND_EXPORT_MARGIN', 'EXACT_WRITER_ADMISSION_AND_SEPARATE_OPERATION_APPROVAL'],
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(await main(), null, 2));
}
