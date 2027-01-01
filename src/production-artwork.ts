import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { conflictingDriveCredit, verifyArtworkAttribution } from './artwork-attribution.js';
import { artworkName, classifyArtwork, sourceArtworkName } from './artwork-classification.js';
import type { ArtworkClassification } from './artwork-classification.js';
import { inspectArtworkPng } from './artwork-png.js';
import { isDriveArtworkEntry, maxArtworkBytes } from './google-drive-artwork.js';
import type { DriveArtworkFile, googleDriveArtwork } from './google-drive-artwork.js';
import { destinationArtworkUpload, driveArtworkNameKey } from './google-drive-artwork-upload.js';
import { assertMockupifyPng, mockupifyDesignPngMaxBytes, parsePhaseCMockupifyInput } from './mockupify-preparation.js';
import { mockupifyDigest } from './mockupify-writer-model.js';
import type { SupervisedSourceRow } from './mockupify-writer-model.js';
import { WorkerError } from './model.js';
import { artworkVariations, productionArtworkName } from './production-artwork-config.js';
import type { ArtworkAttribution, ArtworkConfig, ArtworkFolder, ArtworkSlot, ArtworkVariation, ApprovedArtworkLink, AutomaticArtworkConfig } from './production-artwork-config.js';
import { productionWidths, resizeProductionArtwork } from './production-artwork-resize.js';
import { pendingProductionItems } from './production-discovery.js';
import type { ProductionItem } from './production-discovery.js';
import { maxDiscoveryAgeMs } from './production-preparation.js';
import type { PreparationEvidence } from './production-preparation-input.js';
import type { ProductionQueue } from './production-queue.js';
import { masterInput } from './sheets.js';

type Snapshot = ReturnType<ProductionQueue['snapshot']>;
type Drive = ReturnType<typeof googleDriveArtwork>;

export interface Candidate {
  artworkSku: string;
  folder: ArtworkFolder;
  file: DriveArtworkFile;
  reasons: string[];
  classification: ArtworkClassification;
  sha256: string | null;
  dimensions: { width: number; height: number } | null;
  verifiedAt: string | null;
  existingApprovedLink: ApprovedArtworkLink | null;
  linkVerified: boolean;
  stagedPath: string | null;
  issue: string | null;
  inspectionReused?: true;
  previousRevision?: { version: string | null; revisionId: string | null };
}

export interface ArtworkAssignment {
  workId: string;
  productSku: string;
  artworkSku: string | null;
  variation: ArtworkVariation | null;
  state: 'VERIFIED_ARTWORK' | 'CANDIDATE_REVIEW' | 'MISSING_ORIGINAL' | 'MISSING_PRODUCTION' | 'MISSING_PROVENANCE' |
    'MISSING_ATTRIBUTION' | 'CONFLICTING_ATTRIBUTION' | 'CONFLICTING_REVISION';
  issues: string[];
  attribution: ArtworkAttribution | null;
  originalCandidates: string[];
  productionCandidates: string[];
  ambiguousCandidates?: string[];
  generatedArtwork?: string;
  manifestIncluded: boolean;
}

type GeneratedArtwork = Omit<Awaited<ReturnType<typeof resizeProductionArtwork>>, 'bytes'> & { stagedPath: string; sizeBytes: number };
type ArtworkProductionResult = {
  artworkSku: string;
  variation: ArtworkVariation;
  original: ReturnType<typeof driveAssetEvidence>;
  attributionEvidence: string;
  name: string | null;
  existingFileIds: string[];
  issues: string[];
  generated: GeneratedArtwork | null;
  namingApproval: AutomaticArtworkConfig['namingApproval'];
  upscaleApproval: ApprovedArtworkLink['upscaleApproval'] | null;
  uploadPlan: ReturnType<ReturnType<typeof destinationArtworkUpload>['plan']> | null;
};

type ManifestRow = { productSku: string; driveProvenance: ReturnType<typeof provenance> } & PreparationEvidence;

function driveAssetEvidence(candidate: Candidate) {
  return {
    fileId: candidate.file.id, folderId: candidate.folder.id, driveId: candidate.file.driveId,
    ...(candidate.folder.slots.length > 1 ? { slot: candidate.classification.slot } : {}),
    version: candidate.file.version, revisionId: candidate.file.revisionId, sha256: candidate.sha256,
    owners: candidate.file.owners, evidence: candidate.existingApprovedLink!.evidence,
    approvedBy: candidate.existingApprovedLink!.approvedBy,
  };
}

function provenance(original: Candidate, production: Candidate | ArtworkProductionResult, attribution: ArtworkAttribution) {
  return { original: driveAssetEvidence(original),
    production: 'generated' in production ? { kind: 'generated' as const, slot: production.variation, name: production.name,
      output: production.generated, namingApproval: production.namingApproval, upscaleApproval: production.upscaleApproval,
      uploadPlan: production.uploadPlan } : driveAssetEvidence(production),
    attributionEvidence: attribution.evidence, ...(attribution.sheetVendor ? { reviewedAttribution: attribution } : {}) };
}
type Pending = { item: ProductionItem; productSku: string; row: SupervisedSourceRow | undefined; variation: ArtworkVariation | null };

export function pendingArtworkAssignments(snapshot: Snapshot, sources: Map<string, SupervisedSourceRow[]>, config: ArtworkConfig) {
  const items = new Map(snapshot.items.map(item => [item.id, item]));
  for (const item of pendingProductionItems(snapshot.pending)) {
    if (!items.has(item.id)) items.set(item.id, item);
  }
  return [...items.values()].flatMap((item): Pending[] => {
    if (item.productSku === null || item.state === 'COMPLETED' || item.exportAssessment === 'EXISTING_PRODUCT_VERIFIED' ||
        item.shopifyProductId || item.dispatches.length) return [];
    const source = item.source && sources.get(item.source.digest);
    const found = source && source.length === 1 ? source[0] : undefined;
    const row = found && found.productSku === item.productSku && found.artworkSku === item.artworkSku &&
      mockupifyDigest([masterInput, [found]]) === item.source?.digest ? found : undefined;
    return [{ item, productSku: item.productSku, row, variation: config.garmentVariations.get(row?.garment ?? '') ?? null }];
  }).sort((a, b) => a.productSku.localeCompare(b.productSku) || a.item.id.localeCompare(b.item.id));
}

export function activeArtworkAssignments(snapshot: Snapshot, sources: Map<string, SupervisedSourceRow[]>, config: ArtworkConfig) {
  return pendingArtworkAssignments(snapshot, sources, config).filter(({ item, row }) => item.state === 'AWAITING_EXPORT' &&
    item.exportAssessment === 'NO_MATCH_IN_COMPLETE_SCAN' && !item.potentialDuplicate && !!item.artworkSku &&
    item.source?.kind === 'live' && row?.sourceRow === item.source.rowNumbers[0] && item.source.rowNumbers.length === 1 &&
    row?.completion === null);
}

function candidateKey(folderId: string, fileId: string) {
  return folderId + '/' + fileId;
}

export function skuToken(sku: string) {
  const escaped = sku.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^\\p{L}\\p{N}])${escaped}(?:$|[^\\p{L}\\p{N}])`, 'u');
}

export function artworkSourceStems(folder: ArtworkFolder, stem: string) {
  return folder.classificationRules.flatMap(rule => rule.nameSuffix && stem.endsWith(rule.nameSuffix) ?
    [stem.slice(0, -rule.nameSuffix.length)] : []);
}

export function artworkMatchReasons(identity: { names: Set<string>; token: RegExp }, artworkSku: string,
  file: DriveArtworkFile, stem: string, sourceStems: string[], pin: ApprovedArtworkLink | null, filenameSlot?: ArtworkVariation) {
  return [
    ...(pin ? ['EXISTING_APPROVED_LINK'] : []),
    ...(filenameSlot ? ['CONFIGURED_PRODUCTION_FILENAME'] : []),
    ...(file.artworkSkus.includes(artworkSku) ? ['EXACT_ARTWORK_SKU_METADATA'] : []),
    ...(identity.token.test(stem) ? ['EXACT_ARTWORK_SKU_TOKEN'] : []),
    ...(identity.names.has(stem) ? ['EXACT_SOURCE_ARTWORK_NAME'] : []),
    ...(sourceStems.some(name => identity.names.has(name)) ? ['EXACT_SOURCE_ARTWORK_NAME_WITH_SUFFIX'] : []),
  ];
}

export function artworkSlotMetadataConflicts(file: DriveArtworkFile, slot: ArtworkSlot) {
  return file.artworkRoles.some(role => role !== (slot === 'original' ? 'original' : 'production')) ||
    file.artworkVariations.some(variation => slot === 'original' || variation !== slot);
}

export function checkArtworkLink(candidate: Pick<Candidate, 'file' | 'sha256' | 'artworkSku'>, link: ApprovedArtworkLink): string | null {
  const file = candidate.file;
  if ((link.version !== null && link.version !== file.version) ||
      (link.revisionId !== null && link.revisionId !== file.revisionId)) return 'ARTWORK_APPROVED_REVISION_MISMATCH';
  if (file.artworkSkus.some(sku => sku !== link.artworkSku)) return 'ARTWORK_SKU_METADATA_CONFLICT';
  if ((!file.driveId || link.ownerEmail) && !file.owners.some(owner => owner.email === link.ownerEmail)) return 'ARTWORK_OWNERSHIP_UNVERIFIED';
  if (candidate.sha256 !== null && candidate.sha256 !== link.sha256) return 'ARTWORK_APPROVED_CHECKSUM_MISMATCH';
  return null;
}

function conflictingFileLinks(links: ApprovedArtworkLink[]) {
  if (links.length < 2) return false;
  return links.some(link => link.slot !== 'original') ||
    new Set(links.map(link => link.artworkSku)).size !== links.length ||
    (['sha256', 'version', 'revisionId', 'ownerEmail'] as const).some(field =>
      new Set(links.map(link => link[field]).filter(value => value !== null)).size > 1);
}

export async function readStableArtwork(drive: Drive, folderId: string, file: DriveArtworkFile,
  download: Drive['download'] = drive.download.bind(drive)) {
  const before = await drive.stat(folderId, file.id);
  if (!isDeepStrictEqual(before, file)) throw new WorkerError('ARTWORK_REVISION_CHANGED', 'Drive file changed before download.');
  const bytes = await download(folderId, before);
  const after = await drive.stat(folderId, file.id);
  if (!isDeepStrictEqual(before, after)) throw new WorkerError('ARTWORK_REVISION_CHANGED', 'Drive file changed during download.');
  return bytes;
}

async function inspectCandidate(candidate: Candidate, drive: Drive, clock: () => number) {
  const { file, folder } = candidate;
  if (!file.version && !file.revisionId) {
    candidate.issue = 'ARTWORK_REVISION_UNAVAILABLE';
    return null;
  }
  try {
    const bytes = await readStableArtwork(drive, folder.id, file);
    candidate.sha256 = createHash('sha256').update(bytes).digest('hex');
    candidate.verifiedAt = new Date(clock()).toISOString();
    if (file.mimeType !== 'image/png') {
      candidate.issue = 'ARTWORK_UNSUPPORTED_TYPE';
      return null;
    }
    candidate.dimensions = inspectArtworkPng(bytes);
    if (file.reportedDimensions && !isDeepStrictEqual(candidate.dimensions, file.reportedDimensions)) {
      candidate.issue = 'ARTWORK_DIMENSION_CONFLICT';
      return null;
    }
    return bytes;
  } catch (error) {
    if (!(error instanceof WorkerError)) throw error;
    if (error.code === 'DRIVE_ARTWORK_RATE_LIMIT') throw error;
    candidate.issue = error.code;
    return null;
  }
}

async function verifyCandidateLink(candidate: Candidate, bytes: Buffer | null, stage?: (digest: string, bytes: Buffer) => Promise<string>) {
  const pin = candidate.existingApprovedLink;
  if (!pin || candidate.issue || candidate.classification.slot !== pin.slot) return;
  if (stage && bytes && pin.slot !== 'original') {
    try {
      assertMockupifyPng(bytes, pin.sha256);
    } catch (error) {
      if (!(error instanceof WorkerError)) throw error;
      candidate.issue = error.code;
      return;
    }
  }
  if (stage && bytes) candidate.stagedPath = await stage(pin.sha256, bytes);
  candidate.linkVerified = true;
}

export type LocalArtworkRequest = {
  rowNumber: number; productSku: string; artworkSku: string; fileId: string; sourceName: string;
  attribution: string; variation: ArtworkVariation;
};

export function artworkSourceDigest(row: SupervisedSourceRow) {
  const { title: _title, description: _description, ...identity } = row;
  return mockupifyDigest(['local-artwork-source-v1', masterInput, identity]);
}

export async function verifyLocalArtworkSource(request: LocalArtworkRequest, config: ArtworkConfig, drive: Drive,
  readSource: () => Promise<SupervisedSourceRow[]>, clock: () => number, options?: { verifyCredit: () => boolean; exactSheetReference?: boolean }) {
  const { rowNumber, productSku, artworkSku, fileId, sourceName, attribution, variation } = request;
  const matchName = config.automaticProduction && config.approvedLinks.some(pin => pin.artworkSku === artworkSku &&
    pin.slot === 'original' && pin.folderId === config.automaticProduction?.sourceFolderId && pin.fileId === fileId) ?
    sourceArtworkName : artworkName;
  const verifyRow = (rows: SupervisedSourceRow[]) => {
    const matches = rows.filter(row => row.productSku === productSku);
    const row = matches[0];
    if (matches.length !== 1 || !row || rows.filter(candidate => candidate.sourceRow === rowNumber).length !== 1 ||
        row.sourceRow !== rowNumber || row.artworkSku !== artworkSku ||
        row.completion !== null || !row.sheetArtworkName?.trim() ||
        config.garmentVariations.get(row.garment ?? '') !== variation) {
      throw new WorkerError('ARTWORK_LOCAL_SOURCE_UNVERIFIED', 'Verify the exact live Master Input row, both SKUs, artwork name, garment and attribution.');
    }
    const verification = verifyArtworkAttribution({ artworkSku, records: config.attributions, rows: [row],
      companyRows: rows, expectedCredit: attribution, exactDescription: true, allowUnconfiguredCredit: true });
    if (!(options ? options.verifyCredit() : verification.status === 'verified')) {
      const code = verification.attribution?.sheetVendor ? 'CONFLICTING_DESIGNER_ATTRIBUTION' : 'ARTWORK_LOCAL_SOURCE_UNVERIFIED';
      throw new WorkerError(code, 'Verify the reviewed attribution against Master Input for this artwork.');
    }
    const sheetArtworkStem = matchName(row.sheetArtworkName);
    if (rows.some(other => other.artworkSku === artworkSku && other.sheetArtworkName !== null &&
        matchName(other.sheetArtworkName) !== sheetArtworkStem)) {
      throw new WorkerError('CONFLICTING_SHEET_ARTWORK_NAMES', 'Master Input has conflicting artwork names for this Artwork SKU.');
    }
    return { sourceDigest: mockupifyDigest([masterInput, [row]]), artworkDigest: artworkSourceDigest(row), sheetArtworkStem };
  };
  const { sourceDigest, artworkDigest, sheetArtworkStem } = verifyRow(await readSource());
  const automatic = config.automaticProduction;
  const pins = config.approvedLinks.filter(link => link.artworkSku === artworkSku && link.slot === 'original');
  const pin = pins[0];
  const folder = config.folders.find(entry => entry.id === pin?.folderId);
  if (pins.length !== 1 || !pin || !folder || pin.fileId !== fileId || !pin.revisionId) {
    throw new WorkerError('ARTWORK_LOCAL_PIN_UNVERIFIED', 'Supply one independently approved original link with its exact Drive revision and SHA-256.');
  }
  const filePins = config.approvedLinks.filter(link => link.folderId === folder.id && link.fileId === fileId);
  if (conflictingFileLinks(filePins)) {
    throw new WorkerError('ARTWORK_LOCAL_PIN_UNVERIFIED', 'The exact Drive original has conflicting approval records.');
  }
  const mixed = folder.role === 'mixed';
  const naming = mixed ? { filenameTemplate: '{ArtworkSKU}-{Variation}.png' } : automatic;
  const name = naming && productionArtworkName(naming, artworkSku, variation);
  if ((!mixed && (folder.role !== 'original' || folder.id !== automatic?.sourceFolderId)) ||
      !name || (name !== `${artworkSku}-${variation}.png` && name !== `${artworkSku}.png`)) {
    throw new WorkerError('ARTWORK_CONFIGURATION', 'Use an authorized mixed folder or the automatic original folder with the standard local filename.');
  }
  const sharedSkus = new Set(filePins.map(link => link.artworkSku));
  const attributions = config.attributions.filter(entry => entry.artworkSku === artworkSku);
  if (attributions.length !== 1 || attributions[0]?.value !== attribution ||
      config.attributions.some(entry => sharedSkus.has(entry.artworkSku) && entry.value !== attribution)) {
    throw new WorkerError('CONFLICTING_DESIGNER_ATTRIBUTION', 'Supply one reviewed attribution matching the requested designer text.');
  }
  const token = skuToken(artworkSku);
  // Both names can reveal competing files. Only the exact approved Drive pin identifies the original.
  const relatedStems = new Set([matchName(sourceName), sheetArtworkStem]);
  const competingOriginal = (entry: DriveArtworkFile) => {
    if (entry.id === fileId) return false;
    const stem = matchName(entry.name);
    if (stem === matchName(sourceName) || (!options?.exactSheetReference && relatedStems.has(stem))) return true;
    if (options?.exactSheetReference) return entry.artworkSkus.includes(artworkSku) || token.test(stem);
    const usesRelatedName = folder.classificationRules.some(({ nameSuffix }) =>
      nameSuffix && stem.endsWith(nameSuffix) && relatedStems.has(stem.slice(0, -nameSuffix.length)));
    if (!usesRelatedName && !entry.artworkSkus.includes(artworkSku) && !token.test(stem)) return false;
    if (!mixed) return true;
    const relatedPins = config.approvedLinks.filter(link => link.folderId === folder.id && link.fileId === entry.id);
    const classification = classifyArtwork(folder, entry, null, null);
    // Only the pinned original is downloaded. An unverified dimension rule can still make a related file ambiguous.
    return entry.artworkSkus.some(sku => sku !== artworkSku) || conflictingFileLinks(relatedPins) ||
      relatedPins.some(link => link.slot === 'original' || (classification.slot !== null && link.slot !== classification.slot)) ||
      classification.issue === 'ARTWORK_VARIATION_CONFLICT' || classification.possibleSlots.includes('original') ||
      folder.classificationRules.some(rule => rule.slot === 'original' && rule.dimensions);
  };
  const files = await drive.list(folder.id);
  const file = files.find(entry => entry.id === fileId);
  if (!file || file.name !== sourceName || files.some(competingOriginal)) {
    throw new WorkerError('ARTWORK_LOCAL_ORIGINAL_UNVERIFIED', 'The exact approved original must be identifiable without competing source candidates.');
  }
  if (file.artworkRoles.some(role => role !== 'original') || file.artworkVariations.length ||
      conflictingDriveCredit(attribution, file.attributions)) {
    throw new WorkerError('ARTWORK_LOCAL_METADATA_CONFLICT', 'Drive metadata conflicts with the reviewed original or attribution.');
  }
  const candidate: Candidate = {
    artworkSku, folder, file, reasons: ['EXISTING_APPROVED_LINK'], classification: classifyArtwork(folder, file, pin, null),
    existingApprovedLink: pin, linkVerified: false, sha256: null, dimensions: null, verifiedAt: null, stagedPath: null, issue: null,
  };
  if (candidate.classification.slot !== 'original') {
    throw new WorkerError('ARTWORK_VARIATION_CONFLICT', 'The approved original slot conflicts with artwork classification evidence.');
  }
  candidate.issue = checkArtworkLink(candidate, pin);
  if (candidate.issue) throw new WorkerError(candidate.issue, 'Drive metadata differs from the approved original pin.');
  const original = await inspectCandidate(candidate, drive, clock);
  const issue = candidate.issue ?? checkArtworkLink(candidate, pin);
  if (issue || !original) throw new WorkerError(issue ?? 'ARTWORK_LOCAL_ORIGINAL_UNVERIFIED', 'The exact Drive original could not be verified.');
  if (classifyArtwork(folder, file, pin, candidate.dimensions).slot !== 'original') {
    throw new WorkerError('ARTWORK_VARIATION_CONFLICT', 'The approved original slot conflicts with artwork classification evidence.');
  }
  return { originalBytes: original, name, sourceDigest, artworkDigest, originalPin: pin, originalApprovalDigest: mockupifyDigest(pin),
    original: { ...driveAssetEvidence(candidate), name: file.name, dimensions: candidate.dimensions },
    attribution: attributions[0], upscaleApproval: pin.upscaleApproval?.variations.includes(variation) ? pin.upscaleApproval : null,
    async assertCurrentSource() {
      if (verifyRow(await readSource()).sourceDigest !== sourceDigest) {
        throw new WorkerError('PRODUCTION_SOURCE_CHANGED', 'Master Input changed during local artwork review.');
      }
    },
  };
}

export async function reviewProductionArtwork(...args: Parameters<typeof verifyLocalArtworkSource>) {
  const { originalBytes, assertCurrentSource, upscaleApproval, originalPin: _originalPin, ...evidence } = await verifyLocalArtworkSource(...args);
  const { bytes, ...generated } = await resizeProductionArtwork(originalBytes, args[0].variation, !!upscaleApproval, args[4]);
  await assertCurrentSource();
  return { bytes, ...evidence, generated, upscaleApproval: generated.upscaled ? upscaleApproval : null };
}

const revisionIssues = new Set([
  'ARTWORK_REVISION_CHANGED', 'ARTWORK_REVISION_CHANGED_SINCE_INVENTORY', 'ARTWORK_APPROVED_REVISION_MISMATCH', 'ARTWORK_APPROVED_CHECKSUM_MISMATCH', 'DRIVE_ARTWORK_UNAUTHORIZED_FILE',
]);

function selectEvidence(matches: Candidate[], pins: ApprovedArtworkLink[], issues: Set<string>, label: 'ORIGINAL' | 'PRODUCTION', ambiguous: boolean) {
  if (matches.length > 1) issues.add(`DUPLICATE_ARTWORK_SKU_${label}`);
  if (new Set(matches.map(candidate => candidate.file.name)).size < matches.length) issues.add(`DUPLICATE_FILENAME_${label}`);
  if (pins.length > 1) issues.add(`CONFLICTING_APPROVED_LINKS_${label}`);
  if (!matches.length && !ambiguous) issues.add(`MISSING_${label}_ARTWORK`);
  if (!pins.length) issues.add(`MISSING_${label}_PROVENANCE`);
  const verified = matches.filter(candidate => candidate.linkVerified);
  return !ambiguous && matches.length === 1 && pins.length === 1 && verified.length === 1 ? verified[0] : undefined;
}

async function generateProductionArtwork(options: {
  config: AutomaticArtworkConfig; original: Candidate; attribution: ArtworkAttribution; candidates: Candidate[]; variation: ArtworkVariation;
  pins: ApprovedArtworkLink[]; names: Map<string, number>; destinationFiles: Map<string, DriveArtworkFile[]>;
  clock: () => number; readStaged: (path: string) => Promise<Buffer>; stage: (digest: string, bytes: Buffer) => Promise<string>;
}): Promise<ArtworkProductionResult> {
  const { config, original, attribution, candidates, variation, pins, names, destinationFiles, readStaged, stage } = options;
  const source = await readStaged(original.stagedPath!);
  const sourceSha256 = original.sha256!;
  if (createHash('sha256').update(source).digest('hex') !== sourceSha256) {
    throw new WorkerError('ARTWORK_STAGED_SOURCE_CHANGED', 'The local original no longer matches the independently reviewed SHA-256.');
  }
  const adapter = destinationArtworkUpload(config.sourceFolderId, config.destination);
  const artworkSku = original.artworkSku;
  const name = productionArtworkName(config, artworkSku, variation);
  const key = name && driveArtworkNameKey(name);
  const existing = key ? destinationFiles.get(key) ?? [] : [];
  const approval = original.existingApprovedLink!.upscaleApproval;
  const upscaleApproval = original.dimensions!.width < productionWidths[variation] && approval?.variations.includes(variation) ? approval : null;
  const issues: string[] = [];
  const result: ArtworkProductionResult = { artworkSku, variation, original: driveAssetEvidence(original),
    attributionEvidence: attribution.evidence, name, existingFileIds: existing.map(file => file.id).sort(),
    issues, generated: null, namingApproval: config.namingApproval, upscaleApproval, uploadPlan: null };
  if (!key) issues.push('ARTWORK_OUTPUT_NAME_INVALID');
  if ((key && (names.get(key) ?? 0) > 1) || existing.length > 1) issues.push('ARTWORK_OUTPUT_NAME_DUPLICATE');
  if (existing.length) issues.push('ARTWORK_FINISHED_NAME_EXISTS');
  if (pins.some(pin => pin.slot === variation) ||
      candidates.some(candidate => candidate.classification.possibleSlots.includes(variation))) {
    issues.push('ARTWORK_EXISTING_PRODUCTION_EVIDENCE');
  }
  if (issues.length) return result;

  let resized: Awaited<ReturnType<typeof resizeProductionArtwork>>;
  try {
    resized = await resizeProductionArtwork(source, variation, !!upscaleApproval, options.clock);
  } catch (error) {
    if (!(error instanceof WorkerError)) throw error;
    issues.push(error.code);
    return result;
  }
  const { bytes, ...metadata } = resized;
  result.generated = { ...metadata, sizeBytes: bytes.length, stagedPath: await stage(metadata.sha256, bytes) };
  if (!config.namingApproval) {
    issues.push('ARTWORK_NAMING_APPROVAL_REQUIRED');
  } else if (bytes.length > maxArtworkBytes) {
    issues.push('ARTWORK_UPLOAD_VERIFICATION_LIMIT');
  } else {
    const { id: fileId, version, revisionId } = original.file;
    result.uploadPlan = adapter.plan(name!, { artworkSku, variation, sourceSha256, fileId, version, revisionId, outputSha256: metadata.sha256 });
  }
  try {
    assertMockupifyPng(bytes, metadata.sha256);
  } catch (error) {
    if (!(error instanceof WorkerError)) throw error;
    issues.push(error.code);
  }
  return result;
}

function phaseCEntry(assignment: Pending, original: Candidate, production: Candidate | ArtworkProductionResult, attribution: ArtworkAttribution,
  inputs: Map<string, PreparationEvidence>, approvedTemplates: ReadonlyMap<string, number>, issues: Set<string>, queueComplete: boolean): ManifestRow | undefined {
  const { item, row, productSku } = assignment;
  if (!row?.sheetArtworkName || !row.artworkSku || item.source?.kind !== 'live' || row.completion !== null) {
    issues.add('MASTER_INPUT_SOURCE_UNVERIFIED');
    return undefined;
  }
  const input = inputs.get(productSku);
  if (!input?.namedColors && !input?.supplierColors.length) issues.add('MISSING_SUPPLIER_COLOR_MAPPING');
  else if (input.artworkSku !== row.artworkSku || input.sheetArtworkName !== row.sheetArtworkName ||
      input.designerAttribution !== attribution.value) issues.add('SUPPLIER_COLOR_SOURCE_CONFLICT');
  const templateId = row.garment ? approvedTemplates.get(row.garment) : undefined;
  if (templateId === undefined) issues.add('MISSING_APPROVED_MOCKUPIFY_GARMENT');
  if (!queueComplete || item.state !== 'AWAITING_EXPORT' || item.exportAssessment !== 'NO_MATCH_IN_COMPLETE_SCAN' || item.potentialDuplicate) {
    issues.add('PHASE_C_QUEUE_REVIEW_REQUIRED');
  }
  if (issues.has('MISSING_SUPPLIER_COLOR_MAPPING') || issues.has('SUPPLIER_COLOR_SOURCE_CONFLICT') ||
      issues.has('MISSING_APPROVED_MOCKUPIFY_GARMENT') || issues.has('PHASE_C_QUEUE_REVIEW_REQUIRED')) return undefined;

  const version = original.file.revisionId ? `revision:${original.file.revisionId}` : `version:${original.file.version}`;
  const prepared = 'generated' in production ? production.generated! : production;
  const png = { originalRef: `drive:${original.file.id}@${version}`, originalSha256: original.sha256!, preparedSha256: prepared.sha256! };
  try {
    parsePhaseCMockupifyInput({
      source: { row: row.sourceRow, sheetArtworkName: row.sheetArtworkName, title: row.title, artworkSku: row.artworkSku, productSku,
        garment: row.garment, rawColors: row.rawColors, completion: row.completion, evidence: item.source.reference },
      supplierColors: input!.supplierColors, ...(input!.namedColors ? { namedColors: input!.namedColors } : {}), png,
    }, templateId);
  } catch (error) {
    if (!(error instanceof WorkerError)) throw error;
    issues.add(['MOCKUPIFY_SUPPLIER_COLORS', 'MOCKUPIFY_NAMED_COLORS'].includes(error.code) ? 'MISSING_SUPPLIER_COLOR_MAPPING' : error.code);
    return undefined;
  }
  return { productSku, artworkSku: row.artworkSku, sheetArtworkName: row.sheetArtworkName, designerAttribution: attribution.value,
    driveProvenance: provenance(original, production, attribution),
    artwork: { ...png, originalPath: original.stagedPath!, preparedPath: prepared.stagedPath! },
    supplierColors: input!.supplierColors, ...(input!.namedColors ? { namedColors: input!.namedColors } : {}),
    expectedShopifyTitle: input!.expectedShopifyTitle };
}

type DiscoveryOptions = {
  snapshot: Snapshot; sources: Map<string, SupervisedSourceRow[]>; config: ArtworkConfig; drive: Drive; clock?: () => number; liveAttributionRows?: readonly SupervisedSourceRow[] | undefined;
} & ({
  phaseCInputs: Map<string, PreparationEvidence>; approvedTemplates: ReadonlyMap<string, number>;
  stage: (digest: string, bytes: Buffer) => Promise<string>;
  readStaged?: (path: string) => Promise<Buffer>;
  inventory?: never;
} | {
  inventory: { artworkSku: string | null; previous: Candidate[] };
  phaseCInputs?: never; approvedTemplates?: never; stage?: never; readStaged?: never;
});

export async function discoverProductionArtwork(options: DiscoveryOptions) {
  const { snapshot, sources, config, drive, inventory, phaseCInputs, approvedTemplates, stage, clock = Date.now } = options;
  const pending = inventory ? activeArtworkAssignments(snapshot, sources, config).filter(({ item }) =>
    !inventory.artworkSku || item.artworkSku === inventory.artworkSku) : pendingArtworkAssignments(snapshot, sources, config);
  const previousFiles = new Map<string, Candidate>();
  for (const previous of inventory?.previous ?? []) {
    const key = candidateKey(previous.folder.id, previous.file.id);
    if (!previousFiles.has(key) || previousFiles.get(key)!.issue !== null) previousFiles.set(key, previous);
  }
  let downloads = 0;
  let reusedInspections = 0;
  const inspectionDrive: Drive = inventory ? { ...drive, async download(folderId, file) {
    if (file.canDownload && file.size !== null && file.size > 0 && file.size <= maxArtworkBytes) downloads++;
    return drive.download(folderId, file);
  } } : drive;
  const productSkuCounts = new Map<string, number>();
  for (const { productSku } of pending) productSkuCounts.set(productSku, (productSkuCounts.get(productSku) ?? 0) + 1);
  const artwork = new Map<string, { names: Set<string>; token: RegExp; variations: Set<ArtworkVariation> }>();
  for (const { item, row, variation } of pending) {
    if (!item.artworkSku) continue;
    if (!artwork.has(item.artworkSku)) artwork.set(item.artworkSku, { names: new Set(), token: skuToken(item.artworkSku), variations: new Set() });
    const identity = artwork.get(item.artworkSku)!;
    if (row?.sheetArtworkName) identity.names.add(artworkName(row.sheetArtworkName));
    if (variation) identity.variations.add(variation);
  }
  const pinnedByFile = new Map<string, ApprovedArtworkLink[]>();
  for (const link of config.approvedLinks) {
    const key = candidateKey(link.folderId, link.fileId);
    const pins = pinnedByFile.get(key) ?? [];
    pins.push(link);
    pinnedByFile.set(key, pins);
  }
  const bySku = new Map<string, Candidate[]>();
  const automatic = config.automaticProduction;
  const names = new Map<string, number>();
  const destinationFiles = new Map<string, DriveArtworkFile[]>();
  const results = new Map<string, ArtworkProductionResult[]>();
  if (automatic) {
    for (const [sku, identity] of artwork) {
      for (const variation of identity.variations) {
        const name = productionArtworkName(automatic, sku, variation);
        if (name) {
          const key = driveArtworkNameKey(name);
          names.set(key, (names.get(key) ?? 0) + 1);
        }
      }
    }
  }

  // Inventory all authorized folders before making any media requests.
  const inventories = [];
  const listedIds = new Set<string>();
  for (const folder of [...config.folders].sort((a, b) => a.id.localeCompare(b.id))) {
    const files = artwork.size ? await drive.list(folder.id, folder.role === 'finished') : [];
    for (const file of files) {
      if (listedIds.has(file.id)) {
        throw new WorkerError('DRIVE_ARTWORK_FILE_CONFLICT', 'A Drive file ID appeared in more than one authorized folder inventory.');
      }
      listedIds.add(file.id);
      if (folder.role === 'finished') {
        const key = driveArtworkNameKey(file.name);
        const sameName = destinationFiles.get(key) ?? [];
        sameName.push(file);
        destinationFiles.set(key, sameName);
      }
    }
    inventories.push({ folder, files: files.sort((a, b) => a.id.localeCompare(b.id)) });
  }
  for (const { folder, files } of inventories) {
    for (const file of files) {
      if (!isDriveArtworkEntry(file)) continue;
      const pins = pinnedByFile.get(candidateKey(folder.id, file.id)) ?? [];
      const matches: Candidate[] = [];
      const stem = artworkName(file.name);
      const sourceStems = artworkSourceStems(folder, stem);
      for (const [artworkSku, identity] of artwork) {
        if (inventory && !folder.slots.some(slot => slot === 'original' || identity.variations.has(slot))) continue;
        const pin = pins.find(link => link.artworkSku === artworkSku) ?? null;
        const filenameSlot = automatic && folder.role === 'finished' ? artworkVariations.find(size => {
          const name = productionArtworkName(automatic, artworkSku, size);
          return name && driveArtworkNameKey(name) === driveArtworkNameKey(file.name);
        }) : undefined;
        const reasons = artworkMatchReasons(identity, artworkSku, file, stem, sourceStems, pin, filenameSlot);
        if (!reasons.length) continue;
        const candidate: Candidate = {
          artworkSku, folder, file, reasons, classification: classifyArtwork(folder, file, pin, null, false, filenameSlot),
          existingApprovedLink: pin, linkVerified: false, sha256: null,
          dimensions: null, verifiedAt: null, stagedPath: null, issue: null,
        };
        const candidates = bySku.get(artworkSku) ?? [];
        candidates.push(candidate);
        bySku.set(artworkSku, candidates);
        matches.push(candidate);
      }
      if (!matches.length) continue;
      // Inspect one physical file once, then apply the evidence to each matching SKU.
      const inspected = matches[0]!;
      let bytes: Buffer | null = null;
      if (conflictingFileLinks(pins)) {
        inspected.issue = 'ARTWORK_APPROVED_LINK_CONFLICT';
      } else if (file.artworkSkus.length > 1) {
        inspected.issue = 'ARTWORK_SKU_METADATA_CONFLICT';
      } else {
        const previous = previousFiles.get(candidateKey(folder.id, file.id));
        if (previous?.sha256 && previous.dimensions && previous.verifiedAt && isDeepStrictEqual(previous.file, file)) {
          try {
            const current = await drive.stat(folder.id, file.id);
            if (!isDeepStrictEqual(current, file)) {
              throw new WorkerError('ARTWORK_REVISION_CHANGED', 'Drive file changed after listing.');
            }
            inspected.sha256 = previous.sha256;
            inspected.dimensions = previous.dimensions;
            inspected.verifiedAt = previous.verifiedAt;
            inspected.inspectionReused = true;
            if (file.reportedDimensions && !isDeepStrictEqual(file.reportedDimensions, previous.dimensions)) {
              inspected.issue = 'ARTWORK_DIMENSION_CONFLICT';
            }
            reusedInspections++;
          } catch (error) {
            if (!(error instanceof WorkerError) || error.code === 'DRIVE_ARTWORK_RATE_LIMIT') throw error;
            inspected.issue = error.code;
          }
        } else {
          bytes = await inspectCandidate(inspected, inspectionDrive, clock);
        }
        if (previous && (previous.file.version !== file.version || previous.file.revisionId !== file.revisionId)) {
          inspected.previousRevision = { version: previous.file.version, revisionId: previous.file.revisionId };
          inspected.issue ??= 'ARTWORK_REVISION_CHANGED_SINCE_INVENTORY';
        }
      }
      const sharedSkus = new Set(pins.map(pin => pin.artworkSku));
      const conflictingSharedAttribution = sharedSkus.size > 1 &&
        new Set(config.attributions.filter(entry => sharedSkus.has(entry.artworkSku)).map(entry => entry.value)).size > 1;
      const { sha256, dimensions, verifiedAt, issue } = inspected;
      for (const candidate of matches) {
        candidate.sha256 = sha256;
        candidate.dimensions = dimensions;
        candidate.verifiedAt = verifiedAt;
        const pin = candidate.existingApprovedLink;
        candidate.issue = issue ?? (pin ? checkArtworkLink(candidate, pin) : null);
        if (inspected.previousRevision) candidate.previousRevision = inspected.previousRevision;
        if (inspected.inspectionReused) candidate.inspectionReused = true;
        if (inventory && !candidate.issue && file.artworkSkus.length && !file.artworkSkus.includes(candidate.artworkSku)) {
          candidate.issue = 'ARTWORK_SKU_METADATA_CONFLICT';
        }
        if (!candidate.issue && pin && conflictingSharedAttribution) candidate.issue = 'CONFLICTING_DESIGNER_ATTRIBUTION';
        if (!candidate.issue && folder.id === automatic?.sourceFolderId &&
            (file.artworkRoles.some(role => role !== 'original') || file.artworkVariations.length)) {
          candidate.issue = 'ARTWORK_SOURCE_ROLE_CONFLICT';
        }
        if (folder.slots.length > 1 && (candidate.issue || dimensions && folder.classificationRules.some(rule => rule.dimensions))) {
          const filenameSlot = candidate.classification.signals.find(signal => signal.source === 'production_filename')?.slot;
          candidate.classification = classifyArtwork(folder, file, pin, dimensions, candidate.issue !== null, filenameSlot);
        }
        if (inventory && !candidate.issue && candidate.classification.slot) {
          const slot = candidate.classification.slot;
          if (artworkSlotMetadataConflicts(file, slot)) {
            candidate.issue = 'ARTWORK_VARIATION_CONFLICT';
          } else if (slot !== 'original' && dimensions && dimensions.width !== productionWidths[slot]) {
            candidate.issue = 'ARTWORK_PRODUCTION_DIMENSION_MISMATCH';
          }
        }
        if (bytes || inventory && sha256 && dimensions) await verifyCandidateLink(candidate, bytes, stage);
      }
    }
  }

  const scanAge = typeof snapshot.scan?.finishedAt === 'number' ? clock() - snapshot.scan.finishedAt : Infinity;
  const queueComplete = snapshot.scan?.status === 'complete' && snapshot.coverage?.complete === true && scanAge >= 0 &&
    scanAge < maxDiscoveryAgeMs;
  const assignments: ArtworkAssignment[] = [];
  const manifest: ManifestRow[] = [];
  for (const assignment of pending) {
    const { item, productSku, row, variation } = assignment;
    const all = bySku.get(item.artworkSku ?? '') ?? [];
    const pins = config.approvedLinks.filter(link => link.artworkSku === item.artworkSku);
    const originals = all.filter(candidate => candidate.classification.slot === 'original');
    const production = variation ? all.filter(candidate => candidate.classification.slot === variation) : [];
    const ambiguous = all.filter(candidate => candidate.classification.issue && candidate.classification.possibleSlots
      .some(slot => slot === 'original' || slot === variation));
    const issues = new Set<string>();
    for (const candidate of ambiguous) issues.add(candidate.classification.issue!);
    const original = selectEvidence(originals, pins.filter(pin => pin.slot === 'original'), issues, 'ORIGINAL',
      ambiguous.some(candidate => candidate.classification.possibleSlots.includes('original')));
    const prepared = selectEvidence(production, pins.filter(pin => pin.slot === variation), issues, 'PRODUCTION',
      ambiguous.some(candidate => variation !== null && candidate.classification.possibleSlots.includes(variation)));
    if (!variation) issues.add('MISSING_GARMENT_VARIATION');
    if (!row) issues.add('MASTER_INPUT_SOURCE_UNVERIFIED');
    if ((artwork.get(item.artworkSku ?? '')?.names.size ?? 0) > 1) issues.add('CONFLICTING_SHEET_ARTWORK_NAMES');
    if ((productSkuCounts.get(productSku) ?? 0) > 1) issues.add('AMBIGUOUS_PRODUCT_SKU');
    const relevant = [...originals, ...production, ...ambiguous];
    for (const candidate of relevant) if (candidate.issue) issues.add(candidate.issue);
    const selected = [original, prepared].filter(value => value !== undefined);
    const verification = verifyArtworkAttribution({ artworkSku: item.artworkSku, records: config.attributions,
      rows: row ? [row] : [], companyRows: options.liveAttributionRows,
      driveCredits: (selected.length ? selected : relevant).flatMap(candidate => candidate.file.attributions) });
    const { attribution } = verification;
    const companySourceChanged = attribution?.sheetVendor !== undefined && row &&
      !options.liveAttributionRows?.some(live => live.sourceRow === row.sourceRow && isDeepStrictEqual(live, row));
    if (companySourceChanged) issues.add('MASTER_INPUT_SOURCE_UNVERIFIED');
    const conflictingAttribution = relevant.some(candidate => candidate.issue === 'CONFLICTING_DESIGNER_ATTRIBUTION') ||
      verification.status === 'conflict';
    const missingAttribution = verification.status === 'missing';
    if (conflictingAttribution) issues.add('CONFLICTING_DESIGNER_ATTRIBUTION');
    if (missingAttribution) issues.add('MISSING_DESIGNER_ATTRIBUTION');
    const phaseCInput = phaseCInputs?.get(productSku);
    if (!inventory && !phaseCInput?.namedColors && !phaseCInput?.supplierColors.length) issues.add('MISSING_SUPPLIER_COLOR_MAPPING');
    if (inventory && production.some(candidate => candidate.file.size !== null && candidate.file.size > mockupifyDesignPngMaxBytes)) {
      issues.add('MOCKUPIFY_ARTWORK_TOO_LARGE');
    }
    if (inventory && variation && !config.folders.some(folder => folder.slots.includes(variation))) {
      issues.delete('MISSING_PRODUCTION_ARTWORK');
      issues.add('ARTWORK_VARIATION_FOLDER_REQUIRED');
    }
    if (inventory && !config.folders.some(folder => folder.slots.includes('original'))) {
      issues.delete('MISSING_ORIGINAL_ARTWORK');
      issues.add('ARTWORK_ORIGINAL_FOLDER_REQUIRED');
    }
    const sku = item.artworkSku;
    if (!inventory && automatic && sku && original?.folder.id === automatic.sourceFolderId && variation && row?.sheetArtworkName &&
        item.source?.kind === 'live' && item.source.rowNumbers.length === 1 && item.source.rowNumbers[0] === row.sourceRow &&
        item.source.columnI === null && row.completion === null &&
        !issues.has('CONFLICTING_SHEET_ARTWORK_NAMES') && !issues.has('AMBIGUOUS_PRODUCT_SKU') &&
        !conflictingAttribution && !missingAttribution && !companySourceChanged && queueComplete && item.state === 'AWAITING_EXPORT' &&
        item.exportAssessment === 'NO_MATCH_IN_COMPLETE_SCAN' && !item.potentialDuplicate &&
        !results.get(sku)?.some(result => result.variation === variation)) {
      if (!options.readStaged) throw new WorkerError('ARTWORK_STAGED_SOURCE_UNAVAILABLE', 'Automatic production requires access to the staged original.');
      const result = await generateProductionArtwork({ config: automatic, original, attribution: attribution!, candidates: all, pins,
        variation, names, destinationFiles, clock, readStaged: options.readStaged, stage: stage! });
      results.set(sku, [...(results.get(sku) ?? []), result]);
    }
    const generated = !prepared && sku ? results.get(sku)?.find(result => result.variation === variation) : undefined;
    if (generated) {
      for (const issue of generated.issues) issues.add(issue);
      if (generated.generated) {
        issues.delete('MISSING_PRODUCTION_ARTWORK');
        issues.delete('MISSING_PRODUCTION_PROVENANCE');
      }
    }
    const finishedNameCollision = (inventory ? production : prepared ? [prepared] : []).some(candidate => {
      const key = driveArtworkNameKey(candidate.file.name);
      return candidate.folder.role === 'finished' && ((destinationFiles.get(key)?.length ?? 0) > 1 || (names.get(key) ?? 0) > 1);
    });
    if (finishedNameCollision) issues.add('ARTWORK_OUTPUT_NAME_DUPLICATE');
    const productionEvidence = finishedNameCollision ? undefined : prepared ??
      (generated?.generated && !generated.issues.length ? generated : undefined);
    const revisionConflict = relevant.some(candidate => revisionIssues.has(candidate.issue ?? ''));
    let state: ArtworkAssignment['state'];
    if (revisionConflict) state = 'CONFLICTING_REVISION';
    else if (conflictingAttribution) state = 'CONFLICTING_ATTRIBUTION';
    else if (companySourceChanged) state = 'CANDIDATE_REVIEW';
    else if (ambiguous.length) state = 'CANDIDATE_REVIEW';
    else if (!originals.length) state = 'MISSING_ORIGINAL';
    else if (!production.length && !generated?.generated) state = 'MISSING_PRODUCTION';
    else if (missingAttribution) state = 'MISSING_ATTRIBUTION';
    else if (!original || !productionEvidence || issues.has('CONFLICTING_SHEET_ARTWORK_NAMES')) {
      state = issues.has('MISSING_ORIGINAL_PROVENANCE') || issues.has('MISSING_PRODUCTION_PROVENANCE') ? 'MISSING_PROVENANCE' : 'CANDIDATE_REVIEW';
    } else state = 'VERIFIED_ARTWORK';

    const entry = !inventory && state === 'VERIFIED_ARTWORK' && !issues.has('AMBIGUOUS_PRODUCT_SKU') ?
      phaseCEntry(assignment, original!, productionEvidence!, attribution!, phaseCInputs!, approvedTemplates!, issues, queueComplete) : undefined;
    if (entry) manifest.push(entry);
    assignments.push({ ...(ambiguous.length ? { ambiguousCandidates: ambiguous.map(candidate => candidate.file.id) } : {}),
      workId: item.id, productSku, artworkSku: item.artworkSku, variation, state, issues: [...issues].sort(), attribution,
      originalCandidates: originals.map(candidate => candidate.file.id), productionCandidates: production.map(candidate => candidate.file.id),
      ...(generated?.generated ? { generatedArtwork: generated.generated.sha256 } : {}),
      manifestIncluded: !!entry });
  }
  return { assignments, candidates: [...bySku.values()].flat(), manifest: { schemaVersion: 1, assignments: manifest },
    ...(inventory ? { inventory: { downloads, reusedInspections, skippedAssignments: snapshot.items.length - pending.length } } : {}),
    ...(!inventory && automatic ? { automaticProduction: { destination: automatic.destination, filenameTemplate: automatic.filenameTemplate,
      results: [...results.values()].flat() } } : {}),
    skippedAssignments: snapshot.items.filter(item => item.productSku !== null && (item.state === 'COMPLETED' ||
      item.exportAssessment === 'EXISTING_PRODUCT_VERIFIED' || item.shopifyProductId || item.dispatches.length)).length };
}
