import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';

test('quarantine rejects altered identities and permits one unrelated spreadsheet-first full cycle', () => {
  const output = execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning',
    '--import', './test/quarantine-fixture.mjs', '--test', '--test-reporter=spec',
    '--test-name-pattern=under spreadsheet-first full cycle', 'dist/test/production-preparation.test.js'],
    { encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: undefined } });
  assert.match(output, /quarantine evidence preserved after both readbacks/);
  assert.match(output, /pass 1\b/);
});
