import { integer, object, onlyKeys, readJson, requiredText, settings } from './config.js';
import { batchStages, withoutBatchStages } from './batch-stages.js';
import { assertElectricianBatchPlan, electricianPilot, inspectElectricianPhaseCPlan, readElectricianPhaseCPacket,
  reviewElectricianUploadMetadata, verifyElectricianMultipart } from './electrician-mockupify-pilot.js';
import { mockupifyCorrelation, readApprovedMockupifyConfig } from './mockupify-preparation.js';
import { previewMockupifyOperation, SupervisedMockupifyWriter } from './mockupify-writer.js';
import { readApproval } from './mockupify-writer-cli.js';
import { assertElectricianUploadJournal, mockupifyDigest, unclaimedMockupifyJournal } from './mockupify-writer-model.js';
import type { MockupifyJournal, SupervisedMockupifyPlan } from './mockupify-writer-model.js';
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
        }, env, clock, unclaimedMockupifyJournal(registered, true), stage);
        assertFreshElectricianPhaseC(packet.plan, fresh);
      } });
    return await writer.dispatchElectricianBatch(plan, approval);
  } finally { store.close(); }
}

export async function runElectricianUpload(args: string[], values: Record<string, unknown>, env = process.env, clock = Date.now) {
  const execute = values.execute === true;
  const stage = batchStages(reportWorkerStage);
  if (args.length !== 3 || (execute && (!values.approval || !values.manifest)) ||
      (!execute && (values.approval !== undefined || values.config !== undefined && values.manifest === undefined))) {
    throw new WorkerError('CLI_USAGE', 'Supply the accepted Phase C packet, exact PNG and fresh shop and batch evidence. Execution requires the manifest and upload-specific approval.');
  }
  const packet = await stage('ACCEPTED_UPLOAD_ARTWORK', () => readElectricianPhaseCPacket(args[0]!, args[1]!));
  const proof = object(readJson(args[2]!, 'Independent upload evidence'), 'Independent upload evidence');
  onlyKeys(proof, ['shopId', 'shopDomain', 'observedAt', 'connectionEvidence', 'exclusiveBatchControlEvidence'], 'Independent upload evidence');
  if (proof.shopId !== packet.shop.id || proof.shopDomain !== packet.shop.domain) {
    throw new WorkerError('MOCKUPIFY_WRONG_SHOP', 'The independent connection evidence identifies a different shop.');
  }
  const observedAt = integer(proof.observedAt, 'Shop connection observation time', 1, Number.MAX_SAFE_INTEGER);
  const connectionEvidence = requiredText(proof.connectionEvidence, 'Fresh shop connection evidence reference');
  const exclusiveBatchControlEvidence = requiredText(proof.exclusiveBatchControlEvidence, 'Fresh exclusive control evidence for batch 6139');
  const pilot = electricianPilot;
  const id = mockupifyCorrelation(masterInput.spreadsheetId, pilot.productSku).correlationId;
  const databasePath = settings(env).databasePath;
  const journal = await stage('OPEN_JOURNAL_READ_ONLY', () => {
    const store = new Store(databasePath, { existing: true, readOnly: true });
    try { return store.getMockupifyJournal(id); } finally { store.close(); }
  });
  assertElectricianUploadJournal(journal);
  if (journal.claims.upload_design) throw new WorkerError('MOCKUPIFY_ALREADY_CLAIMED', 'Inspect or reconcile the existing upload claim.');
  assertElectricianBatchPlan(journal.plan, clock(), observedAt);
  const metadata = await stage('LOCAL_UPLOAD_MULTIPART', () => reviewElectricianUploadMetadata(packet.description, packet.sourceTags, packet.png));
  const { plan } = journal;
  if (plan.mode !== 'production' || metadata.blockers.length ||
      mockupifyDigest(plan.source) !== mockupifyDigest(packet.plan.source) || plan.sourceEvidence !== packet.sourceDigest ||
      mockupifyDigest(plan.review.design) !== mockupifyDigest(metadata.fields) || plan.review.shop.id !== packet.shop.id ||
      plan.review.shop.domain !== packet.shop.domain || plan.review.designerAttribution !== pilot.attribution ||
      plan.review.artworkRegistryName !== plan.source.sheetArtworkName ||
      plan.artwork.originalRef !== packet.originalRef || plan.artwork.originalSha256 !== packet.originalSha256 ||
      mockupifyDigest(plan.catalogColors) !== mockupifyDigest(packet.colors.map(({ id, name, catalogPrice: price, sizes }) => ({ id, name, price, sizes })))) {
    throw new WorkerError('MOCKUPIFY_ELECTRICIAN_EVIDENCE_MISMATCH', 'The acknowledged journal differs from the accepted upload evidence.');
  }
  const preview = previewMockupifyOperation(journal, 'upload_design');
  const request = preview.request;
  if (request.operation !== 'upload_design' || !await stage('EXACT_UPLOAD_MULTIPART', () => verifyElectricianMultipart(request, packet.png))) {
    throw new WorkerError('MOCKUPIFY_MULTIPART_MISMATCH', 'The encoded upload differs from the exact reviewed multipart request.');
  }
  const verify = async (current: MockupifyJournal) => {
    const fresh = await runProductionCommand('production-prepare', [pilot.productSku], {
      evidence: requiredText(values.manifest, 'Production preparation manifest'), config: values.config,
    }, env, clock, current, stage);
    assertFreshElectricianPhaseC(packet.plan, fresh);
  };
  if (!execute) {
    if (values.manifest !== undefined) {
      await stage('PHASE_C', () => verify(journal));
      assertElectricianBatchPlan(plan, clock(), observedAt);
    }
    return { mode: 'read_only', executionAuthorized: false, operation: 'upload_design', correlationId: id,
      batchName: plan.correlation.batchName, templateId: pilot.templateId,
      method: 'POST', contentType: 'multipart/form-data', ...preview, multipartVerified: true,
      sourceArtworkName: plan.source.sheetArtworkName, designerAttribution: pilot.attribution, originalRef: packet.originalRef,
      originalSha256: packet.originalSha256, fileMetadata: { bytes: packet.pngBytes, width: 3300, height: 3410, dpi: 300, variation: 'Adult' },
      shopConnectionEvidence: { observedAt, connectionEvidence, exclusiveBatchControlEvidence },
      currentPreflightVerified: values.manifest !== undefined, batchClaimState: journal.claims.create_batch?.state,
      approvalRequirements: ['operation=upload_design', 'digest=approvalDigest', 'by=approving owner',
        'evidence=explicit upload approval reference', 'expiresAt=future Unix epoch milliseconds'],
      dispatchRequirements: ['FRESH_PHASE_C_AND_DRIVE_APPROVALS', 'FRESH_SHOP_AND_BATCH_CONTROL_EVIDENCE',
        'VERIFIED_DURABLE_WORKER_DATABASE', 'UNIQUE_EMPTY_BATCH_6139', 'NO_CONFLICTING_DESIGN_OR_EXPORT'],
      blockedOperations: ['create_batch', 'start_export'], reconciliation: 'Independently verify a single matching design in batch 6139. Preserve any uncertain upload claim and reconcile it before further action.' };
  }
  const approval = readApproval(requiredText(values.approval, 'Upload approval path'));
  if (approval.operation !== 'upload_design' || approval.digest !== preview.approvalDigest || approval.expiresAt <= clock()) {
    throw new WorkerError('MOCKUPIFY_APPROVAL_REQUIRED', 'Supply the unexpired approval for this exact upload.');
  }
  const config = shopifyReadConfig(env);
  const store = await stage('OPEN_JOURNAL', () => new Store(databasePath, { existing: true }));
  try {
    const writer = new SupervisedMockupifyWriter({ store, env, mode: 'production', shopify: new ShopifyReadonlyClient(config), clock,
      batchStage: stage, electricianUploadPreflight: { observedAt, verify: async current => {
        if (mockupifyDigest(current) !== mockupifyDigest(journal)) {
          throw new WorkerError('MOCKUPIFY_JOURNAL_CHANGED', 'Re-preview the exact acknowledged upload journal.');
        }
        await verify(current);
      } } });
    return await writer.dispatch(id, 'upload_design', approval, packet.png);
  } finally { store.close(); }
}
