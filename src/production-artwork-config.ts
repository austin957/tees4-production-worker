import { isCompanyArtworkCredit } from './artwork-attribution.js';
import { integer, object, onlyKeys, requiredText, readJson } from './config.js';
import { driveId } from './google-drive-artwork.js';
import type { AuthorizedArtworkFolder } from './google-drive-artwork.js';
import { WorkerError } from './model.js';

export const artworkVariations = ['Adult', 'Youth', 'Toddler', 'Infant'] as const;
export type ArtworkVariation = typeof artworkVariations[number];
export type ArtworkSlot = 'original' | ArtworkVariation;
export interface ArtworkClassificationRule {
  slot: ArtworkSlot;
  nameSuffix: string | null;
  dimensions: { width: number; height: number } | null;
}
export type ArtworkFolder = AuthorizedArtworkFolder & {
  role: 'original' | 'production' | 'mixed' | 'finished';
  variation: ArtworkVariation | null;
  slots: ArtworkSlot[];
  classificationRules: ArtworkClassificationRule[];
};
export type ApprovedArtworkLink = {
  artworkSku: string; folderId: string; fileId: string; slot: ArtworkSlot; version: string | null; revisionId: string | null;
  sha256: string; approvedBy: string; evidence: string; ownerEmail: string | null;
  upscaleApproval?: Review & { variations: ArtworkVariation[] };
};
export type ArtworkAttribution = { artworkSku: string; value: string; evidence: string; sheetVendor?: string };
type Review = { approvedBy: string; evidence: string };
export type StandingSourceApproval = Review & { policy: 'new-exact-originals-v1' | 'master-input-authorized-v1'; effectiveAt: string };
export interface AutomaticArtworkConfig {
  sourceFolderId: string;
  destination: AuthorizedArtworkFolder;
  filenameTemplate: string;
  namingApproval: (Review & { filenameTemplate: string }) | null;
  standingSourceApproval?: StandingSourceApproval;
}
export interface ArtworkConfig {
  folders: ArtworkFolder[];
  garmentVariations: Map<string, ArtworkVariation>;
  approvedLinks: ApprovedArtworkLink[];
  attributions: ArtworkAttribution[];
  automaticProduction: AutomaticArtworkConfig | null;
}

function invalid(message: string): never { throw new WorkerError('ARTWORK_CONFIGURATION', message); }
function id(value: unknown): string {
  if (!driveId(value)) return invalid('Supply an exact Google Drive file, folder or shared-drive ID.');
  return value;
}
function variation(value: unknown): ArtworkVariation {
  if (!artworkVariations.some(item => item === value)) return invalid('Use Adult, Youth, Toddler or Infant for artwork variations.');
  return value as ArtworkVariation;
}
function slot(value: unknown): ArtworkSlot {
  if (value === 'original') return value;
  if (!artworkVariations.some(item => item === value)) {
    return invalid('An artwork slot must be original, Adult, Youth, Toddler or Infant.');
  }
  return value as ArtworkVariation;
}

function records(value: unknown, label: string) {
  if (!Array.isArray(value)) return invalid(`Supply an array for ${label}.`);
  return value.map(entry => object(entry, label));
}

function parseAutomaticProduction(value: unknown): AutomaticArtworkConfig | null {
  if (value === undefined) return null;
  const entry = object(value, 'Automatic artwork production');
  onlyKeys(entry, ['sourceFolderId', 'destinationFolderId', 'sharedDriveId', 'filenameTemplate', 'namingApproval', 'standingSourceApproval'], 'Automatic artwork production');
  const sourceFolderId = id(entry.sourceFolderId);
  const destination = { id: id(entry.destinationFolderId), driveId: id(entry.sharedDriveId) };
  if (sourceFolderId === destination.id) return invalid('Automatic production requires separate source and finished folders.');
  const filenameTemplate = requiredText(entry.filenameTemplate, 'Production filename template');
  if (filenameTemplate.split('{ArtworkSKU}').length !== 2 || !['{ArtworkSKU}.png', '{ArtworkSKU}-{Variation}.png'].includes(filenameTemplate) ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]*\.png$/.test(filenameTemplate.replace('{ArtworkSKU}', 'sku').replace('{Variation}', 'Adult'))) {
    return invalid('Use the approved {ArtworkSKU}.png or legacy {ArtworkSKU}-{Variation}.png filename.');
  }
  const approval = entry.namingApproval == null ? null : object(entry.namingApproval, 'Production filename approval');
  if (approval) {
    onlyKeys(approval, ['filenameTemplate', 'approvedBy', 'evidence'], 'Production filename approval');
    if (approval.filenameTemplate !== filenameTemplate) return invalid('The naming approval must identify the exact filename template.');
  }
  let standingSourceApproval: StandingSourceApproval | undefined;
  if (entry.standingSourceApproval !== undefined) {
    const policy = object(entry.standingSourceApproval, 'Standing source approval');
    onlyKeys(policy, ['policy', 'effectiveAt', 'approvedBy', 'evidence'], 'Standing source approval');
    const effectiveAt = requiredText(policy.effectiveAt, 'Standing approval effective time');
    if (!['new-exact-originals-v1', 'master-input-authorized-v1'].includes(String(policy.policy)) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(effectiveAt) ||
        !Number.isFinite(Date.parse(effectiveAt)) || new Date(effectiveAt).toISOString() !== effectiveAt) {
      return invalid('Record the exact standing approval policy and its UTC effective time in ISO 8601 format with milliseconds.');
    }
    standingSourceApproval = { policy: policy.policy as StandingSourceApproval['policy'], effectiveAt,
      approvedBy: requiredText(policy.approvedBy, 'Standing approval owner'), evidence: requiredText(policy.evidence, 'Owner authorization reference') };
  }
  return { sourceFolderId, destination, filenameTemplate, ...(standingSourceApproval ? { standingSourceApproval } : {}), namingApproval: approval && {
    filenameTemplate,
    approvedBy: requiredText(approval.approvedBy, 'Filename convention approver'),
    evidence: requiredText(approval.evidence, 'Owner approval for this exact filename template'),
  } };
}

export function productionArtworkName(config: Pick<AutomaticArtworkConfig, 'filenameTemplate'>, sku: string, size: ArtworkVariation): string | null {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(sku)) return null;
  const name = config.filenameTemplate.replace('{ArtworkSKU}', sku).replace('{Variation}', size);
  return name.length <= 255 ? name : null;
}

export function parseArtworkConfig(value: unknown): ArtworkConfig {
  const input = object(value, 'Production artwork configuration');
  onlyKeys(input, ['schemaVersion', 'folders', 'garmentVariations', 'approvedLinks', 'attributions', 'automaticProduction'], 'Production artwork configuration');
  if (input.schemaVersion !== 1) return invalid('Use version 1 of the production artwork configuration.');
  const automaticProduction = parseAutomaticProduction(input.automaticProduction);
  const folders = records(input.folders ?? (automaticProduction ? [] : undefined), 'authorized artwork folders').map((entry): ArtworkFolder => {
    onlyKeys(entry, ['id', 'driveId', 'role', 'variation', 'variations', 'classificationRules'], 'Authorized artwork folder');
    const folder = { id: id(entry.id), driveId: entry.driveId == null ? null : id(entry.driveId) };
    if (entry.role === 'mixed') {
      if (entry.variation !== undefined || !Array.isArray(entry.variations) || !entry.variations.length) {
        return invalid('A mixed artwork folder requires a nonempty variations array.');
      }
      const variations = entry.variations.map(variation);
      if (new Set(variations).size !== variations.length) return invalid('List each mixed-folder variation once.');
      const slots: ArtworkSlot[] = ['original', ...variations];
      const classificationRules = records(entry.classificationRules ?? [], 'mixed-folder classification rules').map(rule => {
        onlyKeys(rule, ['slot', 'nameSuffix', 'dimensions'], 'Mixed-folder classification rule');
        const target = slot(rule.slot);
        if (!slots.includes(target)) return invalid('Each classification rule must use a slot allowed for its folder.');
        const nameSuffix = rule.nameSuffix == null ? null : requiredText(rule.nameSuffix, 'Exact filename stem suffix');
        const raw = rule.dimensions == null ? null : object(rule.dimensions, 'Artwork dimensions');
        if (raw) onlyKeys(raw, ['width', 'height'], 'Artwork dimensions');
        const dimensions = raw && { width: integer(raw.width, 'Artwork width', 1, 2 ** 31 - 1),
          height: integer(raw.height, 'Artwork height', 1, 2 ** 31 - 1) };
        if (!nameSuffix && !dimensions) return invalid('A classification rule requires a filename stem suffix or exact pixel dimensions.');
        return { slot: target, nameSuffix, dimensions };
      });
      return { ...folder, role: 'mixed', variation: null, slots, classificationRules };
    }
    if (entry.role !== 'original' && entry.role !== 'production') return invalid('Choose original, production or mixed for each folder.');
    if (entry.variations !== undefined || entry.classificationRules !== undefined) {
      return invalid('Only mixed folders carry a variations array or classification rules.');
    }
    if (entry.role === 'original' && entry.variation != null) return invalid('Only production folders carry a variation.');
    const size = entry.role === 'production' ? variation(entry.variation) : null;
    return { ...folder, role: entry.role, variation: size, slots: [size ?? 'original'], classificationRules: [] };
  });
  if (automaticProduction) {
    const { sourceFolderId, destination } = automaticProduction;
    const source = folders.find(folder => folder.id === sourceFolderId);
    if (source && (source.role !== 'original' || source.driveId !== destination.driveId)) {
      return invalid('The automatic source must be original-only and use the configured shared drive.');
    }
    if (!source) folders.push({ id: sourceFolderId, driveId: destination.driveId, role: 'original',
      variation: null, slots: ['original'], classificationRules: [] });
    folders.push({ ...destination, role: 'finished', variation: null, slots: [...artworkVariations], classificationRules: [] });
  }
  const authorized = new Set(folders.map(folder => folder.id));
  if (!folders.length || folders.length !== authorized.size) return invalid('Configure at least one authorized folder and list each folder ID once.');
  const garmentVariations = new Map(Object.entries(object(input.garmentVariations, 'Artwork garment variations')).map(([key, value]) =>
    [requiredText(key, 'Exact Master Input garment'), variation(value)]));
  const approvedLinks = records(input.approvedLinks ?? [], 'existing approved artwork links').map((entry): ApprovedArtworkLink => {
    onlyKeys(entry, ['artworkSku', 'folderId', 'fileId', 'version', 'revisionId', 'sha256', 'approvedBy', 'evidence', 'ownerEmail', 'slot',
      'upscaleApproval'], 'Approved artwork link');
    const folderId = id(entry.folderId);
    const scope = folders.find(folder => folder.id === folderId);
    if (!scope) return invalid('An approved artwork link refers to a folder outside the allowlist.');
    const approvedSlot = entry.slot === undefined && scope.slots.length === 1 ? scope.slots[0]! : slot(entry.slot);
    if (!scope.slots.includes(approvedSlot)) return invalid('An approved artwork link must name a slot allowed for its folder.');
    const ownerEmail = entry.ownerEmail == null ? null : requiredText(entry.ownerEmail, 'Reviewed Drive file owner email');
    if (scope.driveId === null && !ownerEmail) return invalid('Pin a reviewed owner email for every approved My Drive file.');
    const version = entry.version == null ? null : requiredText(entry.version, 'Exact Drive version');
    const revisionId = entry.revisionId == null ? null : id(entry.revisionId);
    const sha256 = requiredText(entry.sha256, 'Reviewed artwork SHA-256');
    if ((!version && !revisionId) || (version && !/^\d+$/.test(version)) || !/^[a-f0-9]{64}$/.test(sha256)) {
      return invalid('Pin every approved artwork link to an exact Drive version or revision and a lowercase SHA-256 checksum.');
    }
    const review = entry.upscaleApproval === undefined ? null : object(entry.upscaleApproval, 'Owner approval to upscale');
    if (review) onlyKeys(review, ['approvedBy', 'evidence', 'variations'], 'Owner approval to upscale');
    const variations = review && Array.isArray(review.variations) ? review.variations.map(variation) : [];
    if (review && (approvedSlot !== 'original' || !variations.length || new Set(variations).size !== variations.length)) {
      return invalid('An upscale approval must list distinct variations on the exact approved original.');
    }
    return { artworkSku: requiredText(entry.artworkSku, 'Artwork SKU'), folderId, fileId: id(entry.fileId), slot: approvedSlot, version, revisionId, sha256,
      ownerEmail, approvedBy: requiredText(entry.approvedBy, 'Existing source-link approver'), evidence: requiredText(entry.evidence, 'Existing source-link evidence'),
      ...(review ? { upscaleApproval: { variations, approvedBy: requiredText(review.approvedBy, 'Upscale approver'),
        evidence: requiredText(review.evidence, 'Owner approval for upscaling this source revision') } } : {}) };
  });
  const attributions = records(input.attributions ?? [], 'artwork attributions').map((entry): ArtworkAttribution => {
    onlyKeys(entry, ['artworkSku', 'value', 'evidence', 'sheetVendor'], 'Artwork attribution');
    const value = requiredText(entry.value, 'Designer attribution');
    const sheetVendor = entry.sheetVendor === undefined ? undefined : requiredText(entry.sheetVendor, 'Reviewed Master Input Vendor');
    if (sheetVendor !== undefined && !isCompanyArtworkCredit(value, sheetVendor)) {
      return invalid('The reviewed company-owned attribution requires Tees-4 credit and exact Master Input Vendor Tees 4.');
    }
    return { artworkSku: requiredText(entry.artworkSku, 'Artwork SKU'), value,
      evidence: requiredText(entry.evidence, 'Attribution evidence'), ...(sheetVendor === undefined ? {} : { sheetVendor }) };
  });
  return { folders, garmentVariations, approvedLinks, attributions, automaticProduction };
}

export function readArtworkConfig(path: string) {
  return parseArtworkConfig(readJson(path, 'production artwork configuration'));
}
