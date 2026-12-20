/**
 * AC-1 (gap-shared-instance-github-oauth-owner-config): the Owner-editable GitHub
 * OAuth configuration store.
 *
 * Exercises the REAL filesystem store over a temp directory, with the environment
 * passed explicitly (never read from the criterion's process): the settings → env →
 * none precedence, the write-only secret, version conflict, the corrupt-document
 * repair path, and the mode/warning readings.
 *
 * Run: npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/github-oauth-config-store.test.ts
 */

import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

import { AppError } from '@/shared/utils.js';

import {
  GITHUB_OAUTH_SECRET_MASK,
  readGithubOAuthConfig,
  resolveGithubOAuthConfigPaths,
  writeGithubOAuthConfig,
} from '../shared-instance/github-oauth-config.store.js';
import { createGithubOAuthConfigSource } from '../shared-instance/github-oauth-config.js';

const ROOT = mkdtempSync(path.join(os.tmpdir(), 'github-oauth-config-store-'));
const CONFIG_PATH = path.join(ROOT, 'github-oauth.json');
const SECRET_PATH = path.join(ROOT, 'github.secrets', 'client-secret.key');
const ENV_COMPLETE = {
  SHARED_INSTANCE_GITHUB_CLIENT_ID: 'env-client-id',
  SHARED_INSTANCE_GITHUB_CLIENT_SECRET: 'env-client-secret',
  SHARED_INSTANCE_PUBLIC_ORIGIN: 'https://env.example',
};

after(() => {
  rmSync(ROOT, { recursive: true, force: true });
});

const source = (env: Record<string, string | undefined> = {}) =>
  createGithubOAuthConfigSource({ configPath: CONFIG_PATH, env });

const expectAppError = (run: () => unknown, statusCode: number, code: string): void => {
  assert.throws(run, (failure: unknown) => {
    assert.ok(failure instanceof AppError, `expected AppError, saw ${String(failure)}`);
    assert.equal(failure.statusCode, statusCode);
    assert.equal(failure.code, code);
    return true;
  });
};

test('AC-1: settings → env → none precedence, write-only secret, versioning and repair', async (t) => {
  rmSync(CONFIG_PATH, { force: true });
  rmSync(SECRET_PATH, { force: true });

  // No document and no env: an ordinary "not configured", never a throw.
  const empty = source({}).read();
  assert.equal(empty.configured, false);
  assert.equal(empty.source, 'none');
  assert.equal(empty.secret.set, false);
  assert.equal(empty.version, 'missing');

  // A complete environment triple is used as one unit and derives the callback URL.
  const fromEnv = source(ENV_COMPLETE).read();
  assert.equal(fromEnv.configured, true);
  assert.equal(fromEnv.source, 'environment');
  assert.equal(fromEnv.clientId, 'env-client-id');
  assert.equal(fromEnv.callbackUrl, 'https://env.example/api/shared-instance/github/callback');
  assert.equal(fromEnv.environmentConfigured, true);

  // A complete settings document wins; the secret is never serialised back.
  const paths = resolveGithubOAuthConfigPaths({ configPath: CONFIG_PATH, env: {} });
  assert.equal(paths.secretPath, SECRET_PATH);
  const set = source(ENV_COMPLETE).write({
    clientId: 'settings-client-id',
    publicOrigin: 'https://settings.example',
    clientSecret: 'settings-client-secret',
    expectedVersion: 'missing',
  });
  assert.equal(set.configured, true);
  assert.equal(set.source, 'settings');
  assert.equal(set.clientId, 'settings-client-id');
  assert.equal(set.callbackUrl, 'https://settings.example/api/shared-instance/github/callback');
  assert.equal(set.secret.set, true);
  assert.equal(set.secret.masked, GITHUB_OAUTH_SECRET_MASK);
  assert.ok(!JSON.stringify(set).includes('settings-client-secret'), 'the reading must not contain the secret value');
  assert.equal(source(ENV_COMPLETE).effective()?.clientSecret, 'settings-client-secret');

  // A half document does not mix with a complete environment triple.
  writeFileSync(CONFIG_PATH, JSON.stringify({ clientId: 'half-client-id', publicOrigin: 'https://half.example' }), { mode: 0o600 });
  rmSync(SECRET_PATH, { force: true });
  const half = source(ENV_COMPLETE).read();
  assert.equal(half.source, 'environment', 'a half document must not mix with env fields');
  assert.equal(half.clientId, 'env-client-id');

  // A secret file wider than 600 is a warning naming the expected mode.
  writeFileSync(CONFIG_PATH, JSON.stringify({ clientId: 'warn-client-id', publicOrigin: 'https://warn.example' }), { mode: 0o600 });
  writeFileSync(SECRET_PATH, 'warn-secret\n', { mode: 0o644 });
  chmodSync(SECRET_PATH, 0o644);
  const warned = source({}).read();
  assert.ok(warned.warnings.some((warning) => warning.includes('600')), `expected a 600 warning, saw ${warned.warnings.join(' | ')}`);

  // A corrupt document reports itself and its version, and that version repairs it.
  writeFileSync(CONFIG_PATH, '{ not json', { mode: 0o600 });
  const corrupt = source({}).read();
  assert.equal(corrupt.corrupt, true);
  assert.equal(corrupt.configured, false);
  assert.notEqual(corrupt.version, 'missing');
  assert.ok(corrupt.warnings.some((warning) => warning.includes('not valid JSON')));
  const repaired = source({}).write({
    clientId: 'repaired-client-id',
    publicOrigin: 'https://repaired.example',
    clientSecret: 'repaired-secret',
    expectedVersion: corrupt.version,
  });
  assert.equal(repaired.configured, true);
  assert.equal(repaired.corrupt, false);

  // A stale expectedVersion is refused before writing a single byte.
  const version = repaired.version;
  const moved = source({}).write({
    clientId: 'repaired-client-id',
    publicOrigin: 'https://repaired-two.example',
    clientSecret: '',
    expectedVersion: version,
  });
  assert.notEqual(moved.version, version, 'a changed field must produce a new version');
  const afterFirstSave = readFileSync(CONFIG_PATH);
  const afterFirstSecret = readFileSync(SECRET_PATH);
  expectAppError(() => writeGithubOAuthConfig(paths, {
    clientId: 'stale-client-id',
    publicOrigin: 'https://stale.example',
    clientSecret: 'stale-secret',
    expectedVersion: version,
  }), 409, 'VERSION_CONFLICT');
  assert.deepEqual(readFileSync(CONFIG_PATH), afterFirstSave, 'a conflict must not touch the document');
  assert.deepEqual(readFileSync(SECRET_PATH), afterFirstSecret, 'a conflict must not touch the secret');

  // Changing the clientId without a new secret is refused; with one it updates both files.
  const beforeClientChange = source({}).read().version;
  expectAppError(() => source({}).write({
    clientId: 'changed-client-id',
    publicOrigin: 'https://repaired.example',
    clientSecret: '',
    expectedVersion: beforeClientChange,
  }), 400, 'SHARED_INSTANCE_GITHUB_SECRET_REQUIRED');
  const changed = source({}).write({
    clientId: 'changed-client-id',
    publicOrigin: 'https://repaired.example',
    clientSecret: 'changed-secret',
    expectedVersion: beforeClientChange,
  });
  assert.equal(changed.clientId, 'changed-client-id');
  assert.equal(readFileSync(SECRET_PATH, 'utf8'), 'changed-secret');

  // A blank/omitted secret keeps the stored one.
  const kept = source({}).write({
    clientId: 'changed-client-id',
    publicOrigin: 'https://repaired.example',
    clientSecret: '   ',
    expectedVersion: changed.version,
  });
  assert.equal(kept.secret.set, true);
  assert.equal(source({}).effective()?.clientSecret, 'changed-secret', 'a blank secret must keep the stored value');

  // Unknown top-level keys survive a save; both files are 0600 after the write.
  const document = readGithubOAuthConfig(paths).document;
  assert.ok(!('operatorNote' in document));
  writeFileSync(CONFIG_PATH, JSON.stringify({ ...document, operatorNote: 'keep-me' }, null, 2), { mode: 0o600 });
  const withNote = source({}).read();
  const preserved = source({}).write({
    clientId: 'changed-client-id',
    publicOrigin: 'https://repaired.example',
    clientSecret: '',
    expectedVersion: withNote.version,
  });
  assert.equal(preserved.configured, true);
  assert.equal(readGithubOAuthConfig(paths).document.operatorNote, 'keep-me', 'unknown top-level keys must be preserved');
  assert.equal(statSync(CONFIG_PATH).mode & 0o777, 0o600, 'the document must be mode 0600');
  assert.equal(statSync(SECRET_PATH).mode & 0o777, 0o600, 'the secret file must be mode 0600');

  t.diagnostic(`store source=settings secret.set=true masked=${GITHUB_OAUTH_SECRET_MASK} conflict=409 repair=ok modes=600`);
});
