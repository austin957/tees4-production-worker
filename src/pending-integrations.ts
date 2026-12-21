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
