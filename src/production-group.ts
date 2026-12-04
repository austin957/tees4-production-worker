import { mockupifyDigest } from './mockupify-writer-model.js';
import type { MockupifyReviewInput, SupervisedSourceRow } from './mockupify-writer-model.js';
import type { ArtworkVariation } from './production-artwork-config.js';
import type { ProductionItem } from './production-discovery.js';
import { WorkerError } from './model.js';
import { assertExportWindow, exportVerificationMargin, hasExportVerificationTime } from './production-schedule.js';

const validSku = (value: string | null): value is string => !!value && /^[a-z0-9][a-z0-9._-]*$/iu.test(value);
const order = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const count = <T>(map: Map<T, number>, key: T) => map.set(key, (map.get(key) ?? 0) + 1);

export type GroupAssignment = {
  sourceRow: number | null; productSku: string | null; sourceDigest: string | null; issues: string[];
};
export type ArtworkGroup = {
  spreadsheetId: string; artworkSku: string; groupId: string; batchName: string; membershipDigest: string;
  assignments: GroupAssignment[];
};

export function discoverArtworkGroups(spreadsheetId: string, rows: readonly SupervisedSourceRow[], items: readonly ProductionItem[],
  sourceIdentity: unknown = { spreadsheetId }) {
  const products = new Map<string | null, number>();
  const rowNumbers = new Map<number, number>();
  const groupRows = new Map<string, GroupAssignment[]>();
  const ungrouped: GroupAssignment[] = [];
  const live = new Set<string>();
  const queued = new Map<string, ProductionItem[]>();
  const sourceRows = rows.filter(row => Object.entries(row).some(([key, value]) => key !== 'sourceRow' && value !== null));
  const add = (sku: string, member: GroupAssignment) => {
    const members = groupRows.get(sku) ?? [];
    members.push(member);
    groupRows.set(sku, members);
  };
  for (const row of sourceRows) {
    count(products, row.productSku);
    count(rowNumbers, row.sourceRow);
  }
  for (const item of items) {
    if (item.productSku === null) continue;
    const matches = queued.get(item.productSku) ?? [];
    matches.push(item);
    queued.set(item.productSku, matches);
  }
  for (const row of sourceRows) {
    const digest = mockupifyDigest([sourceIdentity, [row]]);
    const issues: string[] = [];
    if (!validSku(row.productSku)) issues.push('PRODUCT_SKU_MISSING_OR_MALFORMED');
    else if (products.get(row.productSku)! !== 1) issues.push('PRODUCT_SKU_DUPLICATE');
    if (!Number.isSafeInteger(row.sourceRow) || row.sourceRow < 2 || rowNumbers.get(row.sourceRow)! !== 1) issues.push('SOURCE_ROW_CONFLICT');
    if (row.completion !== null) issues.push('SOURCE_COMPLETION_REVIEW');
    if (!row.garment?.trim() || !row.sheetArtworkName?.trim()) issues.push('SOURCE_FIELDS_MISSING');
    const records = row.productSku === null ? [] : queued.get(row.productSku) ?? [];
    const record = records.length === 1 ? records[0] : undefined;
    if (records.length > 1) issues.push('QUEUE_ASSIGNMENT_CONFLICT');
    if (!record || record.artworkSku !== row.artworkSku || record.source?.kind !== 'live' || record.source.digest !== digest ||
        record.source.rowNumbers.length !== 1 || record.source.rowNumbers[0] !== row.sourceRow) issues.push('QUEUE_SOURCE_STALE_OR_MISSING');
    if (record?.state === 'COMPLETED') issues.push('PRODUCT_ALREADY_COMPLETED');
    if (records.some(item => item.bindingId || item.shopifyProductId || item.potentialDuplicate ||
      item.observations.length || item.candidates?.length)) issues.push('SHOPIFY_BINDING_OR_DUPLICATE');
    if (records.some(item => item.dispatches.length)) issues.push('EXISTING_SKU_DISPATCH');
    if (record && (record.state !== 'AWAITING_EXPORT' || record.exportAssessment !== 'NO_MATCH_IN_COMPLETE_SCAN')) {
      issues.push('QUEUE_ASSIGNMENT_NOT_EXPORTABLE');
    }
    const member = { sourceRow: row.sourceRow, productSku: row.productSku, sourceDigest: digest, issues };
    if (validSku(row.artworkSku)) {
      add(row.artworkSku, member);
      live.add(JSON.stringify([row.artworkSku, row.productSku]));
    } else {
      ungrouped.push({ ...member, issues: [...issues, 'ARTWORK_SKU_MISSING_OR_MALFORMED'] });
    }
  }
  for (const item of items) {
    if (validSku(item.artworkSku) && !live.has(JSON.stringify([item.artworkSku, item.productSku]))) {
      add(item.artworkSku, { sourceRow: item.source?.rowNumbers[0] ?? null, productSku: item.productSku,
        sourceDigest: item.source?.digest ?? null, issues: [item.state === 'COMPLETED' ? 'PRODUCT_ALREADY_COMPLETED' : 'HISTORICAL_OR_REMOVED_ASSIGNMENT'] });
    }
  }
  const groups = [...groupRows].sort(([a], [b]) => order(a, b)).map(([artworkSku, assignments]): ArtworkGroup => {
    assignments.sort((a, b) => order(a.productSku ?? '', b.productSku ?? '') ||
      (a.sourceRow ?? 0) - (b.sourceRow ?? 0) || order(a.sourceDigest ?? '', b.sourceDigest ?? '') ||
      order(a.issues.join(','), b.issues.join(',')));
    const groupId = mockupifyDigest(['tees4-artwork-group-v1', spreadsheetId, artworkSku]);
    return { spreadsheetId, artworkSku, groupId, batchName: 'tees4-art-' + groupId.slice(0, 32),
      membershipDigest: mockupifyDigest(assignments.map(({ productSku, sourceRow, sourceDigest }) => [productSku, sourceRow, sourceDigest])),
      assignments };
  });
  return { groups, ungrouped };
}

export type GroupPreparation = {
  productSku: string; sourceDigest: string; phaseCDigest: string; variation: ArtworkVariation;
  artworkSha256: string; artworkReviewDigest: string; originalSha256: string; originalRef: string;
  templateId: number; colors: { id: number; name: string; sizes: string[] }[];
  review: MockupifyReviewInput; providerEvidenceDigest: string;
};
export type GroupDesign = GroupPreparation & { designScope: string; designReference: string };
export type GroupPartition = { exportScope: string; templateId: number; colorIds: number[]; designScopes: string[] };
export type ArtworkGroupPlan = ReturnType<typeof buildArtworkGroupPlan>;

export function buildArtworkGroupPlan(group: ArtworkGroup, preparations: ReadonlyMap<string, GroupPreparation>, issues: ReadonlyMap<string, string[]>,
  reviewedCredit?: string) {
  const designs: GroupDesign[] = [];
  const eligible = group.assignments.filter(member => !member.issues.length && member.productSku &&
    member.sourceDigest === preparations.get(member.productSku)?.sourceDigest);
  const credits = new Set(eligible.map(member => preparations.get(member.productSku!)!.review.designerAttribution));
  const sharedCredit = reviewedCredit ?? (credits.size === 1 ? [...credits][0] : undefined);
  const originals = new Set(eligible.flatMap(member => {
    const prepared = preparations.get(member.productSku!)!;
    return prepared.review.designerAttribution === sharedCredit ? [mockupifyDigest([prepared.originalRef, prepared.originalSha256])] : [];
  }));
  const held = group.assignments.flatMap(member => {
    let reasons = [...member.issues];
    const sku = member.productSku;
    const preparation = sku ? preparations.get(sku) : undefined;
    if (!reasons.length && sku) reasons = issues.get(sku) ?? [];
    if (!reasons.length && (!preparation || preparation.productSku !== sku || preparation.sourceDigest !== member.sourceDigest)) {
      reasons = ['GROUP_MEMBER_REVIEW_REQUIRED'];
    }
    if (!reasons.length && preparation!.review.designerAttribution !== sharedCredit) reasons = ['GROUP_ATTRIBUTION_CONFLICT'];
    if (!reasons.length && originals.size > 1) reasons = ['GROUP_ORIGINAL_PROVENANCE_CONFLICT'];
    if (reasons.length) return [{ ...member, issues: reasons }];
    const review = structuredClone(preparation!);
    const designScope = mockupifyDigest(['tees4-artwork-group-design-v1', group.groupId, sku]);
    designs.push({ ...review, designScope, designReference: 'tees4-art-' + designScope.slice(0, 32) });
    return [];
  });
  const partitions = new Map<string, GroupPartition>();
  for (const design of designs) {
    const colorIds = design.colors.map(color => color.id);
    const exportScope = mockupifyDigest(['tees4-artwork-group-export-v1', group.groupId, design.templateId, design.colors]);
    const partition = partitions.get(exportScope) ?? { exportScope, templateId: design.templateId, colorIds, designScopes: [] };
    partition.designScopes.push(design.designScope);
    partitions.set(exportScope, partition);
  }
  const exportPartitions = [...partitions.values()].sort((a, b) => order(a.exportScope, b.exportScope));
  const exportBlockers = [
    ...(!designs.length ? ['NO_ELIGIBLE_GROUP_MEMBERS'] : []),
    ...(partitions.size > 1 ? ['MOCKUPIFY_BATCH_WIDE_SELECTION_CANNOT_TARGET_PARTITION'] : []),
    ...(designs.length > 1 ? ['MOCKUPIFY_SHARED_OUTPUT_CONTRACT_UNVERIFIED'] : []),
    'GROUP_LIVE_DISPATCH_UNAVAILABLE',
  ];
  const scope = { group, designs, held, exportPartitions };
  const operationPreviews = designs.length && partitions.size === 1 ? {
    createBatch: { scope: group.groupId, method: 'POST', path: '/api/batches/', body: { name: group.batchName } },
    uploads: designs.map(design => ({
      scope: design.designScope, productSku: design.productSku, method: 'POST', path: '/api/designs/',
      fields: { ...design.review.design, batch: null, design_id: design.designReference },
      file: { name: 'review.png', type: 'image/png', sha256: design.artworkSha256 },
    })),
    export: { scope: exportPartitions[0]!.exportScope, method: 'POST', path: '/api/exports/',
      body: { batch: null, colors: exportPartitions[0]!.colorIds },
      expectedProducts: designs.map(design => ({ productSku: design.productSku, designReference: design.designReference,
        designId: null, templateId: design.templateId, shopifyProductGid: null })),
    },
  } : null;
  return { ...scope, planDigest: mockupifyDigest(scope), exportBlockers,
    candidateSharedBatchExportCount: partitions.size <= 1 ? partitions.size : null,
    separateBatchPartitionCount: partitions.size, operationPreviews, executionAuthorized: false as const };
}

export function assertSameGroupPlan(plan: ArtworkGroupPlan, current: ArtworkGroupPlan) {
  const digest = ({ group, designs, held, exportPartitions }: ArtworkGroupPlan) =>
    mockupifyDigest({ group, designs, held, exportPartitions });
  if (digest(plan) !== plan.planDigest || digest(current) !== current.planDigest || plan.planDigest !== current.planDigest) {
    throw new WorkerError('GROUP_PLAN_CHANGED', 'Refresh the exact artwork group membership and all reviewed member evidence.');
  }
}

export function assertGroupExportWindow(plan: ArtworkGroupPlan, now: number, configuredMargin?: number) {
  assertExportWindow(now, configuredMargin);
  for (const design of plan.designs) {
    const safety = design.review.publicationSafety;
    const hold = safety?.hextomHold;
    const margin = exportVerificationMargin(configuredMargin, safety?.minimumMinutes);
    assertExportWindow(now, margin);
    if (!safety || !hasExportVerificationTime(now, safety.startsAt, safety.endsAt, margin) || !hold ||
        !hold.source.trim() || !hold.noPendingWork || !hold.noInFlightWork || !Number.isSafeInteger(hold.verifiedAt) ||
        hold.verifiedAt < safety.startsAt || hold.verifiedAt > now) {
      throw new WorkerError('GROUP_HEXTOM_HOLD_UNVERIFIED', 'Verify the Hextom hold and remaining verification time for every product.');
    }
  }
}
