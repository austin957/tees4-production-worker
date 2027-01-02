import { settlementDigest } from './pr35-legacy-artwork-settlement.mjs';

// Owner-directed exclusion. The export number is from external readback only.
export const quarantine6240 = Object.freeze({
  status: 'QUARANTINED_UNSETTLED', operation: 'start_export',
  sku: '3596288524-320', row: 509, batch: 6240, design: 70493, unavailableExport: 20275,
  product: 'gid://shopify/Product/10537620439331', shop: 'gid://shopify/Shop/76973965603',
  workbook: '1UxdIY03ICu5t2G0fEo0nor6-giAEF4xdMuNEvYN_JMM',
  correlation: '95a827c692eef73410997773ab4a601f91368b69dc31be88cd82d5b5a8286fa7',
  request: '757512d4e6ed1eb69fb8945b8dc10746c969a9d9a6af5ec390db6c1cd8dbd906',
  journal: '5f3f04713ef06d7ce8aa8d9d9c09331bdec7d766990ba8570a77f57817cfe6f4',
  events: '238402b209fc17b35149c4163e10f036e611851f2475372f4ac1dcea5ddbfd85',
  variants: 'fc09e489c20ad61217e1f7f1f788333a375bf364c830d663aea5a8a980947756',
});
const q = quarantine6240;

// A collision is a stop, never proof that a claim may be discounted.
export function reserved6240(j) {
  const c = j.plan?.correlation;
  return c?.correlationId === q.correlation || c?.productSku === q.sku ||
    j.batchId === q.batch || j.designId === q.design || j.exportId === q.unavailableExport ||
    j.externalShopifyReadback?.unavailableExport === q.unavailableExport ||
    j.shopifyProductGid === q.product || j.observedProductGids?.includes(q.product);
}

export function verified6240(db) {
  let proof;
  for (const row of db.prepare('SELECT * FROM mockupify_writer_journal').all()) {
    const j = JSON.parse(row.body);
    if (!reserved6240(j) && row.correlation_id !== q.correlation && row.product_sku !== q.sku &&
        row.batch_id !== q.batch && row.design_id !== q.design && row.export_id !== q.unavailableExport) continue;
    const c = j.plan?.correlation;
    const claim = j.claims?.start_export;
    if (proof || row.correlation_id !== q.correlation || row.product_sku !== q.sku ||
        row.batch_id !== q.batch || row.design_id !== q.design || row.export_id !== null ||
        c?.correlationId !== q.correlation || c.productSku !== q.sku || c.sourceRow !== q.row ||
        c.spreadsheetId !== q.workbook || j.plan.review.shop.id !== q.shop ||
        j.batchId !== q.batch || j.designId !== q.design || j.exportId !== null || j.exportTerminal !== false ||
        j.exportStatus !== 'held' || claim?.state !== 'uncertain' || claim.requestDigest !== q.request || claim.request.operation !== q.operation ||
        j.shopifyProductGid !== q.product || j.externalShopifyReadback?.unavailableExport !== q.unavailableExport ||
        !j.trackedCompletion?.completedAt || settlementDigest(j.externalShopifyReadback.variants) !== q.variants ||
        settlementDigest(j) !== q.journal) throw Error('QUARANTINE_6240_IDENTITY_CHANGED');
    const events = db.prepare('SELECT sequence, body FROM mockupify_writer_events WHERE correlation_id = ? ORDER BY sequence')
      .all(q.correlation).map(({ sequence, body }) => ({ ...JSON.parse(body), seq: sequence }));
    if (settlementDigest(events) !== q.events) throw Error('QUARANTINE_6240_HISTORY_CHANGED');
    proof = q;
  }
  return proof;
}

export function permits6240(proof, shop, policy) {
  return proof === q && shop === q.shop && policy === '72f79f8ad06ed3f8e7fc0ca0e2318633b0b9f031cbc863948d413d1565a65af1';
}

// Registry consumers must still be looking at the journal that was verified.
export function excluded6240(proof, shop, policy, journal) {
  return permits6240(proof, shop, policy) && journal.plan.correlation.correlationId === q.correlation &&
    settlementDigest(journal) === q.journal;
}
