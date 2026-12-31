import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const script = resolve('scripts/production-worker-cycle.mjs');

function cycle(args: string[], env: Record<string, string> = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: resolve('.'),
    encoding: 'utf8',
    env: {
      ...process.env,
      TEES4_PIPELINE_UNATTENDED_ENABLED: '',
      TEES4_PIPELINE_TICKETS_FILE: '',
      TEES4_PIPELINE_ROLLOUT_FILE: '',
      TEES4_MOCKUPIFY_EXPORT_MARGIN_MINUTES: '',
      ...env,
    },
    timeout: 5_000,
  });
}

test('default cycle only discovers and previews without executing writes', () => {
  const output = cycle(['--dry-run']);
  assert.equal(output.status, 0, output.stderr);
  const lines = output.stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(lines.length, 2);
  assert.equal(lines[0].argv[0], 'production-discover');
  assert.equal(lines[1].argv[0], 'run-eligible');
  assert.equal(lines[1].argv.includes('--execute'), false);
  assert.deepEqual(lines[1].argv.slice(-4), ['--min-row', '12', '--exclude-sku', '9412568726-202']);
});

test('live cycle requires explicit activation and reviewed absolute tickets', () => {
  const denied = cycle(['--dry-run', '--execute']);
  assert.notEqual(denied.status, 0);
  assert.match(denied.stderr, /CYCLE_EXECUTION_POLICY_REQUIRED/);
  const deniedRelative = cycle(['--dry-run', '--execute'], {
    TEES4_PIPELINE_UNATTENDED_ENABLED: 'true', TEES4_PIPELINE_TICKETS_FILE: './tickets.json',
  });
  assert.notEqual(deniedRelative.status, 0);
});

test('live cycle still requires rollout and protected-window configuration', () => {
  const denied = cycle(['--dry-run', '--execute'], {
    TEES4_PIPELINE_UNATTENDED_ENABLED: 'true',
    TEES4_PIPELINE_TICKETS_FILE: resolve('not-a-live-ticket-file.json'),
  });
  assert.notEqual(denied.status, 0);
  assert.match(denied.stderr, /CYCLE_ROLLOUT_OR_WINDOW_CONFIG_REQUIRED/);
});

test('requested live mode is explicit and never implicit from environment', () => {
  const output = cycle(['--dry-run'], {
    TEES4_PIPELINE_UNATTENDED_ENABLED: 'true',
    TEES4_PIPELINE_TICKETS_FILE: resolve('not-a-live-ticket-file.json'),
    TEES4_PIPELINE_ROLLOUT_FILE: resolve('not-a-live-policy.json'),
    TEES4_MOCKUPIFY_EXPORT_MARGIN_MINUTES: '60',
  });
  assert.equal(output.status, 0, output.stderr);
  assert.equal(output.stdout.includes('--execute'), false);
});

test('opt-in artwork inventory runs after discovery before queue review', () => {
  const output = cycle(['--dry-run'], {
    TEES4_PIPELINE_ARTWORK_INVENTORY_ENABLED: 'true',
    TEES4_PRODUCTION_ARTWORK_CONFIG: resolve('test-artwork-config.json'),
    TEES4_PRODUCTION_ARTWORK_OUTPUT: resolve('test-inventory-directory'),
    TEES4_CYCLE_ARTWORK_SKU: '5232723433',
  });
  assert.equal(output.status, 0, output.stderr);
  const steps = output.stdout.trim().split('\n').map(line => JSON.parse(line).argv);
  assert.equal(steps.length, 3);
  assert.equal(steps[0][0], 'production-discover');
  assert.equal(steps[1][0], 'production-artwork-inventory');
  assert.equal(steps[1].includes('5232723433'), true);
  assert.equal(steps[2][0], 'run-eligible');
  assert.equal(steps[2].includes('--execute'), false);
});

test('artwork inventory cannot run without configured absolute paths', () => {
  const output = cycle(['--dry-run'], { TEES4_PIPELINE_ARTWORK_INVENTORY_ENABLED: 'true' });
  assert.notEqual(output.status, 0);
  assert.match(output.stderr, /CYCLE_ARTWORK_CONFIGURATION_REQUIRED/);
});

test('scheduler cannot accidentally include the first five test data rows', () => {
  const rejected = cycle(['--dry-run'], { TEES4_CYCLE_FIRST_PRODUCTION_ROW: '2' });
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /CYCLE_FIRST_PRODUCTION_ROW_INVALID/);
  const accepted = cycle(['--dry-run'], { TEES4_CYCLE_FIRST_PRODUCTION_ROW: '12' });
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.match(accepted.stdout, /"12"/);
});

test('Phase C scheduling is an explicit separate route and still requires activation and evidence', () => {
  const env = { TEES4_PHASE_C_POLICY_FILE: resolve('policy.json'),
    TEES4_PHASE_C_COLOR_MAPPINGS: resolve('colors.json'),
    TEES4_PHASE_C_MANIFESTS: JSON.stringify([resolve('artwork-staging.json')]),
    TEES4_PRODUCTION_ARTWORK_CONFIG: resolve('artwork-config.json'), TEES4_MOCKUPIFY_EXPORT_MARGIN_MINUTES: '60' };
  const denied = cycle(['--phase-c', '--execute', '--dry-run'], env);
  assert.notEqual(denied.status, 0);
  assert.match(denied.stderr, /CYCLE_PHASE_C_POLICY_REQUIRED/);
  const preview = cycle(['--phase-c', '--dry-run'], { ...env, TEES4_PIPELINE_UNATTENDED_ENABLED: 'true' });
  assert.equal(preview.status, 0, preview.stderr);
  assert.deepEqual(JSON.parse(preview.stdout).argv, ['production-mockupify-authorized-cycle', '--policy', env.TEES4_PHASE_C_POLICY_FILE]);
  const liveArgs = cycle(['--phase-c', '--execute', '--dry-run'], { ...env, TEES4_PIPELINE_UNATTENDED_ENABLED: 'true' });
  assert.equal(liveArgs.status, 0, liveArgs.stderr);
  assert.match(liveArgs.stdout, /production-mockupify-authorized-cycle.*--execute.*--manifest/);
});

test('general Phase C scheduling uses standing admission without per-row manifests', () => {
  const env = { TEES4_PHASE_C_POLICY_FILE: resolve('standing-policy.json'),
    TEES4_PHASE_C_COLOR_MAPPINGS: resolve('colors.json'),
    TEES4_PRODUCTION_ARTWORK_CONFIG: resolve('artwork-config.json'), TEES4_MOCKUPIFY_EXPORT_MARGIN_MINUTES: '60',
    TEES4_PHASE_C_GENERAL_ADMISSION: 'true', TEES4_PIPELINE_UNATTENDED_ENABLED: 'true' };
  const preview = cycle(['--phase-c', '--dry-run'], env);
  assert.equal(preview.status, 0, preview.stderr);
  assert.deepEqual(JSON.parse(preview.stdout).argv, ['production-mockupify-authorized-cycle', '--policy',
    env.TEES4_PHASE_C_POLICY_FILE, '--admit', '--config', env.TEES4_PRODUCTION_ARTWORK_CONFIG,
    '--color-mappings', env.TEES4_PHASE_C_COLOR_MAPPINGS]);
  const execute = cycle(['--phase-c', '--execute', '--dry-run'], env);
  assert.equal(execute.status, 0, execute.stderr);
  assert.match(execute.stdout, /--admit.*--execute/);
  assert.doesNotMatch(execute.stdout, /--manifest/);
});

test('an exact standing candidate is passed to the non-executing worker with its evidence config', () => {
  const env = { TEES4_PHASE_C_POLICY_FILE: resolve('standing-policy.json'), TEES4_PHASE_C_GENERAL_ADMISSION: 'true',
    TEES4_PHASE_C_CANDIDATE: '123-320', TEES4_PHASE_C_COLOR_MAPPINGS: resolve('colors.json'),
    TEES4_PRODUCTION_ARTWORK_CONFIG: resolve('artwork-config.json') };
  const preview = cycle(['--phase-c', '--dry-run'], env);
  assert.equal(preview.status, 0, preview.stderr);
  assert.deepEqual(JSON.parse(preview.stdout).argv, ['production-mockupify-authorized-cycle', '--policy',
    env.TEES4_PHASE_C_POLICY_FILE, '--admit', '--candidate', '123-320', '--config',
    env.TEES4_PRODUCTION_ARTWORK_CONFIG, '--color-mappings', env.TEES4_PHASE_C_COLOR_MAPPINGS]);
});

test('the scheduled launcher passes completion-only only for one exact live candidate and export ID', () => {
  const env = { TEES4_PHASE_C_POLICY_FILE: resolve('standing-policy.json'), TEES4_PHASE_C_GENERAL_ADMISSION: 'true',
    TEES4_PHASE_C_CANDIDATE: '123-320', TEES4_PHASE_C_COLOR_MAPPINGS: resolve('colors.json'),
    TEES4_PRODUCTION_ARTWORK_CONFIG: resolve('artwork-config.json'), TEES4_MOCKUPIFY_EXPORT_MARGIN_MINUTES: '60',
    TEES4_PIPELINE_UNATTENDED_ENABLED: 'true', TEES4_PHASE_C_COMPLETION_ONLY_EXPORT: '3' };
  const args = ['--phase-c', '--execute', '--dry-run'];
  const preview = cycle(args, env);
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /"--candidate","123-320","--completion-only-export","3"/);
  for (const invalid of [{ TEES4_PHASE_C_CANDIDATE: '' }, { TEES4_PHASE_C_COMPLETION_ONLY_EXPORT: '0' }]) {
    assert.match(cycle(args, { ...env, ...invalid }).stderr, /CYCLE_PHASE_C_COMPLETION_EXPORT_INVALID/);
  }
  assert.match(cycle(['--dry-run'], env).stderr, /CYCLE_PHASE_C_COMPLETION_EXPORT_INVALID/);
});

test('the scheduled entry point spawns no worker during protected hours', () => {
  for (const time of ['2026-03-08T21:15:00Z', '2026-11-02T03:59:59Z']) {
    const clock = 'data:text/javascript,' + encodeURIComponent('Date.now = () => ' + Date.parse(time));
    const output = spawnSync(process.execPath, ['--import', clock, script, '--phase-c'], {
      cwd: resolve('.'), encoding: 'utf8', timeout: 5000,
      env: { ...process.env, TEES4_PHASE_C_POLICY_FILE: resolve('nonexistent-policy.json'),
        TEES4_PHASE_C_GENERAL_ADMISSION: 'false', TEES4_PHASE_C_CANDIDATE: '' },
    });
    assert.equal(output.status, 0, output.stderr);
    assert.partialDeepStrictEqual(JSON.parse(output.stdout), { issue: 'PRODUCTION_WINDOW', workerStarted: false });
  }
});

test('phase C records normal, application, and abrupt child exits outside the native output stream', () => {
  const directory = mkdtempSync(join(tmpdir(), 'tees4 cycle '));
  try {
    for (const mode of ['normal', 'failure', 'abrupt']) {
      const prefix = join(directory, mode);
      const preload = 'data:text/javascript,' + encodeURIComponent(`
        import { writeSync } from 'node:fs';
        import { basename } from 'node:path';
        Date.now = () => Date.parse('2026-12-15T04:01:00Z');
        if (basename(process.argv[1] ?? '') === 'cli.js') {
          const mode = ${JSON.stringify(mode)};
          if (mode === 'abrupt') {
            if (process.platform === 'win32') process.exit(0xc000013a);
            process.kill(process.pid, 'SIGKILL');
          } else {
            const code = mode === 'normal' ? 0 : 1;
            writeSync(2, JSON.stringify({ event: 'worker_process', state: 'exit', code }) + '\\n');
            if (code === 0) writeSync(1, '{"outcome":"fixture"}\\n');
            process.exit(code);
          }
        }
      `);
      const run = cycle(['--phase-c'], {
        NODE_OPTIONS: '--import=' + preload, TEES4_CYCLE_LOG_PREFIX: prefix,
        TEES4_PHASE_C_POLICY_FILE: resolve('fixture-policy.json'),
        TEES4_PHASE_C_GENERAL_ADMISSION: 'false', TEES4_PHASE_C_CANDIDATE: '',
      });
      assert.ifError(run.error);
      assert.equal(run.status, mode === 'normal' ? 0 : 1, run.stderr);
      assert.equal(run.stdout, '');
      assert.equal(run.stderr, '');
      const trace = readFileSync(prefix + '.trace.jsonl', 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const terminal = trace.find(event => event.event === 'CYCLE_CHILD_EXIT');
      assert.equal(terminal.pid, trace.find(event => event.event === 'CYCLE_CHILD_STARTED').pid);
      assert.equal(trace.at(-1).event, 'CYCLE_SUPERVISOR_EXIT');
      if (mode === 'abrupt') {
        assert.doesNotMatch(readFileSync(prefix + '.stderr.log', 'utf8'), /worker_process/);
        if (process.platform === 'win32') assert.equal(terminal.windowsExitHex, '0xc000013a');
        else assert.equal(terminal.signal, 'SIGKILL');
      } else {
        assert.equal(terminal.code, mode === 'normal' ? 0 : 1);
        assert.match(readFileSync(prefix + '.stderr.log', 'utf8'), /worker_process/);
      }
      if (mode === 'normal') assert.deepEqual(JSON.parse(readFileSync(prefix + '.stdout.json', 'utf8')), { outcome: 'fixture' });
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('live Phase C supervisor reaches an isolated child during former protected hours', () => {
  const directory = mkdtempSync(join(tmpdir(), 'worker-hours-'));
  try {
    const prefix = join(directory, 'fixture');
    const preload = 'data:text/javascript,' + encodeURIComponent(`
      import { basename } from 'node:path';
      import { writeSync } from 'node:fs';
      Date.now = () => Date.parse('2026-12-31T02:55:00Z');
      if (basename(process.argv[1] ?? '') === 'cli.js') {
        writeSync(1, JSON.stringify({ scheduled: process.env.TEES4_SCHEDULED_PRODUCT_CYCLE }));
        process.exit(0);
      }`);
    const run = cycle(['--phase-c','--execute'], {
      NODE_OPTIONS: '--import=' + preload, TEES4_CYCLE_LOG_PREFIX: prefix,
      TEES4_PHASE_C_POLICY_FILE: resolve('fixture-policy.json'), TEES4_PHASE_C_GENERAL_ADMISSION:'true',
      TEES4_PIPELINE_UNATTENDED_ENABLED:'true', TEES4_MOCKUPIFY_EXPORT_MARGIN_MINUTES:'60',
      TEES4_PHASE_C_COLOR_MAPPINGS:resolve('fixture-colors.json'), TEES4_PRODUCTION_ARTWORK_CONFIG:resolve('fixture-config.json')
    });
    assert.equal(run.status,0,run.stderr);
    assert.deepEqual(JSON.parse(readFileSync(prefix + '.stdout.json','utf8')), {scheduled:'true'});
  } finally {rmSync(directory,{recursive:true,force:true});}
});
