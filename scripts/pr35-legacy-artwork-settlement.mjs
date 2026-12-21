import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

export const legacyDispatch = {
  dispatchId: '44639b35-a225-4ae6-bc61-b55c3231ae7c',
  planId: 'f2d91a7565d18e1e25c3a3d9d919a8e96d1e1d065afd74789c5dcb8c7504cb45',
  correlationId: '2bc2130b15f534bdaa8f7bbc78399bb3e67614657772e01f6637d3aebcb67f86',
  exportId: 20212,
  sku: '7392638536-202',
  productGid: 'gid://shopify/Product/10484926873891',
  count: 140,
};
export const legacyEvidence = {
  shopId: 'gid://shopify/Shop/76973965603',
  requestDigest: '1a6fd586e32dcf890737d555644d8b878f76fdf7d9ef3cd8830a2b14a321065c',
  evidenceDigest: '0f86873654af32f315d6335dbcac2cbbade48c07a9844c823b613a6ccffc831d',
  shopifyDigest: 'b71aa2b763063ddb7f4f77b4f6b2fd3a62c5b33326150b4164d74d5e47cf45c2',
};

const terminalEvent = 'legacy_dispatch_terminal_acknowledged';
const hasHexDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
const mutation = `mutation Tees4ReplaceVariantSkus($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
  productVariantsBulkUpdate(productId: $productId, variants: $variants, allowPartialUpdates: false) {
    product { id }
    productVariants { id sku }
    userErrors { code field message }
  }
}`;

// Preserve the exact canonical serialization used by the reviewed settlement.
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}

export const settlementDigest = value => createHash('sha256').update(canonical(value)).digest('hex');
export function legacyRequestDigest(productId, variants) {
  const request = { query: mutation, variables: { productId, variants: variants.map(({ variantId, targetSku }) =>
    ({ id: variantId, inventoryItem: { sku: targetSku } })) } };
  return settlementDigest(JSON.stringify(request));
}

const body = row => JSON.parse(row.body);

function collect(database, target, pin) {
  const row = database.prepare('SELECT * FROM shopify_sku_dispatches WHERE id = ?').get(target.dispatchId);
  if (!row) return;
  const { id, plan_id: planId, approval_sequence: approvalSequence, shop_id: shopId,
    product_id: productId, claimed_at: claimedAt, cancelled_before_send: cancelled } = row;
  if (planId !== target.planId || shopId !== pin.shopId || productId !== target.productGid || cancelled !== 0) return;
  const plan = body(database.prepare('SELECT body FROM shopify_sku_plans WHERE id = ?').get(planId));
  if (plan.id !== planId || plan.shopId !== shopId || plan.productId !== productId || plan.productSku !== target.sku ||
      plan.provenance?.correlationId !== target.correlationId || plan.provenance?.exportId !== target.exportId ||
      plan.variants?.length !== target.count || plan.requestDigest !== pin.requestDigest ||
      legacyRequestDigest(productId, plan.variants) !== pin.requestDigest) return;

  const pairs = new Map(plan.variants.map(variant => [variant.variantId, variant]));
  const exactFinalSkus = new Set(plan.variants.map(({ color, size }) => `${target.sku}-${color}-${size}`));
  if (pairs.size !== target.count || exactFinalSkus.size !== target.count ||
      plan.variants.some(({ variantId, color, size, targetSku }) =>
        !/^gid:\/\/shopify\/ProductVariant\/[1-9]\d*$/u.test(variantId) || !color?.trim() || !size?.trim() ||
        targetSku !== target.sku)) return;

  const approvals = database.prepare('SELECT sequence, body FROM shopify_sku_approvals WHERE plan_id = ? ORDER BY sequence')
    .all(planId).map(row => ({ sequence: row.sequence, ...body(row) }));
  const approval = approvals.find(item => item.sequence === approvalSequence);
  const events = database.prepare('SELECT body FROM shopify_sku_events WHERE plan_id = ? ORDER BY sequence').all(planId).map(body);
  const terminal = events.filter(event => event.event === terminalEvent);
  const [receipt] = terminal;
  const original = events.filter(event => event.event !== terminalEvent);
  const claims = original.filter(event => event.event === 'claimed');
  const responses = original.filter(event => event.event === 'shopify_response');
  const reads = original.filter(event => event.event === 'readback');
  const [claim] = claims, [ack] = responses, [readback] = reads;
  if (approval?.forLive !== true || claims.length !== 1 || claim?.approvalSequence !== approvalSequence ||
      claim?.at !== claimedAt || !(approval.approvedAt <= claimedAt && claimedAt < approval.expiresAt) ||
      !claim?.live || responses.length !== 1 || !(ack.at >= claimedAt) ||
      ack.response?.httpStatus !== 200 || ack.response?.productId !== productId || ack.response?.userErrors?.length !== 0 ||
      reads.length !== 1 || !(readback.at >= ack.at) || readback.status !== 'AWAITING_HEXTOM' ||
      readback.hextomPauseVerified !== true || original.some(event => 'dispatchId' in event &&
        (event.dispatchId !== id || !['claimed', 'shopify_response', 'readback'].includes(event.event)))) return;
  const allVariants = (rows, idOf, matches) => rows?.length === target.count &&
    new Set(rows.map(idOf)).size === target.count &&
    rows.every(item => pairs.has(idOf(item)) && matches(item, pairs.get(idOf(item))));
  if (!allVariants(ack.response.variants, item => item.id, (item, expected) => item.sku === expected.targetSku) ||
      !allVariants(readback.variants, item => item.variantId, (item, expected) =>
        item.status === 'AT_TARGET' && item.observedSku === expected.targetSku)) return;
  if (terminal.length !== 1 || original.at(-1) !== readback || events.at(-1) !== receipt ||
      receipt.dispatchId !== id || receipt.productGid !== productId || receipt.exportId !== target.exportId ||
      receipt.evidenceDigest !== pin.evidenceDigest || receipt.shopifyDigest !== pin.shopifyDigest ||
      !(receipt.at >= readback.at) || !hasHexDigest(receipt.backupSha256)) return;

  const binding = body(database.prepare('SELECT body FROM product_bindings WHERE id = ?').get(plan.bindingId));
  const journal = body(database.prepare('SELECT body FROM mockupify_writer_journal WHERE correlation_id = ?').get(target.correlationId));
  const history = database.prepare('SELECT body FROM mockupify_writer_events WHERE correlation_id = ? ORDER BY sequence')
    .all(target.correlationId).map(body);
  const durableHashes = {
    dispatch: settlementDigest({ id, planId, approvalSequence, claimedAt }),
    skuJournal: settlementDigest({ plan, approvals, events: original }),
    binding: settlementDigest(binding), exportJournal: settlementDigest(journal), exportHistory: settlementDigest(history),
  };
  // The exact pinned Shopify snapshot digest came from the reviewed readback
  // of 140 final SKU strings and IDs. The earlier journal readback was base SKUs.
  if (!isDeepStrictEqual(durableHashes, receipt.durableHashes) ||
      settlementDigest({ target, durableHashes, shopifyDigest: receipt.shopifyDigest }) !== receipt.evidenceDigest) return;
  return { evidenceDigest: receipt.evidenceDigest, shopifyDigest: receipt.shopifyDigest, durableHashes };
}

export function verifiedLegacySettlement(worker, artworkWorker, target = legacyDispatch, pin = legacyEvidence) {
  if (!worker || !artworkWorker || worker === artworkWorker) return false;
  try {
    const main = collect(worker, target, pin);
    return !!main && isDeepStrictEqual(main, collect(artworkWorker, target, pin));
  } catch (error) {
    if (error instanceof TypeError || error instanceof SyntaxError || error?.code === 'ERR_SQLITE_ERROR') return false;
    throw error;
  }
}
