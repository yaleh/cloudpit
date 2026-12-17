import assert from 'node:assert/strict';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { readOAuthMetadataGate } from '@/modules/mcp-gateway/index.js';

import {
  DEFAULT_REMOTE_ACCESS_RECORD,
  applyPersistedRemoteAccessAtBoot,
  normalizeRemoteOrigin,
  readRemoteAccessRecord,
  resolveRemoteAccessStorePath,
  writeRemoteAccessRecord,
} from '../remote-origin.service.js';

const ORIGIN = 'https://m2-3-demo.cloudpit.dev';

/** A store under the run's own temp root; every case deletes it in `finally`. */
function tempStore(): { dir: string; storePath: string } {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cloudpit-remote-origin-'));
  return { dir, storePath: path.join(dir, 'remote-access.json') };
}

test('persists the public origin and applies it to MCP OAuth metadata after a restart', () => {
  const { dir, storePath } = tempStore();
  try {
    const written = writeRemoteAccessRecord(
      { enabled: true, publicOrigin: `${ORIGIN}/` },
      { storePath, now: () => new Date('2026-12-17T00:00:00.000Z') },
    );
    // The trailing slash is normalised away, so advertised endpoints never double up.
    assert.equal(written.record.publicOrigin, ORIGIN);
    assert.equal(statSync(storePath).mode & 0o777, 0o600);
    assert.deepEqual(JSON.parse(readFileSync(storePath, 'utf8')), {
      version: 1,
      enabled: true,
      publicOrigin: ORIGIN,
      updatedAt: '2026-12-17T00:00:00.000Z',
    });

    // A restart is a fresh process environment reading the same persisted file.
    const env: NodeJS.ProcessEnv = { MCP_OAUTH_ENABLED: 'true' };
    const boot = applyPersistedRemoteAccessAtBoot({ storePath, env, bootstrapHost: '0.0.0.0' });
    assert.equal(boot.enabled, true);
    assert.equal(boot.publicOrigin, ORIGIN);
    assert.equal(boot.bindHost, '127.0.0.1');
    assert.deepEqual(boot.problems, []);
    assert.equal(env.PUBLIC_BASE_URL, ORIGIN);
    assert.equal(env.TRUST_PROXY, '1');
    assert.equal(env.HOST, '127.0.0.1');

    // The OAuth discovery gate is the consumer that latches PUBLIC_BASE_URL at boot.
    const gate = readOAuthMetadataGate(env);
    assert.equal(gate.enabled, true);
    assert.equal(gate.enabled ? gate.baseUrl : null, ORIGIN);
    assert.equal(gate.enabled ? gate.resourceUrl : null, `${ORIGIN}/mcp`);

    // A second, independently-built environment proves the reading comes from disk.
    const afterRestart: NodeJS.ProcessEnv = { MCP_OAUTH_ENABLED: 'true' };
    applyPersistedRemoteAccessAtBoot({ storePath, env: afterRestart, bootstrapHost: '0.0.0.0' });
    assert.equal(afterRestart.PUBLIC_BASE_URL, ORIGIN);
    assert.equal(afterRestart.TRUST_PROXY, '1');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a missing record leaves the process environment and bind host untouched', () => {
  const { dir, storePath } = tempStore();
  try {
    const env: NodeJS.ProcessEnv = {};
    const boot = applyPersistedRemoteAccessAtBoot({ storePath, env, bootstrapHost: '0.0.0.0' });
    assert.equal(boot.enabled, false);
    assert.equal(boot.bindHost, '0.0.0.0');
    assert.deepEqual(boot.problems, []);
    assert.deepEqual(env, {});
    assert.deepEqual(readRemoteAccessRecord({ storePath }).record, DEFAULT_REMOTE_ACCESS_RECORD);
    assert.equal(existsSync(storePath), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('invalid origins are refused and a corrupt enabled record fails closed', () => {
  const { dir, storePath } = tempStore();
  try {
    assert.throws(() => normalizeRemoteOrigin('http://example.com'), /https/);
    assert.throws(() => normalizeRemoteOrigin(`${ORIGIN}/oauth`), /bare origin/);
    assert.throws(() => normalizeRemoteOrigin(`${ORIGIN}?next=1`), /bare origin/);
    assert.throws(
      () => writeRemoteAccessRecord({ enabled: true, publicOrigin: 'http://example.com' }, { storePath }),
      /https/,
    );
    assert.equal(existsSync(storePath), false);

    writeFileSync(
      storePath,
      JSON.stringify({ version: 1, enabled: true, publicOrigin: 'http://example.com' }),
      'utf8',
    );
    const env: NodeJS.ProcessEnv = {};
    const boot = applyPersistedRemoteAccessAtBoot({ storePath, env, bootstrapHost: '0.0.0.0' });
    assert.equal(boot.enabled, false);
    assert.equal(boot.bindHost, '0.0.0.0');
    assert.equal(env.PUBLIC_BASE_URL, undefined);
    assert.equal(env.TRUST_PROXY, undefined);
    assert.ok(boot.problems.length > 0);
    assert.match(boot.problems.join('\n'), /https/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the store resolves beside the database and honours the explicit path entry', () => {
  assert.equal(
    resolveRemoteAccessStorePath({ dataDir: '/tmp/cloudpit-data', env: {} }),
    '/tmp/cloudpit-data/remote-access.json',
  );
  assert.equal(
    resolveRemoteAccessStorePath({
      env: { CLOUDPIT_REMOTE_ACCESS_PATH: '/tmp/elsewhere/remote.json' },
    }),
    '/tmp/elsewhere/remote.json',
  );
  assert.equal(
    resolveRemoteAccessStorePath({
      storePath: '/tmp/explicit/store.json',
      env: { CLOUDPIT_REMOTE_ACCESS_PATH: '/tmp/elsewhere/remote.json' },
    }),
    '/tmp/explicit/store.json',
  );
});
