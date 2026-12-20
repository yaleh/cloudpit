/**
 * Criterion file for the saved instance hub setting
 * (gap-remote-access-hub-url-config).
 *
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/cloud/tests/remote-access-settings.test.ts
 *
 * The reading is never fatal (missing/malformed file falls back to the default
 * with a `problems` entry), `PITLANE_BASE_URL` is the operator lock, a saved value
 * is `source=setting`, and a write is atomic at 0600 with only the URL in it.
 */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  CLOUDPIT_REMOTE_ACCESS_SETTINGS_ENV,
  createRemoteAccessSettingsStore,
  defaultRemoteAccessSettingsPath,
  resolveRemoteAccessHubConfig,
} from '../remote-access.settings.js';
import { DEFAULT_PITLANE_BASE_URL, PITLANE_BASE_URL_ENV } from '../hub-url.js';

async function withDirectory(run: (directory: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'remote-access-settings-'));
  try {
    await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test('a missing file is the ordinary "no saved value" state', async () => {
  await withDirectory(async (directory) => {
    const store = createRemoteAccessSettingsStore({ filePath: path.join(directory, 'missing.json') });
    const reading = store.read();
    assert.equal(reading.savedHubUrl, null);
    assert.deepEqual(reading.problems, []);
    assert.equal(store.path, path.join(directory, 'missing.json'));
  });
});

test('a malformed document or URL reads as the default with a problem, never a throw', async () => {
  await withDirectory(async (directory) => {
    const badJson = path.join(directory, 'bad.json');
    await writeFile(badJson, '{not json', 'utf8');
    const jsonReading = createRemoteAccessSettingsStore({ filePath: badJson }).read();
    assert.equal(jsonReading.savedHubUrl, null);
    assert.equal(jsonReading.problems.length, 1);
    assert.match(jsonReading.problems[0]!, /not valid JSON/);

    const badShape = path.join(directory, 'shape.json');
    await writeFile(badShape, JSON.stringify({ hubUrl: 42 }), 'utf8');
    const shapeReading = createRemoteAccessSettingsStore({ filePath: badShape }).read();
    assert.equal(shapeReading.savedHubUrl, null);
    assert.match(shapeReading.problems[0]!, /hubUrl/);

    const badUrl = path.join(directory, 'url.json');
    await writeFile(badUrl, JSON.stringify({ hubUrl: 'https://dev.cloudpit.dev/api/nope' }), 'utf8');
    const urlReading = createRemoteAccessSettingsStore({ filePath: badUrl }).read();
    assert.equal(urlReading.savedHubUrl, null);
    assert.match(urlReading.problems[0]!, /api\/connector/);
  });
});

test('the reading canonicalizes an origin and ignores unrelated keys', async () => {
  await withDirectory(async (directory) => {
    const filePath = path.join(directory, 'settings.json');
    await writeFile(filePath, JSON.stringify({ hubUrl: 'https://dev.cloudpit.dev/', other: 'ignored' }), 'utf8');
    const reading = createRemoteAccessSettingsStore({ filePath }).read();
    assert.equal(reading.savedHubUrl, 'https://dev.cloudpit.dev/api/connector');
    assert.deepEqual(reading.problems, []);
  });
});

test('the default path honours CLOUDPIT_REMOTE_ACCESS_SETTINGS_PATH and the home directory', () => {
  assert.equal(
    defaultRemoteAccessSettingsPath({}, '/home/operator'),
    '/home/operator/.config/cloudpit/remote-access.settings.json',
  );
  assert.equal(
    defaultRemoteAccessSettingsPath(
      { [CLOUDPIT_REMOTE_ACCESS_SETTINGS_ENV]: '/tmp/custom-settings.json' },
      '/home/operator',
    ),
    '/tmp/custom-settings.json',
  );
});

test('PITLANE_BASE_URL is the lock: source=env, editable=false', () => {
  const resolved = resolveRemoteAccessHubConfig({
    env: { [PITLANE_BASE_URL_ENV]: 'https://dev.cloudpit.dev' },
    savedHubUrl: 'https://other.example/api/connector',
  });
  assert.equal(resolved.source, 'env');
  assert.equal(resolved.editable, false);
  assert.equal(resolved.hubUrl, 'https://dev.cloudpit.dev/api/connector');
  assert.equal(resolved.hubOrigin, 'https://dev.cloudpit.dev');
  assert.equal(resolved.savedHubUrl, 'https://other.example/api/connector', 'the saved value is still reported');
  assert.equal(resolved.defaultHubUrl, DEFAULT_PITLANE_BASE_URL);
});

test('a saved value wins over the default: source=setting, editable=true', () => {
  const resolved = resolveRemoteAccessHubConfig({
    env: {},
    savedHubUrl: 'http://127.0.0.1:8788/api/connector',
  });
  assert.equal(resolved.source, 'setting');
  assert.equal(resolved.editable, true);
  assert.equal(resolved.hubUrl, 'http://127.0.0.1:8788/api/connector');
  assert.equal(resolved.hubOrigin, 'http://127.0.0.1:8788');
});

test('no lock and no saved value reads as the production default', () => {
  const resolved = resolveRemoteAccessHubConfig({ env: {}, savedHubUrl: null });
  assert.equal(resolved.source, 'default');
  assert.equal(resolved.editable, true);
  assert.equal(resolved.hubUrl, DEFAULT_PITLANE_BASE_URL);
  assert.equal(resolved.hubOrigin, 'https://hub.cloudpit.dev');
  assert.equal(resolved.savedHubUrl, null);
});

test('a saved value equal to the default restores source=default', () => {
  const resolved = resolveRemoteAccessHubConfig({
    env: {},
    savedHubUrl: DEFAULT_PITLANE_BASE_URL,
  });
  assert.equal(resolved.source, 'default');
  assert.equal(resolved.editable, true);
  assert.equal(resolved.hubUrl, DEFAULT_PITLANE_BASE_URL);
  assert.equal(resolved.savedHubUrl, null);
});

test('an unusable env value is reported and falls through instead of crashing the boot', () => {
  const resolved = resolveRemoteAccessHubConfig({
    env: { [PITLANE_BASE_URL_ENV]: 'https://dev.cloudpit.dev/api/nope' },
    savedHubUrl: null,
  });
  assert.equal(resolved.source, 'default');
  assert.equal(resolved.hubUrl, DEFAULT_PITLANE_BASE_URL);
  assert.ok(resolved.problems.some((problem) => problem.includes('api/connector')));
});

test('a save is atomic, 0600, canonical, and holds only the URL', async () => {
  await withDirectory(async (directory) => {
    const filePath = path.join(directory, 'remote-access.settings.json');
    const store = createRemoteAccessSettingsStore({ filePath });
    store.save('https://dev.cloudpit.dev');

    assert.equal((await stat(filePath)).mode & 0o777, 0o600, 'the setting file is 0600');
    assert.deepEqual(await readdir(directory), ['remote-access.settings.json'], 'the atomic write leaves no temp file');
    const written = JSON.parse(await readFile(filePath, 'utf8')) as Record<string, unknown>;
    assert.deepEqual(written, { hubUrl: 'https://dev.cloudpit.dev/api/connector' });
    assert.equal(store.read().savedHubUrl, 'https://dev.cloudpit.dev/api/connector');

    // A save preserves no other state: it rewrites the file with only the URL.
    await writeFile(filePath, JSON.stringify({ hubUrl: 'https://one.example', extra: 'gone' }), 'utf8');
    store.save('https://two.example');
    assert.deepEqual(JSON.parse(await readFile(filePath, 'utf8')), {
      hubUrl: 'https://two.example/api/connector',
    });
    assert.equal((await stat(filePath)).mode & 0o777, 0o600, 'an existing file is re-secured to 0600');
  });
});
