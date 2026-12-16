import { artworkCycleOutcome, scheduledArtworkHardBudgetMs } from './artwork-cycle-status.js';
import { parseArgs } from 'node:util';
import { writeSync } from 'node:fs';
import { batchStages, isBatchStageTimeout } from './batch-stages.js';
import type { ParseArgsConfig } from 'node:util';
import { simulatedAdapters } from './adapters.js';
import { object, onlyKeys, parseMode, readJson, requiredText, settings } from './config.js';
import { googleSheets, parseSheetPolicy, previewSheetArtwork } from './google-sheets.js';
import { runMockupifyExport } from './export-runner.js';
import { mockupifyCommands, previewMockupifyPlan, previewMockupifyPreparation, runMockupifyCommand } from './mockupify-cli.js';
import { mockupifyWriterCommands, runMockupifyWriterCommand } from './mockupify-writer-cli.js';
import { runElectricianExportReadiness } from './electrician-export-readiness.js';
import { runElectricianExportPilot } from './electrician-export-pilot-cli.js';
import { electricianMockupifyPilotPreview } from './electrician-mockupify-pilot.js';
import { runElectricianBatch, runElectricianUpload } from './electrician-batch-cli.js';
import { planMockupifyExport, simulatedMockupifyExports } from './mockupify.js';
import { asWorkerError, WorkerError } from './model.js';
import { emptyCoverage, scanCatalog } from './production-catalog.js';
import { diagnostic, observeWorkerProcess, reportWorkerStage } from './process-diagnostics.js';
import { productionCommands, runProductionCommand } from './production-cli.js';
import { bindingCommands, runBindingCommand } from './product-binding-cli.js';
import { readProductionArtwork, simulatedSheets } from './sheets.js';
import { ShopifyReadonlyClient, shopifyReadConfig } from './shopify-readonly.js';
import { runShopifyCommand, shopifyCommands } from './shopify-cli.js';
import { Store } from './store.js';
import { report, Worker } from './worker.js';

const help = `Tees-4 Production Worker
  submit <artwork.json> [--mode dry-run|simulate]
  submit-sheet <sheet-fixture.json> [--mode dry-run|simulate]
  preview-google-sheet <artwork-selection.json> <policy.json>
  submit-google-sheet <artwork-selection.json> <policy.json>
  load-shopify-fixture <shopify-fixture.json>
  load-sheet-fixture <sheet-fixture.json>
  queue-export <sheet-fixture.json> <mockupify-mapping.json> [--mode dry-run|simulate]
  run-export <export-id>
  inspect-export <export-id>
  reconcile-export <export-id> <verified-evidence.json>
  run [--limit <count>] [--fail-after-create]
  list
  inspect <job-id>
  approve <job-id> <stage-id> --by <approver>
  effects
  production-incoming-artwork-preview  # read-only exact Drive-file matching for new sources
  production-artwork-run [--config <file>] [--artwork-sku <sku>] [--upload] [--scheduled]
  production-mockupify-artwork-stage --artwork-sku <sku> --output <new-directory> # verified local PNGs, no provider writes
  production-recover-discovery --run <number> [--legacy]
  production-discover [--header-row <number>] [--garment-header <name>] [--summary]
  production-status [--summary]
  production-coverage
  shopify-catalog-check
  production-candidates [--assessment <state>] [--sku <product-sku>] [--duplicates] [--limit <count>]
  production-next
  production-queue-plan [--details] [--sku <product-sku>] [--artwork-sku <artwork-sku>] [--status <status>]
    [--blocker <code>] [--limit <count>] [--json] [--config <file>] [--artwork-output <directory>]
    [--artwork-inventory <inventory.json>] [--evidence <phase-c-file>] [--review <local-report>] [--header-row <number>] [--garment-header <name>]
  production-prepare <product-sku> [--evidence <file>] [--config <file>] [--header-row <number>] [--garment-header <name>]
  production-prepare <product-sku> --manifest <staging-file> --color-mappings <file> [--retail-approvals <file>] --config <file>
  production-mockupify-registration-preview <product-sku> --manifest <file> --color-mappings <file> --config <file> [--output <new-plan.json>]
  production-mockupify-batch-register --plan <file> --png <file> [--register --approval <owner-approval.json>]
    [--manifest <file> --color-mappings <file> --config <file>]
  production-mockupify-template-evidence <file> [--color-mappings <file>]
  production-mockupify-template-readiness --policy <file> --color-mappings <file>
  production-mockupify-authorized-cycle --policy <absolute-file> [--admit --candidate <sku>] [--execute --manifest <file> --color-mappings <file> --config <file>]
    Manual Festive replacement only: --admit --candidate 7447331645-320 --execute --festive-recovery <absolute-owner-approval>
  production-mockupify-supervised-review <product-sku> --review <file> --manifest <file> --color-mappings <file> --config <file> [--preview]
  production-mockupify-supervised-step <product-sku> --operation <operation> --observation <file>
    --manifest <file> --color-mappings <file> --config <file> [--execute --approval <file>]
  production-mockupify-supervised-reconcile <product-sku> [--proof <file>]
  production-mockupify-source-diagnose <product-sku> [--header-row <number>] [--garment-header <name>]
  production-mockupify-workflow-status --product-sku <sku>
  production-preparation-status [--evidence <file>] [--config <file>] [--sku <product-sku>] [--limit <count>]
  production-artwork-discover [--config <file>] [--evidence <file>] [--output <directory>] [--limit <count>]
  production-artwork-status [--output <directory>] [--limit <count>]
  production-artwork-approval-ui --operator <name> [--config <path>] [--journal <path>] [--port <port>]
  production-artwork-source-queue [--artwork-sku <sku>] [--limit <count>]
  production-artwork-source-rebaseline --artwork-sku <sku> [--config <file>] # read-only live verification by default
    [--approve --expected-current-fingerprint <sha256> --approved-by <operator> --reason <rationale>]
  production-artwork-standing-version-reconcile --file-id <id> [--config <file>]
    [--approve --review-digest <sha256> --approved-by <operator> --reason <rationale>]
  production-artwork-source-reconcile --folder-id <id> [--config <file>] [--artwork-sku <sku>]... [--header-row <number>]
  production-artwork-diagnose --folder-id <id> [--config <file>] [--sample-limit <count>] [--list-files]
  production-artwork-inventory --output <inventory-directory> [--config <file>] [--artwork-sku <sku>]
  production-artwork-review --row <number> --product-sku <sku> --artwork-sku <sku> --file-id <id> --source-name <name>
    --attribution <text> --variation <size> --output <new-directory> [--config <file>] [--header-row <number>] [--garment-header <name>]
  production-artwork-approve --report <file> --approved-by <owner> --approved-on <YYYY-MM-DD> --worker-commit <sha> --sha256 <sha> [--config <file>]
  production-artwork-version-propose --report <file> --config <approved-file> --observed-version <number> --output <new-file>
  production-artwork-approval-status --report <file> [--config <file>]
  production-artwork-optimize --report <original-review.json> --output <new-directory> [--candidate <verified-lossless.png>] [--config <file>]
  production-artwork-optimization-approve --report <optimization.json> --approved-by <owner> --approved-on <YYYY-MM-DD>
    --worker-commit <sha> --sha256 <derived-sha> [--config <file>]
  production-artwork-optimization-status --report <optimization.json> [--config <file>]
  production-artwork-lossy-stage --report <original-review.json> --candidate <palette.png> --output <new-directory> [--config <file>]
  production-artwork-lossy-approve --report <lossy-review.json> --approved-by <owner> --approved-on <YYYY-MM-DD>
    --evidence <reference> --original-sha256 <sha> --sha256 <candidate-sha> [--config <file>]
  production-artwork-lossy-status --report <lossy-review.json> [--config <file>]
  binding-list
  binding-inspect <binding-id>
  mockupify-sku-replacement-preview <binding-id> [--header-row <number>]
  mockupify-sku-replacement-preview-export <product-sku> <export-id> <shopify-product-gid> [--header-row <number>]
  mockupify-sku-replacement-verify-hextom <plan-id> [--header-row <number>]
  mockupify-sku-replacement-dry-run <binding-id> [--header-row <number>]
  mockupify-sku-replacement-handoff <correlation-id> [--execute --plan-id <plan-id> --approval-sequence <number>] [--header-row <number>]
  mockupify-sku-replacement-run <binding-id> [--execute --plan-id <plan-id> --approval-sequence <number>] [--header-row <number>]
  mockupify-sku-replacement-approve <binding-id> <plan-id> --by <owner> --source <evidence-ref> [--for-live] [--header-row <number>]
  mockupify-sku-replacement-inspect <plan-id>
  mockupify-sku-replacement-pilot-report <plan-id> [--header-row <number>]
  mockupify-sku-replacement-reconcile <plan-id>
  mockupify-sku-replacement-legacy-settlement <dispatch-id> [--execute --approval <file> --backup <new-absolute-path>]
  mockupify-sku-replacement-settlement-status
  binding-propose <assignment.json> --by <operator>
  binding-review <binding-id> approve --by <owner> --source <evidence-ref> [--header-row <number>]
  binding-review <binding-id> reject --by <operator> --reason <reason>
  binding-review <binding-id> recheck --by <operator> [--header-row <number>]
  shopify-post-hextom <binding-id> [--read-only]
  shopify-post-hextom-recovery-plan <binding-id> [--header-row <number>]
  shopify-post-hextom-recovery-inspect <operation-id>
  shopify-post-hextom-recovery-approve <operation-id> --plan-digest <digest> --by <owner> --source <ref>
    --installation-id <gid> [--header-row <number>]
  shopify-post-hextom-recovery-execute <operation-id> --execute --plan-digest <digest> --approval-sequence <number>
    [--header-row <number>]
  shopify-post-hextom-recovery-reconcile <operation-id> --plan-digest <digest>
  mockupify-auth
  mockupify-batches
  mockupify-designs [batch-id]
  mockupify-products
  mockupify-template-review <template-id>
  mockupify-exports
  mockupify-export <export-id>
  mockupify-writer-dry-run
  mockupify-writer-electrician-preview [<accepted-phase-c.json> <approved.png> [--inspect-live]]
  mockupify-writer-electrician-batch <accepted-phase-c.json> <approved.png> <batch-evidence.json>
    [--execute --approval <file> --manifest <file> [--config <file>]]
  mockupify-writer-electrician-export-readiness [--review-evidence <file>] [--inspect-live [--check-shopify-duplicates] [--reference-export <id> | --discover-history <limit> [--history-offset <count>] [--history-linked-sample]]]
  mockupify-writer-electrician-export-pilot <observation.json> [--execute --approval <file>]
  mockupify-writer-electrician-upload <accepted-phase-c.json> <approved.png> <fresh-upload-evidence.json>
    [--manifest <file> [--config <file>]] [--execute --approval <file>]
  mockupify-writer-register <preparation.json> <review.png> <metadata-review.json>
  mockupify-writer-register-pending <preparation.json> <review.png> <pending-review.json>
  mockupify-writer-review-batch <correlation-id> <batch-review.json>
  mockupify-writer-review-export <correlation-id> <export-review.json>
  mockupify-writer-finalize <preparation.json> <review.png> <metadata-review.json>
  mockupify-writer-readiness <correlation-id>
  mockupify-writer-dispatch <correlation-id> <create_batch|upload_design|start_export>
    [--execute <owner-approval.json> [review.png for upload_design]]
  mockupify-writer-inspect <correlation-id>
  mockupify-writer-preview <correlation-id> <create_batch|upload_design|start_export>
  mockupify-writer-reconcile <correlation-id> [recovery-attestation.json]
  mockupify-writer-backup <new-backup-path>
  mockupify-durability-status
  mockupify-durability-migrate <existing-backup-directory>
  mockupify-durability-verify <existing-backup-directory>
  mockupify-prepare <preparation.json> <approved-mappings.json> <review.png> [--save]
  mockupify-plan <artwork-sku> <mapping.json>
    [--sheet-fixture <rows.json> | --header-row <number> --garment-header <name>]
  shopify-auth
  shopify-adjust [shopify-product-gid]
  shopify-match [--confirmations <owner.json>] [--sheet-fixture <fixture.json> | --header-row <number>]
  shopify-hextom-verify <shopify-product-gid> [--verified-base-sku <sku>]
  shopify-production-audit <shopify-product-gid>
    [--candidate-base-sku <sku> | --verified-source <record.json> [--read-master-input [--header-row <number>]]]
  shopify-sku-preview <shopify-product-gid> --shop-id <shop-gid> --row <number> --product-sku <sku> --artwork-sku <sku>
    --diagnostic | --confirmations <owner.json> [--header-row <number>]
  shopify-reconcile <shopify-product-gid> --product-sku <sku> --artwork-sku <sku> --evidence-ref <ref>
    [--row <number>] [--verified-source <record.json>] [--sheet-fixture <fixture.json> | --header-row <number>]
  shopify-identify
  shopify-products
  shopify-product <shopify-product-gid>
  shopify-provenance <shopify-product-gid>
  shopify-variants <shopify-product-gid>
  shopify-compare <bindings.json> <row> <artwork-selection.json> <policy.json>
  shopify-preview <bindings.json> <row> <artwork-selection.json> <policy.json>
  Use --fixture with shopify-compare or shopify-preview to supply a sheet fixture instead of the selection and policy.
  help

Run from the project root. TEES4_CONFIG and TEES4_DATABASE override the local file paths.
Production commands require a separate TEES4_PRODUCTION_QUEUE_DATABASE path.
Dry-run is the default. The simulate mode only writes to local SQLite.`;

function positional(values: string[], count: number): void {
  if (values.length !== count) {
    throw new WorkerError('CLI_USAGE', 'Wrong number of arguments. Run worker help for usage.');
  }
}

async function main(): Promise<void> {
  const [command = 'help', ...args] = process.argv.slice(2);
  if (['help', '--help', '-h'].includes(command)) {
    console.log(help);
    return;
  }

  const commandOptions = {
    ...shopifyCommands,
    ...mockupifyCommands,
    ...mockupifyWriterCommands,
    ...bindingCommands,
    ...productionCommands,
    'shopify-catalog-check': {},
    'mockupify-writer-electrician-preview': { 'inspect-live': { type: 'boolean' } },
    'mockupify-writer-electrician-batch': { execute: { type: 'boolean' }, approval: { type: 'string' },
      manifest: { type: 'string' }, config: { type: 'string' } },
    'mockupify-writer-electrician-export-readiness': { 'inspect-live': { type: 'boolean' }, 'check-shopify-duplicates': { type: 'boolean' }, 'review-evidence': { type: 'string' }, 'reference-export': { type: 'string' }, 'discover-history': { type: 'string' }, 'history-offset': { type: 'string' }, 'history-linked-sample': { type: 'boolean' } },
    'mockupify-writer-electrician-export-pilot': { execute: { type: 'boolean' }, approval: { type: 'string' } },
    'mockupify-writer-electrician-upload': { execute: { type: 'boolean' }, approval: { type: 'string' },
      manifest: { type: 'string' }, config: { type: 'string' } },
    submit: { mode: { type: 'string' } },
    'submit-sheet': { mode: { type: 'string' } },
    'preview-google-sheet': {},
    'submit-google-sheet': {},
    'load-shopify-fixture': {},
    'load-sheet-fixture': {},
    'queue-export': { mode: { type: 'string' } },
    'run-export': {},
    'inspect-export': {},
    'reconcile-export': {},
    run: { limit: { type: 'string' }, 'fail-after-create': { type: 'boolean' } },
    approve: { by: { type: 'string' } },
    list: {}, inspect: {}, effects: {},
  } as const;
  if (!Object.hasOwn(commandOptions, command)) throw new WorkerError('CLI_USAGE', 'Unknown command. Run worker help for usage.');
  const options: NonNullable<ParseArgsConfig['options']> = commandOptions[command as keyof typeof commandOptions];
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({ args, options, allowPositionals: true });
  } catch (error) {
    throw new WorkerError('CLI_USAGE', error instanceof Error ? error.message : 'Invalid command options.');
  }
  const { positionals, values } = parsed;
  if (command === 'shopify-catalog-check') {
    positional(positionals, 0);
    const config = shopifyReadConfig(process.env);
    const coverage = emptyCoverage();
    const products = await scanCatalog(new ShopifyReadonlyClient(config), config.shopId, [], new Set(), coverage,
      Date.now, product => product.variants.length, batchStages(reportWorkerStage));
    if (!coverage.complete) throw new WorkerError('SHOPIFY_CATALOG_INCOMPLETE', 'Shopify catalog coverage is incomplete.');
    console.log(JSON.stringify({ coverage, variants: [...products.values()].reduce((total, product) => total + (product.snapshot ?? 0), 0) }));
    return;
  }
  if (command === 'mockupify-writer-electrician-batch' || command === 'mockupify-writer-electrician-upload') {
    const upload = command === 'mockupify-writer-electrician-upload';
    const result = await (upload ? runElectricianUpload : runElectricianBatch)(positionals, values);
    const output = JSON.stringify(result, null, 2);
    if ('claims' in result && isBatchStageTimeout(result.claims?.[upload ? 'upload_design' : 'create_batch']?.outcomeCode)) {
      writeSync(1, `${output}\n`);
      process.exit(1); // A stuck provider may still hold an event-loop handle after the durable outcome is saved.
    }
    if (upload && 'claims' in result && result.claims.upload_design?.state === 'uncertain') process.exitCode = 1;
    console.log(output);
    return;
  }
  if (command === 'mockupify-writer-electrician-export-readiness') {
    positional(positionals, 0);
    console.log(JSON.stringify(await runElectricianExportReadiness({
      inspectLive: values['inspect-live'] === true, checkShopifyDuplicates: values['check-shopify-duplicates'] === true,
      evidenceFile: typeof values['review-evidence'] === 'string' ? values['review-evidence'] : undefined,
      referenceExport: typeof values['reference-export'] === 'string' ? values['reference-export'] : undefined,
      historyLimit: typeof values['discover-history'] === 'string' ? values['discover-history'] : undefined,
      historyOffset: typeof values['history-offset'] === 'string' ? values['history-offset'] : undefined,
      sampleLinkedHistory: values['history-linked-sample'] === true,
    }), null, 2));
    return;
  }
  if (command === 'mockupify-writer-electrician-export-pilot') {
    const result = await runElectricianExportPilot(positionals, values);
    if ('reconciliationRequired' in result && result.reconciliationRequired) process.exitCode = 1;
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (command === 'mockupify-writer-electrician-preview') {
    console.log(JSON.stringify(await electricianMockupifyPilotPreview(positionals, values['inspect-live'] === true), null, 2));
    return;
  }
  if (Object.hasOwn(productionCommands, command)) {
    if (command === 'production-artwork-run' && 'scheduled' in values && values.scheduled) {
      // Keep this backstop armed until process exit, even if a provider leaves a socket alive after the result.
      const budgetMs = scheduledArtworkHardBudgetMs;
      diagnostic({ event: 'artwork_cycle', state: 'started', budgetMs });
      setTimeout(() => {
        diagnostic({ event: 'artwork_cycle', state: 'failed', code: 'ARTWORK_CYCLE_TIMEOUT', budgetMs });
        process.exit(1);
      }, budgetMs).unref();
    }
    const result = await runProductionCommand(command, positionals, values);
    console.log(JSON.stringify(result, null, 2));
    if (command === 'production-mockupify-supervised-step' && 'reconciliationRequired' in result && result.reconciliationRequired) {
      process.exitCode = 1;
    }
    if (command === 'production-artwork-run') {
      const scheduled = 'scheduled' in values && values.scheduled === true;
      const outcome = artworkCycleOutcome(result, scheduled);
      // An explicit single-SKU run still fails for every blocked item. During scheduled
      // backlog processing, expected source/protection holds remain visible but do not
      // stop unrelated approved artwork. Any unknown or upload failure still fails.
      if (outcome.failed) process.exitCode = 1;
      if (scheduled) {
        diagnostic({ event: 'artwork_cycle', state: outcome.failed ? 'blocked' :
          outcome.held ? 'completed_with_holds' : 'completed',
          outputRecords: outcome.records, heldRecords: outcome.held });
      }
    }
    return;
  }
  if (Object.hasOwn(shopifyCommands, command)) {
    const result = await runShopifyCommand(command, positionals, values);
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (command === 'mockupify-plan') {
    const { databasePath } = settings(process.env);
    const result = await previewMockupifyPlan(positionals, values, databasePath);
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (command === 'mockupify-prepare') {
    const { databasePath } = settings(process.env);
    const result = await previewMockupifyPreparation(positionals, values.save === true, databasePath);
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (Object.hasOwn(mockupifyWriterCommands, command)) {
    if (command === 'mockupify-durability-migrate' && !process.env.TEES4_DATABASE?.trim()) {
      throw new WorkerError('CLI_USAGE', 'Set TEES4_DATABASE to the existing worker database before migration.');
    }
    const { databasePath, exportMarginMinutes } = settings(process.env);
    const result = await runMockupifyWriterCommand(command, positionals, databasePath, {
      execute: values.execute === true, exportMarginMinutes,
    });
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (Object.hasOwn(mockupifyCommands, command)) {
    const result = await runMockupifyCommand(command as Exclude<keyof typeof mockupifyCommands, 'mockupify-plan' | 'mockupify-prepare'>, positionals);
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  const { workflowPath, databasePath, exportMarginMinutes } = settings(process.env);
  let selectedArtwork;
  if (command === 'preview-google-sheet' || command === 'submit-google-sheet') {
    positional(positionals, 2);
    const selection = readJson(positionals[0]!, 'artwork selection');
    const policy = parseSheetPolicy(readJson(positionals[1]!, 'sheet policy'));
    const preview = await previewSheetArtwork(selection, policy, googleSheets(policy));
    if (command === 'preview-google-sheet') {
      console.log(JSON.stringify(preview, null, 2));
      return;
    }
    if (preview.status !== 'ready' || !preview.artwork) {
      throw new WorkerError('SHEET_NOT_READY', `Sheet selection is ${preview.status}. Run preview-google-sheet to inspect its rows.`);
    }
    selectedArtwork = preview.artwork;
  }
  const skuReplacement = command.startsWith('mockupify-sku-replacement-');
  if (command === 'mockupify-sku-replacement-legacy-settlement' || command === 'mockupify-sku-replacement-settlement-status') {
    requiredText(process.env.TEES4_DATABASE, 'Existing worker database path');
  }
  const skuJournalWrites = ['mockupify-sku-replacement-approve', 'mockupify-sku-replacement-reconcile'].includes(command) ||
    (['mockupify-sku-replacement-run', 'mockupify-sku-replacement-handoff', 'mockupify-sku-replacement-legacy-settlement'].includes(command) && values.execute === true);
  const recovery = command.startsWith('shopify-post-hextom-recovery-');
  const recoveryJournalWrites = command === 'shopify-post-hextom-recovery-approve' ||
    (command === 'shopify-post-hextom-recovery-execute' && values.execute === true &&
      process.env.TEES4_SHOPIFY_SKU_RECOVERY_ENABLE === 'true');
  const hextomAudit = command === 'shopify-post-hextom' && values['read-only'] === true;
  const store = new Store(databasePath, {
    readOnly: hextomAudit || (recovery && !recoveryJournalWrites) || (skuReplacement && !skuJournalWrites),
    existing: skuReplacement || recovery || hextomAudit,
  });
  try {
    if (Object.hasOwn(bindingCommands, command)) {
      const result = await runBindingCommand(store, command, positionals, values);
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    const adapters = simulatedAdapters(store);
    if (values['fail-after-create']) {
      const create = adapters.shopify.create;
      let injected = false;
      adapters.shopify.create = async request => {
        const result = await create(request);
        if (!result.reused && !injected) {
          injected = true;
          throw new WorkerError('SIMULATED_TIMEOUT', 'Simulated a timeout after recording product creation.', true);
        }
        return result;
      };
    }
    const worker = new Worker(
      store, adapters, entry => console.error(JSON.stringify(entry)), Date.now, undefined, exportMarginMinutes,
    );
    let output: unknown;
    switch (command) {
      case 'submit': {
        positional(positionals, 1);
        const result = worker.submit(readJson(positionals[0]!, 'artwork'), readJson(workflowPath, 'workflow'), values.mode);
        output = { duplicate: result.duplicate, ...report(result.job) };
        break;
      }
      case 'queue-export':
      case 'load-sheet-fixture':
      case 'submit-sheet': {
        positional(positionals, command === 'queue-export' ? 2 : 1);
        const fixture = object(readJson(positionals[0]!, 'sheet fixture'), 'Sheet fixture');
        onlyKeys(fixture, ['artwork', 'rows'], 'Sheet fixture');
        if (command === 'load-sheet-fixture') {
          output = { imported: store.importSheetFixtures(fixture.rows) };
          break;
        }
        const artwork = await readProductionArtwork(fixture.artwork, simulatedSheets(fixture.rows));
        if (command === 'queue-export') {
          const plan = planMockupifyExport(artwork, readJson(positionals[1]!, 'Mockupify mapping'));
          output = store.queueExport(plan, parseMode(values.mode ?? 'dry-run'), Date.now());
          break;
        }
        const result = worker.submit(artwork, readJson(workflowPath, 'workflow'), values.mode);
        output = { duplicate: result.duplicate, ...report(result.job) };
        break;
      }
      case 'submit-google-sheet': {
        const result = worker.submit(selectedArtwork, readJson(workflowPath, 'workflow'));
        output = { duplicate: result.duplicate, ...report(result.job) };
        break;
      }
      case 'load-shopify-fixture':
        positional(positionals, 1);
        output = { imported: store.importShopifyFixtures(readJson(positionals[0]!, 'Shopify fixture')) };
        break;
      case 'run-export':
        positional(positionals, 1);
        output = await runMockupifyExport(store, positionals[0]!, simulatedMockupifyExports(), Date.now, exportMarginMinutes);
        break;
      case 'inspect-export':
        positional(positionals, 1);
        output = store.getExport(positionals[0]!);
        break;
      case 'reconcile-export':
        positional(positionals, 2);
        output = store.recordExportEvidence(positionals[0]!, readJson(positionals[1]!, 'verified export evidence'));
        break;
      case 'run': {
        positional(positionals, 0);
        const limit = Number(values.limit ?? 100);
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10_000) {
          throw new WorkerError('CLI_USAGE', 'The run limit must be an integer from 1 through 10000.');
        }
        const summary = await worker.runAvailable(limit);
        output = summary;
        if (summary.failed.length) process.exitCode = 1;
        break;
      }
      case 'list':
        positional(positionals, 0);
        output = store.list().map(report);
        break;
      case 'inspect':
        positional(positionals, 1);
        output = report(store.get(positionals[0]!));
        break;
      case 'approve':
        positional(positionals, 2);
        if (typeof values.by !== 'string') throw new WorkerError('CLI_USAGE', 'Approval requires --by <approver>.');
        output = report(worker.approve(positionals[0]!, positionals[1]!, values.by));
        break;
      case 'effects':
        positional(positionals, 0);
        output = store.effectCounts();
        break;
    }
    console.log(JSON.stringify(output, null, 2));
  } finally {
    store.close();
  }
}

if (['mockupify-writer-electrician-batch', 'mockupify-writer-electrician-upload', 'mockupify-writer-electrician-export-readiness',
  'mockupify-writer-electrician-export-pilot', 'shopify-catalog-check', 'production-discover',
  'production-mockupify-authorized-cycle'].includes(process.argv[2] ?? '')) {
  observeWorkerProcess();
}

main().catch(caught => {
  const error = asWorkerError(caught);
  const diagnostic = JSON.stringify({ at: Date.now(), level: 'error', event: 'command_failed', code: error.code, message: error.message });
  if (isBatchStageTimeout(error.code)) {
    writeSync(2, `${diagnostic}\n`);
    process.exit(1);
  }
  console.error(diagnostic);
  process.exitCode = 1;
});
