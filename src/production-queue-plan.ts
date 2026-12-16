import { lstatSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { artworkSnapshotDigest } from './artwork-evidence-storage.js';
import { integer, requiredText } from './config.js';
import { mockupifyDesignPngMaxBytes } from './mockupify-preparation.js';
import { mockupifyDigest } from './mockupify-writer-model.js';
import type { SupervisedSourceRow } from './mockupify-writer-model.js';
import { asWorkerError } from './model.js';
import type { readCurrentArtworkInventory, readLatestArtworkReport, readQueueArtworkReview } from './production-artwork-cli.js';
import { artworkVariations } from './production-artwork-config.js';
import type { ArtworkConfig, ArtworkVariation } from './production-artwork-config.js';
import { pendingProductionItems } from './production-discovery.js';
import type { ProductionItem } from './production-discovery.js';
import { cachedAttributionRows, discoveryIssue, hasNearbyShopifyEvidence, hasRecordedMockupifyOperation, nearbyEvidence, preparationEligibility } from './production-preparation.js';
import { currentDrivePreparation, verifyPreparationArtwork } from './production-preparation-input.js';
import type { PreparationEvidence } from './production-preparation-input.js';
import type { ProductionQueue } from './production-queue.js';
import type { ProductionRegistry } from './production-registry.js';
import { masterInput } from './sheets.js';

type Review = Awaited<ReturnType<typeof readQueueArtworkReview>>;
type ArtworkScan = Awaited<ReturnType<typeof readLatestArtworkReport>>;
type Snapshot = ReturnType<ProductionQueue['snapshot']>;
type Input = {
  snapshot: Snapshot;
  registry: ProductionRegistry | null;
  sources: Map<string, SupervisedSourceRow[]>;
  config: ArtworkConfig | null;
  artworkScan: ArtworkScan | null;
  artworkInventory?: ReturnType<typeof readCurrentArtworkInventory> | null | undefined;
  preparation: Map<string, PreparationEvidence>;
  approved: Parameters<typeof preparationEligibility>[4];
  reviews: Review[];
  stagedIssues?: ReadonlyMap<string, string> | undefined;
  diagnostics: { input: string; code: string }[];
  now: number;
};

function fileSize(path: string) {
  try {
    const info = lstatSync(path, { throwIfNoEntry: false });
    return info?.isFile() ? info.size : null;
  } catch {
    return null;
  }
}

function sourceRow(item: ProductionItem, sources: Input['sources']) {
  const reference = item.source;
  if (!reference) return undefined;
  const rows = sources.get(reference.digest);
  if (!rows || mockupifyDigest([masterInput, rows]) !== reference.digest) return undefined;
  const matches = rows.filter(row => reference.rowNumbers.includes(row.sourceRow) &&
    row.productSku === item.productSku && row.artworkSku === item.artworkSku);
  return matches.length === 1 && reference.rowNumbers.length === 1 ? matches[0] : undefined;
}

function finding(status: string, nextAction: string, blockers: string[] = [], ownerApprovals: string[] = []) {
  return { status, nextAction, blockers, ownerApprovals };
}

const claimStates = new Set(['dispatching', 'uncertain']);

function queueFinding(item: ProductionItem, row: SupervisedSourceRow | undefined, scanIssue: string | null,
  registry: ProductionRegistry | null, existing: ReturnType<typeof nearbyEvidence>) {
  if (item.state === 'COMPLETED') return finding('COMPLETED', item.requiredNextAction);
  if (existing.dispatches.some(dispatch => !dispatch.settled) ||
      existing.journals.some(journal => Object.values(journal.claims).some(claim => claimStates.has(claim.state)))) {
    return finding('RECONCILE_PRODUCTION_CLAIM', 'Reconcile the existing dispatch with its journal and read-only provider evidence.',
      ['UNRESOLVED_PRODUCTION_CLAIM']);
  }
  if (scanIssue) return finding('SHOPIFY_SCAN_REQUIRED', 'Refresh production discovery and verify complete catalog coverage.', [scanIssue]);
  if (!registry) return finding('PRODUCTION_REGISTRY_REQUIRED', 'Connect the existing worker registry before assessing production claims.',
    ['PRODUCTION_REGISTRY_UNVERIFIED']);
  if (item.potentialDuplicate || existing.bindings.length > 1) {
    return finding('SHOPIFY_DUPLICATE_REVIEW', 'Resolve competing Shopify product or binding candidates with independent evidence.',
      ['POTENTIAL_SHOPIFY_DUPLICATE'], ['CONFIRM_EXACT_SHOPIFY_BINDING']);
  }
  if (item.state === 'PRE_HEXTOM' || item.state === 'HEXTOM_PENDING' ||
      item.state === 'POST_HEXTOM_REVIEW' || item.state === 'SKU_RECOVERY_REQUIRED') {
    const newlyClaimed = existing.dispatches.some(dispatch => !item.dispatches.some(saved => saved.id === dispatch.id && saved.kind === dispatch.kind));
    if (newlyClaimed) return finding('RECONCILE_PRODUCTION_CLAIM', 'Reconcile the recorded SKU dispatch and refresh Shopify discovery.',
      ['SKU_DISPATCH_CHANGED']);
    return finding(item.state, item.requiredNextAction, [],
      item.operatorApprovalRequired ? ['OWNER_REVIEW_OF_HEXTOM_OR_SKU_ACTION'] : []);
  }
  if (item.state === 'AWAITING_BINDING') {
    return finding('AWAITING_BINDING', item.requiredNextAction, ['SHOPIFY_BINDING_REQUIRED'], ['CONFIRM_EXACT_SHOPIFY_BINDING']);
  }
  if (item.state === 'MANUAL_REVIEW' || item.state === 'AWAITING_SOURCE' ||
      item.source?.kind !== 'live' || !row || row.completion !== null) {
    return finding(item.state === 'MANUAL_REVIEW' ? item.state : 'AWAITING_SOURCE', item.state === 'AWAITING_EXPORT' ?
      'Resolve the exact current Master Input assignment and refresh production discovery.' : item.requiredNextAction,
      ['SOURCE_OR_QUEUE_REVIEW_REQUIRED']);
  }
  if (existing.dispatches.length || hasRecordedMockupifyOperation(existing.journals)) {
    return finding('RECONCILE_PRODUCTION_CLAIM', 'Review the existing production journal and verify its last completed operation.',
      ['EXISTING_PRODUCTION_OPERATION']);
  }
  if (hasNearbyShopifyEvidence(item, existing) || item.exportAssessment !== 'NO_MATCH_IN_COMPLETE_SCAN') {
    return finding('SHOPIFY_EVIDENCE_REVIEW', 'Verify the existing Shopify evidence before preparing another product.',
      ['SHOPIFY_EXISTING_OR_UNVERIFIED'], ['CONFIRM_EXACT_SHOPIFY_BINDING']);
  }
  if (existing.journals.length || existing.savedDraft) {
    return finding('AWAITING_OWNER_REVIEW', 'Review the existing Mockupify preparation or registration and its exact evidence.',
      ['EXISTING_PHASE_C_REVIEW'], ['REVIEW_EXISTING_MOCKUPIFY_PLAN']);
  }
  return null;
}

function assessArtwork(input: Input, item: ProductionItem, row: SupervisedSourceRow | undefined, snapshotDigest: string) {
  const scan = input.artworkScan?.status === 'complete' ? input.artworkScan : null;
  const isAssignment = (entry: { workId: string; productSku: string; artworkSku: string | null }) =>
    entry.workId === item.id && entry.productSku === item.productSku && entry.artworkSku === item.artworkSku;
  const inventory = input.artworkInventory?.assignments.find(isAssignment);
  const managed = scan?.report?.assignments.find(isAssignment);
  const observation = inventory ?? managed;
  const variation = row?.garment ? input.config ? input.config.garmentVariations.get(row.garment) ?? null :
    observation?.variation ?? null : null;
  const matched = variation && observation?.variation === variation ? observation : null;
  const relevant = new Set([...(matched?.originalCandidates ?? []), ...(matched?.productionCandidates ?? []),
    ...(matched?.ambiguousCandidates ?? [])]);
  const candidates = (inventory ? input.artworkInventory?.candidates : scan?.report?.candidates ?? [])?.filter(candidate =>
    candidate.artworkSku === item.artworkSku && relevant.has(candidate.file.id)) ?? [];
  const production = candidates.filter(candidate => matched?.productionCandidates.includes(candidate.file.id));
  const generated = managed && variation === managed.variation ? scan?.report?.automaticProduction?.results.find(result =>
    result.artworkSku === item.artworkSku && result.variation === variation) : undefined;
  const staged = generated && generated.generated && scan?.reportPath &&
    /^[a-f0-9]{64}\.png$/u.test(generated.generated.stagedPath) ? generated.generated : null;
  const stagedSize = staged && scan?.reportPath ? fileSize(join(dirname(scan.reportPath), staged.stagedPath)) : null;
  const reviews = input.reviews.filter(review => review.productSku === item.productSku && review.artworkSku === item.artworkSku &&
    review.variation === variation);
  const currentReviews = reviews.filter(review => review.checked && item.source?.kind === 'live' &&
    review.checked.currentSourceDigest === item.source.digest);
  const entry = item.productSku ? input.preparation.get(item.productSku) : undefined;
  const art = row && entry?.artworkSku === item.artworkSku && entry.sheetArtworkName === row.sheetArtworkName ? entry.artwork : null;
  const sizeBytes = art ? fileSize(art.preparedPath) : null;
  const evidenceCurrent = !!art && !!entry && currentDrivePreparation(entry, snapshotDigest);
  const selectedReview = evidenceCurrent && art ? currentReviews.find(({ checked, lossyApproval }) => {
    const original = checked!.original;
    const ref = original.revisionId ? 'revision:' + original.revisionId : 'version:' + original.version;
    return checked!.approval.sha256 === art.preparedSha256 && original.sha256 === art.originalSha256 &&
      art.originalRef === `drive:${original.fileId}@${ref}` && lossyApproval?.reportPath === art.lossyReview;
  }) : undefined;
  const currentPin = (candidate: typeof candidates[number]) => candidate.linkVerified && candidate.sha256 &&
    (!input.config || input.config.approvedLinks.some(link => mockupifyDigest(link) === mockupifyDigest(candidate.existingApprovedLink)));
  const approvedOriginal = candidates.find(candidate => matched?.originalCandidates.includes(candidate.file.id) && currentPin(candidate));
  const approvedProduction = production.filter(currentPin);
  const selectedDrive = evidenceCurrent && art && approvedOriginal && approvedProduction.some(candidate => candidate.sha256 === art.preparedSha256) &&
    approvedOriginal.sha256 === art.originalSha256 && art.originalRef === `drive:${approvedOriginal.file.id}@${approvedOriginal.file.revisionId ?
      'revision:' + approvedOriginal.file.revisionId : 'version:' + approvedOriginal.file.version}` &&
    (!entry?.driveArtwork || entry.driveArtwork.manifestPath === scan?.manifestPath && !!managed?.manifestIncluded);
  const recordedApproval = !!selectedDrive || !!selectedReview;
  const approvedDrive = !!approvedOriginal && approvedProduction.length > 0;
  const verifiedSizes = [...currentReviews.map(review => review.sizeBytes),
    ...(approvedDrive ? approvedProduction.map(candidate => candidate.file.size) : [])].filter(size => size !== null);
  const knownSizes = [...production.map(candidate => candidate.file.size), stagedSize, ...reviews.map(review => review.sizeBytes)]
    .filter(size => size !== null);
  const exceeds = (size: number) => size > mockupifyDesignPngMaxBytes;
  const oversized = sizeBytes !== null ? exceeds(sizeBytes) :
    verifiedSizes.length ? verifiedSizes.every(exceeds) : !!knownSizes.length && knownSizes.every(exceeds);
  const originalMissing = !art && !reviews.length && (!input.config || input.config.folders.some(folder => folder.slots.includes('original'))) &&
    !!matched?.issues.includes('MISSING_ORIGINAL_ARTWORK');
  const variationObservable = !input.config || !!variation && input.config.folders.some(folder => folder.slots.includes(variation));
  const variationMissing = variationObservable && sizeBytes === null && !reviews.length && !!matched?.issues.includes('MISSING_PRODUCTION_ARTWORK') &&
    !matched.productionCandidates.length && !matched.ambiguousCandidates?.length && !staged && !generated?.existingFileIds.length;
  const exists = sizeBytes !== null || knownSizes.length > 0 || !!matched?.productionCandidates.length ||
    !!generated?.existingFileIds.length;
  const candidateConflict = !!matched && (matched.state === 'CONFLICTING_REVISION' || matched.state === 'CONFLICTING_ATTRIBUTION' ||
    !!matched.ambiguousCandidates?.length || matched.productionCandidates.length > 1 || matched.originalCandidates.length > 1 ||
    matched.issues.some(issue => issue.startsWith('CONFLICTING_') || issue === 'ARTWORK_OUTPUT_NAME_DUPLICATE') ||
    (inventory && candidates.some(candidate => candidate.issue !== null)));
  const evidence = { variation, inventoried: !!inventory, attribution: matched?.attribution ?? null, discoveryState: matched?.state ?? null, discoveryIssues: matched?.issues ?? [],
    approvalStatus: recordedApproval || approvedDrive || currentReviews.length ? 'current' : exists ? 'not_current' : 'unverified',
    originalMissing, variationMissing,
    mockupifyMaxBytes: mockupifyDesignPngMaxBytes, oversized,
    phaseC: { status: !art ? 'not_connected' : !evidenceCurrent ? 'stale' : sizeBytes === null ? 'file_unavailable' : 'connected',
      preparedSha256: art?.preparedSha256 ?? null, originalSha256: art?.originalSha256 ?? null,
      originalRef: art?.originalRef ?? null, sizeBytes, provenance: entry?.driveArtwork?.provenance ?? null },
    candidates: candidates.map(candidate => ({ fileId: candidate.file.id, name: candidate.file.name,
      slot: candidate.classification.slot, sizeBytes: candidate.file.size, version: candidate.file.version,
      revisionId: candidate.file.revisionId, previousRevision: candidate.previousRevision ?? null, sha256: candidate.sha256,
      verifiedAt: candidate.verifiedAt, inspectionReused: candidate.inspectionReused ?? false, dimensions: candidate.dimensions,
      driveAttributions: candidate.file.attributions, pinnedApproval: candidate.existingApprovedLink,
      linkVerified: candidate.linkVerified, issue: candidate.issue })),
    generated: generated ? { output: generated.generated, original: generated.original, issues: generated.issues } : null,
    reviews: reviews.map(({ checked, ...review }) => ({ ...review, approval: checked?.approval ?? null,
      original: checked?.original ?? null, sourceDigest: checked?.sourceDigest ?? null, currentSourceDigest: checked?.currentSourceDigest ?? null,
      current: currentReviews.some(current => current.reportPath === review.reportPath) })),
  };
  return { evidence, entry, art, selectedReview, recordedApproval, approvedDrive, exists, candidateConflict, evidenceCurrent,
    currentReviews, sizeBytes, issues: matched?.issues ?? [] };
}

async function artworkFinding(input: Input, item: ProductionItem, row: SupervisedSourceRow, artwork: ReturnType<typeof assessArtwork>) {
  const { evidence, entry, art, selectedReview, candidateConflict, currentReviews, evidenceCurrent, exists, recordedApproval, approvedDrive, sizeBytes } = artwork;
  const variation = evidence.variation;
  if (!variation) return finding('GARMENT_MAPPING_REQUIRED', 'Record the exact Master Input garment-to-artwork variation mapping.',
    ['ARTWORK_GARMENT_VARIATION_UNMAPPED'], ['CONFIRM_GARMENT_VARIATION']);
  if (candidateConflict && !(evidence.oversized && currentReviews.length)) return finding('ARTWORK_EVIDENCE_REVIEW', `Resolve the competing or conflicting ${variation} artwork evidence.`,
    ['ARTWORK_EVIDENCE_CONFLICT'], ['CONFIRM_EXACT_ARTWORK_PROVENANCE']);
  if (evidence.oversized) {
    if (currentReviews.some(review => review.sizeBytes !== null && review.sizeBytes <= mockupifyDesignPngMaxBytes)) {
      return finding('ARTWORK_OVERSIZED', 'Explicitly connect a separately approved PNG within the ceiling to Phase C evidence.',
        ['MOCKUPIFY_ARTWORK_TOO_LARGE']);
    }
    return finding('ARTWORK_OVERSIZED', 'Review a separate lossless or explicitly owner-approved lossy PNG from the approved original.',
    ['MOCKUPIFY_ARTWORK_TOO_LARGE'], recordedApproval || approvedDrive || currentReviews.length ? [] : ['APPROVE_EXACT_ARTWORK']);
  }
  if (evidence.originalMissing) return finding('MISSING_ARTWORK', `Locate and independently approve the source artwork for the ${variation} variation.`,
    ['MISSING_ORIGINAL_ARTWORK'], ['APPROVE_ORIGINAL_SOURCE_LINK']);
  if (evidence.variationMissing) {
    const approvals = artwork.issues.includes('MISSING_ORIGINAL_PROVENANCE') ? ['APPROVE_ORIGINAL_SOURCE_LINK'] :
      artwork.issues.includes('ARTWORK_UPSCALE_APPROVAL_REQUIRED') ? ['APPROVE_VARIATION_UPSCALE'] : [];
    return finding('MISSING_ARTWORK', approvals.length ? `Resolve the recorded approval requirement for ${variation} artwork.` :
      `Stage only the required ${variation} PNG using production-artwork-review and submit it for visual review.`,
    ['MISSING_REQUIRED_ARTWORK_VARIATION'], [...approvals, 'APPROVE_EXACT_ARTWORK']);
  }
  if (!currentReviews.length && artwork.issues.includes('MISSING_DESIGNER_ATTRIBUTION')) {
    return finding('ARTWORK_APPROVAL_REQUIRED', 'Record reviewed designer attribution that matches the reviewed Master Input field.',
      ['MISSING_DESIGNER_ATTRIBUTION'], ['APPROVE_DESIGNER_ATTRIBUTION']);
  }
  const missingFolder = artwork.issues.find(issue => issue === 'ARTWORK_VARIATION_FOLDER_REQUIRED' || issue === 'ARTWORK_ORIGINAL_FOLDER_REQUIRED');
  if (!exists && missingFolder) return finding('ARTWORK_DISCOVERY_REQUIRED', 'Configure the reviewed folder for the missing artwork scope and rerun inventory.',
    [missingFolder]);
  if (!exists) return finding('ARTWORK_DISCOVERY_REQUIRED', `Supply a current artwork scan or local review report for the ${variation} variation.`,
    ['ARTWORK_PRESENCE_UNVERIFIED']);
  if (!recordedApproval && !approvedDrive && !currentReviews.length) {
    return finding('ARTWORK_APPROVAL_REQUIRED', `Verify source provenance and record current approval for the exact ${variation} PNG and SHA-256.`,
      ['ARTWORK_APPROVAL_NOT_CURRENT'], ['APPROVE_EXACT_ARTWORK']);
  }
  if (!input.approved.config.mappings.some(mapping => mapping.garment === row.garment)) {
    return finding('GARMENT_MAPPING_REQUIRED', 'Supply an approved Mockupify mapping for the exact garment.',
      ['PREPARATION_GARMENT_UNMAPPED'], ['APPROVE_MOCKUPIFY_TEMPLATE']);
  }
  if (artwork.issues.includes('MISSING_SUPPLIER_COLOR_MAPPING') && !entry?.namedColors && !entry?.supplierColors.length) {
    return finding('GARMENT_MAPPING_REQUIRED', 'Supply reviewed color mappings for the exact Master Input selection.',
      ['PREPARATION_COLOR_EVIDENCE'], ['APPROVE_SUPPLIER_COLORS']);
  }
  if (!art || !recordedApproval || !evidenceCurrent || sizeBytes === null) {
    return finding('PHASE_C_EVIDENCE_REQUIRED', 'Connect the exact approved PNG and pinned source revision to current Phase C evidence.',
      ['PHASE_C_ARTWORK_NOT_CONNECTED']);
  }
  try {
    await verifyPreparationArtwork(art, { review: selectedReview?.lossyApproval, productSku: row.productSku!,
      artworkSku: entry!.artworkSku, sourceDigest: item.source!.digest, attribution: entry!.designerAttribution });
  } catch (error) {
    return finding('PHASE_C_EVIDENCE_REQUIRED', 'Repair the Phase C file references and verify both recorded SHA-256 digests.',
      [asWorkerError(error).code]);
  }
  const ready = preparationEligibility(item, input.snapshot, input.registry!, entry, input.approved, input.now, row, {
    records: input.config?.attributions ?? [], rows: item.artworkSku ? cachedAttributionRows(input.snapshot, input.sources, item.artworkSku) : undefined,
  });
  if (ready.state === 'READY_FOR_PREPARATION') {
    return finding('READY_FOR_PHASE_C', `Run production-prepare ${item.productSku} for a read-only Phase C review packet.`, [],
      ['REVIEW_PHASE_C_PLAN_BEFORE_ANY_DISPATCH']);
  }
  if (ready.state === 'MISSING_GARMENT_MAPPING') {
    return finding('GARMENT_MAPPING_REQUIRED', ready.reason === 'PREPARATION_COLOR_EVIDENCE' ?
      'Supply reviewed color mappings for the exact Master Input selection.' :
      'Supply an approved Mockupify mapping for the exact garment.', [ready.reason], ['APPROVE_TEMPLATE_OR_SUPPLIER_COLORS']);
  }
  return finding('PHASE_C_EVIDENCE_REQUIRED', 'Resolve the Phase C source and artwork evidence before preparing a review packet.', [ready.reason]);
}

async function assessAssignment(input: Input, item: ProductionItem, scanIssue: string | null, snapshotDigest: string) {
  const { sources, registry } = input;
  const row = sourceRow(item, sources);
  const existing = nearbyEvidence(item, registry ?? { bindings: [], exports: [], dispatches: [] });
  const artwork = assessArtwork(input, item, row, snapshotDigest);
  const entry = artwork.entry;
  const staged = entry?.stagedMockup;
  const issue = item.productSku ? input.stagedIssues?.get(item.productSku) : undefined;
  const general = queueFinding(item, row, scanIssue, registry, existing);
  let primary = general;
  if (!primary && row && staged && !artwork.candidateConflict && registry) {
    const readiness = preparationEligibility(item, input.snapshot, registry, entry, input.approved, input.now, row);
    if (readiness.state === 'READY_FOR_PREPARATION') {
      primary = finding('READY_FOR_PHASE_C', `Run production-prepare ${item.productSku} with the existing staging manifests for a read-only review.`,
        [], ['REVIEW_PHASE_C_PLAN_BEFORE_ANY_DISPATCH']);
      Object.assign(artwork.evidence, {
        variation: staged.variation, approvalStatus: 'current', originalMissing: false, variationMissing: false, oversized: false,
        phaseC: { status: 'connected', preparedSha256: staged.preparedSha256, originalSha256: staged.originalSha256,
          originalRef: staged.originalRef, sizeBytes: staged.png.length,
          provenance: { scope: staged.scope, policy: staged.policy, executionAuthorized: false, ...staged.provenance } },
      });
    } else primary = finding('PHASE_C_EVIDENCE_REQUIRED', 'Resolve the current Phase C evidence.', [readiness.reason]);
  }
  if (!primary) {
    primary = await artworkFinding(input, item, row!, artwork);
    if (issue) primary.blockers.push(issue);
  }
  const blockers = primary.status === 'COMPLETED' ? [] :
    [...new Set([...primary.blockers, ...item.issues,
      ...(artwork.evidence.inventoried && !(staged && primary.status === 'READY_FOR_PHASE_C') ? artwork.issues.filter(issue => !artwork.currentReviews.length ||
        !['MISSING_ORIGINAL_ARTWORK', 'MISSING_PRODUCTION_ARTWORK', 'MISSING_ORIGINAL_PROVENANCE', 'MISSING_PRODUCTION_PROVENANCE',
          'MISSING_DESIGNER_ATTRIBUTION', 'ARTWORK_VARIATION_FOLDER_REQUIRED', 'ARTWORK_ORIGINAL_FOLDER_REQUIRED'].includes(issue)) : []),
      ...(artwork.evidence.oversized ? ['MOCKUPIFY_ARTWORK_TOO_LARGE'] : []),
      ...(artwork.evidence.variationMissing ? ['MISSING_REQUIRED_ARTWORK_VARIATION'] : []),
      ...(artwork.evidence.originalMissing ? ['MISSING_ORIGINAL_ARTWORK'] : [])])];
  return { id: item.id, productSku: item.productSku, artworkSku: item.artworkSku, garment: row?.garment ?? null,
    source: item.source, queueState: item.state, ...primary, blockers, artwork: artwork.evidence,
    shopify: { productId: item.shopifyProductId, bindingId: item.bindingId, assessment: item.exportAssessment ?? null,
      potentialDuplicate: item.potentialDuplicate ?? false, candidates: item.candidates ?? [], observations: item.observations,
      variants: item.variants },
    claims: { sku: existing.dispatches, mockupify: existing.journals.map(journal => ({
      correlationId: journal.plan.correlation.correlationId, exportStatus: journal.exportStatus,
      batchId: journal.batchId, designId: journal.designId, exportId: journal.exportId,
      operations: Object.entries(journal.claims).map(([operation, claim]) => ({ operation, state: claim.state })),
    })) },
  };
}

export async function planProductionQueue(input: Input, filters: Record<string, unknown>) {
  const { snapshot, registry, now } = input;
  const productSku = filters.sku === undefined ? undefined : requiredText(filters.sku, 'Exact Product SKU');
  const artworkSku = filters['artwork-sku'] === undefined ? undefined : requiredText(filters['artwork-sku'], 'Exact Artwork SKU');
  const status = filters.status === undefined ? undefined : requiredText(filters.status, 'Planner status');
  const blocker = filters.blocker === undefined ? undefined : requiredText(filters.blocker, 'Blocker code');
  const limit = filters.limit === undefined ? undefined : integer(typeof filters.limit === 'string' && /^\d+$/.test(filters.limit) ?
    Number(filters.limit) : NaN, 'Detail limit', 1, Number.MAX_SAFE_INTEGER);
  const includeDetails = filters.details === true || [productSku, artworkSku, status, blocker, limit].some(value => value !== undefined);
  const items = new Map(snapshot.items.map(item => [item.id, item]));
  for (const item of pendingProductionItems(snapshot.pending)) {
    if (!items.has(item.id)) items.set(item.id, item);
  }
  const scanIssue = discoveryIssue(snapshot, now);
  const snapshotDigest = artworkSnapshotDigest(snapshot);
  const details: Awaited<ReturnType<typeof assessAssignment>>[] = [];
  for (const item of items.values()) details.push(await assessAssignment(input, item, scanIssue, snapshotDigest));
  const counts = (values: string[]) => {
    const result = new Map<string, number>();
    for (const value of values) result.set(value, (result.get(value) ?? 0) + 1);
    return Object.fromEntries([...result].sort(([a], [b]) => a.localeCompare(b)));
  };
  const selected = details.filter(item => (productSku === undefined || productSku === item.productSku) &&
    (artworkSku === undefined || artworkSku === item.artworkSku) && (status === undefined || status === item.status) &&
    (blocker === undefined || item.blockers.includes(blocker)));
  const missing = (variation: ArtworkVariation) => details.filter(item => item.artwork.variation === variation &&
    item.artwork.variationMissing && item.status !== 'COMPLETED').length;
  return {
    schemaVersion: 1, mode: 'read_only', executionAuthorized: false, scan: snapshot.scan, coverage: snapshot.coverage,
    discoveryIssue: scanIssue, registry: registry ? 'read' : 'unverified', artworkScan: input.artworkScan?.status ?? 'not_configured',
    ...(input.artworkInventory !== undefined ? { artworkInventory: input.artworkInventory ?
      { status: 'complete', artworkSku: input.artworkInventory.artworkSku, verifiedAt: input.artworkInventory.verifiedAt } :
      { status: 'unavailable' } } : {}),
    diagnostics: input.diagnostics,
    summary: { total: details.length, assignments: details.filter(item => item.source || item.productSku !== null).length,
      byStatus: counts(details.map(item => item.status)),
      assignmentsWithUnresolvedClaims: details.filter(item => item.claims.sku.some(claim => !claim.settled) ||
        item.claims.mockupify.some(journal => journal.operations.some(operation => claimStates.has(operation.state)))).length,
      byBlocker: counts(details.flatMap(item => item.blockers)),
      missingArtworkByVariation: Object.fromEntries(artworkVariations.map(variation => [variation, missing(variation)])) },
    matchingAssignments: selected.length,
    ...(includeDetails ? { results: selected.slice(0, limit ?? selected.length), truncated: limit !== undefined && selected.length > limit } : {}),
  };
}
