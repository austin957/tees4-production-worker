import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { assertWorkloadGoogleCredential } from '../src/google-drive-artwork-upload.js';

test('unattended Google credentials reject human OAuth and impersonated user refresh tokens', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tees4-workload-'));
  try {
    const path = join(dir, 'credentials.json');
    for (const value of [
      { type: 'authorized_user', refresh_token: 'test' },
      { type: 'impersonated_service_account', source_credentials: { type: 'authorized_user' } },
      { type: 'unrecognized' },
    ]) {
      writeFileSync(path, JSON.stringify(value));
      assert.throws(() => assertWorkloadGoogleCredential(path, 'reader'),
        { code: 'ARTWORK_WORKLOAD_CREDENTIAL_REQUIRED' });
    }
    writeFileSync(path, 'invalid JSON');
    assert.throws(() => assertWorkloadGoogleCredential(path, 'uploader'),
      { code: 'ARTWORK_WORKLOAD_CREDENTIAL_INVALID' });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('unattended Google credentials accept service account and external workload identity configuration', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tees4-workload-'));
  try {
    const path = join(dir, 'credentials.json');
    for (const value of [{ type: 'service_account' }, { type: 'external_account' }]) {
      writeFileSync(path, JSON.stringify(value));
      assert.doesNotThrow(() => assertWorkloadGoogleCredential(path, 'uploader'));
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
