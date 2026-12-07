import type { DriveArtworkFile } from './google-drive-artwork.js';
import type { ApprovedArtworkLink, ArtworkFolder, ArtworkSlot } from './production-artwork-config.js';

type Signal = { source: 'folder' | 'reviewed_link' | 'drive_metadata' | 'filename_suffix' | 'verified_dimensions' | 'production_filename'; slot: ArtworkSlot };

export interface ArtworkClassification {
  slot: ArtworkSlot | null;
  possibleSlots: ArtworkSlot[];
  signals: Signal[];
  issue: 'ARTWORK_VARIATION_UNRESOLVED' | 'ARTWORK_VARIATION_CONFLICT' | null;
}

export function artworkName(value: string) {
  return value.replace(/\.(?:png|jpe?g|psd|tiff?|gif|webp|svg|pdf|ai|eps)$/i, '');
}

// Process the same exact filename stem despite casing, Unicode composition or repeated whitespace.
export function sourceArtworkName(value: string) {
  return artworkName(value.normalize('NFC').trim()).toLowerCase().replace(/\s+/gu, ' ');
}

export function classifyArtwork(folder: ArtworkFolder, file: DriveArtworkFile, pin: ApprovedArtworkLink | null,
  dimensions: { width: number; height: number } | null, inspectionUncertain = false, filenameSlot?: ArtworkSlot): ArtworkClassification {
  if (folder.role !== 'mixed' && folder.role !== 'finished') {
    const slot = folder.slots[0]!;
    return { slot, possibleSlots: [slot], signals: [{ source: 'folder', slot }], issue: null };
  }

  const signals: Signal[] = [];
  if (pin) signals.push({ source: 'reviewed_link', slot: pin.slot });
  if (filenameSlot) signals.push({ source: 'production_filename', slot: filenameSlot });
  const roles = file.artworkRoles;
  const variations = file.artworkVariations;
  let invalidMetadata = roles.some(role => role !== 'original' && role !== 'production') || roles.length > 1 ||
    (roles.includes('original') && variations.length > 0);
  if (roles.includes('original')) signals.push({ source: 'drive_metadata', slot: 'original' });
  if (folder.role === 'finished' && roles.includes('original')) invalidMetadata = true;
  for (const value of variations) {
    const variation = folder.slots.find(slot => slot !== 'original' && slot === value);
    if (variation) signals.push({ source: 'drive_metadata', slot: variation });
    else invalidMetadata = true;
  }

  const name = artworkName(file.name);
  for (const rule of folder.classificationRules) {
    if (rule.nameSuffix && name.endsWith(rule.nameSuffix)) signals.push({ source: 'filename_suffix', slot: rule.slot });
    if (rule.dimensions && dimensions?.width === rule.dimensions.width && dimensions.height === rule.dimensions.height) {
      signals.push({ source: 'verified_dimensions', slot: rule.slot });
    }
  }
  const slots = folder.slots.filter(slot => signals.some(signal => signal.slot === slot));
  if (invalidMetadata || roles.includes('production') && slots.includes('original')) {
    return { slot: null, possibleSlots: folder.slots, signals, issue: 'ARTWORK_VARIATION_CONFLICT' };
  }
  if (slots.length > 1) {
    return { slot: null, possibleSlots: inspectionUncertain ? folder.slots : slots, signals, issue: 'ARTWORK_VARIATION_CONFLICT' };
  }
  if (inspectionUncertain) {
    return { slot: null, possibleSlots: folder.slots, signals, issue: 'ARTWORK_VARIATION_UNRESOLVED' };
  }
  if (slots.length === 1) return { slot: slots[0]!, possibleSlots: slots, signals, issue: null };
  const possibleSlots = roles.includes('production') ? folder.slots.filter(slot => slot !== 'original') : folder.slots;
  return { slot: null, possibleSlots, signals, issue: 'ARTWORK_VARIATION_UNRESOLVED' };
}
