import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { GoogleAuth } from 'google-auth-library';
import { WorkerError } from './model.js';
import { guardUnattendedRequest } from './production-schedule.js';
import { masterInput } from './sheets.js';

// This spreadsheet-scoped ID is shared with the Affiliate Portal. Sheets rejects a duplicate ID.
const id = 2_147_483_647;
const key = 'tees4_master_input_lock_v1';
const ownerPattern = /^(worker|artwork|affiliate):([0-9]{13}):[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
type Role = 'worker' | 'artwork';
type Metadata = { metadataId: number; metadataKey: string; metadataValue: string };
type Call = <T>(endpoint: string, data: object, signal?: AbortSignal) => Promise<T>;
type WriteState = { pending: number; uncertain: boolean; owner: string; call: Call };
const writes = new AsyncLocalStorage<WriteState>();

export function assertCoordinatedGroup() {
  const state = writes.getStore();
  if (!state || state.uncertain) throw new WorkerError('MASTER_INPUT_COORDINATION_CONFLICT', 'Require active workbook coordination.');
}

export async function verifyReadOwner(signal: AbortSignal) {
  const state = writes.getStore();
  if (!state || !state.owner.startsWith('worker:') || state.pending || state.uncertain) throw malformed();
  signal.throwIfAborted();
  const record = await state.call<Metadata>('/developerMetadata/' + id, {}, signal);
  signal.throwIfAborted();
  if (!ownerMatch(record) || record.metadataValue !== state.owner || state.pending || state.uncertain) throw malformed();
}

function malformed() {
  return new WorkerError('MASTER_INPUT_COORDINATION_CONFLICT', 'The reserved workbook metadata ID has an unrecognized identity.');
}
function ownerMatch(record: Metadata | undefined) {
  return record?.metadataId === id && record.metadataKey === key && typeof record.metadataValue === 'string'
    ? record.metadataValue.match(ownerPattern) : null;
}

function matches(metadataValue?: string) {
  return { developerMetadataLookup: { metadataId: id, ...(metadataValue === undefined ? {} : { metadataKey: key, metadataValue }) } };
}

export async function withMasterInputCoordination<T>(role: Role, run: () => Promise<T>, call: Call = authenticatedCoordinationCall()) {
  const owner = [role, Date.now(), randomUUID()].join(':');
  const record = { metadataId: id, metadataKey: key, metadataValue: owner, visibility: 'DOCUMENT', location: { spreadsheet: true } };
  guardUnattendedRequest();
  try {
    const response = await call<{ replies?: { createDeveloperMetadata?: { developerMetadata?: Metadata } }[] }>(':batchUpdate', {
      requests: [{ createDeveloperMetadata: { developerMetadata: record } }],
    });
    if (!ownerMatch(response.replies?.[0]?.createDeveloperMetadata?.developerMetadata) ||
        response.replies?.[0]?.createDeveloperMetadata?.developerMetadata?.metadataValue !== owner) throw malformed();
  } catch {
    // Reject duplicate acquisitions and reconcile a lost acknowledgement without another create.
    const result = await call<{ matchedDeveloperMetadata?: { developerMetadata?: Metadata }[] }>('/developerMetadata:search', {
      dataFilters: [matches()],
    }).catch(() => {
      throw new WorkerError('MASTER_INPUT_COORDINATION_UNKNOWN', 'Workbook lock acquisition could not be verified.');
    });
    const entries = result.matchedDeveloperMetadata ?? [];
    if (!entries.length) throw new WorkerError('MASTER_INPUT_COORDINATION_UNKNOWN', 'Workbook lock acquisition could not be verified.');
    const existing = entries[0]?.developerMetadata;
    const identity = ownerMatch(existing);
    if (entries.length !== 1 || !identity) throw malformed();
    if (existing!.metadataValue !== owner) {
      return { acquired: false as const, holder: identity[1], heldSince: Number(identity[2]) };
    }
  }

  const state = { pending: 0, uncertain: false, owner, call };
  try {
    return { acquired: true as const, value: await writes.run(state, async () => {
      guardUnattendedRequest();
      return run();
    }) };
  } finally {
    if (state.uncertain || state.pending) {
      // A Sheets write can still commit after its client stops waiting. Keep later writers fenced.
      throw new WorkerError('MASTER_INPUT_COORDINATION_WRITE_UNCERTAIN', 'Workbook lock retained. Reconcile the earlier Sheets write before clearing it.');
    }
    try {
      const released = await call<{ replies?: { deleteDeveloperMetadata?: { deletedDeveloperMetadata?: Metadata[] } }[] }>(':batchUpdate', {
        requests: [{ deleteDeveloperMetadata: { dataFilter: matches(owner) } }],
      });
      const records = released.replies?.[0]?.deleteDeveloperMetadata?.deletedDeveloperMetadata;
      if (records?.length !== 1 || !ownerMatch(records[0]) || records[0]?.metadataValue !== owner) throw malformed();
    } catch {
      throw new WorkerError('MASTER_INPUT_COORDINATION_RELEASE_UNKNOWN', 'Workbook lock release could not be verified. Inspect the current owner before recovery.');
    }
  }
}

export async function trackCoordinatedWorkbookWrite<T>(write: () => Promise<T>): Promise<T> {
  const state = writes.getStore();
  if (!state) return write();
  state.pending++;
  try { return await write(); }
  catch (error) {
    state.uncertain = true;
    throw error;
  } finally { state.pending--; }
}

function authenticatedCoordinationCall(): Call {
  const auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/spreadsheets'] });
  const url = 'https://sheets.googleapis.com/v4/spreadsheets/' + encodeURIComponent(masterInput.spreadsheetId);
  // Reuse the client acquired for coordination. No second credential lookup on recovery.
  let existing: ReturnType<typeof auth.getClient> | undefined;
  return async <T>(endpoint: string, data: object, signal?: AbortSignal) => {
    const client = await (existing ??= auth.getClient());
    if (signal) {
      signal.throwIfAborted();
      return (await client.request<T>({ url: url + endpoint, method: 'GET', signal, timeout: 4000, retry: false })).data;
    }
    return (await client.request<T>({ url: url + endpoint, method: 'POST', data, timeout: 30_000, retry: false })).data;
  };
}
