import { isDeepStrictEqual } from 'node:util';
import { encodeMockupifyDesignMultipart } from './mockupify-design-upload.js';
import type { GroupProvider } from './mockupify-export-group.js';
import { mockupifyOrigin, mockupifyReadOnly, mockupifyRetryDelay, parseBatch, parseDesignEvidence, parseExportDetail } from './mockupify-readonly.js';
import { assertDesign } from './mockupify-writer.js';
import { mockupifyRequestDigest, sha256 } from './mockupify-writer-model.js';
import type { SupervisedMockupifyPlan } from './mockupify-writer-model.js';
import { WorkerError } from './model.js';
import { guardUnattendedRequest } from './production-schedule.js';
import type { Store } from './store.js';

export function groupDesignPlan(plan: SupervisedMockupifyPlan, group: { batchName: string; designReference: string }) {
  return { ...plan, correlation: { ...plan.correlation, batchName: group.batchName, designReference: group.designReference } };
}

export function mockupifyGroupProvider(env: NodeJS.ProcessEnv, store: Pick<Store, 'reserveMockupifyRead' | 'deferMockupifyRequests'>,
  clock = Date.now, transport = fetch) {
  const rateLimit = (response: Response) => {
    if (response.status === 429) {
      const now = clock();
      store.deferMockupifyRequests(Math.min(Number.MAX_SAFE_INTEGER, now + mockupifyRetryDelay(response.headers.get('Retry-After'), 0, now)));
    }
    return response;
  };
  const reads = mockupifyReadOnly(env, async (input, init) => {
    store.reserveMockupifyRead(clock());
    return rateLimit(await transport(input, init));
  });
  const reject = (): never => { throw new WorkerError('EXPORT_GROUP_PROVIDER_CONTRACT', 'Mockupify did not confirm the exact grouped request and identity.'); };

  return { ...reads, mode: 'production' as const,
    async verifyDesign(group: Parameters<NonNullable<GroupProvider['verifyDesign']>>[0], plan: SupervisedMockupifyPlan) {
      const designs = await reads.listDesignEvidence(group.batchId!);
      if (designs.length !== 1) reject();
      assertDesign(designs[0]!, groupDesignPlan(plan, group), group.batchId!, group.designId!);
    },
    async send(...[request, png, { group, plans, guard }]: Parameters<GroupProvider['send']>) {
      const claim = group.claims[request.operation];
      if (!claim || claim.state !== 'dispatching' || claim.requestDigest !== mockupifyRequestDigest(request) ||
          claim.budgetSequence === undefined || plans.length !== 2 ||
          new Set(plans.map(plan => plan.correlation.mockupifyTemplateId)).size !== 2) reject();
      const plan = groupDesignPlan(plans[0]!, group);
      let contentType = 'application/json';
      let body: BodyInit;
      if (request.operation === 'upload_design') {
        const { batch, design_id, ...fields } = request.fields;
        if (request.path !== '/api/designs/' || batch !== group.batchId || design_id !== group.designReference ||
            !isDeepStrictEqual(fields, plan.review.design) || !png || sha256(png) !== plan.artwork.preparedSha256 ||
            request.file.sha256 !== plan.artwork.preparedSha256 || request.file.name !== 'review.png' || request.file.type !== 'image/png') reject();
        ({ contentType, body } = encodeMockupifyDesignMultipart(request, Buffer.from(png!)));
      } else if (request.operation === 'create_batch') {
        if (request.path !== '/api/batches/' || !isDeepStrictEqual(request.json, { name: group.batchName })) reject();
        body = JSON.stringify(request.json);
      } else {
        const colors = plans.flatMap(child => child.correlation.mockupifyColorIds);
        if (request.path !== '/api/exports/' || group.batchId === null || group.designId === null ||
            colors.length < 2 || colors.length > 500 || colors.some(id => !Number.isSafeInteger(id) || id < 1) ||
            new Set(colors).size !== colors.length || !isDeepStrictEqual(request.json, { batch: group.batchId, colors })) reject();
        body = JSON.stringify(request.json);
      }
      guard();
      guardUnattendedRequest();
      const response = rateLimit(await transport(new URL(request.path, mockupifyOrigin), {
        method: 'POST', headers: { Authorization: `Bearer ${env.TEES4_MOCKUPIFY_API_KEY}`, Accept: 'application/json',
          'Content-Type': contentType }, body, redirect: 'error', signal: AbortSignal.timeout(20_000),
      }));
      if (response.status !== (request.operation === 'start_export' ? 202 : 201)) {
        await response.body?.cancel().catch(() => {});
        return reject();
      }
      const raw: unknown = await response.json();
      if (request.operation === 'create_batch') {
        const batch = parseBatch(raw);
        if (batch.name !== group.batchName || batch.designsCount !== 0) reject();
        return batch.id;
      }
      if (request.operation === 'upload_design') {
        const design = parseDesignEvidence(raw);
        assertDesign(design, plan, group.batchId!);
        return design.id;
      }
      const detail = parseExportDetail(raw);
      if (!(raw && typeof raw === 'object' && 'product_status' in raw && raw.product_status === 'active') ||
          detail.batch?.id !== group.batchId || detail.batch.name !== group.batchName || detail.batch.designsCount !== 1 ||
          Date.parse(detail.created) < claim!.claimedAt - 1_000) reject();
      return detail.id;
    },
  };
}
