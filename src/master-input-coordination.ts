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
type Metadata = { metadataId: number; metadataKey: string; metadataValue: string;
  visibility?: string; location?: { locationType?: string; spreadsheet?: boolean } };
type Call = <T>(endpoint: string, data: object) => Promise<T>;
type ArtworkDurability = {
  recordOwner: (owner: string) => void;
  recordWorkbookWrite: (owner: string) => void;
  writesSettled: (owner: string) => boolean;
};
type WriteState = { pending: number; uncertain: boolean; beforeWrite?: () => void };
const writes = new AsyncLocalStorage<WriteState>();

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

async function readOwner(call: Call) {
  const response = await call<{ matchedDeveloperMetadata?: { developerMetadata?: Metadata }[] }>('/developerMetadata:search', {
    dataFilters: [matches()],
  }).catch(() => {
    throw new WorkerError('MASTER_INPUT_COORDINATION_UNKNOWN', 'Workbook lock ownership could not be verified.');
  });
  const entries = response.matchedDeveloperMetadata ?? [];
  const record = entries[0]?.developerMetadata;
  if (entries.length && (entries.length !== 1 || !ownerMatch(record))) throw malformed();
  return record;
}

async function deleteOwner(call: Call, owner: string) {
  const result = await call<{ replies?: { deleteDeveloperMetadata?: { deletedDeveloperMetadata?: Metadata[] } }[] }>(':batchUpdate', {
    requests: [{ deleteDeveloperMetadata: { dataFilter: matches(owner) } }],
  });
  const records = result.replies?.[0]?.deleteDeveloperMetadata?.deletedDeveloperMetadata;
  if (records?.length !== 1 || !ownerMatch(records[0]) || records[0]?.metadataValue !== owner) throw malformed();
}

function isScopedArtworkOwner(record: Metadata | undefined): record is Metadata {
  return ownerMatch(record)?.[1] === 'artwork' && record?.visibility === 'DOCUMENT' &&
    record.location?.spreadsheet === true && record.location.locationType === 'SPREADSHEET';
}

export async function recoverArtworkWorkbookOwner(reconcile: (owner: string) => Promise<boolean>,
  call: Call = authenticatedCoordinationCall()) {
  guardUnattendedRequest();
  const record = await readOwner(call);
  if (!isScopedArtworkOwner(record) || !await reconcile(record.metadataValue)) return false;
  const current = await readOwner(call);
  if (!isScopedArtworkOwner(current) || current.metadataValue !== record.metadataValue) return false;
  guardUnattendedRequest();
  // An ambiguous delete is reconciled by readback, never by repeating the request.
  await deleteOwner(call, record.metadataValue).catch(() => {});
  return (await readOwner(call))?.metadataValue !== record.metadataValue;
}

export async function withMasterInputCoordination<T>(role: Role, run: (owner: string) => Promise<T>,
  call: Call = authenticatedCoordinationCall(), durability?: ArtworkDurability) {
  const owner = [role, Date.now(), randomUUID()].join(':');
  const record = { metadataId: id, metadataKey: key, metadataValue: owner, visibility: 'DOCUMENT', location: { spreadsheet: true } };
  guardUnattendedRequest();
  durability?.recordOwner(owner);
  try {
    const response = await call<{ replies?: { createDeveloperMetadata?: { developerMetadata?: Metadata } }[] }>(':batchUpdate', {
      requests: [{ createDeveloperMetadata: { developerMetadata: record } }],
    });
    if (!ownerMatch(response.replies?.[0]?.createDeveloperMetadata?.developerMetadata) ||
        response.replies?.[0]?.createDeveloperMetadata?.developerMetadata?.metadataValue !== owner) throw malformed();
  } catch {
    // Reject duplicate acquisitions and reconcile a lost acknowledgement without another create.
    const existing = await readOwner(call);
    if (!existing) throw new WorkerError('MASTER_INPUT_COORDINATION_UNKNOWN', 'Workbook lock acquisition could not be verified.');
    const identity = ownerMatch(existing)!;
    if (existing.metadataValue !== owner) {
      return { acquired: false as const, holder: identity[1], heldSince: Number(identity[2]) };
    }
  }

  const state: WriteState = { pending: 0, uncertain: false,
    ...(durability ? { beforeWrite: () => durability.recordWorkbookWrite(owner) } : {}) };
  try {
    return { acquired: true as const, value: await writes.run(state, async () => {
      guardUnattendedRequest();
      return run(owner);
    }) };
  } finally {
    if (state.uncertain || state.pending) {
      // A Sheets write can still commit after its client stops waiting. Keep later writers fenced.
      throw new WorkerError('MASTER_INPUT_COORDINATION_WRITE_UNCERTAIN', 'Workbook lock retained. Reconcile the earlier Sheets write before clearing it.');
    }
    if (durability && !durability.writesSettled(owner)) {
      throw new WorkerError('ARTWORK_WORKBOOK_RECOVERY_REQUIRED', 'Workbook lock retained until the scheduled Artwork writes are reconciled.');
    }
    try {
      await deleteOwner(call, owner);
    } catch {
      throw new WorkerError('MASTER_INPUT_COORDINATION_RELEASE_UNKNOWN', 'Workbook lock release could not be verified. Inspect the current owner before recovery.');
    }
  }
}

export async function trackCoordinatedWorkbookWrite<T>(write: () => Promise<T>): Promise<T> {
  const state = writes.getStore();
  if (!state) return write();
  state.pending++;
  try {
    state.beforeWrite?.();
    return await write();
  }
  catch (error) {
    state.uncertain = true;
    throw error;
  } finally { state.pending--; }
}

function authenticatedCoordinationCall(): Call {
  const auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/spreadsheets'] });
  const url = 'https://sheets.googleapis.com/v4/spreadsheets/' + encodeURIComponent(masterInput.spreadsheetId);
  return async <T>(endpoint: string, data: object) => {
    const client = await auth.getClient();
    return (await client.request<T>({ url: url + endpoint, method: 'POST', data, timeout: 30_000, retry: false })).data;
  };
}
