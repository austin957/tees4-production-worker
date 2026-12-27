import type { MockupifyJournal } from './mockupify-writer-model.js';
import { quarantine6240 } from './quarantine-6240.mjs';
import { isDeepStrictEqual } from 'node:util';
import { GoogleAuth } from 'google-auth-library';
import { WorkerError } from './model.js';
import { trackCoordinatedWorkbookWrite } from './master-input-coordination.js';
import { mockupifyDigest } from './mockupify-writer-model.js';
import { masterInput } from './sheets.js';

export const pendingIntegrationHeaders = [
  'Artwork SKU', 'Product SKU', 'Design Title', 'Designer Attribution', 'Original Master Input Row',
  'Shopify Product GID', 'Shopify Product URL', 'Shopify', 'Shopify Completion Date', 'TeeInBlue', 'Flash Transfers',
  'TeeInBlue Completion Date', 'Flash Transfers Completion Date', 'Last Synchronization Timestamp',
  'Error or Notes', 'Source Correlation ID', 'Production Artwork Drive File ID', 'Production Artwork SHA-256',
] as const;
const tab = 'Pending Integrations';
const tabId = 190224001;
const ownedColumns = [2, 3, 4, 5, 6, 7, 8, 13, 15, 16, 17];
const range = `'${tab}'!A:R`;

export type PendingIntegration = {
  artworkSku: string; productSku: string; title: string; designer: string; sourceRow: number;
  productGid: string; shopDomain: string; completedAt: number; synchronizedAt: number; correlationId: string;
  artworkDriveId?: string; artworkSha256?: string;
};

export interface TrackedCompletionSheet {
  ensureBacklog(guard: () => void): Promise<void>;
  readBacklog(): Promise<unknown[][]>;
  insertBacklog(key: string, values: string[]): Promise<void>;
  updateBacklog(row: number, values: { column: number; value: string }[]): Promise<void>;
  get(range: string, render?: 'FORMULA' | 'FORMATTED_VALUE'): Promise<unknown[][]>;
  putCells(cells: { range: string; value: string }[]): Promise<void>;
}

function backlogHold(code: string, message: string): never { throw new WorkerError(code, message); }

function indexOfBacklog(rows: unknown[][], record: PendingIntegration) {
  if (!rows[0] || rows[0].length !== pendingIntegrationHeaders.length ||
      pendingIntegrationHeaders.some((header, index) => rows[0]![index] !== header)) {
    backlogHold('PENDING_INTEGRATIONS_HEADERS', 'Verify the Pending Integrations worksheet headers before writing.');
  }
  const matches: number[] = [];
  for (const [index, row] of rows.entries()) {
    if (index === 0) continue;
    if (row[1] === record.productSku || row[5] === record.productGid || row[15] === record.correlationId) {
      if (row[0] !== record.artworkSku || row[1] !== record.productSku || (row[5] && row[5] !== record.productGid) ||
          (row[15] && row[15] !== record.correlationId)) {
        backlogHold('PENDING_INTEGRATIONS_CONFLICT', 'A backlog row has conflicting artwork, product, or source identity.');
      }
      matches.push(index);
    }
  }
  if (matches.length > 1) backlogHold('PENDING_INTEGRATIONS_DUPLICATE', 'Resolve duplicate tracking rows before completing Master Input.');
  return matches[0];
}

export function pendingIntegrationKey(record: Pick<PendingIntegration, 'artworkSku' | 'productSku'>) {
  return mockupifyDigest([masterInput.spreadsheetId, record.artworkSku, record.productSku]);
}

export async function savePendingIntegration(record: PendingIntegration, sheet: TrackedCompletionSheet, guard: () => void) {
  const gid = /^gid:\/\/shopify\/Product\/([1-9]\d*)$/u.exec(record.productGid);
  if (!gid || !/^[a-z0-9-]+\.myshopify\.com$/u.test(record.shopDomain) || !record.title.trim() || !record.designer.trim()) {
    backlogHold('PENDING_INTEGRATIONS_EVIDENCE', 'Require verified Shopify identity, title and designer attribution.');
  }
  await sheet.ensureBacklog(guard);
  const before = await sheet.readBacklog();
  const index = indexOfBacklog(before, record);
  const prior = index === undefined ? undefined : before[index];
  if (prior && (!prior[9] || !prior[10])) {
    backlogHold('PENDING_INTEGRATIONS_STATUS_REQUIRED', 'Review missing downstream statuses on the existing tracking row.');
  }
  if (prior && ((record.artworkDriveId && prior[16] && record.artworkDriveId !== prior[16]) ||
      (record.artworkSha256 && prior[17] && record.artworkSha256 !== prior[17]))) {
    backlogHold('PENDING_INTEGRATIONS_ARTWORK_CONFLICT', 'Preserve the existing verified artwork reference until the conflict is reviewed.');
  }
  const key = pendingIntegrationKey(record);
  const values = [record.artworkSku, record.productSku, record.title, record.designer, String(record.sourceRow), record.productGid,
    `https://${record.shopDomain}/admin/products/${gid[1]}`, 'Yes',
    typeof prior?.[8] === 'string' && prior[8] ? prior[8] : new Date(record.completedAt).toISOString(),
    'Pending', 'Pending', '', '', new Date(record.synchronizedAt).toISOString(), '', record.correlationId,
    record.artworkDriveId ?? (typeof prior?.[16] === 'string' ? prior[16] : ''),
    record.artworkSha256 ?? (typeof prior?.[17] === 'string' ? prior[17] : '')];
  guard();
  try {
    if (index === undefined) await sheet.insertBacklog(key, values);
    else {
      const changes = ownedColumns.filter(column => (prior?.[column] ?? '') !== values[column]);
      if (changes.length) await sheet.updateBacklog(index + 1, changes.map(column => ({ column, value: values[column]! })));
    }
  } catch {
    // The server may have committed the request before the connection failed.
    // A fresh readback is the only success signal.
  }
  const after = await sheet.readBacklog();
  const found = indexOfBacklog(after, record);
  const required = index === undefined ? pendingIntegrationHeaders.map((_, column) => column) : ownedColumns;
  if (found === undefined || required.some(column => (after[found]?.[column] ?? '') !== values[column])) {
    backlogHold('PENDING_INTEGRATIONS_WRITE_UNVERIFIED', 'The expected tracking record was not read back. Leave Master Input completion pending.');
  }
  return { key, sheetRow: found + 1, completedAt: values[8]! };
}

export async function verifyPendingIntegration(record: PendingIntegration, sheet: TrackedCompletionSheet) {
  const rows = await sheet.readBacklog();
  const index = indexOfBacklog(rows, record);
  const row = index === undefined ? undefined : rows[index];
  if (!row || row[4] !== String(record.sourceRow) || row[5] !== record.productGid || row[7] !== 'Yes' || row[15] !== record.correlationId ||
      !row[8] || !row[9] || !row[10] || row[2] !== record.title || row[3] !== record.designer ||
      (record.artworkDriveId !== undefined && row[16] !== record.artworkDriveId) ||
      (record.artworkSha256 !== undefined && row[17] !== record.artworkSha256)) {
    backlogHold('PENDING_INTEGRATIONS_WRITE_UNVERIFIED', 'The verified tracking record changed before Master Input writeback.');
  }
}

function columnName(index: number): string {
  return (index < 26 ? '' : columnName(Math.floor(index / 26) - 1)) + String.fromCharCode(65 + index % 26);
}

export async function markTrackedMasterInput(record: PendingIntegration, sheet: TrackedCompletionSheet, guard: () => void,
  headerRow = 1, verifyBinding?: () => Promise<void>) {
  const tab = `'${masterInput.tab}'`;
  const headersRange = `${tab}!${headerRow}:${headerRow}`;
  const normalize = (value: unknown) => typeof value === 'string' ? value.trim().toLowerCase() : '';
  const headers = (await sheet.get(headersRange))[0]?.map(normalize) ?? [];
  function column(names: string[], optional = false) {
    const indices = headers.flatMap((header, index) => names.includes(header) ? [index] : []);
    if (indices.length > 1 || (!optional && indices.length !== 1)) {
      backlogHold('MASTER_INPUT_COMPLETION_HEADERS', 'Verify unique Product SKU, Artwork SKU and completion headers.');
    }
    return indices[0];
  }
  const product = column(['product sku'])!;
  const artwork = column(['artwork sku'])!;
  const overall = column(['tees-4 completed'])!;
  const shopify = column(['shopify completed', 'shopify completion', 'shopify completed?'], true);
  const row = record.sourceRow;
  if (row <= Math.max(1, headerRow)) backlogHold('MASTER_INPUT_COMPLETION_ROW_CHANGED', 'The verified row must be below the header.');
  const columns = shopify === undefined ? [overall] : [overall, shopify];
  const sourceRange = `${tab}!${row}:${row}`;
  const inspect = async () => {
    // Match the displayed SKUs just as source discovery does. Keep the entered
    // completion values so a formula that displays blank cannot be overwritten.
    const current = (await sheet.get(sourceRange, 'FORMATTED_VALUE'))[0];
    const entered = (await sheet.get(sourceRange, 'FORMULA'))[0];
    if (!current || !entered || current[product] !== record.productSku || current[artwork] !== record.artworkSku) {
      backlogHold('MASTER_INPUT_COMPLETION_ROW_CHANGED', 'The physical row no longer has the exact verified product and artwork SKUs.');
    }
    return entered;
  };
  const values = await inspect();
  const changes = columns.filter(index => values[index] !== 'Yes');
  if (changes.some(index => values[index] != null && values[index] !== '')) {
    backlogHold('MASTER_INPUT_COMPLETION_CONFLICT', 'Preserve the preexisting completion value for review.');
  }
  if (changes.length) {
    if (mockupifyDigest((await sheet.get(headersRange))[0]?.map(normalize)) !== mockupifyDigest(headers)) {
      backlogHold('MASTER_INPUT_COMPLETION_HEADERS', 'The completion headers changed during writeback.');
    }
    await verifyBinding?.();
    const latest = await inspect();
    if (columns.some(index => latest[index] !== values[index])) {
      backlogHold('MASTER_INPUT_COMPLETION_CONFLICT', 'Completion values changed before writeback.');
    }
    guard();
    try { await sheet.putCells(changes.map(index => ({ range: `${tab}!${columnName(index)}${row}`, value: 'Yes' }))); }
    catch { /* Reconcile an uncertain response with the exact physical row. */ }
  }
  const after = await inspect();
  if (mockupifyDigest((await sheet.get(headersRange))[0]?.map(normalize)) !== mockupifyDigest(headers) || columns.some(index => after[index] !== 'Yes')) {
    backlogHold('MASTER_INPUT_COMPLETION_WRITE_UNVERIFIED', 'Sheets did not confirm the expected completion cells.');
  }
}

export function authenticatedTrackedCompletionSheet(): TrackedCompletionSheet {
  const auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/spreadsheets'] });
  const root = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(masterInput.spreadsheetId)}`;
  const request = async <T>(path: string, method: 'GET' | 'POST', data?: Record<string, unknown>) => {
    const client = await auth.getClient();
    const send = async () => (await client.request<T>({
      url: root + path, method, timeout: 30_000, retry: false, ...(data ? { data } : {}),
    })).data;
    return method === 'POST' ? trackCoordinatedWorkbookWrite(send) : send();
  };
  const get = async (range: string, render: 'FORMULA' | 'FORMATTED_VALUE' = 'FORMULA') =>
    (await request<{ values?: unknown[][] }>('/values/' + encodeURIComponent(range) + '?valueRenderOption=' + render, 'GET')).values ?? [];
  const batch = (requests: unknown[]) => request(':batchUpdate', 'POST', { requests });
  const cells = (values: readonly string[]) => ({ values: values.map(stringValue => ({ userEnteredValue: { stringValue } })) });
  const putCells = async (values: { range: string; value: string }[]) => {
    await request('/values:batchUpdate', 'POST', { valueInputOption: 'RAW',
      data: values.map(({ range, value }) => ({ range, values: [[value]] })) });
  };
  let sheetId: number | undefined;
  const find = async () => (await request<{ sheets: { properties: { sheetId: number; title: string } }[] }>(
    '?fields=sheets(properties(sheetId,title))', 'GET')).sheets.find(sheet => sheet.properties.title === tab)?.properties.sheetId;
  return { get, putCells,
    async ensureBacklog(guard) {
      sheetId = await find();
      if (sheetId !== undefined) return;
      guard();
      try {
        await batch([{ addSheet: { properties: { sheetId: tabId, title: tab,
          gridProperties: { rowCount: 1000, columnCount: pendingIntegrationHeaders.length, frozenRowCount: 1 } } } },
        { updateCells: { start: { sheetId: tabId, rowIndex: 0, columnIndex: 0 },
          rows: [cells(pendingIntegrationHeaders)], fields: 'userEnteredValue' } }]);
      } catch { /* Re-read after an uncertain tab creation or concurrent initialization. */ }
      sheetId = await find();
      if (sheetId === undefined) backlogHold('PENDING_INTEGRATIONS_UNAVAILABLE', 'Verify write access and the Pending Integrations worksheet.');
    },
    readBacklog: () => get(range),
    async insertBacklog(key, values) {
      // A reserved metadata ID and append in one atomic Sheets request make
      // retries safe even if a successful append response was lost.
      const metadataId = (Number.parseInt(key.slice(0, 8), 16) % 2_147_483_647) + 1;
      await batch([{ createDeveloperMetadata: { developerMetadata: {
        metadataId, metadataKey: 'tees4_pending_integration', metadataValue: key,
        location: { sheetId }, visibility: 'DOCUMENT',
      } } }, { appendCells: { sheetId, rows: [cells(values)], fields: 'userEnteredValue' } }]);
    },
    updateBacklog: (row, values) => putCells(values.map(({ column, value }) => ({ range: `'${tab}'!${columnName(column)}${row}`, value }))),
  };
}

// Only replace messages with a known Worker signature. Bare codes can also be manual notes.
const blockerLabels = new Map(Object.entries({
    ARTWORK_ORIGINAL_NOT_FOUND: 'Original artwork was not found',
    ARTWORK_APPROVED_REVISION_MISMATCH: 'Current artwork revision differs from the approved revision',
    ARTWORK_DESTINATION_CHECKSUM: 'Uploaded artwork failed checksum verification',
    ARTWORK_UPSCALE_APPROVAL_REQUIRED: 'Artwork upscale approval is required',
    PHASE_C_DESCRIPTION_REQUIRED: 'A valid product description is required',
    PREPARATION_MOCKUPIFY_RECONCILIATION_REQUIRED: 'Existing Mockupify activity needs reconciliation',
    PREPARATION_COMPLETED_TITLE_MATCH: 'Title matches an already completed product',
    MOCKUPIFY_HTTP_ERROR: 'Mockupify returned an HTTP error',
    SUPPLIER_COLOR_CODE_MAPPING_REQUIRED: 'Supplier color mapping is required',
    PHASE_C_UNSUPPORTED_GARMENT: 'Garment is outside the supported templates',
    PHASE_C_TEMPLATE_REVIEW_EXPIRED: 'Template evidence has expired',
    SHOPIFY_TRANSIENT: 'Shopify temporarily unavailable',
    INVALID_INPUT: 'The worker rejected a required input',
}));
const generatedBlockers = new Set([...blockerLabels].map(([code, label]) => label + ' (' + code + ')'));

export async function syncShopifyBlockers(sheet: Pick<TrackedCompletionSheet, 'get' | 'putCells'>,
  results: readonly { sku: string | null; state: string; issue: string | null }[],
  completed: ReadonlyMap<string, { artworkSku: string; rowNumber: number }>, guard: () => void) {
  const targets = new Map<string, string>();
  for (const { sku, state, issue } of results) {
    if (!sku || sku === quarantine6240.sku) continue;
    targets.delete(sku);
    if (!['held', 'failed', 'created_needs_review', 'waiting_hextom'].includes(state) ||
        !issue || !/^[A-Z][A-Z0-9_]{1,95}$/.test(issue) || issue === 'PHASE_C_CYCLE_CANDIDATE_LIMIT') continue;
    const label = blockerLabels.get(issue);
    // Never create an unowned bare code. Unmapped issues remain in cycle diagnostics.
    if (label) targets.set(sku, label + ' (' + issue + ')');
  }
  for (const sku of completed.keys()) if (sku !== quarantine6240.sku) targets.set(sku, '');
  if (!targets.size) return 0;
  const range = "'Master Input'!H:Q";
  const fail = (): never => { throw new WorkerError('SHOPIFY_BLOCKER_WRITE_UNVERIFIED', 'Verify Shopify blocker identity and readback.'); };
  async function inspect() {
    guard();
    const displayed = await sheet.get(range, 'FORMATTED_VALUE');
    guard();
    const entered = await sheet.get(range, 'FORMULA');
    for (const [header] of [displayed, entered]) {
      if (header?.[0] !== 'Product SKU' || header[1] !== 'Tees-4 Completed' ||
          header[3] !== 'Artwork SKU' || header[9] !== 'Shopify Blocker') fail();
    }
    const matches = new Map<string, number>();
    for (const [index, [value]] of displayed.entries()) {
      const key = String(value ?? '').trim();
      if (index && targets.has(key)) matches.set(key, matches.has(key) ? -1 : index);
    }
    return [...targets].flatMap(([sku, value]) => {
      const index = matches.get(sku);
      if (!index || index < 0) return [];
      const row = displayed[index]!;
      const raw = entered[index];
      const artwork = row[3];
      const binding = completed.get(sku);
      if (binding && (binding.artworkSku !== artwork || binding.rowNumber !== index + 1)) return [];
      const agrees = (input: unknown, text: string) => String(input) === text ||
        (typeof input === 'string' && input.startsWith('='));
      if (!raw || row[0] !== sku || typeof artwork !== 'string' || !artwork ||
          !sku.startsWith(artwork + '-') || !agrees(raw[0], sku) || !agrees(raw[3], artwork) ||
          (row[1] ?? '') !== (value ? '' : 'Yes') || (raw[1] ?? '') !== (row[1] ?? '')) return [];
      return [{ index, sku, artwork, h: raw[0], k: raw[3], value, current: raw[9] ?? '', shown: row[9] ?? '' }];
    });
  }
  const before = await inspect();
  const edits = before.filter(r => typeof r.current === 'string' && r.current === r.shown && r.current !== r.value &&
    (r.current === '' || generatedBlockers.has(r.current)));
  if (!edits.length) return 0;
  if (!isDeepStrictEqual(before, await inspect())) fail();
  const cells = edits.map(({ index, value }) => ({ range: "'Master Input'!Q" + (index + 1), value }));
  const expected = before.map(r => edits.includes(r) ? { ...r, current: r.value, shown: r.value } : r);
  guard();
  // Keep the fence through reconciliation, including lost POST or GET responses.
  await trackCoordinatedWorkbookWrite(async () => {
    await sheet.putCells(cells);
    if (!isDeepStrictEqual(expected, await inspect())) fail();
  });
  return cells.length;
}

// Reconcile only a unique durable completion and its actual physical readback row.
export function blockerCompletionBindings(journals: readonly MockupifyJournal[],
  history: (id: string) => readonly unknown[], policy: { digest: string; shopId: string },
  permitted: ReadonlySet<string> | undefined, now: number) {
  const bindings = new Map<string, { artworkSku: string; rowNumber: number }>();
  const seen = new Set<string>();
  for (const journal of journals) {
    const source = journal.plan.correlation;
    const sku = source.productSku;
    if (sku === quarantine6240.sku || (permitted && !permitted.has(sku))) continue;
    if (seen.has(sku)) { bindings.delete(sku); continue; }
    seen.add(sku);
    const binding = journal.skuHandoff?.assignment;
    const receipt = journal.trackedCompletion;
    if (!binding || !receipt || receipt.completedAt === undefined ||
        journal.plan.productionRow?.standingPolicyDigest !== policy.digest ||
        binding.shopId !== policy.shopId || binding.productId !== journal.shopifyProductGid ||
        !/^gid:\/\/shopify\/Product\/[1-9]\d*$/u.test(binding.productId) ||
        binding.spreadsheetId !== masterInput.spreadsheetId || source.spreadsheetId !== binding.spreadsheetId ||
        binding.productSku !== sku || binding.artworkSku !== source.artworkSku ||
        receipt.key !== pendingIntegrationKey(binding) || !/^[0-9a-f]{64}$/u.test(receipt.verificationDigest) ||
        ![receipt.firstVerifiedAt, receipt.backlogVerifiedAt, receipt.completedAt].every(Number.isSafeInteger) ||
        !(0 < receipt.firstVerifiedAt && receipt.firstVerifiedAt <= receipt.backlogVerifiedAt &&
          receipt.backlogVerifiedAt <= receipt.completedAt && receipt.completedAt <= now)) continue;
    const events = history(source.correlationId).filter((e): e is Record<string, unknown> =>
      !!e && typeof e === 'object' && 'event' in e && e.event === 'tracked_master_input_completion');
    const e = events[0];
    if (!e || events.length !== 1 || e.productSku !== sku || e.artworkSku !== binding.artworkSku ||
        e.productGid !== binding.productId || e.key !== receipt.key || e.completedAt !== receipt.completedAt ||
        e.verificationDigest !== receipt.verificationDigest || e.firstVerifiedAt !== receipt.firstVerifiedAt ||
        e.backlogVerifiedAt !== receipt.backlogVerifiedAt || typeof e.sourceRow !== 'number' ||
        !Number.isSafeInteger(e.sourceRow) || e.sourceRow < 12) continue;
    bindings.set(sku, { artworkSku: binding.artworkSku, rowNumber: e.sourceRow });
  }
  return bindings;
}
