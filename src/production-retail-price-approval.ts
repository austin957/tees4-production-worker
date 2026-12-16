import { object, onlyKeys, readJson, requiredText } from './config.js';
import { WorkerError } from './model.js';

const expectedPrices = new Map([
  ['7216454957-202LS', '21.99'], ['2874528761-235', '17.99'],
  ['2874528761-320Y', '29.99'], ['7216454957-320', '33.99'],
]);
const approvedEvidence = 'Owner explicitly approved Adult Long Sleeve $21.99, Youth T-Shirt $17.99, Youth Sweatshirt $29.99 and Adult Sweatshirt $33.99 on December 8, 2026. No product export permission.';

export function parsePilotRetailApproval(input: unknown): ReadonlyMap<string, string> {
  const data = object(input, 'Pilot retail approval');
  onlyKeys(data, ['schemaVersion', 'approval', 'prices'], 'Pilot retail approval');
  const approval = object(data.approval, 'Pilot retail approval provenance');
  onlyKeys(approval, ['source', 'scope', 'evidence'], 'Pilot retail approval provenance');
  if (data.schemaVersion !== 1 || approval.source !== 'owner_chat_2026-12-08' ||
      approval.scope !== 'exact_four_product_skus_only' || approval.evidence !== approvedEvidence ||
      !Array.isArray(data.prices) || data.prices.length !== expectedPrices.size) {
    throw new WorkerError('RETAIL_APPROVAL_SCOPE', 'Retail approval must match the exact four owner-approved pilot assignments.');
  }
  const prices = new Map<string, string>();
  for (const entry of data.prices) {
    const item = object(entry, 'Approved retail price');
    onlyKeys(item, ['productSku', 'price'], 'Approved retail price');
    const sku = requiredText(item.productSku, 'Approved Product SKU');
    const price = requiredText(item.price, 'Approved retail price');
    if (expectedPrices.get(sku) !== price || prices.has(sku)) {
      throw new WorkerError('RETAIL_APPROVAL_MISMATCH', 'Product SKU, approved price, or duplicate retail approval differs from owner consent.');
    }
    prices.set(sku, price);
  }
  return prices;
}

export function readPilotRetailApproval(path = 'config/production-retail-approved-2026-12-08.json') {
  return parsePilotRetailApproval(readJson(path, 'four owner-approved retail prices'));
}

export function verifyCatalogRetailPrices(productSku: string, colors: readonly { catalogPrice: string }[],
  approval: ReadonlyMap<string, string>) {
  const expected = approval.get(productSku);
  if (!expected) return { status: 'NO_RETAIL_APPROVAL' as const, expected: null };
  if (!colors.length || colors.some(color => color.catalogPrice !== expected)) {
    return { status: 'RETAIL_CATALOG_PRICE_MISMATCH' as const, expected };
  }
  return { status: 'RETAIL_VERIFIED' as const, expected };
}
