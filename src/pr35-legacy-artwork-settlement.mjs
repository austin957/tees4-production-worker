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

const workerReceipts = [
  {
    target: {
      dispatchId: '48abbddd-6160-42e6-8adc-c2cb7869dd6b',
      planId: '6953c1fad2d74dac777f9bfca59495db08279ab4044f12487d116cd5c12ff518',
      correlationId: 'ced0c5fb5cf84e39f7ac7c0fd503ac12a84c47aafcdbb7f14d377d9a8be6b47a',
      exportId: 20216, sku: '7216454957-320', productGid: 'gid://shopify/Product/10504471642403', count: 18,
    },
    pin: {
      shopId: legacyEvidence.shopId,
      requestDigest: '18cecd91597f32ed9822094ba3c4928e3d5355a4f677bdf1841231a0aa7042a1',
      evidenceDigest: 'b9c244425e277052bad59e4ff35d06566e9e72e5fdda7ef3c59a092435b2b8a4',
      shopifyDigest: 'a5552a5646be1b967e43d20077cdb20e2f8de2abc489e93f2a4ce63d153ea898',
    },
  },
  {
    target: {
      dispatchId: 'f4c69e96-934e-4e4e-a5af-ef199123bb1e',
      planId: '0be6b60eb3b91a617a1d5a5488db945fb01e32bb4e59bc7f3fc27a3188281bd3',
      correlationId: 'ef9c9c4c0562372b853f1f34d3efcc1026899ca0e4c8cd48b9745a7b485b2fc4',
      exportId: 20220, sku: '7941046079-320', productGid: 'gid://shopify/Product/10521617400099', count: 9,
    },
    pin: {
      shopId: legacyEvidence.shopId,
      requestDigest: 'dc34fddbcc9d12001e26c558d105b13f7842f5817f8d5a3956e5674bcae84fe8',
      evidenceDigest: 'd0493088201071e1d44de4695745a76c2a6af82a3b399838a702f5b59c45a446',
      shopifyDigest: '0a59092ab72838fe53036cecff9de8cc27ca3d272f6d7c934a33e9c0797ba7d8',
    },
  },
];
export const legacyDispatchIds = [legacyDispatch.dispatchId, ...workerReceipts.map(({ target }) => target.dispatchId)];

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
  // of every final SKU string and ID. The earlier journal readback was base SKUs.
  if (!isDeepStrictEqual(durableHashes, receipt.durableHashes) ||
      settlementDigest({ target, durableHashes, shopifyDigest: receipt.shopifyDigest }) !== receipt.evidenceDigest) return;
  return { evidenceDigest: receipt.evidenceDigest, shopifyDigest: receipt.shopifyDigest, durableHashes };
}

function readSettlement(database, target, pin) {
  if (!database) return;
  try {
    return collect(database, target, pin);
  } catch (error) {
    if (error instanceof TypeError || error instanceof SyntaxError || error?.code === 'ERR_SQLITE_ERROR') return;
    throw error;
  }
}

export function verifiedLegacySettlement(worker, artworkWorker, target = legacyDispatch, pin = legacyEvidence) {
  if (!worker || !artworkWorker || worker === artworkWorker) return false;
  const main = readSettlement(worker, target, pin);
  return !!main && isDeepStrictEqual(main, readSettlement(artworkWorker, target, pin));
}

export function verifiedWorkerLegacyDispatches(worker, receipts = workerReceipts) {
  return receipts.filter(({ target, pin }) => !!readSettlement(worker, target, pin)).map(({ target }) => target.dispatchId);
}

export function verifiedHistoricalSheetHolds(worker, settledDispatches) {
  const matched = [legacyDispatch, ...workerReceipts.map(({ target }) => target)]
    .filter(target => settledDispatches.includes(target.dispatchId));
  // This protected original pilot has no Shopify dispatch. Its acknowledged
  // export and original Shopify binding are preserved in both pinned records.
  const protectedPilot = {
    correlationId: '6b7ffdea53cc1985343b375aabac5d5c421911de79c06f45c7159868ed643eea',
    journalHash: '1f63e5bd0713fad62ce4454e56475bd2984918cc911ecea1e6ef8c849f35acf3',
    historyHash: '89a33a7f7b388601ba53abb3b76f11394e08e63cd16f9a06b1c2288e43275a89',
  };
  const pilotRow = worker.prepare('SELECT body FROM mockupify_writer_journal WHERE correlation_id = ?').get(protectedPilot.correlationId);
  if (pilotRow && settlementDigest(body(pilotRow)) === protectedPilot.journalHash &&
      settlementDigest(worker.prepare('SELECT body FROM mockupify_writer_events WHERE correlation_id = ? ORDER BY sequence')
        .all(protectedPilot.correlationId).map(body)) === protectedPilot.historyHash) {
    matched.push(protectedPilot);
  }
  return matched.map(target => target.correlationId);
}
