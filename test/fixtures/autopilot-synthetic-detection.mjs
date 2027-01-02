import {spawnSync} from 'node:child_process';

export function runSyntheticBaseline(directory) {
  // A parent node --test process sets NODE_TEST_CONTEXT. Passing it to a new
  // runner can make the child exit successfully without executing any tests.
  const env = {};
  for (const name of ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR']) {
    if (process.env[name]) env[name] = process.env[name];
  }
  return spawnSync(process.execPath, ['--test', '--test-reporter=tap', 'test/detection.test.mjs'], {
    cwd: directory, env, encoding: 'utf8', timeout: 20_000,
  });
}
