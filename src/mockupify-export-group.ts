import { requireExclusiveProductWrite } from './production-schedule.js';
import { orderedReadback, maintenanceDigest, maintenanceTargets, nativeSteps, rehearsalSteps, type NativeMaintenance, type MaintenanceRead, type MaintenanceRehearsal } from './group-maintenance.js';
import { assertStandingColorScope } from './production-supplier-color-mapping.js';
import { assertCoordinatedGroup, trackCoordinatedWorkbookWrite, withMasterInputCoordination } from './master-input-coordination.js';
import type { Store } from './store.js';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { WorkerError } from './model.js';
import { masterInput } from './sheets.js';
import { mockupifyDigest, mockupifyInitialSku, mockupifyRequestDigest } from './mockupify-writer-model.js';
import type { MockupifyJournal, MockupifyClaim, MockupifyOperation, MockupifyPost, SupervisedMockupifyPlan, SupervisedSourceRow } from './mockupify-writer-model.js';
import type { GroupChild, ExportGroup, MockupifyExportGroupJournal } from './mockupify-export-group-journal.js';
import { ExportReadReset, type mockupifyReadOnly } from './mockupify-readonly.js';
import { setTimeout as delay } from 'node:timers/promises';
import { readStableShopifyProduct } from './shopify-readonly.js';
import type { ProductRead } from './shopify-readonly.js';
import { assertExportWindow, assertProductionWindow, unattendedCheckpointReserveMs } from './production-schedule.js';
import { checkProduct } from './mockupify-writer.js';
import { matchesInitialDescription } from './mockupify-description.js';
import { postExportSkuHandoff } from './mockupify-sku-replacement.js';
import { directSkuTargets } from './production-pipeline-verification.js';
import { skuBulkUpdateRequest } from './shopify-sku-write-adapter.js';
import { markTrackedMasterInput, savePendingIntegration, verifyPendingIntegration } from './pending-integrations.js';
import type { PendingIntegration, TrackedCompletionSheet } from './pending-integrations.js';

import { exportGroupDigest, exportGroupIdentity } from './mockupify-export-group-journal.js';
import { assertStandingAdmissionPlan } from './production-admission-policy.js';
import type { AdmissionPolicy } from './production-admission-policy.js';

import { assertQueueSource, sharedArtworkCandidates, standingQueueRoute } from './production-sheet-queue.js';
import type { QueuedSource, selectSheetQueue } from './production-sheet-queue.js';
import type { ProductionRegistry } from './production-registry.js';

// Shopify can return the uploaded text with one leading space instead of the
// planned paragraph. Never infer a description from a sibling or from a title.
export function matchesGroupedDescription(review: SupervisedMockupifyPlan['review'], html: ProductRead['descriptionHtml']) {
  if (review.expectedInitialDescription) {
    return matchesInitialDescription(html ?? '', review.expectedInitialDescription.text);
  }
  const planned = review.product.descriptionHtml;
  if (html === planned) return true;
  const text = review.design.description;
  const credit = review.designerAttribution;
  if (!credit?.trim() || !text?.trim() || text !== text.trim() ||
      !text.endsWith('\n\nDesigned by ' + credit) || html !== ' ' + text || text.includes('<')) return false;
  const escaped = text.replace(/[&<>]/g, c => c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;');
  return planned === '<p>' + escaped + '</p>' &&
    matchesInitialDescription(planned, text) && matchesInitialDescription(html, text);
}

type Reads = Pick<ReturnType<typeof mockupifyReadOnly>, 'listBatches' | 'listDesigns' | 'listProducts' | 'listExports' | 'getExport'>;
type Detail = Awaited<ReturnType<Reads['getExport']>>;
export type GroupProvider = Reads & { mode: SupervisedMockupifyPlan['mode'];
  reserveDispatch?(): void;
  send(request: MockupifyPost, png: Uint8Array | undefined, dispatch: GroupDispatch): Promise<number>;
  verifyDesign(group: ExportGroup, plan: SupervisedMockupifyPlan): Promise<void>;
};
export interface GroupDispatch {
  // Only bounded transport metadata. Never persist payloads, headers or exception text.
  observeHttp?(phase: 'sending' | 'response' | 'decoding' | 'validating', response?: Response): void;
  group: ExportGroup;
  plans: readonly SupervisedMockupifyPlan[];
  guard: () => void;
}
export interface GroupEvidence {
  rehearsal?: MaintenanceRehearsal;
  native?: NativeMaintenance;
  shopId: string;
  readSource(): Promise<SupervisedSourceRow[]>;
  readProduct(gid: string, context?: import('./shopify-readonly.js').ShopifyReadContext): Promise<ProductRead>;
  recheckOwner?(signal: AbortSignal): Promise<void>;
  signal?: AbortSignal;
  verifyPreflight(plans: readonly SupervisedMockupifyPlan[], operation: MockupifyOperation, group: ExportGroup): Promise<number | void>;
  verifyArtwork(plan: SupervisedMockupifyPlan, tracked?: boolean): Promise<void>;
  finishArtwork?(journal: MockupifyJournal, guard: () => void): Promise<{ driveFileId: string; productionSha256: string }>;
  readMedia?(gid: string): Promise<{ id: string; mediaContentType: string; status: string } | null>;
  assertSkuOwners(gid: string, expected: ReadonlyMap<string, string>): Promise<void>;
}
type SkuWriter = { mode: SupervisedMockupifyPlan['mode']; removeAdjustTag(gid: string): Promise<void>;
  updateSkus(request: ReturnType<typeof skuBulkUpdateRequest>): Promise<void> };
type Sheet = TrackedCompletionSheet & { mode: SupervisedMockupifyPlan['mode'] };

function stop(code: string, message: string): never { throw new WorkerError(code, message); }

function sameSelection(left: readonly number[], right: readonly number[]) {
  return left.length === right.length && new Set(left).size === left.length && left.every(id => right.includes(id));
}

export function groupedTemporarySkuOverlap(plans: readonly SupervisedMockupifyPlan[]) {
  const identity = (plan: SupervisedMockupifyPlan) => new Set((plan.review.product.variants ?? [])
    // Both garments share the provider-assigned design ID. Its value has no effect on a collision.
    .map(({ options }) => mockupifyInitialSku(1, options.Color!, options.Size!)));
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const plan of plans) for (const sku of identity(plan)) {
    if (seen.has(sku)) duplicates.add(sku);
    seen.add(sku);
  }
  const shared = [...duplicates].sort();
  return { count: shared.length, digest: mockupifyDigest(['mockupify-initial-sku-overlap-v1', shared]) };
}

function observedProductId(row: Detail['products'][number]) {
  const gid = row.shopifyProductGid;
  const numeric = row.shopifyProductId;
  if ((gid && !/^gid:\/\/shopify\/Product\/[1-9]\d*$/.test(gid)) ||
      (numeric && !/^[1-9]\d*$/.test(numeric)) || (gid && numeric && gid !== `gid://shopify/Product/${numeric}`)) {
    return stop('EXPORT_GROUP_LINKAGE', 'Mockupify returned conflicting Shopify identities.');
  }
  return gid ?? (numeric ? `gid://shopify/Product/${numeric}` : null);
}

export class MockupifyExportGroupWorker {
  constructor(private readonly journal: MockupifyExportGroupJournal, private readonly policy: AdmissionPolicy,
    private readonly provider: GroupProvider, private readonly evidence: GroupEvidence, private readonly clock: () => number,
    private readonly guardAuthority: () => void, private readonly masterInputHeaderRow = 1) {}

  private authorize(id: string, writing = true) {
    this.journal.assertActive(id);
    const state = this.journal.read(id);
    const plans = state.children.map(child => child.journal.plan);
    if (this.provider.mode !== this.journal.mode || plans.length < 2 || this.policy.shopId !== this.evidence.shopId ||
        plans.some(plan => plan.mode !== this.journal.mode) || exportGroupDigest(plans) !== state.group.digest ||
        exportGroupIdentity(plans) !== id || (writing && this.policy.expiresAt <= this.clock())) {
      stop('EXPORT_GROUP_SCOPE', 'Require the original approved plans, shop and corresponding adapters.');
    }
    for (const plan of plans) assertStandingAdmissionPlan(this.policy, plan);
    return state;
  }

  // Use the queue's existing order and row evidence. A restart advances the
  // durable group ID instead of running the artwork preparation again.
  async prepare<Asset>(queue: ReturnType<typeof selectSheetQueue>, registry: ProductionRegistry,
    prepareOnce: (rows: readonly QueuedSource[]) => Promise<Asset>,
    planRow: (row: QueuedSource, asset: Asset) => Promise<SupervisedMockupifyPlan>, approvedId?: string) {
    this.guardAuthority();
    const route = standingQueueRoute(registry, this.policy.shopId, this.policy.digest);
    const rows = sharedArtworkCandidates(queue).find(group => group.includes(queue.ordered[0]!));
    if (!route.allowAdmission || !rows) stop('EXPORT_GROUP_SCOPE', 'Require an eligible leading artwork group and a free slot.');
    const current = await this.evidence.readSource();
    for (const entry of rows) {
      const fresh = assertQueueSource(entry.row, current);
      if (!isDeepStrictEqual(fresh, entry.row) || registry.bindings.some(b => b.productSku === entry.productSku ||
          b.rowNumber === fresh.sourceRow) || registry.exports.some(e => e.journal.plan.correlation.productSku === entry.productSku ||
          e.journal.plan.correlation.sourceRow === fresh.sourceRow)) {
        stop('EXPORT_GROUP_SOURCE_CHANGED', 'Require each exact, unreserved source row.');
      }
    }
    const pending = this.journal.pending();
    if (pending) {
      const { children, group } = this.authorize(pending.group.id);
      if (children.length !== rows.length || children.some(child => !rows.some(entry =>
          isDeepStrictEqual(entry.row, child.journal.plan.source) && entry.templateId === child.templateId))) {
        stop('EXPORT_GROUP_CAPACITY', 'Resume the existing export before selecting other rows.');
      }
      return group;
    }
    this.guardAuthority();
    assertProductionWindow(this.clock(), unattendedCheckpointReserveMs);
    const asset = await prepareOnce(structuredClone(rows));
    const plans = [];
    for (const entry of rows) {
      const plan = await planRow(structuredClone(entry), asset);
      if (!isDeepStrictEqual(plan.source, entry.row) || plan.correlation.mockupifyTemplateId !== entry.templateId) {
        stop('EXPORT_GROUP_SOURCE_CHANGED', 'Each product must use its own queued assignment.');
      }
      plans.push(plan);
    }
    await this.verifySources(plans);
    if (approvedId && exportGroupIdentity(plans) !== approvedId) stop('EXPORT_GROUP_SCOPE', 'Exact plans must match the approved group.');
    return this.register(plans);
  }

  register(plans: readonly SupervisedMockupifyPlan[]) {
    this.guardAuthority();
    if (this.provider.mode !== this.journal.mode || this.policy.shopId !== this.evidence.shopId) {
      stop('EXPORT_GROUP_SCOPE', 'Require matching journal mode and the authorized shop.');
    }
    return this.journal.register(plans, this.policy, this.clock());
  }

  private protect(id: string, exportStart = false) {
    const { children } = this.authorize(id);
    this.guardAuthority();
    const now = this.clock();
    if (exportStart) {
      assertExportWindow(now, 60);
      if (children.some(({ journal }) => {
        const window = journal.plan.review.publicationSafety;
        return !window || !window.evidence.trim() || !Number.isFinite(window.startsAt) || !Number.isFinite(window.endsAt) ||
          !Number.isSafeInteger(window.minimumMinutes) || window.minimumMinutes < 1 ||
          now < window.startsAt || window.endsAt - now <= Math.max(60, window.minimumMinutes) * 60_000;
      })) stop('EXPORT_GROUP_PUBLICATION_WINDOW', 'Require fresh publication evidence and the full export margin for every garment.');
    }
    assertProductionWindow(now, unattendedCheckpointReserveMs);
  }

  private async verifySources(plans: readonly SupervisedMockupifyPlan[], allowCompletion = false, reconcile = false) {
    const rows = await this.evidence.readSource();
    for (const plan of plans) {
      const sameSku = rows.filter(row => row.productSku === plan.source.productSku);
      const current = sameSku[0];
      const row = current && reconcile && plan.productionRow?.mockupAsset?.preparation ?
        { ...current, sourceRow: plan.source.sourceRow } : current;
      if (!current || current.sourceRow < 12 || !row || sameSku.length !== 1 || rows.filter(item => item.sourceRow === current.sourceRow).length !== 1 ||
          (row.completion !== null && !(allowCompletion && row.completion === 'Yes')) ||
          !isDeepStrictEqual({ ...row, completion: null }, plan.source) ||
          mockupifyDigest([masterInput, [{ ...row, completion: null }]]) !== plan.sourceEvidence) {
        stop('EXPORT_GROUP_SOURCE_CHANGED', 'The exact approved Master Input assignment changed.');
      }
    }
    return rows;
  }

  private async checkBatch(group: ExportGroup, designs: 0 | 1) {
    const batches = (await this.provider.listBatches()).filter(row => row.id === group.batchId || row.name === group.batchName);
    const members = await this.provider.listDesigns(group.batchId!);
    if (batches.length !== 1 || batches[0]!.id !== group.batchId || batches[0]!.name !== group.batchName ||
        batches[0]!.designsCount !== designs || members.length !== designs || (designs === 1 &&
          (members[0]!.id !== group.designId || members[0]!.batchId !== group.batchId || members[0]!.designReference !== group.designReference))) {
      stop('EXPORT_GROUP_BATCH_CHANGED', 'Require exact, exclusive membership of the shared batch.');
    }
  }

  private async verifyTemplates(plans: readonly SupervisedMockupifyPlan[]) {
    const catalog = await this.provider.listProducts();
    for (const plan of plans) {
      const templates = catalog.filter(template => template.id === plan.correlation.mockupifyTemplateId && !template.library);
      const ids = plan.correlation.mockupifyColorIds;
      const selected = templates[0]?.colors.filter(color => ids.includes(color.id)) ?? [];
      assertStandingColorScope(plan.correlation.mockupifyTemplateId, selected, ids);
      const shape = (color: typeof selected[number]) => ({ ...color, sizes: [...color.sizes].sort() });
      const sameCatalog = selected.every(color => plan.catalogColors.some(expected => isDeepStrictEqual(shape(color), shape(expected))));
      const extra = plan.review.design.extra_price;
      const variants = selected.flatMap(color => color.sizes.map(size => ({
        options: { Color: color.name, Size: size }, price: (Number(color.price) + Number(extra)).toFixed(2),
      })));
      if (templates.length !== 1 || !sameSelection(selected.map(color => color.id), ids) || !sameCatalog ||
          ids.some(id => catalog.flatMap(template => template.colors).filter(color => color.id === id).length !== 1) ||
          selected.length !== plan.catalogColors.length || new Set(variants.map(variant => mockupifyDigest(variant.options))).size !== variants.length ||
          !/^-?\d+(?:\.\d{1,2})?$/.test(extra) || !isDeepStrictEqual(variants.map(mockupifyDigest).sort(),
            plan.review.product.variants!.map(mockupifyDigest).sort())) {
        stop('EXPORT_GROUP_CATALOG_CHANGED', 'Require the exact approved template colors, sizes, and retail matrix before dispatch.');
      }
    }
  }

  async advance(id: string, png?: Uint8Array) {
    const { group, children } = this.authorize(id, false);
    this.guardAuthority();
    if (group.exportId !== null) return this.observe(id);
    const plans = children.map(child => child.journal.plan);
    const op = group.batchId === null ? 'create_batch' : group.designId === null ? 'upload_design' : 'start_export';
    if (group.claims[op]) return this.recover(group, op);
    if (op === 'start_export') requireExclusiveProductWrite(this.clock(), 'start_export', !!this.evidence.native);
    this.protect(id, op === 'start_export');
    const plan = plans[0]!;
    let request: MockupifyPost;
    if (op === 'create_batch') {
      request = { operation: op, path: '/api/batches/', json: { name: group.batchName } };
    } else if (op === 'upload_design') {
      if (!png || !png.length || png.length > 1_500_000 || png.length !== plan.productionRow!.mockupAsset!.bytes ||
          Buffer.from(png.subarray(0, 8)).toString('hex') !== '89504e470d0a1a0a' ||
          createHash('sha256').update(png).digest('hex') !== plan.artwork.preparedSha256) {
        stop('EXPORT_GROUP_ARTWORK_CHANGED', 'Supply the exact approved common PNG within the provider limit.');
      }
      request = { operation: op, path: '/api/designs/', fields: { ...plan.review.design, batch: group.batchId!,
        design_id: group.designReference }, file: { name: 'review.png', type: 'image/png', sha256: plan.artwork.preparedSha256 } };
    } else {
      request = { operation: op, path: '/api/exports/', json: { batch: group.batchId!,
        colors: plans.flatMap(child => child.correlation.mockupifyColorIds) } };
    }
    await this.verifySources(plans);
    for (const child of plans) await this.evidence.verifyArtwork(child);
    await this.verifyTemplates(plans);
    const safeUntil = await this.evidence.verifyPreflight(plans, op, group);
    const guard = () => {
      this.protect(id, op === 'start_export');
      const reserve = op === 'start_export' ? 60 * 60_000 : unattendedCheckpointReserveMs;
      if (typeof safeUntil !== 'number' || !Number.isSafeInteger(safeUntil) ||
          safeUntil - this.clock() <= reserve) {
        stop('EXPORT_GROUP_PUBLICATION_WINDOW', 'Independent isolation must still cover the operation at dispatch.');
      }
    };
    await this.verifySources(plans);
    const exports = await this.provider.listExports();
    if (exports.some(row => row.status === 'generating_images' || row.status === 'exporting' ||
        (group.batchId !== null && row.batch?.id === group.batchId) || row.batch?.name === group.batchName)) {
      stop('EXPORT_GROUP_PROVIDER_DUPLICATE', 'Reconcile existing or active provider exports before dispatch.');
    }
    if (op === 'create_batch' && (await this.provider.listBatches()).some(row => row.name === group.batchName)) {
      stop('EXPORT_GROUP_PROVIDER_DUPLICATE', 'A batch with this group identity already exists.');
    }
    if (op === 'upload_design') await this.checkBatch(group, 0);
    if (op === 'start_export') {
      await this.checkBatch(group, 1);
      await this.provider.verifyDesign(group, plan);
    }
    const requestDigest = mockupifyRequestDigest(request);
    const claim: MockupifyClaim = { request, requestDigest, claimedAt: this.clock(), designId: group.designId, state: 'dispatching',
      approval: { operation: op, digest: group.digest, by: this.policy.owner,
        evidence: this.policy.evidence, expiresAt: this.policy.expiresAt } };
    this.provider.reserveDispatch?.();
    const dispatch = this.journal.claim(group, claim, guard);
    let remote: number;
    let phase = 'before_transport';
    let status: number | null = null;
    let requestId: string | null = null;
    try {
      guard();
      remote = await this.provider.send(request, op === 'upload_design' ? png : undefined, {
        group: dispatch, plans, guard,
        observeHttp(step, response) {
          phase = step;
          if (!response) return;
          status = response.status;
          const id = response.headers.get('x-request-id');
          if (id && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id)) requestId = id;
        },
      });
      if (!Number.isSafeInteger(remote) || remote <= 0) stop('EXPORT_GROUP_ACK_INVALID', 'The response did not identify a provider record.');
    } catch (error) {
      const at = this.clock();
      const diagnostic = { phase, status, requestId, requestDigest, elapsedMs: at - claim.claimedAt,
        timeout: error instanceof Error && error.name === 'TimeoutError' };
      this.journal.updateGroup({ ...dispatch, claims: { ...dispatch.claims, [op]: { ...dispatch.claims[op]!, state: 'uncertain' } } },
        { event: 'uncertain', operation: op, at, diagnostic });
      return stop('EXPORT_GROUP_UNCERTAIN', 'Verify the existing provider claim before continuing.');
    }
    return this.acknowledge(dispatch, op, remote, 'acknowledged');
  }

  private acknowledge(group: ExportGroup, op: MockupifyOperation, remote: number, state: 'acknowledged' | 'recovered') {
    const key = op === 'create_batch' ? 'batchId' : op === 'upload_design' ? 'designId' : 'exportId';
    return this.journal.updateGroup({ ...group, [key]: remote,
      claims: { ...group.claims, [op]: { ...group.claims[op]!, state } } }, { event: state, operation: op, remote, at: this.clock() });
  }

  private async recover(group: ExportGroup, op: MockupifyOperation) {
    const after = group.claims[op]!.claimedAt - 1_000;
    let ids: number[];
    if (op === 'create_batch') {
      const matches = (await this.provider.listBatches()).filter(row => row.name === group.batchName);
      ids = matches.length === 1 && matches[0]!.designsCount === 0 ? [matches[0]!.id] : [];
    } else if (op === 'upload_design') {
      const rows = await this.provider.listDesigns(group.batchId!);
      ids = rows.length === 1 ? rows.filter(row => row.batchId === group.batchId && row.designReference === group.designReference &&
        Date.parse(row.created) >= after).map(row => row.id) : [];
    } else {
      ids = (await this.provider.listExports()).filter(row => row.batch?.id === group.batchId && row.batch.name === group.batchName &&
        Date.parse(row.created) >= after).map(row => row.id);
    }
    if (ids.length !== 1) stop('EXPORT_GROUP_UNCERTAIN', 'No unique matching provider record. Hold this group without another POST.');
    const children = this.journal.read(group.id).children;
    if (op === 'upload_design') await this.provider.verifyDesign({ ...group, designId: ids[0]! }, children[0]!.journal.plan);
    if (op === 'start_export') {
      const detail = await this.exportDetail({ ...group, exportId: ids[0]! }, children);
      if (detail.products.some(row => !row.shopifyProductGid || !row.shopifyProductId)) {
        stop('EXPORT_GROUP_UNCERTAIN', 'Hold until each provider product has a trusted Shopify identity.');
      }
    }
    this.guardAuthority();
    return this.acknowledge(group, op, ids[0]!, 'recovered');
  }

  private async confirmRead<T>(group: ExportGroup, sku: string | null, reason: 'export_get_reset' | 'shopify_timestamp',
    original: Error, read: (signal: AbortSignal, check: () => void) => Promise<T>) {
    const owner = this.evidence.recheckOwner;
    if (!owner) throw original;
    const started = this.clock();
    const signal = AbortSignal.any([AbortSignal.timeout(5000), ...(this.evidence.signal ? [this.evidence.signal] : [])]);
    const guard = () => { this.authorize(group.id); this.guardAuthority(); };
    const receipt = this.journal.recheck(group, sku, reason, this.clock, guard);
    if (!receipt) throw original;
    const check = () => {
      signal.throwIfAborted();
      receipt.check();
      const elapsed = this.clock() - started;
      if (elapsed < 0 || elapsed >= 5000) throw original;
    };
    try {
      check();
      await delay(300, undefined, { signal });
      check();
      await owner(signal);
      check();
      const result = await read(signal, check);
      check();
      await owner(signal);
      check();
      receipt.finish(true);
      return result;
    } catch (error) {
      receipt.finish(false);
      throw error;
    }
  }

  private async exportDetail(group: ExportGroup, children: GroupChild[]) {
    try {
      return this.validateDetail(group, children, await this.provider.getExport(group.exportId!));
    } catch (error) {
      if (!(error instanceof ExportReadReset) || error.exportPath !== '/api/exports/' + group.exportId + '/') throw error;
      return this.confirmRead(group, null, 'export_get_reset', error, async signal =>
        this.validateDetail(group, children, await this.provider.getExport(group.exportId!, signal), true));
    }
  }

  private validateDetail(group: ExportGroup, children: GroupChild[], detail: Detail, recheck = false) {
    if (!Number.isFinite(Date.parse(detail.created)) || detail.id !== group.exportId || detail.batch?.id !== group.batchId || detail.batch.name !== group.batchName ||
        Date.parse(detail.created) < group.claims.start_export!.claimedAt - 1_000 ||
        detail.products.some(row => row.design.id !== group.designId ||
          row.design.designReference !== group.designReference ||
          !children.some(child => child.templateId === row.product.id)) ||
        new Set(detail.products.map(row => row.product.id)).size !== detail.products.length ||
        detail.errors.some(row => row.designId !== group.designId || !children.some(child => child.templateId === row.productId))) {
      stop('EXPORT_GROUP_LINKAGE', 'Provider results contain unexpected or ambiguous group members.');
    }
    if ((recheck || (group.claims.start_export?.state !== 'acknowledged' && group.claims.start_export?.state !== 'recovered')) &&
        (detail.products.length !== children.length || detail.products.some(row =>
          row.design.designReference !== group.designReference || !sameSelection(row.colorIds,
            children.find(c => c.templateId === row.product.id)!.journal.plan.correlation.mockupifyColorIds)))) {
      stop('EXPORT_GROUP_UNCERTAIN', 'Recovery requires the complete matching design and template matrix.');
    }
    const gids = detail.products.map(observedProductId).filter(Boolean);
    if (gids.length !== new Set(gids).size || detail.products.some(row => {
      const prior = children.find(child => child.templateId === row.product.id)?.journal.shopifyProductGid;
      const reported = observedProductId(row);
      return prior && reported && prior !== reported;
    })) stop('EXPORT_GROUP_LINKAGE', 'Provider product GIDs conflict with the durable garment assignments.');
    return detail;
  }

  async observe(id: string) {
    const { group, children } = this.authorize(id, false);
    this.guardAuthority();
    if (group.exportId === null) stop('EXPORT_GROUP_EXPORT_REQUIRED', 'Recover the shared export ID first.');
    if (group.terminal && !children.some(c => c.issue === 'EXPORT_GROUP_CHILD_MISSING')) return group;
    return this.journal.reconcileKnown(group, null, this.clock, this.guardAuthority,
      settle => this.observeExport(group, children, settle));
  }

  private async observeExport(group: ExportGroup, children: GroupChild[], settle?: (verified: boolean) => void) {
    const detail = await this.exportDetail(group, children);
    if (detail.status !== 'finished' && detail.status !== 'failed') {
      if (group.terminal) stop('EXPORT_GROUP_LINKAGE', 'A terminal export cannot become pending.');
      const updates = children.flatMap(child => {
        const row = detail.products.find(item => item.product.id === child.templateId);
        const gid = row && observedProductId(row);
        if (!gid || child.journal.shopifyProductGid) return [];
        return [{ ...child, journal: { ...child.journal, shopifyProductGid: gid, observedProductGids: [gid] } }];
      });
      return updates.length ? this.journal.saveObserved(group, updates, { event: 'pending_product_ids', detail, at: this.clock() }) : group;
    }
    const observed = children.filter(child => !group.terminal || child.issue === 'EXPORT_GROUP_CHILD_MISSING').map(child => {
      const row = detail.products.find(item => item.product.id === child.templateId);
      const j = child.journal;
      const gid = (row && observedProductId(row)) ?? j.shopifyProductGid;
      const eligible = row?.status === 'created' && !!row.shopifyProductGid && !!row.shopifyProductId &&
        sameSelection(row.colorIds, j.plan.correlation.mockupifyColorIds) &&
        !detail.errors.some(error => error.designId === group.designId && error.productId === child.templateId);
      return { ...child, issue: eligible ? null : row ? 'EXPORT_GROUP_CHILD_UNVERIFIED' : 'EXPORT_GROUP_CHILD_MISSING',
        journal: { ...j, batchId: group.batchId, designId: group.designId, exportId: group.exportId,
          exportTerminal: true, exportStatus: 'held' as const, shopifyProductGid: gid, observedProductGids: gid ? [gid] : [],
          claims: { start_export: group.claims.start_export! } } };
    });
    return this.journal.saveObserved({ ...group, terminal: true }, observed, { event: 'export_terminal', detail, at: this.clock() },
      () => settle?.(detail.status === 'finished' && this.journal.read(group.id).children.every(c =>
        !c.issue && !!c.journal.shopifyProductGid)));
  }

  async finish(id: string, sku: string, writer: SkuWriter, sheet: Sheet) {
    const { group, children } = this.authorize(id);
    const child = children.find(item => item.journal.plan.correlation.productSku === sku);
    if (!child || !group.terminal || child.issue || !child.journal.shopifyProductGid || writer.mode !== this.journal.mode || sheet.mode !== this.journal.mode) {
      return stop('EXPORT_GROUP_CHILD_UNVERIFIED', 'Require a verified group member and authorized downstream adapters.');
    }
    if (child.journal.trackedCompletion?.completedAt !== undefined) return child;
    return this.journal.reconcileKnown(group, sku, this.clock, this.guardAuthority,
      settle => this.finishVerified(group, children, child, writer, sheet, settle));
  }

  private async finishVerified(group: ExportGroup, children: GroupChild[], child: GroupChild, writer: SkuWriter, sheet: Sheet,
    settle?: (verified: boolean) => void) {
    const id = group.id;
    const sku = child.journal.plan.correlation.productSku;
    const plan = child.journal.plan;
    const guard = () => this.protect(id);
    const gid = child.journal.shopifyProductGid!;
    const detail = await this.exportDetail(group, children);
    const published = detail.products.find(row => row.product.id === child!.templateId);
    if ((detail.status !== 'finished' && detail.status !== 'failed') || published?.status !== 'created' || published.shopifyProductGid !== gid || !published.shopifyProductId ||
        !sameSelection(published.colorIds, plan.correlation.mockupifyColorIds) ||
        detail.errors.some(error => error.designId === group.designId && error.productId === child!.templateId)) {
      stop('EXPORT_GROUP_LINKAGE', 'The authoritative garment export evidence changed.');
    }
    guard();
    await this.verifySources([plan], !!child.journal.trackedCompletion, true);
    await this.evidence.verifyArtwork(plan, !!child.journal.trackedCompletion);
    const read = async () => {
      const pair: ProductRead[] = [];
      const product = await readStableShopifyProduct({ product: async key => {
        const value = await this.evidence.readProduct(key);
        pair.push(value);
        return value;
      } }, gid);
      if (product) return product;
      const [a, b] = pair;
      const unstable = new WorkerError('EXPORT_GROUP_SHOPIFY_UNSTABLE', 'Require two matching Shopify reads.');
      // Both authorized snapshots succeeded. Only a forward metadata timestamp
      // with every other field identical qualifies for one independent read.
      if (!a || !b || a.id !== gid || !(Date.parse(b.updatedAt) > Date.parse(a.updatedAt)) ||
          !isDeepStrictEqual({ ...a, updatedAt: b.updatedAt }, b)) throw unstable;
      return this.confirmRead(group, sku, 'shopify_timestamp', unstable, async (signal, recheckGuard) => {
        const confirmation = await this.evidence.readProduct(gid, { signal, recheckGuard });
        if (!isDeepStrictEqual(confirmation, b)) throw unstable;
        return confirmation;
      });
    };
    if (!child.journal.skuHandoff) {
      const product = await read();
      const review = plan.review;
      const description = matchesGroupedDescription(review, product.descriptionHtml);
      const validWindow = (value: number) => !!review.publicationSafety && value >= review.publicationSafety.startsAt && value < review.publicationSafety.endsAt;
      if (!validWindow(group.claims.start_export!.claimedAt) || !validWindow(Date.parse(product.createdAt)) ||
          !checkProduct(product, gid, plan, group.designId!, detail.created, description)) {
        stop('EXPORT_GROUP_SHOPIFY_MISMATCH', 'Verify the exact unpublished product, retail prices and variant matrix.');
      }
      const j = { ...child.journal, exportStatus: 'validated_for_binding_review' as const };
      const handoff = postExportSkuHandoff(j, product, group.exportId!);
      guard();
      child = this.journal.updateChild({ ...child, journal: { ...j, skuHandoff: handoff } }, { event: 'sku_handoff', at: this.clock() });
    }
    const skuHandoff = child.journal.skuHandoff!;
    const legacyOwnership = child.journal.plan.productionRow?.finalSkuPolicy !== 'product-color-v1';
    const expected = new Map(skuHandoff.variants.map(row => [`${sku}-${row.color}-${row.size}`, row.variantId]));
    if (expected.size !== skuHandoff.variants.length || new Set(expected.values()).size !== expected.size) {
      stop('EXPORT_GROUP_VARIANT_COLLISION', 'Require one distinct final SKU per Shopify variant.');
    }
    const current = () => this.journal.read(id).children.find(c => c.templateId === child!.templateId)!;
    const rehearsal = this.evidence.rehearsal;
    const native = this.evidence.native;
    const maintenance = native ?? rehearsal;
    const steps = native ? nativeSteps : rehearsalSteps;
    if ((native && (rehearsal || this.journal.mode !== 'production' || this.provider.mode !== 'production')) ||
        (rehearsal && (this.journal.mode !== 'simulate' || this.provider.mode !== 'simulate')) ||
        (child.maintenance && !maintenance) || (maintenance && (group.exportId === 20304 ||
          child.tagClaimedAt !== undefined || child.skuDispatchAt !== undefined ||
          (!child.maintenance && child.journal.trackedCompletion)))) {
      stop('MAINTENANCE_SCOPE', 'Require the original maintenance authority and a new eligible export.');
    }
    native?.requireNewExport(group.claims.start_export?.claimedAt ?? NaN);
    const policyFor = (initial: MaintenanceRead) => native ? native.policy(initial, sku, child!.templateId, plan.review.product.tags) : rehearsal!.policy(gid);
    const verify = async () => {
      const latest = current();
      const product = await read();
      if (latest.maintenance && maintenance) {
        const { initial, receipts, policyDigest } = latest.maintenance;
        const state = directSkuTargets(latest.journal, initial);
        const plan = maintenanceTargets(this.evidence.shopId, sku, initial, policyFor(initial), state.targets);
        const final = receipts.length === steps.length && receipts.every(r => r.verifiedAt !== undefined);
        if (receipts.length > steps.length || receipts.some((r, i) => r.step !== steps[i] ||
            r.digest !== maintenanceDigest(plan.stages[r.step]) || (i < receipts.length - 1 && r.verifiedAt === undefined))) {
          stop('MAINTENANCE_DRIFT', 'Invalid maintenance stage sequence.');
        }
        if (plan.policyDigest !== policyDigest || latest.journal.directFinalization?.digest !== state.digest ||
            (final && maintenanceDigest(product) !== maintenanceDigest(native ? orderedReadback(plan.stages.cleanup) : plan.stages.cleanup))) {
          stop('MAINTENANCE_DRIFT', 'Reconcile changed policy or product before completion.');
        }
        return { ...state, finished: final };
      }
      if (product.publishedAt !== null || product.hasSalesChannelPublication !== false) {
        stop('EXPORT_GROUP_PUBLICATION_CHANGED', 'Require fresh proof that the garment is unpublished.');
      }
      const state = directSkuTargets(latest.journal, product);
      if (latest.journal.directFinalization && latest.journal.directFinalization.digest !== state.digest) {
        stop('EXPORT_GROUP_SKU_CHANGED', 'Shopify no longer matches the durable garment claim.');
      }
      return state;
    };
    if (legacyOwnership) await this.evidence.assertSkuOwners(gid, expected);
    let state = await verify();

    const preparation = plan.productionRow?.mockupAsset?.preparation;
    if (preparation) {
      // The terminal export, exact created child, live product and variant identity
      // have all reconciled. No production resize is reachable during dispatch.
      guard();
      if (!this.evidence.finishArtwork) return stop('ARTWORK_RECONCILIATION_REQUIRED', 'Require final production artwork.');
      const output = await this.evidence.finishArtwork(child.journal, guard);
      const finishedArtwork = { ...output, preparationDigest: preparation.digest };
      if (!output.driveFileId?.trim() || !/^[a-f0-9]{64}$/.test(output.productionSha256) ||
          child.finishedArtwork && !isDeepStrictEqual(child.finishedArtwork, finishedArtwork)) {
        stop('MOCKUPIFY_HANDOFF_SUPERSEDED', 'Require unchanged finished artwork on recovery.');
      }
      guard();
      if (!child.finishedArtwork) child = this.journal.updateChild({ ...child, finishedArtwork },
        { event: 'production_artwork_verified', ...finishedArtwork, at: this.clock() });
      await this.verifySources([plan], !!child.journal.trackedCompletion, true);
      state = await verify();
    }
    if (state.tagPresent) requireExclusiveProductWrite(this.clock(), 'adjust', !!native);
    if (!child.journal.directFinalization) {
      guard();
      child = this.journal.updateChild({ ...child, journal: { ...child.journal, directFinalization: {
        digest: state.digest, claimedAt: this.clock(), publishedAt: null,
      } } }, { event: 'final_skus_claimed', at: this.clock() });
    }
    if (maintenance) {
      const initial = child.maintenance?.initial ?? await read() as MaintenanceRead;
      const baseline = directSkuTargets(child.journal, initial);
      const { stages, policyDigest } = maintenanceTargets(this.evidence.shopId, sku, initial, policyFor(initial), baseline.targets);
      const checkpoint = child.maintenance ?? { initial, policyDigest, receipts: [] };
      let prior: ProductRead = initial;
      for (const [index, step] of steps.entries()) {
        const target = stages[step];
        const digest = maintenanceDigest(target);
        const expected = native && (step === 'order' || step === 'publication' || step === 'cleanup')
          ? orderedReadback(target) : target;
        const receipt = checkpoint.receipts[index];
        if (receipt && (receipt.step !== step || receipt.digest !== digest)) {
          stop('MAINTENANCE_DRIFT', 'The maintenance receipt changed.');
        }
        if (receipt?.verifiedAt === undefined) {
          await this.verifySources([plan], false, true);
          if (!receipt) {
            if (native && step === 'publication') {
              const media = await this.evidence.readMedia?.(gid);
              if (media?.mediaContentType !== 'IMAGE' || media.status !== 'READY') {
                stop('SHOPIFY_ARTWORK_PENDING', 'Verify the featured image before publishing.');
              }
            }
            if (maintenanceDigest(await read()) !== maintenanceDigest(prior)) {
              stop('MAINTENANCE_DRIFT', 'Unexpected pre-dispatch product.');
            }
            guard();
            checkpoint.receipts.push({ step, digest, claimedAt: this.clock() });
            child = this.journal.updateChild({ ...child, maintenance: checkpoint }, { event: 'maintenance_claim', step, digest });
            guard();
            if (maintenanceDigest(prior) === maintenanceDigest(expected)) {
              // Already at the exact target. The independent read below is still mandatory.
            } else if (step === 'sku') {
              await writer.updateSkus(skuBulkUpdateRequest(gid, baseline.targets.filter(v => v.observedSku !== v.targetSku)));
            } else if (step === 'cleanup') await writer.removeAdjustTag(gid);
            else if (native && step !== 'content') {
              await native.apply(step, structuredClone(target));
            } else if (rehearsal && (step === 'content' || step === 'publication')) {
              await rehearsal.apply(step, structuredClone(target));
            } else stop('MAINTENANCE_SCOPE', 'Unexpected maintenance stage.');
          }
          if (maintenanceDigest(await read()) !== maintenanceDigest(expected)) {
            stop('MAINTENANCE_UNCERTAIN', 'Reconcile the claimed stage without resending.');
          }
          guard();
          checkpoint.receipts[index]!.verifiedAt = this.clock();
          child = this.journal.updateChild({ ...child, maintenance: checkpoint }, { event: 'maintenance_verified', step, digest });
        }
        prior = expected;
      }
    } else {
      if (state.tagPresent) {
        requireExclusiveProductWrite(this.clock(), 'adjust', false);
        if (child.tagClaimedAt !== undefined) stop('EXPORT_GROUP_ADJUST_UNCERTAIN', 'Reconcile the prior tag change.');
        guard();
        child = this.journal.updateChild({ ...child, tagClaimedAt: this.clock() }, { event: 'adjust_removal_claimed', gid });
        await writer.removeAdjustTag(gid);
        state = await verify();
        if (state.tagPresent) stop('EXPORT_GROUP_ADJUST_UNCERTAIN', 'Reconcile the current Shopify tag before writing SKUs.');
      }
      if (!state.finished) {
        if (child.journal.directFinalization && !state.tagPresent && child.journal.directFinalization.verifiedAt) {
          stop('EXPORT_GROUP_SKU_CHANGED', 'A verified SKU result changed.');
        }
        await this.verifySources([plan], false, true);
        if (legacyOwnership) await this.evidence.assertSkuOwners(gid, expected);
        state = await verify();
        if (state.tagPresent) stop('EXPORT_GROUP_ADJUST_UNCERTAIN', 'The Shopify adjust tag changed before the SKU write.');
        const pending = state.targets.filter(row => row.observedSku !== row.targetSku);
        if (pending.length) {
          if (child.skuDispatchAt !== undefined) stop('EXPORT_GROUP_SKU_UNCERTAIN', 'Reconcile the earlier SKU request before proceeding.');
          guard();
          const request = skuBulkUpdateRequest(gid, pending);
          child = this.journal.updateChild({ ...child, skuDispatchAt: this.clock() },
            { event: 'sku_dispatch_claimed', gid, requestDigest: mockupifyDigest(request) });
          await writer.updateSkus(request);
        }
      }
    }
    state = await verify();
    if (!state.finished) stop('EXPORT_GROUP_SKU_UNVERIFIED', 'Require completed final SKU readback before updating any sheet.');
    if (legacyOwnership) await this.evidence.assertSkuOwners(gid, expected);
    child = current();
    const now = this.clock();
    if (child.journal.directFinalization?.verifiedAt === undefined) {
      child = this.journal.updateChild({ ...child, journal: { ...child.journal, directFinalization: {
        ...child.journal.directFinalization!, verifiedAt: now,
      } } }, { event: 'final_skus_verified', at: now });
    }
    if (!legacyOwnership && this.provider.mode === 'production') {
      const media = await this.evidence.readMedia?.(gid);
      if (media?.mediaContentType !== 'IMAGE' || media.status !== 'READY') {
        stop('SHOPIFY_ARTWORK_PENDING', 'Await a ready image on this exact exported product.');
      }
      guard();
      child = this.journal.updateChild(child, { event: 'export_product_media_ready', at: this.clock(),
        gid, media, designId: group.designId, exportId: group.exportId, preparedSha256: plan.artwork.preparedSha256,
        renderedArtworkBytesVerified: false });
    }
    const assignment = skuHandoff.assignment;
    const locate = async (tracked: boolean) => (await this.verifySources([plan], tracked, true)).find(r => r.productSku === sku)!.sourceRow;
    const sourceRow = await locate(!!child.journal.trackedCompletion);
    const asset = child.finishedArtwork ?? plan.productionRow!.mockupAsset!;
    if (!asset.driveFileId || !asset.productionSha256) stop('ARTWORK_RECONCILIATION_REQUIRED', 'Require final Drive proof.');
    const record: PendingIntegration = { artworkSku: assignment.artworkSku, productSku: sku, title: plan.source.title ?? '',
      designer: plan.review.designerAttribution, sourceRow, productGid: gid,
      shopDomain: plan.review.shop.domain, correlationId: plan.correlation.correlationId, completedAt: child.journal.trackedCompletion?.firstVerifiedAt ?? now,
      synchronizedAt: now, artworkDriveId: asset.driveFileId, artworkSha256: asset.productionSha256 };
    guard();
    const tracking = await savePendingIntegration(record, sheet, guard);
    const trackedCompletion = child.journal.trackedCompletion ?? { key: tracking.key, verificationDigest: state.digest,
      firstVerifiedAt: now, backlogVerifiedAt: this.clock() };
    if (!child.journal.trackedCompletion) child = this.journal.updateChild({ ...child, journal: { ...child.journal, trackedCompletion } },
      { event: 'pending_integrations_readback', at: this.clock() });
    if (trackedCompletion.key !== tracking.key || trackedCompletion.verificationDigest !== state.digest || !(await verify()).finished) {
      stop('EXPORT_GROUP_SKU_UNVERIFIED', 'The final SKU or tracking evidence changed.');
    }
    await verifyPendingIntegration(record, sheet);
    const binding = async () => {
      if (await locate(true) !== sourceRow) stop('EXPORT_GROUP_SOURCE_CHANGED', 'Rebind before writing a moved assignment.');
    };
    await binding();
    await markTrackedMasterInput(record, sheet, guard, this.masterInputHeaderRow, binding);
    return this.journal.updateChild({ ...child, journal: { ...child.journal, trackedCompletion: {
      ...trackedCompletion, completedAt: this.clock(),
    } } }, { event: 'tracked_master_input_completion', at: this.clock() }, () => settle?.(!!trackedCompletion.verificationDigest));
  }
}

// Acquire the workbook before the ordinary Worker pipeline lease.
export async function runSharedArtworkCycle(options: {
  store: Store;
  production?: { lease: string; env: NodeJS.ProcessEnv; groupId: string; guard: () => void };
  policy: AdmissionPolicy;
  clock: () => number;
  provider: GroupProvider;
  evidence: GroupEvidence;
  writer: SkuWriter;
  sheet: Sheet;
  coordinate?: NonNullable<Parameters<typeof withMasterInputCoordination>[2]>;
  readRegistry: () => ProductionRegistry;
  select: () => ReturnType<typeof selectSheetQueue>;
  prepareOnce: (rows: readonly QueuedSource[]) => Promise<Uint8Array>;
  planRow: (row: QueuedSource, asset: Uint8Array) => Promise<SupervisedMockupifyPlan>;
  readPrepared: (sha256: string) => Promise<Uint8Array>;
}) {
  const { store, policy, provider, evidence, writer, sheet, clock } = options;
  const production = options.production;
  const mode = production ? 'production' : 'simulate';
  if ((production && evidence.rehearsal) || (!production && evidence.native)) stop('MAINTENANCE_SCOPE', 'Rehearsal requires simulation.');
  if ((!production && typeof options.coordinate !== 'function') || [provider, writer, sheet].some(adapter => adapter.mode !== mode) ||
      (production && (production.env.TEES4_SHARED_ARTWORK_EXPORT !== 'true' || !/^[a-f0-9]{64}$/.test(production.groupId)))) {
    stop('EXPORT_GROUP_SCOPE', 'Require matching adapters and explicit group authorization.');
  }
  const coordinated: Sheet = {
    mode: sheet.mode, get: (range, render) => sheet.get(range, render), readBacklog: () => sheet.readBacklog(),
    ensureBacklog: headers => trackCoordinatedWorkbookWrite(() => sheet.ensureBacklog(headers)),
    putCells: cells => trackCoordinatedWorkbookWrite(() => sheet.putCells(cells)),
    insertBacklog: (key, values) => trackCoordinatedWorkbookWrite(() => sheet.insertBacklog(key, values)),
    updateBacklog: (row, values) => trackCoordinatedWorkbookWrite(() => sheet.updateBacklog(row, values)),
  };
  const run = async () => {
    const lease = production ? production.lease : store.productionPipeline.acquire();
    try {
      const journal = production ? store.productionExportGroups(() => {
        const current = options.readRegistry();
        const { groups, ...ordinary } = current;
        if (groups?.pending && groups.pending !== production.groupId) stop('EXPORT_GROUP_CAPACITY', 'Conflicting group.');
        if (!standingQueueRoute(ordinary, policy.shopId, policy.digest).allowAdmission) {
          stop('EXPORT_GROUP_CAPACITY', 'Another export owns the slot.');
        }
        return current.historicalSheetHolds ?? [];
      }) : store.simulatedExportGroups();
      const guard = () => {
        store.productionPipeline.guard(lease);
        if (production) { assertCoordinatedGroup(); production.guard(); }
        const registry = options.readRegistry();
        const { groups, ...ordinary } = registry;
        if ((groups?.pending && groups.pending !== production?.groupId) ||
            !standingQueueRoute(ordinary, policy.shopId, policy.digest).allowAdmission) {
          stop('EXPORT_GROUP_CAPACITY', 'Another operation owns the slot.');
        }
      };
      const worker = new MockupifyExportGroupWorker(journal, policy, provider, evidence, clock, guard);
      guard();
      let asset: Uint8Array | undefined;
      const group = journal.pending()?.group ?? await worker.prepare(options.select(), options.readRegistry(),
        async rows => asset = await options.prepareOnce(rows), options.planRow, production?.groupId);
      if (production && group.id !== production.groupId) stop('EXPORT_GROUP_SCOPE', 'The registered parent differs from the approved group.');
      const collisions = new Set<number>();
      function snapshot() {
        const data = journal.read(group.id);
        return { ...data, children: data.children.map(c => collisions.has(c.templateId) && !c.issue ?
          { ...c, issue: 'HEXTOM_PRODUCT_CONFLICT' } : c) };
      }
      let current = group;
      // Never enter a second dispatch after an uncertain response. Each step
      // commits independently and restarts from the same parent identity.
      for (let step = 0; step < 3 && current.exportId === null; step++) {
        if (current.batchId !== null && current.designId === null && !current.claims.upload_design && !asset) {
          asset = await options.readPrepared(journal.read(group.id).children[0]!.journal.plan.artwork.preparedSha256);
        }
        try {
          current = await worker.advance(group.id, asset);
        } catch (error) {
          if (!(error instanceof WorkerError) || error.code !== 'HEXTOM_PRODUCT_CONFLICT') throw error;
          for (const child of journal.read(group.id).children) collisions.add(child.templateId);
          return snapshot();
        }
      }
      // An accepted ID is durable. The scheduled caller arms its first detail
      // read after the cooldown, without a second observation in this pass.
      if (production && group.exportId === null && current.exportId !== null &&
          current.claims.start_export?.state === 'acknowledged') return journal.read(group.id);
      current = await worker.observe(group.id);
      if (current.terminal) {
        for (const child of journal.read(group.id).children) {
          if (child.issue === 'EXPORT_GROUP_SHOPIFY_MISMATCH' && !child.journal.skuHandoff && !child.journal.trackedCompletion) {
            journal.updateChild({ ...child, issue: null }, { event: 'recheck_initial_product', at: clock() });
          } else if (child.issue || child.journal.trackedCompletion?.completedAt) continue;
          const fresh = journal.read(group.id).children.find(c => c.templateId === child.templateId)!;
          if (!fresh.issue && !fresh.journal.trackedCompletion?.completedAt) {
            try {
              await worker.finish(group.id, child.journal.plan.correlation.productSku, writer, coordinated);
            } catch (error) {
              if (error instanceof WorkerError && error.code === 'HEXTOM_PRODUCT_CONFLICT') {
                collisions.add(child.templateId);
                continue;
              }
              // A missing image is transient. Retry this garment on the next observation.
              if (error instanceof WorkerError && error.code === 'SHOPIFY_ARTWORK_PENDING') continue;
              if ((evidence.rehearsal || evidence.native) && error instanceof WorkerError && error.code === 'MAINTENANCE_POLICY_HOLD') {
                const held = journal.read(group.id).children.find(c => c.templateId === fresh.templateId)!;
                journal.updateChild({ ...held, issue: error.code }, { event: 'maintenance_policy_hold', at: clock() });
                continue;
              }
              if (!(error instanceof WorkerError) || error.code !== 'EXPORT_GROUP_SHOPIFY_MISMATCH') throw error;
              journal.updateChild({ ...fresh, issue: error.code }, { event: 'garment_held', at: clock() });
            }
          }
        }
      }
      return snapshot();
    } finally {
      if (!production) store.productionPipeline.release(lease);
    }
  };
  return production ? { acquired: true as const, value: await run() } : withMasterInputCoordination('worker', run, options.coordinate);
}
