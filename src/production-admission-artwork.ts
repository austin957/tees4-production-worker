import { ArtworkUploadJournal } from './artwork-upload-journal.js';
import { existsSync, linkSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { mockupifyDigest, sha256 } from './mockupify-writer-model.js';
import type { SupervisedMockupifyPlan, SupervisedSourceRow } from './mockupify-writer-model.js';
import type { ArtworkConfig } from './production-artwork-config.js';
import type { MasterInputArtworkRow } from './google-sheets.js';
import type { googleDriveArtwork } from './google-drive-artwork.js';
import { resolveMasterInputArtworkCredit } from './master-input-artwork-credit.js';
import { readArtworkUploadHandoffs } from './production-artwork-handoff.js';
import { checkArtworkLink, readStableArtwork } from './production-artwork.js';
import { parseArtworkSourceNotes } from './production-artwork-source.js';
import { resolveRegisteredSheetSource } from './production-completion-source.js';
import { preparationProfile, prepareMockupifyAsset, verifyPreparation } from './mockupify-preparation-worker.js';
import { standingVersionFingerprint } from './artwork-standing-version.js';
import { productionWidths } from './production-artwork-resize.js';
import { inspectArtworkPng } from './artwork-png.js';
import { inspectSource, standingSourcePin, resolveOriginal } from './production-artwork-intake.js';
import { type AdmissionPreview, prepareMockupifyPreview } from './production-mockupify-preview.js';
import { standingMockupPreviewDecision, standingMockupPreviewPolicy } from './production-mockupify-standing-policy.js';
import { assertProductionMockupPreview } from './production-mockupify-upload-policy.js';
import type { VerifiedStagedPhaseCArtwork } from './production-phase-c-artwork-evidence.js';
import { masterInput } from './sheets.js';
import { admissionHold } from './production-admission-policy.js';

export type OriginalArtworkPin = { fileId: string; version: string; revisionId: string; sha256: string };

/** Rank prepared artwork only. Admission still verifies the original and finished Drive files. */
export function standingArtworkPriority(config: ArtworkConfig, journalPath: string) {
  const ready = new Map<string, Set<string>>();
  for (const receipt of readArtworkUploadHandoffs(journalPath, true)) {
    if (!receipt.sourcePin) continue;
    const variations = ready.get(receipt.artworkSku) ?? new Set<string>();
    variations.add(receipt.variation);
    ready.set(receipt.artworkSku, variations);
  }
  return (row: SupervisedSourceRow) => {
    const variation = config.garmentVariations.get(row.garment ?? '');
    return !!row.artworkSku && !!variation && ready.get(row.artworkSku)?.has(variation) === true;
  };
}

export function originalFromRun(report: { results: unknown[]; blockers: { productSku: string | null; issue: string }[] },
  artworkSku: string, variation: string, productSku: string): OriginalArtworkPin {
  const result = report.results.find(value => value && typeof value === 'object' && 'artworkSku' in value &&
    value.artworkSku === artworkSku && 'variation' in value && value.variation === variation) as
    { status?: string; issue?: string; source?: OriginalArtworkPin } | undefined;
  if (!result?.source || (result.status !== 'REUSED' && result.status !== 'UPLOADED')) {
    admissionHold(result?.issue ?? report.blockers.find(block => block.productSku === productSku)?.issue ??
      'PHASE_C_ARTWORK_RECEIPT_REQUIRED', 'Verify approved source artwork and finish the create-only production-artwork handoff first.');
  }
  return result.source;
}

export function originalFromPlan(plan: SupervisedMockupifyPlan): OriginalArtworkPin {
  const reference = /^drive:([\w-]+)@revision:([\w-]+)$/u.exec(plan.artwork.originalRef);
  const version = plan.productionRow?.mockupAsset?.originalVersion;
  if (!reference || !version) admissionHold('PHASE_C_ARTWORK_SOURCE_REQUIRED', 'The standing plan must pin an original Drive revision and version.');
  return { fileId: reference[1]!, revisionId: reference[2]!, version, sha256: plan.artwork.originalSha256 };
}

export type StandingArtworkOptions = {
  originalDownload?: ReturnType<typeof googleDriveArtwork>['download'];
  admissionPreview?: AdmissionPreview; profile?: string | undefined;
  config: ArtworkConfig; journalPath: string; drive: ReturnType<typeof googleDriveArtwork>;
  readRows: () => Promise<MasterInputArtworkRow[]>; clock: () => number; stagingDirectory?: string; reportMissingOriginal?: boolean;
};

function assertArtworkRow(row: SupervisedSourceRow, rows: MasterInputArtworkRow[]) {
  const matches = rows.filter(candidate => candidate.productSku === row.productSku);
  const { notes: _notes, ledgerCredits: _credits, ...source } = matches[0] ?? {} as MasterInputArtworkRow;
  const sourceDigest = mockupifyDigest([masterInput, [row]]);
  if (matches.length !== 1 || rows.filter(candidate => candidate.sourceRow === row.sourceRow).length !== 1 ||
      mockupifyDigest([masterInput, [source]]) !== sourceDigest) {
    admissionHold('PREPARATION_SOURCE_CHANGED', 'The current artwork assignment differs from the discovery row.');
  }
  return sourceDigest;
}

/** A complete authorized inventory distinguishes a missing original from a missing receipt. */
export function standingOriginalProbe(options: StandingArtworkOptions) {
  const { config, drive, journalPath, readRows } = options;
  const scope = config.automaticProduction;
  let inventory: Promise<Awaited<ReturnType<typeof drive.list>>> | undefined;
  let input: Promise<MasterInputArtworkRow[]> | undefined;
  return async (row: SupervisedSourceRow) => {
    if (!scope || !row.artworkSku) admissionHold('PHASE_C_ARTWORK_SOURCE_REQUIRED', 'Verify the exact source folder and Artwork SKU.');
    const artworkSku = row.artworkSku;
    const rows = await (input ??= readRows());
    assertArtworkRow(row, rows);
    const configured = config.approvedLinks.filter(pin => pin.artworkSku === artworkSku && pin.slot === 'original');
    if (configured.length > 1) admissionHold('ARTWORK_SOURCE_APPROVAL_REQUIRED', 'Resolve conflicting original artwork pins.');
    const journal = new ArtworkUploadJournal(journalPath, true);
    const pin = (() => {
      try {
        const standing = journal.standingSourceApproval(scope.sourceFolderId, artworkSku);
        return configured[0] ?? journal.visualSourcePin(scope.sourceFolderId, artworkSku) ??
          (scope.standingSourceApproval && standing?.authorization === mockupifyDigest(scope.standingSourceApproval) ? standing.pin : undefined);
      } finally { journal.close(); }
    })();
    const result = await resolveOriginal(drive, scope.sourceFolderId, artworkSku, rows.filter(candidate => candidate.artworkSku === artworkSku),
      await (inventory ??= drive.list(scope.sourceFolderId)), pin,
      scope.standingSourceApproval?.policy === 'master-input-authorized-v1' ? rows : undefined);
    if (result.issue) admissionHold(result.issue, 'Review the original artwork finding from the authorized folder.');
    return result;
  };
}

export function conditionalConfig(config: ArtworkConfig): ArtworkConfig {
  const scope = config.automaticProduction;
  if (!scope?.namingApproval || scope.namingApproval.filenameTemplate !== scope.filenameTemplate) {
    admissionHold('ARTWORK_FILENAME_VARIATION_COLLISION', 'Require the configured production naming approval.');
  }
  if (scope.filenameTemplate === '{ArtworkSKU}-{Variation}.png') return config;
  const filenameTemplate = '{ArtworkSKU}-{Variation}.png';
  return { ...config, automaticProduction: { ...scope, filenameTemplate,
    namingApproval: { filenameTemplate, approvedBy: 'Austin', evidence: 'https://github.com/austin957/tees4-production-worker/pull/35#issuecomment-8164495726' } } };
}

export async function completionMockup(plan: SupervisedMockupifyPlan, options: StandingArtworkOptions, tracked: boolean) {
  const rows = await options.readRows();
  const live = resolveRegisteredSheetSource(plan, rows.map(({ notes, ledgerCredits, ...row }) => row));
  if (!tracked && live.completion !== null) admissionHold('PIPELINE_SOURCE_CHANGED', 'Unexpected completion without a tracking receipt.');
  const normalized = rows.map(row => row.sourceRow === live.sourceRow ? { ...row, completion: null } : row);
  return admissionMockup({ ...live, completion: null }, { ...options, readRows: async () => normalized }, plan);
}

// Resolve the original independently of any finished-artwork upload. Recheck authority
// on every call, including cache hits and recovered operations.
export async function admissionMockup(row: SupervisedSourceRow, options: StandingArtworkOptions,
  existing?: SupervisedMockupifyPlan, readOnly = false): Promise<VerifiedStagedPhaseCArtwork> {
  const { config, journalPath, drive, clock } = options;
  const scope = config.automaticProduction;
  const variation = config.garmentVariations.get(row.garment ?? '');
  const artworkSku = row.artworkSku;
  if (!scope?.namingApproval || !variation || !artworkSku) admissionHold('PHASE_C_ARTWORK_SOURCE_REQUIRED', 'Verify the original and variation.');
  const rows = await options.readRows();
  const sourceDigest = assertArtworkRow(row, rows);
  const location = await standingOriginalProbe({ ...options, readRows: async () => rows })(row);
  if (!location.file) admissionHold('ARTWORK_ORIGINAL_NOT_FOUND', 'Locate the approved original.');
  const folderId = scope.sourceFolderId;
  const file = await drive.stat(folderId, location.file.id);
  const { version, revisionId } = file;
  if (!version || !revisionId || file.version !== location.file.version || file.revisionId !== location.file.revisionId) {
    admissionHold('ARTWORK_REVISION_CHANGED', 'Verify a stable Drive revision.');
  }
  const bytes = await readStableArtwork(drive, folderId, file, options.originalDownload);
  const hash = sha256(bytes);
  if (file.mimeType !== 'image/png') admissionHold('ARTWORK_UNSUPPORTED_TYPE', 'Require an approved PNG original.');
  const image = inspectArtworkPng(bytes, { staticOnly: true });
  if (file.reportedDimensions && (file.reportedDimensions.width !== image.width || file.reportedDimensions.height !== image.height)) {
    admissionHold('ARTWORK_DIMENSION_CONFLICT', 'Reconcile the original image dimensions.');
  }
  const credit = resolveMasterInputArtworkCredit(artworkSku, rows, config.attributions, file.attributions);
  if (credit.status !== 'verified' || !credit.attribution || existing && existing.review.designerAttribution !== credit.attribution.value) {
    admissionHold('PHASE_C_ATTRIBUTION_REQUIRED', 'Require verified designer attribution.');
  }
  const designer = credit.attribution.value;
  const links = config.approvedLinks.filter(p => p.artworkSku === artworkSku && p.slot === 'original');
  const journal = new ArtworkUploadJournal(journalPath, true);
  try {
    const stored = journal.standingSourceApproval(folderId, artworkSku);
    const standing = scope.standingSourceApproval;
    const explicit = links[0] ?? journal.visualSourcePin(folderId, artworkSku);
    let pin = explicit;
    if (!pin && standing) {
      const previous = journal.sourceFingerprint(folderId, artworkSku);
      const source = await inspectSource({ ...drive, download: async () => bytes }, folderId, file);
      // Mirror Production Artwork's sharedSourceHasConflict for Master Input only.
      // A sibling can corroborate the original, never supply the current SKU's approval.
      const linked = new Set<string>();
      let conflict = false;
      for (const other of rows) {
        if (other.artworkSku === artworkSku || !parseArtworkSourceNotes(other.notes).ids.includes(file.id)) continue;
        if (!other.artworkSku) conflict = true;
        else linked.add(other.artworkSku);
      }
      if (linked.size) {
        if (standing.policy !== 'master-input-authorized-v1') conflict = true;
        for (const sku of [artworkSku, ...linked]) {
          const credit = resolveMasterInputArtworkCredit(sku, rows, config.attributions, file.attributions);
          const siblings = rows.filter(other => other.artworkSku === sku);
          if (credit.status !== 'verified' || credit.attribution?.value !== designer ||
              !siblings.length || siblings.some(other => {
                const refs = parseArtworkSourceNotes(other.notes);
                return refs.invalidReference || refs.ids.length !== 1 || refs.ids[0] !== file.id ||
                  refs.filenames.length !== 1 || refs.filenames[0] !== file.name;
              })) conflict = true;
          const pins = config.approvedLinks.filter(link => link.artworkSku === sku && link.slot === 'original');
          const peer = pins[0] ?? journal.visualSourcePin(folderId, sku) ?? journal.standingSourceApproval(folderId, sku)?.pin;
          if (pins.length > 1 || peer && (peer.fileId !== file.id || peer.folderId !== folderId ||
              checkArtworkLink({ file, artworkSku: sku, sha256: hash }, peer))) conflict = true;
        }
      }
      const proposed = standingSourcePin({ authorization: standing, artworkSku, folderId, now: clock(), file,
        source, exactReference: location.exactReference, credit: designer,
        observedChange: !!previous && previous !== standingVersionFingerprint(file.id, version, revisionId, hash),
        referencedByAnotherSku: conflict || config.approvedLinks.some(p => p.fileId === file.id &&
          p.artworkSku !== artworkSku && (!linked.has(p.artworkSku) || p.folderId !== folderId || p.slot !== 'original')) });
      if (proposed && (!stored || stored.authorization === mockupifyDigest(standing) &&
          mockupifyDigest(stored.pin) === mockupifyDigest(proposed))) pin = proposed;
    }
    if (!pin || links.length > 1 || pin.fileId !== file.id || pin.folderId !== folderId ||
        checkArtworkLink({ file, artworkSku, sha256: hash }, pin)) {
      admissionHold('ARTWORK_SOURCE_APPROVAL_REQUIRED', 'Require an exact approved original before Mockupify preparation.');
    }
    // Read the existing grant without producing a print derivative. Do not
    // reserve an export when the known final variation lacks upscale approval.
    if (image.width < productionWidths[variation] &&
        !explicit?.upscaleApproval?.variations.includes(variation) &&
        !(explicit && journal.withVisualUpscale(explicit, variation).upscaleApproval?.variations.includes(variation))) {
      admissionHold('ARTWORK_UPSCALE_APPROVAL_REQUIRED', 'Require exact variation approval before committing a provider operation.');
    }
  } finally { journal.close(); }
  const expected = existing ? verifyPreparation(existing) : undefined;
  const { receipt, png, path } = await prepareMockupifyAsset({
    profile: expected?.source.profile ?? options.profile ?? preparationProfile([variation]), artworkSku, folderId, fileId: file.id,
    version, revisionId, sha256: hash }, bytes, options.stagingDirectory ?? dirname(journalPath), clock, expected, readOnly);
  return { scope: 'mockup_only', policy: standingMockupPreviewPolicy.policy, executionAuthorized: false,
    sourceDigest, variation, preparedPath: path, png, realizedSource: { folderId, version, revisionId },
    originalRef: 'drive:' + file.id + '@revision:' + revisionId, originalSha256: hash, preparedSha256: receipt.outputSha256,
    provenance: { designId: 'drive:' + file.id, designer, originalDriveFileId: file.id, originalSha256: hash,
      mockupifySha256: receipt.outputSha256, preparation: receipt } };
}

export async function standingArtwork(row: SupervisedSourceRow, original: OriginalArtworkPin, options: StandingArtworkOptions,
  existing?: SupervisedMockupifyPlan, dryRun = false): Promise<VerifiedStagedPhaseCArtwork> {
  if (existing?.productionRow?.mockupAsset?.preparation) return admissionMockup(row, options, existing);
  const { config, drive, journalPath } = options;
  const scope = config.automaticProduction;
  const variation = config.garmentVariations.get(row.garment ?? '');
  const artworkSku = row.artworkSku!;
  if (!scope || !variation || !original.version || !original.revisionId) {
    admissionHold('PHASE_C_ARTWORK_SOURCE_REQUIRED', 'Verify the configured garment variation and exact original Drive version.');
  }
  const receipts = readArtworkUploadHandoffs(journalPath).filter(item => item.artworkSku === artworkSku && item.variation === variation);
  if (receipts.length !== 1 || receipts[0]!.sourceSha256 !== original.sha256) {
    admissionHold('PHASE_C_ARTWORK_RECEIPT_REQUIRED', 'The latest production upload must match this exact artwork source.');
  }
  const receipt = receipts[0]!;
  const rows = await options.readRows();
  const sourceDigest = assertArtworkRow(row, rows);
  const originals = await drive.list(scope.sourceFolderId);
  if (!originals.some(entry => entry.id === original.fileId) &&
      (await resolveOriginal(drive, scope.sourceFolderId, artworkSku,
        rows.filter(item => item.artworkSku === artworkSku), originals)).file?.id !== original.fileId) {
    admissionHold(options.reportMissingOriginal ? 'ARTWORK_ORIGINAL_NOT_FOUND' : 'DRIVE_ARTWORK_UNAUTHORIZED_FILE',
      'The pinned original is absent from the authorized Drive folder listing.');
  }
  const file = await drive.stat(scope.sourceFolderId, original.fileId);
  const configured = config.approvedLinks.filter(pin => pin.artworkSku === artworkSku && pin.slot === 'original');
  const journal = new ArtworkUploadJournal(journalPath, true);
  try {
    const standing = journal.standingSourceApproval(scope.sourceFolderId, artworkSku);
    const pin = configured[0] ?? journal.visualSourcePin(scope.sourceFolderId, artworkSku) ??
      (scope.standingSourceApproval && standing?.authorization === mockupifyDigest(scope.standingSourceApproval) ? standing.pin : undefined);
    if (configured.length > 1 || !pin || pin.folderId !== scope.sourceFolderId || pin.fileId !== file.id || pin.sha256 !== original.sha256 ||
        checkArtworkLink({ file, artworkSku, sha256: original.sha256 }, pin)) {
      admissionHold('ARTWORK_SOURCE_APPROVAL_REQUIRED', 'The exact Drive source must retain current durable artwork approval.');
    }
  } finally { journal.close(); }
  if (file.version !== original.version || file.revisionId !== original.revisionId ||
      sha256(await readStableArtwork(drive, scope.sourceFolderId, file, options.originalDownload)) !== original.sha256 ||
      rows.filter(candidate => candidate.artworkSku === artworkSku).some(candidate => {
        const notes = parseArtworkSourceNotes(candidate.notes);
        return notes.invalidReference || notes.ids.some(id => id !== file.id) || notes.filenames.some(name => name !== file.name);
      })) {
    admissionHold('ARTWORK_REVISION_CHANGED', 'The approved original or its Master Input references changed.');
  }
  const credit = resolveMasterInputArtworkCredit(artworkSku, rows, config.attributions, file.attributions);
  if (credit.status !== 'verified' || !credit.attribution || existing && credit.attribution.value !== existing.review.designerAttribution) {
    admissionHold('PHASE_C_ATTRIBUTION_REQUIRED', 'Verify an unchanged designer credit for the exact artwork.');
  }
  const bytes = await verifyFinishedArtwork(options, artworkSku, variation, receipt);
  const preview = options.admissionPreview ? await options.admissionPreview.prepare(bytes, options.clock) :
    await prepareMockupifyPreview(bytes, options.clock);
  const decision = standingMockupPreviewDecision({ status: preview.status, candidateSha256: preview.candidateSha256,
    candidateSize: preview.candidateSize, paletteColors: preview.colors, width: preview.dimensions?.width ?? null,
    transparencyVerified: true, sourceVerified: true });
  if (!preview.candidate || !preview.candidateSha256 || decision.reviewRequired) {
    admissionHold('MOCKUP_ASSET_REVIEW_REQUIRED', 'A mockup within the existing standing image policy is required.');
  }
  const preparedPath = dryRun ? null : join(options.stagingDirectory ?? dirname(journalPath), preview.candidateSha256 + '-mockupify.png');
  if (preparedPath && !existsSync(preparedPath)) {
    const staging = mkdtempSync(join(dirname(preparedPath), '.mockupify-stage-'));
    try {
      const file = join(staging, 'asset.png');
      writeFileSync(file, preview.candidate, { flag: 'wx', mode: 0o600 });
      try { linkSync(file, preparedPath); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    } finally { rmSync(staging, { recursive: true, force: true }); }
  }
  if (preparedPath && sha256(readFileSync(preparedPath)) !== preview.candidateSha256) {
    admissionHold('MOCKUP_ASSET_CHECKSUM_MISMATCH', 'The existing staged mockup differs from the verified bytes.');
  }
  if (existing) assertProductionMockupPreview(existing, preview.candidate);
  return { scope: 'mockup_only', policy: standingMockupPreviewPolicy.policy, executionAuthorized: false, variation,
    sourceDigest, realizedSource: { folderId: scope.sourceFolderId, revisionId: original.revisionId, version: original.version },
    originalRef: `drive:${original.fileId}@revision:${original.revisionId}`, originalSha256: original.sha256,
    preparedSha256: preview.candidateSha256, preparedPath, png: preview.candidate,
    provenance: { designId: 'drive:' + original.fileId, designer: credit.attribution.value,
      productionDriveFileId: receipt.driveFileId, productionSha256: receipt.outputSha256, mockupifySha256: preview.candidateSha256,
      originalDriveFileId: original.fileId, originalSha256: original.sha256 } };
}

export async function verifyFinishedArtwork(options: StandingArtworkOptions, artworkSku: string, variation: string,
  receipt: ReturnType<typeof readArtworkUploadHandoffs>[number]) {
  const scope = options.config.automaticProduction;
  if (!scope || receipt.artworkSku !== artworkSku || receipt.variation !== variation) {
    admissionHold('MOCKUPIFY_HANDOFF_DESTINATION_CONFLICT', 'Require the same production artwork variation.');
  }
  const { drive } = options;
  const entries = await drive.list(scope.destination.id, true);
  const profiled = artworkSku + '-' + variation + '.png';
  const legacy = artworkSku + '.png';
  const name = scope.filenameTemplate === '{ArtworkSKU}.png' && entries.some(e => e.id === receipt.driveFileId && e.name === legacy)
    ? legacy : profiled;
  const production = entries.filter(entry => entry.id === receipt.driveFileId || entry.name.toLowerCase() === profiled.toLowerCase() ||
    entry.name.toLowerCase() === name.toLowerCase());
  if (production.length !== 1 || production[0]!.id !== receipt.driveFileId || production[0]!.name !== name ||
      production[0]!.mimeType !== 'image/png' || production[0]!.size !== receipt.sizeBytes ||
      production[0]!.artworkSkus.some(sku => sku !== artworkSku) ||
      production[0]!.artworkRoles.some(role => role !== 'production') ||
      production[0]!.artworkVariations.some(value => value !== variation)) {
    admissionHold('MOCKUPIFY_HANDOFF_DESTINATION_CONFLICT', 'Locate the unique verified production PNG in the authorized folder.');
  }
  const bytes = await readStableArtwork(drive, scope.destination.id, production[0]!);
  if (inspectArtworkPng(bytes, { staticOnly: true }).width !== productionWidths[receipt.variation as keyof typeof productionWidths] ||
      sha256(bytes) !== receipt.outputSha256) {
    admissionHold('MOCKUPIFY_HANDOFF_CHECKSUM', 'The production PNG differs from the verified receipt.');
  }
  return bytes;
}
