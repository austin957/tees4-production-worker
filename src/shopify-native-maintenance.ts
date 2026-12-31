import { verifiedFragment } from './product-description.js';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { readJson, object } from './config.js';
import { WorkerError } from './model.js';
import { authorizeShopifySkuWriter, hasMaintenanceScopes, shopifyGid, shopifyReadConfig } from './shopify-readonly.js';
import type { ProductRead } from './shopify-readonly.js';
import { assertSkuWindow, guardUnattendedRequest } from './production-schedule.js';
import { mockupifyDigest } from './mockupify-writer-model.js';
import { mutationTimeoutMs } from './shopify-sku-write-adapter.js';
import { maintenanceGarment, type MaintenanceRead } from './group-maintenance.js';

export const workerShop = 'gid://shopify/Shop/76973965603';
const channels = [
  ['160930332963', 'Online Store'], ['160930431267', 'Facebook & Instagram'],
  ['160930562339', 'Google & YouTube'], ['160930693411', 'Inbox'],
  ['161723908387', 'Shop'], ['294017925411', 'Faire: Sell Wholesale'],
  ['294693929251', 'Amazon Channel - CED'],
] as const;
const publications = channels.map(([id, name]) => ({ id: 'gid://shopify/Publication/' + id, name }));
export const destinations = Object.freeze(publications.slice(0, 6).map(p => p.id));

const readQuery = `query MaintenanceRead($id: ID!) {
  shop { id currencyCode }
  currentAppInstallation { id accessScopes { handle } }
  publications(first: 100) { nodes { id name } pageInfo { hasNextPage } }
  product(id: $id) {
    id updatedAt publishedAt
    resourcePublicationsV2(first: 100, onlyPublished: false) {
      nodes { publication { id } isPublished } pageInfo { hasNextPage }
    }
    variants(first: 250) { nodes { id price compareAtPrice position sku } pageInfo { hasNextPage } }
  }
}`;
const mutations = {
  description: `mutation NativeDescription($product: ProductUpdateInput!) {
    productUpdate(product: $product) { product { id } userErrors { field message } }
  }`,
  prices: `mutation NativePrices($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
    productVariantsBulkUpdate(productId: $productId, variants: $variants, allowPartialUpdates: false) {
      product { id } userErrors { field message }
    }
  }`,
  order: `mutation NativeOrder($productId: ID!, $positions: [ProductVariantPositionInput!]!) {
    productVariantsBulkReorder(productId: $productId, positions: $positions) { product { id } userErrors { field message } }
  }`,
  publication: `mutation NativePublication($id: ID!, $input: [PublicationInput!]!) {
    publishablePublish(id: $id, input: $input) { publishable { ... on Product { id } } userErrors { field message } }
  }`,
} as const;
type Operation = keyof typeof mutations;
function hold(): never {
  throw new WorkerError('NATIVE_MAINTENANCE_HOLD', 'Require current exclusive ownership, exact grants and complete Shopify readback.');
}

export function nativeRequest(step: Operation, target: MaintenanceRead) {
  const productId = shopifyGid(target.id, 'Product');
  if (!target.variants.length || target.variants.length > 250 ||
      new Set(target.variants.map(v => v.id)).size !== target.variants.length) hold();
  const query = mutations[step];
  switch (step) {
    case 'publication':
      if (!isDeepStrictEqual(target.publicationIds, destinations) || target.status !== 'ACTIVE' ||
          !target.tags.includes('adjust')) hold();
      return { query, variables: { id: productId, input: destinations.map(publicationId => ({ publicationId })) } };
    case 'description':
      if (!target.descriptionHtml?.trim()) hold();
      return { query, variables: { product: { id: productId, descriptionHtml: target.descriptionHtml } } };
    case 'prices':
      return { query, variables: { productId, variants: target.variants.map(v => {
        if (!v.price || !('compareAtPrice' in v) || typeof v.compareAtPrice !== 'string') hold();
        return { id: shopifyGid(v.id, 'ProductVariant'), price: v.price, compareAtPrice: v.compareAtPrice };
      }) } };
    case 'order':
      return { query, variables: { productId, positions: target.variants.map((v, i) =>
        ({ id: shopifyGid(v.id, 'ProductVariant'), position: i + 1 })) } };
  }
}

function nodes(value: unknown) {
  const connection = object(value, 'Connection');
  if (object(connection.pageInfo, 'Page').hasNextPage !== false || !Array.isArray(connection.nodes)) hold();
  return connection.nodes.map(n => object(n, 'Node'));
}

export function maintenanceReadback(data: Record<string, unknown>, product: ProductRead, installation: string): MaintenanceRead {
  const shop = object(data.shop, 'Shop');
  const app = object(data.currentAppInstallation, 'Installation');
  const row = object(data.product, 'Product');
  const connected = nodes(data.publications);
  if (shop.id !== workerShop || shop.currencyCode !== 'USD' || app.id !== installation ||
      !Array.isArray(app.accessScopes) || !hasMaintenanceScopes(app.accessScopes.map(s => s.handle)) ||
      row.id !== product.id || row.updatedAt !== product.updatedAt || row.publishedAt !== product.publishedAt ||
      publications.some(p => connected.filter(c => c.id === p.id && c.name === p.name).length !== 1)) hold();
  const ids = nodes(row.resourcePublicationsV2).map(n => {
    const id = object(n.publication, 'Publication').id;
    if (typeof id !== 'string' || !destinations.includes(id) || n.isPublished !== true) hold();
    return id;
  });
  if (new Set(ids).size !== ids.length || Boolean(ids.length) !== product.hasSalesChannelPublication ||
      Boolean(ids.length) !== Boolean(product.publishedAt)) hold();
  const details = nodes(row.variants);
  if (details.length !== product.variants.length) hold();
  const variants = product.variants.map((v, i) => {
    const d = details[i]!;
    if (d.id !== v.id || d.position !== i + 1 || d.sku !== v.sku || d.price !== v.price ||
        !(d.compareAtPrice === null || typeof d.compareAtPrice === 'string')) hold();
    return { ...v, compareAtPrice: d.compareAtPrice };
  });
  return { ...product, variants, publicationIds: destinations.filter(id => ids.includes(id)) };
}

export function nativeShopify(env: NodeJS.ProcessEnv, installation: string, guard: () => void,
  clock: () => number, fetcher = fetch) {
  const config = shopifyReadConfig(env);
  if (config.shopId !== workerShop || config.domain !== '64c645.myshopify.com' ||
      env.TEES4_SHOPIFY_SKU_WRITE_ALLOW_SINGLE_APP !== 'true' ||
      config.clientId !== env.TEES4_SHOPIFY_SKU_WRITE_CLIENT_ID || config.clientSecret !== env.TEES4_SHOPIFY_SKU_WRITE_CLIENT_SECRET ||
      installation !== env.TEES4_SHOPIFY_SKU_WRITE_INSTALLATION_ID) hold();
  async function send(body: object) {
    guard();
    const grant = await authorizeShopifySkuWriter(config, installation, 'write_products', fetcher, clock);
    if (!hasMaintenanceScopes(grant.scopes) || grant.expiresAt <= clock() + mutationTimeoutMs) hold();
    guard();
    guardUnattendedRequest();
    assertSkuWindow(clock());
    const response = await fetcher(`https://${config.domain}/admin/api/${config.version}/graphql.json`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(mutationTimeoutMs),
      headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': grant.token },
      body: JSON.stringify(body),
    });
    if (!response.ok || response.headers.get('X-Shopify-API-Version') !== config.version) hold();
    const result = object(await response.json(), 'Shopify result');
    if (result.errors !== undefined) hold();
    return object(result.data, 'Shopify data');
  }
  return {
    async read(product: ProductRead) {
      const data = await send({ query: readQuery, variables: { id: shopifyGid(product.id, 'Product') } });
      return maintenanceReadback(data, product, installation);
    },
    async apply(step: Operation, target: MaintenanceRead) {
      const data = await send(nativeRequest(step, target));
      const key = { description: 'productUpdate', prices: 'productVariantsBulkUpdate',
        order: 'productVariantsBulkReorder', publication: 'publishablePublish' }[step];
      const payload = object(data[key], 'Mutation payload');
      if (!Array.isArray(payload.userErrors) || payload.userErrors.length ||
          object(step === 'publication' ? payload.publishable : payload.product, 'Mutation identity').id !== target.id) hold();
    },
  };
}

// The owner-approved cutover record is separate from ordinary SKU and export grants.
// A missing, expired, replaced or nonexclusive grant cannot authorize a dispatch.
export function maintenanceCutover(env: NodeJS.ProcessEnv, installation: string, clock: () => number) {
  const path = env.TEES4_NATIVE_CUTOVER_FILE;
  const pin = env.TEES4_NATIVE_CUTOVER_SHA256;
  if (!path && !pin) return undefined;
  if (!path || !pin || !/^[a-f0-9]{64}$/.test(pin)) return hold();
  function verify(claimedAt?: number) {
    const grant = object(readJson(path!, 'Native cutover'), 'Native cutover');
    const now = clock();
    if (mockupifyDigest(grant) !== pin || grant.shopId !== workerShop || grant.installation !== installation ||
        grant.version !== 1 || grant.owner !== 'TEES4' || grant.hextomPaused !== true ||
        grant.outstandingJobs !== 0 || !isDeepStrictEqual(grant.destinations, destinations) ||
        typeof grant.approval !== 'string' || !grant.approval.trim() ||
        typeof grant.startsAt !== 'number' || typeof grant.endsAt !== 'number' ||
        (claimedAt !== undefined && (!Number.isSafeInteger(claimedAt) || claimedAt < grant.startsAt || claimedAt > now)) ||
        now < grant.startsAt || now + mutationTimeoutMs >= grant.endsAt ||
        typeof grant.fragments !== 'string' || !grant.fragments) hold();
    return grant.fragments;
  }
  verify();
  return {
    verify,
    requireNewExport(claimedAt: number) { verify(claimedAt); },
    policy(initial: MaintenanceRead, productSku: string) {
      const directory = verify();
      const garment = maintenanceGarment(productSku);
      const families = ['S105', '320Y', '320', '202ls', '235', '202', '213'];
      if (!families.includes(garment) || !initial.tags.includes(garment) ||
          initial.tags.filter(t => families.includes(t)).length !== 1 ||
          initial.tags.some(t => ['master', 'tees4-hextom-legacy-v1'].includes(t.toLowerCase()) ||
            (t.toLowerCase() === 'spangle' && t !== 'spangle'))) hold();
      const evidence = readJson(join(directory, 'description-' + garment + '.json'), 'Garment HTML');
      return { garment, spangle: initial.tags.includes('spangle'), destinations: [...destinations],
        ...verifiedFragment(garment, evidence, initial.descriptionHtml ?? '') };
    },
  };
}
