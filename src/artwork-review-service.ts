import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { resolveMasterInputArtworkCredit } from './master-input-artwork-credit.js';
import { sameVisualSource, visualPinFromDecision } from './artwork-upload-journal.js';
import type { ArtworkUploadJournal, VisualAction, VisualDecision } from './artwork-upload-journal.js';
import { inspectArtworkPngResolution } from './artwork-png.js';
import type { googleDriveArtwork } from './google-drive-artwork.js';
import type { MasterInputArtworkRow } from './google-sheets.js';
import { WorkerError } from './model.js';
import { assertSheetReference, artworkSourceQuality, locateArtworkOriginal } from './production-artwork-intake.js';
import type { SourceInspection } from './production-artwork-intake.js';
import { readStableArtwork } from './production-artwork.js';
import type { ApprovedArtworkLink, ArtworkConfig, ArtworkVariation } from './production-artwork-config.js';
import { productionWidths } from './production-artwork-resize.js';
import { parseArtworkSourceNotes } from './production-artwork-source.js';
import { mockupifyDigest } from './mockupify-writer-model.js';
import { starsRow15 } from './stars-supervised.js';

type Drive = ReturnType<typeof googleDriveArtwork>;
type Assignment = { artworkSku: string; variation: ArtworkVariation; rowNumber: number; productSku: string; title: string | null; effectiveDpi: number | null };
type Work = { id: string; source: SourceInspection | null; skus: string[]; assignments: Assignment[];
  issues: string[]; candidates: { fileId: string; filename: string }[]; pending: boolean };
type Selection = { id: string; snapshot: string };
type RefreshTimings = { sheetsMs: number; sqliteMs: number; attributionMs: number; buildMs: number };
const fail = (code: string, message: string): never => { throw new WorkerError(code, message); };
const sourceKey = (folder: string, sku: string, source: SourceInspection | null) => mockupifyDigest(
  source?.sha256 ? [folder, source.fileId, source.version, source.revisionId, source.sha256] : [folder, sku]);

function syntheticSource(pin: ApprovedArtworkLink): SourceInspection {
  return { fileId: pin.fileId, version: pin.version, revisionId: pin.revisionId, sha256: pin.sha256, filename: '',
    mimeType: 'image/png', createdTime: null, reasons: [], image: null, issue: null };
}

export function artworkReviewService(options: { journal: ArtworkUploadJournal; config: () => ArtworkConfig; folderId: string;
  readRows: () => Promise<MasterInputArtworkRow[]>; drive: Drive; operator: string; clock?: () => number; refreshMs?: number }) {
  const { journal, readRows, drive, folderId, operator } = options;
  const clock = options.clock ?? Date.now;

  function readConfig() {
    const config = options.config();
    if (config.automaticProduction?.sourceFolderId !== folderId || config.automaticProduction.standingSourceApproval) {
      fail('ARTWORK_REVIEW_SCOPE', 'Use the original artwork scope with standing approval disabled.');
    }
    return config;
  }

  function groups(config: ArtworkConfig, rows: MasterInputArtworkRow[], timings?: RefreshTimings, provisional = false) {
    const sqliteStarted = performance.now();
    const queue = journal.sourceReviews(null, 10000, true).filter(item => item.folderId === folderId);
    const decisions = journal.visualDecisions(folderId);
    if (timings) timings.sqliteMs = performance.now() - sqliteStarted;
    const latestByGroup = new Map<string, (typeof decisions)[number]>();
    const visualPins = new Map<string, ApprovedArtworkLink | undefined>();
    const upscaleGrants = decisions.filter(decision => decision.action === 'upscale');
    const rowByNumber = new Map(rows.map(row => [row.sourceRow, row]));
    for (const decision of decisions) {
      if (!latestByGroup.has(decision.groupId)) latestByGroup.set(decision.groupId, decision);
      if (decision.action === 'approve') for (const sku of decision.skus) {
        if (!visualPins.has(sku)) visualPins.set(sku, visualPinFromDecision(folderId, sku, decision));
      }
    }
    const credits = new Map<string, { sku: string; credit: string | null; status: 'verified' | 'conflict' | 'missing' | 'unchecked' }>();
    const work = new Map<string, Work>();
    function group(sku: string, source: SourceInspection | null) {
      const id = sourceKey(folderId, sku, source);
      const current = work.get(id) ?? { id, source, skus: [], assignments: [], issues: [], candidates: [], pending: false };
      if (!current.skus.includes(sku)) current.skus.push(sku);
      work.set(id, current);
      return current;
    }
    for (const entry of queue) {
      const active = entry.resolvedAt == null;
      const current = group(entry.artworkSku, entry.source);
      current.pending ||= active;
      if (active) current.issues.push(entry.issue, ...entry.findings);
      current.candidates.push(...entry.candidates);
      for (const assignment of entry.assignments) {
        const row = rowByNumber.get(assignment.rowNumber);
        current.assignments.push({ ...assignment, artworkSku: entry.artworkSku, variation: entry.variation,
          title: row?.productSku === assignment.productSku ? row.title : null, effectiveDpi: entry.effectiveDpi });
      }
    }
    const manual = config.approvedLinks.filter(pin => pin.folderId === folderId && pin.slot === 'original');
    for (const pin of manual) group(pin.artworkSku, syntheticSource(pin));
    for (const receipt of decisions) for (const sku of receipt.skus) group(sku, receipt.source);

    return [...work.values()].map(entry => {
      const skus = entry.skus.sort();
      const attributions = skus.map(sku => {
        const existing = credits.get(sku);
        if (existing) return existing;
        if (provisional) return { sku, credit: null, status: 'unchecked' as const };
        const started = performance.now();
        const credit = resolveMasterInputArtworkCredit(sku, rows, config.attributions);
        if (timings) timings.attributionMs += performance.now() - started;
        const info = { sku, credit: credit.attribution?.value ?? null, status: credit.status };
        credits.set(sku, info);
        return info;
      });
      const pins = skus.map(sku => manual.find(pin => pin.artworkSku === sku) ?? visualPins.get(sku));
      const approved = pins.every(pin => pin && sameVisualSource(pin, entry.source));
      const latest = latestByGroup.get(entry.id);
      const upscales = entry.assignments.flatMap(({ artworkSku, variation }) => {
        const pin = pins[skus.indexOf(artworkSku)];
        if (!pin || !sameVisualSource(pin, entry.source) || !entry.source?.image ||
            entry.source.image.width >= productionWidths[variation] || pin.upscaleApproval?.variations.includes(variation) ||
            upscaleGrants.some(grant => sameVisualSource(pin, grant.source) &&
              grant.variations.some(item => item.artworkSku === artworkSku && item.variation === variation))) return [];
        return [{ artworkSku, variation }];
      }).filter((entry, index, all) => all.findIndex(item => isDeepStrictEqual(item, entry)) === index);
      const attributionIssues = ['ARTWORK_ATTRIBUTION_APPROVAL_REQUIRED', 'ARTWORK_ATTRIBUTION_MISMATCH'];
      const issues = provisional ? [...new Set(entry.issues)] : [...new Set([...entry.issues.filter(issue => !attributionIssues.includes(issue)),
        ...attributions.flatMap(({ status }) => status === 'verified' ? [] :
          [status === 'conflict' ? attributionIssues[1]! : attributionIssues[0]!])])];
      const status = approved ? 'approved' : latest?.action === 'reject' || latest?.action === 'correction' ? 'errors' :
        issues.includes('ARTWORK_ORIGINAL_NOT_FOUND') ? 'missing' :
        entry.source?.image && !entry.source.issue &&
          issues.every(issue => ['ARTWORK_SOURCE_APPROVAL_REQUIRED', 'ARTWORK_SOURCE_CHANGED_SINCE_DISCOVERY',
            'ARTWORK_UPSCALE_APPROVAL_REQUIRED', 'ARTWORK_APPROVED_REVISION_MISMATCH'].includes(issue)) ? 'pending' : 'errors';
      const snapshot = mockupifyDigest([entry.source, skus, entry.assignments, attributions, issues, entry.candidates, upscales, latest?.id ?? null]);
      return { ...entry, issues, skus, status, attributions, latest, upscales, snapshot,
        candidates: [...new Map(entry.candidates.map(candidate => [candidate.fileId, candidate])).values()] };
    }).filter(entry => entry.pending || entry.status === 'approved' || entry.latest);
  }

  type Dashboard = { schema: 1; entries: ReturnType<typeof groups>; refreshedAt: number | null; refreshTimings: RefreshTimings | null };
  let dashboard: Dashboard | undefined;
  let lastRows: MasterInputArtworkRow[] | undefined;
  let dataVersion: number | undefined;
  let refreshing: Promise<void> | undefined;
  let lastAttempt = -Infinity;
  let refreshError: string | null = null;
  let generation = 0;
  const refreshMs = options.refreshMs ?? 30_000;

  function displaySnapshot() {
    const version = journal.dashboardDataVersion();
    if (!dashboard) {
      const saved = journal.readDashboardSnapshot(folderId);
      if (saved) {
        try { dashboard = JSON.parse(saved) as Dashboard; }
        catch { dashboard = undefined; }
      }
      if (dashboard?.schema !== 1 || !Array.isArray(dashboard.entries)) {
        dashboard = { schema: 1, entries: groups(readConfig(), [], undefined, true), refreshedAt: null, refreshTimings: null };
      }
    } else if (dataVersion !== version && lastRows) {
      dashboard = { ...dashboard, entries: groups(readConfig(), lastRows) };
    }
    dataVersion = version;
    return dashboard;
  }

  function publish(rows: MasterInputArtworkRow[], sheetsMs: number) {
    const started = performance.now();
    const refreshTimings = { sheetsMs, sqliteMs: 0, attributionMs: 0, buildMs: 0 };
    const version = journal.dashboardDataVersion();
    const entries = groups(readConfig(), rows, refreshTimings);
    refreshTimings.buildMs = performance.now() - started;
    lastRows = rows;
    dashboard = { schema: 1, entries, refreshedAt: clock(), refreshTimings };
    dataVersion = version;
    try { journal.writeDashboardSnapshot(folderId, JSON.stringify(dashboard)); }
    catch {
      // A cache write is optional. Never turn a committed review into a failed action.
    }
  }

  function refresh(force: boolean) {
    if (refreshing || (!force && clock() - lastAttempt < refreshMs)) return;
    lastAttempt = clock();
    refreshError = null;
    const previousGeneration = generation;
    const started = performance.now();
    refreshing = Promise.resolve().then(readRows).then(rows => {
      if (generation === previousGeneration) publish(rows, performance.now() - started);
    }).catch(error => {
      if (generation !== previousGeneration) return;
      refreshError = error instanceof WorkerError ? error.message : 'Check the Sheets connection and try again.';
    }).finally(() => { refreshing = undefined; });
  }

  const select = (entries: ReturnType<typeof groups>, selection: Selection) => entries.find(entry => entry.id === selection.id &&
    entry.snapshot === selection.snapshot) ?? fail('ARTWORK_REVIEW_STALE', 'This review changed. Refresh it and reopen the original.');

  async function original(entry: ReturnType<typeof groups>[number], files: Awaited<ReturnType<Drive['list']>>) {
    const source = entry.source;
    const file = files.find(file => file.id === source?.fileId);
    if (!file || !source?.sha256 || !source.version || !source.revisionId || file.mimeType !== 'image/png' ||
        file.version !== source.version || file.revisionId !== source.revisionId || (source.filename && file.name !== source.filename)) {
      return fail('ARTWORK_REVIEW_SOURCE_CHANGED', 'The original no longer matches the queued Drive revision. Refresh discovery.');
    }
    const bytes = await readStableArtwork(drive, folderId, file);
    if (createHash('sha256').update(bytes).digest('hex') !== source.sha256) {
      fail('ARTWORK_REVIEW_SOURCE_CHANGED', 'The original checksum changed. Refresh discovery.');
    }
    const image = inspectArtworkPngResolution(bytes);
    if (file.reportedDimensions && (file.reportedDimensions.width !== image.width || file.reportedDimensions.height !== image.height)) {
      fail('ARTWORK_DIMENSION_CONFLICT', 'The PNG dimensions differ from Drive metadata.');
    }
    return { file, bytes, source: { ...source, filename: file.name, image, issue: null } };
  }

  return {
    queue(forceRefresh = false) {
      const { entries, refreshedAt, refreshTimings } = displaySnapshot();
      refresh(forceRefresh);
      return { entries, refreshedAt, refreshTimings, state: refreshing ? 'refreshing' : refreshError ? 'error' : 'ready', refreshError };
    },
    async preview(selection: Selection) {
      const entry = select(displaySnapshot().entries, selection);
      return original(entry, await drive.list(folderId));
    },
    async decide(selections: Selection[], action: VisualAction, note: string, variation?: ArtworkVariation) {
      const started = performance.now();
      const rows = await readRows();
      let sheetsMs = performance.now() - started;
      const config = readConfig();
      const current = groups(config, rows);
      const approvedAction = action === 'approve' || action === 'upscale';
      const files = approvedAction ? await drive.list(folderId) : [];
      const decisions: VisualDecision[] = [];
      for (const selection of selections) {
        const entry = select(current, selection);
        const receipt = { groupId: entry.id, folderId, skus: entry.skus, action, note, approver: operator,
          at: clock(), source: entry.source, variations: [] as VisualDecision['variations'] };
        if (entry.status === 'approved' && action !== 'upscale') fail('ARTWORK_REVIEW_APPROVED', 'This original is already approved.');
        if (approvedAction) {
          const verified = await original(entry, files);
          const eligible = new Set<string>();
          for (const sku of entry.skus) {
            const pins = config.approvedLinks.filter(pin => pin.artworkSku === sku && pin.slot === 'original');
            if (pins.length > 1 || pins.some(pin => pin.folderId !== folderId || !sameVisualSource(pin, verified.source))) {
              fail('ARTWORK_REVIEW_EXISTING_PIN', 'Reconcile the existing manual approval before changing this source.');
            }
            const siblings = rows.filter(row => row.artworkSku === sku);
            const location = locateArtworkOriginal(sku, siblings, files);
            if (location.issue || location.file?.id !== verified.file.id) {
              fail(location.issue ?? 'ARTWORK_REVIEW_SOURCE_CHANGED', 'Reconcile the original against the live sheet.');
            }
            assertSheetReference(siblings, verified.file);
            if (entry.skus.length > 1 && !siblings.some(row => parseArtworkSourceNotes(row.notes).ids.includes(verified.file.id))) {
              fail('ARTWORK_REVIEW_SHARED_REFERENCE', 'Record the exact Drive ID for every Artwork SKU sharing this original.');
            }
            const assignments = entry.assignments.filter(assignment => assignment.artworkSku === sku);
            const active = assignments.flatMap(assignment => rows.filter(row => row.sourceRow === assignment.rowNumber &&
              row.productSku === assignment.productSku && row.artworkSku === sku && row.sourceRow >= 12 &&
              row.sourceRow !== starsRow15.row && row.productSku !== starsRow15.productSku && row.completion === null &&
              row.sheetArtworkName?.trim() && config.garmentVariations.get(row.garment ?? '') === assignment.variation &&
              rows.filter(other => other.productSku === row.productSku).length === 1));
            if (!assignments.length || active.length !== assignments.length) fail('ARTWORK_REVIEW_ASSIGNMENT_CHANGED', 'Refresh discovery for the changed product rows.');
            const attribution = resolveMasterInputArtworkCredit(sku, rows, config.attributions, verified.file.attributions);
            if (attribution.status !== 'verified') fail('ARTWORK_REVIEW_ATTRIBUTION', 'The reviewed designer must agree with the live sheet and Drive.');
            eligible.add(attribution.attribution!.value);
          }
          if (eligible.size !== 1) fail('ARTWORK_REVIEW_ATTRIBUTION', 'All Artwork SKUs sharing the original must have the same reviewed designer.');
          receipt.source = verified.source;
          if (action === 'upscale') {
            if (entry.status !== 'approved' || !variation || !artworkSourceQuality(verified.source, variation).needsUpscale) {
              fail('ARTWORK_REVIEW_UPSCALE_SCOPE', 'Approve the original first, then select a size that needs enlargement.');
            }
            receipt.variations = entry.upscales.filter(item => item.variation === variation);
            if (!receipt.variations.length) fail('ARTWORK_REVIEW_UPSCALE_SCOPE', 'No eligible assignments require this enlargement.');
          }
        }
        decisions.push(receipt);
      }
      if (approvedAction) {
        const recheck = performance.now();
        if (!isDeepStrictEqual(rows, await readRows())) {
          fail('ARTWORK_REVIEW_ASSIGNMENT_CHANGED', 'The sheet changed during verification. Refresh and try again.');
        }
        sheetsMs += performance.now() - recheck;
      }
      journal.recordVisualDecisions(decisions, () => {
        const latest = groups(readConfig(), rows);
        for (const selection of selections) select(latest, selection);
      });
      generation++;
      lastAttempt = clock();
      refreshError = null;
      try { publish(rows, sheetsMs); }
      catch {
        dashboard = undefined;
        lastAttempt = -Infinity;
      }
    },
  };
}
