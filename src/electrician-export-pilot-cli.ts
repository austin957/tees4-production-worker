import { setTimeout as delay } from 'node:timers/promises';
import { batchStages } from './batch-stages.js';
import { integer, object, onlyKeys, readJson, requiredText, settings } from './config.js';
import { assertElectricianBatchPlan, electricianExportSelections, electricianPilot } from './electrician-mockupify-pilot.js';
import { WorkerError } from './model.js';
import { mockupifyCorrelation } from './mockupify-preparation.js';
import { readApproval } from './mockupify-writer-cli.js';
import { previewMockupifyOperation, SupervisedMockupifyWriter } from './mockupify-writer.js';
import { electricianExportRiskAcceptance } from './mockupify-writer-model.js';
import type { ElectricianExportPilot } from './mockupify-writer-model.js';
import { assertExportWindow, exportVerificationMargin, hasExportVerificationTime } from './production-schedule.js';
import { reportWorkerStage } from './process-diagnostics.js';
import { masterInput } from './sheets.js';
import { ShopifyReadonlyClient, shopifyExportReadConfig } from './shopify-readonly.js';
import { Store } from './store.js';

export async function runElectricianExportPilot(args: string[], flags: Record<string, unknown>, env = process.env, clock = Date.now) {
  const execute = flags.execute === true;
  if (args.length !== 1 || execute !== (typeof flags.approval === 'string')) {
    throw new WorkerError('CLI_USAGE', 'Supply the pilot observation packet. Use --execute and --approval together only after separate owner approval.');
  }
  const { databasePath, exportMarginMinutes } = settings(env);
  const proof = object(readJson(args[0]!, 'Electrician pilot observation'), 'Electrician pilot observation');
  onlyKeys(proof, ['shopId', 'shopDomain', 'connectionObservedAt', 'connectionEvidence', 'exclusiveBatchControlEvidence',
    'observationWindow', 'expectedTags'], 'Electrician pilot observation');
  const window = object(proof.observationWindow, 'Pilot observation window');
  onlyKeys(window, ['startsAt', 'endsAt', 'minimumMinutes', 'evidence'], 'Pilot observation window');
  if (!Array.isArray(proof.expectedTags)) throw new WorkerError('INVALID_INPUT', 'Supply the exact expected Shopify tags as an array.');
  const pilot: ElectricianExportPilot = {
    connectionObservedAt: integer(proof.connectionObservedAt, 'Connection observation time', 1, Number.MAX_SAFE_INTEGER),
    connectionEvidence: requiredText(proof.connectionEvidence, 'Current Mockupify shop connection evidence'),
    exclusiveBatchControlEvidence: requiredText(proof.exclusiveBatchControlEvidence, 'Exclusive Batch 6139 control evidence'),
    expectedTags: proof.expectedTags.map(tag => requiredText(tag, 'Expected Shopify tag')),
    marginMinutes: integer(exportMarginMinutes, 'Configured export safety margin', 1, Number.MAX_SAFE_INTEGER),
    observationWindow: {
      startsAt: integer(window.startsAt, 'Observation start', 1, Number.MAX_SAFE_INTEGER),
      endsAt: integer(window.endsAt, 'Observation end', 1, Number.MAX_SAFE_INTEGER),
      minimumMinutes: integer(window.minimumMinutes, 'Minimum verification minutes', 1, Number.MAX_SAFE_INTEGER),
      evidence: requiredText(window.evidence, 'Current Hextom schedule, queued work, and observation window evidence'),
    },
  };
  if (new Set(pilot.expectedTags).size !== pilot.expectedTags.length) throw new WorkerError('INVALID_INPUT', 'Expected Shopify tags must be unique.');
  const id = mockupifyCorrelation(masterInput.spreadsheetId, electricianPilot.productSku).correlationId;
  const store = new Store(databasePath, { existing: true, readOnly: !execute });
  const stage = batchStages(reportWorkerStage);
  try {
    const journal = store.getMockupifyJournal(id);
    const { plan } = journal;
    if (proof.shopId !== plan.review.shop.id || proof.shopDomain !== plan.review.shop.domain || plan.mode !== 'production') {
      throw new WorkerError('MOCKUPIFY_WRONG_SHOP', 'The pilot observation must identify the exact production shop and acknowledged journal.');
    }
    if (journal.claims.start_export || journal.exportStatus !== 'unobserved' || journal.exportTerminal || journal.exportId !== null ||
        journal.shopifyProductGid !== null || journal.observedProductGids.length || journal.publicationObserved) {
      throw new WorkerError('MOCKUPIFY_ALREADY_CLAIMED', 'Inspect and reconcile existing export evidence. Do not send another request.');
    }
    const now = clock();
    assertElectricianBatchPlan(plan, now, pilot.connectionObservedAt);
    const expectedColors = electricianExportSelections(plan);
    const margin = exportVerificationMargin(exportMarginMinutes, pilot.observationWindow.minimumMinutes);
    assertExportWindow(now, margin);
    if (!hasExportVerificationTime(now, pilot.observationWindow.startsAt, pilot.observationWindow.endsAt, margin)) {
      throw new WorkerError('MOCKUPIFY_PUBLICATION_WINDOW', 'The reviewed observation interval does not leave enough time for verification.');
    }
    const preview = previewMockupifyOperation(journal, 'start_export', pilot);
    if (!execute) return { executionAuthorized: false, method: 'POST', ...preview, correlationId: id,
      batchId: journal.batchId, designId: journal.designId, templateId: plan.correlation.mockupifyTemplateId,
      shop: plan.review.shop, expectedColors, pilot, riskAcceptance: electricianExportRiskAcceptance,
      expectedShopify: { title: electricianPilot.title, vendor: electricianPilot.vendor, tags: pilot.expectedTags,
        variantCount: 140, preparedArtworkSha256: plan.artwork.preparedSha256, salesChannelPublications: 0 },
      durabilityAdmitted: store.mockupifyDurabilityStatus().admitted, freshExecutionPreflightRequired: true };

    const approval = readApproval(requiredText(flags.approval, 'Final owner approval path'));
    const writer = new SupervisedMockupifyWriter({ store, env, mode: 'production', exportMarginMinutes: pilot.marginMinutes,
      shopify: new ShopifyReadonlyClient(shopifyExportReadConfig(env)), clock, batchStage: stage });
    let outcome = await writer.dispatchElectricianExport(id, pilot, approval);
    if (outcome.claims.start_export?.state !== 'acknowledged') {
      return { journal: outcome, reconciliationRequired: true, history: store.inspectMockupifyJournal(id).history };
    }
    const deadline = Math.min(pilot.observationWindow.endsAt, clock() + pilot.observationWindow.minimumMinutes * 60_000);
    do {
      outcome = await stage('PILOT_EXPORT_READBACK', () => writer.reconcile(id));
      if (outcome.exportTerminal || outcome.publicationObserved || clock() + 10_000 >= deadline) break;
      await delay(10_000);
    } while (clock() < deadline);
    const history = store.inspectMockupifyJournal(id).history;
    const last = history.at(-1);
    const readBack = typeof last === 'object' && last !== null && 'event' in last && last.event === 'shopify_reconciliation';
    return { journal: outcome, reconciliationRequired: !outcome.exportTerminal || !readBack,
      ownerReviewRequired: true, history };
  } finally { store.close(); }
}
