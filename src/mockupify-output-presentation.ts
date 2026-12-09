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


// Owner approval in the December 9, 2026 PR #19 continuation. Scope is
// the verified Shopify readback for this existing export only.
export const adultHoodiePilotTagApproval = {
  scope: 'existing_export_tag_readback',
  approvedBy: 'Tees-4 owner',
  approvedOn: '2026-12-09',
  evidence: 'Owner approval in the PR #19 continuation for the nine tags on Shopify product 10504471642403.',
  shopId: 'gid://shopify/Shop/76973965603',
  shopDomain: '64c645.myshopify.com',
  productSku: '7216454957-320',
  artworkSku: '7216454957',
  templateId: 10681,
  batchId: 6156,
  designId: 70333,
  exportId: 20216,
  productGid: 'gid://shopify/Product/10504471642403',
  tags: ['readytobuy', 'hoodie', 'Holidays', 'Christmas', 'Cats', 'Animals & Pets', 'Adult', 'adjust', '320'],
} as const;
