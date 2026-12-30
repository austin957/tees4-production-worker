import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

test('hosted bridge isolates a regression, checks the baseline, and produces a bound patch', () => {
  const folder = mkdtempSync(join(tmpdir(), 'tees4-autopilot-hosted-'));
  try {
    const repo = join(folder, 'repository');
    const bridge = join(folder, 'bridge');
    mkdirSync(join(repo, 'src'), {recursive: true});
    mkdirSync(join(repo, 'test'));
    mkdirSync(bridge);
    const source = 'export const addOne = (n: number) => n + 2;\n';
    const fixed = source.replace('+ 2', '+ 1');
    writeFileSync(join(repo, 'src/example.ts'), source);
    writeFileSync(join(repo, 'test/existing.test.mjs'), 'import test from "node:test";\ntest("fixture",()=>{});\n');
    writeFileSync(join(repo, 'package.json'), JSON.stringify({name: 'fixture', version: '1.0.0', type: 'module',
      scripts: {typecheck: 'node --check src/example.ts', build: 'node --check src/example.ts', test: 'node --test test/*.test.mjs'}}));
    writeFileSync(join(repo, 'package-lock.json'), JSON.stringify({name: 'fixture', version: '1.0.0',
      lockfileVersion: 3, packages: {'': {name: 'fixture', version: '1.0.0'}}}));
    const git = (...args) => execFileSync('git', args, {cwd: repo, encoding: 'utf8'});
    git('init');
    git('add', '.');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'Synthetic baseline');
    const head = git('rev-parse', 'HEAD').trim();
    writeFileSync(join(bridge, 'evidence.json'), JSON.stringify({eligible: true, id: 101, attempt: 1, head,
      context: [{path: 'src/example.ts', text: source}]}));
    const plan = {rootCause: 'Fixture off by one',
      edits: [{path: 'src/example.ts', text: fixed}, {path: 'test/autopilot-regression-example.test.mjs', text:
        'import test from "node:test";\nimport assert from "node:assert/strict";\nimport {readdirSync} from "node:fs";\nimport {addOne} from "../src/example.ts";\n' +
        'test("add one",()=>{ assert.equal(process.env.TEES4_TEST_CREDENTIAL,undefined);' +
        'assert.deepEqual(readdirSync("/sys/class/net"),["lo"]);assert.equal(addOne(4),5); });\n'}]};
    const script = fileURLToPath(new URL('../scripts/tees4-autopilot-validate.mjs', import.meta.url));
    const options = {cwd: folder, timeout: 180_000, env: {...process.env, TEES4_TEST_CREDENTIAL: 'synthetic-value'}};
    const planPath = join(bridge, 'plan.json');
    writeFileSync(planPath, JSON.stringify({...plan, edits: [{...plan.edits[0], text: source.replace('+ 2', '+ 3')}, plan.edits[1]]}));
    assert.throws(() => execFileSync(process.execPath, [script, repo], {...options, stdio: 'pipe'}),
      error => error.status === 1 && String(error.stderr).includes('Isolated validation failed'));
    assert.equal(existsSync(join(folder, 'verified')), false, 'failed candidate has no publishable artifact');
    writeFileSync(planPath, JSON.stringify(plan));
    execFileSync(process.execPath, [script, repo], {...options, stdio: 'inherit'});
    const receipt = JSON.parse(readFileSync(join(folder, 'verified/receipt.json')));
    assert.equal(receipt.head, head);
    assert.equal(receipt.baseline, 'focused regression failed');
    assert.equal(receipt.typecheck, 'passed');
    assert.equal(receipt.test, 'passed');
    assert.equal(receipt.build, 'passed');
    assert.match(readFileSync(join(folder, 'verified/proposed.patch'), 'utf8'), /n \+ 1/);
  } finally {
    rmSync(folder, {recursive: true, force: true});
  }
});
