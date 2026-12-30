import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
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
    writeFileSync(join(bridge, 'plan.json'), JSON.stringify({rootCause: 'Fixture off by one',
      edits: [{path: 'src/example.ts', text: fixed}, {path: 'test/autopilot-regression-example.test.mjs', text:
        'import test from "node:test";\nimport assert from "node:assert/strict";\nimport {addOne} from "../src/example.ts";\n' +
        'test("add one",()=> assert.equal(addOne(4), 5));\n'}]}));
    const script = fileURLToPath(new URL('../scripts/tees4-autopilot-validate.mjs', import.meta.url));
    execFileSync(process.execPath, [script, repo], {cwd: folder, stdio: 'inherit', timeout: 180_000});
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
