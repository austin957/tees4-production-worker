import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {runSyntheticBaseline} from './fixtures/autopilot-synthetic-detection.mjs';

test('nested baseline runs its test even with the parent Node test context set', () => {
  const folder = mkdtempSync(join(tmpdir(), 'tees4-nested-baseline-'));
  const previous = process.env.NODE_TEST_CONTEXT;
  try {
    mkdirSync(join(folder, 'test'));
    const fixture = join(folder, 'test/detection.test.mjs');
    const definition = 'import test from "node:test"; import assert from "node:assert/strict";' +
      'test("fixture", () => assert.equal(__RESULT__, true));';
    process.env.NODE_TEST_CONTEXT = 'child-v8';
    writeFileSync(fixture, definition.replace('__RESULT__', 'false'));
    const failed = runSyntheticBaseline(folder);
    assert.equal(failed.status, 1);
    assert.match(failed.stdout, /^# tests 1$/m);
    assert.match(failed.stdout, /^# fail 1$/m);
    writeFileSync(fixture, definition.replace('__RESULT__', 'true'));
    const corrected = runSyntheticBaseline(folder);
    assert.equal(corrected.status, 0);
    assert.match(corrected.stdout, /^# tests 1$/m);
    assert.match(corrected.stdout, /^# pass 1$/m);
  } finally {
    if (previous === undefined) delete process.env.NODE_TEST_CONTEXT;
    else process.env.NODE_TEST_CONTEXT = previous;
    rmSync(folder, {recursive: true, force: true});
  }
});
