import { verifiedFragment } from './product-description.js';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { readJson, object } from './config.js';
import { WorkerError } from './model.js';
import { scopedWriterAuthorization, hasMaintenanceScopes, shopifyGid, shopifyReadConfig } from './shopify-readonly.js';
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
  const authorize = scopedWriterAuthorization(config, installation, fetcher, clock);
  async function send(body: object, context?: import('./shopify-readonly.js').ShopifyReadContext) {
    guard();
    const grant = await authorize(context);
    if (!hasMaintenanceScopes(grant.scopes) || grant.expiresAt <= clock() + mutationTimeoutMs) hold();
    guard();
    guardUnattendedRequest();
    assertSkuWindow(clock());
    const response = await fetcher(`https://${config.domain}/admin/api/${config.version}/graphql.json`, {
      method: 'POST', redirect: 'error', signal: context?.signal ?? AbortSignal.timeout(mutationTimeoutMs),
      headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': grant.token },
      body: JSON.stringify(body),
    });
    if (!response.ok || response.headers.get('X-Shopify-API-Version') !== config.version) hold();
    const result = object(await response.json(), 'Shopify result');
    if (result.errors !== undefined) hold();
    return object(result.data, 'Shopify data');
  }
  return {
    async readTogether(gid: string, readProduct: () => Promise<ProductRead>,
      context?: import('./shopify-readonly.js').ShopifyReadContext) {
      const id = shopifyGid(gid, 'Product');
      guard();
      // Drain both read-only requests before returning or releasing the fence.
      const [product, data] = await Promise.allSettled([Promise.resolve().then(readProduct),
        send({ query: readQuery, variables: { id } }, context)]);
      if (product.status === 'rejected') throw product.reason;
      if (data.status === 'rejected') throw data.reason;
      guard();
      if (product.value.id !== id) return hold();
      return maintenanceReadback(data.value, product.value, installation);
    },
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
import type { ExportGroup, GroupChild } from './mockupify-export-group-journal.js';

type PendingGroup = { group: ExportGroup; children: readonly GroupChild[] };

// A new time-bounded grant can finish only this already acknowledged export.
// The original grant proves provenance only. It never authorizes a new call.
function verifyContinuation(grant: Record<string, unknown>, pending: PendingGroup | undefined) {
  if (grant.recoverExport === undefined) return;
  if (grant.recoverExport !== 20307 || !pending || typeof grant.originalFile !== 'string' ||
      typeof grant.startsAt !== 'number' || typeof grant.endsAt !== 'number' ||
      grant.startsAt <= 1798740670914 || grant.endsAt - grant.startsAt > 7200000) hold();
  const original = object(readJson(grant.originalFile, 'Prior trial'), 'Prior trial');
  const { group, children } = pending;
  const claim = group.claims.start_export;
  if (mockupifyDigest(original) !== 'a0828aa1471fc4eefa6ce02a1f6fc38cc255ab0193ca130ab4833098b558029e' ||
      original.installation !== grant.installation || original.fragments !== grant.fragments ||
      group.id !== '3bb5f574d34d0997da71d29b67a83d8aff50536c61499978592425b4885b39e8' ||
      group.batchId !== 6269 || group.designId !== 70583 || group.exportId !== 20307 ||
      !group.terminal || children.length !== 2 || claim?.state !== 'acknowledged' ||
      mockupifyDigest(claim) !== '5a352244893d222815ac60203c3199ae38824cbd19b86a20e33120f90c1b466e' ||
      typeof original.startsAt !== 'number' || typeof original.endsAt !== 'number' ||
      claim.claimedAt < original.startsAt || claim.claimedAt >= original.endsAt) hold();
  for (const [template, sku, product] of [[10680,'3829642962-235','10581247033635'],
    [10682,'3829642962-320Y','10581247099171']] as const) {
    const child = children.find(c => c.templateId === template);
    if (!child || child.groupId !== group.id || child.journal.plan.source.productSku !== sku ||
        child.journal.shopifyProductGid !== 'gid://shopify/Product/' + product ||
        !child.journal.exportTerminal || child.journal.exportId !== 20307 ||
        child.journal.batchId !== 6269 || child.journal.designId !== 70583) hold();
    if (template === 10680) {
      const checkpoint = child.maintenance;
      if (!checkpoint) hold();
      // Only the fourth receipt can gain verifiedAt during reconciliation.
      const prefix = checkpoint.receipts.slice(0, 4).map((r, i) => i === 3 ?
        { step: r.step, claimedAt: r.claimedAt, digest: r.digest } : r);
      if (mockupifyDigest({ ...checkpoint, receipts: prefix }) !==
          'dc063f56b4ce78841798fc606af8b5269ab403e52562af7b199482272bd428cf') hold();
    }
  }
  return claim.claimedAt;
}

// Template 10682 emits lowercase 320y. Keep the SKU, policy and live tags unchanged.
export function verifiedMaintenanceFamily(sku: string, tags: readonly string[], template: number, reviewed: readonly string[]) {
  const garment = maintenanceGarment(sku);
  const families = ['S105', '320Y', '320', '202ls', '235', '202', '213'];
  const familyTags = (values: readonly string[]) =>
    values.filter(t => families.some(f => f.toLowerCase() === t.toLowerCase()));
  const actual = familyTags(tags);
  if (!families.includes(garment) || actual.length !== 1) hold();
  if (actual[0] !== garment && !(garment === '320Y' && template === 10682 &&
      actual[0] === '320y' && isDeepStrictEqual(familyTags(reviewed), ['320y']))) hold();
  return garment;
}

export function maintenanceCutover(env: NodeJS.ProcessEnv, installation: string, clock: () => number, pending?: PendingGroup) {
  const path = env.TEES4_NATIVE_CUTOVER_FILE;
  const pin = env.TEES4_NATIVE_CUTOVER_SHA256;
  if (!path && !pin) return undefined;
  if (!path || !pin || !/^[a-f0-9]{64}$/.test(pin)) return hold();
  let completionOnly = false;
  function verify(claimedAt?: number) {
    const grant = object(readJson(path!, 'Native cutover'), 'Native cutover');
    const now = clock();
    const continuation = verifyContinuation(grant, pending);
    if (mockupifyDigest(grant) !== pin || grant.shopId !== workerShop || grant.installation !== installation ||
        grant.version !== 1 || grant.owner !== 'TEES4' || grant.hextomPaused !== true ||
        grant.outstandingJobs !== 0 || !isDeepStrictEqual(grant.destinations, destinations) ||
        typeof grant.approval !== 'string' || !grant.approval.trim() ||
        typeof grant.startsAt !== 'number' || typeof grant.endsAt !== 'number' ||
        (claimedAt !== undefined && (!Number.isSafeInteger(claimedAt) || claimedAt > now ||
          (continuation === undefined ? claimedAt < grant.startsAt : claimedAt !== continuation))) ||
        now < grant.startsAt || now + mutationTimeoutMs >= grant.endsAt ||
        typeof grant.fragments !== 'string' || !grant.fragments) hold();
    completionOnly = continuation !== undefined;
    return grant.fragments;
  }
  verify();
  return {
    completionOnly,
    verify,
    requireNewExport(claimedAt: number) { verify(claimedAt); },
    policy(initial: MaintenanceRead, productSku: string, template: number, reviewed: readonly string[]) {
      const directory = verify();
      const garment = verifiedMaintenanceFamily(productSku, initial.tags, template, reviewed);
      if (initial.tags.some(t => ['master', 'tees4-hextom-legacy-v1'].includes(t.toLowerCase()) ||
            (t.toLowerCase() === 'spangle' && t !== 'spangle'))) hold();
      const evidence = readJson(join(directory, 'description-' + garment + '.json'), 'Garment HTML');
      return { garment, spangle: initial.tags.includes('spangle'), destinations: [...destinations],
        ...verifiedFragment(garment, evidence, initial.descriptionHtml ?? '') };
    },
  };
}
