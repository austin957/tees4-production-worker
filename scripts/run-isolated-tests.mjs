// Even mocked transports reserve local account capacity. Isolate the test process
// before it imports any Worker modules, including children launched by CLI tests.
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

// Keep independent fixture suites from sharing one rolling account limit.
const files = readdirSync('dist/test').filter(name => name.endsWith('.test.js')).sort().map(name => join('dist/test', name));
if (!files.length) throw Error('No compiled tests');
for (let i = 0; i < files.length; i += 16) {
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
      '--test-concurrency=3', ...files.slice(i, i + 16)], { env, stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exitCode = result.status ?? 1;
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  }
}
