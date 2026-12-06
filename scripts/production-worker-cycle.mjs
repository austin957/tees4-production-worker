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
const allowedArgs = new Set(['--execute', '--dry-run']);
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

if (requestedLive && (!active || !tickets || !isAbsolute(tickets))) {
  throw new Error('CYCLE_EXECUTION_POLICY_REQUIRED');
}
if (requestedLive && (!process.env.TEES4_PIPELINE_ROLLOUT_FILE ||
    !process.env.TEES4_MOCKUPIFY_EXPORT_MARGIN_MINUTES)) {
  throw new Error('CYCLE_ROLLOUT_OR_WINDOW_CONFIG_REQUIRED');
}

const steps = [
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
    const timeout = setTimeout(() => child.kill(), 10 * 60_000);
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
