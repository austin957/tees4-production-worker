import { dirname, resolve } from 'node:path';
import { readQueueArtworkReview } from './production-artwork-cli.js';
import { readArtworkConfig } from './production-artwork-config.js';
import { assertGroupExportWindow, discoverArtworkGroups, buildArtworkGroupPlan } from './production-group.js';
import type { GroupPreparation } from './production-group.js';
import { readGroupReviews, prepareGroupMember } from './production-group-preparation.js';
import { assertExportWindow } from './production-schedule.js';
import { discoveryIssue, hasRecordedMockupifyOperation, nearbyEvidence } from './production-preparation.js';
import type { prepareProduction } from './production-preparation.js';
import { object, onlyKeys, requiredText, settings } from './config.js';
import { asWorkerError, WorkerError } from './model.js';
import { mockupifyDigest } from './mockupify-writer-model.js';
import type { SupervisedSourceRow } from './mockupify-writer-model.js';
import type { ProductionQueue } from './production-queue.js';
import { readProductionRegistry } from './production-registry.js';
import { masterInput } from './sheets.js';
import { ShopifyReadonlyClient, shopifyExportReadConfig } from './shopify-readonly.js';

export async function groupPlanCommand(queue: ProductionQueue | undefined, workerPath: string, values: Record<string, unknown>,
  env: NodeJS.ProcessEnv, readSource: () => Promise<SupervisedSourceRow[]>, clock: () => number,
  prepare: (sku: string) => ReturnType<typeof prepareProduction>) {
  const filter = values['artwork-sku'] === undefined ? undefined : requiredText(values['artwork-sku'], 'Exact Artwork SKU');
  if (values['member-reviews'] !== undefined && !filter) {
    throw new WorkerError('CLI_USAGE', 'Specify --artwork-sku before running member preflight.');
  }
  const empty = { scan: null, items: [], coverage: null, pending: [] };
  const snapshot = queue?.snapshot() ?? empty;
  const shopId = snapshot.scan?.shopId;
  const registry = () => {
    if (typeof shopId !== 'string') return { data: null, issue: 'PRODUCTION_REGISTRY_UNVERIFIED' };
    try { return { data: readProductionRegistry(workerPath, shopId, true), issue: null }; }
    catch (error) { return { data: null, issue: asWorkerError(error).code }; }
  };
  const registrySnapshot = registry();
  const productionRegistry = registrySnapshot.data;
  const groupRows = (rows: SupervisedSourceRow[]) =>
    discoverArtworkGroups(masterInput.spreadsheetId, rows, snapshot.items, masterInput);
  const found = groupRows(await readSource());
  const queueIssue = discoveryIssue(snapshot, clock());
  let scheduleBlocker: string | null = null;
  const margin = settings(env).exportMarginMinutes;
  try { assertExportWindow(clock(), margin); }
  catch (error) { scheduleBlocker = asWorkerError(error).code; }
  const groups = filter ? found.groups.filter(group => group.artworkSku === filter) : found.groups;
  const reviewPath = values['member-reviews'] === undefined ? null : resolve(requiredText(values['member-reviews'], 'Group member review path'));
  const reviewed = reviewPath ? readGroupReviews(reviewPath) : null;
  const configPath = values.config ?? env.TEES4_PRODUCTION_ARTWORK_CONFIG;
  const config = reviewed && configPath !== undefined ? readArtworkConfig(requiredText(configPath, 'Artwork configuration path')) : null;
  let publicationIssue: string | null = null;
  const canPrepare = !!reviewed && !!config && !queueIssue && !!productionRegistry;
  if (canPrepare && groups.some(group => group.assignments.some(member => !member.issues.length))) {
    try {
      const shop = shopifyExportReadConfig(env);
      if (shop.shopId !== shopId) throw new WorkerError('GROUP_SHOP_MISMATCH', 'Match the publication-read shop to discovery.');
      await new ShopifyReadonlyClient(shop).verifyExportPublicationAccess();
    } catch (error) { publicationIssue = asWorkerError(error).code; }
  }
  const queueItems = new Map(snapshot.items.map(item => [item.productSku, item]));
  const plans = [];
  for (const group of groups) {
    const preparations = new Map<string, GroupPreparation>();
    const issues = new Map<string, string[]>();
    for (const member of group.assignments) {
      const sku = member.productSku;
      if (member.issues.length || !sku) continue;
      const item = queueItems.get(sku);
      const existing = item && productionRegistry ? nearbyEvidence(item, productionRegistry) : null;
      const issue = queueIssue ?? (existing?.bindings.length ? 'SHOPIFY_BINDING_OR_DUPLICATE' :
        existing?.dispatches.length ? 'EXISTING_SKU_DISPATCH' :
        existing && hasRecordedMockupifyOperation(existing.journals) ? 'EXISTING_MOCKUPIFY_OPERATION' :
        existing?.savedDraft || existing?.journals.length ? 'EXISTING_PHASE_C_REVIEW_REQUIRES_RECONCILIATION' :
        !productionRegistry ? 'PRODUCTION_REGISTRY_UNVERIFIED' :
        !reviewed || !Object.hasOwn(reviewed, sku) ? 'GROUP_MEMBER_REVIEW_REQUIRED' :
        !config ? 'GROUP_ARTWORK_CONFIG_REQUIRED' : publicationIssue);
      if (issue) {
        issues.set(sku, [issue]);
        continue;
      }
      try {
        const entry = object(reviewed![sku], 'Product review');
        onlyKeys(entry, ['artworkReport', 'metadata', 'provider'], 'Product review');
        const report = resolve(dirname(reviewPath!), requiredText(entry.artworkReport, 'Exact artwork approval report'));
        const art = await readQueueArtworkReview(report, values, env, readSource, clock, undefined,
          digest => queue?.readSourceObservations([digest]).get(digest));
        if (!art.checked) throw new WorkerError(art.issue ?? 'GROUP_MEMBER_ARTWORK_REVIEW_UNVERIFIED', 'Verify artwork approval.');
        const phaseC = await prepare(sku);
        const variation = config!.garmentVariations.get(phaseC.plan.source.garment ?? '');
        if (!variation) throw new WorkerError('GROUP_GARMENT_VARIATION_UNVERIFIED', 'Verify the exact garment variation.');
        preparations.set(sku, prepareGroupMember(phaseC, art, variation, { metadata: entry.metadata, provider: entry.provider }));
      } catch (error) {
        issues.set(sku, [asWorkerError(error).code]);
      }
    }
    const credit = config?.attributions.filter(record => record.artworkSku === group.artworkSku);
    const plan = buildArtworkGroupPlan(group, preparations, issues, credit?.length === 1 ? credit[0]!.value : undefined);
    let timingBlocker = scheduleBlocker;
    if (!timingBlocker && plan.designs.length) {
      try { assertGroupExportWindow(plan, clock(), margin); }
      catch (error) { timingBlocker = asWorkerError(error).code; }
    }
    plans.push({ ...plan, timingBlocker });
  }
  if (reviewed) {
    const current = groupRows(await readSource()).groups.find(group => group.artworkSku === filter);
    if (mockupifyDigest(current ?? null) !== mockupifyDigest(groups[0] ?? null)) {
      throw new WorkerError('GROUP_PLAN_CHANGED', 'Master Input membership changed during group preparation.');
    }
  }
  if (mockupifyDigest(snapshot) !== mockupifyDigest(queue?.snapshot() ?? empty) ||
      mockupifyDigest(registrySnapshot) !== mockupifyDigest(registry())) {
    throw new WorkerError('GROUP_PLAN_CHANGED', 'The production registry or discovery scan changed during group preparation.');
  }
  return {
    mode: 'read_only', executionAuthorized: false, automaticSkuEnabled: false,
    state: filter && !groups.length ? 'ARTWORK_SKU_NOT_FOUND' : 'GROUP_LIVE_DISPATCH_UNAVAILABLE',
    discoveryRun: snapshot.scan?.run ?? null, queueIssue, registryIssue: registrySnapshot.issue, scheduleBlocker,
    summary: { groups: groups.length, ungrouped: found.ungrouped.length,
      assignments: plans.reduce((total, plan) => total + plan.group.assignments.length, 0),
      individuallyReviewed: plans.reduce((total, plan) => total + plan.designs.length, 0),
      held: plans.reduce((total, plan) => total + plan.held.length, 0) },
    groups: filter || values.details === true ? plans : plans.map(plan => ({
      artworkSku: plan.group.artworkSku, groupId: plan.group.groupId, membershipDigest: plan.group.membershipDigest,
      memberCount: plan.group.assignments.length, individuallyReviewed: plan.designs.length, held: plan.held.length,
    })),
    ...(values.details === true ? { ungrouped: found.ungrouped } : {}),
  };
}
