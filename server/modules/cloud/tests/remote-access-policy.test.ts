import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  DEFAULT_REMOTE_ACCESS_PASSWORDS,
  MIN_REMOTE_ACCESS_PASSWORD_LENGTH,
  enableRemoteAccess,
  evaluateRemoteAccessPassword,
} from '../remote-access-policy.service.js';
import { applyPersistedRemoteAccessAtBoot, readRemoteAccessRecord } from '../remote-origin.service.js';

const ORIGIN = 'https://m2-3-demo.cloudpit.dev';
const STRONG_PASSWORD = 'correct-horse-battery-staple';

function tempStore(): { dir: string; storePath: string } {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cloudpit-remote-policy-'));
  return { dir, storePath: path.join(dir, 'remote-access.json') };
}

test('enabling persists the origin and applies TRUST_PROXY=1 with a loopback bind', async () => {
  const { dir, storePath } = tempStore();
  try {
    const verified: Array<{ username: string; password: string }> = [];
    const result = await enableRemoteAccess({
      username: 'owner',
      password: STRONG_PASSWORD,
      publicOrigin: ORIGIN,
      storePath,
      verifyCurrentPassword: async (username, password) => {
        verified.push({ username, password });
        return { ok: true };
      },
    });

    assert.equal(result.ok, true);
    assert.deepEqual(verified, [{ username: 'owner', password: STRONG_PASSWORD }]);
    if (!result.ok) return;
    assert.equal(result.publicOrigin, ORIGIN);
    assert.equal(result.bindHost, '127.0.0.1');
    assert.equal(result.trustProxy, true);
    assert.deepEqual(readRemoteAccessRecord({ storePath }).record, {
      enabled: true,
      publicOrigin: ORIGIN,
    });

    const env: NodeJS.ProcessEnv = { MCP_OAUTH_ENABLED: 'true' };
    const boot = applyPersistedRemoteAccessAtBoot({ storePath, env, bootstrapHost: '0.0.0.0' });
    assert.equal(boot.enabled, true);
    assert.equal(boot.bindHost, '127.0.0.1');
    assert.equal(env.HOST, '127.0.0.1');
    assert.equal(env.TRUST_PROXY, '1');
    assert.equal(env.PUBLIC_BASE_URL, ORIGIN);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('negative control: weak and default passwords reject enabling and persist nothing', async () => {
  const { dir, storePath } = tempStore();
  try {
    const cases = [
      ['short', 'password-too-short'],
      ['password', 'default-password'],
      ['admin', 'default-password'],
      [' CloudPit ', 'default-password'],
    ] as const;

    for (const [password, expectedCode] of cases) {
      const result = await enableRemoteAccess({
        username: 'owner',
        password,
        publicOrigin: ORIGIN,
        storePath,
        verifyCurrentPassword: async () => ({ ok: true }),
      });
      assert.equal(result.ok, false, `${password}: must be refused`);
      if (result.ok) continue;
      assert.equal(result.code, expectedCode, `${password}: refusal code`);
      assert.match(result.message, /password/i, `${password}: user-visible message`);
      assert.equal(existsSync(storePath), false, `${password}: no record may be written`);
      assert.deepEqual(readRemoteAccessRecord({ storePath }).record, {
        enabled: false,
        publicOrigin: null,
      });
    }

    assert.equal(MIN_REMOTE_ACCESS_PASSWORD_LENGTH, 12);
    assert.equal(evaluateRemoteAccessPassword('a'.repeat(11)).ok, false);
    assert.equal(evaluateRemoteAccessPassword('a'.repeat(12)).ok, true);
    assert.ok(DEFAULT_REMOTE_ACCESS_PASSWORDS.includes('password'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a wrong current password rejects enabling and writes nothing', async () => {
  const { dir, storePath } = tempStore();
  try {
    const result = await enableRemoteAccess({
      username: 'owner',
      password: STRONG_PASSWORD,
      publicOrigin: ORIGIN,
      storePath,
      verifyCurrentPassword: async () => ({ ok: false }),
    });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, 'invalid-current-password');
    assert.equal(existsSync(storePath), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a throwing verifier and an invalid origin are refused before any write', async () => {
  const { dir, storePath } = tempStore();
  try {
    const verifierFailure = await enableRemoteAccess({
      username: 'owner',
      password: STRONG_PASSWORD,
      publicOrigin: ORIGIN,
      storePath,
      verifyCurrentPassword: async () => {
        throw new Error('auth store unavailable');
      },
    });
    assert.equal(verifierFailure.ok, false);
    if (!verifierFailure.ok) assert.equal(verifierFailure.code, 'verification-failed');
    assert.equal(existsSync(storePath), false);

    const originFailure = await enableRemoteAccess({
      username: 'owner',
      password: STRONG_PASSWORD,
      publicOrigin: 'http://example.com',
      storePath,
      verifyCurrentPassword: async () => ({ ok: true }),
    });
    assert.equal(originFailure.ok, false);
    if (!originFailure.ok) assert.equal(originFailure.code, 'invalid-origin');
    assert.equal(existsSync(storePath), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
