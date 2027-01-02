import { assertStandingColorScope, supplierColorKey, type VerifiedSupplierColors } from './production-supplier-color-mapping.js';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { inspectArtworkPng, isIndexedArtworkPng } from './artwork-png.js';
import { conflictingDriveCredit } from './artwork-attribution.js';
import type { MasterInputArtworkRow } from './google-sheets.js';
import type { googleDriveArtwork } from './google-drive-artwork.js';
import { assertMockupifyPng, readMockupifyPng } from './mockupify-preparation.js';
import type { SupervisedSourceRow } from './mockupify-writer-model.js';
import { mockupifyDigest } from './mockupify-writer-model.js';
import { WorkerError } from './model.js';
import { readStableArtwork } from './production-artwork.js';
import type { ArtworkConfig } from './production-artwork-config.js';
import { parseArtworkSourceNotes } from './production-artwork-source.js';
import { standingMockupPreviewPolicy } from './production-mockupify-standing-policy.js';
import { masterInput } from './sheets.js';
import type { StagingManifest } from './production-mockupify-dispatch-plan.js';

/**
 * Evidence reconciliation only. This is NOT a Phase C preparation manifest and
 * grants no permission to upload designs, create Mockupify batches or export.
 *
 * The finished production PNG is not proof of its original source revision.
 * Original provenance must be independently verified, even for a file already
 * present in the approved production destination.
 */
export type PhaseCArtworkEvidence = {
  artworkSku: string;
  variation: 'Adult' | 'Youth' | 'Toddler' | 'Infant';
  designId: string;
  designName: string;
  designer: string;
  productionDriveFileId: string;
  productionSha256: string;
  mockupifySha256: string;
  originalDriveFileId: string | null;
  originalSha256: string | null;
  sourceVerified: boolean;
};

export type PhaseCArtworkReconciliation = {
  mode: 'read_only';
  executionAuthorized: false;
  artworkSku: string;
  variation: string;
  status: 'PROVENANCE_VERIFIED' | 'HOLD';
  blockers: string[];
  proof: {
    designId: string;
    designer: string;
    productionDriveFileId: string;
    productionSha256: string;
    mockupifySha256: string;
    originalDriveFileId: string | null;
    originalSha256: string | null;
  };
};

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const hash = /^[a-f0-9]{64}$/u;

/**
 * Reconcile independently supplied authoritative identity and original-source
 * observations with a locally staged image. Never manufacture source approval.
 */
export function reconcilePhaseCArtwork(
  input: PhaseCArtworkEvidence,
  manifest: StagingManifest,
  readCandidate: (path: string) => Buffer = path => readFileSync(path),
): PhaseCArtworkReconciliation {
  const blockers: string[] = [];
  if (!input.designId.trim() || !input.designName.trim() || !input.designer.trim()) {
    blockers.push('DESIGN_REGISTRY_OR_ATTRIBUTION_REQUIRED');
  }
  if (manifest.schemaVersion !== 1 || manifest.mode !== 'local_mockupify_staging' ||
      manifest.executionAuthorized !== false || manifest.artworkSku !== input.artworkSku) {
    blockers.push('MOCKUP_STAGING_IDENTITY_MISMATCH');
  }
  const matches = manifest.outputs.filter(row =>
    row.artworkSku === input.artworkSku && row.variation === input.variation);
  if (matches.length !== 1) blockers.push('MOCKUP_STAGING_VARIATION_NOT_UNIQUE');
  const output = matches.length === 1 ? matches[0]! : null;
  if (output) {
    if (!['MOCKUP_ASSET_METHOD_APPROVED', 'LOSSLESS_MOCKUPIFY_READY'].includes(output.status)) {
      blockers.push('MOCKUP_ASSET_METHOD_NOT_APPROVED');
    }
    if (output.driveFileId !== input.productionDriveFileId ||
        output.productionSha256 !== input.productionSha256 ||
        output.mockupifySha256 !== input.mockupifySha256 ||
        !hash.test(input.productionSha256) || !hash.test(input.mockupifySha256)) {
      blockers.push('PRODUCTION_STAGING_PROVENANCE_MISMATCH');
    }
    if (!output.candidatePath) blockers.push('MOCKUP_ASSET_NOT_STAGED');
    else {
      try {
        const bytes = readCandidate(output.candidatePath);
        if (bytes.length !== output.candidateBytes || sha256(bytes) !== output.mockupifySha256) {
          blockers.push('MOCKUP_ASSET_CHECKSUM_MISMATCH');
        }
      } catch { blockers.push('MOCKUP_ASSET_READ_FAILED'); }
    }
  }
  if (!input.productionDriveFileId.trim()) blockers.push('PRODUCTION_DRIVE_ID_REQUIRED');
  if (!input.sourceVerified || !input.originalDriveFileId?.trim() ||
      !input.originalSha256 || !hash.test(input.originalSha256)) {
    blockers.push('ORIGINAL_SOURCE_VERIFICATION_REQUIRED');
  }
  // A complete local handoff is not export authorization. Fresh Drive, Sheets,
  // catalog, duplicate, and Phase C policy checks remain mandatory.
  return {
    mode: 'read_only',
    executionAuthorized: false,
    artworkSku: input.artworkSku,
    variation: input.variation,
    status: blockers.length ? 'HOLD' : 'PROVENANCE_VERIFIED',
    blockers: [...new Set(blockers)],
    proof: {
      designId: input.designId,
      designer: input.designer,
      productionDriveFileId: input.productionDriveFileId,
      productionSha256: input.productionSha256,
      mockupifySha256: input.mockupifySha256,
      originalDriveFileId: input.originalDriveFileId,
      originalSha256: input.originalSha256,
    },
  };
}


const kittensOriginal = {
  fileId: '1uTqqD3gvY24__DnCDQyRXSo63QVczXl4',
  revisionId: '0Bxp2bQCH2I1McmhVNGFaUWlZSlFWYVk5aGpPRnVXcWhTbVZrPQ',
  sha256: '29fe79a6b6843659876a3df7842716d38c59b04868712a7bd05d5607f39b3a71',
  filename: '2.png', artworkName: 'Christmas Kittens', designer: 'test test',
};
export const kittensPhaseCAssignments = new Map([
  ['7216454957-202LS', { artworkSku: '7216454957', garment: 'Adult LongSleeve Shirt', variation: 'Adult' }],
  ['2874528761-235', { artworkSku: '2874528761', garment: 'Youth Shirt', variation: 'Youth' }],
  ['2874528761-320Y', { artworkSku: '2874528761', garment: 'Youth Sweatshirt', variation: 'Youth' }],
  ['7216454957-320', { artworkSku: '7216454957', garment: 'Adult Sweatshirt', variation: 'Adult' }],
] as const);

const stop = (code: string, message: string): never => { throw new WorkerError(code, message); };
const sharedSkus = new Set(standingMockupPreviewPolicy.reviewedExamples.map(asset => String(asset.artworkSku)));
type PilotOriginal = typeof kittensOriginal;
type PilotAsset = { artworkSku: string; variation: 'Adult' | 'Youth'; productionSha256: string; mockupSha256: string };

function verifySharedSource(rows: MasterInputArtworkRow[], config: ArtworkConfig, original: PilotOriginal) {
  const relevant = rows.filter(row => row.artworkSku && sharedSkus.has(row.artworkSku));
  const related = relevant.map(row => ({ row, notes: parseArtworkSourceNotes(row.notes) }));
  const submissions = new Set(related.flatMap(({ notes }) => notes.submissions));
  const contributors = new Set(related.flatMap(({ notes }) => notes.contributors));
  const creditRows = relevant.flatMap(row => row.ledgerCredits ?? []);
  const ledgerIds = new Set(creditRows.flatMap(credit => credit.artworkId ? [credit.artworkId] : []));
  const ledgerContributors = new Set(creditRows.flatMap(credit => credit.contributor ? [credit.contributor] : []));
  if (submissions.size > 1 || contributors.size > 1 || ledgerIds.size > 1 || ledgerContributors.size > 1 ||
      [...submissions].some(id => ledgerIds.size && !ledgerIds.has('affiliate:' + id)) ||
      [...contributors].some(id => ledgerContributors.size && !ledgerContributors.has(id)) ||
      related.some(({ row, notes }) => row.sheetArtworkName !== original.artworkName || notes.invalidReference ||
        notes.ids.some(id => id !== original.fileId) || notes.filenames.some(name => name !== original.filename)) ||
      rows.some(row => !sharedSkus.has(row.artworkSku ?? '') && parseArtworkSourceNotes(row.notes).ids.includes(original.fileId))) {
    stop('PHASE_C_SHARED_ORIGINAL_CONFLICT', 'Resolve conflicting Master Input or ledger references for the shared original.');
  }
  for (const sku of sharedSkus) {
    if (!related.some(({ row, notes }) => row.artworkSku === sku && notes.ids.includes(original.fileId))) {
      stop('PHASE_C_ORIGINAL_REFERENCE_REQUIRED', 'Each shared Artwork SKU needs the current Master Input Drive reference.');
    }
    const reviewed = config.attributions.filter(entry => entry.artworkSku === sku);
    const siblings = relevant.filter(row => row.artworkSku === sku);
    const designers = siblings.flatMap(row => (row.ledgerCredits ?? []).flatMap(credit => credit.designer ? [credit.designer] : []));
    const descriptions = siblings.flatMap(row => [...(row.description ?? '').matchAll(/^\s*Designed by ([^\r\n]+)$/gimu)]
      .map(match => match[1]!.trim().replace(/\.$/u, '')));
    if (reviewed.length > 1 || reviewed.some(entry => entry.value !== original.designer || entry.sheetVendor !== undefined) ||
        [...designers, ...descriptions].some(designer => designer !== original.designer)) {
      stop('PHASE_C_SHARED_ATTRIBUTION_CONFLICT', 'The shared original has conflicting reviewed or authoritative designer credit.');
    }
    if (!reviewed.length && !designers.length && !descriptions.length) {
      stop('PHASE_C_ATTRIBUTION_REQUIRED', 'Supply the existing verified designer record for both Artwork SKUs.');
    }
  }
  return [...ledgerIds][0] ?? 'drive:' + original.fileId;
}

export async function verifyStagedPhaseCArtwork(options: {
  row: SupervisedSourceRow;
  rows: MasterInputArtworkRow[];
  config: ArtworkConfig;
  manifests: StagingManifest[];
  createDrive: typeof googleDriveArtwork;
  readCandidate?: (path: string) => Buffer;
}, original = kittensOriginal, reviewedAssets: readonly PilotAsset[] = standingMockupPreviewPolicy.reviewedExamples) {
  const { row, rows, config, manifests, createDrive } = options;
  const scope = kittensPhaseCAssignments.get(row.productSku as Parameters<typeof kittensPhaseCAssignments.get>[0]);
  if (!scope || row.artworkSku !== scope.artworkSku || row.garment !== scope.garment ||
      config.garmentVariations.get(row.garment) !== scope.variation || row.sheetArtworkName !== original.artworkName || row.completion !== null) {
    return stop('PHASE_C_MOCKUP_VARIATION_MISMATCH', 'The staged artwork must match the exact reviewed Product SKU and required garment variation.');
  }
  const matches = rows.filter(item => item.productSku === row.productSku);
  const current = matches[0];
  if (matches.length !== 1 || !current || rows.filter(item => item.sourceRow === row.sourceRow).length !== 1) {
    return stop('PREPARATION_SOURCE_CHANGED', 'The approved product must match one current physical Master Input row.');
  }
  const { notes: _notes, ledgerCredits: _ledgerCredits, ...source } = current;
  if (!isDeepStrictEqual(source, row)) return stop('PREPARATION_SOURCE_CHANGED', 'Master Input changed after discovery.');
  const designId = verifySharedSource(rows, config, original);
  const asset = reviewedAssets.find(item => item.artworkSku === scope.artworkSku && item.variation === scope.variation)!;
  const candidates = manifests.flatMap(manifest => manifest.artworkSku === asset.artworkSku ?
    manifest.outputs.filter(output => output.variation === scope.variation).map(output => ({ manifest, output })) : []);
  if (candidates.length !== 1) return stop('MOCKUP_STAGING_VARIATION_NOT_UNIQUE', 'Supply one approved staging entry for the exact artwork and variation.');
  const { manifest, output } = candidates[0]!;
  if (output.status !== 'MOCKUP_ASSET_METHOD_APPROVED' || manifest.standingMethodApproval !== standingMockupPreviewPolicy.policy ||
      output.standingApproval?.policy !== standingMockupPreviewPolicy.policy || output.standingApproval.reviewRequired !== false ||
      output.standingApproval.providerWriteAuthorized !== false || output.productionSha256 !== asset.productionSha256 ||
      output.mockupifySha256 !== asset.mockupSha256 || !output.candidatePath) {
    return stop('PREPARATION_LOSSY_APPROVAL_REQUIRED', 'Require the exact existing mockup-only approval and staged file for this pilot.');
  }
  const png = (options.readCandidate ?? readMockupifyPng)(output.candidatePath);
  assertMockupifyPng(png, asset.mockupSha256);
  const dimensions = inspectArtworkPng(png, { staticOnly: true, expectedDpi: 300 });
  if (!isIndexedArtworkPng(png) || dimensions.width !== 1800 || dimensions.height !== 1800 ||
      output.dimensions?.width !== 1800 || output.dimensions?.height !== 1800) {
    return stop('PHASE_C_MOCKUP_DIMENSIONS', 'Require the exact reviewed indexed 1800 × 1800 at 300 DPI mockup PNG.');
  }

  const pins = config.approvedLinks.filter(pin => pin.slot === 'original' &&
    (sharedSkus.has(pin.artworkSku) || pin.fileId === original.fileId));
  if (pins.some(pin => !sharedSkus.has(pin.artworkSku) || pin.fileId !== original.fileId ||
      pin.sha256 !== original.sha256 || (pin.revisionId !== null && pin.revisionId !== original.revisionId)) ||
      new Set(pins.map(pin => pin.artworkSku)).size !== pins.length || new Set(pins.map(pin => pin.folderId)).size > 1) {
    return stop('PHASE_C_SHARED_ORIGINAL_CONFLICT', 'The configured source pins conflict with the reviewed shared original.');
  }
  const folders = config.folders.filter(folder => folder.slots.includes('original') && (!pins.length || pins[0]!.folderId === folder.id));
  if (!folders.length) return stop('PHASE_C_ORIGINAL_FOLDER_REQUIRED', 'Configure the existing authorized original artwork folder.');
  const drive = createDrive(folders);
  const located = [];
  for (const folder of folders) {
    for (const file of await drive.list(folder.id)) if (file.id === original.fileId) located.push({ folder, file });
  }
  if (located.length !== 1) return stop('PHASE_C_ORIGINAL_NOT_FOUND', 'Locate the exact approved original in one authorized Drive folder.');
  const { folder, file } = located[0]!;
  if (file.revisionId !== original.revisionId) return stop('ARTWORK_APPROVED_REVISION_MISMATCH', 'The current head revision differs from the approved original.');
  if (file.name !== original.filename || file.mimeType !== 'image/png' || file.artworkSkus.some(sku => !sharedSkus.has(sku)) ||
      file.artworkRoles.some(role => role !== 'original') || file.artworkVariations.length ||
      pins.some(pin => (pin.version !== null && pin.version !== file.version) ||
        (pin.ownerEmail !== null && !file.owners.some(owner => owner.email === pin.ownerEmail)))) {
    return stop('PHASE_C_SHARED_ORIGINAL_CONFLICT', 'The current Drive original does not match the existing source evidence.');
  }
  if (conflictingDriveCredit(original.designer, file.attributions)) {
    return stop('PHASE_C_SHARED_ATTRIBUTION_CONFLICT', 'Drive and the verified designer record disagree.');
  }
  if (sha256(await readStableArtwork(drive, folder.id, file)) !== original.sha256) {
    return stop('ARTWORK_APPROVED_CHECKSUM_MISMATCH', 'The current original Drive bytes differ from the approved source.');
  }
  const reconciliation = reconcilePhaseCArtwork({
    artworkSku: asset.artworkSku, variation: scope.variation, designId, designName: original.artworkName, designer: original.designer,
    productionDriveFileId: output.driveFileId, productionSha256: asset.productionSha256, mockupifySha256: asset.mockupSha256,
    originalDriveFileId: original.fileId, originalSha256: original.sha256, sourceVerified: true,
  }, manifest, () => png);
  if (reconciliation.status !== 'PROVENANCE_VERIFIED') {
    return stop(reconciliation.blockers[0]!, 'The staged mockup does not reconcile with the verified artwork evidence.');
  }
  return {
    scope: 'mockup_only' as const, policy: standingMockupPreviewPolicy.policy, executionAuthorized: false as const,
    sourceDigest: mockupifyDigest([masterInput, [row]]), realizedSource: { folderId: folder.id, revisionId: file.revisionId },
    originalRef: `drive:${file.id}@revision:${original.revisionId}`, originalSha256: original.sha256,
    preparedSha256: asset.mockupSha256, preparedPath: output.candidatePath, variation: scope.variation,
    provenance: reconciliation.proof, png,
  };
}
export type VerifiedStagedPhaseCArtwork = Omit<Awaited<ReturnType<typeof verifyStagedPhaseCArtwork>>, 'variation' | 'realizedSource' | 'preparedPath' | 'provenance'> & {
  provenance: Omit<PhaseCArtworkReconciliation['proof'], 'productionDriveFileId' | 'productionSha256'> & {
    productionDriveFileId?: string; productionSha256?: string;
    preparation?: import('./mockupify-preparation-worker.js').PreparationReceipt;
  };
  variation: PhaseCArtworkEvidence['variation'];
  preparedPath: string | null;
  realizedSource: { folderId: string; revisionId: string | null; version?: string };
};

type ColorCatalog = readonly {
  id: number; library: boolean; colors: { id: number; name: string; price: string; sizes: string[] }[];
}[];

function resolvePhaseCColors<T>(templateId: number, catalog: ColorCatalog, selections: { name: string; evidence: T }[]) {
  const templates = catalog.filter(template => template.id === templateId && !template.library);
  if (templates.length !== 1) return stop('PREPARATION_GARMENT_UNMAPPED', 'The approved non-library template is unavailable.');
  const idCounts = new Map<number, number>();
  for (const template of catalog) {
    for (const color of template.colors) idCounts.set(color.id, (idCounts.get(color.id) ?? 0) + 1);
  }
  const chosen = selections.map(selection => {
    const colors = templates[0]!.colors.filter(color => color.name === selection.name);
    const color = colors[0];
    if (colors.length !== 1 || !color?.sizes.length || idCounts.get(color.id) !== 1) {
      return stop('SUPPLIER_COLOR_UNAVAILABLE', 'A selected color is unavailable or ambiguous in the current template. Hold the entire product.');
    }
    assertStandingColorScope(templateId, [color]);
    return { ...selection, color };
  });
  if (new Set(chosen.map(entry => entry.color.id)).size !== chosen.length) {
    return stop('PREPARATION_COLOR_EVIDENCE', 'Multiple selections resolved to the same Mockupify color.');
  }
  return chosen;
}

const twoDigitCode = /^\d{2}$/u;

export function resolveStagedPhaseCColors(row: SupervisedSourceRow, templateId: number, catalog: ColorCatalog, mappings: VerifiedSupplierColors) {
  const codes = row.rawColors?.split(',').map(code => code.trim()) ?? [];
  if (!codes.length || new Set(codes).size !== codes.length || codes.some(code => !twoDigitCode.test(code))) {
    return stop('PREPARATION_COLOR_EVIDENCE', 'Supply unique two-digit supplier selections from Master Input.');
  }
  const selections = codes.map(code => {
    const mapping = mappings.get(supplierColorKey(templateId, code));
    if (!mapping) return stop('SUPPLIER_COLOR_CODE_MAPPING_REQUIRED',
      `Review supplier color code ${code} for Mockupify template ${templateId} before using this row.`);
    return { name: mapping.mockupifyColorName, evidence: { code, mapping } };
  });
  return resolvePhaseCColors(templateId, catalog, selections).map(({ color, evidence }) => ({ color, ...evidence }));
}

export function resolveStandingPhaseCColors(row: SupervisedSourceRow, templateId: number, catalog: ColorCatalog, mappings: VerifiedSupplierColors) {
  const selections = row.rawColors?.split(',').map(name => name.trim()) ?? [];
  if (selections.some(name => !name) || new Set(selections).size !== selections.length) {
    return stop('PREPARATION_COLOR_EVIDENCE', 'Supply distinct Master Input color selections.');
  }
  if (!selections.length || selections.some(name => /^\d+$/u.test(name))) {
    const chosen = resolveStagedPhaseCColors(row, templateId, catalog, mappings);
    return { chosen: chosen.map(({ code, color }) => ({ selection: code, color })), evidence: {
      supplierColors: chosen.map(({ code, color, mapping }) => ({
        brand: 'Tultex', style: row.productSku!.slice(row.artworkSku!.length + 1), code,
        name: color.name, mockupifyColorId: color.id, evidence: `${mapping.approvedBy}: ${mapping.evidence}`,
      })),
    } };
  }
  const chosen = resolvePhaseCColors(templateId, catalog, selections.map(name => ({
    name, evidence: 'Exact Master Input color name and authenticated Mockupify template catalog',
  })));
  return { chosen: chosen.map(({ name, color }) => ({ selection: name, color })), evidence: {
    supplierColors: [],
    namedColors: { templateId, colors: chosen.map(({ name, color, evidence }) => ({ name, mockupifyColorId: color.id, evidence })) },
  } };
}
