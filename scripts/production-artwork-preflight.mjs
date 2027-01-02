// Local evidence only. Never instantiate a writable Store, renderer or provider.
import { DatabaseSync } from 'node:sqlite';
import { dirname, join, resolve } from 'node:path';
import { lstatSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { latestArtworkUploadHandoffs } from '../dist/src/production-artwork-handoff.js';
import { assertProductionMockupPreview } from '../dist/src/production-mockupify-upload-policy.js';
import { mockupifyDigest } from '../dist/src/mockupify-writer-model.js';
import { readArtworkConfig } from '../dist/src/production-artwork-config.js';
import { eligiblePipelineRow } from '../dist/src/production-pipeline.js';
import { quarantine6240 } from '../dist/src/quarantine-6240.mjs';
import { masterInput } from '../dist/src/sheets.js';

export function inspectPrepared(plan, receipt, read) {
  const asset = plan.productionRow?.mockupAsset;
  const pin = receipt?.sourcePin;
  if (!asset || !pin || pin.sha256 !== receipt.sourceSha256 || !/^[0-9a-f]{64}$/.test(asset.mockupSha256) ||
      plan.correlation.artworkSku !== receipt.artworkSku || asset.variation !== receipt.variation ||
      plan.artwork.originalRef !== 'drive:' + pin.fileId + '@revision:' + pin.revisionId ||
      asset.originalVersion !== pin.version || plan.artwork.originalSha256 !== receipt.sourceSha256 ||
      asset.driveFileId !== receipt.driveFileId || asset.productionSha256 !== receipt.outputSha256) return false;
  assertProductionMockupPreview(plan, read(asset.mockupSha256));
  return true;
}

function snapshot(path, work) {
  const stamp = () => {
    const info = lstatSync(path);
    if (!info.isFile() || ['-wal', '-journal'].some(ext => lstatSync(path + ext, { throwIfNoEntry: false })?.size)) {
      throw Error('Require an idle local database with no outstanding journal.');
    }
    return [info.ino, info.size, info.mtimeMs, info.ctimeMs].join('/');
  };
  const before = stamp();
  const url = pathToFileURL(path);
  url.search = 'mode=ro&immutable=1';
  const db = new DatabaseSync(url, { readOnly: true });
  try {
    const result = work(db);
    if (stamp() !== before) throw Error('Local evidence changed.');
    return result;
  } finally { db.close(); }
}

export function artworkPreflight({ database, queueDatabase, artworkJournal, artworkConfig }) {
  const config = readArtworkConfig(artworkConfig);
  const scope = config.automaticProduction;
  if (!scope?.standingSourceApproval) throw Error('Standing source configuration required.');
  const approval = mockupifyDigest(scope.standingSourceApproval);
  const receipts = snapshot(artworkJournal, db => {
    const latest = latestArtworkUploadHandoffs(db.prepare('SELECT recorded_at, report FROM artwork_runs ORDER BY recorded_at,id').all(), true);
    const pins = db.prepare('SELECT pin FROM artwork_standing_source_approvals WHERE folder_id=? AND artwork_sku=? AND authorization=?');
    return latest.filter(r => {
      const matches = pins.all(scope.sourceFolderId, r.artworkSku, approval);
      if (!r.sourcePin || matches.length !== 1) return false;
      const pin = JSON.parse(matches[0].pin);
      return pin.artworkSku === r.artworkSku && pin.folderId === scope.sourceFolderId && pin.slot === 'original' &&
        ['fileId','version','revisionId','sha256'].every(k => pin[k] === r.sourcePin[k]);
    });
  });
  const receiptFor = row => receipts.find(r => r.artworkSku === row.artworkSku &&
    r.variation === config.garmentVariations.get(row.garment));
  const journals = snapshot(database, db => db.prepare('SELECT body FROM mockupify_writer_journal').all().map(x => JSON.parse(x.body)));
  const registered = new Set(journals.map(j => j.plan.correlation.productSku));
  const prepared = [];
  for (const j of journals) {
    const sku = j.plan.correlation.productSku;
    if (sku === quarantine6240.sku || j.claims.start_export || j.exportId !== null || j.trackedCompletion) continue;
    let matches = false;
    try {
      matches = inspectPrepared(j.plan, receiptFor(j.plan.source), hash => {
        const file = join(dirname(database), hash + '-mockupify.png');
        const stat = lstatSync(file);
        if (!stat.isFile() || stat.size > 1_500_000) throw Error('Invalid preview file');
        return readFileSync(file);
      });
    } catch { /* missing or changed local evidence requires review */ }
    prepared.push({ sku, localPreviewMatches: matches });
  }
  const candidates = snapshot(queueDatabase, db => {
    const source = db.prepare('SELECT rows FROM production_source_evidence WHERE digest=? AND product_sku=?');
    return db.prepare('SELECT body FROM production_queue').all().flatMap(({ body }) => {
      const item = JSON.parse(body);
      if (!eligiblePipelineRow(item) || registered.has(item.productSku) || item.productSku === quarantine6240.sku) return [];
      const record = source.get(item.source.digest, item.productSku);
      const rows = record && JSON.parse(record.rows);
      if (rows?.length !== 1 || mockupifyDigest([masterInput, rows]) !== item.source.digest ||
          rows[0].productSku !== item.productSku || rows[0].artworkSku !== item.artworkSku || rows[0].completion !== null) return [];
      return [{ row: rows[0].sourceRow, sku: item.productSku, pinnedReceipt: !!receiptFor(rows[0]) }];
    });
  });
  const pinned = candidates.filter(row => row.pinnedReceipt).sort((a, b) => a.row - b.row);
  return { executionAuthorized: false, prepared, sourceMatched: candidates.length, pinnedReceipts: pinned.length,
    missingStandingEvidence: candidates.length - pinned.length, firstByRow: pinned.slice(0, 5) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const config = JSON.parse(readFileSync(resolve(process.argv[2]), 'utf8').replace(/^\uFEFF/, ''));
    console.log(JSON.stringify(artworkPreflight(config)));
  } catch {
    console.error('Artwork preflight unavailable. Check the build, configuration and idle database evidence.');
    process.exitCode = 1;
  }
}
