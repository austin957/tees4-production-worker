#requires -Version 5.1
[CmdletBinding()]
param(
    [string]$DatabasePath = $env:TEES4_DATABASE,
    [ValidateRange(0, 1000000)][int]$PreferredRow = 0,
    [switch]$SkipServiceChecks,
    [switch]$RunTests
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$repo = 'https://github.com/austin957/tees4-production-worker.git'
$commit = 'bcd5106b2b0562b01b8bb2be81adbef2c3d8d35c'
$project = Join-Path $env:USERPROFILE 'Tees4-Production-Worker'
$root = Join-Path $env:LOCALAPPDATA ('Tees4-Supervised-Setup/' + [guid]::NewGuid().ToString('N'))
$checkout = Join-Path $root 'Worker'
$snapshot = Join-Path $root 'worker-supervised.sqlite'
$report = Join-Path $root 'read-only-preflight.json'
$helper = Join-Path $checkout 'supervised-setup-local.mjs'

# Deliberately leave these off in the current session as well as in child processes.
Remove-Item Env:TEES4_AUTOMATIC_SKU_POLICY_FILE, Env:TEES4_AUTOMATIC_SKU_HEXTOM_FILE -ErrorAction SilentlyContinue
if (-not $DatabasePath) {
    $defaults = @('Worker', 'Timestamp-Fix-Test') | ForEach-Object {
        Join-Path (Join-Path $project $_) '.tees4/worker.sqlite'
    } | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf }
    if (@($defaults).Count -ne 1) {
        throw 'Use -DatabasePath with the absolute path of the existing SQLite database containing the Electrician journal.'
    }
    $DatabasePath = @($defaults)[0]
}
if (-not [IO.Path]::IsPathRooted($DatabasePath)) {
    if (-not (Test-Path -LiteralPath $DatabasePath -PathType Leaf)) {
        throw 'The relative database path does not exist from this directory. Supply its absolute path with -DatabasePath.'
    }
}
$original = (Get-Item -LiteralPath $DatabasePath).FullName
if (-not (Test-Path -LiteralPath $original -PathType Leaf)) { throw 'The source database must be an existing file.' }

$git = (Get-Command git -CommandType Application | Select-Object -First 1).Source
$node = (Get-Command node -CommandType Application | Select-Object -First 1).Source
$npmName = if ([IO.Path]::DirectorySeparatorChar -eq '\') { 'npm.cmd' } else { 'npm' }
$npm = (Get-Command $npmName -CommandType Application | Select-Object -First 1).Source
$version = & $node --version
if ($LASTEXITCODE -ne 0 -or $version -notmatch '^v24\.') { throw 'Node.js 24 is required.' }

function Invoke-Step {
    param([string]$Command, [string[]]$Arguments, [string]$Label)
    & $Command @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Label failed with exit code $LASTEXITCODE." }
}

function Copy-LockedStream {
    param([IO.Stream]$Source, [string]$Destination)
    $copy = [IO.File]::Open($Destination, 'CreateNew', 'Write', 'None')
    try { $Source.CopyTo($copy) }
    finally { $copy.Dispose() }
}

function Copy-DatabaseForSnapshot {
    param([string]$Source, [string]$Destination)
    # Windows read-sharing excludes writers while both the database and any WAL are copied.
    # SQLite is opened only in the new directory, so it cannot create sidecars in the old one.
    $main = [IO.File]::Open($Source, 'Open', 'Read', 'Read')
    try {
        if (Test-Path -LiteralPath "$Source-journal" -PathType Leaf) {
            throw 'A rollback journal is present. Stop the existing worker cleanly before taking the copy.'
        }
        $wal = if (Test-Path -LiteralPath "$Source-wal" -PathType Leaf) {
            [IO.File]::Open("$Source-wal", 'Open', 'Read', 'Read')
        } else { $null }
        try {
            Copy-LockedStream $main $Destination
            if ($null -ne $wal) { Copy-LockedStream $wal "$Destination-wal" }
        }
        finally { if ($null -ne $wal) { $wal.Dispose() } }
    }
    finally { $main.Dispose() }
}

$adc = $env:GOOGLE_APPLICATION_CREDENTIALS
if (-not $SkipServiceChecks -and $adc -and -not [IO.Path]::IsPathRooted($adc)) {
    $env:GOOGLE_APPLICATION_CREDENTIALS = (Get-Item -LiteralPath $adc).FullName
}

New-Item -ItemType Directory -Path $root | Out-Null
Write-Host "New setup directory: $root"
try {
    $staging = Join-Path $root 'snapshot-input'
    New-Item -ItemType Directory -Path $staging | Out-Null
    $staged = Join-Path $staging 'source.sqlite'
    Copy-DatabaseForSnapshot $original $staged
    Invoke-Step $git @('clone', '--quiet', '--single-branch', '--branch', 'phase-1-production-worker', $repo, $checkout) 'Clone'
    Push-Location -LiteralPath $checkout
    try {
        Invoke-Step $git @('checkout', '--quiet', '--detach', $commit) 'Checkout verified merge'
        $head = & $git rev-parse HEAD
        if ($LASTEXITCODE -ne 0 -or $head -cne $commit) { throw 'The verified merge commit was not checked out.' }
        Invoke-Step $npm @('ci') 'Dependency install'
        if ($RunTests) { Invoke-Step $npm @('run', 'typecheck') 'Typecheck' }
        Invoke-Step $npm @('run', 'build') 'Build'
        if ($RunTests) { Invoke-Step $npm @('test') 'Tests' }

        $helperSource = @'
import { existsSync, writeFileSync } from 'node:fs';
import { backup, DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { batchStages } from './dist/src/batch-stages.js';
import { readMasterInputSupervisedRows } from './dist/src/google-sheets.js';
import { mockupifyCorrelation, readApprovedMockupifyConfig } from './dist/src/mockupify-preparation.js';
import { mockupifyReadOnly } from './dist/src/mockupify-readonly.js';
import { emptyCoverage, scanCatalog } from './dist/src/production-catalog.js';
import { indexProductionSources } from './dist/src/production-matching.js';
import { masterInput } from './dist/src/sheets.js';
import { shopifyExportReadConfig, ShopifyReadonlyClient } from './dist/src/shopify-readonly.js';

const ledgerTables = [
  'jobs', 'effects', 'shopify_products', 'shopify_variants', 'product_bindings', 'product_binding_events',
  'mockupify_exports', 'mockupify_export_preparations', 'mockupify_export_reservations',
  'mockupify_writer_journal', 'mockupify_writer_events', 'mockupify_request_budget', 'mockupify_retry_after',
  'shopify_sku_plans', 'shopify_sku_approvals', 'shopify_sku_dispatches', 'shopify_sku_events',
  'shopify_recovery_approvals', 'shopify_recovery_dispatches', 'shopify_recovery_events',
];
const fail = code => { throw Object.assign(new Error(code), { code }); };
const openReadOnly = path => new DatabaseSync(pathToFileURL(path).href + '?mode=ro', { readOnly: true, timeout: 5000 });
const hasTable = (db, table) => !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table);
const counts = db => Object.fromEntries(ledgerTables.filter(table => hasTable(db, table))
  .map(table => [table, db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n]));
const issue = error => /^[A-Z][A-Z0-9_]+$/.test(error?.code ?? '') ? error.code : 'SETUP_CHECK_FAILED';

function electricianHistory(db) {
  const record = db.prepare('SELECT * FROM mockupify_writer_journal WHERE product_sku = ?').get('7392638536-202');
  if (record?.design_id !== 70279) fail('ELECTRICIAN_JOURNAL_NOT_FOUND');
  const events = db.prepare('SELECT body FROM mockupify_writer_events WHERE correlation_id = ? ORDER BY sequence').all(record.correlation_id);
  return { record, events };
}

async function snapshotDatabase(source, destination) {
  if (existsSync(destination)) fail('SNAPSHOT_ALREADY_EXISTS');
  const original = openReadOnly(source);
  let expected;
  let history;
  try {
    original.exec('BEGIN');
    expected = counts(original);
    if (!hasTable(original, 'mockupify_writer_journal') || !hasTable(original, 'mockupify_writer_events') ||
        !hasTable(original, 'product_bindings')) fail('SOURCE_DB_SCHEMA_UNRECOGNIZED');
    history = electricianHistory(original);
    await backup(original, destination);
  } finally {
    original.close();
  }
  const copy = openReadOnly(destination);
  try {
    const check = copy.prepare('PRAGMA quick_check').all();
    if (check.length !== 1 || check[0].quick_check !== 'ok' || !isDeepStrictEqual(expected, counts(copy)) ||
        !isDeepStrictEqual(history, electricianHistory(copy))) {
      fail('SNAPSHOT_VERIFICATION_FAILED');
    }
    return expected;
  } finally {
    copy.close();
  }
}

function reservations(db) {
  const skus = new Set();
  const rowNumbers = new Set();
  for (const table of ['product_bindings', 'mockupify_export_preparations', 'mockupify_writer_journal',
    'mockupify_export_reservations', 'shopify_products']) {
    if (!hasTable(db, table)) continue;
    for (const entry of db.prepare(`SELECT * FROM ${table}`).iterate()) {
      skus.add(entry.product_sku);
      const body = entry.body ? JSON.parse(entry.body) : null;
      const row = entry.row_number ?? body?.sourceRow ?? body?.plan?.correlation?.sourceRow;
      if (Number.isInteger(row)) rowNumbers.add(row);
    }
  }
  if (hasTable(db, 'jobs')) {
    for (const entry of db.prepare('SELECT body FROM jobs').iterate()) {
      const artwork = JSON.parse(entry.body).artwork;
      if (artwork?.sku) skus.add(artwork.sku);
      for (const garment of artwork?.garments ?? []) {
        skus.add(garment.productSku);
        if (Number.isInteger(garment.sourceRow)) rowNumbers.add(garment.sourceRow);
      }
    }
  }
  return { skus, rowNumbers };
}

const text = value => typeof value === 'string' && value.trim().length > 0;
const validSku = value => text(value) && /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(value);
const normalize = value => value.trim().replace(/\s+/gu, ' ').toLowerCase();
const slug = value => normalize(value).replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/gu, '');

function prelimCandidates(rows, reserved, mockupify, preferred) {
  const counts = new Map();
  for (const row of rows) counts.set(row.productSku, (counts.get(row.productSku) ?? 0) + 1);
  const { config } = readApprovedMockupifyConfig();
  const batches = new Set(mockupify.batches.map(batch => batch.name));
  const references = new Set(mockupify.designs.map(design => design.designReference));
  const designTitles = new Set(mockupify.designs.map(design => normalize(design.title)));
  const colorIdCounts = new Map();
  for (const product of mockupify.catalog) for (const color of product.colors) {
    colorIdCounts.set(color.id, (colorIdCounts.get(color.id) ?? 0) + 1);
  }
  return rows.flatMap(row => {
    if ((preferred && row.sourceRow !== preferred) || row.completion !== null ||
        !validSku(row.productSku) || !validSku(row.artworkSku) || counts.get(row.productSku) !== 1 ||
        reserved.skus.has(row.productSku) || reserved.rowNumbers.has(row.sourceRow) ||
        ![row.sheetArtworkName, row.title, row.description, row.vendor, row.rawColors].every(text)) return [];
    const mapping = config.mappings.find(mapping => mapping.garment === row.garment);
    const templates = mockupify.catalog.filter(product => product.id === mapping?.templateId);
    const [template] = templates;
    if (!mapping || templates.length !== 1 || template.library || template.title !== mapping.templateTitle ||
        template.type !== mapping.templateType) return [];
    const names = row.rawColors.split(',').map(name => name.trim());
    if (new Set(names).size !== names.length || names.some(name => !name)) return [];
    const selections = names.map(name => template.colors.filter(color => color.name === name));
    if (selections.some(matches => matches.length !== 1 || colorIdCounts.get(matches[0].id) !== 1 ||
      !matches[0].sizes.length || new Set(matches[0].sizes).size !== matches[0].sizes.length)) return [];
    const variantCount = selections.reduce((sum, matches) => sum + matches[0].sizes.length, 0);
    if (variantCount > 250) return [];
    const { correlationId, batchName, designReference } = mockupifyCorrelation(masterInput.spreadsheetId, row.productSku);
    if (batches.has(batchName) || references.has(designReference) || designTitles.has(normalize(row.title))) return [];
    return [{ row, templateId: template.id, templateTitle: template.title, colorIds: selections.map(matches => matches[0].id),
      correlationId, variantCount }];
  }).sort((a, b) => a.row.sourceRow - b.row.sourceRow);
}

async function selectCandidate(candidates, shopify, shopId, stage, readRows = readMasterInputSupervisedRows) {
  const coverage = emptyCoverage();
  const match = indexProductionSources(new Map(candidates.map(({ row, templateTitle }) => [
    row.productSku, { rows: [row, { ...row, title: row.title + ' ' + templateTitle }] },
  ])), new Set(candidates.map(({ row }) => row.productSku)));
  const titleCandidates = new Map();
  const skuCandidates = new Map();
  function add(map, key, sku) {
    if (!map.has(key)) map.set(key, new Set());
    map.get(key).add(sku);
  }
  for (const { row } of candidates) {
    add(titleCandidates, slug(row.title), row.productSku);
    for (const sku of [row.productSku, row.artworkSku]) add(skuCandidates, sku, row.productSku);
  }
  const observations = await scanCatalog(shopify, shopId, [], new Set(), coverage, Date.now, product => {
    const detected = new Set(match(product, false).keys());
    const mark = matches => { for (const sku of matches ?? []) detected.add(sku); };
    for (const label of [slug(product.title), slug(product.handle)]) {
      mark(titleCandidates.get(label));
      for (let i = label.indexOf('-'); i >= 0; i = label.indexOf('-', i + 1)) mark(titleCandidates.get(label.slice(0, i)));
    }
    for (const variant of product.variants) {
      const sku = variant.sku;
      if (!sku) continue;
      mark(skuCandidates.get(sku));
      for (let i = sku.indexOf('-'); i >= 0; i = sku.indexOf('-', i + 1)) mark(skuCandidates.get(sku.slice(0, i)));
    }
    return [...detected];
  }, stage);
  if (!coverage.complete) return { status: 'SHOPIFY_SCAN_INCOMPLETE', coverage, candidate: null };
  const existing = new Set([...observations.values()].flatMap(observation => observation.snapshot ?? []));
  const picked = candidates.find(({ row }) => !existing.has(row.productSku));
  if (!picked) return { status: 'NO_UNUSED_CANDIDATE_FOUND', coverage, candidate: null };
  const current = await stage('MASTER_INPUT_FINAL', () => readRows());
  const currentMatches = current.filter(row => row.productSku === picked.row.productSku);
  if (currentMatches.length !== 1 || !isDeepStrictEqual(picked.row, currentMatches[0])) fail('MASTER_INPUT_CHANGED');
  const { sourceRow, productSku, artworkSku, title, garment } = picked.row;
  return { status: 'CANDIDATE_FOR_OWNER_REVIEW', coverage, candidate: {
    sourceRow, productSku, artworkSku, title, garment, templateId: picked.templateId, colorIds: picked.colorIds,
    expectedCatalogVariantCount: picked.variantCount, correlationId: picked.correlationId,
  } };
}

async function preflight(snapshot, preferred) {
  const stage = batchStages(event => console.error(JSON.stringify(event)), name => name.startsWith('SHOPIFY_') &&
    name.endsWith('DETAILS') ? 15 * 60_000 : 120_000);
  async function probe(run) {
    try { return { data: await run(), status: 'PASS' }; }
    catch (error) { return { status: 'FAIL', issue: issue(error) }; }
  }
  const [sheets, mockupify, shopify] = await Promise.all([
    probe(() => stage('MASTER_INPUT_INITIAL', () => readMasterInputSupervisedRows())),
    probe(async () => {
      const client = mockupifyReadOnly();
      const [batches, designs, catalog, exports] = await Promise.all([
        stage('MOCKUPIFY_BATCHES', client.listBatches), stage('MOCKUPIFY_DESIGNS', () => client.listDesigns()),
        stage('MOCKUPIFY_TEMPLATES', client.listProducts), stage('MOCKUPIFY_EXPORTS', client.listExports),
      ]);
      return { batches, designs, catalog, exports };
    }),
    probe(async () => {
      const config = shopifyExportReadConfig(process.env);
      const client = new ShopifyReadonlyClient(config);
      await stage('SHOPIFY_READ_ACCESS', async signal => {
        await client.verifyShop({ signal });
        await client.verifyExportPublicationAccess();
      });
      return { client, shopId: config.shopId };
    }),
  ]);
  const connections = Object.fromEntries(Object.entries({ googleSheets: sheets, mockupify, shopify })
    .map(([key, { data: _private, ...result }]) => [key, result]));
  if (!sheets.data || !mockupify.data || !shopify.data) return { status: 'CONNECTIVITY_BLOCKED', connections, candidate: null };
  const db = openReadOnly(snapshot);
  try {
    const reserved = reservations(db);
    const evidence = mockupify.data;
    const candidates = prelimCandidates(sheets.data, reserved, {
      ...evidence, batches: [...evidence.batches, ...evidence.exports.flatMap(entry => entry.batch ?? [])],
    }, preferred);
    if (!candidates.length) return { status: 'NO_SCREENABLE_ROW_FOUND', connections, candidate: null };
    const selection = await probe(() => selectCandidate(candidates, shopify.data.client, shopify.data.shopId, stage));
    return { ...(selection.data ?? { status: 'CANDIDATE_SCAN_BLOCKED', issue: selection.issue, candidate: null }), connections };
  } finally { db.close(); }
}

const [source, snapshot, report, preferred, skip] = process.argv.slice(2);
let result;
try {
  const snapshotCounts = await snapshotDatabase(source, snapshot);
  const selection = skip === 'skip' ? { status: 'SERVICE_CHECKS_SKIPPED', candidate: null } : await preflight(snapshot, Number(preferred));
  result = { ...selection, snapshotCounts, electricianJournalPreserved: true, automaticSkuEnabled: false, executionAuthorized: false };
} catch (error) {
  result = { status: 'SETUP_BLOCKED', issue: issue(error), automaticSkuEnabled: false, executionAuthorized: false };
}
writeFileSync(report, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
console.log(result.status);
if (!['CANDIDATE_FOR_OWNER_REVIEW', 'SERVICE_CHECKS_SKIPPED'].includes(result.status)) process.exitCode = 1;
'@
        Set-Content -LiteralPath $helper -Value $helperSource -Encoding utf8
        $checkArgument = if ($SkipServiceChecks) { 'skip' } else { 'check' }
        & $node --disable-warning=ExperimentalWarning $helper $staged $snapshot $report "$PreferredRow" $checkArgument
        $checkExit = $LASTEXITCODE
        Write-Host "Report: $report"
        Write-Host "New checkout: $checkout"
        if ($checkExit -ne 0) { throw 'Read-only preparation is blocked. Inspect the report. Keep the original databases in place.' }
        Write-Host "Verified SQLite snapshot: $snapshot"
        Write-Host 'Automatic SKU processing is off. No dispatch or reconciliation command ran.'
    }
    finally { Pop-Location }
}
finally {
    if ($null -eq $adc) { Remove-Item Env:GOOGLE_APPLICATION_CREDENTIALS -ErrorAction SilentlyContinue }
    else { $env:GOOGLE_APPLICATION_CREDENTIALS = $adc }
}
