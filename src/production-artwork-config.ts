import { object, onlyKeys, requiredText, readJson } from './config.js';
import { driveId } from './google-drive-artwork.js';
import type { AuthorizedArtworkFolder } from './google-drive-artwork.js';
import { WorkerError } from './model.js';

export const artworkVariations = ['Adult', 'Youth', 'Toddler', 'Infant'] as const;
export type ArtworkVariation = typeof artworkVariations[number];
export type ArtworkFolder = AuthorizedArtworkFolder & { role: 'original' | 'production'; variation: ArtworkVariation | null };
export type ApprovedArtworkLink = {
  artworkSku: string; folderId: string; fileId: string; version: string | null; revisionId: string | null;
  sha256: string; approvedBy: string; evidence: string; ownerEmail: string | null;
};
export type ArtworkAttribution = { artworkSku: string; value: string; evidence: string };
export interface ArtworkConfig {
  folders: ArtworkFolder[];
  garmentVariations: Map<string, ArtworkVariation>;
  approvedLinks: ApprovedArtworkLink[];
  attributions: ArtworkAttribution[];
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
function records(value: unknown, label: string) {
  if (!Array.isArray(value)) return invalid(`Supply an array for ${label}.`);
  return value.map(entry => object(entry, label));
}

export function parseArtworkConfig(value: unknown): ArtworkConfig {
  const input = object(value, 'Production artwork configuration');
  onlyKeys(input, ['schemaVersion', 'folders', 'garmentVariations', 'approvedLinks', 'attributions'], 'Production artwork configuration');
  if (input.schemaVersion !== 1) return invalid('Use version 1 of the production artwork configuration.');
  const folders = records(input.folders, 'authorized artwork folders').map((entry): ArtworkFolder => {
    onlyKeys(entry, ['id', 'driveId', 'role', 'variation'], 'Authorized artwork folder');
    if (entry.role !== 'original' && entry.role !== 'production') return invalid('Choose original or production for each folder.');
    if (entry.role === 'original' && entry.variation != null) return invalid('Only production folders carry a variation.');
    return { id: id(entry.id), driveId: entry.driveId == null ? null : id(entry.driveId), role: entry.role,
      variation: entry.role === 'production' ? variation(entry.variation) : null };
  });
  const authorized = new Set(folders.map(folder => folder.id));
  if (!folders.length || folders.length !== authorized.size) return invalid('Configure at least one authorized folder and list each folder ID once.');
  const garmentVariations = new Map(Object.entries(object(input.garmentVariations, 'Artwork garment variations')).map(([key, value]) =>
    [requiredText(key, 'Exact Master Input garment'), variation(value)]));
  const approvedLinks = records(input.approvedLinks ?? [], 'existing approved artwork links').map((entry): ApprovedArtworkLink => {
    onlyKeys(entry, ['artworkSku', 'folderId', 'fileId', 'version', 'revisionId', 'sha256', 'approvedBy', 'evidence', 'ownerEmail'], 'Approved artwork link');
    const folderId = id(entry.folderId);
    const scope = folders.find(folder => folder.id === folderId);
    if (!scope) return invalid('An approved artwork link refers to a folder outside the allowlist.');
    const ownerEmail = entry.ownerEmail == null ? null : requiredText(entry.ownerEmail, 'Reviewed Drive file owner email');
    if (scope.driveId === null && !ownerEmail) return invalid('Pin a reviewed owner email for every approved My Drive file.');
    const version = entry.version == null ? null : requiredText(entry.version, 'Exact Drive version');
    const revisionId = entry.revisionId == null ? null : id(entry.revisionId);
    const sha256 = requiredText(entry.sha256, 'Reviewed artwork SHA-256');
    if ((!version && !revisionId) || (version && !/^\d+$/.test(version)) || !/^[a-f0-9]{64}$/.test(sha256)) {
      return invalid('Pin every approved artwork link to an exact Drive version or revision and a lowercase SHA-256 checksum.');
    }
    return { artworkSku: requiredText(entry.artworkSku, 'Artwork SKU'), folderId, fileId: id(entry.fileId), version, revisionId, sha256,
      ownerEmail, approvedBy: requiredText(entry.approvedBy, 'Existing source-link approver'), evidence: requiredText(entry.evidence, 'Existing source-link evidence') };
  });
  const attributions = records(input.attributions ?? [], 'artwork attributions').map((entry): ArtworkAttribution => {
    onlyKeys(entry, ['artworkSku', 'value', 'evidence'], 'Artwork attribution');
    return { artworkSku: requiredText(entry.artworkSku, 'Artwork SKU'), value: requiredText(entry.value, 'Designer attribution'),
      evidence: requiredText(entry.evidence, 'Attribution evidence') };
  });
  return { folders, garmentVariations, approvedLinks, attributions };
}

export function readArtworkConfig(path: string) {
  return parseArtworkConfig(readJson(path, 'production artwork configuration'));
}
