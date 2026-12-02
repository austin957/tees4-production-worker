import { integer, object, onlyKeys, readJson, requiredText, settings } from './config.js';
import { batchStages, withoutBatchStages } from './batch-stages.js';
import { assertElectricianBatchPlan, electricianPilot, inspectElectricianPhaseCPlan, readElectricianPhaseCPacket,
  reviewElectricianUploadMetadata } from './electrician-mockupify-pilot.js';
import { mockupifyCorrelation, readApprovedMockupifyConfig } from './mockupify-preparation.js';
import { previewMockupifyOperation, SupervisedMockupifyWriter } from './mockupify-writer.js';
import { readApproval } from './mockupify-writer-cli.js';
import { mockupifyDigest, unclaimedMockupifyJournal } from './mockupify-writer-model.js';
import type { SupervisedMockupifyPlan } from './mockupify-writer-model.js';
import { WorkerError } from './model.js';
import { reportWorkerStage } from './process-diagnostics.js';
import { runProductionCommand } from './production-cli.js';
import { masterInput } from './sheets.js';
import { ShopifyReadonlyClient, shopifyReadConfig } from './shopify-readonly.js';
import { Store } from './store.js';

function preflightEvidence(plan: Record<string, unknown>) {
  const inspected = inspectElectricianPhaseCPlan(plan);
  return { source: plan.source, artwork: plan.artwork, mapping: plan.mappings, colors: inspected.colors, shop: inspected.shop,
    projectedShopifyTitle: inspected.projectedShopifyTitle };
}

export function assertFreshElectricianPhaseC(accepted: Record<string, unknown>, fresh: unknown) {
  const packet = object(fresh, 'Fresh Phase C result');
  if (packet.state !== 'AWAITING_OWNER_REVIEW' || packet.executionAuthorized !== false ||
      mockupifyDigest(preflightEvidence(accepted)) !== mockupifyDigest(preflightEvidence(object(packet.plan, 'Fresh Phase C plan')))) {
    throw new WorkerError('MOCKUPIFY_ELECTRICIAN_PREFLIGHT_CHANGED', 'The fresh execution preflight differs from the accepted pilot evidence.');
  }
}

export async function runElectricianBatch(args: string[], values: Record<string, unknown>, env = process.env, clock = Date.now) {
  const execute = values.execute === true;
  const stage = execute ? batchStages(reportWorkerStage) : withoutBatchStages;
  if (args.length !== 3 || (execute ? !values.approval || !values.manifest : ['approval', 'manifest', 'config'].some(key => values[key] !== undefined))) {
    throw new WorkerError('CLI_USAGE', 'Supply the accepted Phase C packet, exact PNG and batch evidence. Execution also requires an approval and preparation manifest.');
  }
  const packet = readElectricianPhaseCPacket(args[0]!, args[1]!);
  const proof = object(readJson(args[2]!, 'Independent batch evidence'), 'Independent batch evidence');
  onlyKeys(proof, ['shopId', 'shopDomain', 'observedAt', 'connectionEvidence', 'exclusiveBatchControlEvidence'], 'Independent batch evidence');
  if (proof.shopId !== packet.shop.id || proof.shopDomain !== packet.shop.domain) {
    throw new WorkerError('MOCKUPIFY_WRONG_SHOP', 'The independent Mockupify connection evidence must identify the accepted Shopify destination.');
  }
  const pilot = electricianPilot;
  const source = packet.plan.source as SupervisedMockupifyPlan['source']; // The accepted packet binds the exact typed Phase C row.
  const metadata = await stage('LOCAL_MULTIPART', () => reviewElectricianUploadMetadata(packet.description, packet.sourceTags, packet.png));
  const plan: SupervisedMockupifyPlan = {
    mode: 'production', source, sourceEvidence: packet.sourceDigest,
    electricianBatch: { phaseCPlanDigest: pilot.phaseCPlanDigest,
      connectionObservedAt: integer(proof.observedAt, 'Shop connection observation time', 1, Number.MAX_SAFE_INTEGER) },
    correlation: { ...mockupifyCorrelation(masterInput.spreadsheetId, pilot.productSku), schemaVersion: 1, state: 'dry_run',
      spreadsheetId: masterInput.spreadsheetId, sourceRow: pilot.row, artworkSku: pilot.artworkSku, productSku: pilot.productSku,
      mockupifyTemplateId: pilot.templateId, mockupifyColorIds: packet.colors.map(color => color.id),
      mappingFingerprint: readApprovedMockupifyConfig().approval.fingerprint, planFingerprint: pilot.phaseCPlanDigest,
      preparedArtworkSha256: pilot.pngSha256, mockupifyBatchId: null, mockupifyDesignId: null, mockupifyExportId: null,
      shopifyShopGid: null, shopifyProductGid: null },
    artwork: { originalRef: packet.originalRef, originalSha256: packet.originalSha256, preparedSha256: pilot.pngSha256 },
    colors: [], catalogColors: packet.colors.map(({ id, name, catalogPrice: price, sizes }) => ({ id, name, price, sizes })),
    review: { artworkRegistryName: requiredText(source.sheetArtworkName, 'Exact artwork name'), designerAttribution: pilot.attribution,
      design: metadata.fields, shop: { ...packet.shop, connectionEvidence: requiredText(proof.connectionEvidence, 'Mockupify shop evidence reference') },
      exclusiveBatchControlEvidence: requiredText(proof.exclusiveBatchControlEvidence, 'Exclusive batch control evidence reference'),
      publicationSafety: null, product: { title: null, descriptionHtml: null, variants: null, vendor: pilot.vendor, tags: [], status: 'ACTIVE' } },
  };
  assertElectricianBatchPlan(plan, clock());
  const preview = previewMockupifyOperation(unclaimedMockupifyJournal(plan, true), 'create_batch');
  if (!execute) return { executionAuthorized: false, mode: 'read_only', operation: 'create_batch',
    productSku: pilot.productSku, artworkSku: pilot.artworkSku, sourceRow: pilot.row, phaseCPlanDigest: pilot.phaseCPlanDigest,
    shop: plan.review.shop, connectionObservedAt: plan.electricianBatch?.connectionObservedAt,
    exclusiveBatchControlEvidence: plan.review.exclusiveBatchControlEvidence,
    method: 'POST', ...preview, approvalRequirements: ['operation=create_batch', 'digest=approvalDigest',
      'by=approving owner', 'evidence=explicit operation approval reference', 'expiresAt=future Unix epoch milliseconds'],
    freshPreflightRequired: ['CURRENT_SOURCE_AND_ARTWORK_APPROVAL', 'INDEPENDENT_SHOP_CONNECTION_AND_EXCLUSIVE_CONTROL',
      'COMPLETE_SHOPIFY_DUPLICATE_CHECK', 'MOCKUPIFY_BATCH_DESIGN_AND_EXPORT_CONFLICTS', 'DURABLE_JOURNAL'],
    blockedOperations: ['upload_design', 'start_export'], reconciliation: 'Retain the journal claim. Inspect or reconcile by exact batch name, remote ID and empty membership, with separate attestation. Never resend or delete as rollback.' };

  const approval = readApproval(requiredText(values.approval, 'Batch approval path'));
  const config = shopifyReadConfig(env);
  const store = await stage('OPEN_JOURNAL', () => new Store(settings(env).databasePath, { existing: true }));
  try {
    const writer = new SupervisedMockupifyWriter({ store, env, mode: 'production', shopify: new ShopifyReadonlyClient(config), clock, batchStage: stage,
      electricianBatchPreflight: async registered => {
        const fresh = await runProductionCommand('production-prepare', [pilot.productSku], {
          evidence: requiredText(values.manifest, 'Production preparation manifest'), config: values.config,
        }, env, clock, registered, stage);
        assertFreshElectricianPhaseC(packet.plan, fresh);
      } });
    return await writer.dispatchElectricianBatch(plan, approval);
  } finally { store.close(); }
}
