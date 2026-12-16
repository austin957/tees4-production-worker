import { isDeepStrictEqual } from 'node:util';
import { withoutBatchStages } from './batch-stages.js';
import { readMasterInputSupervisedRows } from './google-sheets.js';
import { inspectMockupifyShopifyDuplicates } from './mockupify-export-preflight.js';
import { MockupifyExportGroupWorker } from './mockupify-export-group.js';
import { exportGroupDigest, exportGroupIdentity } from './mockupify-export-group-journal.js';
import type { ExportGroup, GroupPilot } from './mockupify-export-group-journal.js';
import { mockupifyGroupProvider } from './mockupify-export-group-provider.js';
import { mockupifyCorrelation } from './mockupify-preparation.js';
import { assertReview } from './mockupify-writer.js';
import { mockupifyDigest } from './mockupify-writer-model.js';
import type { SupervisedMockupifyPlan } from './mockupify-writer-model.js';
import { WorkerError } from './model.js';
import { parseAdmissionPolicy, assertStandingAdmissionPlan, admissionTemplate } from './production-admission-policy.js';
import { resolveStandingPhaseCColors } from './production-phase-c-artwork-evidence.js';
import { readVerifiedSupplierColors } from './production-supplier-color-mapping.js';
import { assertTemplateEvidenceGrant, projectedTemplateTags, readTemplateEvidence, verifyTemplateCatalog, verifyTemplateSupplierEvidence } from './production-template-evidence.js';
import { authenticatedTrackedCompletionSheet, pendingIntegrationHeaders } from './pending-integrations.js';
import { assertProductionWindow, unattendedCheckpointReserveMs } from './production-schedule.js';
import { masterInput } from './sheets.js';
import { readStableShopifyProduct, shopifyExportReadConfig, ShopifyReadonlyClient } from './shopify-readonly.js';
import type { ProductRead } from './shopify-readonly.js';
import { shopifySkuWriter } from './shopify-sku-write-adapter.js';
import { parseStarsObservation, starsSafety } from './stars-supervised.js';
import type { Store } from './store.js';

export interface ReviewedGroupSibling {
  productSku: string;
  templateId: number;
  batchId: number;
  designId: number;
  exportId: number;
  shopifyGid: string;
  productionSha256: string;
}

type LiveGroupPilot = GroupPilot & {
  mode: 'production';
  approval: { by: string; evidence: string };
  reviewedSiblings: readonly ReviewedGroupSibling[];
};

function reject(code: string, message: string): never { throw new WorkerError(code, message); }

export async function verifyGroupSibling(record: ReviewedGroupSibling, plans: readonly SupervisedMockupifyPlan[],
  journal: ReturnType<Store['getMockupifyJournal']>,
  provider: Pick<ReturnType<typeof mockupifyGroupProvider>, 'getExport'>,
  readProduct: (gid: string) => Promise<ProductRead | null>) {
  const first = plans[0]!;
  const handoff = journal.skuHandoff;
  const sibling = journal.plan;
  const expected = handoff?.variants;
  if (!handoff || !expected?.length || !journal.exportTerminal || !journal.trackedCompletion?.completedAt ||
      journal.batchId !== record.batchId || journal.designId !== record.designId || journal.exportId !== record.exportId ||
      journal.shopifyProductGid !== record.shopifyGid || sibling.correlation.productSku !== record.productSku ||
      sibling.correlation.mockupifyTemplateId !== record.templateId || sibling.review.design.title !== first.review.design.title ||
      sibling.productionRow?.mockupAsset?.productionSha256 !== record.productionSha256 ||
      first.productionRow?.mockupAsset?.productionSha256 !== record.productionSha256 ||
      sibling.source.artworkSku !== first.source.artworkSku || sibling.review.shop.id !== first.review.shop.id ||
      handoff.assignment.productSku !== record.productSku || handoff.assignment.artworkSku !== first.source.artworkSku ||
      handoff.assignment.productId !== record.shopifyGid || handoff.exportId !== record.exportId ||
      plans.some(plan => plan.correlation.productSku === record.productSku || plan.correlation.mockupifyTemplateId === record.templateId)) {
    return reject('EXPORT_GROUP_SIBLING_CONFLICT', 'Require the completed sibling journal and distinct SKU, template, artwork and Shopify identity.');
  }
  const detail = await provider.getExport(record.exportId);
  const [row] = detail.products;
  const colors = sibling.correlation.mockupifyColorIds;
  if (detail.id !== record.exportId || detail.status !== 'finished' || detail.batch?.id !== record.batchId ||
      detail.batch.name !== sibling.correlation.batchName || detail.products.length !== 1 || detail.errors.length !== 0 ||
      row?.design.id !== record.designId || row.design.designReference !== sibling.correlation.designReference ||
      row.product.id !== record.templateId || row.status !== 'created' || row.shopifyProductGid !== record.shopifyGid ||
      row.colorIds.length !== colors.length || new Set(row.colorIds).size !== colors.length || !row.colorIds.every(color => colors.includes(color))) {
    return reject('EXPORT_GROUP_SIBLING_CONFLICT', 'The completed sibling export does not match the reviewed provider identities.');
  }
  const product = await readProduct(record.shopifyGid);
  if (!product || product.id !== record.shopifyGid || product.variants.length !== expected.length ||
      !expected.every(variant => product.variants.some(actual => actual.id === variant.variantId &&
          actual.sku === `${record.productSku}-${variant.color}-${variant.size}` &&
          actual.selectedOptions.some(option => option.name === 'Color' && option.value === variant.color) &&
          actual.selectedOptions.some(option => option.name === 'Size' && option.value === variant.size)))) {
    return reject('EXPORT_GROUP_SIBLING_CONFLICT', 'The existing Shopify garment does not match the reviewed sibling variant identities.');
  }
  return product;
}

export function verifyGroupPublication(value: unknown, plans: readonly SupervisedMockupifyPlan[], now: number,
  group: Pick<ExportGroup, 'batchId' | 'designId'> | undefined, reserveMs: number) {
  const observation = parseStarsObservation(value);
  const isolation = observation.creationIsolation;
  const safety = starsSafety(observation);
  const fresh = (when: number) => when <= now && now - when <= 30 * 60_000;
  if (!observation.publication || !isolation || !safety ||
      !fresh(observation.observedAt) || !fresh(observation.publication.verifiedAt) || !fresh(isolation.verifiedAt) ||
      observation.correlationId !== exportGroupIdentity(plans) || observation.batchId !== (group?.batchId ?? null) ||
      observation.designId !== (group?.designId ?? null) ||
      !isDeepStrictEqual([...isolation.templateIds].sort(), plans.map(plan => plan.correlation.mockupifyTemplateId).sort()) ||
      plans.some(plan => plan.review.shop.id !== observation.shopId || plan.review.shop.domain !== observation.shopDomain) ||
      safety.startsAt > now || safety.endsAt - now <= reserveMs) {
    reject('EXPORT_GROUP_PUBLICATION_EVIDENCE', 'Require fresh independent zero-publication and downstream isolation evidence for the exact group and both templates.');
  }
  return safety.endsAt;
}

// Supervised entry point. The host holds the Windows production mutex for the whole session
// and provides current artwork, publication and account-connection evidence.
export function openLiveMockupifyGroup(options: {
  store: Store;
  env: NodeJS.ProcessEnv;
  shopId: string;
  pilot: LiveGroupPilot;
  pipelineLock: string;
  assertHostAuthority: () => void;
  verifyArtwork: (plan: SupervisedMockupifyPlan) => Promise<void>;
  readProviderObservation: (groupId: string) => Promise<unknown>;
  readAdmissionPolicy: () => unknown;
  colorMappingsPath: string;
  readSource?: typeof readMasterInputSupervisedRows;
  masterInputHeaderRow?: number;
  clock?: () => number;
}) {
  const { env, store, clock = Date.now } = options;
  if (env.TEES4_MOCKUPIFY_GROUP_EXECUTION_ENABLED !== 'true') {
    reject('EXPORT_GROUP_PILOT_REQUIRED', 'Explicitly authorize the supervised grouped integration.');
  }
  const approved = structuredClone(options.pilot);
  const pilot = { ...approved, reviewedSiblingDigest: mockupifyDigest(
    [...approved.reviewedSiblings].sort((a, b) => a.productSku.localeCompare(b.productSku))) };
  const guard = () => {
    if (env.TEES4_MOCKUPIFY_GROUP_EXECUTION_ENABLED !== 'true' || pilot.enabled !== true || pilot.mode !== 'production' ||
        pilot.targets.length !== 2 || !/^[a-f0-9]{64}$/.test(pilot.manifestDigest) ||
        !pilot.approval.by.trim() || !pilot.approval.evidence.trim() ||
        new Set(pilot.reviewedSiblings.map(record => record.productSku)).size !== pilot.reviewedSiblings.length ||
        new Set(pilot.reviewedSiblings.map(record => record.designId)).size !== pilot.reviewedSiblings.length ||
        env.TEES4_MASTER_INPUT_COMPLETION_WRITE_ENABLED !== 'true') {
      reject('EXPORT_GROUP_PILOT_REQUIRED', 'Require explicit grouped export and completion authorization for the exact two targets.');
    }
    store.productionPipeline.guard(options.pipelineLock);
    options.assertHostAuthority();
  };
  guard();
  const journal = store.openMockupifyExportGroups('production');
  const config = shopifyExportReadConfig(env);
  const shopify = new ShopifyReadonlyClient(config);
  const provider = mockupifyGroupProvider(env, store, clock);
  const readSource = options.readSource ?? readMasterInputSupervisedRows;
  const readProduct = (gid: string) => shopify.productForExport(gid);
  const verifyShop = async (plans: readonly SupervisedMockupifyPlan[]) => {
    const shop = await shopify.verifyShop();
    if (shop.id !== options.shopId || plans.some(plan => shop.id !== plan.review.shop.id || shop.domain !== plan.review.shop.domain)) {
      reject('EXPORT_GROUP_WRONG_SHOP', 'The authorized Shopify reader must match the pilot shop GID and domain.');
    }
    await shopify.verifyExportPublicationAccess();
  };
  const verifyPublication = async (plans: readonly SupervisedMockupifyPlan[], group: ExportGroup | undefined, reserveMs: number) => {
    const raw = await options.readProviderObservation(exportGroupIdentity(plans));
    return verifyGroupPublication(raw, plans, clock(), group, reserveMs);
  };
  const verifyPreflight = async (plans: readonly SupervisedMockupifyPlan[], group?: ExportGroup, exporting = false) => {
    guard();
    if (!store.hasVerifiedMockupifyDurability()) reject('EXPORT_GROUP_DURABILITY', 'Renew the migrated journal durability receipt.');
    await verifyShop(plans);
    await verifyPublication(plans, group, exporting ? 60 * 60_000 : unattendedCheckpointReserveMs);
    const policy = parseAdmissionPolicy(options.readAdmissionPolicy(), clock());
    if (!policy.creationWindow || policy.owner !== pilot.approval.by) {
      reject('EXPORT_GROUP_PILOT_REQUIRED', 'Require the standing creation policy and its owner for the pilot.');
    }
    const mappings = readVerifiedSupplierColors(options.colorMappingsPath);
    const backlog = await authenticatedTrackedCompletionSheet().readBacklog();
    if (!isDeepStrictEqual(backlog[0], [...pendingIntegrationHeaders]) || backlog.slice(1).some(row =>
        plans.some(plan => row[1] === plan.correlation.productSku || row[15] === plan.correlation.correlationId))) {
      reject('EXPORT_GROUP_SHEET_CONFLICT', 'Require the exact Pending Integrations schema and no existing target records.');
    }
    for (const plan of plans) {
      assertStandingAdmissionPlan(policy, plan);
      const rule = admissionTemplate(policy, plan.source)!;
      if (!rule.metadataEvidence || plan.review.design.extra_price !== '0.00' ||
          plan.review.product.variants?.some(variant => variant.price !== rule.price)) {
        reject('EXPORT_GROUP_RETAIL_CHANGED', 'Require separate standing retail and template evidence with no shared price adjustment.');
      }
      const evidence = readTemplateEvidence(rule.metadataEvidence, clock(), true);
      if (evidence.schemaVersion !== 2) reject('EXPORT_GROUP_TEMPLATE_EVIDENCE', 'Require current template and supplier-color evidence.');
      assertTemplateEvidenceGrant(evidence, policy, rule);
      verifyTemplateSupplierEvidence(evidence, mappings);
      const live = await provider.listProductsForExportReview(rule.id, true);
      verifyTemplateCatalog(evidence, live);
      const { chosen } = resolveStandingPhaseCColors(plan.source, rule.id, live.catalog, mappings);
      if (!isDeepStrictEqual(chosen.map(item => item.color.id).sort(), [...plan.correlation.mockupifyColorIds].sort()) ||
          !isDeepStrictEqual(projectedTemplateTags(plan.review.design.search_tags, evidence.tags), [...plan.review.product.tags].sort()) ||
          plan.review.design.extra_title !== '' || plan.review.product.title !== `${plan.review.design.title} ${evidence.title}` ||
          !evidence.tags.includes('adjust')) {
        reject('EXPORT_GROUP_TEMPLATE_EVIDENCE', 'Require independently approved color IDs and the exact inherited template tags.');
      }
    }
    const siblings = new Map<string, ProductRead>();
    const siblingDesigns = new Map<number, { batchId: number; batchName: string; designReference: string }>();
    for (const record of pilot.reviewedSiblings) {
      const legacy = store.getMockupifyJournal(mockupifyCorrelation(masterInput.spreadsheetId, record.productSku).correlationId);
      const product = await verifyGroupSibling(record, plans, legacy, provider, gid => readStableShopifyProduct({ product: readProduct }, gid));
      siblings.set(product.id, product);
      siblingDesigns.set(record.designId, { batchId: record.batchId, batchName: legacy.plan.correlation.batchName,
        designReference: legacy.plan.correlation.designReference });
    }
    const [batches, designs, exports] = await Promise.all([provider.listBatches(), provider.listDesigns(), provider.listExports()]);
    if ([batches, designs, exports].some(records => new Set(records.map(record => record.id)).size !== records.length) ||
        batches.some(row => plans.some(plan => row.name === plan.correlation.batchName)) ||
        exports.some(row => plans.some(plan => row.batch?.name === plan.correlation.batchName) ||
          row.status === 'exporting' || row.status === 'generating_images') ||
        designs.some(row => {
          if (plans.some(plan => row.designReference === plan.correlation.designReference || row.batchName === plan.correlation.batchName)) return true;
          if (row.id === group?.designId && row.batchId === group.batchId && row.designReference === group.designReference) return false;
          if (!plans.some(plan => row.title === plan.review.design.title || row.title === plan.source.title)) return false;
          const exact = siblingDesigns.get(row.id);
          return !exact || row.batchId !== exact.batchId || row.batchName !== exact.batchName || row.designReference !== exact.designReference;
        })) reject('EXPORT_GROUP_PROVIDER_DUPLICATE', 'Reconcile existing target records, same-title designs and provider activity before grouped writes.');
    for (const plan of plans) {
      const result = await inspectMockupifyShopifyDuplicates(plan, group?.designId ?? null, shopify, clock,
        withoutBatchStages, siblings, store.shopifyCatalogCache);
      if (!result.coverage.complete || result.candidateCount !== 0) {
        reject('EXPORT_GROUP_SHOPIFY_DUPLICATE', 'Require complete Shopify coverage and resolve every possible target duplicate.');
      }
    }
    const safeUntil = await verifyPublication(plans, group, exporting ? 60 * 60_000 : unattendedCheckpointReserveMs);
    if (!store.hasVerifiedMockupifyDurability()) reject('EXPORT_GROUP_DURABILITY', 'Renew the migrated journal durability receipt.');
    guard();
    return safeUntil;
  };
  const makeWorker = (group?: ExportGroup, guardWrite = guard) => new MockupifyExportGroupWorker(journal, pilot, provider, {
    shopId: options.shopId,
    readSource: () => readSource(options.masterInputHeaderRow),
    readProduct,
    verifyPreflight: (plans, operation) => verifyPreflight(plans, group, operation === 'start_export'),
    verifyArtwork: options.verifyArtwork,
    assertSkuOwners: (gid, expected) => shopify.assertFinalSkuOwners(gid, expected),
  }, clock, guardWrite, options.masterInputHeaderRow);
  let running = false;
  const run = async <T>(operation: () => Promise<T>) => {
    guard();
    if (running) reject('EXPORT_GROUP_BUSY', 'Finish the prior operation in this supervised session.');
    running = true;
    try { return await operation(); }
    finally { running = false; }
  };
  return {
    register: (plans: readonly SupervisedMockupifyPlan[]) => run(async () => {
      const frozen = structuredClone(plans);
      if (pilot.expiresAt <= clock() || exportGroupDigest(frozen) !== pilot.manifestDigest || frozen.length !== 2 ||
          frozen.some(plan => !pilot.targets.some(target => target.productSku === plan.correlation.productSku &&
              target.templateId === plan.correlation.mockupifyTemplateId))) {
        reject('EXPORT_GROUP_PILOT_REQUIRED', 'Review and authorize this exact two-garment manifest.');
      }
      assertProductionWindow(clock(), unattendedCheckpointReserveMs);
      for (const plan of frozen) {
        assertReview(plan.source, plan.review);
        await options.verifyArtwork(plan);
      }
      const rows = await readSource(options.masterInputHeaderRow);
      if (frozen.some(plan => {
        const matching = rows.filter(row => row.productSku === plan.source.productSku || row.sourceRow === plan.source.sourceRow);
        return matching.length !== 1 || matching[0]!.completion !== null ||
          mockupifyDigest([masterInput, matching]) !== plan.sourceEvidence;
      })) reject('EXPORT_GROUP_SOURCE_CHANGED', 'Require both exact uncompleted Master Input assignments before reserving them.');
      await verifyPreflight(frozen);
      const writer = shopifySkuWriter(env, fetch, clock);
      const identity = await writer.verifyShop();
      if (identity.id !== options.shopId || identity.domain !== config.domain) reject('EXPORT_GROUP_WRONG_SHOP', 'Verify the exact SKU writer shop.');
      assertProductionWindow(clock(), unattendedCheckpointReserveMs);
      return makeWorker().register(frozen);
    }),
    advance: (id: string, png?: Uint8Array) => run(() => makeWorker(journal.read(id).group).advance(id, png && Uint8Array.from(png))),
    observe: (id: string) => run(() => makeWorker().observe(id)),
    finish: (id: string, sku: string) => run(async () => {
      const { group, children } = journal.read(id);
      const plans = children.map(child => child.journal.plan);
      await verifyShop(plans);
      if (!store.hasVerifiedMockupifyDurability()) reject('EXPORT_GROUP_DURABILITY', 'Renew the migrated journal durability receipt.');
      const safeUntil = await verifyPublication(plans, group, unattendedCheckpointReserveMs);
      const guardCompletion = () => {
        guard();
        if (safeUntil - clock() <= unattendedCheckpointReserveMs) {
          reject('EXPORT_GROUP_PUBLICATION_WINDOW', 'Independent downstream isolation must cover the completion checkpoint.');
        }
      };
      const writer = shopifySkuWriter(env, fetch, clock);
      const write = async <T>(action: () => Promise<T>) => {
        const identity = await writer.verifyShop();
        if (identity.id !== options.shopId || identity.domain !== config.domain) reject('EXPORT_GROUP_WRONG_SHOP', 'Verify the exact SKU writer shop.');
        guardCompletion();
        assertProductionWindow(clock(), unattendedCheckpointReserveMs);
        return action();
      };
      const sheet = authenticatedTrackedCompletionSheet();
      return makeWorker(group, guardCompletion).finish(id, sku, { mode: 'production',
        removeAdjustTag: gid => write(() => writer.removeAdjustTag(gid)),
        updateSkus: async request => { await write(() => writer.updateSkus(request)); },
      }, { ...sheet, mode: 'production' });
    }),
  };
}
