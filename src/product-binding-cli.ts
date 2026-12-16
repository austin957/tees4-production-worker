import { integer, readJson, requiredText } from './config.js';
import { legacySkuSettlementStatus, parseLegacySettlementApproval, settleLegacySkuDispatch } from './legacy-sku-settlement.js';
import { readMasterInputSkuRows } from './google-sheets.js';
import { previewExportSkuReplacement, previewMockupifySkuReplacement } from './mockupify-sku-replacement.js';
import { mockupifyReadOnly } from './mockupify-readonly.js';
import { WorkerError } from './model.js';
import { parseBindingAssignment, proposeProductBinding, reviewProductBinding } from './product-bindings.js';
import {
  approvePostHextomSkuRecovery, assertRecoveryScope, executePostHextomSkuRecovery, pilotRecovery, reconcilePostHextomSkuRecovery,
} from './shopify-post-hextom-recovery-execution.js';
import { planPostHextomSkuRecovery } from './shopify-post-hextom-recovery.js';
import { reportPostHextom } from './shopify-post-hextom.js';
import { shopifyExportReadConfig, shopifyGid, shopifyReadConfig, ShopifyReadonlyClient } from './shopify-readonly.js';
import { approveSkuReplacement, dryRunSkuReplacement, executeSkuReplacement, reconcileSkuReplacement, verifySkuReplacementHextom } from './shopify-sku-execution.js';
import { hextomPauseReader } from './shopify-sku-hextom.js';
import { reportSupervisedSkuPilot } from './shopify-sku-pilot-report.js';
import { shopifyRecoveryWriter, shopifySkuWriter } from './shopify-sku-write-adapter.js';
import type { Store } from './store.js';

export const bindingCommands = {
  'binding-list': {},
  'binding-inspect': {},
  'shopify-post-hextom': { 'read-only': { type: 'boolean' } },
  'shopify-post-hextom-recovery-plan': { 'header-row': { type: 'string' } },
  'shopify-post-hextom-recovery-inspect': {},
  'shopify-post-hextom-recovery-approve': {
    'plan-digest': { type: 'string' }, by: { type: 'string' }, source: { type: 'string' },
    'installation-id': { type: 'string' }, 'header-row': { type: 'string' },
  },
  'shopify-post-hextom-recovery-execute': {
    execute: { type: 'boolean' }, 'plan-digest': { type: 'string' }, 'approval-sequence': { type: 'string' },
    'header-row': { type: 'string' },
  },
  'shopify-post-hextom-recovery-reconcile': { 'plan-digest': { type: 'string' } },
  'mockupify-sku-replacement-preview': { 'header-row': { type: 'string' } },
  'mockupify-sku-replacement-preview-export': { 'header-row': { type: 'string' } },
  'mockupify-sku-replacement-verify-hextom': { 'header-row': { type: 'string' } },
  'mockupify-sku-replacement-dry-run': { 'header-row': { type: 'string' } },
  'mockupify-sku-replacement-run': {
    execute: { type: 'boolean' }, 'plan-id': { type: 'string' }, 'approval-sequence': { type: 'string' }, 'header-row': { type: 'string' },
  },
  'mockupify-sku-replacement-handoff': {
    execute: { type: 'boolean' }, 'plan-id': { type: 'string' }, 'approval-sequence': { type: 'string' }, 'header-row': { type: 'string' },
  },
  'mockupify-sku-replacement-approve': { 'for-live': { type: 'boolean' }, by: { type: 'string' }, source: { type: 'string' }, 'header-row': { type: 'string' } },
  'mockupify-sku-replacement-inspect': {},
  'mockupify-sku-replacement-pilot-report': { 'header-row': { type: 'string' } },
  'mockupify-sku-replacement-reconcile': {},
  'mockupify-sku-replacement-legacy-settlement': { execute: { type: 'boolean' }, approval: { type: 'string' }, backup: { type: 'string' } },
  'mockupify-sku-replacement-settlement-status': {},
  'binding-propose': { by: { type: 'string' } },
  'binding-review': {
    by: { type: 'string' }, source: { type: 'string' }, reason: { type: 'string' }, 'header-row': { type: 'string' },
  },
} as const;

function shopifyEvidence() {
  const config = shopifyReadConfig(process.env);
  return { shopId: config.shopId, shopify: new ShopifyReadonlyClient(config) };
}

function masterInputHeaderRow(value: unknown): number {
  const header = value ?? '1';
  return integer(typeof header === 'string' && /^\d+$/.test(header) ? Number(header) : NaN,
    'Master Input header row', 1, Number.MAX_SAFE_INTEGER);
}

function skuReadEvidence(headerRow: number) {
  const config = shopifyExportReadConfig(process.env);
  const shopify = new ShopifyReadonlyClient(config);
  return { shopId: config.shopId, shopify, readPublicationProduct: (id: string) => shopify.productForExport(id),
    readMasterInput: () => readMasterInputSkuRows(headerRow) };
}

const readSkuExport = (id: number) => mockupifyReadOnly().getExport(id);

async function runRecoveryCommand(store: Store, command: string, id: string, values: Record<string, unknown>) {
  if (command === 'shopify-post-hextom-recovery-plan') {
    const headerRow = masterInputHeaderRow(values['header-row']);
    return planPostHextomSkuRecovery(store, id, shopifyEvidence().shopify, () => readMasterInputSkuRows(headerRow));
  }
  if (command === 'shopify-post-hextom-recovery-inspect') {
    assertRecoveryScope({ operationId: id, planDigest: pilotRecovery.planDigest });
    return store.shopifyRecoveryJournal.inspect(id);
  }
  const reviewed = { operationId: id, planDigest: requiredText(values['plan-digest'], 'Recovery plan digest') };
  assertRecoveryScope(reviewed);
  if (command === 'shopify-post-hextom-recovery-reconcile') {
    const result = await reconcilePostHextomSkuRecovery(store, reviewed, shopifyEvidence().shopify);
    if (result.status !== 'VERIFIED_COMPLETE') process.exitCode = 1;
    return result;
  }
  const headerRow = masterInputHeaderRow(values['header-row']);
  if (command === 'shopify-post-hextom-recovery-approve') {
    return approvePostHextomSkuRecovery(store, {
      ...reviewed, by: requiredText(values.by, 'Recovery owner supplied with --by'),
      evidence: requiredText(values.source, 'Approval evidence supplied with --source'),
      installationId: requiredText(values['installation-id'], 'Authorized writer installation'),
    }, { shopify: shopifyEvidence().shopify, readMasterInput: () => readMasterInputSkuRows(headerRow) });
  }
  if (values.execute !== true || process.env.TEES4_SHOPIFY_SKU_RECOVERY_ENABLE !== 'true') {
    throw new WorkerError('SKU_RECOVERY_DISABLED', 'Recovery requires explicit enablement and --execute.');
  }
  const sequence = values['approval-sequence'];
  const approvalSequence = integer(typeof sequence === 'string' && /^[1-9][0-9]*$/.test(sequence) ? Number(sequence) : NaN,
    'Recovery approval sequence', 1, Number.MAX_SAFE_INTEGER);
  return executePostHextomSkuRecovery(store, { ...reviewed, enabled: true, execute: true, approvalSequence }, {
    shopify: shopifyEvidence().shopify, readMasterInput: () => readMasterInputSkuRows(headerRow),
    readPause: hextomPauseReader(process.env),
  }, shopifyRecoveryWriter(process.env));
}

async function runSkuExecution(store: Store, bindingId: string, values: Record<string, unknown>) {
  const headerRow = masterInputHeaderRow(values['header-row']);
  if (values.execute !== true) {
    if (values['plan-id'] !== undefined || values['approval-sequence'] !== undefined) {
      throw new WorkerError('CLI_USAGE', 'Supply --plan-id and --approval-sequence only with --execute.');
    }
    return dryRunSkuReplacement(store, bindingId, skuReadEvidence(headerRow), Date.now, readSkuExport);
  }
  const planId = values['plan-id'];
  const sequence = values['approval-sequence'];
  if (typeof planId !== 'string' || !/^[a-f0-9]{64}$/.test(planId) || typeof sequence !== 'string' || !/^[1-9][0-9]*$/.test(sequence)) {
    throw new WorkerError('CLI_USAGE', 'Live execution requires --execute, --plan-id and --approval-sequence.');
  }
  const plan = store.shopifySkuJournal.getPlan(planId);
  if (plan.bindingId !== bindingId || !plan.hextomShapeDigest) {
    throw new WorkerError('SKU_EXECUTION_PLAN_CHANGED', 'The exact approved binding and reviewed publication evidence are required.');
  }
  store.shopifySkuJournal.assertApproval(planId, Number(sequence), Date.now(), true);
  const result = await executeSkuReplacement(store, { execute: true, bindingId, planId, approvalSequence: Number(sequence) }, {
    ...skuReadEvidence(headerRow), readExport: readSkuExport, readPause: hextomPauseReader(process.env),
  }, shopifySkuWriter(process.env));
  if (result.status !== 'AWAITING_HEXTOM') process.exitCode = 1;
  return result;
}

export async function runBindingCommand(store: Store, command: string, args: string[], values: Record<string, unknown>) {
  const expectedCount = ['binding-list', 'mockupify-sku-replacement-settlement-status'].includes(command) ? 0 : command === 'mockupify-sku-replacement-preview-export' ? 3 :
    ['binding-review', 'mockupify-sku-replacement-approve'].includes(command) ? 2 : 1;
  if (args.length !== expectedCount) throw new WorkerError('CLI_USAGE', 'Wrong number of binding arguments. Run worker help for usage.');
  if (command.startsWith('shopify-post-hextom-recovery-')) return runRecoveryCommand(store, command, args[0]!, values);
  if (command === 'binding-list') return store.listProductBindings();
  if (command === 'mockupify-sku-replacement-settlement-status') {
    const report = legacySkuSettlementStatus(store, requiredText(process.env.TEES4_DATABASE, 'Existing worker database path'));
    if (!report.registryGatePassed) process.exitCode = 1;
    return report;
  }
  if (command === 'mockupify-sku-replacement-legacy-settlement') {
    if (values.execute !== true && (values.approval !== undefined || values.backup !== undefined)) {
      throw new WorkerError('CLI_USAGE', 'Use --approval and --backup only with --execute.');
    }
    const execution = values.execute === true ? {
      approval: parseLegacySettlementApproval(readJson(requiredText(values.approval, 'Owner approval file'), 'Legacy dispatch settlement approval')),
      backupPath: requiredText(values.backup, 'New SQLite backup path'),
    } : undefined;
    return settleLegacySkuDispatch(store, args[0]!, new ShopifyReadonlyClient(shopifyExportReadConfig(process.env)), execution);
  }
  if (command === 'binding-inspect') return store.inspectProductBinding(args[0]!);
  if (command === 'mockupify-sku-replacement-inspect') return store.shopifySkuJournal.inspect(args[0]!);
  if (command === 'mockupify-sku-replacement-pilot-report') {
    const report = await reportSupervisedSkuPilot(store, args[0]!, skuReadEvidence(masterInputHeaderRow(values['header-row'])), readSkuExport);
    if (report.status !== 'PASS') process.exitCode = 1;
    return report;
  }
  if (command === 'mockupify-sku-replacement-handoff') {
    const id = args[0]!;
    const { journal, history } = store.inspectMockupifyJournal(id);
    const handoff = journal.skuHandoff;
    if (!handoff || journal.exportStatus !== 'validated_for_binding_review' || journal.publicationObserved) {
      if (values.execute === true) throw new WorkerError('SKU_HANDOFF_NOT_READY', 'Reconcile the finished export before requesting SKU execution.');
      const lastEvent = history.at(-1);
      return { executionAuthorized: false, status: 'HELD_FOR_REVIEW', correlationId: id, exportId: journal.exportId,
        issue: lastEvent && typeof lastEvent === 'object' && 'skuHandoffIssue' in lastEvent ? lastEvent.skuHandoffIssue : 'SKU_HANDOFF_NOT_READY' };
    }
    store.assertPostExportSkuAssignment(id, handoff);
    const { assignment } = handoff;
    if (values.execute !== true && store.shopifySkuJournal.hasProductDispatch(assignment.shopId, assignment.productId)) {
      return { executionAuthorized: false, status: 'SKU_DISPATCH_RECORDED', correlationId: id, exportId: handoff.exportId };
    }
    const binding = store.listProductBindings().find(entry => entry.shopId === assignment.shopId && entry.productId === assignment.productId && entry.status === 'approved');
    if (!binding) {
      if (values.execute === true) throw new WorkerError('SKU_HANDOFF_BINDING_REQUIRED', 'Review and approve the exact handoff binding first.');
      return { ...handoff, correlationId: id, executionAuthorized: false, status: 'AWAITING_BINDING_APPROVAL' };
    }
    return runSkuExecution(store, binding.id, values);
  }
  if (command === 'mockupify-sku-replacement-preview-export') {
    const [productSku, exportId, productId] = args;
    return previewExportSkuReplacement(store, { productSku: requiredText(productSku, 'Product SKU'),
      exportId: integer(exportId && /^[1-9][0-9]*$/.test(exportId) ? Number(exportId) : NaN, 'Export ID', 1, Number.MAX_SAFE_INTEGER),
      productId: shopifyGid(productId, 'Product') }, skuReadEvidence(masterInputHeaderRow(values['header-row'])), readSkuExport);
  }
  if (command === 'mockupify-sku-replacement-verify-hextom') {
    return verifySkuReplacementHextom(store, args[0]!, skuReadEvidence(masterInputHeaderRow(values['header-row'])), readSkuExport);
  }
  if (command === 'mockupify-sku-replacement-reconcile') {
    return reconcileSkuReplacement(store, args[0]!, skuReadEvidence(1));
  }
  if (command === 'mockupify-sku-replacement-run') {
    return runSkuExecution(store, args[0]!, values);
  }
  if (command === 'mockupify-sku-replacement-preview' || command === 'mockupify-sku-replacement-dry-run' ||
    command === 'mockupify-sku-replacement-approve') {
    const headerRow = masterInputHeaderRow(values['header-row']);
    const evidence = skuReadEvidence(headerRow);
    if (command === 'mockupify-sku-replacement-preview') return previewMockupifySkuReplacement(store, args[0]!, evidence);
    if (command === 'mockupify-sku-replacement-dry-run') return dryRunSkuReplacement(store, args[0]!, evidence);
    return approveSkuReplacement(store, args[0]!, args[1]!, requiredText(values.by, 'Approver supplied with --by'),
      requiredText(values.source, 'Execution approval evidence supplied with --source'), evidence, Date.now, values['for-live'] === true,
      values['for-live'] === true ? readSkuExport : undefined);
  }
  if (command === 'shopify-post-hextom') {
    const { shopId, shopify } = shopifyEvidence();
    return reportPostHextom(store, shopify, shopId, args[0]!, Date.now, { readOnly: values['read-only'] === true });
  }
  const by = requiredText(values.by, 'Operator supplied with --by');
  if (command === 'binding-propose') {
    const assignment = parseBindingAssignment(readJson(args[0]!, 'binding assignment'));
    return proposeProductBinding(store, assignment, by, shopifyEvidence());
  }

  const [id, action] = args as [string, string];
  if (action === 'reject') {
    if (values.source !== undefined || values['header-row'] !== undefined) {
      throw new WorkerError('CLI_USAGE', 'Use --reason when rejecting a proposed binding.');
    }
    return store.recordProductBindingReview(id, { event: 'rejected', by, at: Date.now(), reason: requiredText(values.reason, 'Rejection reason') });
  }
  if ((action !== 'approve' && action !== 'recheck') || values.reason !== undefined
    || (action === 'recheck' && values.source !== undefined)) {
    throw new WorkerError('CLI_USAGE', 'Use approve with --source, reject with --reason, or recheck.');
  }
  const review = action === 'approve'
    ? { action, by, source: requiredText(values.source, 'Owner confirmation evidence reference') } as const
    : { action, by } as const;
  const headerRow = masterInputHeaderRow(values['header-row']);
  const result = await reviewProductBinding(store, id, review, {
    ...shopifyEvidence(), readMasterInput: async () => ({ kind: 'live', rows: await readMasterInputSkuRows(headerRow) }),
  });
  if (result.event.event === 'stale' || result.event.event === 'verification_failed') process.exitCode = 1;
  return result;
}
