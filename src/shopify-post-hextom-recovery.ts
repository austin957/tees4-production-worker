import { isDeepStrictEqual } from 'node:util';
import type { MasterInputSkuRow } from './google-sheets.js';
import { mockupifyPilot } from './mockupify-pilot.js';
import { mockupifyDigest, mockupifyInitialSku } from './mockupify-writer-model.js';
import { WorkerError } from './model.js';
import { skuWriteDeferredUntil } from './production-schedule.js';
import { masterInput } from './sheets.js';
import { adjustTag, readStableShopifyProduct, shopifyGid } from './shopify-readonly.js';
import type { ProductRead, ShopifyReadonlyClient } from './shopify-readonly.js';
import { findMasterInputSkuRow } from './shopify-reconciliation.js';
import type { Store } from './store.js';

const pilot = {
  bindingId: '3e66387c-df11-4d88-ba05-cd498def29cb',
  productId: 'gid://shopify/Product/10467506880803',
  designId: 70253,
  ...mockupifyPilot,
};
const operation = 'post_hextom_sku_recovery';
const colors = pilot.colors.map(color => color.name);
const sizes = pilot.sizes;

function variantMatrix(product: ProductRead) {
  const [color, size] = [...product.options].sort((a, b) => a.position - b.position);
  if (product.options.length !== 2 || color?.position !== 1 || color.name !== 'Color' ||
    size?.position !== 2 || size.name !== 'Size' || !color.id || !size.id || color.id === size.id ||
    !isDeepStrictEqual([...color.values].sort(), [...colors].sort()) ||
    !isDeepStrictEqual([...size.values].sort(), [...sizes].sort())) {
    throw new WorkerError('SKU_RECOVERY_OPTIONS', 'The product must have the exact pilot Color and Size options at positions 1 and 2.');
  }
  if (product.variants.length !== pilot.variantCount) {
    throw new WorkerError('SKU_RECOVERY_VARIANTS', 'All 14 pilot variants are required.');
  }

  const pairs = new Set(colors.flatMap(color => sizes.map(size => JSON.stringify([color, size]))));
  const ids = new Set<string>();
  const variants = product.variants.map(variant => {
    const variantId = shopifyGid(variant.id, 'ProductVariant');
    const color = variant.selectedOptions.find(option => option.name === 'Color')?.value;
    const size = variant.selectedOptions.find(option => option.name === 'Size')?.value;
    if (variant.selectedOptions.length !== 2 || color === undefined || size === undefined ||
      !pairs.delete(JSON.stringify([color, size])) || ids.has(variantId)) {
      throw new WorkerError('SKU_RECOVERY_VARIANTS', 'The product has duplicate or unexpected variant GIDs or Color and Size pairs.');
    }
    ids.add(variantId);
    return { variantId, color, size, currentSku: variant.sku };
  });
  return variants.sort((a, b) => a.variantId < b.variantId ? -1 : a.variantId > b.variantId ? 1 : 0);
}

export async function planPostHextomSkuRecovery(
  store: Pick<Store, 'getProductBinding'>, bindingId: string,
  shopify: Pick<ShopifyReadonlyClient, 'verifyShop' | 'product'>,
  readMasterInput: () => Promise<MasterInputSkuRow[]>, clock = Date.now,
) {
  return (await capturePostHextomSkuRecovery(store, bindingId, shopify, readMasterInput, clock)).report;
}

export async function capturePostHextomSkuRecovery(
  store: Pick<Store, 'getProductBinding'>, bindingId: string,
  shopify: Pick<ShopifyReadonlyClient, 'verifyShop' | 'product'>,
  readMasterInput: () => Promise<MasterInputSkuRow[]>, clock = Date.now,
) {
  if (bindingId !== pilot.bindingId) {
    throw new WorkerError('SKU_RECOVERY_BINDING_MISMATCH', 'Recovery planning is restricted to the approved Bold Arrow Emblem pilot binding.');
  }
  const binding = store.getProductBinding(bindingId);
  const { confirmation, shopId, productId, spreadsheetId, rowNumber, artworkSku, productSku } = binding;
  if (binding.status !== 'approved' || !confirmation || typeof confirmation.by !== 'string' || !confirmation.by.trim() ||
    typeof confirmation.source !== 'string' || !confirmation.source.trim() ||
    !Number.isSafeInteger(confirmation.at) || confirmation.at <= 0) {
    throw new WorkerError('SKU_RECOVERY_BINDING_REQUIRED', 'Recovery requires a binding with recorded owner approval.');
  }
  if (binding.id !== bindingId || shopId !== pilot.shopId || productId !== pilot.productId ||
    spreadsheetId !== masterInput.spreadsheetId || rowNumber !== pilot.row ||
    artworkSku !== pilot.artworkSku || productSku !== pilot.productSku || binding.shopifySnapshot?.id !== productId) {
    throw new WorkerError('SKU_RECOVERY_BINDING_MISMATCH', 'The binding must match the exact pilot shop, product, physical row and both source SKUs.');
  }

  const approvedVariants = variantMatrix(binding.shopifySnapshot);
  const checkSource = async () => {
    const rows = await readMasterInput();
    const finding = findMasterInputSkuRow({ kind: 'live', rows }, binding, rowNumber);
    if (finding.status !== 'MATCHED' || rows.filter(row => row.rowNumber === rowNumber).length !== 1) {
      throw new WorkerError('SKU_RECOVERY_SOURCE_MISMATCH', 'Master Input must contain a unique live Product SKU and its matching Artwork SKU on the bound physical row.');
    }
    return finding;
  };
  const checkShop = async () => {
    const shop = await shopify.verifyShop();
    if (shop.id !== shopId || shop.domain !== pilot.shopDomain) {
      throw new WorkerError('SHOPIFY_SHOP_MISMATCH', 'Shopify authenticated a different shop GID or domain.');
    }
  };
  const source = await checkSource();
  await checkShop();
  const product = await readStableShopifyProduct(shopify, productId);
  if (!product) throw new WorkerError('SHOPIFY_PRODUCT_CHANGED', 'Shopify changed between the two complete product reads.');
  if (product.id !== productId) throw new WorkerError('SHOPIFY_PRODUCT_MISMATCH', 'Shopify returned a different product GID.');
  if (product.status !== 'ACTIVE' || product.tags.includes(adjustTag)) {
    throw new WorkerError('SKU_RECOVERY_STAGE_MISMATCH', 'Recovery planning requires the Active pilot product with the lowercase adjust tag absent.');
  }

  const observedVariants = variantMatrix(product);
  const identities = (variants: typeof approvedVariants) => variants.map(({ variantId, color, size }) => [variantId, color, size]);
  if (!isDeepStrictEqual(identities(approvedVariants), identities(observedVariants))) {
    throw new WorkerError('SKU_RECOVERY_VARIANTS', 'The live variant GIDs and their Color and Size pairs must match the approved binding.');
  }
  const variants = observedVariants.map(({ variantId, color, size, currentSku }) => {
    const repeatedSuffixSku = mockupifyInitialSku(pilot.designId, color, size) + `-${color}-${size}`;
    if (currentSku !== repeatedSuffixSku) {
      throw new WorkerError('SKU_RECOVERY_UNEXPECTED_SKU', `Variant ${variantId} differs from the exact pilot repeated Color and Size pattern.`);
    }
    return { variantId, color, size, currentSku, expectedFinalSku: `${productSku}-${color}-${size}` };
  });

  await checkShop();
  if (!isDeepStrictEqual(source, await checkSource())) {
    throw new WorkerError('SKU_RECOVERY_SOURCE_CHANGED', 'Relevant Master Input rows changed during recovery planning.');
  }
  if (!isDeepStrictEqual(binding, store.getProductBinding(bindingId))) {
    throw new WorkerError('SKU_RECOVERY_BINDING_CHANGED', 'The approved binding changed during recovery planning.');
  }

  // Stable across plan revisions so future dispatch claims cannot be bypassed by regenerating a plan.
  const operationId = `${operation}:v1:${mockupifyDigest([shopId, productId, bindingId])}`;
  const plan = {
    version: 1, operation, operationId, bindingId, shopId, shopDomain: pilot.shopDomain, productId,
    spreadsheetId, rowNumber, artworkSku, productSku, observedUpdatedAt: product.updatedAt,
    bindingDigest: mockupifyDigest(binding), sourceDigest: mockupifyDigest(source), variantCount: variants.length, variants,
  };
  const until = skuWriteDeferredUntil(clock());
  return {
    snapshot: product,
    report: {
      mode: 'read_only', executionAuthorized: false,
      futureWritesProtectedUntil: until === undefined ? null : new Date(until).toISOString(),
      plan: { ...plan, digest: mockupifyDigest(plan) },
    },
  };
}

export type PostHextomRecoveryPlan = Awaited<ReturnType<typeof planPostHextomSkuRecovery>>['plan'];
