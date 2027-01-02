import { maintenanceCutover, nativeShopify } from './shopify-native-maintenance.js';
import { verifyReadOwner } from './master-input-coordination.js';
import { workerShutdown } from './process-diagnostics.js';
import { SheetQueueCheckpoint } from './production-sheet-checkpoint.js';
import { hasMaintenanceScopes } from './shopify-readonly.js';
import { isSkippableAdmissionIssue } from './production-mockupify-authorized-cycle.js';
import { isDeepStrictEqual } from 'node:util';
import { resolveStandingPhaseCColors } from './production-phase-c-artwork-evidence.js';
import { assertCurrentMockupHandoff } from './production-mockupify-upload-policy.js';
import type { QueuedSource } from './production-sheet-queue.js';
import { WorkerError } from './model.js';
import type { Store } from './store.js';
import type { AdmissionPolicy } from './production-admission-policy.js';
import { assertStandingAdmissionPlan } from './production-admission-policy.js';
import { hoodiePlacement, matchesStandingTemplate, readTemplateEvidence, assertTemplateEvidenceGrant, verifyTemplateCatalog, verifyTemplateSupplierEvidence, projectedTemplateTags } from './production-template-evidence.js';
import { readVerifiedSupplierColors, assertStandingColorScope } from './production-supplier-color-mapping.js';
import { assertProductionRowPlan } from './stars-supervised.js';
import { assertCoordinatedGroup } from './master-input-coordination.js';
import { assertProductionWindow, assertSkuWindow, assertExportWindow, unattendedCheckpointReserveMs } from './production-schedule.js';
import { mockupifyDigest, sha256 } from './mockupify-writer-model.js';
import { masterInput } from './sheets.js';
import type { SupervisedMockupifyPlan, MockupifyOperation, SupervisedSourceRow } from './mockupify-writer-model.js';
import { groupedProvider } from './mockupify-group-transport.js';
import { exportGroupIdentity } from './mockupify-export-group-journal.js';
import type { ExportGroup } from './mockupify-export-group-journal.js';
import { runSharedArtworkCycle } from './mockupify-export-group.js';
import { completionMockup } from './production-admission-artwork.js';
import { preparationProfile } from './mockupify-preparation-worker.js';
import { artworkDiscoverySnapshot, standingQueueRoute, sharedArtworkCandidates, selectSheetQueue } from './production-sheet-queue.js';
import { ProductionQueue } from './production-queue.js';
import { discoveryIssue, TitleOnlyHold } from './production-preparation.js';
import type { ProductionRegistry } from './production-registry.js';
import { completionReads } from './mockupify-readonly.js';
import { checkGroupDuplicates } from './mockupify-export-preflight.js';
import { withoutBatchStages } from './batch-stages.js';
import { originalFromPlan, standingArtwork } from './production-admission-artwork.js';
import { AdmissionPreview } from './production-mockupify-preview.js';
import { authenticatedTrackedCompletionSheet } from './pending-integrations.js';
import type { ShopifyReadonlyClient } from './shopify-readonly.js';
import { verifyAutomaticSkuAuthority } from './shopify-sku-automatic.js';
import { shopifySkuWriter, skuUpdateAcknowledged, skuWriteScope } from './shopify-sku-write-adapter.js';
import type { ScopedIdentityCatalog } from './shopify-candidate-catalog.js';

function hold(): never {
  throw new WorkerError('EXPORT_GROUP_AUTHORIZATION', 'Require an exact current grouped release, placement, isolation and assignment grant.');
}

type Grant = { version: 1; groupId: string; policyDigest: string; owner: string; approval: string;
  startsAt: number; endsAt: number; placements: Record<string, string>; plans: SupervisedMockupifyPlan[] };

// Austin's reviewed placementRowsDigest values from pr35-five-renewals.pending.json.
const reviewed = new Map([
  [10681, hoodiePlacement],
  [10679, '5ce053a693dde7047507f4fab0a261e1c6f7d73eeb1e5c801a1238d65befe8d4'],
  [10680, '33840c8c418437440cbe748590e03aac924f0b36064215be1268d39cc12e9690'],
  [10682, '5026be0324a998583c84df8c45a34651f47aaa7a5b8fe7cd68e29b8d56a53d32'],
  [10683, 'ad738f19a764102860b4c13718b950c934598f743905511c1a0d38ffa3c0e2bc'],
  [10684, 'aa51cde188d71b96fdbb674a312026b922b1b4181026df463e4dc390bdf35629'],
]);

export function validateGroupGrant(grant: Grant, policy: AdmissionPolicy, now: number) {
  if (grant.version !== 1 || !grant.approval?.trim() || grant.owner !== policy.owner ||
      grant.policyDigest !== mockupifyDigest(policy) || !policy.continuous || !policy.creationWindow ||
      !Number.isSafeInteger(grant.startsAt) || !Number.isSafeInteger(grant.endsAt) ||
      grant.startsAt < policy.approvedAt || grant.endsAt > policy.expiresAt ||
      now < grant.startsAt || now >= grant.endsAt || !Array.isArray(grant.plans) || grant.plans.length < 2 ||
      grant.plans.length > 4 || exportGroupIdentity(grant.plans) !== grant.groupId) hold();
  if (Object.keys(grant.placements).length !== grant.plans.length) hold();
  for (const plan of grant.plans) {
    if (plan.mode !== 'production' || !reviewed.has(plan.correlation.mockupifyTemplateId) ||
        grant.placements[plan.correlation.mockupifyTemplateId] !== reviewed.get(plan.correlation.mockupifyTemplateId)) hold();
    if (!isDeepStrictEqual(Object.keys(plan.review.design).sort(),
        ['description', 'extra_price', 'extra_title', 'search_tags', 'title', 'vendor'])) hold();
    assertStandingAdmissionPlan(policy, plan);
    assertProductionRowPlan(plan);
    originalFromPlan(plan);
  }
}

// One original per scheduled group pass. The existing stable reader still calls
// Drive stat before and after each use. Require a direct parent and an explicit revision.
export function groupOriginalDownload(download: Parameters<typeof standingArtwork>[2]['drive']['download']) {
  let previous: { key: string; bytes: Buffer } | undefined;
  return async (folder: string, file: Parameters<typeof download>[1]) => {
    const reusable = file.canDownload && file.parents.length === 1 && file.parents[0] === folder &&
      file.version && file.revisionId && file.size && file.mimeType === 'image/png' &&
      /^[a-f0-9]{64}$/.test(file.sha256Checksum ?? '');
    if (!reusable) return download(folder, file);
    const key = mockupifyDigest([folder, file]);
    if (previous?.key === key && previous.bytes.length === file.size && sha256(previous.bytes) === file.sha256Checksum) {
      return Buffer.from(previous.bytes);
    }
    const bytes = await download(folder, file);
    if (bytes.length !== file.size || sha256(bytes) !== file.sha256Checksum) hold();
    previous = { key, bytes: Buffer.from(bytes) };
    return bytes;
  };
}

// Keep the original adapter for discovery: its verified legacy reader is bound
// to that exact object. Only the stable byte reader uses the per-pass cache.
export function groupArtworkReaders(drive: Parameters<typeof standingArtwork>[2]['drive']) {
  return { drive, originalDownload: groupOriginalDownload(drive.download.bind(drive)) };
}

// One turn per family, starting at its first physical row. Rotate attempted
// families behind untouched rows even if a sibling never reached preparation.
export function orderGroupTurns(ordered: QueuedSource[], groups: QueuedSource[][],
  attempts: ReadonlyMap<string, { at: number }>) {
  const rank = new Map(ordered.map(e => [e, { at: attempts.get(e.productSku)?.at ?? 0, first: e.row.sourceRow }]));
  for (const group of groups) {
    group.sort((a, b) => a.row.sourceRow - b.row.sourceRow);
    const at = Math.max(...group.map(e => rank.get(e)!.at));
    for (const entry of group) rank.set(entry, { at, first: group[0]!.row.sourceRow });
  }
  ordered.sort((a, b) => rank.get(a)!.at - rank.get(b)!.at ||
    rank.get(a)!.first - rank.get(b)!.first || a.row.sourceRow - b.row.sourceRow);
}

export function recoveredTurns(entries: QueuedSource[], attempts: ReadonlyMap<string, { at: number }>,
  checkpoint: Pick<SheetQueueCheckpoint, 'lastAttempt'>, now: number) {
  const turns = new Map(attempts);
  for (const entry of entries) {
    const last = checkpoint.lastAttempt(entry, now);
    if (last !== undefined && last > (attempts.get(entry.productSku)?.at ?? 0)) turns.set(entry.productSku, { at: last });
  }
  return turns;
}

// Solo admission may neither peel a child off a family nor jump over one.
export function soloPrefix(ordered: QueuedSource[], groups: QueuedSource[][], deferred: ReadonlyMap<string, string>,
  groupRouteAvailable = true) {
  const grouped = new Set(groups.flat());
  const rows = [];
  for (const entry of ordered) {
    if (deferred.has(entry.productSku)) continue;
    if (grouped.has(entry)) {
      if (!groupRouteAvailable) continue;
      break;
    }
    rows.push(entry.row);
  }
  return rows;
}

// Only before registration. A local hold consumes a turn for the whole family.
// Never carry a partial child plan into a different artwork's claim.
export async function prepareGroupTurn<T>(ordered: QueuedSource[], groups: QueuedSource[][],
  prepare: (entries: QueuedSource[]) => Promise<T[] | { colorHold: QueuedSource } | undefined>,
  attempts: ReadonlyMap<string, { at: number }> = new Map()) {
  const remaining = [...groups];
  for (let turn = 0; turn < 3; turn++) {
    const leading = remaining.find(rows => rows.includes(ordered[0]!));
    if (!leading) return;
    if (leading.some(entry => !reviewed.has(entry.templateId!))) hold();
    const prepared = await prepare(leading);
    if (Array.isArray(prepared)) return prepared;
    if (prepared) {
      // No parent or child is registered. Discard every prepared plan and
      // rebuild the exact remaining family, including its preparation profile.
      const entry = prepared.colorHold;
      if (!leading.includes(entry) || !ordered.includes(entry)) hold();
      ordered.splice(ordered.indexOf(entry), 1);
      const survivors = leading.filter(e => e !== entry);
      remaining.splice(remaining.indexOf(leading), 1, ...(survivors.length >= 2 ? [survivors] : []));
      orderGroupTurns(ordered, remaining, attempts);
      continue;
    }
    remaining.splice(remaining.indexOf(leading), 1);
    ordered.splice(0, ordered.length, ...ordered.filter(entry => !leading.includes(entry)));
  }
}

export async function scheduledGroup(input: {
  env: NodeJS.ProcessEnv; store: Store; lease: string; clock: () => number; policy: AdmissionPolicy;
  queuePath: string; margin: number; colors: string; shopify: ShopifyReadonlyClient;
  identity: ScopedIdentityCatalog; guard(): void; readPolicy(): unknown; readRegistry(): ProductionRegistry;
  readSource(): Promise<SupervisedSourceRow[]>; artwork: Parameters<typeof standingArtwork>[2];
  preview: AdmissionPreview;
  finishArtwork: NonNullable<import('./mockupify-export-group.js').GroupEvidence['finishArtwork']>;
  deferGroup(group: QueuedSource[], issue: string): void;
  prepareChild(entry: QueuedSource, profile: string): Promise<SupervisedMockupifyPlan>;
  verifyRoute(plan: SupervisedMockupifyPlan, group: ExportGroup, op: MockupifyOperation): number;
}) {
  const { env, store, policy, clock, margin, shopify, readRegistry, readSource } = input;
  const registry = readRegistry();
  const pending = registry.groups?.pending;
  const before = store.productionExportGroups().pending();
  if ((before?.group.id ?? null) !== pending) hold();
  const skuAuthority = () => verifyAutomaticSkuAuthority(store, { shopId: policy.shopId, readPolicy: input.readPolicy }, clock());
  const authority = skuAuthority();
  const cutover = maintenanceCutover(env, authority.installationId, clock, before);

  if (!pending) {
    const route = standingQueueRoute(registry, policy.shopId, policy.digest);
    if (!route.allowAdmission || route.actionable.some(j => !j.trackedCompletion?.completedAt)) return;
  }
  if (env.TEES4_SHARED_ARTWORK_EXPORT !== 'true' || !Number.isSafeInteger(margin) || margin < 60 || !registry.groups) hold();
  const plans = before?.children.map(child => child.journal.plan) ?? [];
  let selection: ReturnType<typeof selectSheetQueue> | undefined;
  if (!pending) {
    const queue = new ProductionQueue(input.queuePath, true);
    try {
      const snapshot = queue.snapshot();
      if (snapshot.scan?.shopId !== policy.shopId || discoveryIssue(snapshot, clock())) return;
      const attempts = new Map(store.productionPipeline.status().rows.map(row => [row.row.productSku, row]));
      selection = selectSheetQueue(await readSource(), snapshot.items, ds => queue.readSourceObservations(ds), registry,
        policy, attempts);
      const groups = sharedArtworkCandidates(selection);
      const checkpoint = new SheetQueueCheckpoint(input.queuePath + '.sheet-checkpoint.sqlite');
      let turns;
      try {
        turns = recoveredTurns(selection.ordered, attempts, checkpoint, clock());
        orderGroupTurns(selection.ordered, groups, turns);
      } finally { checkpoint.close(); }
      const picked = await prepareGroupTurn(selection.ordered, groups, async leading => {
        const prepared: SupervisedMockupifyPlan[] = [];
        assertExportWindow(clock(), margin);
        const variations = leading.map(e => input.artwork.config.garmentVariations.get(e.row.garment ?? ''));
        const missing = leading.find((_, index) => !variations[index]);
        for (const entry of missing ? [missing] : leading) {
          try {
            if (missing) throw new WorkerError('ARTWORK_GARMENT_MAPPING_REQUIRED', 'Require a mapped variation for every group member.');
            prepared.push(await input.prepareChild(entry, preparationProfile(variations)));
          }
          catch (error) {
            if (!(error instanceof WorkerError)) throw error;
            const stopAfterRecording = error instanceof TitleOnlyHold || error.code === 'PREPARATION_SHOPIFY_DUPLICATE';
            if (!stopAfterRecording && !isSkippableAdmissionIssue(error.code)) throw error;
            input.guard();
            const source = entry.row;
            const sourceDigest = mockupifyDigest([masterInput, [source]]);
            const prior = attempts.get(entry.productSku);
            if (!source.artworkSku || prior?.completionClaim || prior?.stages.completed) throw error;
            const issue = prior?.issue && !isSkippableAdmissionIssue(prior.issue) ? prior.issue : error.code;
            const recorded = store.productionPipeline.record(input.lease, { productSku: entry.productSku, artworkSku: source.artworkSku,
              row: source.sourceRow, sourceDigest }, { discovered: sourceDigest }, issue, clock(), true);
            // The unresolved identity still stops this pass. Persist its turn first.
            if (stopAfterRecording || recorded.issue !== issue || issue !== error.code) throw error;
            if (issue === 'SUPPLIER_COLOR_CODE_MAPPING_REQUIRED' || issue === 'SUPPLIER_COLOR_UNAVAILABLE') {
              input.deferGroup([entry], issue);
              return { colorHold: entry };
            }
            input.deferGroup(leading, issue);
            return undefined;
          }
        }
        return prepared;
      }, turns);
      if (!picked) return;
      plans.push(...picked);
    } finally { queue.close(); }
    assertExportWindow(clock(), margin);
  }
  const groupId = exportGroupIdentity(plans);
  if (pending && pending !== groupId) hold();
  if (!pending && registry.groups.reservations.some(r => r.groupId === groupId)) return;
  // Bind the recorded placement baseline to the exact reviewed template. No claim of a fresh dashboard observation.
  const grant: Grant = { version: 1, groupId, plans, policyDigest: mockupifyDigest(policy),
    owner: policy.owner, approval: policy.evidence, startsAt: policy.approvedAt, endsAt: policy.expiresAt,
    placements: Object.fromEntries(plans.map(p => [p.correlation.mockupifyTemplateId, reviewed.get(p.correlation.mockupifyTemplateId) ?? hold()])) };
  validateGroupGrant(grant, policy, clock());
  const template = (plan: SupervisedMockupifyPlan) => {
    const id = plan.correlation.mockupifyTemplateId;
    const rule = policy.templates.find(t => t.id === id);
    if (!rule?.metadataEvidence) return hold();
    const evidence = readTemplateEvidence(rule.metadataEvidence, clock(), true);
    assertTemplateEvidenceGrant(evidence, policy, rule);
    if (!matchesStandingTemplate(id, evidence.digest)) return hold();
    const colors = readVerifiedSupplierColors(input.colors);
    verifyTemplateSupplierEvidence(evidence, colors);
    assertStandingColorScope(id, plan.catalogColors, plan.correlation.mockupifyColorIds);
    const text = plan.review.design.description.replace(/[&<>]/g, c => c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;');
    if (plan.review.product.title !== plan.review.design.title + ' ' + evidence.title ||
        plan.review.product.descriptionHtml !== '<p>' + text + '</p>' ||
        !isDeepStrictEqual(plan.review.product.tags, projectedTemplateTags(plan.review.design.search_tags, evidence.tags))) hold();
    return evidence;
  };
  const guard = () => {
    assertCoordinatedGroup();
    input.guard();
    store.productionPipeline.guard(input.lease);
    validateGroupGrant(grant, policy, clock());
    cutover?.verify();
    if (env.TEES4_SHARED_ARTWORK_EXPORT !== 'true' ||
        !store.hasVerifiedMockupifyDurability() || skuAuthority().digest !== authority.digest) hold();
    for (const plan of plans) template(plan);
    assertProductionWindow(clock(), unattendedCheckpointReserveMs);
  };
  guard();
  const writer = shopifySkuWriter(env);
  const authorizeWriter = async () => {
    guard();
    const id = await writer.verifyShop();
    if (id.id !== policy.shopId || id.domain !== policy.shopDomain || id.installationId !== authority.installationId ||
        !id.scopes.includes(skuWriteScope)) hold();
    guard();
    assertSkuWindow(clock());
  };
  await authorizeWriter();
  const assetOptions = { ...input.artwork, admissionPreview: input.preview, ...groupArtworkReaders(input.artwork.drive) };
  const artwork = async (plan: SupervisedMockupifyPlan, tracked = false) => {
    guard();
    if (plan.productionRow?.mockupAsset?.preparation) {
      const asset = await completionMockup(plan, assetOptions, tracked);
      if (asset.variation !== plan.productionRow.variation) hold();
      return asset.png;
    }
    // Only the exact receipt-backed completion cell may differ after a crash.
    // standingArtwork still validates uniqueness and the entire pinned source digest.
    const options = tracked ? { ...assetOptions, readRows: async () => (await assetOptions.readRows()).map(row =>
      row.sourceRow === plan.source.sourceRow && row.productSku === plan.source.productSku &&
      row.completion === 'Yes' && plan.source.completion === null ? { ...row, completion: null } : row) } : assetOptions;
    const asset = await standingArtwork(plan.source, originalFromPlan(plan), options, plan, true);
    if (!plan.productionRow?.mockupAsset?.preparation) assertCurrentMockupHandoff(plan, assetOptions.journalPath);
    const receipt = plan.productionRow!.mockupAsset!;
    if (asset.preparedSha256 !== receipt.mockupSha256 || asset.provenance.productionDriveFileId !== receipt.driveFileId ||
        asset.provenance.productionSha256 !== receipt.productionSha256 || asset.variation !== receipt.variation) hold();
    return asset.png;
  };
  const reads = completionReads(env, store, clock);
  const provider = groupedProvider(store, env, clock, margin, groupId, guard);
  const readerShop = await shopify.verifyShop();
  if (readerShop.id !== policy.shopId || readerShop.domain !== policy.shopDomain ||
      !readerShop.scopes.includes('read_publications') || !readerShop.scopes.includes('read_products')) hold();
  if (cutover && !hasMaintenanceScopes(readerShop.scopes)) hold();
  const native = cutover ? nativeShopify(env, authority.installationId, guard, clock) : undefined;
  const result = await runSharedArtworkCycle({
    store, policy, production: { env, lease: input.lease, groupId, guard }, provider, clock, readRegistry,
    select: () => selection ?? hold(),
    prepareOnce: () => artwork(plans[0]!), readPrepared: () => artwork(plans[0]!),
    planRow: async entry => plans.find(p => p.source.productSku === entry.productSku) ?? hold(),
    evidence: {
      shopId: policy.shopId, readSource, finishArtwork: input.finishArtwork, verifyArtwork: async (plan, tracked) => { await artwork(plan, tracked); },
      readMedia: gid => shopify.exportFeaturedMedia(gid),
      ...(native && cutover ? { signal: workerShutdown, async recheckOwner(signal: AbortSignal) {
        guard();
        await verifyReadOwner(signal);
        guard();
        await shopify.verifyRecheckGrant(authority.installationId, { signal, recheckGuard: guard });
        guard();
      } } : {}),
      ...(native && cutover ? { native: { requireNewExport: cutover.requireNewExport, policy: cutover.policy, apply: native.apply } } : {}),
      readProduct: (gid, context) => native ? native.readTogether(gid, () => shopify.productForExport(gid, context), context) :
        shopify.productForExport(gid, context),
      assertSkuOwners: (gid, expected) => shopify.assertFinalSkuOwners(gid, expected),
      async verifyPreflight(children, op, group) {
        if (cutover?.completionOnly) hold();
        await shopify.verifyExportPublicationAccess();
        let until = grant.endsAt;
        for (const plan of children) {
          if (plan.productionRow?.mockupAsset?.preparation) {
            const queue = new ProductionQueue(input.queuePath, true);
            try { artworkDiscoverySnapshot(queue, plan.source, policy.shopId, clock()); }
            finally { queue.close(); }
          }
          const evidence = template(plan);
          const live = await reads.listProductsForExportReview(evidence.templateId, true);
          verifyTemplateCatalog(evidence, live);
          const resolved = resolveStandingPhaseCColors(plan.source, evidence.templateId, live.catalog, readVerifiedSupplierColors(input.colors));
          if (!isDeepStrictEqual(resolved.chosen.map(x => x.color.id), plan.correlation.mockupifyColorIds)) hold();
        }
        guard();
        if (!await checkGroupDuplicates(children, group.designId, shopify, clock, withoutBatchStages, input.identity)) hold();
        guard();
        for (const plan of children) {
          until = Math.min(until, input.verifyRoute(plan, group, op));
        }
        guard();
        if (op === 'start_export' && until - clock() <= margin * 60000) hold();
        return until;
      },
    },
    writer: { mode: 'production',
      async removeAdjustTag(gid) { await authorizeWriter(); await writer.removeAdjustTag(gid); },
      async updateSkus(request) {
        await authorizeWriter();
        const response = await writer.updateSkus(request);
        if (!skuUpdateAcknowledged({ productId: request.variables.productId, variants: request.variables.variants.map(v =>
          ({ variantId: v.id, targetSku: v.inventoryItem.sku })) }, response)) hold();
      },
    },
    sheet: { ...authenticatedTrackedCompletionSheet(), mode: 'production' },
  });
  if (!result.acquired) return hold();
  return { ...result.value, before };
}
