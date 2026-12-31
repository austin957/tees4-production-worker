// Even mocked transports reserve local account capacity. Isolate the test process
// before it imports any Worker modules, including children launched by CLI tests.
import { mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const home = mkdtempSync(join(tmpdir(), 'tees4-test-home-'));
try {
  const env = { ...process.env, HOME: home, USERPROFILE: home,
    LOCALAPPDATA: join(home, 'AppData', 'Local'), APPDATA: join(home, 'AppData', 'Roaming') };
  for (const key of Object.keys(env)) {
    if (/^(TEES4_|SHOPIFY_|MOCKUPIFY_|GOOGLE_APPLICATION_CREDENTIALS$|GH_TOKEN$|GITHUB_TOKEN$)/i.test(key)) delete env[key];
  }
  const check = spawnSync(process.execPath, ['-p', 'require("node:os").homedir()'], { env, encoding: 'utf8' });
  if (check.status !== 0 || check.stdout.trim() !== home || home === homedir()) throw Error('Test home unavailable');
  const result = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--test',
    '--test-concurrency=3', 'dist/test/*.test.js'], { env, stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(home, { recursive: true, force: true, maxRetries: 3 });
}
