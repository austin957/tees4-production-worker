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
import { resolveOriginal } from './production-artwork-intake.js';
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

type StandingArtworkOptions = {
  admissionPreview?: AdmissionPreview;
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
      await (inventory ??= drive.list(scope.sourceFolderId)), pin);
    if (result.issue) admissionHold(result.issue, 'Review the original artwork finding from the authorized folder.');
  };
}

export async function standingArtwork(row: SupervisedSourceRow, original: OriginalArtworkPin, options: StandingArtworkOptions,
  existing?: SupervisedMockupifyPlan, dryRun = false): Promise<VerifiedStagedPhaseCArtwork> {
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
      sha256(await readStableArtwork(drive, scope.sourceFolderId, file)) !== original.sha256 ||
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
  const name = scope.filenameTemplate === '{ArtworkSKU}.png' ? artworkSku + '.png' : artworkSku + '-' + variation + '.png';
  const production = (await drive.list(scope.destination.id, true)).filter(entry => entry.id === receipt.driveFileId ||
    entry.name.toLowerCase() === name.toLowerCase());
  if (production.length !== 1 || production[0]!.id !== receipt.driveFileId || production[0]!.name !== name ||
      production[0]!.mimeType !== 'image/png' || production[0]!.size !== receipt.sizeBytes ||
      production[0]!.artworkSkus.some(sku => sku !== artworkSku) ||
      production[0]!.artworkRoles.some(role => role !== 'production') ||
      production[0]!.artworkVariations.some(value => value !== variation)) {
    admissionHold('MOCKUPIFY_HANDOFF_DESTINATION_CONFLICT', 'Locate the unique verified production PNG in the authorized folder.');
  }
  const bytes = await readStableArtwork(drive, scope.destination.id, production[0]!);
  if (sha256(bytes) !== receipt.outputSha256) {
    admissionHold('MOCKUPIFY_HANDOFF_CHECKSUM', 'The production PNG differs from the verified receipt.');
  }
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
