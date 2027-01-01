import { guardUnattendedRequest } from './production-schedule.js';
import { setTimeout as sleepFor } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { requiredText } from './config.js';
import { WorkerError } from './model.js';

const targetVersion = '2026-10';
const pageSize = 100;
const detailBatchSize = 24;
const detailVariantPageSize = 250;
const continuationSlots = [0, 1, 2, 3] as const;
const requestTimeoutMs = 15_000;
const discoveryLimit = 5;
const maxConnectionPages = 250;
export const adjustTag = 'adjust';
const transientAttemptLimit = 4;
const graphqlAttemptLimit = 8;
const maxDelayMs = 30_000;
const maxGraphqlWaitMs = 90_000;
const productScope = 'read_products';
const publicationScope = 'read_publications';
const productWriteScope = 'write_products';
const publicationWriteScope = 'write_publications';
const allowedReadScopes = new Set([productScope, publicationScope, productWriteScope, publicationWriteScope]);
export function hasMaintenanceScopes(scopes: readonly string[]) {
  return scopes.length === allowedReadScopes.size && [...allowedReadScopes].every(scope => scopes.includes(scope));
}
const exportScopeMessage = 'Use a dedicated Shopify app installation with exactly read_products and read_publications, optionally with write_products or both maintenance write scopes.';

interface ShopifyConnectionConfig {
  domain: string;
  version: string;
  clientId: string;
  clientSecret: string;
}

export interface ShopifyReadConfig extends ShopifyConnectionConfig {
  shopId: string;
  exportPublicationReads?: true;
}

export function shopifyGid(value: unknown, kind: 'Shop' | 'Product' | 'ProductVariant'): string {
  if (typeof value !== 'string' || !new RegExp(`^gid://shopify/${kind}/[1-9][0-9]*$`).test(value)) {
    throw new WorkerError('INVALID_SHOPIFY_ID', `Supply an authoritative Shopify ${kind} GID.`);
  }
  return value;
}

export function shopifyIdentifyConfig(env: NodeJS.ProcessEnv): ShopifyConnectionConfig {
  const domain = requiredText(env.TEES4_SHOPIFY_DOMAIN, 'TEES4_SHOPIFY_DOMAIN');
  const version = env.TEES4_SHOPIFY_API_VERSION ?? targetVersion;
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.myshopify\.com$/.test(domain) || !/^20\d{2}-(01|04|07|10)$/.test(version)) {
    throw new WorkerError('INVALID_SHOPIFY_CONFIG', 'Supply a canonical myshopify.com domain and a quarterly Shopify API version.');
  }
  return {
    domain, version,
    clientId: requiredText(env.TEES4_SHOPIFY_CLIENT_ID, 'TEES4_SHOPIFY_CLIENT_ID'),
    clientSecret: requiredText(env.TEES4_SHOPIFY_CLIENT_SECRET, 'TEES4_SHOPIFY_CLIENT_SECRET'),
  };
}

export function shopifyReadConfig(env: NodeJS.ProcessEnv): ShopifyReadConfig {
  return { ...shopifyIdentifyConfig(env), shopId: shopifyGid(env.TEES4_SHOPIFY_SHOP_ID, 'Shop') };
}

export function shopifyExportReadConfig(env: NodeJS.ProcessEnv): ShopifyReadConfig {
  return { ...shopifyReadConfig(env), exportPublicationReads: true };
}

const shopQuery = `query Tees4ReadIdentity {
  shop { id myshopifyDomain }
  currentAppInstallation { accessScopes { handle } }
}`;

const writeIdentityQuery = `query Tees4SkuWriteIdentity {
  shop { id myshopifyDomain }
  currentAppInstallation { id accessScopes { handle } }
}`;

const productsQuery = `query Tees4ReadProducts($first: Int!, $after: String) {
  products(first: $first, after: $after, sortKey: CREATED_AT, reverse: true) {
    nodes { id title }
    pageInfo { hasNextPage endCursor }
  }
}`;

const catalogQuery = `query Tees4ReadCatalog($first: Int!, $after: String) {
  products(first: $first, after: $after, sortKey: ID) {
    nodes { id updatedAt }
    pageInfo { hasNextPage endCursor }
  }
}`;

const adjustCandidatesQuery = `query Tees4ReadAdjustCandidates($first: Int!, $after: String, $search: String!) {
  products(first: $first, after: $after, query: $search, sortKey: ID) {
    nodes { id title status tags }
    pageInfo { hasNextPage endCursor }
  }
}`;

// One APP publication, including a staged one, is enough to hold the export.
const salesChannelPublications = `resourcePublicationsV2(first: 1, catalogType: APP, onlyPublished: false) {
      nodes { isPublished }
      pageInfo { hasNextPage }
    }`;

const checkPublicationReadQuery = `query Tees4CheckPublicationRead {
  products(first: 1) {
    nodes { ${salesChannelPublications} }
  }
}`;

function productReadFields(exportDetails: boolean, pagination: string) {
  return `id title ${exportDetails ? 'descriptionHtml ' : ''}handle status vendor productType publishedAt tags createdAt updatedAt
    ${exportDetails ? salesChannelPublications : ''}
    options { id name position optionValues { name } }
    variants(first: $first${pagination}) {
      nodes { id sku ${exportDetails ? 'price ' : ''}selectedOptions { name value } }
      pageInfo { hasNextPage endCursor }
    }`;
}

function productReadQuery(exportDetails: boolean) {
  const operation = exportDetails ? 'Tees4ReadExportProduct' : 'Tees4ReadProduct';
  return `query ${operation}($id: ID!, $first: Int!, $after: String) {
  product(id: $id) { ${productReadFields(exportDetails, ', after: $after')} }
}`;
}

const catalogDetailsQuery = `query Tees4ReadProductDetailsBatch($ids: [ID!]!, $first: Int!) {
  nodes(ids: $ids) { ... on Product { ${productReadFields(false, '')} } }
}`;

const catalogContinuationQuery = `query Tees4ReadCatalogContinuations($first: Int!,
  ${continuationSlots.map(slot => `$id${slot}: ID!, $after${slot}: String!, $include${slot}: Boolean!`).join(', ')}) {
  ${continuationSlots.map(slot => `page${slot}: product(id: $id${slot}) @include(if: $include${slot}) {
    ${productReadFields(false, `, after: $after${slot}`)}
  }`).join(' ')}
}`;

const provenanceQuery = `query Tees4ReadProvenance($id: ID!) {
  product(id: $id) {
    id
    createdAt
    tags
    metafields(first: 25) {
      nodes { namespace key }
      pageInfo { hasNextPage }
    }
  }
}`;

const exportMediaQuery = `query Tees4ReadExportMedia($id: ID!) {
  product(id: $id) { id featuredMedia { id mediaContentType status } }
}`;

const finalSkuOwnersQuery = `query Tees4FinalSkuOwners($search: String!, $after: String) {
  productVariants(first: 100, query: $search, after: $after) {
    nodes { id sku product { id } }
    pageInfo { hasNextPage endCursor }
  }
}`;

const changedVariantOwnersQuery = `query Tees4ChangedVariantOwners($search: String!, $after: String) {
  productVariants(first: 100, query: $search, after: $after) {
    nodes { id updatedAt product { id } }
    pageInfo { hasNextPage endCursor }
  }
}`;

const queries = {
  finalSkuOwners: finalSkuOwnersQuery,
  candidateSkuOwners: finalSkuOwnersQuery,
  changedVariantOwners: changedVariantOwnersQuery,
  identity: shopQuery, writeIdentity: writeIdentityQuery, products: productsQuery, adjustCandidates: adjustCandidatesQuery,
  catalog: catalogQuery, catalogDetails: catalogDetailsQuery, catalogContinuations: catalogContinuationQuery, product: productReadQuery(false), exportProduct: productReadQuery(true), provenance: provenanceQuery,
  checkPublicationRead: checkPublicationReadQuery,
  exportMedia: exportMediaQuery,
};

export interface CatalogProduct { id: string; updatedAt: string }
export interface ProductSummary { id: string; title: string }
export interface TaggedProduct extends ProductSummary { status: string; tags: string[] }
export interface ShopIdentity { id: string; domain: string; scopes: string[]; apiVersion: string }
export interface ProductVariantRead {
  id: string | null;
  sku: string | null;
  price?: string;
  selectedOptions: { name: string; value: string }[];
}
export interface ProductRead extends TaggedProduct {
  descriptionHtml?: string;
  hasSalesChannelPublication?: boolean;
  handle: string;
  vendor: string;
  productType: string;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  options: { id: string; name: string; position: number; values: string[] }[];
  variants: ProductVariantRead[];
}

function invalidResponse(): never {
  throw new WorkerError('SHOPIFY_RESPONSE', 'Shopify returned an unexpected response.');
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalidResponse();
  return value as Record<string, unknown>;
}
function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) return invalidResponse();
  return value;
}
function string(value: unknown): string {
  if (typeof value !== 'string') return invalidResponse();
  return value;
}
function nullableString(value: unknown): string | null {
  return value === null ? null : string(value);
}

function hasSalesChannelPublication(product: Record<string, unknown>): boolean {
  const connection = record(product.resourcePublicationsV2);
  const nodes = array(connection.nodes);
  const { hasNextPage } = record(connection.pageInfo);
  if (typeof hasNextPage !== 'boolean' || nodes.length > 1 || (hasNextPage && nodes.length === 0) ||
    nodes.some(node => typeof record(node).isPublished !== 'boolean')) return invalidResponse();
  return nodes.length > 0;
}

function retryAfter(header: string | null, now: number): number {
  if (header === null) return 0;
  if (/^\d+(?:\.\d+)?$/.test(header)) return Math.ceil(Number(header) * 1000);
  const time = Date.parse(header);
  return Number.isFinite(time) ? Math.max(time - now, 0) : 0;
}

function validCost(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

type ShopifyCost = {
  requestedQueryCost?: unknown;
  throttleStatus?: { currentlyAvailable?: unknown; maximumAvailable?: unknown; restoreRate?: unknown };
};

type ShopifyCapacity = { available: number; maximum: number; restoreRate: number; measuredAt: number };

class ShopifyReadPacer {
  private readonly costs = new Map<string, number>();
  private capacity?: ShopifyCapacity;
  private retryAt = 0;

  observe(key: string, body: unknown, now: number) {
    const cost = (body as { extensions?: { cost?: ShopifyCost } } | null)?.extensions?.cost;
    if (validCost(cost?.requestedQueryCost)) this.costs.set(key, cost.requestedQueryCost);
    const limit = cost?.throttleStatus;
    if (validCost(limit?.currentlyAvailable) && validCost(limit.restoreRate)) {
      const maximum = validCost(limit.maximumAvailable) ? limit.maximumAvailable : Infinity;
      this.capacity = { available: Math.min(limit.currentlyAvailable, maximum), maximum, restoreRate: limit.restoreRate, measuredAt: now };
    }
  }

  defer(now: number, delay: number) {
    this.retryAt = Math.max(this.retryAt, now + delay);
  }

  delay(key: string, now: number) {
    const cost = this.costs.get(key);
    const capacity = this.capacity;
    const cooldown = Math.max(0, this.retryAt - now);
    if (cost === undefined || !capacity) return cooldown;
    if (cost > capacity.maximum) return Infinity;
    const deficit = cost - this.availableAt(capacity, now);
    if (deficit <= 0) return cooldown;
    return Math.max(cooldown, Math.ceil(deficit * 1000 / capacity.restoreRate));
  }

  debit(key: string, now: number) {
    const cost = this.costs.get(key);
    if (cost === undefined || !this.capacity) return;
    // Retain a conservative estimate if the next response omits cost data.
    this.capacity.available = Math.max(0, this.availableAt(this.capacity, now) - cost);
    this.capacity.measuredAt = now;
  }

  private availableAt(capacity: ShopifyCapacity, now: number) {
    return Math.min(capacity.maximum, capacity.available + Math.max(0, now - capacity.measuredAt) * capacity.restoreRate / 1000);
  }
}

export type ShopifyReadMetrics = { requests: number; retries: number; throttles: number; waitMs: number };
export type ShopifyReadContext = { signal?: AbortSignal; metrics?: ShopifyReadMetrics; recheckGuard?: () => void };

async function untilAborted<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  let abort!: () => void;
  try {
    const cancellation = new Promise<never>((_, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
    });
    return await Promise.race([cancellation, work()]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

class ShopifyReadTransport {
  private grant?: { value: string; expiresAt: number };
  private readonly pacer = new ShopifyReadPacer();
  private queryTail = Promise.resolve();

  constructor(
    private readonly config: ShopifyConnectionConfig & { exportPublicationReads?: true },
    private readonly fetcher: typeof fetch = fetch,
    private readonly sleep: (milliseconds: number, signal?: AbortSignal) => Promise<void> =
      (ms, signal) => sleepFor(ms, undefined, { signal }),
    private readonly clock: () => number = Date.now,
  ) {}

  private async request(
    url: string, headers: Record<string, string>, body: string, queryKey?: string, { signal, metrics, recheckGuard }: ShopifyReadContext = {},
  ): Promise<Record<string, unknown>> {
    const graphql = queryKey !== undefined;
    const limit = recheckGuard ? 1 : graphql ? graphqlAttemptLimit : transientAttemptLimit;
    let transientFailures = 0;
    let waited = 0;
    let delay = 0;
    let code = 'SHOPIFY_TRANSIENT';
    for (let attempt = 0; attempt < limit; attempt += 1) {
      signal?.throwIfAborted();
      const throttleWait = graphql ? this.pacer.delay(queryKey, this.clock()) : 0;
      const wait = Math.max(delay, throttleWait);
      if (wait > maxDelayMs || (graphql && waited + wait > maxGraphqlWaitMs)) {
        const waitCode = throttleWait > 0 && throttleWait >= delay ? 'SHOPIFY_THROTTLED' : code;
        throw new WorkerError(waitCode, 'Shopify read could not complete within the retry budget.');
      }
      if (wait > 0) {
        if (metrics) metrics.waitMs += wait;
        if (signal) await untilAborted(signal, () => this.sleep(wait, signal));
        else await this.sleep(wait);
        waited += wait;
      }
      guardUnattendedRequest();
      if (graphql) this.pacer.debit(queryKey, this.clock());
      delay = 250 * 2 ** Math.min(attempt, 5);
      code = 'SHOPIFY_TRANSIENT';
      let response: Response | undefined;
      let raw: string | undefined;
      recheckGuard?.();
      const deadline = AbortSignal.timeout(requestTimeoutMs);
      const attemptSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
      if (metrics) {
        metrics.requests += 1;
        if (attempt > 0) metrics.retries += 1;
      }
      try {
        await untilAborted(attemptSignal, async () => {
          response = await this.fetcher(url, { method: 'POST', headers, body, redirect: 'error', signal: attemptSignal });
          if (response.ok || (graphql && response.status === 429)) {
            // Read under the same deadline as the headers.
            const body = await response.text();
            attemptSignal.throwIfAborted();
            raw = body;
          } else {
            void response.body?.cancel().catch(() => undefined);
          }
        });
      } catch {
        signal?.throwIfAborted();
        if (deadline.aborted) code = 'SHOPIFY_REQUEST_TIMEOUT';
        // Fetch errors may contain headers or URLs. Report only stable error codes.
      }
      signal?.throwIfAborted();
      if (response) {
        if (response.status === 401) throw new WorkerError('SHOPIFY_AUTH', 'Shopify rejected the credentials or token.');
        if (response.status === 403) throw new WorkerError('SHOPIFY_PERMISSION', 'Shopify denied access. Verify the installation and read_products permission.');
        if (response.status === 429 || response.status === 408 || response.status >= 500) {
          code = response.status === 429 ? 'SHOPIFY_THROTTLED' : code;
          const headerDelay = retryAfter(response.headers.get('Retry-After'), this.clock());
          delay = Math.max(delay, headerDelay);
          if (graphql && response.status === 429) {
            this.pacer.defer(this.clock(), delay);
            try { this.pacer.observe(queryKey, JSON.parse(raw ?? ''), this.clock()); } catch { /* optional throttle cost */ }
          }
        } else {
          if (!response.ok) throw new WorkerError(
            graphql ? 'SHOPIFY_REQUEST' : 'SHOPIFY_AUTH',
            graphql ? 'Shopify rejected the GraphQL request.' : 'Shopify rejected the client credentials grant.',
          );
          if (raw !== undefined) {
            let data: Record<string, unknown>;
            try { data = record(JSON.parse(raw)); } catch { return invalidResponse(); }
            if (!graphql) return data;
            if (response.headers.get('X-Shopify-API-Version') !== this.config.version) {
              throw new WorkerError('SHOPIFY_VERSION', 'Shopify did not return the configured API version. Verify version support before continuing.');
            }
            this.pacer.observe(queryKey, data, this.clock());
            const errors = data.errors === undefined ? [] : array(data.errors).map(error => record(error));
            if (!errors.length) {
              if (queryKey.startsWith('candidateSkuOwners:') || queryKey.startsWith('changedVariantOwners:')) {
                const search = array(record(data.extensions).search);
                if (search.length !== 1 || search.some(value => {
                  const warnings = record(value).warnings;
                  return warnings !== undefined && array(warnings).length > 0;
                })) throw new WorkerError('SHOPIFY_SKU_SEARCH_WARNING', 'Shopify reported an invalid or incompatible SKU filter.');
              }
              return record(data.data);
            }
            const codes = errors.map(error => (error.extensions as { code?: string } | undefined)?.code);
            if (codes.includes('ACCESS_DENIED')) {
              throw new WorkerError('SHOPIFY_PERMISSION', 'The app cannot read the requested Shopify resource.');
            }
            if (codes.every(value => value === 'THROTTLED' || value === 'INTERNAL_SERVER_ERROR')) {
              if (codes.includes('THROTTLED')) {
                code = 'SHOPIFY_THROTTLED';
                delay = Math.max(delay, retryAfter(response.headers.get('Retry-After'), this.clock()));
                this.pacer.defer(this.clock(), delay);
              }
            } else {
              throw new WorkerError('SHOPIFY_GRAPHQL', 'Shopify rejected the read-only GraphQL query.');
            }
          }
        }
      }
      if (code !== 'SHOPIFY_THROTTLED') transientFailures += 1;
      else if (metrics) metrics.throttles += 1;
      if (attempt === limit - 1 || transientFailures === transientAttemptLimit) {
        throw new WorkerError(code, 'Shopify read could not complete within the retry budget.');
      }
    }
    return invalidResponse();
  }

  async token(context?: ShopifyReadContext): Promise<string> {
    context?.signal?.throwIfAborted();
    if (this.grant && this.grant.expiresAt - this.clock() > 60_000) return this.grant.value;
    if (context?.recheckGuard) throw new WorkerError('SHOPIFY_AUTH', 'No fresh authorization for readback.');
    const grant = await this.request(`https://${this.config.domain}/admin/oauth/access_token`, {
      'Content-Type': 'application/x-www-form-urlencoded',
    }, new URLSearchParams({
      grant_type: 'client_credentials', client_id: this.config.clientId, client_secret: this.config.clientSecret,
    }).toString(), undefined, context);
    const value = string(grant.access_token);
    if (!value || typeof grant.expires_in !== 'number' || !Number.isFinite(grant.expires_in) || grant.expires_in <= 0) {
      return invalidResponse();
    }
    this.grant = { value, expiresAt: this.clock() + grant.expires_in * 1000 };
    return value;
  }

  query(token: string, operation: keyof typeof queries, variables: Record<string, unknown>, context?: ShopifyReadContext) {
    context?.signal?.throwIfAborted();
    // Keep retries in the same lane so queued reads cannot spend the capacity needed by a retry.
    const batchSize = Array.isArray(variables.ids) ? variables.ids.length :
      operation === 'catalogContinuations' ? continuationSlots.filter(slot => variables[`include${slot}`] === true).length : '';
    const result = this.queryTail.then(() => this.request(`https://${this.config.domain}/admin/api/${this.config.version}/graphql.json`, {
      'Content-Type': 'application/json', 'X-Shopify-Access-Token': token,
      ...(operation === 'candidateSkuOwners' || operation === 'changedVariantOwners' ? { 'Shopify-Search-Query-Debug': '1' } : {}),
    }, JSON.stringify({ query: queries[operation], variables }), `${operation}:${variables.first ?? ''}:${batchSize}`, context));
    this.queryTail = result.then(() => undefined, () => undefined);
    return context?.signal ? untilAborted(context.signal, () => result) : result;
  }

  async authorizeSkuWriter(shopId: string, installationId: string, scope: string, context?: ShopifyReadContext) {
    const token = await this.token(context);
    const data = await this.query(token, 'writeIdentity', {}, context);
    const shop = record(data.shop);
    if (shop.myshopifyDomain !== this.config.domain || shopifyGid(shop.id, 'Shop') !== shopId) {
      throw new WorkerError('SHOPIFY_SHOP_MISMATCH', 'The SKU writer is authenticated to a different shop.');
    }
    const installation = data.currentAppInstallation;
    if (!installation || record(installation).id !== installationId) {
      throw new WorkerError('SKU_EXECUTION_INSTALLATION_UNAUTHORIZED', 'The acting Shopify app installation is not authorized for SKU writes.');
    }
    const scopes = array(record(installation).accessScopes).map(value => string(record(value).handle));
    if (!scopes.includes(scope)) {
      throw new WorkerError('SKU_EXECUTION_WRITE_SCOPE_REQUIRED', 'The Shopify installation requires write_products for this mutation.');
    }
    return { token, expiresAt: this.grant!.expiresAt, id: shopId, scopes };
  }

  async readIdentity(token: string, context?: ShopifyReadContext): Promise<ShopIdentity> {
    const data = await this.query(token, 'identity', {}, context);
    const shop = record(data.shop);
    if (shop.myshopifyDomain !== this.config.domain) {
      throw new WorkerError('SHOPIFY_SHOP_MISMATCH', 'The authenticated Shopify shop does not match the configured identity.');
    }
    if (data.currentAppInstallation === null) throw new WorkerError('SHOPIFY_PERMISSION', 'No Shopify app installation was returned.');
    const scopes = array(record(data.currentAppInstallation).accessScopes).map(scope => string(record(scope).handle));
    const requiresPublicationScope = this.config.exportPublicationReads || scopes.includes(productWriteScope);
    if (!scopes.includes(productScope) || new Set(scopes).size !== scopes.length ||
      scopes.some(scope => !allowedReadScopes.has(scope)) ||
      (scopes.includes(publicationWriteScope) && !hasMaintenanceScopes(scopes)) ||
      (requiresPublicationScope && !scopes.includes(publicationScope))) {
      throw new WorkerError('SHOPIFY_PERMISSION', this.config.exportPublicationReads ? exportScopeMessage :
        'Use a dedicated Shopify app installation with exactly read_products alone or read_products and read_publications, with write_products allowed alongside both read scopes and write_publications only alongside all three.');
    }
    const id = shopifyGid(shop.id, 'Shop');
    return { id, domain: this.config.domain, apiVersion: this.config.version, scopes };
  }
}

// Reuse only the short-lived token within one adapter. Identity and scopes are
// still fetched from Shopify before each request, including every mutation.
export function scopedWriterAuthorization(config: ShopifyReadConfig, installationId: string,
  fetcher: typeof fetch, clock: () => number) {
  const transport = new ShopifyReadTransport(config, fetcher, undefined, clock);
  return (context?: ShopifyReadContext) => transport.authorizeSkuWriter(config.shopId, installationId, 'write_products', context);
}

export function authorizeShopifySkuWriter(
  config: ShopifyReadConfig, installationId: string, scope: string, fetcher: typeof fetch, clock: () => number,
) {
  return new ShopifyReadTransport(config, fetcher, undefined, clock).authorizeSkuWriter(config.shopId, installationId, scope);
}

export async function identifyShop(config: ShopifyConnectionConfig, fetcher?: typeof fetch): Promise<ShopIdentity> {
  const transport = new ShopifyReadTransport(config, fetcher);
  return transport.readIdentity(await transport.token());
}

export class ShopifyReadonlyClient {
  private readonly transport: ShopifyReadTransport;
  private readonly shopId: string;
  private verified: { token: string; publicationReads: boolean } | undefined;

  constructor(
    config: ShopifyReadConfig,
    fetcher?: typeof fetch,
    sleep?: (milliseconds: number) => Promise<void>,
    clock?: () => number,
  ) {
    this.shopId = shopifyGid(config.shopId, 'Shop');
    this.transport = new ShopifyReadTransport(config, fetcher, sleep, clock);
  }

  async verifyShop(context?: ShopifyReadContext): Promise<ShopIdentity> {
    return this.verifyToken(await this.transport.token(context), context);
  }

  private async verifyToken(token: string, context?: ShopifyReadContext): Promise<ShopIdentity> {
    this.verified = undefined;
    const identity = await this.transport.readIdentity(token, context);
    if (identity.id !== this.shopId) {
      throw new WorkerError('SHOPIFY_SHOP_MISMATCH', 'The authenticated Shopify shop does not match the configured identity.');
    }
    this.verified = { token, publicationReads: identity.scopes.includes(publicationScope) };
    return identity;
  }

  private async verifiedQuery(operation: Exclude<keyof typeof queries, 'identity'>, variables: Record<string, unknown>, context?: ShopifyReadContext) {
    const token = await this.transport.token(context);
    const publicationReads = this.verified?.token === token ? this.verified.publicationReads :
      (await this.verifyToken(token, context)).scopes.includes(publicationScope);
    if ((operation === 'exportProduct' || operation === 'checkPublicationRead') && !publicationReads) {
      throw new WorkerError('SHOPIFY_PERMISSION', exportScopeMessage);
    }
    return this.transport.query(token, operation, variables, context);
  }

  async recentProducts(): Promise<ProductSummary[]> {
    const products: ProductSummary[] = [];
    const cursors = new Set<string>();
    const ids = new Set<string>();
    let after: string | null = null;
    for (let page = 0; page < discoveryLimit && products.length < discoveryLimit; page += 1) {
      const first = discoveryLimit - products.length;
      const data = await this.verifiedQuery('products', { first, after });
      const connection = record(data.products);
      const nodes = array(connection.nodes);
      if (nodes.length > first) return invalidResponse();
      for (const value of nodes) {
        const node = record(value);
        const id = shopifyGid(node.id, 'Product');
        if (ids.has(id)) continue;
        ids.add(id);
        products.push({ id, title: string(node.title) });
      }
      if (products.length === discoveryLimit) break;
      const next = record(connection.pageInfo);
      if (next.hasNextPage === false) break;
      if (next.hasNextPage !== true || typeof next.endCursor !== 'string' || !next.endCursor || cursors.has(next.endCursor)) {
        throw new WorkerError('SHOPIFY_PAGINATION', 'Shopify returned an invalid or repeated product pagination cursor.');
      }
      cursors.add(next.endCursor);
      after = next.endCursor;
    }
    return products;
  }

  async catalog(progress?: (pages: number, products: number) => void, context?: ShopifyReadContext): Promise<CatalogProduct[]> {
    const products: CatalogProduct[] = [];
    const cursors = new Set<string>();
    let after: string | null = null;
    let previousId = 0n;
    for (let page = 1; page <= maxConnectionPages; page += 1) {
      const connection = record((await this.verifiedQuery('catalog', { first: pageSize, after }, context)).products);
      const nodes = array(connection.nodes);
      if (nodes.length > pageSize) return invalidResponse();
      for (const value of nodes) {
        const node = record(value);
        const id = shopifyGid(node.id, 'Product');
        const number = BigInt(id.slice(id.lastIndexOf('/') + 1));
        if (number <= previousId) {
          throw new WorkerError('SHOPIFY_CATALOG_ORDER', 'Shopify returned duplicate or unordered product IDs.');
        }
        previousId = number;
        products.push({ id, updatedAt: string(node.updatedAt) });
      }
      progress?.(page, products.length);
      // Shopify caps a connection at 25,000 objects. A terminal page at that boundary cannot prove coverage.
      if (products.length >= maxConnectionPages * pageSize) break;
      const next = record(connection.pageInfo);
      if (!nodes.length && (after !== null || next.hasNextPage === true)) {
        throw new WorkerError('SHOPIFY_PAGINATION', 'Shopify returned an empty catalog page before the expected end.');
      }
      if (next.hasNextPage === false) return products;
      if (next.hasNextPage !== true || typeof next.endCursor !== 'string' || !next.endCursor || cursors.has(next.endCursor)) {
        throw new WorkerError('SHOPIFY_PAGINATION', 'Shopify returned an invalid or repeated catalog cursor.');
      }
      cursors.add(next.endCursor);
      after = next.endCursor;
    }
    throw new WorkerError('SHOPIFY_PAGINATION', 'The Shopify catalog reached its pagination limit. Coverage is incomplete.');
  }

  async assertFinalSkuOwners(productId: string, expected: ReadonlyMap<string, string>): Promise<void> {
    shopifyGid(productId, 'Product');
    const skus = [...expected.keys()];
    for (let offset = 0; offset < skus.length; offset += 20) {
      const group = skus.slice(offset, offset + 20);
      const search = group.map(sku => `sku:${JSON.stringify(sku)}`).join(' OR ');
      const seen = new Set<string>();
      let after: string | null = null;
      for (;;) {
        const result = await this.verifiedQuery('finalSkuOwners', { search, after });
        const connection = record(result.productVariants);
        const nodes = array(connection.nodes);
        if (nodes.length > 100) invalidResponse();
        for (const value of nodes) {
          const variant = record(value);
          const sku = nullableString(variant.sku);
          if (sku !== null && expected.has(sku) &&
              (record(variant.product).id !== productId || variant.id !== expected.get(sku))) {
            throw new WorkerError('FINAL_SKU_DUPLICATE', 'A final SKU is already assigned to another Shopify variant.');
          }
        }
        const next = record(connection.pageInfo);
        if (next.hasNextPage === false) break;
        if (next.hasNextPage !== true || !nodes.length || typeof next.endCursor !== 'string' ||
            !next.endCursor || seen.has(next.endCursor) || seen.size >= 24) invalidResponse();
        after = next.endCursor;
        seen.add(after);
      }
    }
  }

  async exactSkuOwners(skus: readonly string[], context?: ShopifyReadContext) {
    return this.scopedSkuOwners(skus, false, context);
  }

  async variantSkuPrefixOwners(prefixes: readonly string[], context?: ShopifyReadContext) {
    if (prefixes.some(value => !/^[A-Za-z0-9_-]+$/u.test(value))) {
      throw new WorkerError('SHOPIFY_SKU_COVERAGE_INVALID', 'Use a reviewed literal SKU prefix.');
    }
    return this.scopedSkuOwners(prefixes, true, context);
  }

  private async scopedSkuOwners(skus: readonly string[], prefixes: boolean, context?: ShopifyReadContext) {
    if (!skus.length || new Set(skus).size !== skus.length ||
        skus.some(sku => !sku.trim() || sku !== sku.trim() || !sku.isWellFormed() || /\p{Cc}/u.test(sku))) {
      throw new WorkerError('SHOPIFY_SKU_COVERAGE_INVALID', 'Supply a complete set of distinct exact SKUs.');
    }
    const owners: { sku: string; productId: string; variantId: string }[] = [];
    for (let offset = 0; offset < skus.length; offset += 20) {
      const group = new Set(skus.slice(offset, offset + 20));
      const search = [...group].flatMap(sku => prefixes ?
        [`sku:${JSON.stringify(sku)}`, `sku:${sku}-*`] : [`sku:${JSON.stringify(sku)}`]).join(' OR ');
      const cursors = new Set<string>();
      const variants = new Set<string>();
      let after: string | null = null;
      for (;;) {
        const result = await this.verifiedQuery('candidateSkuOwners', { search, after }, context);
        const connection = record(result.productVariants);
        const nodes = array(connection.nodes);
        if (nodes.length > 100 || (!nodes.length && after !== null)) invalidResponse();
        for (const value of nodes) {
          const variant = record(value);
          const sku = nullableString(variant.sku);
          const variantId = shopifyGid(variant.id, 'ProductVariant');
          const productId = shopifyGid(record(variant.product).id, 'Product');
          if (variants.has(variantId)) invalidResponse();
          variants.add(variantId);
          if (sku !== null && (group.has(sku) || prefixes && [...group].some(prefix => sku.startsWith(prefix + '-')))) {
            owners.push({ sku, productId, variantId });
          }
        }
        const next = record(connection.pageInfo);
        if (next.hasNextPage === false) break;
        if (next.hasNextPage !== true || !nodes.length || typeof next.endCursor !== 'string' ||
            !next.endCursor || cursors.has(next.endCursor) || cursors.size >= 24) {
          throw new WorkerError('SHOPIFY_PAGINATION', 'Exact SKU-owner coverage is incomplete.');
        }
        after = next.endCursor;
        cursors.add(after);
      }
    }
    if (new Set(owners.map(owner => owner.variantId)).size !== owners.length) invalidResponse();
    return owners.sort((a, b) => a.variantId.localeCompare(b.variantId));
  }

  async changedVariantOwners(since: number, context?: ShopifyReadContext) {
    const search = `updated_at:>='${new Date(since).toISOString()}'`;
    const changes: { variantId: string; productId: string; updatedAt: string }[] = [];
    const cursors = new Set<string>();
    const variants = new Set<string>();
    let after: string | null = null;
    for (let page = 0; page < 25; page++) {
      const data = await this.verifiedQuery('changedVariantOwners', { search, after }, context);
      const connection = record(data.productVariants);
      const nodes = array(connection.nodes);
      if (nodes.length > 100 || (!nodes.length && after !== null)) invalidResponse();
      for (const value of nodes) {
        const node = record(value);
        const variantId = shopifyGid(node.id, 'ProductVariant');
        const productId = shopifyGid(record(node.product).id, 'Product');
        const updatedAt = string(node.updatedAt);
        if (variants.has(variantId) || !Number.isFinite(Date.parse(updatedAt)) || Date.parse(updatedAt) < since) invalidResponse();
        variants.add(variantId);
        changes.push({ variantId, productId, updatedAt });
      }
      const next = record(connection.pageInfo);
      if (next.hasNextPage === false) return changes.sort((a, b) => a.variantId.localeCompare(b.variantId));
      if (next.hasNextPage !== true || !nodes.length || typeof next.endCursor !== 'string' ||
          !next.endCursor || cursors.has(next.endCursor)) break;
      after = next.endCursor;
      cursors.add(after);
    }
    throw new WorkerError('SHOPIFY_PAGINATION', 'Changed Shopify variant-owner coverage is incomplete.');
  }

  async adjustCandidates(): Promise<TaggedProduct[]> {
    const products = new Map<string, TaggedProduct>();
    const cursors = new Set<string>();
    let after: string | null = null;
    for (let page = 0; page < maxConnectionPages; page += 1) {
      const data = await this.verifiedQuery('adjustCandidates', { first: pageSize, after, search: `tag:${adjustTag}` });
      const connection = record(data.products);
      const nodes = array(connection.nodes);
      if (nodes.length > pageSize) return invalidResponse();
      for (const value of nodes) {
        const node = record(value);
        const id = shopifyGid(node.id, 'Product');
        const candidate = { id, title: string(node.title), status: string(node.status), tags: array(node.tags).map(string) };
        // A repeated GID must not hide an exact-tag observation. Consumers verify it on the product.
        if (!products.get(id)?.tags.includes(adjustTag) || candidate.tags.includes(adjustTag)) products.set(id, candidate);
      }
      const next = record(connection.pageInfo);
      if (next.hasNextPage === false) return [...products.values()];
      if (next.hasNextPage !== true || typeof next.endCursor !== 'string' || !next.endCursor || cursors.has(next.endCursor)) {
        throw new WorkerError('SHOPIFY_PAGINATION', 'Shopify returned an invalid or repeated adjust search cursor.');
      }
      cursors.add(next.endCursor);
      after = next.endCursor;
    }
    throw new WorkerError('SHOPIFY_PAGINATION', 'The adjust search exceeded its page limit. No complete count is available.');
  }

  async productProvenance(id: string) {
    shopifyGid(id, 'Product');
    const data = await this.verifiedQuery('provenance', { id });
    const product = this.productRecord(data, id);
    const fields = record(product.metafields);
    const page = record(fields.pageInfo);
    if (typeof page.hasNextPage !== 'boolean') return invalidResponse();
    return {
      id,
      createdAt: string(product.createdAt),
      tags: array(product.tags).map(string),
      visibleMetafields: array(fields.nodes).map(value => {
        const field = record(value);
        return { namespace: string(field.namespace), key: string(field.key) };
      }),
      moreVisibleMetafields: page.hasNextPage,
    };
  }

  private productRecord(data: Record<string, unknown>, id: string) {
    if (data.product === null) {
      throw new WorkerError('SHOPIFY_PRODUCT_NOT_FOUND', 'The Shopify product was not found or is inaccessible to this installation.');
    }
    const product = record(data.product);
    if (product.id !== id) throw new WorkerError('SHOPIFY_PRODUCT_MISMATCH', 'Shopify returned a different product ID.');
    return product;
  }

  product(id: string, context?: ShopifyReadContext): Promise<ProductRead> {
    return this.readProduct(id, 'product', context);
  }

  async verifyRecheckGrant(installation: string, context: ShopifyReadContext) {
    const grant = await this.transport.authorizeSkuWriter(this.shopId, installation, 'write_products', context);
    if (!hasMaintenanceScopes(grant.scopes)) throw new WorkerError('SHOPIFY_PERMISSION', 'Require current maintenance scopes.');
  }

  productForExport(id: string, context?: ShopifyReadContext): Promise<ProductRead> {
    return this.readProduct(id, 'exportProduct', context);
  }

  async exportFeaturedMedia(id: string) {
    shopifyGid(id, 'Product');
    const data = await this.verifiedQuery('exportMedia', { id });
    const product = this.productRecord(data, id);
    if (product.featuredMedia === null) return null;
    const media = record(product.featuredMedia);
    return { id: string(media.id), mediaContentType: string(media.mediaContentType), status: string(media.status) };
  }

  async verifyExportPublicationAccess(): Promise<void> {
    const data = await this.verifiedQuery('checkPublicationRead', {});
    const sample = array(record(data.products).nodes);
    if (sample.length !== 1) {
      throw new WorkerError('SHOPIFY_PUBLICATION_UNVERIFIED', 'A product is needed to verify Shopify sales-channel read access.');
    }
    hasSalesChannelPublication(record(sample[0]));
  }

  private catalogContinuationReader(context: ShopifyReadContext) {
    type Page = Record<string, unknown>;
    type Request = { id: string; after: string; resolve: (page: Page) => void; reject: (error: unknown) => void };
    let queued: Request[] = [];
    const load = async (batch: Request[]) => {
      try {
        const first = detailVariantPageSize;
        if (batch.length === 1) {
          const { id, after, resolve } = batch[0]!;
          resolve(this.productRecord(await this.verifiedQuery('product', { id, first, after }, context), id));
          return;
        }
        const variables: Record<string, unknown> = { first };
        for (const slot of continuationSlots) {
          const request = batch[slot] ?? batch[0]!;
          variables[`id${slot}`] = request.id;
          variables[`after${slot}`] = request.after;
          variables[`include${slot}`] = slot < batch.length;
        }
        const data = await this.verifiedQuery('catalogContinuations', variables, context);
        if (Object.keys(data).length !== batch.length) return invalidResponse();
        for (const [slot, request] of batch.entries()) {
          try { request.resolve(this.productRecord({ product: data[`page${slot}`] }, request.id)); }
          catch (error) { request.reject(error); }
        }
      } catch (error) {
        for (const request of batch) request.reject(error);
      }
    };
    return (id: string, after: string) => new Promise<Page>((resolve, reject) => {
      if (!queued.length) queueMicrotask(() => {
        const requests = queued;
        queued = [];
        for (let offset = 0; offset < requests.length; offset += continuationSlots.length) {
          void load(requests.slice(offset, offset + continuationSlots.length));
        }
      });
      queued.push({ id, after, resolve, reject });
    });
  }

  async *catalogDetails(ids: string[], context: ShopifyReadContext): AsyncGenerator<{
    id: string; snapshot: ProductRead | null; issue?: string;
  }> {
    for (let offset = 0; offset < ids.length; offset += detailBatchSize) {
      const requested = ids.slice(offset, offset + detailBatchSize).map(id => shopifyGid(id, 'Product'));
      const data = await this.verifiedQuery('catalogDetails', { ids: requested, first: detailVariantPageSize }, context);
      const nodes = array(data.nodes);
      if (nodes.length !== requested.length) return invalidResponse();
      const initial = nodes.map((node, index) => {
        if (node === null) return null;
        const product = record(node);
        if (product.id !== requested[index]) {
          throw new WorkerError('SHOPIFY_PRODUCT_MISMATCH', 'Shopify returned mismatched product IDs in a catalog detail batch.');
        }
        return product;
      });
      const continuation = this.catalogContinuationReader(context);
      // Keep one bounded batch in memory and yield in index order. Drain queued reads before failing the scan.
      const pages = await Promise.allSettled(initial.map(async (product, index) => {
        const id = requested[index]!;
        context.signal?.throwIfAborted();
        if (!product) return { id, snapshot: null, issue: 'SHOPIFY_PRODUCT_NOT_FOUND' };
        try {
          return { id, snapshot: await this.readProduct(id, 'product', context, product, after => continuation(id, after)) };
        } catch (error) {
          if (!(error instanceof WorkerError) || !['SHOPIFY_PRODUCT_NOT_FOUND', 'SHOPIFY_PRODUCT_CHANGED'].includes(error.code)) throw error;
          return { id, snapshot: null, issue: error.code };
        }
      }));
      for (const page of pages) {
        if (page.status === 'rejected') throw page.reason;
        yield page.value;
      }
    }
  }

  private async readProduct(id: string, operation: 'product' | 'exportProduct', context?: ShopifyReadContext,
    initial?: Record<string, unknown>, continuePage?: (after: string) => Promise<Record<string, unknown>>): Promise<ProductRead> {
    shopifyGid(id, 'Product');
    const first = initial ? detailVariantPageSize : pageSize;
    let result: ProductRead | undefined;
    let after: string | null = null;
    const cursors = new Set<string>();
    for (let pageNumber = 0; pageNumber < maxConnectionPages; pageNumber += 1) {
      context?.signal?.throwIfAborted();
      const firstPage = pageNumber === 0 ? initial : undefined;
      const product = firstPage ?? (continuePage && after !== null ? await continuePage(after) :
        this.productRecord(await this.verifiedQuery(operation, { id, first, after }, context), id));
      const updatedAt = string(product.updatedAt);
      const publication = operation === 'exportProduct' ? hasSalesChannelPublication(product) : undefined;
      if (result && result.hasSalesChannelPublication !== publication) {
        throw new WorkerError('SHOPIFY_PUBLICATION_CHANGED', 'Shopify sales-channel publication changed during the product read.');
      }
      if (result && result.updatedAt !== updatedAt) {
        throw new WorkerError('SHOPIFY_PRODUCT_CHANGED', 'Shopify updated the product during variant pagination. Read it again.');
      }
      result ??= {
        id, title: string(product.title),
        ...(publication === undefined ? {} : { descriptionHtml: string(product.descriptionHtml), hasSalesChannelPublication: publication }),
        handle: string(product.handle), vendor: string(product.vendor),
        productType: string(product.productType),
        status: string(product.status), publishedAt: nullableString(product.publishedAt), tags: array(product.tags).map(string),
        createdAt: string(product.createdAt), updatedAt,
        options: array(product.options).map(value => {
          const option = record(value);
          const position = option.position;
          if (typeof position !== 'number' || !Number.isSafeInteger(position) || position < 1) return invalidResponse();
          return { id: string(option.id), name: string(option.name), position,
            values: array(option.optionValues).map(item => string(record(item).name)) };
        }),
        variants: [],
      };
      const connection = record(product.variants);
      const nodes = array(connection.nodes);
      if (nodes.length > first) return invalidResponse();
      for (const value of nodes) {
        const variant = record(value);
        result.variants.push({
          id: variant.id === undefined || variant.id === null || variant.id === '' ? null : shopifyGid(variant.id, 'ProductVariant'),
          sku: nullableString(variant.sku),
          ...(operation === 'exportProduct' ? { price: string(variant.price) } : {}),
          selectedOptions: array(variant.selectedOptions).map(item => {
            const option = record(item);
            return { name: string(option.name), value: string(option.value) };
          }),
        });
      }
      const page = record(connection.pageInfo);
      if (!nodes.length && (after !== null || page.hasNextPage === true)) {
        throw new WorkerError('SHOPIFY_PAGINATION', 'Shopify returned an empty variant page before the expected end.');
      }
      if (result.variants.length >= maxConnectionPages * pageSize) break;
      if (page.hasNextPage === false) return result;
      if (page.hasNextPage !== true || typeof page.endCursor !== 'string' || !page.endCursor || cursors.has(page.endCursor)) {
        throw new WorkerError('SHOPIFY_PAGINATION', 'Shopify returned an invalid or repeated variant pagination cursor.');
      }
      cursors.add(page.endCursor);
      after = page.endCursor;
    }
    throw new WorkerError('SHOPIFY_PAGINATION', 'Variant pagination exceeded its page limit. No complete product snapshot is available.');
  }
}

export async function readStableShopifyProduct(
  client: Pick<ShopifyReadonlyClient, 'product'>, productId: string, context?: ShopifyReadContext,
): Promise<ProductRead | null> {
  let initial: ProductRead | undefined;
  try {
    initial = await client.product(productId, context);
    const current = await client.product(productId, context);
    // Shopify timestamps have limited precision. Compare variant data and tags as well.
    return isDeepStrictEqual(initial, current) ? current : null;
  } catch (error) {
    if (!(error instanceof WorkerError) || (error.code !== 'SHOPIFY_PRODUCT_CHANGED'
      && !(initial && error.code === 'SHOPIFY_PRODUCT_NOT_FOUND'))) throw error;
    return null;
  }
}
