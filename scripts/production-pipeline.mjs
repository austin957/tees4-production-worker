import { dirname, isAbsolute, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { integer, object, onlyKeys, readJson, requiredText } from '../dist/src/config.js';
import { readMasterInputProductionRows, readMasterInputSupervisedRows } from '../dist/src/google-sheets.js';
import { authenticatedTrackedCompletionSheet } from '../dist/src/pending-integrations.js';
import { completeTrackedProduction } from '../dist/src/pipeline-sheet-completion.js';
import { mockupifyCorrelation } from '../dist/src/mockupify-preparation.js';
import { mockupifyReadOnly } from '../dist/src/mockupify-readonly.js';
import { recoveryEvidence } from '../dist/src/mockupify-writer-cli.js';
import { mockupifyDigest, requiresPhaseCReview } from '../dist/src/mockupify-writer-model.js';
import { SupervisedMockupifyWriter } from '../dist/src/mockupify-writer.js';
import { separateQueuePath } from '../dist/src/production-cli.js';
import { eligiblePipelineRow, nextPipelineOperation, runPipelineRows } from '../dist/src/production-pipeline.js';
import { verifyChristmasKittensHistoricalCompletion, verifyPipelineCompletion } from '../dist/src/production-pipeline-verification.js';
import { discoveryIssue } from '../dist/src/production-preparation.js';
import { ProductionQueue } from '../dist/src/production-queue.js';
import { masterInput } from '../dist/src/sheets.js';
import { ShopifyReadonlyClient, shopifyExportReadConfig } from '../dist/src/shopify-readonly.js';
import { processAutomaticSku, reconcileAutomaticSku } from '../dist/src/shopify-sku-automatic.js';
import { reconcileSkuReplacement } from '../dist/src/shopify-sku-execution.js';
import { shopifySkuWriter } from '../dist/src/shopify-sku-write-adapter.js';
import { starsRow15 } from '../dist/src/stars-supervised.js';
import { Store } from '../dist/src/store.js';
import { runSupervisedRow } from './stars-supervised-writer.mjs';

const fail = code => { throw Object.assign(new Error(code), { code }); };
const codeOf = error => /^[A-Z][A-Z0-9_]+$/u.test(error.code ?? '') ? error.code : 'PIPELINE_FAILED';
const correlation = sku => mockupifyCorrelation(masterInput.spreadsheetId, sku).correlationId;

function journalFor(store, sku) {
  try { return store.getMockupifyJournal(correlation(sku)); }
  catch (error) { if (error.code !== 'MOCKUPIFY_JOURNAL_NOT_FOUND') throw error; }
}

function snapshot(databasePath) {
  const queue = new ProductionQueue(separateQueuePath(resolve(requiredText(process.env.TEES4_PRODUCTION_QUEUE_DATABASE,
    'Separate production discovery SQLite path')), databasePath), true);
  try { return queue.snapshot(); }
  finally { queue.close(); }
}

function candidates(scan, store, discovery) {
  const previous = store.productionPipeline.status().rows;
  const rows = new Map(previous.map(entry => [entry.row.productSku, entry]));
  for (const item of scan.items) {
    if (!item.productSku) continue;
    const journal = journalFor(store, item.productSku);
    const prior = rows.get(item.productSku);
    const source = item.source;
    if (journal?.plan.stars || journal?.plan.productionRow) {
      const { correlation: bound, sourceEvidence } = journal.plan;
      if (source?.kind === 'live' && (source.rowNumbers.length !== 1 || source.rowNumbers[0] !== bound.sourceRow ||
          item.artworkSku !== bound.artworkSku)) {
        rows.set(item.productSku, { row: prior?.row ?? { row: bound.sourceRow, artworkSku: bound.artworkSku,
          sourceDigest: sourceEvidence, productSku: bound.productSku }, stages: prior?.stages ?? {}, issue: 'PIPELINE_SOURCE_CHANGED', at: prior?.at ?? 0 });
        continue;
      }
      if (!prior) rows.set(item.productSku, { row: { row: bound.sourceRow, artworkSku: bound.artworkSku,
        sourceDigest: sourceEvidence, productSku: bound.productSku }, stages: {}, issue: null, at: 0 });
    } else if (!discovery) {
      const row = eligiblePipelineRow(item);
      if (row && !journal) rows.set(row.productSku, prior
        ? (prior.row.sourceDigest === row.sourceDigest ? prior : { ...prior, issue: 'PIPELINE_SOURCE_CHANGED' })
        : { row, stages: {}, issue: null, at: 0 });
    }
  }
  return [...rows.values()].sort((a, b) => Number(b.row.productSku === starsRow15.productSku) - Number(a.row.productSku === starsRow15.productSku) ||
    a.at - b.at || a.row.row - b.row.row);
}

function tickets(path) {
  if (!path) return new Map();
  const packet = object(readJson(path, 'Reviewed row tickets'), 'Reviewed row tickets');
  onlyKeys(packet, ['rows'], 'Reviewed row tickets');
  if (!Array.isArray(packet.rows)) fail('PIPELINE_TICKET_REQUIRED');
  const root = dirname(resolve(path));
  const result = new Map();
  for (const value of packet.rows) {
    const row = object(value, 'Row ticket');
    onlyKeys(row, ['productSku', 'packet', 'planDigest', 'operation', 'observation', 'approval', 'completionApproval'], 'Row ticket');
    const sku = requiredText(row.productSku, 'Exact Product SKU');
    if (result.has(sku)) fail('PIPELINE_DUPLICATE_TICKET');
    const local = key => resolve(root, requiredText(row[key], key));
    result.set(sku, { row, local });
  }
  return result;
}

function rollout(store, lock, shopId) {
  store.productionPipeline.guard(lock);
  if (!store.hasVerifiedMockupifyDurability()) fail('MOCKUPIFY_DURABLE_STORAGE_REQUIRED');
  const pilot = journalFor(store, starsRow15.productSku);
  const pilotReview = store.productionPipeline.status().rows.find(entry => entry.row.productSku === starsRow15.productSku);
  const value = object(readJson(requiredText(process.env.TEES4_PIPELINE_ROLLOUT_FILE, 'Owner rollout policy'), 'Owner rollout policy'), 'Owner rollout policy');
  onlyKeys(value, ['enabled', 'owner', 'evidence', 'shopId', 'pilotExportId', 'pilotProductGid', 'approvedAt', 'expiresAt'], 'Owner rollout policy');
  requiredText(value.owner, 'Approving owner');
  requiredText(value.evidence, 'Owner staged rollout approval reference');
  const now = Date.now();
  const approvedAt = integer(value.approvedAt, 'Approval time', 1, now);
  const expiresAt = integer(value.expiresAt, 'Approval expiry', approvedAt + 1, Number.MAX_SAFE_INTEGER);
  if (value.enabled !== true || value.shopId !== shopId || expiresAt <= now || !pilotReview?.stages.hextom_verified ||
      pilot?.exportStatus !== 'validated_for_binding_review' || !pilot.skuHandoff || pilot.publicationObserved ||
      pilot.plan.review.shop.id !== shopId || pilot.exportId !== value.pilotExportId ||
      pilot.shopifyProductGid !== value.pilotProductGid) fail('PIPELINE_ROLLOUT_DISABLED');
  return mockupifyDigest(value);
}

function journalStages(journal) {
  return { source_verified: journal.plan.sourceEvidence,
    artwork_ready: (journal.plan.stars ?? journal.plan.productionRow).artworkApprovalDigest,
    ...(journal.batchId !== null ? { batch_created: String(journal.batchId) } : {}),
    ...(journal.designId !== null ? { design_uploaded: String(journal.designId) } : {}),
    ...(journal.claims.start_export ? { export_started: String(journal.exportId ?? journal.claims.start_export.requestDigest) } : {}),
    ...(journal.skuHandoff && journal.exportStatus === 'validated_for_binding_review' && !journal.publicationObserved
      ? { shopify_verified: journal.skuHandoff.assignment.productId } : {}) };
}

function evidenceFor(shopify, mockupify, shopId) {
  return { shopId, shopify, readExport: mockupify.getExport, readSource: readMasterInputSupervisedRows,
    readMasterInput: () => readMasterInputProductionRows(1),
    readPublicationProduct: id => shopify.productForExport(id) };
}

async function advance(store, lock, entry, ticket, context, execute) {
  const { row } = entry;
  const save = (stages, issue = null) => store.productionPipeline.record(lock, row,
    { discovered: row.sourceDigest, ...stages }, issue, Date.now());
  store.productionPipeline.guard(lock);
  const currentSource = context.source.get(row.productSku);
  if (!currentSource || currentSource.sourceRow !== row.row ||
      mockupifyDigest([masterInput, [{ ...currentSource, completion: null }]]) !== row.sourceDigest) {
    return save({}, 'PIPELINE_SOURCE_CHANGED');
  }
  const id = correlation(row.productSku);
  const authorization = () => {
    store.productionPipeline.guard(lock);
    if (execute && row.productSku !== starsRow15.productSku) {
      const digest = rollout(store, lock, context.shopId);
      if (policyDigest !== undefined && policyDigest !== digest) fail('PIPELINE_ROLLOUT_CHANGED');
      policyDigest = digest;
    }
  };
  let policyDigest;
  const authorizeRow = (activeStore, plan) => {
    const digest = rollout(activeStore, lock, plan.review.shop.id);
    if (policyDigest !== undefined && policyDigest !== digest) fail('PIPELINE_ROLLOUT_CHANGED');
    policyDigest = digest;
  };
  const journal = journalFor(store, row.productSku);
  if (!journal) {
    if (context.discovery || !context.eligible.has(row.productSku)) return save({}, context.discovery ?? 'PIPELINE_ROW_INELIGIBLE');
    const source = context.source.get(row.productSku);
    if (!source || mockupifyDigest([masterInput, [source]]) !== row.sourceDigest || source.sourceRow !== row.row) {
      return save({}, 'PIPELINE_SOURCE_CHANGED');
    }
    if (!ticket?.row.packet) return save({ source_verified: row.sourceDigest }, 'PIPELINE_ARTWORK_PACKET_REQUIRED');
    const args = [row.productSku, 'admit', ticket.local('packet')];
    if (execute && ticket.row.planDigest) {
      if (row.productSku !== starsRow15.productSku) policyDigest = rollout(store, lock, context.shopId);
      args.push('--register', '--plan-digest', ticket.row.planDigest);
    }
    const result = await runSupervisedRow(args, authorizeRow, authorization);
    const recorded = result.journal ? journalStages(result.journal) : { source_verified: row.sourceDigest };
    return { ...save(recorded), admission: { planDigest: result.planDigest, state: result.state, reviewPlan: result.reviewPlan } };
  }
  if (journal.plan.sourceEvidence !== row.sourceDigest || journal.plan.review.shop.id !== context.shopId) return save({}, 'PIPELINE_SOURCE_CHANGED');
  const stages = journalStages(journal);
  if (requiresPhaseCReview(journal.plan)) {
    return save(stages, 'PHASE_C_EXACT_SKU_SUPERVISION_REQUIRED');
  }
  save(stages);
  const action = nextPipelineOperation(journal);
  if (action) {
    if (!ticket?.row.packet || ticket.row.operation !== action || !ticket.row.observation) return save(stages, 'PIPELINE_OPERATION_REVIEW_REQUIRED');
    const args = [row.productSku, action, ticket.local('packet'), '--observation', ticket.local('observation')];
    if (execute && ticket.row.approval) {
      if (row.productSku !== starsRow15.productSku) policyDigest = rollout(store, lock, context.shopId);
      args.push('--execute', '--approval', ticket.local('approval'));
    }
    const result = await runSupervisedRow(args, authorizeRow, authorization);
    if (result.journal) return save(journalStages(result.journal), result.reconciliationRequired ? 'PIPELINE_RECONCILE_REQUIRED' : null);
    return { ...save(stages), operation: result };
  }
  if (!journal.skuHandoff || journal.exportStatus !== 'validated_for_binding_review') {
    const writer = new SupervisedMockupifyWriter({ store, env: process.env, shopify: context.shopify,
      readSource: readMasterInputSupervisedRows });
    const observed = await writer.reconcile(id);
    return save(journalStages(observed), observed.skuHandoff ? null :
      observed.exportStatus === 'pending' ? 'PIPELINE_EXPORT_PENDING' : 'PIPELINE_RECONCILE_REQUIRED');
  }
  const evidence = evidenceFor(context.shopify, context.mockupify, context.shopId);
  const verification = await verifyPipelineCompletion(store, id, evidence);
  if (!verification.baseVerified) {
    const dispatch = store.shopifySkuJournal.dispatchForProduct(verification.assignment.shopId, verification.assignment.productId);
    if (journal.automaticSkuClaim || dispatch) return save(stages, 'PIPELINE_SKU_RECONCILE_REQUIRED');
    if (!execute || row.productSku === starsRow15.productSku) return save(stages, 'PIPELINE_BASE_SKU_APPROVAL_REQUIRED');
    policyDigest = rollout(store, lock, context.shopId);
    const result = await processAutomaticSku(store, journal, { ...evidence,
      readPolicy: () => readJson(requiredText(process.env.TEES4_AUTOMATIC_SKU_POLICY_FILE, 'Owner automatic SKU policy'), 'Owner automatic SKU policy'),
      readShopHold: () => readJson(requiredText(process.env.TEES4_AUTOMATIC_SKU_HEXTOM_FILE, 'Current independent shop hold'), 'Current independent shop hold'),
      guard: () => authorizeRow(store, journal.plan),
    }, () => shopifySkuWriter(process.env));
    return save(result.status === 'AWAITING_HEXTOM' ? { ...stages, base_sku_verified: String(journal.skuHandoff.exportId) } : stages,
      result.status === 'AWAITING_HEXTOM' ? null : result.issue ?? result.status);
  }
  stages.base_sku_verified = String(journal.skuHandoff.exportId);
  if (!verification.hextomVerified) return save(stages, 'PIPELINE_HEXTOM_PENDING');
  stages.hextom_verified = verification.digest;
  if (journal.trackedCompletion?.completedAt !== undefined) return save({ ...stages, completed: verification.digest });
  const report = save(stages, 'PIPELINE_COMPLETION_APPROVAL_REQUIRED');
  if (!execute || !ticket?.row.completionApproval) return { ...report, completionDigest: verification.digest };
  const approve = completionAuthority(ticket.local('completionApproval'), verification.digest);
  if (row.productSku !== starsRow15.productSku) policyDigest = rollout(store, lock, context.shopId);
  await completeTrackedProduction(store, id, {
    verify: async () => {
      const latest = await verifyPipelineCompletion(store, id, evidence);
      if (latest.digest !== verification.digest) fail('PIPELINE_COMPLETION_CHANGED');
      return latest;
    },
    guard: () => { authorization(); approve(); },
    sheet: authenticatedTrackedCompletionSheet(), artworkJournal: process.env.TEES4_ARTWORK_UPLOAD_JOURNAL,
  });
  return save({ ...stages, completed: verification.digest });
}

function completionAuthority(path, digest) {
  const approval = object(readJson(path, 'Owner completion approval'), 'Owner completion approval');
  onlyKeys(approval, ['owner', 'evidence', 'digest', 'expiresAt'], 'Owner completion approval');
  requiredText(approval.owner, 'Approving owner');
  requiredText(approval.evidence, 'Approval reference for the tracking record and source-row completion');
  const check = () => {
    if (process.env.TEES4_MASTER_INPUT_COMPLETION_WRITE_ENABLED !== 'true' || approval.digest !== digest ||
        !Number.isSafeInteger(approval.expiresAt) || approval.expiresAt <= Date.now()) fail('PIPELINE_COMPLETION_APPROVAL_REQUIRED');
  };
  check();
  return check;
}

async function main() {
  const { positionals: [command, sku, ...extra], values } = parseArgs({ allowPositionals: true, options: {
    execute: { type: 'boolean' }, tickets: { type: 'string' }, limit: { type: 'string' },
    'min-row': { type: 'string' }, 'exclude-sku': { type: 'string', multiple: true },
    proof: { type: 'string' }, 'completion-approval': { type: 'string' }, 'stopped-evidence': { type: 'string' },
  } });
  const commands = new Set(['queue-preview', 'run-eligible', 'pause', 'resume', 'status', 'reconcile', 'fail-report', 'prices', 'verify-completion', 'verify-prior-pilot', 'complete']);
  if (!commands.has(command) || extra.length || (['reconcile', 'prices', 'verify-completion', 'complete'].includes(command) && !sku) ||
      (command === 'complete') !== !!values['completion-approval'] || (command === 'verify-prior-pilot' && sku !== undefined) ||
      (values.execute || values.tickets) && command !== 'run-eligible' || values.proof && command !== 'reconcile' ||
      values['stopped-evidence'] && command !== 'resume' ||
      (values['min-row'] !== undefined || values['exclude-sku'] !== undefined) && !['queue-preview', 'run-eligible'].includes(command)) fail('PIPELINE_USAGE');
  const minRow = values['min-row'] === undefined ? 1 : integer(Number(values['min-row']), 'First allowed physical sheet row', 2, 1000000);
  const excludedSkus = new Set(values['exclude-sku'] ?? []);
  if ([...excludedSkus].some(value => typeof value !== 'string' || !value.trim())) fail('PIPELINE_USAGE');
  const allowed = entry => entry.row.row >= minRow && !excludedSkus.has(entry.row.productSku);
  const path = requiredText(process.env.TEES4_DATABASE, 'Absolute authoritative SQLite path');
  if (!isAbsolute(path)) fail('PIPELINE_AUTHORITATIVE_DATABASE_REQUIRED');
  const readOnly = ['queue-preview', 'status', 'fail-report', 'prices', 'verify-completion', 'verify-prior-pilot'].includes(command);
  const store = new Store(path, { existing: true, readOnly });
  try {
    const ledger = store.productionPipeline;
    if (command === 'pause') { ledger.pause(); return ledger.status(); }
    if (command === 'resume') { ledger.resume(values['stopped-evidence']); return ledger.status(); }
    if (command === 'status' || command === 'fail-report') {
      const { rows, ...status } = ledger.status();
      return { ...status, executionAuthorized: false, rows: rows.filter(entry =>
        (sku === undefined || sku === entry.row.productSku) && (command !== 'fail-report' || entry.issue)) };
    }
    if (command === 'queue-preview') {
      const scan = snapshot(path);
      const issue = discoveryIssue(scan, Date.now());
      const skipped = scan.items.filter(item => !eligiblePipelineRow(item) && (sku === undefined || item.productSku === sku));
      return { executionAuthorized: false, scan: scan.scan, issue, rows: candidates(scan, store, issue).filter(entry =>
        (sku === undefined || sku === entry.row.productSku) && allowed(entry)), skipped: skipped.length,
        ...(sku ? { skippedDetails: skipped.map(({ productSku, state, issues, exportAssessment }) =>
          ({ productSku, state, issues, exportAssessment })) } : {}) };
    }
    const config = shopifyExportReadConfig(process.env);
    const shopify = new ShopifyReadonlyClient(config);
    const mockupify = mockupifyReadOnly();
    const identity = await shopify.verifyShop();
    if (command === 'verify-prior-pilot') {
      return await verifyChristmasKittensHistoricalCompletion(store, evidenceFor(shopify, mockupify, identity.id));
    }
    const context = { shopify, mockupify, shopId: identity.id };
    if (command === 'verify-completion' || command === 'complete') {
      const journal = journalFor(store, sku);
      if (!journal?.skuHandoff || journal.plan.review.shop.id !== identity.id ||
          journal.plan.review.shop.domain !== identity.domain) fail('PIPELINE_EXPORT_UNVERIFIED');
      const verify = () => verifyPipelineCompletion(store, correlation(sku), evidenceFor(shopify, mockupify, identity.id));
      if (command === 'complete') {
        const lock = ledger.acquire();
        try {
          const verified = await verify();
          const approve = completionAuthority(values['completion-approval'], verified.digest);
          return await completeTrackedProduction(store, correlation(sku), {
            verify: async () => {
              const latest = await verify();
              if (latest.digest !== verified.digest) fail('PIPELINE_COMPLETION_CHANGED');
              return latest;
            },
            guard: () => { ledger.guard(lock); approve(); },
            sheet: authenticatedTrackedCompletionSheet(), artworkJournal: process.env.TEES4_ARTWORK_UPLOAD_JOURNAL,
          });
        } finally { ledger.release(lock); }
      }
      const verified = await verify();
      return { executionAuthorized: false, sku, digest: verified.digest, productId: verified.assignment.productId, exportId: journal.exportId,
        status: verified.hextomVerified ? 'VERIFIED_COMPLETE' : verified.baseVerified ? 'AWAITING_HEXTOM' : 'HELD_FOR_REVIEW',
        scope: 'shopify_skus', expectedVariants: verified.verifiedVariants,
        verifiedVariants: verified.baseVerified ? verified.verifiedVariants : 0, baseVerified: verified.baseVerified,
        ...(verified.skuStage === 'held' ? { issue: 'PIPELINE_SHOPIFY_STAGE_UNVERIFIED' } :
          !verified.baseReadbackRecorded ? { issue: 'PIPELINE_BASE_SKU_READBACK_REQUIRED' } : {}),
        hextomVerified: verified.hextomVerified, columnI: verified.source.completion,
        trackedCompletion: journal.trackedCompletion ?? null, rowCompletionAuthorized: false };
    }
    if (command === 'prices') {
      const journal = journalFor(store, sku);
      if (!journal?.skuHandoff || journal.plan.review.shop.id !== identity.id ||
          journal.plan.review.shop.domain !== identity.domain) fail('PIPELINE_EXPORT_UNVERIFIED');
      const { readUnpublishedSkuProduct } = await import('../dist/src/mockupify-sku-replacement.js');
      const product = await readUnpublishedSkuProduct(evidenceFor(shopify, mockupify, identity.id), journal.skuHandoff.assignment.productId);
      const expected = journal.plan.review.product.variants;
      return { executionAuthorized: false, productId: product.id, prices: product.variants.map(variant => {
        const options = Object.fromEntries(variant.selectedOptions.map(option => [option.name, option.value]));
        return { variantId: variant.id, options, observedPrice: variant.price,
          attestedPrice: expected.find(item => item.options.Color === options.Color && item.options.Size === options.Size)?.price ?? null };
      }) };
    }
    const lock = ledger.acquire();
    try {
      if (command === 'reconcile') {
        const journal = journalFor(store, sku);
        if (!journal) fail('PIPELINE_EXPORT_UNVERIFIED');
        const evidence = evidenceFor(shopify, mockupify, identity.id);
        if (journal.publicationObserved || !journal.skuHandoff) {
          const writer = new SupervisedMockupifyWriter({ store, env: process.env, shopify, readSource: readMasterInputSupervisedRows });
          return await writer.reconcile(correlation(sku), values.proof ? recoveryEvidence(values.proof) : undefined);
        }
        const dispatch = store.shopifySkuJournal.dispatchForProduct(journal.skuHandoff.assignment.shopId, journal.skuHandoff.assignment.productId);
        const current = await verifyPipelineCompletion(store, correlation(sku), evidence);
        if (current.baseVerified || !dispatch && !journal.automaticSkuClaim) {
          return { executionAuthorized: false, productId: current.assignment.productId, digest: current.digest,
            baseVerified: current.baseVerified, hextomVerified: current.hextomVerified };
        }
        if (dispatch && !journal.automaticSkuClaim) return reconcileSkuReplacement(store, dispatch.planId, evidence);
        return reconcileAutomaticSku(store, journal, { ...evidence,
          readShopHold: () => readJson(requiredText(process.env.TEES4_AUTOMATIC_SKU_HEXTOM_FILE, 'Current independent shop hold'),
            'Current independent shop hold'),
        });
      }
      const scan = snapshot(path);
      if (scan.scan?.shopId !== identity.id) fail('PIPELINE_QUEUE_SHOP_MISMATCH');
      context.discovery = discoveryIssue(scan, Date.now());
      context.eligible = new Set(scan.items.flatMap(item => eligiblePipelineRow(item) ? [item.productSku] : []));
      context.source = new Map();
      for (const row of await readMasterInputSupervisedRows()) {
        if (context.source.has(row.productSku)) context.source.set(row.productSku, null);
        else context.source.set(row.productSku, row);
      }
      const limit = values.limit === undefined ? 10 : integer(Number(values.limit), 'Bounded row limit', 1, 25);
      const work = tickets(values.tickets);
      const selected = candidates(scan, store, context.discovery).filter(entry =>
        (sku === undefined || sku === entry.row.productSku) && allowed(entry) && !entry.stages.completed).slice(0, limit);
      const results = await runPipelineRows(ledger, lock, selected,
        entry => advance(store, lock, entry, work.get(entry.row.productSku), context, values.execute === true));
      return { mode: values.execute ? 'supervised' : 'read_only_providers', ...(values.execute ? {} : { executionAuthorized: false }), results };
    } finally { ledger.release(lock); }
  } finally { store.close(); }
}

try { console.log(JSON.stringify(await main(), null, 2)); }
catch (error) {
  console.log(JSON.stringify({ state: 'BLOCKED', executionAuthorized: false, issue: codeOf(error) }, null, 2));
  process.exitCode = 1;
}
