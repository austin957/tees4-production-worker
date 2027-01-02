import {spawnSync} from 'node:child_process';
import {copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {digest, validatePlan} from './tees4-autopilot.mjs';

const image = 'node:24-bookworm@sha256:94e2ee3f505eff24c7ce2b866a6df9285f9652c42c9beefd1070ec3effc13e1f';
function assert(ok, message) {
  if (!ok) throw new Error(message);
}
function command(bin, args, options = {}) {
  const result = spawnSync(bin, args, {timeout: 360_000, maxBuffer: 16 * 1024 * 1024, ...options});
  assert(result.status !== null, 'Subprocess did not finish safely: ' + bin);
  return result;
}
function success(bin, args, options) {
  const result = command(bin, args, options);
  assert(result.status === 0, 'Command did not pass: ' + bin);
  return result.stdout;
}
function materialize(directory, edits, original) {
  for (const edit of edits) {
    const file = join(directory, edit.path);
    assert(lstatSync(dirname(file)).isDirectory(), 'Edit parent is not a physical directory.');
    const before = original.get(edit.path);
    if (before === undefined) {
      writeFileSync(file, edit.text, {flag: 'wx'});
    } else {
      assert(lstatSync(file).isFile() && readFileSync(file, 'utf8') === before, 'Source file changed.');
      assert(edit.text !== before, 'No-op edit.');
      writeFileSync(file, edit.text);
    }
  }
}
function container(directory, dependencies, args, network) {
  const flags = ['run', '--rm', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges',
    '--pids-limit=256', '--memory=3g', '--cpus=2', '--tmpfs=/tmp:rw,nosuid,nodev',
    '--user', process.getuid() + ':' + process.getgid(), '--workdir=/work',
    '--env=HOME=/tmp', '--env=CI=true', '--mount', 'type=bind,src=' + directory + ',dst=/work'];
  if (!network) flags.push('--network=none');
  if (dependencies) flags.push('--mount', 'type=bind,src=' + dependencies + ',dst=/work/node_modules,readonly');
  return command('docker', [...flags, image, ...args], {encoding: 'utf8'});
}
function testPaths(edits) {
  return edits.filter(e => e.path.startsWith('test/')).map(e =>
    e.path.endsWith('.ts') ? 'dist/' + e.path.replace(/\.ts$/, '.js') : e.path);
}

try {
  assert(process.platform === 'linux', 'Repair validation requires the hosted Linux sandbox.');
  const base = resolve(process.argv[2]);
  const evidence = JSON.parse(readFileSync('bridge/evidence.json'));
  const plan = validatePlan(JSON.parse(readFileSync('bridge/plan.json')), evidence);
  assert(evidence.eligible && plan.edits.length && /^[0-9a-f]{40}$/.test(evidence.head), 'Unbound proposal.');
  assert(success('git', ['rev-parse', 'HEAD'], {cwd: base, encoding: 'utf8'}).trim() === evidence.head, 'Checkout drift.');
  const index = success('git', ['ls-files', '--stage'], {cwd: base, encoding: 'utf8'});
  assert(!/^(?:120000|160000) /m.test(index), 'Unexpected link or submodule.');
  assert(!success('git', ['status', '--porcelain'], {cwd: base, encoding: 'utf8'}), 'Checkout is not clean.');

  const root = mkdtempSync(join(tmpdir(), 'tees4-repair-'));
  const original = new Map(evidence.context.map(entry => [entry.path, entry.text]));
  const source = success('git', ['archive', evidence.head], {cwd: base});
  const deps = join(root, 'dependencies');
  mkdirSync(deps);
  const lock = JSON.parse(readFileSync(join(base, 'package-lock.json')));
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (path) assert(/^https:\/\/registry\.npmjs\.org\/[^?#]+\.tgz$/.test(entry.resolved) &&
      /^sha512-[A-Za-z0-9+/=]+$/.test(entry.integrity), 'Unapproved dependency source.');
  }
  for (const file of ['package.json', 'package-lock.json']) copyFileSync(join(base, file), join(deps, file));
  assert(container(deps, null, ['npm', 'ci', '--ignore-scripts', '--no-audit', '--no-fund',
    '--registry=https://registry.npmjs.org'], true).status === 0, 'Dependency materialization failed.');
  const nodeModules = join(deps, 'node_modules');
  mkdirSync(nodeModules, {recursive: true});
  function work(name, edits) {
    const folder = join(root, name);
    mkdirSync(folder);
    success('tar', ['-xf', '-'], {cwd: folder, input: source});
    mkdirSync(join(folder, 'node_modules'));
    materialize(folder, edits, original);
    return folder;
  }

  const regressionOnly = plan.edits.filter(e => e.path.startsWith('test/'));
  const tests = testPaths(plan.edits);
  const baseline = work('baseline', regressionOnly);
  const baselineBuild = container(baseline, nodeModules, ['npm', 'run', 'build'], false);
  if (baselineBuild.status === 0) {
    const result = container(baseline, nodeModules, ['node', '--test', '--test-reporter=tap', ...tests], false);
    assert(result.status === 1 && /^# fail [1-9]/m.test(result.stdout), 'Regression did not fail against the original code.');
  } else {
    assert(baselineBuild.status === 2 && /error TS[0-9]+:/.test(baselineBuild.stdout), 'Baseline failed for an unproven reason (exit ' + baselineBuild.status + ').');
  }
  // A separate writable tree leaves the baseline and the trusted checkout outside the validator container.
  const candidate = work('candidate', plan.edits);
  for (const args of [['npm', 'run', 'typecheck'], ['npm', 'test'], ['npm', 'run', 'build'], ['node', '--test', ...tests]]) {
    assert(container(candidate, nodeModules, args, false).status === 0, 'Isolated validation failed: ' + args.join(' '));
  }

  // Form the published patch from the checked plan, never from files touched by the candidate container.
  materialize(base, plan.edits, original);
  const paths = plan.edits.map(e => e.path);
  success('git', ['add', '--', ...paths], {cwd: base});
  const patch = success('git', ['diff', '--cached', '--no-ext-diff', '--no-textconv', '--', ...paths],
    {cwd: base, encoding: 'utf8'});
  assert(patch.length > 0 && patch.length <= 80_000 && !/^(?:Binary files|GIT binary patch)/m.test(patch), 'Invalid patch.');
  const receipt = {head: evidence.head, id: evidence.id, attempt: evidence.attempt,
    patchSha256: digest(patch), tests, typecheck: 'passed', test: 'passed', build: 'passed',
    baseline: baselineBuild.status === 0 ? 'focused regression failed' : 'TypeScript compile failed'};
  mkdirSync('verified');
  writeFileSync('verified/proposed.patch', patch, {flag: 'wx'});
  writeFileSync('verified/root-cause.json', JSON.stringify({rootCause: plan.rootCause}) + '\n', {flag: 'wx'});
  writeFileSync('verified/receipt.json', JSON.stringify(receipt) + '\n', {flag: 'wx'});
  console.log('Regression demonstrated against the baseline. Isolated tests, typecheck and build passed.');
} catch (error) {
  console.error(error instanceof Error && /^(?:Isolated validation failed|Command did not pass|Regression did not fail|Baseline failed)/.test(error.message)
    ? error.message : 'AutoPilot validation stopped safely.');
  process.exitCode = 1;
}
