import { lifecycleShadow } from './maintenance-lifecycle.js';
import { descriptionShadow } from './product-description.js';
import { object, onlyKeys, requiredText } from './config.js';
import { WorkerError } from './model.js';
import { shopifyGid } from './shopify-readonly.js';

const policyVersion = 'tees4-usd-v3';
const sizePrices = [
  ['S105', '3X-Large', '23.99'],
  ['S105', '2X-Large', '21.99'],
  ['202ls', '4X-Large', '27.99'],
  ['202ls', ['2X-Large', '3X-Large'], '24.99'],
  ['320', '5X-Large', '45.99'],
  ['320', '4X-Large', '41.99'],
  ['320', '3X-Large', '39.99'],
  ['320', '2X-Large', '38.99'],
  ['213', '3X-Large', '23.99'],
  ['213', '2X-Large', '21.99'],
  ['202', '5X-Large', '27.99'],
  ['202', '4X-Large', '26.99'],
  ['202', '3X-Large', '23.99'],
  ['202', '2X-Large', '21.99'],
] as const;

const orderedSizes = [
  ['XS', 'X-Small'], ['S', 'Small'], ['M', 'Medium'], ['L', 'Large'], ['XL', 'X-Large'],
  ['2XL', '2X-Large'], ['3XL', '3X-Large'], ['4XL', '4X-Large'], ['5XL', '5X-Large'],
];
const sizeRanks = new Map(orderedSizes.flatMap((labels, rank) => labels.map(label => [label, rank] as const)));

function invalidSnapshot(): never {
  throw new WorkerError('INVALID_MAINTENANCE_SNAPSHOT', 'Supply a complete, identity-bound USD product snapshot with unique variants and an exact size option name.');
}

function cents(value: unknown): bigint {
  if (typeof value !== 'string' || value !== value.trim() || !/^(0|[1-9]\d*)(?:\.\d{1,2})?$/.test(value)) {
    throw new WorkerError('INVALID_MAINTENANCE_PRICE', 'Expected a nonnegative USD decimal with at most two fractional digits.');
  }
  const [dollars, fraction = ''] = value.split('.');
  return BigInt(dollars!) * 100n + BigInt(fraction.padEnd(2, '0'));
}

function money(value: bigint): string {
  return `${value / 100n}.${String(value % 100n).padStart(2, '0')}`;
}

export function maintenanceCompareAt(actualPrice: string): string {
  // Keep 120% exact until rounding to the nearest nonnegative .99. Midpoint ties round up.
  const dollars = (cents(actualPrice) * 6n + 255n) / 500n;
  return money((dollars === 0n ? 1n : dollars) * 100n - 1n);
}

function readVariants(input: unknown, sizeOptionName: string) {
  if (!Array.isArray(input) || input.length === 0) return invalidSnapshot();
  const seen = new Set<string>();
  return input.map(raw => {
    const variant = object(raw, 'Maintenance variant');
    onlyKeys(variant, ['id', 'sku', 'price', 'approvedBasePrice', 'compareAtPrice', 'selectedOptions'], 'Maintenance variant');
    const id = shopifyGid(variant.id, 'ProductVariant');
    if (seen.has(id) || (variant.sku !== null && typeof variant.sku !== 'string')) return invalidSnapshot();
    seen.add(id);
    if (!Array.isArray(variant.selectedOptions)) return invalidSnapshot();
    const names = new Set<string>();
    const selectedOptions = variant.selectedOptions.map(rawOption => {
      const option = object(rawOption, 'Variant selected option');
      onlyKeys(option, ['name', 'value'], 'Variant selected option');
      const name = requiredText(option.name, 'Option name');
      if (names.has(name)) return invalidSnapshot();
      names.add(name);
      if (typeof option.value !== 'string' || !option.value.isWellFormed()) return invalidSnapshot();
      return { name, value: option.value };
    });
    const size = selectedOptions.find(option => option.name === sizeOptionName)?.value;
    const price = money(cents(variant.price));
    const compareAtPrice = variant.compareAtPrice === null ? null : money(cents(variant.compareAtPrice));
    const approvedBasePrice = variant.approvedBasePrice === undefined ? null : money(cents(variant.approvedBasePrice));
    return { id, approvedBasePrice, sku: variant.sku, selectedOptions, size, price, compareAtPrice };
  });
}

export function shadowProductMaintenance(input: unknown) {
  const snapshot = object(input, 'Maintenance snapshot');
  onlyKeys(snapshot, ['shopId', 'productId', 'garment', 'currency', 'sizeOptionName', 'spangle', 'variants', 'description', 'lifecycle'], 'Maintenance snapshot');
  const shopId = shopifyGid(snapshot.shopId, 'Shop');
  const productId = shopifyGid(snapshot.productId, 'Product');
  const garment = requiredText(snapshot.garment, 'Verified garment');
  const sizeOptionName = requiredText(snapshot.sizeOptionName, 'Exact size option name');
  if (snapshot.currency !== 'USD' || typeof snapshot.spangle !== 'boolean') return invalidSnapshot();

  const variants = readVariants(snapshot.variants, sizeOptionName);
  const familyRules = sizePrices.filter(([family]) => family === garment);
  const shadow = variants.map(({ price, compareAtPrice, size, ...identity }) => {
    // All predicates apply to the same variant. A single Size value cannot satisfy both.
    const rule = familyRules.find(([, selector]) => typeof selector === 'string'
      ? selector === size : selector.every(value => value === size));
    // The historical receipt says "Variant matching all of". Siblings never combine.
    // Both labels on different option axes of one variant require manual reconciliation.
    const ambiguous = familyRules.some(([, selector]) => typeof selector !== 'string'
      && selector.every(label => identity.selectedOptions.some(option => option.value === label)));
    const basis = rule?.[2] ?? identity.approvedBasePrice;
    const hold = ambiguous ? 'SIZE_CONJUNCTION_UNVERIFIED' :
      snapshot.spangle && basis === null ? 'APPROVED_BASE_REQUIRED' : null;
    // Only the immutable rule or approved base may receive the surcharge.
    const finalPrice = hold ? null : snapshot.spangle && basis !== null
      ? money(cents(basis) + 300n) : rule?.[2] ?? price;
    const expected = finalPrice === null ? null : { price: finalPrice, compareAtPrice: maintenanceCompareAt(finalPrice) };
    return {
      ...identity, size: size ?? null, hold,
      current: { price, compareAtPrice },
      basis, expected,
      matched: expected !== null && price === expected.price && compareAtPrice === expected.compareAtPrice,
    };
  });
  // Keep the input order on equal ranks, including for unrecognized or missing size values.
  const rank = (size: string | null) => sizeRanks.get(size ?? '') ?? orderedSizes.length;
  const sort = shadow.toSorted((a, b) => rank(a.size) - rank(b.size)).map(v => v.id);
  return { mode: 'shadow-only', policyVersion, shopId, productId, garment, spangle: snapshot.spangle, variants: shadow,
    orderMatched: sort.every((id, index) => id === shadow[index]!.id),
    ...(snapshot.description === undefined ? {} : { description: descriptionShadow(snapshot.description, garment, shopId, productId) }),
    ...(snapshot.lifecycle === undefined ? {} : { lifecycle: lifecycleShadow(snapshot.lifecycle, shopId, productId) }),
    currentOrder: shadow.map(v => v.id), expectedOrder: sort };
}
