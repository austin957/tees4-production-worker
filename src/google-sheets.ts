import { guardUnattendedRequest } from './production-schedule.js';
import { GoogleAuth } from 'google-auth-library';
import { artworkDeadline, ArtworkReadRetry, artworkRetryAfter, googleArtworkAuthOptions, retryArtworkRead } from './artwork-network.js';
import { integer, object, onlyKeys, requiredText } from './config.js';
import { WorkerError } from './model.js';
import { masterInput, parseArtworkSelection, productionArtworkFromRows } from './sheets.js';
import type { ProductionArtwork } from './model.js';
import type { SupervisedSourceRow } from './mockupify-writer-model.js';
import type { MockupifySourceRow } from './mockupify-planning.js';
import type { GoogleSheetsAdapter } from './sheets.js';

export const sheetsReadOnlyScope = 'https://www.googleapis.com/auth/spreadsheets.readonly';

const mappedHeaders = {
  A: 'Artwork Name',
  B: 'Product Title',
  C: 'Product Description',
  D: 'Vendor',
  E: 'Product / garment selection',
  F: 'Colors',
  G: 'Tags',
  H: 'Product SKU',
  K: 'Artwork SKU',
};

function columnIndex(column: string): number {
  return [...column].reduce((index, letter) => index * 26 + letter.charCodeAt(0) - 64, 0) - 1;
}

export interface SheetEligibilityPolicy {
  headerRow: number;
  eligibility: { column: string; header: string; allowedValues: (string | boolean)[] };
  columnHeaders: typeof mappedHeaders;
}

export function parseSheetPolicy(input: unknown): SheetEligibilityPolicy {
  const raw = object(input, 'Sheet policy');
  onlyKeys(raw, ['headerRow', 'eligibility', 'columnHeaders'], 'Sheet policy');
  const eligibility = object(raw.eligibility, 'Eligibility policy');
  onlyKeys(eligibility, ['column', 'header', 'allowedValues'], 'Eligibility policy');
  const column = requiredText(eligibility.column, 'Eligibility column');
  if (!/^[A-Z]{1,3}$/.test(column) || Object.hasOwn(mappedHeaders, column)) {
    throw new WorkerError('INVALID_SHEET_POLICY', 'Choose a dedicated eligibility column outside the mapped production fields.');
  }
  const header = requiredText(eligibility.header, 'Eligibility header');
  if (!Array.isArray(eligibility.allowedValues) || eligibility.allowedValues.length === 0) {
    throw new WorkerError('INVALID_SHEET_POLICY', 'Supply one or more explicit eligible values.');
  }
  const allowedValues = eligibility.allowedValues.map((value: unknown) =>
    typeof value === 'boolean' ? value : requiredText(value, 'Eligible value'));
  const columnHeaders = { ...mappedHeaders };
  if (raw.columnHeaders !== undefined) {
    const overrides = object(raw.columnHeaders, 'Column header overrides');
    onlyKeys(overrides, Object.keys(mappedHeaders), 'Column header overrides');
    for (const key of Object.keys(mappedHeaders) as (keyof typeof mappedHeaders)[]) {
      if (Object.hasOwn(overrides, key)) columnHeaders[key] = requiredText(overrides[key], `Column ${key} header`);
    }
  }
  if (new Set([...Object.values(columnHeaders), header]).size !== Object.keys(columnHeaders).length + 1) {
    throw new WorkerError('INVALID_SHEET_POLICY', 'Mapped column headers and the eligibility header must be distinct.');
  }
  return { headerRow: integer(raw.headerRow, 'Header row', 1, 1_000_000), eligibility: { column, header, allowedValues }, columnHeaders };
}

type ReadValues = (url: URL) => Promise<unknown>;

function authenticatedReader(): ReadValues {
  const auth = new GoogleAuth({ scopes: [sheetsReadOnlyScope], clientOptions: googleArtworkAuthOptions });
  return async url => {
    guardUnattendedRequest();
    let client;
    try {
      client = await auth.getClient();
    } catch {
      throw new WorkerError('GOOGLE_AUTH_UNAVAILABLE', 'Google Application Default Credentials could not be loaded.');
    }
    guardUnattendedRequest();
    try {
      const response = await client.request({ url: url.toString(), method: 'GET', timeout: 15_000 });
      return response.data;
    } catch (error) {
      const status = (error as { response?: { status?: number } } | undefined)?.response?.status;
      if (status === 401 || status === 403 || status === 404) {
        throw new WorkerError('GOOGLE_SHEETS_ACCESS', 'Sheets API access failed. Check the read-only scope, API enablement, spreadsheet sharing, and network access.');
      }
      throw new WorkerError('GOOGLE_SHEETS_READ', 'The Google Sheets values request failed.');
    }
  };
}

export function authenticatedSheetsReader(
  auth: Pick<GoogleAuth, 'getClient'> = new GoogleAuth({ scopes: [sheetsReadOnlyScope], clientOptions: googleArtworkAuthOptions }),
  timeoutMs = 20_000, sleep?: (delay: number) => Promise<void>,
): ReadValues {
  return url => retryArtworkRead(async () => {
    let stage = 'AUTH';
    try {
      return await artworkDeadline(timeoutMs, new WorkerError('GOOGLE_SHEETS_TIMEOUT',
        'Sheets authentication, headers, or response exceeded its deadline.', true), async signal => {
        guardUnattendedRequest();
        const client = await auth.getClient();
        signal.throwIfAborted();
        guardUnattendedRequest();
        stage = 'READ';
        const response = await client.request({ url: url.toString(), method: 'GET', timeout: timeoutMs, signal, retry: false });
        return response.data;
      });
    } catch (error) {
      if (error instanceof WorkerError) throw error;
      const response = (error as { response?: { status?: number; headers?: Headers } } | undefined)?.response;
      const status = response?.status;
      if (status === 401 || status === 403 || status === 404) {
        throw new WorkerError('GOOGLE_SHEETS_ACCESS', 'Check Sheets scopes, spreadsheet sharing, and API enablement.');
      }
      if (status === undefined || status === 408 || status === 429 || status >= 500) {
        throw new ArtworkReadRetry(stage === 'AUTH' ? 'GOOGLE_AUTH_UNAVAILABLE' : 'GOOGLE_SHEETS_TRANSIENT',
          'Sheets could not complete the authenticated read. Check the Google connection.',
          artworkRetryAfter(response?.headers?.get?.('Retry-After') ?? null));
      }
      // Preserve the HTTP status and request phase for diagnostics without emitting
      // credentials, full URLs, spreadsheet IDs, or response bodies.
      throw new WorkerError('GOOGLE_SHEETS_READ',
        `The Google Sheets values request failed (HTTP ${status ?? 'unknown'}, stage ${stage}).`);
    }
  }, 3, sleep);
}

async function readSheetRows(
  source: { spreadsheetId: string; tab: string }, start: string, end: string, headerRow: number,
  expectedHeaders: [string, string | readonly string[]][], readValues: ReadValues,
) {
  const tab = `'${source.tab.replaceAll("'", "''")}'`;
  const range = `${tab}!${start}${headerRow}:${end}`;
  const url = new URL(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(source.spreadsheetId)}/values/${encodeURIComponent(range)}`);
  // Keep the exact displayed SKU strings, including zeros supplied by a cell's number format.
  url.search = new URLSearchParams({ majorDimension: 'ROWS', valueRenderOption: 'FORMATTED_VALUE' }).toString();
  const data = object(await readValues(url), 'Sheets values response');
  if (!Array.isArray(data.values) || !Array.isArray(data.values[0])) {
    throw new WorkerError('SHEET_HEADER_MISMATCH', 'The configured Master Input header row was not returned.');
  }
  const [header, ...rows] = data.values as unknown[];
  const headers = header as unknown[];
  for (const [column, expected] of expectedHeaders) {
    const index = columnIndex(column) - columnIndex(start);
    const allowed = typeof expected === 'string' ? [expected] : expected;
    const matches = (value: unknown) => typeof value === 'string' && allowed.includes(value);
    if (!matches(headers[index]) || headers.filter(matches).length !== 1) {
      throw new WorkerError('SHEET_HEADER_MISMATCH', `Master Input column ${column} must contain a unique header matching ${allowed.map(label => `"${label}"`).join(' or ')}.`);
    }
  }
  return rows.map((cells, offset) => ({ rowNumber: headerRow + offset + 1, cells }));
}

export function googleSheets(policy: SheetEligibilityPolicy, readValues = authenticatedReader()): GoogleSheetsAdapter {
  return {
    readRows(source) {
      const end = columnIndex(policy.eligibility.column) > columnIndex('K') ? policy.eligibility.column : 'K';
      return readSheetRows(source, 'A', end, policy.headerRow,
        [...Object.entries(policy.columnHeaders), [policy.eligibility.column, policy.eligibility.header]], readValues);
    },
  };
}

export interface MasterInputSkuRow {
  rowNumber: number;
  productSku: string | null;
  artworkSku: string | null;
}

function displayedText(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') {
    throw new WorkerError('INVALID_SHEET_ROW', 'Master Input text cells must be returned as exact displayed strings.');
  }
  return value;
}

async function readMasterInputSkuCells(headerRow: number, readValues: ReadValues, includeCompletion: boolean) {
  const headers: [string, string][] = [['H', mappedHeaders.H], ['K', mappedHeaders.K]];
  if (includeCompletion) headers.push(['I', 'Tees-4 Completed']);
  const rows = await readSheetRows(masterInput, 'H', 'K', headerRow, headers, readValues);
  return rows.map(({ rowNumber, cells }) => {
    if (!Array.isArray(cells)) throw new WorkerError('INVALID_SHEET_ROW', 'Sheets returned a data row with invalid cells.');
    return { row: { rowNumber, productSku: displayedText(cells[0]), artworkSku: displayedText(cells[3]) }, completion: cells[1] };
  });
}

export async function readMasterInputSkuRows(headerRow: number, readValues = authenticatedReader()): Promise<MasterInputSkuRow[]> {
  return (await readMasterInputSkuCells(headerRow, readValues, false)).map(({ row }) => row);
}

export interface MasterInputProductionRow extends MasterInputSkuRow {
  completion: string | null;
}

export async function readMasterInputProductionRows(headerRow: number, readValues = authenticatedReader()): Promise<MasterInputProductionRow[]> {
  const rows = await readMasterInputSkuCells(headerRow, readValues, true);
  return rows.map(({ row, completion }) => ({ ...row, completion: displayedText(completion) }));
}

export async function readMasterInputMockupifyRows(
  headerRow: number, garmentHeader: string, readValues = authenticatedReader(),
): Promise<MockupifySourceRow[]> {
  const rows = await readSheetRows(masterInput, 'E', 'K', headerRow, [
    ['E', garmentHeader], ['F', mappedHeaders.F], ['H', mappedHeaders.H], ['K', mappedHeaders.K],
  ], readValues);
  return rows.map(({ rowNumber, cells }) => {
    if (!Array.isArray(cells)) throw new WorkerError('INVALID_SHEET_ROW', 'Sheets returned a data row with invalid cells.');
    return {
      sourceRow: rowNumber, garment: displayedText(cells[0]), colors: displayedText(cells[1]),
      productSku: displayedText(cells[3]), artworkSku: displayedText(cells[6]),
    };
  });
}

export async function readMasterInputSupervisedRows(
  headerRow = 1, garmentHeader = 'Product', readValues = authenticatedReader(),
): Promise<SupervisedSourceRow[]> {
  return (await readMasterInputArtworkRows(headerRow, garmentHeader, readValues, false))
    .map(({ notes: _notes, ...row }) => row);
}

export type ArtworkLedgerCredit = { artworkId: string | null; contributor: string | null; designer: string | null };
export type MasterInputArtworkRow = SupervisedSourceRow & { notes: string | null; ledgerCredits?: ArtworkLedgerCredit[] };

export async function readMasterInputArtworkCreditRows(headerRow = 1, garmentHeader = 'Product', readValues = authenticatedReader()) {
  const [rows, ledger] = await Promise.all([
    readMasterInputArtworkRows(headerRow, garmentHeader, readValues),
    readSheetRows({ ...masterInput, tab: 'Artwork Production Ledger' }, 'A', 'G', 1,
      [['B', 'Artwork ID'], ['D', 'Artwork SKU'], ['F', 'Contributor ID'], ['G', 'Designer Name']], readValues),
  ]);
  const bySku = new Map<string, ArtworkLedgerCredit[]>();
  for (const { cells } of ledger) {
    if (!Array.isArray(cells)) throw new WorkerError('INVALID_SHEET_ROW', 'The artwork ledger returned an invalid row.');
    const sku = displayedText(cells[3]);
    if (!sku) continue;
    const credits = bySku.get(sku) ?? [];
    credits.push({ artworkId: displayedText(cells[1]), contributor: displayedText(cells[5]), designer: displayedText(cells[6]) });
    bySku.set(sku, credits);
  }
  return rows.map(row => ({ ...row, ledgerCredits: bySku.get(row.artworkSku ?? '') ?? [] }));
}

export async function readMasterInputArtworkRows(
  headerRow = 1, garmentHeader = 'Product', readValues = authenticatedReader(), includeNotes = true,
): Promise<MasterInputArtworkRow[]> {
  const headers: [string, string | readonly string[]][] = Object.entries({
    ...mappedHeaders,
    A: ['Artwork Name(From Google Drive)', mappedHeaders.A],
    E: garmentHeader,
    I: 'Tees-4 Completed',
  });
  if (includeNotes) headers.push(['P', 'Notes']);
  const rows = await readSheetRows(masterInput, 'A', includeNotes ? 'P' : 'K', headerRow, headers, readValues);
  return rows.map(({ rowNumber, cells }) => {
    if (!Array.isArray(cells)) throw new WorkerError('INVALID_SHEET_ROW', 'Sheets returned a data row with invalid cells.');
    return {
      sourceRow: rowNumber, sheetArtworkName: displayedText(cells[0]), title: displayedText(cells[1]),
      description: displayedText(cells[2]), vendor: displayedText(cells[3]), garment: displayedText(cells[4]),
      rawColors: displayedText(cells[5]), tags: displayedText(cells[6]), productSku: displayedText(cells[7]),
      completion: displayedText(cells[8]), artworkSku: displayedText(cells[10]), notes: includeNotes ? displayedText(cells[15]) : null,
    };
  });
}

export interface MasterInputArtworkSourceRow extends MasterInputSkuRow {
  artworkName: string | null;
  description: string | null;
  vendor: string | null;
  notes: string | null;
}

export async function readMasterInputArtworkSourceRows(headerRow = 1, readValues = authenticatedReader()): Promise<MasterInputArtworkSourceRow[]> {
  const rows = await readSheetRows(masterInput, 'A', 'P', headerRow, [
    ['A', ['Artwork Name(From Google Drive)', mappedHeaders.A]], ['C', mappedHeaders.C], ['D', mappedHeaders.D],
    ['H', mappedHeaders.H], ['K', mappedHeaders.K], ['P', 'Notes'],
  ], readValues);
  return rows.flatMap(({ rowNumber, cells }) => {
    if (!Array.isArray(cells)) throw new WorkerError('INVALID_SHEET_ROW', 'Sheets returned a data row with invalid cells.');
    const row = { rowNumber, artworkName: displayedText(cells[0]), description: displayedText(cells[2]), vendor: displayedText(cells[3]),
      productSku: displayedText(cells[7]), artworkSku: displayedText(cells[10]), notes: displayedText(cells[15]) };
    return row.artworkName || row.productSku || row.artworkSku || row.notes ? [row] : [];
  });
}

export interface MasterInputMatchRow extends MasterInputSkuRow {
  title: string | null;
  vendor: string | null;
  garment: string | null;
  colors: string | null;
  tags: string | null;
  completion: string | null;
}

export async function readMasterInputMatchRows(headerRow: number, readValues = authenticatedReader()): Promise<MasterInputMatchRow[]> {
  const rows = await readSheetRows(masterInput, 'B', 'K', headerRow, [
    ['B', mappedHeaders.B], ['D', mappedHeaders.D], ['E', mappedHeaders.E], ['F', mappedHeaders.F],
    ['G', mappedHeaders.G], ['H', mappedHeaders.H], ['I', 'Tees-4 Completed'], ['K', mappedHeaders.K],
  ], readValues);
  return rows.flatMap(({ rowNumber, cells }) => {
    if (!Array.isArray(cells)) throw new WorkerError('INVALID_SHEET_ROW', 'Sheets returned a data row with invalid cells.');
    const row = {
      rowNumber, title: displayedText(cells[0]), vendor: displayedText(cells[2]), garment: displayedText(cells[3]),
      colors: displayedText(cells[4]), tags: displayedText(cells[5]), productSku: displayedText(cells[6]),
      completion: displayedText(cells[7]), artworkSku: displayedText(cells[9]),
    };
    return Object.values(row).some(value => typeof value === 'string') ? [row] : [];
  });
}

interface SheetPreview {
  status: 'ready' | 'review_required' | 'no_eligible_rows' | 'artwork_not_found';
  artworkSku: string;
  artwork: ProductionArtwork | null;
  rows: { rowNumber: number; status: 'eligible' | 'ineligible' | 'review_required'; code?: string; message?: string }[];
}

export async function previewSheetArtwork(input: unknown, policy: SheetEligibilityPolicy, sheets: GoogleSheetsAdapter): Promise<SheetPreview> {
  const selection = parseArtworkSelection(input);
  const { artworkSku } = selection;
  const rows = (await sheets.readRows(masterInput)).map(entry => {
    const row = object(entry, 'Sheet data row');
    if (!Array.isArray(row.cells)) throw new WorkerError('INVALID_SHEET_ROW', 'Sheets returned a data row with invalid cells.');
    return { rowNumber: integer(row.rowNumber, 'Sheet row number', 1, Number.MAX_SAFE_INTEGER), cells: row.cells as unknown[] };
  });
  const occurrences = new Map<string, number[]>();
  for (const row of rows) {
    const sku = row.cells[7];
    if (typeof sku !== 'string' || !sku) continue;
    const rowNumbers = occurrences.get(sku) ?? [];
    rowNumbers.push(row.rowNumber);
    occurrences.set(sku, rowNumbers);
  }

  const preview: SheetPreview = { status: 'artwork_not_found', artworkSku, artwork: null, rows: [] };
  const selected = rows.filter(row => row.cells[10] === artworkSku);
  if (!selected.length) return preview;
  const accepted: typeof rows = [];
  const eligibilityIndex = columnIndex(policy.eligibility.column);
  for (const row of selected) {
    const value = row.cells[eligibilityIndex];
    if ((typeof value !== 'string' && typeof value !== 'boolean')
      || !policy.eligibility.allowedValues.includes(value)) {
      preview.rows.push({ rowNumber: row.rowNumber, status: 'ineligible', code: 'ELIGIBILITY_NOT_CONFIRMED' });
      continue;
    }
    const cells = Array.from({ length: 11 }, (_, index) => row.cells[index] ?? '');
    try {
      const conflicts = typeof cells[7] === 'string' ? occurrences.get(cells[7]) : undefined;
      if (conflicts && conflicts.length > 1) {
        throw new WorkerError('DUPLICATE_PRODUCT_SKU', `The Product SKU also appears on another row (rows ${conflicts.join(', ')}).`);
      }
      productionArtworkFromRows(selection, [{ rowNumber: row.rowNumber, cells }]);
      accepted.push({ rowNumber: row.rowNumber, cells });
      preview.rows.push({ rowNumber: row.rowNumber, status: 'eligible' });
    } catch (error) {
      if (!(error instanceof WorkerError)) throw error;
      preview.rows.push({ rowNumber: row.rowNumber, status: 'review_required', code: error.code, message: error.message });
    }
  }
  if (accepted.length) {
    try {
      preview.artwork = productionArtworkFromRows(selection, accepted);
    } catch (error) {
      if (!(error instanceof WorkerError)) throw error;
      for (const row of preview.rows.filter(row => row.status === 'eligible')) {
        row.status = 'review_required';
        row.code = error.code;
        row.message = error.message;
      }
    }
  }
  preview.status = preview.rows.some(row => row.status === 'review_required') ? 'review_required'
    : preview.artwork ? 'ready' : 'no_eligible_rows';
  return preview;
}
