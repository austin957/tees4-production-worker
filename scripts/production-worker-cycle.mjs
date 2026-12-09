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
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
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
const general = process.argv.includes('--general-admission');
const allowedArgs = new Set(['--execute', '--dry-run', '--phase-c', '--general-admission']);
if (general && phaseC) throw new Error('CYCLE_USAGE');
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

if (!general && !phaseC && requestedLive && (!active || !tickets || !isAbsolute(tickets))) {
  throw new Error('CYCLE_EXECUTION_POLICY_REQUIRED');
}
if (!general && !phaseC && requestedLive && (!process.env.TEES4_PIPELINE_ROLLOUT_FILE ||
    !process.env.TEES4_MOCKUPIFY_EXPORT_MARGIN_MINUTES)) {
  throw new Error('CYCLE_ROLLOUT_OR_WINDOW_CONFIG_REQUIRED');
}

function phaseCArguments() {
  const policy = process.env.TEES4_PHASE_C_POLICY_FILE;
  if (!policy || !isAbsolute(policy) || requestedLive && !active) throw new Error('CYCLE_PHASE_C_POLICY_REQUIRED');
  const args = [workerScript, 'production-mockupify-authorized-cycle', '--policy', policy];
  if (!requestedLive) return args;
  const colors = process.env.TEES4_PHASE_C_COLOR_MAPPINGS;
  const manifests = JSON.parse(process.env.TEES4_PHASE_C_MANIFESTS ?? '[]');
  if (!artworkConfig || !isAbsolute(artworkConfig) || !colors || !isAbsolute(colors) ||
      !Array.isArray(manifests) || !manifests.length || manifests.length > 4 ||
      manifests.some(manifest => typeof manifest !== 'string' || !isAbsolute(manifest)) ||
      Number(process.env.TEES4_MOCKUPIFY_EXPORT_MARGIN_MINUTES) < 60 ||
      !Number.isSafeInteger(Number(process.env.TEES4_MOCKUPIFY_EXPORT_MARGIN_MINUTES))) {
    throw new Error('CYCLE_PHASE_C_EVIDENCE_AND_MARGIN_REQUIRED');
  }
  return [...args, '--execute', '--config', artworkConfig, '--color-mappings', colors,
    ...manifests.flatMap(manifest => ['--manifest', manifest])];
}

function generalArguments() {
  const policy = process.env.TEES4_GENERAL_POLICY_FILE;
  const colors = process.env.TEES4_GENERAL_COLOR_MAPPINGS;
  const observation = process.env.TEES4_GENERAL_OBSERVATION_FILE;
  const margin = Number(process.env.TEES4_MOCKUPIFY_EXPORT_MARGIN_MINUTES);
  if (![policy, colors, artworkConfig].every(path => path && isAbsolute(path))) throw new Error('CYCLE_GENERAL_CONFIGURATION_REQUIRED');
  if (requestedLive && (!active || process.env.TEES4_GENERAL_ADMISSION_ENABLED !== 'true' || !observation ||
      !isAbsolute(observation) || !Number.isSafeInteger(margin) || margin < 60)) throw new Error('CYCLE_GENERAL_ACTIVATION_REQUIRED');
  return [workerScript, 'production-general-cycle', '--policy', policy, '--config', artworkConfig, '--color-mappings', colors,
    ...(requestedLive ? ['--execute', '--observation', observation] : [])];
}

const steps = phaseC ? [phaseCArguments()] : general ? [
  [workerScript, 'production-discover', '--summary'],
  generalArguments(),
] : [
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
  await new Promise((ok, fail) => {
    const child = spawn(process.execPath, [script, ...argv], {
      cwd: root, env: process.env, stdio: 'inherit', windowsHide: true,
    });
    // Phase C owns stage deadlines and durable reconciliation. Let it release
    // its lock cleanly rather than killing a catalog read or journal commit.
    const timeout = phaseC || general ? undefined : setTimeout(() => child.kill(), 10 * 60_000);
    child.once('error', error => { clearTimeout(timeout); fail(error); });
    child.once('exit', (code, signal) => {
      clearTimeout(timeout);
      if (code !== 0 || signal) fail(new Error(`CYCLE_STEP_FAILED:${code ?? signal}`));
      else ok();
    });
  });
}
try {
  for (const step of steps) await run(step);
} catch (error) {
  console.error(JSON.stringify({ state: 'BLOCKED', issue: error.message }));
  process.exitCode = 1;
}
