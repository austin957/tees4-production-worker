// Synthetic data only. The production verifier never accepts caller-supplied pins.
import { quarantine6240 as q } from '../src/quarantine-6240.mjs';
import { settlementDigest as hash } from '../src/pr35-legacy-artwork-settlement.mjs';
import { mockupifyCorrelation } from '../dist/src/mockupify-preparation.js';

export function historicalFixture(shop) {
  const variants = Object.fromEntries(Array.from({ length: 18 }, (_, i) =>
    ['gid://shopify/ProductVariant/' + (9000 + i), q.sku + '-Fixture-' + i]));
  const request = { operation: 'start_export', path: '/api/exports/', json: { batch: q.batch, colors: [11, 22, 33] } };
  const requestDigest = hash({ method: 'POST', request });
  const claim = { request, requestDigest, claimedAt: 1797954569273, designId: q.design,
    approval: { operation: request.operation, digest: hash(request), by: 'Fixture', evidence: 'Synthetic', expiresAt: 1797958169273 } };
  const correlation = { ...mockupifyCorrelation(q.workbook, q.sku), productSku: q.sku,
    spreadsheetId: q.workbook, sourceRow: q.row, mockupifyColorIds: request.json.colors };
  const readback = { route: 'external-shopify-readback-v1', variants, productId: q.product, unavailableExport: q.unavailableExport };
  const verificationDigest = hash(readback);
  const journal = {
    revision: 22, registrationState: 'finalized',
    plan: { mode: 'production', review: { shop: { id: shop } }, correlation,
      source: { productSku: q.sku, sourceRow: q.row, artworkSku: '3596288524' },
      productionRow: { continuousCreation: true, standingPolicyDigest: '72f79f8ad06ed3f8e7fc0ca0e2318633b0b9f031cbc863948d413d1565a65af1' } },
    batchId: q.batch, designId: q.design, exportId: null, exportTerminal: false, exportStatus: 'held',
    observedProductGids: [q.product], shopifyProductGid: q.product,
    externalShopifyReadback: { ...readback, digest: verificationDigest },
    claims: { start_export: { ...claim, state: 'uncertain', outcomeCode: 'MOCKUPIFY_POST_HTTP' } },
    trackedCompletion: { key: hash(correlation), verificationDigest, firstVerifiedAt: claim.claimedAt + 20000,
      backlogVerifiedAt: claim.claimedAt + 21000, completedAt: claim.claimedAt + 22000 },
  };
  const events = [
    { seq: 804, event: 'claim', ...claim, state: 'dispatching' },
    { seq: 805, event: 'uncertain', operation: request.operation, requestDigest, outcomeCode: 'MOCKUPIFY_POST_HTTP' },
    { seq: 818, event: 'external_shopify_readback', ...journal.externalShopifyReadback },
    { seq: 819, event: 'pending_integrations_verified', verificationDigest },
    { seq: 820, event: 'master_input_verified', verificationDigest },
  ];
  const pinFixture = source => source.replace(q.shop, shop).replace(q.request, requestDigest)
    .replace(q.journal, hash(journal)).replace(q.events, hash(events)).replace(q.variants, hash(variants));
  return { journal, events, pinFixture };
}
