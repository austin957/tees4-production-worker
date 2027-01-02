import { accountFetch, sharedBudget } from './mockupify-account.js';
import { isDeepStrictEqual } from 'node:util';
import { WorkerError } from './model.js';
import { encodeMockupifyDesignMultipart } from './mockupify-design-upload.js';
import { mockupifyRequestDigest, sha256 } from './mockupify-writer-model.js';
import type { MockupifyPost, SupervisedMockupifyPlan } from './mockupify-writer-model.js';
import { completionReads, mockupifyRetryDelay, parseBatch, parseDesignEvidence, parseExportDetail } from './mockupify-readonly.js';
import { assertDesign } from './mockupify-writer.js';
import { exportGroupIdentity } from './mockupify-export-group-journal.js';
import type { ExportGroup } from './mockupify-export-group-journal.js';
import type { GroupProvider } from './mockupify-export-group.js';
import type { Store } from './store.js';
import { assertExportWindow, assertProductionWindow, unattendedCheckpointReserveMs } from './production-schedule.js';

function hold(): never {
  throw new WorkerError('EXPORT_GROUP_TRANSPORT', 'Require exact authorized parent, request and provider evidence.');
}

function designPlan(plan: SupervisedMockupifyPlan, group: ExportGroup) {
  return { ...plan, correlation: { ...plan.correlation, batchName: group.batchName, designReference: group.designReference } };
}

export function groupedProvider(store: Store, env: NodeJS.ProcessEnv, clock: () => number,
  margin: number, approvedId: string, authorize: () => void, transport: typeof fetch = fetch): GroupProvider {
  const guard = () => {
    if (env.TEES4_SHARED_ARTWORK_EXPORT !== 'true' || !Number.isSafeInteger(margin) || margin < 60 ||
        !/^[a-f0-9]{64}$/.test(approvedId)) hold();
    authorize();
  };
  guard();
  const credential = env.TEES4_MOCKUPIFY_API_KEY;
  const reads = completionReads(env, store, clock, transport === fetch ? accountFetch : transport);
  const journal = store.productionExportGroups();
  return {
    ...reads, mode: 'production',
    reserveDispatch: () => { if (transport === fetch) sharedBudget.reserve(); },
    async verifyDesign(group, plan) {
      guard();
      const designs = await reads.listDesignEvidence(group.batchId!);
      if (designs.length !== 1 || !group.designId || !group.batchId) hold();
      assertDesign(designs[0]!, designPlan(plan, group), group.batchId, group.designId);
    },
    async send(request, png, { group, plans, guard: check, observeHttp }) {
      const op = request.operation;
      const authorized = (previous: 'create_batch' | 'upload_design') =>
        ['acknowledged', 'recovered'].includes(group.claims[previous]?.state ?? '');
      if (group.exportId !== null || group.terminal ||
          (op !== 'create_batch' && (!group.batchId || !authorized('create_batch'))) ||
          (op === 'start_export' && (!group.designId || !authorized('upload_design')))) hold();
      const plan = plans[0];
      const digest = mockupifyRequestDigest(request);
      if (!plan || group.id !== approvedId || exportGroupIdentity(plans) !== approvedId ||
          plans.some(p => p.mode !== 'production') || !credential || !isDeepStrictEqual(group.claims[op]?.request, request)) hold();
      const headers = new Headers({ Authorization: 'Bearer ' + credential, Accept: 'application/json' });
      let body: BodyInit;
      if (op === 'upload_design') {
        if (!png || sha256(Buffer.from(png)) !== plan.artwork.preparedSha256 || request.file.sha256 !== plan.artwork.preparedSha256 ||
            request.path !== '/api/designs/' || !isDeepStrictEqual(request.fields, { ...plan.review.design,
              batch: group.batchId, design_id: group.designReference })) hold();
        const encoded = encodeMockupifyDesignMultipart(request, Buffer.from(png));
        headers.set('Content-Type', encoded.contentType);
        body = encoded.body;
      } else {
        const expected: MockupifyPost = op === 'create_batch'
          ? { operation: op, path: '/api/batches/', json: { name: group.batchName } }
          : { operation: op, path: '/api/exports/', json: { batch: group.batchId!,
              colors: plans.flatMap(p => p.correlation.mockupifyColorIds) } };
        if (!isDeepStrictEqual(expected, request)) hold();
        headers.set('Content-Type', 'application/json');
        body = JSON.stringify(request.json);
      }
      const boundary = () => {
        guard();
        check();
        assertProductionWindow(clock(), unattendedCheckpointReserveMs);
        if (op === 'start_export') assertExportWindow(clock(), margin);
      };
      if (transport === fetch) sharedBudget.checkCooldown();
      journal.beginTransport(group, op, digest, boundary);
      boundary();
      // A single network attempt. Every failure after claiming requires reconciliation.
      observeHttp?.('sending');
      const response = await transport('https://mockupify.io' + request.path,
        { method: 'POST', body, headers, redirect: 'error', signal: AbortSignal.timeout(30_000) });
      observeHttp?.('response', response);
      if (response.status === 429) {
        if (transport === fetch) sharedBudget.limited(response.headers.get('retry-after'));
        const now = clock();
        store.deferMockupifyRequests(now + mockupifyRetryDelay(response.headers.get('retry-after'), 0, now));
      }
      if (response.status !== (op === 'start_export' ? 202 : 201)) hold();
      observeHttp?.('decoding');
      const value: unknown = await response.json();
      observeHttp?.('validating');
      if (op === 'create_batch') {
        const batch = parseBatch(value);
        if (batch.name !== group.batchName || batch.designsCount !== 0) hold();
        return batch.id;
      }
      if (op === 'upload_design') {
        const design = parseDesignEvidence(value);
        assertDesign(design, designPlan(plan, group), group.batchId!);
        return design.id;
      }
      const detail = parseExportDetail(value);
      if (detail.batch?.id !== group.batchId || detail.batch.name !== group.batchName ||
          detail.products.some(row => row.design.id !== group.designId || row.design.designReference !== group.designReference ||
            !plans.some(p => p.correlation.mockupifyTemplateId === row.product.id &&
              isDeepStrictEqual([...p.correlation.mockupifyColorIds].sort(), [...row.colorIds].sort())))) hold();
      return detail.id;
    },
  };
}
