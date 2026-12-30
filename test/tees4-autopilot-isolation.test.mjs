import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {digest, projectLog} from '../scripts/tees4-autopilot.mjs';
import {runSyntheticBaseline} from './fixtures/autopilot-synthetic-detection.mjs';

test('hosted bridge detects and verifies the interactive Codex synthetic correction without API credentials', () => {
  const folder = mkdtempSync(join(tmpdir(), 'tees4-autopilot-hosted-'));
  try {
    const repo = join(folder, 'repository');
    const bridge = join(folder, 'bridge');
    mkdirSync(join(repo, 'src'), {recursive: true});
    mkdirSync(join(repo, 'test'));
    mkdirSync(bridge);
    const source = 'export const canReserve = (available: number, needed: number) => available > needed;\n';
    writeFileSync(join(repo, 'src/capacity.ts'), source);
    writeFileSync(join(repo, 'test/detection.test.mjs'), 'import test from "node:test";\n' +
      'import assert from "node:assert/strict";\nimport {canReserve} from "../src/capacity.ts";\n' +
      'test("exact remaining capacity is sufficient",()=>assert.equal(canReserve(1,1),true));\n');
    writeFileSync(join(repo, 'package.json'), JSON.stringify({name: 'fixture', version: '1.0.0', type: 'module',
      scripts: {typecheck: 'node --check src/capacity.ts', build: 'node --check src/capacity.ts', test: 'node --test test/*.test.mjs'}}));
    writeFileSync(join(repo, 'package-lock.json'), JSON.stringify({name: 'fixture', version: '1.0.0',
      lockfileVersion: 3, packages: {'': {name: 'fixture', version: '1.0.0'}}}));
    const git = (...args) => execFileSync('git', args, {cwd: repo, encoding: 'utf8'});
    git('init', '-q');
    git('-c', 'core.autocrlf=false', 'add', '.');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Synthetic baseline');
    const head = git('rev-parse', 'HEAD').trim();
    const detected = runSyntheticBaseline(repo);
    assert.equal(detected.error, undefined);
    assert.equal(detected.signal, null);
    assert.equal(detected.status, 1);
    assert.match(detected.stdout, /^# tests 1$/m);
    assert.match(detected.stdout, /^# pass 0$/m);
    assert.match(detected.stdout, /^# fail 1$/m);
    assert.match(detected.stdout, /^# skipped 0$/m);
    const diagnostic = projectLog(detected.stdout);
    assert.ok(diagnostic.excerpts.includes('not ok 1'));
    writeFileSync(join(bridge, 'evidence.json'), JSON.stringify({eligible: true, id: 101, attempt: 1, head,
      jobs: [{name: 'synthetic-detection', conclusion: 'failure', excerpts: diagnostic.excerpts}],
      context: [{path: 'src/capacity.ts', text: source}]}));
    const plan = JSON.parse(readFileSync(new URL('./fixtures/autopilot-zero-spend-plan.json', import.meta.url), 'utf8'));
    const script = fileURLToPath(new URL('../scripts/tees4-autopilot-validate.mjs', import.meta.url));
    const env = {...process.env, TEES4_TEST_CREDENTIAL: 'synthetic-value'};
    for (const name of ['OPENAI_API_KEY', 'CODEX_API_KEY', 'GH_TOKEN', 'GITHUB_TOKEN']) delete env[name];
    const options = {cwd: folder, timeout: 180_000, env};
    const planPath = join(bridge, 'plan.json');
    const rejected = {...plan, edits: [{...plan.edits[0], text: source.replace('>', '<')}, plan.edits[1]]};
    writeFileSync(planPath, JSON.stringify(rejected));
    assert.throws(() => execFileSync(process.execPath, [script, repo], {...options, stdio: 'pipe'}),
      error => error.status === 1 && String(error.stderr).includes('Isolated validation failed'));
    assert.equal(existsSync(join(folder, 'verified')), false, 'failed candidate has no publishable artifact');
    writeFileSync(planPath, JSON.stringify(plan));
    execFileSync(process.execPath, [script, repo], {...options, stdio: 'inherit'});
    const receipt = JSON.parse(readFileSync(join(folder, 'verified/receipt.json')));
    const patch = readFileSync(join(folder, 'verified/proposed.patch'));
    assert.equal(receipt.head, head);
    assert.equal(receipt.baseline, 'focused regression failed');
    assert.equal(receipt.typecheck, 'passed');
    assert.equal(receipt.test, 'passed');
    assert.equal(receipt.build, 'passed');
    assert.equal(receipt.patchSha256, digest(patch));
    assert.match(patch.toString('utf8'), /available >= needed/);
    if (process.env.AUTOPILOT_DEMO_OUTPUT) {
      const output = resolve(process.env.AUTOPILOT_DEMO_OUTPUT);
      mkdirSync(output);
      for (const name of ['proposed.patch', 'receipt.json', 'root-cause.json']) {
        copyFileSync(join(folder, 'verified', name), join(output, name));
      }
      writeFileSync(join(output, 'demo-evidence.json'), JSON.stringify({
        scope: 'synthetic only; no failed live CI handoff or model API call',
        proposalOrigin: 'interactive Codex, supplied as a committed fixture',
        failedTestExit: detected.status, failedTests: 1, diagnostics: diagnostic.excerpts,
        rejectedCandidateProducedArtifact: false,
        patchSha256: receipt.patchSha256,
        review: 'Independent review is recorded separately on existing draft PR #35.',
      }, null, 2) + '\n', {flag: 'wx'});
    }
  } finally {
    rmSync(folder, {recursive: true, force: true});
  }
});
