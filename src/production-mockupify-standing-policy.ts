/**
 * Standing operator approval for mockup-only PNG preparation.
 *
 * Approved on 2026-12-08 following visual inspection of the Adult and Youth
 * previews. This is approval of the reproducible image-processing METHOD,
 * not the print artwork, any Mockupify API write, or Shopify publication.
 *
 * Amend the policy version and require renewed review before expanding
 * dimensions, palette settings, destination or purpose.
 */
export const standingMockupPreviewPolicy = Object.freeze({
  schemaVersion: 1,
  policy: 'mockup-only-resize-palette-v1',
  approvedAt: '2026-12-08',
  approvedBy: 'Tees-4 owner (conversation authorization)',
  purpose: 'Mockupify product imagery only',
  maxBytes: 1_500_000,
  widths: [1800, 1600, 1400, 1200, 1000, 800] as const,
  colors: [256, 128, 64] as const,
  dither: 0.5,
  allowUpscale: false,
  preserveTransparency: true,
  reviewedExamples: [
    { artworkSku: '7216454957', variation: 'Adult',
      productionSha256: '16f8e7f0dc5a961ece79a4abbc1a63721b9f81ab475d1b41afd318c61b149605',
      mockupSha256: '3ce13eb68ddcbe7e267faa3020fbd95001e2e93bb9615a598261d5cb3e3cc85b' },
    { artworkSku: '2874528761', variation: 'Youth',
      productionSha256: '4ff93073fe324eaec2a65cf579ada02cca8be8d667ff95ff7a3f463c02c5018b',
      mockupSha256: '74931090ec6d9f6c5c114c3a875c8fad62c66abda0773bfc00b2621d409074e4' },
  ],
} as const);

export function standingMockupPreviewDecision(input: {
  status: string;
  candidateSha256: string | null;
  candidateSize: number | null;
  paletteColors: number | null;
  width: number | null;
  transparencyVerified: boolean;
  sourceVerified: boolean;
}) {
  const valid = input.status === 'AWAITING_MOCKUP_VISUAL_REVIEW' &&
    !!input.candidateSha256 && /^[a-f0-9]{64}$/u.test(input.candidateSha256) &&
    !!input.candidateSize && input.candidateSize <= standingMockupPreviewPolicy.maxBytes &&
    input.width !== null && standingMockupPreviewPolicy.widths.some(width => input.width! <= width) &&
    input.paletteColors !== null && standingMockupPreviewPolicy.colors.some(colors => colors === input.paletteColors) &&
    input.transparencyVerified && input.sourceVerified;
  return valid ?
    { status: 'MOCKUP_ASSET_METHOD_APPROVED' as const, policy: standingMockupPreviewPolicy.policy,
      reviewRequired: false, providerWriteAuthorized: false } :
    { status: 'MOCKUP_ASSET_REVIEW_REQUIRED' as const, policy: standingMockupPreviewPolicy.policy,
      reviewRequired: true, providerWriteAuthorized: false };
}
