const standardAddedTags = new Set(['stock', 'readytobuy', 'adult', '202']);

/**
 * The Tees-4 Adult Shirt template adds a garment label and catalog tags on export.
 * Only these specifically observed additions are allowed. This is not a generic
 * case-insensitive or fuzzy metadata comparison.
 */
export function matchesAcceptedMockupifyTitle(actual: string, expected: string | null, garment: string | null): boolean {
  return expected !== null && (actual === expected ||
    (garment === 'Adult Shirt' && actual === expected + ' Tee'));
}

export function matchesAcceptedMockupifyTags(actual: readonly string[], required: readonly string[], garment: string | null): boolean {
  if (new Set(actual).size !== actual.length || new Set(required).size !== required.length) return false;
  const expectedSet = new Set(required);
  if (!required.every(tag => actual.includes(tag))) return false;
  const extra = actual.filter(tag => !expectedSet.has(tag));
  return garment === 'Adult Shirt' ? extra.every(tag => standardAddedTags.has(tag)) : extra.length === 0;
}
