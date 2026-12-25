#!/usr/bin/env node
/**
 * Single bounded automation cycle. Schedule this entry point with Windows Task
 * Scheduler; never schedule a fresh export command directly. An existing SQLite
 * production lock and the writer's durable claims still arbitrate concurrent runs.
 *
 * Default mode only discovers and previews. Live dispatch requires both an
 * explicit local activation flag and a reviewed tickets file and is further
 * constrained by production-pipeline.mjs rollout and operation approvals.
 */
import { spawn } from 'node:child_process';
import { appendFileSync, closeSync, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unattendedDeferredUntil } from '../dist/src/production-schedule.js';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
// Keep a separate crash-resistant trace: PowerShell may stop consuming redirected
// stderr when a native program exits abnormally. Do not record arguments or secrets.
const diagnosticDir = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Tees4-Production-Worker', 'logs') : null;
const logPrefix = process.env.TEES4_CYCLE_LOG_PREFIX;
const diagnosticFile = logPrefix ? logPrefix + '.trace.jsonl' : diagnosticDir ? join(diagnosticDir, 'cycle-child-' + new Date().toISOString().slice(0, 10) + '.log') : null;
function cycleDiagnostic(event, fields = {}) {
  if (!diagnosticFile) return;
  try {
    if (!logPrefix) mkdirSync(diagnosticDir, { recursive: true });
    appendFileSync(diagnosticFile, JSON.stringify({ at: new Date().toISOString(), supervisorPid: process.pid, event, ...fields }) + '\n');
  } catch {
    // Diagnostics must not change production admissions or child process lifetime.
  }
}
function wrapperError(issue) {
  const line = JSON.stringify({ state: 'BLOCKED', issue }) + '\n';
  if (logPrefix) appendFileSync(logPrefix + '.stderr.log', line);
  else process.stderr.write(line);
}

cycleDiagnostic('CYCLE_SUPERVISOR_STARTED');
process.once('exit', code => cycleDiagnostic('CYCLE_SUPERVISOR_EXIT', { code }));
process.on('uncaughtExceptionMonitor', (_error, origin) => cycleDiagnostic('CYCLE_SUPERVISOR_EXCEPTION', { origin }));
const workerScript = resolve(root, 'dist/src/cli.js');
const pipelineScript = resolve(root, 'scripts/production-pipeline.mjs');
const limitValue = process.env.TEES4_CYCLE_ROW_LIMIT ?? '5';
const limit = Number(limitValue);
// Rows 2-11 were used for testing; Row 15 is the previously exported pilot.
// Keep these selections out of unattended cycles, regardless of provider state.
const minRowValue = process.env.TEES4_CYCLE_FIRST_PRODUCTION_ROW ?? '12';
const minRow = Number(minRowValue);
if (!Number.isSafeInteger(minRow) || minRow < 12) throw new Error('CYCLE_FIRST_PRODUCTION_ROW_INVALID');
const excludedSku = '9412568726-202';
if (!Number.isSafeInteger(limit) || limit < 1 || limit > 25) {
  throw new Error('CYCLE_ROW_LIMIT_INVALID');
}
const requestedLive = process.argv.includes('--execute');
const phaseC = process.argv.includes('--phase-c');
const completionExport = process.env.TEES4_PHASE_C_COMPLETION_ONLY_EXPORT;
if (completionExport !== undefined && !phaseC) throw new Error('CYCLE_PHASE_C_COMPLETION_EXPORT_INVALID');
const allowedArgs = new Set(['--execute', '--dry-run', '--phase-c']);
if (process.argv.slice(2).some(arg => !allowedArgs.has(arg))) throw new Error('CYCLE_USAGE');
const dryRun = process.argv.includes('--dry-run');
const active = process.env.TEES4_PIPELINE_UNATTENDED_ENABLED === 'true';
const tickets = process.env.TEES4_PIPELINE_TICKETS_FILE;
const inventoryEnabled = process.env.TEES4_PIPELINE_ARTWORK_INVENTORY_ENABLED === 'true';
const artworkConfig = process.env.TEES4_PRODUCTION_ARTWORK_CONFIG;
const artworkOutput = process.env.TEES4_PRODUCTION_ARTWORK_OUTPUT;
const artworkSku = process.env.TEES4_CYCLE_ARTWORK_SKU;
if (inventoryEnabled && (!artworkConfig || !isAbsolute(artworkConfig) || !artworkOutput || !isAbsolute(artworkOutput))) {
  throw new Error('CYCLE_ARTWORK_CONFIGURATION_REQUIRED');
}
if (artworkSku && !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(artworkSku)) {
  throw new Error('CYCLE_ARTWORK_SKU_INVALID');
}

if (!phaseC && requestedLive && (!active || !tickets || !isAbsolute(tickets))) {
  throw new Error('CYCLE_EXECUTION_POLICY_REQUIRED');
}
if (!phaseC && requestedLive && (!process.env.TEES4_PIPELINE_ROLLOUT_FILE ||
    !process.env.TEES4_MOCKUPIFY_EXPORT_MARGIN_MINUTES)) {
  throw new Error('CYCLE_ROLLOUT_OR_WINDOW_CONFIG_REQUIRED');
}

function phaseCArguments() {
  const policy = process.env.TEES4_PHASE_C_POLICY_FILE;
  if (!policy || !isAbsolute(policy) || requestedLive && !active) throw new Error('CYCLE_PHASE_C_POLICY_REQUIRED');
  const admit = process.env.TEES4_PHASE_C_GENERAL_ADMISSION === 'true';
  const candidate = process.env.TEES4_PHASE_C_CANDIDATE;
  if (candidate && (!admit || !/^[A-Za-z0-9_-]+$/u.test(candidate))) throw new Error('CYCLE_PHASE_C_CANDIDATE_INVALID');
  if (completionExport !== undefined && (!candidate || !requestedLive || !/^[1-9]\d*$/u.test(completionExport))) {
    throw new Error('CYCLE_PHASE_C_COMPLETION_EXPORT_INVALID');
  }
  const args = [workerScript, 'production-mockupify-authorized-cycle', '--policy', policy, ...(admit ? ['--admit'] : []),
    ...(candidate ? ['--candidate', candidate] : []), ...(completionExport ? ['--completion-only-export', completionExport] : [])];
  if (requestedLive && process.env.TEES4_SHARED_ARTWORK_EXPORT === 'true' &&
      (!admit || candidate || completionExport || process.env.TEES4_SPREADSHEET_FIRST_QUEUE !== 'true' ||
       process.env.TEES4_PHASE_C_BOUNDED_PROGRESSION !== 'true' ||
       process.env.TEES4_MASTER_INPUT_COMPLETION_WRITE_ENABLED !== 'true' ||
       !isAbsolute(process.env.TEES4_SHARED_ARTWORK_GRANT ?? '') ||
       !/^[a-f0-9]{64}$/.test(process.env.TEES4_SHARED_ARTWORK_GRANT_SHA256 ?? ''))) {
    throw new Error('CYCLE_GROUP_AUTHORIZATION_REQUIRED');
  }
  const colors = process.env.TEES4_PHASE_C_COLOR_MAPPINGS;
  if (!requestedLive) return admit && artworkConfig && colors ? [...args, '--config', artworkConfig, '--color-mappings', colors] : args;
  const manifests = JSON.parse(process.env.TEES4_PHASE_C_MANIFESTS ?? '[]');
  if (!artworkConfig || !isAbsolute(artworkConfig) || !colors || !isAbsolute(colors) ||
      !Array.isArray(manifests) || (admit ? manifests.length !== 0 : manifests.length < 1 || manifests.length > 4) ||
      manifests.some(manifest => typeof manifest !== 'string' || !isAbsolute(manifest)) ||
      Number(process.env.TEES4_MOCKUPIFY_EXPORT_MARGIN_MINUTES) < 60 ||
      !Number.isSafeInteger(Number(process.env.TEES4_MOCKUPIFY_EXPORT_MARGIN_MINUTES))) {
    throw new Error('CYCLE_PHASE_C_EVIDENCE_AND_MARGIN_REQUIRED');
  }
  return [...args, '--execute', '--config', artworkConfig, '--color-mappings', colors,
    ...manifests.flatMap(manifest => ['--manifest', manifest])];
}

const steps = phaseC ? [phaseCArguments()] : [
  [workerScript, 'production-discover', '--summary'],
  ...(inventoryEnabled ? [[workerScript, 'production-artwork-inventory', '--config', artworkConfig, '--output', artworkOutput,
    ...(artworkSku ? ['--artwork-sku', artworkSku] : [])]] : []),
  [pipelineScript, 'run-eligible', '--limit', String(limit), '--min-row', String(minRow), '--exclude-sku', excludedSku,
    ...(tickets ? ['--tickets', tickets] : []), ...(requestedLive ? ['--execute'] : [])],
];

async function run(args) {
  const [script, ...argv] = args;
  if (dryRun) {
    process.stdout.write(JSON.stringify({ mode: 'preview', script, argv }) + '\n');
    return;
  }
  const retryAt = unattendedDeferredUntil(Date.now());
  if (retryAt !== undefined) {
    const deferred = { state: 'deferred', issue: 'PRODUCTION_WINDOW', retryAt, workerStarted: false };
    if (logPrefix) appendFileSync(logPrefix + '.stdout.json', JSON.stringify(deferred) + '\n');
    else process.stdout.write(JSON.stringify(deferred) + '\n');
    return false;
  }
  await new Promise((ok, fail) => {
    const began = Date.now();
    const files = [];
    let child;
    try {
      if (logPrefix) {
        files.push(openSync(logPrefix + '.stdout.json', 'a', 0o600));
        files.push(openSync(logPrefix + '.stderr.log', 'a', 0o600));
      }
      child = spawn(process.execPath, [script, ...argv], {
        cwd: root, env: { ...process.env, TEES4_SCHEDULED_PRODUCT_CYCLE: 'true' },
        stdio: logPrefix ? ['ignore', ...files] : 'inherit', windowsHide: true,
      });
    } finally {
      for (const fd of files) closeSync(fd);
    }
    cycleDiagnostic('CYCLE_CHILD_STARTED', { phaseC, live: requestedLive, pid: child.pid ?? null });
    // Phase C owns stage deadlines and durable reconciliation. Let it release
    // its lock cleanly rather than killing a catalog read or journal commit.
    const timeout = phaseC ? undefined : setTimeout(() => child.kill(), 10 * 60_000);
    child.once('error', error => {
      clearTimeout(timeout);
      cycleDiagnostic('CYCLE_CHILD_SPAWN_ERROR', { code: error.code ?? null, name: error.name, elapsedMs: Date.now() - began });
      fail(error);
    });
    child.once('exit', (code, signal) => {
      clearTimeout(timeout);
      const windowsExitHex = process.platform === 'win32' && code !== null ? '0x' + (code >>> 0).toString(16).padStart(8, '0') : null;
      cycleDiagnostic('CYCLE_CHILD_EXIT', { pid: child.pid, code, signal, windowsExitHex, elapsedMs: Date.now() - began });
      if (code !== 0 || signal) fail(new Error(`CYCLE_STEP_FAILED:${code ?? signal}`));
      else ok();
    });
  });
}
try {
  for (const step of steps) if (await run(step) === false) break;
} catch (error) {
  cycleDiagnostic('CYCLE_WRAPPER_FAILED', { name: error?.name ?? null, code: error?.code ?? null });
  wrapperError(error.message?.startsWith('CYCLE_STEP_FAILED:') ? error.message : 'CYCLE_SUPERVISOR_ERROR');
  process.exitCode = 1;
}
