import { GoogleAuth } from 'google-auth-library';
import { WorkerError } from './model.js';
import { masterInput } from './sheets.js';

/**
 * Only call this after the production orchestrator has independently verified
 * the Shopify build. Successful Mockupify POST alone is NOT completion proof.
 */
export interface VerifiedBuildCompletion {
  sourceRow: number;
  productSku: string;
  artworkSku: string;
  shopifyProductGid: string;
  verificationReference: string;
  verifiedVariants: number;
  unpublished: true;
}

export function assertBuildCompletion(input: VerifiedBuildCompletion): void {
  if (!Number.isSafeInteger(input.sourceRow) || input.sourceRow <= 1 ||
      !input.productSku?.trim() || !input.artworkSku?.trim() ||
      !/^gid:\/\/shopify\/Product\/\d+$/.test(input.shopifyProductGid) ||
      !input.verificationReference?.trim() ||
      !Number.isSafeInteger(input.verifiedVariants) || input.verifiedVariants < 1 ||
      input.unpublished !== true) {
    throw new WorkerError('MASTER_INPUT_COMPLETION_NOT_VERIFIED',
      'Require a verified, unpublished Shopify product and exact source row before completion.');
  }
}

export interface CompletionValues {
  get(range: string): Promise<unknown[][]>;
  put(range: string, value: string): Promise<void>;
}

/** Keep all mutations inside a narrow, injected adapter for testability. */
export async function completeMasterInputRow(
  completion: VerifiedBuildCompletion, values: CompletionValues,
): Promise<'already_complete' | 'marked_complete'> {
  assertBuildCompletion(completion);
  const { sourceRow, productSku, artworkSku } = completion;
  const range = `'Master Input'!H${sourceRow}:K${sourceRow}`;
  const cells = (await values.get(range))[0];
  if (!cells || cells[0] !== productSku || cells[3] !== artworkSku) {
    throw new WorkerError('MASTER_INPUT_COMPLETION_ROW_CHANGED',
      'The physical Master Input row no longer has the exact verified product and artwork SKUs.');
  }
  if (cells[1] === 'Yes') return 'already_complete';
  if (cells[1] !== '' && cells[1] !== null && cells[1] !== undefined) {
    throw new WorkerError('MASTER_INPUT_COMPLETION_CONFLICT',
      'Completion cell is not empty; preserve the existing value for review.');
  }
  await values.put(`'Master Input'!I${sourceRow}`, 'Yes');
  const after = (await values.get(range))[0];
  if (!after || after[0] !== productSku || after[1] !== 'Yes' || after[3] !== artworkSku) {
    throw new WorkerError('MASTER_INPUT_COMPLETION_WRITE_UNVERIFIED',
      'Sheets did not confirm the expected completion value and row identity.');
  }
  return 'marked_complete';
}

/** Explicit opt-in Sheets writer: never invoked by admission or Mockupify export POST. */
export function authenticatedCompletionValues(): CompletionValues {
  const auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/spreadsheets'] });
  const urlFor = (range: string) =>
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(masterInput.spreadsheetId)}/values/${encodeURIComponent(range)}`;
  return {
    async get(range) {
      const client = await auth.getClient();
      const response = await client.request<{ values?: unknown[][] }>({
        url: urlFor(range), method: 'GET', timeout: 30_000,
        params: { valueRenderOption: 'FORMATTED_VALUE' },
      });
      return response.data.values ?? [];
    },
    async put(range, value) {
      const client = await auth.getClient();
      await client.request({
        url: urlFor(range), method: 'PUT', timeout: 30_000,
        params: { valueInputOption: 'RAW' },
        data: { range, majorDimension: 'ROWS', values: [[value]] },
      });
    },
  };
}
