import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { artworkName, classifyArtwork } from './artwork-classification.js';
import type { ArtworkClassification } from './artwork-classification.js';
import { inspectArtworkPng } from './artwork-png.js';
import type { DriveArtworkFile, googleDriveArtwork } from './google-drive-artwork.js';
import { assertMockupifyPng, parseMockupifyPreparationInput } from './mockupify-preparation.js';
import { mockupifyDigest } from './mockupify-writer-model.js';
import type { SupervisedSourceRow } from './mockupify-writer-model.js';
import { WorkerError } from './model.js';
import type { ArtworkAttribution, ArtworkConfig, ArtworkFolder, ArtworkVariation, ApprovedArtworkLink } from './production-artwork-config.js';
import { pendingProductionItems } from './production-discovery.js';
import type { ProductionItem } from './production-discovery.js';
import { maxDiscoveryAgeMs } from './production-preparation.js';
import type { PreparationEvidence } from './production-preparation-input.js';
import type { ProductionQueue } from './production-queue.js';
import { masterInput } from './sheets.js';

type Snapshot = ReturnType<ProductionQueue['snapshot']>;
type Drive = ReturnType<typeof googleDriveArtwork>;

interface Candidate {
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
  manifestIncluded: boolean;
}

type ManifestRow = { productSku: string; driveProvenance: ReturnType<typeof provenance> } & PreparationEvidence;

function provenance(original: Candidate, production: Candidate, attribution: ArtworkAttribution) {
  const asset = (candidate: Candidate) => ({
    fileId: candidate.file.id, folderId: candidate.folder.id, driveId: candidate.file.driveId,
    ...(candidate.folder.role === 'mixed' ? { slot: candidate.classification.slot } : {}),
    version: candidate.file.version, revisionId: candidate.file.revisionId, sha256: candidate.sha256,
    owners: candidate.file.owners, evidence: candidate.existingApprovedLink!.evidence,
    approvedBy: candidate.existingApprovedLink!.approvedBy,
  });
  return { original: asset(original), production: asset(production), attributionEvidence: attribution.evidence };
}
type Pending = { item: ProductionItem; productSku: string; row: SupervisedSourceRow | undefined; variation: ArtworkVariation | null };

function pendingAssignments(snapshot: Snapshot, sources: Map<string, SupervisedSourceRow[]>, config: ArtworkConfig) {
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

function candidateKey(folderId: string, fileId: string) {
  return folderId + '/' + fileId;
}

function skuToken(sku: string) {
  const escaped = sku.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^\\p{L}\\p{N}])${escaped}(?:$|[^\\p{L}\\p{N}])`, 'u');
}

function checkLink(candidate: Candidate, link: ApprovedArtworkLink): string | null {
  const file = candidate.file;
  if ((link.version !== null && link.version !== file.version) ||
      (link.revisionId !== null && link.revisionId !== file.revisionId)) return 'ARTWORK_APPROVED_REVISION_MISMATCH';
  if (file.artworkSkus.some(sku => sku !== link.artworkSku)) return 'ARTWORK_SKU_METADATA_CONFLICT';
  if ((!file.driveId || link.ownerEmail) && !file.owners.some(owner => owner.email === link.ownerEmail)) return 'ARTWORK_OWNERSHIP_UNVERIFIED';
  if (candidate.sha256 !== null && candidate.sha256 !== link.sha256) return 'ARTWORK_APPROVED_CHECKSUM_MISMATCH';
  return null;
}

async function inspectCandidate(candidate: Candidate, drive: Drive, clock: () => number) {
  const { file, folder } = candidate;
  if (!file.version && !file.revisionId) {
    candidate.issue = 'ARTWORK_REVISION_UNAVAILABLE';
    return null;
  }
  try {
    const before = await drive.stat(folder.id, file.id);
    if (!isDeepStrictEqual(before, file)) throw new WorkerError('ARTWORK_REVISION_CHANGED', 'Drive file changed before download.');
    const bytes = await drive.download(folder.id, before);
    const after = await drive.stat(folder.id, file.id);
    if (!isDeepStrictEqual(before, after)) throw new WorkerError('ARTWORK_REVISION_CHANGED', 'Drive file changed during download.');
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
    candidate.issue = error.code;
    return null;
  }
}

async function verifyCandidateLink(candidate: Candidate, bytes: Buffer, stage: (digest: string, bytes: Buffer) => Promise<string>) {
  const pin = candidate.existingApprovedLink;
  if (!pin || candidate.issue || candidate.classification.slot !== pin.slot) return;
  if (pin.slot !== 'original') {
    try {
      assertMockupifyPng(bytes, pin.sha256);
    } catch (error) {
      if (!(error instanceof WorkerError)) throw error;
      candidate.issue = error.code;
      return;
    }
  }
  candidate.stagedPath = await stage(pin.sha256, bytes);
  candidate.linkVerified = true;
}

const revisionIssues = new Set([
  'ARTWORK_REVISION_CHANGED', 'ARTWORK_APPROVED_REVISION_MISMATCH', 'ARTWORK_APPROVED_CHECKSUM_MISMATCH', 'DRIVE_ARTWORK_UNAUTHORIZED_FILE',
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

function phaseCEntry(assignment: Pending, original: Candidate, production: Candidate, attribution: ArtworkAttribution,
  inputs: Map<string, PreparationEvidence>, approvedGarments: Set<string>, issues: Set<string>, queueComplete: boolean): ManifestRow | undefined {
  const { item, row, productSku } = assignment;
  if (!row?.sheetArtworkName || !row.artworkSku || item.source?.kind !== 'live' || row.completion !== null) {
    issues.add('MASTER_INPUT_SOURCE_UNVERIFIED');
    return undefined;
  }
  const input = inputs.get(productSku);
  if (!input?.supplierColors.length) issues.add('MISSING_SUPPLIER_COLOR_MAPPING');
  else if (input.artworkSku !== row.artworkSku || input.sheetArtworkName !== row.sheetArtworkName ||
      input.designerAttribution !== attribution.value) issues.add('SUPPLIER_COLOR_SOURCE_CONFLICT');
  if (!row.garment || !approvedGarments.has(row.garment)) issues.add('MISSING_APPROVED_MOCKUPIFY_GARMENT');
  if (!queueComplete || item.state !== 'AWAITING_EXPORT' || item.exportAssessment !== 'NO_MATCH_IN_COMPLETE_SCAN' || item.potentialDuplicate) {
    issues.add('PHASE_C_QUEUE_REVIEW_REQUIRED');
  }
  if (issues.has('MISSING_SUPPLIER_COLOR_MAPPING') || issues.has('SUPPLIER_COLOR_SOURCE_CONFLICT') ||
      issues.has('MISSING_APPROVED_MOCKUPIFY_GARMENT') || issues.has('PHASE_C_QUEUE_REVIEW_REQUIRED')) return undefined;

  const version = original.file.revisionId ? `revision:${original.file.revisionId}` : `version:${original.file.version}`;
  const png = { originalRef: `drive:${original.file.id}@${version}`, originalSha256: original.sha256!, preparedSha256: production.sha256! };
  try {
    parseMockupifyPreparationInput({
      source: { row: row.sourceRow, sheetArtworkName: row.sheetArtworkName, title: row.title, artworkSku: row.artworkSku, productSku,
        garment: row.garment, rawColors: row.rawColors, completion: row.completion, evidence: item.source.reference },
      supplierColors: input!.supplierColors, png,
    });
  } catch (error) {
    if (!(error instanceof WorkerError)) throw error;
    issues.add(error.code === 'MOCKUPIFY_SUPPLIER_COLORS' ? 'MISSING_SUPPLIER_COLOR_MAPPING' : error.code);
    return undefined;
  }
  return { productSku, artworkSku: row.artworkSku, sheetArtworkName: row.sheetArtworkName, designerAttribution: attribution.value,
    driveProvenance: provenance(original, production, attribution),
    artwork: { ...png, originalPath: original.stagedPath!, preparedPath: production.stagedPath! },
    supplierColors: input!.supplierColors, expectedShopifyTitle: input!.expectedShopifyTitle };
}

export async function discoverProductionArtwork(options: {
  snapshot: Snapshot; sources: Map<string, SupervisedSourceRow[]>; config: ArtworkConfig; drive: Drive;
  phaseCInputs: Map<string, PreparationEvidence>; approvedGarments: Set<string>;
  stage: (digest: string, bytes: Buffer) => Promise<string>; clock?: () => number;
}) {
  const { snapshot, sources, config, drive, phaseCInputs, approvedGarments, stage, clock = Date.now } = options;
  const pending = pendingAssignments(snapshot, sources, config);
  const productSkuCounts = new Map<string, number>();
  for (const { productSku } of pending) productSkuCounts.set(productSku, (productSkuCounts.get(productSku) ?? 0) + 1);
  const artwork = new Map<string, { names: Set<string>; token: RegExp }>();
  for (const { item, row } of pending) {
    if (!item.artworkSku) continue;
    if (!artwork.has(item.artworkSku)) artwork.set(item.artworkSku, { names: new Set(), token: skuToken(item.artworkSku) });
    if (row?.sheetArtworkName) artwork.get(item.artworkSku)!.names.add(artworkName(row.sheetArtworkName));
  }
  const pinnedByFile = new Map<string, ApprovedArtworkLink[]>();
  for (const link of config.approvedLinks) {
    const key = candidateKey(link.folderId, link.fileId);
    const pins = pinnedByFile.get(key) ?? [];
    pins.push(link);
    pinnedByFile.set(key, pins);
  }
  const bySku = new Map<string, Candidate[]>();

  // Inventory all authorized folders before making any media requests.
  const inventories = [];
  const listedIds = new Set<string>();
  for (const folder of [...config.folders].sort((a, b) => a.id.localeCompare(b.id))) {
    const files = artwork.size ? await drive.list(folder.id) : [];
    for (const file of files) {
      if (listedIds.has(file.id)) {
        throw new WorkerError('DRIVE_ARTWORK_FILE_CONFLICT', 'A Drive file ID appeared in more than one authorized folder inventory.');
      }
      listedIds.add(file.id);
    }
    inventories.push({ folder, files: files.sort((a, b) => a.id.localeCompare(b.id)) });
  }
  for (const { folder, files } of inventories) {
    for (const file of files) {
      const pins = pinnedByFile.get(candidateKey(folder.id, file.id)) ?? [];
      const matches: Candidate[] = [];
      const stem = artworkName(file.name);
      const sourceStems = folder.classificationRules.flatMap(rule => rule.nameSuffix && stem.endsWith(rule.nameSuffix) ?
        [stem.slice(0, -rule.nameSuffix.length)] : []);
      for (const [artworkSku, identity] of artwork) {
        const pin = pins.find(link => link.artworkSku === artworkSku) ?? null;
        const reasons = [
          ...(pin ? ['EXISTING_APPROVED_LINK'] : []),
          ...(file.artworkSkus.includes(artworkSku) ? ['EXACT_ARTWORK_SKU_METADATA'] : []),
          ...(identity.token.test(stem) ? ['EXACT_ARTWORK_SKU_TOKEN'] : []),
          ...(identity.names.has(stem) ? ['EXACT_SOURCE_ARTWORK_NAME'] : []),
          ...(sourceStems.some(name => identity.names.has(name)) ? ['EXACT_SOURCE_ARTWORK_NAME_WITH_SUFFIX'] : []),
        ];
        if (!reasons.length) continue;
        const candidate: Candidate = {
          artworkSku, folder, file, reasons, classification: classifyArtwork(folder, file, pin, null),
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
      const inspected = matches.find(candidate => candidate.existingApprovedLink) ?? matches[0]!;
      let bytes: Buffer | null = null;
      if (pins.length > 1 || file.artworkSkus.length > 1) {
        inspected.issue = pins.length > 1 ? 'ARTWORK_APPROVED_LINK_CONFLICT' : 'ARTWORK_SKU_METADATA_CONFLICT';
      } else {
        bytes = await inspectCandidate(inspected, drive, clock);
      }
      const { sha256, dimensions, verifiedAt, issue } = inspected;
      for (const candidate of matches) {
        candidate.sha256 = sha256;
        candidate.dimensions = dimensions;
        candidate.verifiedAt = verifiedAt;
        const pin = candidate.existingApprovedLink;
        candidate.issue = issue ?? (pin ? checkLink(candidate, pin) : null);
        if (folder.role === 'mixed' && (candidate.issue || dimensions && folder.classificationRules.some(rule => rule.dimensions))) {
          candidate.classification = classifyArtwork(folder, file, pin, dimensions, candidate.issue !== null);
        }
      }
      if (bytes) await verifyCandidateLink(inspected, bytes, stage);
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
    const attributed = config.attributions.filter(entry => entry.artworkSku === item.artworkSku);
    const attribution = attributed.length === 1 ? attributed[0]! : null;
    const selected = [original, prepared].filter(value => value !== undefined);
    const observed = new Set((selected.length ? selected : relevant).flatMap(candidate => candidate.file.attributions));
    const conflictingAttribution = attributed.length > 1 || observed.size > 1 ||
      !!attribution && ([...observed].some(value => value !== attribution.value) ||
      (!!row?.description && !row.description.includes(attribution.value)));
    const missingAttribution = !attribution || !row?.description;
    if (conflictingAttribution) issues.add('CONFLICTING_DESIGNER_ATTRIBUTION');
    if (missingAttribution) issues.add('MISSING_DESIGNER_ATTRIBUTION');
    if (!phaseCInputs.get(productSku)?.supplierColors.length) issues.add('MISSING_SUPPLIER_COLOR_MAPPING');
    const revisionConflict = relevant.some(candidate => revisionIssues.has(candidate.issue ?? ''));
    let state: ArtworkAssignment['state'];
    if (revisionConflict) state = 'CONFLICTING_REVISION';
    else if (conflictingAttribution) state = 'CONFLICTING_ATTRIBUTION';
    else if (ambiguous.length) state = 'CANDIDATE_REVIEW';
    else if (!originals.length) state = 'MISSING_ORIGINAL';
    else if (!production.length) state = 'MISSING_PRODUCTION';
    else if (missingAttribution) state = 'MISSING_ATTRIBUTION';
    else if (!original || !prepared || issues.has('CONFLICTING_SHEET_ARTWORK_NAMES')) {
      state = issues.has('MISSING_ORIGINAL_PROVENANCE') || issues.has('MISSING_PRODUCTION_PROVENANCE') ? 'MISSING_PROVENANCE' : 'CANDIDATE_REVIEW';
    } else state = 'VERIFIED_ARTWORK';

    const entry = state === 'VERIFIED_ARTWORK' && !issues.has('AMBIGUOUS_PRODUCT_SKU') ?
      phaseCEntry(assignment, original!, prepared!, attribution!, phaseCInputs, approvedGarments, issues, queueComplete) : undefined;
    if (entry) manifest.push(entry);
    assignments.push({ ...(ambiguous.length ? { ambiguousCandidates: ambiguous.map(candidate => candidate.file.id) } : {}),
      workId: item.id, productSku, artworkSku: item.artworkSku, variation, state, issues: [...issues].sort(), attribution,
      originalCandidates: originals.map(candidate => candidate.file.id), productionCandidates: production.map(candidate => candidate.file.id),
      manifestIncluded: !!entry });
  }
  return { assignments, candidates: [...bySku.values()].flat(), manifest: { schemaVersion: 1, assignments: manifest },
    skippedAssignments: snapshot.items.filter(item => item.productSku !== null && (item.state === 'COMPLETED' ||
      item.exportAssessment === 'EXISTING_PRODUCT_VERIFIED' || item.shopifyProductId || item.dispatches.length)).length };
}
