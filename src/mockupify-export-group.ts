import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { WorkerError } from './model.js';
import { masterInput } from './sheets.js';
import { mockupifyDigest, mockupifyInitialSku, mockupifyRequestDigest } from './mockupify-writer-model.js';
import type { MockupifyClaim, MockupifyOperation, MockupifyPost, SupervisedMockupifyPlan, SupervisedSourceRow } from './mockupify-writer-model.js';
import type { GroupChild, ExportGroup, GroupPilot, MockupifyExportGroupJournal } from './mockupify-export-group-journal.js';
import type { mockupifyReadOnly } from './mockupify-readonly.js';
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

type Reads = Pick<ReturnType<typeof mockupifyReadOnly>, 'listBatches' | 'listDesigns' | 'listProducts' | 'listExports' | 'getExport'>;
type Detail = Awaited<ReturnType<Reads['getExport']>>;
export type GroupProvider = Reads & { mode: GroupPilot['mode'];
  send(request: MockupifyPost, png: Uint8Array | undefined, dispatch: GroupDispatch): Promise<number>;
  verifyDesign?(group: ExportGroup, plan: SupervisedMockupifyPlan): Promise<void>;
};
export interface GroupDispatch {
  group: ExportGroup;
  plans: readonly SupervisedMockupifyPlan[];
  guard: () => void;
}
export interface GroupEvidence {
  shopId: string;
  readSource(): Promise<SupervisedSourceRow[]>;
  readProduct(gid: string): Promise<ProductRead>;
  verifyPreflight(plans: readonly SupervisedMockupifyPlan[], operation: MockupifyOperation): Promise<number | void>;
  verifyArtwork(plan: SupervisedMockupifyPlan): Promise<void>;
  assertSkuOwners(gid: string, expected: ReadonlyMap<string, string>): Promise<void>;
}
type SkuWriter = { mode: GroupPilot['mode']; removeAdjustTag(gid: string): Promise<void>;
  updateSkus(request: ReturnType<typeof skuBulkUpdateRequest>): Promise<void> };
type Sheet = TrackedCompletionSheet & { mode: GroupPilot['mode'] };

function stop(code: string, message: string): never { throw new WorkerError(code, message); }

function sameSelection(left: readonly number[], right: readonly number[]) {
  return left.length === right.length && new Set(left).size === left.length && left.every(id => right.includes(id));
}

export function groupedTemporarySkuOverlap(plans: readonly SupervisedMockupifyPlan[]) {
  const identity = (plan: SupervisedMockupifyPlan) => new Set((plan.review.product.variants ?? [])
    // Both garments share the provider-assigned design ID. Its value has no effect on a collision.
    .map(({ options }) => mockupifyInitialSku(1, options.Color!, options.Size!)));
  const [first, second] = plans.map(identity);
  const shared = first && second ? [...first].filter(sku => second.has(sku)).sort() : [];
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
  constructor(private readonly journal: MockupifyExportGroupJournal, private readonly pilot: GroupPilot,
    private readonly provider: GroupProvider, private readonly evidence: GroupEvidence, private readonly clock = Date.now,
    private readonly guardAuthority = () => {}, private readonly masterInputHeaderRow = 1) {}

  private authorize(id: string, writing = true) {
    const state = this.journal.read(id);
    const targets = state.children.map(child => ({ productSku: child.journal.plan.correlation.productSku, templateId: child.templateId }));
    if (this.pilot.enabled !== true || this.pilot.mode !== this.journal.mode || this.provider.mode !== this.journal.mode ||
        !Number.isFinite(this.pilot.expiresAt) || (writing && this.pilot.expiresAt <= this.clock()) ||
        this.pilot.manifestDigest !== state.group.digest || this.pilot.reviewedSiblingDigest !== state.group.reviewedSiblingDigest ||
        !isDeepStrictEqual(targets,
          [...this.pilot.targets].sort((a, b) => a.productSku.localeCompare(b.productSku))) ||
        state.children.some(child => child.journal.plan.review.shop.id !== this.evidence.shopId)) {
      stop('EXPORT_GROUP_PILOT_REQUIRED', 'Require the exact authorized pilot and shop.');
    }
    return state;
  }

  register(plans: readonly SupervisedMockupifyPlan[]) {
    if (this.provider.mode !== this.journal.mode || plans.some(plan => plan.review.shop.id !== this.evidence.shopId)) {
      stop('EXPORT_GROUP_PILOT_REQUIRED', 'Require the authorized adapter and exact shop.');
    }
    this.guardAuthority();
    this.reviewTemporarySkuOverlap(plans);
    return this.journal.register(plans, this.pilot, this.clock());
  }

  private reviewTemporarySkuOverlap(plans: readonly SupervisedMockupifyPlan[]) {
    if (this.pilot.mode !== 'production') return;
    const overlap = groupedTemporarySkuOverlap(plans);
    if (!overlap.count) return;
    const review = this.pilot.temporarySkuEvidence;
    if (!review || review.overlapDigest !== overlap.digest || review.reviewedBy !== this.pilot.approval?.by ||
        !review.providerEvidence?.trim() || !review.reviewedBy?.trim()) {
      stop('EXPORT_GROUP_TEMP_SKU_OVERLAP_UNVERIFIED', 'Require reviewed provider evidence for these exact overlapping temporary SKUs.');
    }
    return review;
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

  private async verifySources(plans: readonly SupervisedMockupifyPlan[], allowCompletion = false) {
    const rows = await this.evidence.readSource();
    for (const plan of plans) {
      const sameSku = rows.filter(row => row.productSku === plan.source.productSku);
      const row = sameSku[0];
      if (!row || sameSku.length !== 1 || rows.filter(item => item.sourceRow === row.sourceRow).length !== 1 ||
          (row.completion !== null && !(allowCompletion && row.completion === 'Yes')) ||
          !isDeepStrictEqual({ ...row, completion: null }, plan.source) ||
          mockupifyDigest([masterInput, [{ ...row, completion: null }]]) !== plan.sourceEvidence) {
        stop('EXPORT_GROUP_SOURCE_CHANGED', 'The exact approved Master Input assignment changed.');
      }
    }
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
    const temporarySkuReview = op === 'start_export' ? this.reviewTemporarySkuOverlap(plans) : undefined;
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
    const safeUntil = await this.evidence.verifyPreflight(plans, op);
    const guard = () => {
      this.protect(id, op === 'start_export');
      const reserve = op === 'start_export' ? 60 * 60_000 : unattendedCheckpointReserveMs;
      if (this.pilot.mode === 'production' && (typeof safeUntil !== 'number' || !Number.isSafeInteger(safeUntil) ||
          safeUntil - this.clock() <= reserve)) {
        stop('EXPORT_GROUP_PUBLICATION_WINDOW', 'Independent isolation must still cover the operation at dispatch.');
      }
    };
    await this.verifySources(plans);
    if (op === 'create_batch' && (await this.provider.listBatches()).some(row => row.name === group.batchName)) {
      stop('EXPORT_GROUP_PROVIDER_DUPLICATE', 'A batch with this group identity already exists.');
    }
    if (op === 'upload_design') await this.checkBatch(group, 0);
    if (op === 'start_export') {
      await this.checkBatch(group, 1);
      await this.provider.verifyDesign?.(group, plan);
      if ((await this.provider.listExports()).some(row => row.batch?.id === group.batchId ||
          row.status === 'generating_images' || row.status === 'exporting')) {
        stop('EXPORT_GROUP_PROVIDER_DUPLICATE', 'Reconcile existing or active provider exports before dispatch.');
      }
    }
    const requestDigest = mockupifyRequestDigest(request);
    const claim: MockupifyClaim = { request, requestDigest, claimedAt: this.clock(), designId: group.designId, state: 'dispatching',
      approval: { operation: op, digest: this.pilot.manifestDigest,
        by: this.pilot.approval?.by ?? 'simulated group pilot',
        evidence: this.pilot.approval ? `${this.pilot.approval.evidence} (reviewed siblings ${this.pilot.reviewedSiblingDigest})` +
          (temporarySkuReview ? ` (temporary SKU overlap ${temporarySkuReview.overlapDigest}: ${temporarySkuReview.providerEvidence})` : '') :
          'Exact allowlisted manifest', expiresAt: this.pilot.expiresAt } };
    const dispatch = this.journal.claim(group, claim, guard);
    let remote: number;
    try {
      guard();
      remote = await this.provider.send(request, op === 'upload_design' ? png : undefined, {
        group: dispatch, plans, guard,
      });
      if (!Number.isSafeInteger(remote) || remote <= 0) stop('EXPORT_GROUP_ACK_INVALID', 'The response did not identify a provider record.');
    } catch {
      this.journal.updateGroup({ ...dispatch, claims: { ...dispatch.claims, [op]: { ...dispatch.claims[op]!, state: 'uncertain' } } },
        { event: 'uncertain', operation: op, at: this.clock() });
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
    if (op === 'upload_design') await this.provider.verifyDesign?.({ ...group, designId: ids[0]! }, children[0]!.journal.plan);
    if (op === 'start_export') await this.exportDetail({ ...group, exportId: ids[0]! }, children);
    this.guardAuthority();
    return this.acknowledge(group, op, ids[0]!, 'recovered');
  }

  private async exportDetail(group: ExportGroup, children: GroupChild[]) {
    const detail = await this.provider.getExport(group.exportId!);
    if (detail.id !== group.exportId || detail.batch?.id !== group.batchId || detail.batch.name !== group.batchName ||
        Date.parse(detail.created) < group.claims.start_export!.claimedAt - 1_000 ||
        detail.products.some(row => row.design.id !== group.designId ||
          (row.design.designReference !== null && row.design.designReference !== group.designReference) ||
          !children.some(child => child.templateId === row.product.id)) ||
        new Set(detail.products.map(row => row.product.id)).size !== detail.products.length ||
        detail.errors.some(row => row.designId !== group.designId || !children.some(child => child.templateId === row.productId))) {
      stop('EXPORT_GROUP_LINKAGE', 'Provider results contain unexpected or ambiguous group members.');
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
    if (group.terminal) return group;
    const detail = await this.exportDetail(group, children);
    if (detail.status !== 'finished' && detail.status !== 'failed') return group;
    const observed = children.map(child => {
      const row = detail.products.find(item => item.product.id === child.templateId);
      const j = child.journal;
      const gid = row ? observedProductId(row) : null;
      const eligible = row?.status === 'created' && !!row.shopifyProductGid &&
        sameSelection(row.colorIds, j.plan.correlation.mockupifyColorIds) &&
        !detail.errors.some(error => error.designId === group.designId && error.productId === child.templateId);
      return { ...child, issue: eligible ? null : row ? 'EXPORT_GROUP_CHILD_UNVERIFIED' : 'EXPORT_GROUP_CHILD_MISSING',
        journal: { ...j, batchId: group.batchId, designId: group.designId, exportId: group.exportId,
          exportTerminal: true, exportStatus: 'held' as const, shopifyProductGid: gid, observedProductGids: gid ? [gid] : [],
          claims: { start_export: group.claims.start_export! } } };
    });
    return this.journal.saveObserved({ ...group, terminal: true }, observed, { event: 'export_terminal', at: this.clock() });
  }

  async finish(id: string, sku: string, writer: SkuWriter, sheet: Sheet) {
    const { group, children } = this.authorize(id);
    let child = children.find(item => item.journal.plan.correlation.productSku === sku);
    if (!child || !group.terminal || child.issue || !child.journal.shopifyProductGid || writer.mode !== this.pilot.mode || sheet.mode !== this.pilot.mode) {
      return stop('EXPORT_GROUP_CHILD_UNVERIFIED', 'Require a verified group member and authorized downstream adapters.');
    }
    if (child.journal.trackedCompletion?.completedAt !== undefined) return child;
    const plan = child.journal.plan;
    const guard = () => this.protect(id);
    const gid = child.journal.shopifyProductGid!;
    const detail = await this.exportDetail(group, children);
    const published = detail.products.find(row => row.product.id === child!.templateId);
    if ((detail.status !== 'finished' && detail.status !== 'failed') || published?.status !== 'created' || published.shopifyProductGid !== gid ||
        !sameSelection(published.colorIds, plan.correlation.mockupifyColorIds) ||
        detail.errors.some(error => error.designId === group.designId && error.productId === child!.templateId)) {
      stop('EXPORT_GROUP_LINKAGE', 'The authoritative garment export evidence changed.');
    }
    guard();
    await this.verifySources([plan], !!child.journal.trackedCompletion);
    await this.evidence.verifyArtwork(plan);
    const read = async () => {
      const product = await readStableShopifyProduct({ product: key => this.evidence.readProduct(key) }, gid);
      if (!product) return stop('EXPORT_GROUP_SHOPIFY_UNSTABLE', 'Require two matching Shopify reads.');
      return product;
    };
    if (!child.journal.skuHandoff) {
      const product = await read();
      const review = plan.review;
      const description = review.expectedInitialDescription ?
        matchesInitialDescription(product.descriptionHtml ?? '', review.expectedInitialDescription.text) : product.descriptionHtml === review.product.descriptionHtml;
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
    const expected = new Map(skuHandoff.variants.map(row => [`${sku}-${row.color}-${row.size}`, row.variantId]));
    const current = () => this.journal.read(id).children.find(c => c.templateId === child!.templateId)!;
    const verify = async () => {
      const latest = current();
      const product = await read();
      if (product.publishedAt !== null || product.hasSalesChannelPublication !== false) {
        stop('EXPORT_GROUP_PUBLICATION_CHANGED', 'Require fresh proof that the garment is unpublished.');
      }
      const state = directSkuTargets(latest.journal, product);
      if (latest.journal.directFinalization && latest.journal.directFinalization.digest !== state.digest) {
        stop('EXPORT_GROUP_SKU_CHANGED', 'Shopify no longer matches the durable garment claim.');
      }
      return state;
    };
    await this.evidence.assertSkuOwners(gid, expected);
    let state = await verify();
    if (!child.journal.directFinalization) {
      guard();
      child = this.journal.updateChild({ ...child, journal: { ...child.journal, directFinalization: {
        digest: state.digest, claimedAt: this.clock(), publishedAt: null,
      } } }, { event: 'final_skus_claimed', at: this.clock() });
    }
    if (state.tagPresent) {
      guard();
      await writer.removeAdjustTag(gid);
      state = await verify();
      if (state.tagPresent) stop('EXPORT_GROUP_ADJUST_UNCERTAIN', 'Reconcile the current Shopify tag before writing SKUs.');
    }
    if (!state.finished) {
      await this.verifySources([plan]);
      await this.evidence.assertSkuOwners(gid, expected);
      state = await verify();
      if (state.tagPresent) stop('EXPORT_GROUP_ADJUST_UNCERTAIN', 'The Shopify adjust tag changed before the SKU write.');
      const pending = state.targets.filter(row => row.observedSku !== row.targetSku);
      if (pending.length) {
        guard();
        await writer.updateSkus(skuBulkUpdateRequest(gid, pending));
      }
    }
    state = await verify();
    if (!state.finished) stop('EXPORT_GROUP_SKU_UNVERIFIED', 'Require completed final SKU readback before updating any sheet.');
    await this.evidence.assertSkuOwners(gid, expected);
    child = current();
    const now = this.clock();
    if (child.journal.directFinalization?.verifiedAt === undefined) {
      child = this.journal.updateChild({ ...child, journal: { ...child.journal, directFinalization: {
        ...child.journal.directFinalization!, verifiedAt: now,
      } } }, { event: 'final_skus_verified', at: now });
    }
    const assignment = skuHandoff.assignment;
    const asset = plan.productionRow!.mockupAsset!;
    const record: PendingIntegration = { artworkSku: assignment.artworkSku, productSku: sku, title: plan.source.title ?? '',
      designer: plan.review.designerAttribution, sourceRow: assignment.rowNumber, productGid: gid,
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
    await this.verifySources([plan], true);
    await markTrackedMasterInput(record, sheet, guard, this.masterInputHeaderRow);
    return this.journal.updateChild({ ...child, journal: { ...child.journal, trackedCompletion: {
      ...trackedCompletion, completedAt: this.clock(),
    } } }, { event: 'tracked_master_input_completion', at: this.clock() });
  }
}
