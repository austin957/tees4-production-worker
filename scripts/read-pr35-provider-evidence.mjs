import { accountFetch } from '../dist/src/mockupify-account.js';
import { settlementDigest } from '../src/pr35-legacy-artwork-settlement.mjs';
import { quarantine6240 as q } from '../src/quarantine-6240.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { GoogleAuth } from 'google-auth-library';
import { checkDatabases, checkProviderEvidence, release } from '../scripts/pr35-release-preflight.mjs';
import { legacyDispatch, legacyEvidence, verifiedLegacySettlement } from '../scripts/pr35-legacy-artwork-settlement.mjs';
import { mockupifyReadOnly } from '../dist/src/mockupify-readonly.js';
import { readStableShopifyProduct, shopifyReadConfig, ShopifyReadonlyClient } from '../dist/src/shopify-readonly.js';

const workbookId = '1UxdIY03ICu5t2G0fEo0nor6-giAEF4xdMuNEvYN_JMM';
const shopId = legacyEvidence.shopId;
const observedAt = new Date().toISOString();
const base = join(process.env.LOCALAPPDATA, 'Tees4-Production-Worker');
const cfg = JSON.parse(readFileSync(join(base, 'phase-c-isolated-discovery/continuous-phase-c-activation.json'), 'utf8').replace(/^\uFEFF/u, ''));
const files = {
  worker: cfg.database, workerQueue: cfg.queueDatabase, artworkJournal: cfg.artworkJournal,
  sheetCheckpoint: cfg.queueDatabase + '.sheet-checkpoint.sqlite',
  shopifyIdentity: cfg.queueDatabase + '.shopify-identity.sqlite',
};
for (const [role, source] of [['artworkWorker', 'worker'], ['artworkQueue', 'workerQueue']]) {
  const path = process.env[role];
  if (!path) throw Error('MISSING_CONFIGURED_' + role);
  if (path.toLowerCase() !== files[source].toLowerCase()) files[role] = path;
}
const opened = new Map();
const checkedPaths = ['worker', 'artworkWorker', 'artworkJournal'];
const snapshot = db => db.prepare('PRAGMA data_version').get().data_version;
const fileIdentity = path => {
  const { dev, ino } = statSync(path, { bigint: true });
  return `${dev}:${ino}`;
};
const assert = (ok, code) => { if (!ok) throw Error(code); };

async function readExports() {
  const pages = [];
  const reader = mockupifyReadOnly(process.env, async (url, options) => {
    assert(new URL(url).pathname === '/api/exports/' && options.method === 'GET', 'MOCKUPIFY_READ_SCOPE_CHANGED');
    const response = await accountFetch(url, options);
    if (response.ok) {
      const page = await response.clone().json();
      pages.push({ count: page.count, returned: page.results?.length, final: page.next === null });
    }
    return response;
  }, undefined, true);
  const exports = await reader.listExports();
  const ids = new Set(exports.map(entry => entry.id));
  assert(pages.length > 0 && pages.at(-1).final && pages.every(page => page.count === exports.length) &&
    pages.reduce((sum, page) => sum + page.returned, 0) === exports.length && ids.size === exports.length,
    'MOCKUPIFY_PAGINATION_INCOMPLETE_OR_CHANGED');
  return { historicalExportAbsent: !ids.has(q.unavailableExport) && !exports.some(entry => entry.batch?.id === q.batch), pages: pages.length, total: exports.length,
    active: exports.filter(entry => ['generating_images', 'exporting'].includes(entry.status)).map(({ id, status }) => ({ id, status })) };
}

async function readShopify(worker) {
  const config = shopifyReadConfig(process.env);
  assert(config.shopId === shopId, 'SHOPIFY_CONFIG_SHOP_MISMATCH');
  const client = new ShopifyReadonlyClient(config);
  const shop = await client.verifyShop();
  assert(shop.id === shopId, 'SHOPIFY_SHOP_MISMATCH');
  const { body } = worker.prepare('SELECT body FROM shopify_sku_plans WHERE id=?').get(legacyDispatch.planId);
  const plan = JSON.parse(body);
  const product = await readStableShopifyProduct(client, legacyDispatch.productGid);
  const variants = new Map(product?.variants.map(variant => [variant.id, variant.sku]));
  assert(product?.id === legacyDispatch.productGid && product.variants.length === legacyDispatch.count &&
    variants.size === legacyDispatch.count && plan.variants.length === legacyDispatch.count &&
    plan.variants.every(({ variantId, color, size }) => variants.get(variantId) === `${legacyDispatch.sku}-${color}-${size}`),
    'LEGACY_DISPATCH_FINAL_SKUS_UNVERIFIED');
  const held = await readStableShopifyProduct(client, q.product);
  assert(held?.id === q.product && held.variants.length === 18, 'QUARANTINE_PRODUCT_CHANGED');
  const quarantinedVariants = settlementDigest(Object.fromEntries(held.variants.map(v => [v.id, v.sku])));
  assert(quarantinedVariants === q.variants, 'QUARANTINE_VARIANTS_CHANGED');
  return { quarantinedVariants, shopId: shop.id, productId: product.id, verifiedVariantCount: variants.size };
}

async function readWorkbook() {
  assert(process.env.GOOGLE_APPLICATION_CREDENTIALS, 'WORKBOOK_READONLY_CREDENTIALS_MISSING');
  const auth = new GoogleAuth({ keyFilename: process.env.GOOGLE_APPLICATION_CREDENTIALS,
    scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'] });
  const client = await auth.getClient();
  const response = await client.request({ method: 'GET', timeout: 20_000, retry: false,
    url: 'https://sheets.googleapis.com/v4/spreadsheets/' + workbookId,
    params: { fields: 'spreadsheetId,sheets(properties(title))' } });
  assert(response.status === 200 && response.data.spreadsheetId === workbookId &&
    response.data.sheets?.some(sheet => sheet.properties?.title === 'Master Input'), 'MASTER_INPUT_IDENTITY_UNVERIFIED');
  return response.data.spreadsheetId;
}

try {
  for (const name of checkedPaths) {
    const path = files[name];
    assert(typeof path === 'string', 'REQUIRED_JOURNAL_NOT_CONFIGURED: ' + name);
    const url = pathToFileURL(path);
    url.searchParams.set('mode', 'ro');
    const identity = fileIdentity(path);
    const db = new DatabaseSync(url, { readOnly: true, timeout: 5000 });
    opened.set(name, { db, identity, version: snapshot(db) });
  }
  const worker = opened.get('worker').db;
  const pairedSettlement = verifiedLegacySettlement(worker, opened.get('artworkWorker').db);
  const probes = await Promise.allSettled([readExports(), readShopify(worker), readWorkbook(), checkDatabases(files)]);
  const [mockupify, shopify, sheets, journals] = probes.map(item => item.status === 'fulfilled' ? item.value : undefined);
  const blocked = Object.fromEntries(probes.flatMap((item, i) => item.status === 'rejected' ?
    [[['mockupify','shopify','sheets','journals'][i], 'READ_FAILED']] : []));
  const main = journals?.checks.worker?.blockers;
  const companion = journals?.checks.artworkWorker?.blockers;
  const artwork = journals?.checks.artworkJournal?.blockers;
  const counters = {
    activeMockupifyExports: mockupify?.active.length ?? null,
    unresolvedMockupifyClaims: main && companion ? main.unsettledMockupify + companion.unsettledMockupify : null,
    unsettledShopifyWrites: main && companion ? main.unsettledShopify + companion.unsettledShopify +
      main.unsettledShopifyRecovery + companion.unsettledShopifyRecovery : null,
    unsettledDriveUploads: artwork ? Math.max(artwork.pendingDrive, artwork.workbookUploads) : null,
  };
  const changed = [...opened].filter(([name, { db, identity, version }]) =>
    snapshot(db) !== version || fileIdentity(files[name]) !== identity).map(([name]) => name);
  const observation = { quarantine: journals?.checks.worker.quarantine, observedAt, finishedAt: new Date().toISOString(), counters, mockupify, shopify, workbookId: sheets,
    pairedSettlement, changed, blocked, journalBlockers: { worker: main, artworkWorker: companion, artworkJournal: artwork } };
  if (!pairedSettlement || changed.length || Object.keys(blocked).length || !journals?.ok ||
      journals.checks.worker.quarantine !== q || !mockupify?.historicalExportAbsent ||
      Object.entries(counters).some(([key, value]) => value !== (key === 'unresolvedMockupifyClaims' ? 1 : 0))) {
    console.log(JSON.stringify({ ...observation, coverageComplete: false, written: false }));
    process.exitCode = 2;
  } else {
    const path = process.argv[2];
    const evidence = { quarantine: q, schema: 1, revision: release, shopId, workbookId, observedAt,
      reference: 'PR35 live readback ' + randomUUID(), coverageComplete: true, ...counters,
      evidence: { mockupify, shopify, pairedSettlement } };
    checkProviderEvidence(evidence, shopId);
    const bytes = JSON.stringify(evidence, null, 2) + '\n';
    writeFileSync(path, bytes, { flag: 'wx' });
    console.log(JSON.stringify({ ...observation, coverageComplete: true, written: true, path,
      sha256: createHash('sha256').update(readFileSync(path)).digest('hex') }));
  }
} catch {
  console.log(JSON.stringify({ observedAt, error: 'PROVIDER_CHECK_FAILED', written: false }));
  process.exitCode = 1;
} finally {
  for (const { db } of opened.values()) db.close();
}
