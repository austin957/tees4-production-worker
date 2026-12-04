import { isDeepStrictEqual } from 'node:util';
import { assertMockupifyPng } from './mockupify-preparation.js';
import type { MockupifyExportBindingRecord } from './mockupify-planning.js';
import type { MockupifyApproval, MockupifyOperation } from './mockupify-writer-model.js';
import type { mockupifyReadOnly, parseExportDetail } from './mockupify-readonly.js';
import { assertGroupExportWindow, assertSameGroupPlan } from './production-group.js';
import type { ArtworkGroupPlan } from './production-group.js';
import type { ArtworkGroupJournal, GroupReadback, GroupRequest } from './production-group-journal.js';
import { matchesMockupifyInitialProduct } from './mockupify-writer.js';
import { readStableShopifyProduct, shopifyGid } from './shopify-readonly.js';
import type { ShopifyReadonlyClient } from './shopify-readonly.js';
import { asWorkerError, WorkerError } from './model.js';

type Reader = ReturnType<typeof mockupifyReadOnly>;
type Observation = {
  plan: ArtworkGroupPlan;
  shopifyCatalogComplete: boolean;
  conflictingProductSkus: string[];
  registryClear: boolean;
  publicationAccess: boolean;
  batches: Awaited<ReturnType<Reader['listBatches']>>;
  designs: Awaited<ReturnType<Reader['listDesigns']>>;
  exports: Awaited<ReturnType<Reader['listExports']>>;
};
type SimulatedProvider = {
  mode: 'simulate';
  preflight: () => Promise<Observation>;
  send: (request: GroupRequest['request'], png?: Uint8Array) => Promise<number>;
  readOperation: (request: GroupRequest['request'], claimedAt: number) => Promise<GroupReadback[]>;
};

function stop(code: string, message: string): never { throw new WorkerError(code, message); }

function verifySimulatedPreflight(plan: ArtworkGroupPlan, preview: GroupRequest, observed: Observation) {
  assertSameGroupPlan(plan, observed.plan);
  if (!observed.shopifyCatalogComplete || observed.conflictingProductSkus.length || !observed.registryClear || !observed.publicationAccess) {
    stop('GROUP_SHOPIFY_OR_REGISTRY_CONFLICT', 'Require complete fresh Shopify coverage, publication-read access and a clear production registry.');
  }
  if ([observed.batches, observed.designs, observed.exports].some(list => new Set(list.map(record => record.id)).size !== list.length)) {
    stop('GROUP_PROVIDER_INCOMPLETE', 'Provider lists must be complete and unambiguous.');
  }
  const { request, expectedDesigns } = preview;
  const name = plan.group.batchName;
  const batchId = request.operation === 'create_batch' ? null :
    request.operation === 'upload_design' ? request.fields.batch : request.json.batch;
  const batches = observed.batches.filter(batch => batch.name === name || batch.id === batchId);
  const designs = observed.designs.filter(design => design.batchName === name || batchId !== null && design.batchId === batchId ||
    plan.designs.some(member => member.designReference === design.designReference));
  const conflicts = observed.exports.some(item => item.batch?.name === name || batchId !== null && item.batch?.id === batchId ||
    request.operation === 'start_export' && (item.status === 'exporting' || item.status === 'generating_images'));
  if (conflicts || designs.length !== expectedDesigns.length ||
      (batchId === null ? batches.length !== 0 : batches.length !== 1 || batches[0]!.name !== name ||
        batches[0]!.id !== batchId || batches[0]!.designsCount !== expectedDesigns.length) ||
      designs.some(design => design.batchName !== name || design.batchId !== batchId ||
        !expectedDesigns.some(expected => expected.id === design.id && expected.reference === design.designReference))) {
    stop('GROUP_REMOTE_MEMBERSHIP_CONFLICT', 'Reconcile the isolated batch, its exact design membership and any existing exports.');
  }
}

/** Only synthetic providers are wired to this coordinator. No production transport is exposed. */
export class ArtworkGroupSimulation {
  constructor(private readonly journal: ArtworkGroupJournal, private readonly provider: SimulatedProvider,
    private readonly clock = Date.now, private readonly margin?: number) {
    if (provider.mode !== 'simulate') stop('GROUP_LIVE_DISPATCH_UNAVAILABLE', 'Group execution is simulation only.');
  }

  async dispatch(groupId: string, operation: MockupifyOperation, scope: string, approval: MockupifyApproval, png?: Uint8Array) {
    if (this.journal.claimEntry(groupId, operation, scope)) {
      return stop('GROUP_OPERATION_ALREADY_CLAIMED', 'Reconcile the existing claim instead of sending it again.');
    }
    const plan = this.journal.plan(groupId);
    const preview = this.journal.preview(groupId, operation, scope);
    const { request } = preview;
    const bytes = png && Buffer.from(png);
    if (request.operation === 'upload_design') assertMockupifyPng(bytes ?? Buffer.alloc(0), request.file.sha256);
    const observed = await this.provider.preflight();
    verifySimulatedPreflight(plan, preview, observed);
    const checkWindow = (now: number) => {
      if (operation === 'start_export') assertGroupExportWindow(plan, now, this.margin);
      return now;
    };
    this.journal.claim(groupId, preview, approval, () => checkWindow(this.clock()));
    try {
      const now = checkWindow(this.clock());
      if (approval.expiresAt <= now) stop('GROUP_APPROVAL_INVALID', 'The operation approval expired before sending.');
      const id = await this.provider.send(request, bytes);
      return await this.reconcileClaim(groupId, operation, scope, id);
    } catch (error) {
      this.journal.observe(groupId, this.clock(), { operation, scope, issue: asWorkerError(error).code });
      throw error;
    }
  }

  async reconcileClaim(groupId: string, operation: MockupifyOperation, scope: string, responseId?: number) {
    const entry = this.journal.claimEntry(groupId, operation, scope);
    if (!entry) return stop('GROUP_CLAIM_REQUIRED', 'Reconcile an existing group claim only.');
    const { claim } = entry;
    const matches = await this.provider.readOperation(claim.request, claim.claimedAt);
    if (matches.length !== 1 || responseId !== undefined && responseId !== matches[0]!.id) {
      return stop('GROUP_OPERATION_UNCERTAIN', 'Preserve the claim until an independent observation proves the outcome.');
    }
    return this.journal.acknowledge(groupId, operation, scope, matches[0]!);
  }
}

type MemberOutcome = {
  productSku: string; shopifyProductGid: string | null;
  status: 'VERIFIED_INITIAL_PRODUCT' | 'HELD'; issue?: string; publicationObserved?: boolean;
  variantIds?: string[]; bindingEvidence?: MockupifyExportBindingRecord;
};

export async function reconcileArtworkGroupExport(journal: ArtworkGroupJournal, groupId: string, exportScope: string,
  detail: ReturnType<typeof parseExportDetail>, shopify: Pick<ShopifyReadonlyClient, 'verifyShop' | 'verifyExportPublicationAccess' | 'productForExport'>,
  clock = Date.now) {
  const plan = journal.plan(groupId);
  const entry = journal.claimEntry(groupId, 'start_export', exportScope);
  const record = (members: MemberOutcome[]) => journal.recordReadback(groupId, clock(), history => {
    const prior = history.flatMap(event => {
      const body = event as { event?: string; members?: MemberOutcome[] };
      return body.event === 'export_readback' && Array.isArray(body.members) ? body.members : [];
    });
    return members.map(member => {
      const attributed = prior.filter(saved => saved.productSku === member.productSku);
      const gid = member.shopifyProductGid;
      const publicationObserved = member.publicationObserved === true || attributed.some(saved => saved.publicationObserved);
      const conflicting = !!gid && (attributed.some(saved => saved.shopifyProductGid && saved.shopifyProductGid !== gid) ||
        prior.some(saved => saved.productSku !== member.productSku && saved.shopifyProductGid === gid));
      if ((publicationObserved || conflicting) && (member.status === 'VERIFIED_INITIAL_PRODUCT' || !member.issue)) {
        const { variantIds: _variantIds, bindingEvidence: _bindingEvidence, ...result } = member;
        return { ...result, status: 'HELD' as const, publicationObserved, issue: 'GROUP_MEMBER_READBACK_CONFLICT' };
      }
      return member;
    });
  });
  const held = (issue: string) => record(plan.designs.map(design => ({
    productSku: design.productSku, status: 'HELD', shopifyProductGid: null, issue,
  })));
  if (!entry?.remoteId || entry.claim.request.operation !== 'start_export' || detail.id !== entry.remoteId ||
      detail.batch?.id !== entry.claim.request.json.batch || detail.batch.name !== plan.group.batchName ||
      detail.batch.designsCount !== entry.claim.expectedDesigns.length ||
      !Number.isFinite(Date.parse(detail.created)) || Date.parse(detail.created) < entry.claim.claimedAt - 1000 ||
      detail.status !== 'finished' && detail.status !== 'failed') return held('GROUP_EXPORT_ID_OR_TERMINAL_STATE_UNVERIFIED');

  const expected = new Map(entry.claim.expectedDesigns.map(design => [design.id, design]));
  const byScope = new Map(plan.designs.map(design => [design.designScope, design]));
  const products = new Map<number, typeof detail.products[number]>();
  const sourceRows = new Map(plan.group.assignments.filter(member => !member.issues.length)
    .map(member => [member.productSku, member.sourceRow]));
  const productGids = new Set<string>();
  for (const product of detail.products) {
    const match = expected.get(product.design.id);
    const design = match && byScope.get(match.scope);
    const gid = product.shopifyProductGid;
    if (!design || product.design.designReference !== match.reference || product.product.id !== design.templateId ||
        !isDeepStrictEqual(product.colorIds, design.colors.map(color => color.id)) || products.has(product.design.id) ||
        !!gid && (productGids.has(gid) || product.shopifyProductId !== null && gid !== 'gid://shopify/Product/' + product.shopifyProductId)) {
      return held('GROUP_EXPORT_MEMBERSHIP_UNVERIFIED');
    }
    products.set(product.design.id, product);
    if (gid) productGids.add(gid);
  }
  if (detail.errors.some(error => {
    const match = expected.get(error.designId);
    return !match || byScope.get(match.scope)?.templateId !== error.productId;
  })) return held('GROUP_EXPORT_MEMBERSHIP_UNVERIFIED');

  const verifyShop = async () => {
    const shop = await shopify.verifyShop();
    if (plan.designs.some(design => shop.id !== design.review.shop.id || shop.domain !== design.review.shop.domain)) {
      stop('GROUP_SHOP_MISMATCH', 'The readback shop must match every approved member.');
    }
  };
  try {
    await verifyShop();
    await shopify.verifyExportPublicationAccess();
  } catch (error) { return held(asWorkerError(error).code); }
  const members: MemberOutcome[] = [];
  for (const { id, scope } of expected.values()) {
    const design = byScope.get(scope)!;
    const product = products.get(id);
    const gid = product?.shopifyProductGid ?? null;
    const outcome: MemberOutcome = { productSku: design.productSku, status: 'HELD', shopifyProductGid: gid };
    const errorForDesign = detail.errors.some(error => error.designId === id);
    if (!gid || product?.status !== 'created' || errorForDesign) outcome.issue = 'GROUP_MEMBER_EXPORT_UNVERIFIED';
    else {
      try {
        shopifyGid(gid, 'Product');
        const snapshot = await readStableShopifyProduct({ product: async productId => {
          const value = await shopify.productForExport(productId);
          if (value.publishedAt !== null || value.hasSalesChannelPublication === true) outcome.publicationObserved = true;
          return value;
        } }, gid);
        const safety = design.review.publicationSafety;
        const withinHold = safety && safety.startsAt <= entry.claim.claimedAt && clock() < safety.endsAt;
        const orderedVariants = snapshot?.variants.map(variant => variant.selectedOptions.map(option => [option.name, option.value]));
        const expectedVariants = design.review.product.variants?.map(variant => [
          ['Color', variant.options.Color], ['Size', variant.options.Size],
        ]);
        const sourceRow = sourceRows.get(design.productSku);
        if (sourceRow && !outcome.publicationObserved && withinHold &&
            snapshot?.options.length === 2 && snapshot.options[0]?.name === 'Color' && snapshot.options[0].position === 1 &&
            snapshot.options[1]?.name === 'Size' && snapshot.options[1].position === 2 &&
            isDeepStrictEqual(orderedVariants, expectedVariants) &&
            matchesMockupifyInitialProduct(snapshot, gid, design, id, detail.created,
              snapshot.descriptionHtml === design.review.product.descriptionHtml)) {
          outcome.variantIds = snapshot.variants.map(variant => shopifyGid(variant.id, 'ProductVariant'));
          outcome.bindingEvidence = { spreadsheetId: plan.group.spreadsheetId, sourceRow,
            artworkSku: plan.group.artworkSku, productSku: design.productSku, mockupifyBatchId: detail.batch.id,
            mockupifyDesignId: id, mockupifyTemplateId: design.templateId, mockupifyColorIds: design.colors.map(color => color.id),
            mockupifyExportId: detail.id, shopifyShopGid: design.review.shop.id, shopifyProductGid: gid };
          outcome.status = 'VERIFIED_INITIAL_PRODUCT';
        } else outcome.issue = 'GROUP_MEMBER_SHOPIFY_READBACK_UNVERIFIED';
      } catch (error) {
        outcome.status = 'HELD';
        if (asWorkerError(error).code === 'SHOPIFY_PUBLICATION_CHANGED') outcome.publicationObserved = true;
        outcome.issue = asWorkerError(error).code;
      }
    }
    members.push(outcome);
  }
  let finalShopIssue: string | null = null;
  try { await verifyShop(); }
  catch (error) { finalShopIssue = asWorkerError(error).code; }
  return record(members.map(member => {
    const safety = plan.designs.find(design => design.productSku === member.productSku)?.review.publicationSafety;
    if (member.status === 'VERIFIED_INITIAL_PRODUCT' && (finalShopIssue || !safety || clock() >= safety.endsAt)) {
      const { variantIds: _variantIds, bindingEvidence: _bindingEvidence, ...result } = member;
      return { ...result, status: 'HELD', issue: finalShopIssue ?? 'GROUP_HEXTOM_HOLD_EXPIRED' };
    }
    return member;
  }));
}
