/**
 * THSR-007 DoD probe — Settings → Inference against a temporary HOME.
 *
 * Runs the production service + route factory over a freshly created temp HOME whose
 * `INFERENCE_SETTINGS_PATH` names the document explicitly (never the real home). Every
 * response is printed as a deterministic JSON transcript. The completion transport is the
 * injected `complete` seam, i.e. a FAKE completion endpoint: no network, no billable call.
 *
 * Run (from the task worktree):
 *   npx tsx --tsconfig server/tsconfig.json docs/evidence/THSR-007/dod-probe.mjs
 *
 * The script asserts every reading and exits non-zero on a mismatch, so the recorded exit
 * code is part of the evidence.
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import express from 'express';

import { createInferenceSettingsRouter, createInferenceSettingsService } from '@/modules/llm-gateway/index.js';
import { AppError } from '@/shared/utils.js';

const DEFAULT_SECRET = 'dod-default-gateway-key-7731';
const HISTORY_SECRET = 'dod-task-history-gateway-key-7731';
const LEGACY_SECRET = 'dod-legacy-gateway-key-7731';
const ALL_SECRETS = [DEFAULT_SECRET, HISTORY_SECRET, LEGACY_SECRET];

const root = mkdtempSync(path.join(os.tmpdir(), 'thsr007-dod-'));
const home = path.join(root, 'home');
mkdirSync(home, { recursive: true });
const settingsPath = path.join(home, '.config', 'cloudpit', 'inference.settings.json');
const legacyPath = path.join(home, '.config', 'cloudpit', 'reply-suggestions.settings.json');
const keyFile = (id) => path.join(home, '.config', 'cloudpit', 'inference-keys', `${id}.key`);

const completions = [];
const service = createInferenceSettingsService({
  env: { INFERENCE_SETTINGS_PATH: settingsPath },
  homeDir: home,
  legacySettingsPath: legacyPath,
  complete: async (request) => {
    completions.push(request);
    return { text: 'OK', inputTokens: 4, outputTokens: 1, stopReason: 'end_turn', truncated: false };
  },
});

const app = express();
app.use(express.json());
app.use('/api/settings/inference', createInferenceSettingsRouter(service));
app.use((error, _req, res, _next) => {
  if (error instanceof AppError) {
    return res.status(error.statusCode).json({
      success: false, error: { code: error.code, message: error.message, details: error.details },
    });
  }
  return res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } });
});
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const baseUrl = `http://127.0.0.1:${server.address().port}/api/settings/inference`;

function call(method, route, options = {}) {
  const url = new URL(`${baseUrl}${route}`);
  const payload = options.body === undefined ? null : JSON.stringify(options.body);
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: url.hostname,
      port: url.port,
      path: url.pathname,
      method,
      headers: {
        ...(payload === null ? {} : {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(payload),
        }),
        ...options.headers,
      },
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(text); } catch { json = null; }
        resolve({ status: res.statusCode, json, text, etag: res.headers.etag });
      });
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

const steps = [];
async function step(name, action) {
  const reading = await action();
  steps.push({ step: name, reading });
  return reading;
}

try {
  assert.equal(existsSync(settingsPath), false, 'the temp HOME starts without a document');

  // 1. Empty GET: which source is in effect and the revision a save must echo.
  const empty = await step('empty GET', () => call('GET', '/'));
  assert.equal(empty.status, 200);
  assert.equal(empty.json.source, 'none');
  assert.equal(empty.json.revision, 'missing');
  assert.deepEqual(empty.json.profiles, []);
  assert.equal(existsSync(settingsPath), false, 'a read creates no file');

  // 2. Initial-draft defaults: nothing is written until the caller PUTs it.
  const defaults = await step('initial-draft defaults', () => call('POST', '/initial-draft', { body: { source: 'defaults' } }));
  assert.equal(defaults.status, 200);
  assert.deepEqual(defaults.json.profiles.map((profile) => profile.id), ['default', 'task-history']);
  assert.equal(existsSync(settingsPath), false, 'a draft creates no file');
  const withSecrets = defaults.json.profiles.map((profile) => ({
    ...profile,
    secret: profile.id === 'default' ? DEFAULT_SECRET : HISTORY_SECRET,
  }));

  // 3. PUT create: atomic document + write-only key files.
  const created = await step('PUT defaults (expectedRevision=missing)', () => call('PUT', '/', {
    body: { expectedRevision: 'missing', profiles: withSecrets },
  }));
  assert.equal(created.status, 200);
  assert.equal(created.json.source, 'file');
  assert.match(created.json.revision, /^[0-9a-f]{64}$/);
  assert.equal(created.etag, `"${created.json.revision}"`);
  assert.equal(created.text.includes(DEFAULT_SECRET), false);
  assert.equal(readFileSync(keyFile('default'), 'utf8'), DEFAULT_SECRET);
  assert.equal(statSync(keyFile('default')).mode & 0o777, 0o600);
  assert.equal(statSync(settingsPath).mode & 0o777, 0o600);
  assert.equal(statSync(path.dirname(settingsPath)).mode & 0o777, 0o700);
  assert.deepEqual(readdirSync(path.dirname(settingsPath)).filter((name) => name.includes('.tmp')), []);

  // 4. GET after the save: the secret is only `{ set, masked }`.
  const afterSave = await step('GET after PUT', () => call('GET', '/'));
  assert.equal(afterSave.json.source, 'file');
  assert.deepEqual(
    afterSave.json.profiles.map((profile) => [profile.id, profile.credential]),
    [['default', { set: true, masked: '••••••' }], ['task-history', { set: true, masked: '••••••' }]],
  );
  assert.equal(afterSave.text.includes(DEFAULT_SECRET), false);

  // 5. Stale revision: a readable 409, no overwrite.
  const stale = await step('PUT stale revision', () => call('PUT', '/', {
    body: { expectedRevision: 'missing', profiles: withSecrets },
  }));
  assert.equal(stale.status, 409);
  assert.equal(stale.json.error.code, 'REVISION_CONFLICT');

  // 6. Unknown field refusal.
  const unknown = await step('PUT unknown field', () => call('PUT', '/', {
    body: { expectedRevision: created.json.revision, profiles: [], bogus: true },
  }));
  assert.equal(unknown.status, 400);
  assert.equal(unknown.json.error.code, 'UNKNOWN_FIELD');

  // 7. Invalid value refusal (the runtime validator's own rule).
  const invalid = await step('PUT invalid value (temperature=5)', () => call('PUT', '/', {
    body: {
      expectedRevision: created.json.revision,
      profiles: [{
        id: 'default', protocol: 'anthropic', baseUrl: 'http://127.0.0.1:8080',
        model: 'claude-sonnet-5-5', temperature: 5, secret: DEFAULT_SECRET,
      }],
    },
  }));
  assert.equal(invalid.status, 400);
  assert.equal(invalid.json.error.code, 'profile-invalid');

  // 8. Initial-draft legacy: a complete reply-suggestions gateway maps to `default`.
  writeFileSync(path.join(home, 'legacy.key'), LEGACY_SECRET, { mode: 0o600 });
  mkdirSync(path.dirname(legacyPath), { recursive: true });
  writeFileSync(legacyPath, JSON.stringify({
    protocol: 'openai',
    baseUrl: 'http://legacy.example.test/v1',
    model: 'legacy-model',
    authScheme: 'bearer',
    timeoutMs: 7000,
    maxOutputTokens: 900,
    temperature: 0.1,
    apiKeyFile: '~/legacy.key',
    apiKeyVar: '',
  }), { mode: 0o600 });
  const legacyBefore = readFileSync(legacyPath);
  const legacyDraft = await step('initial-draft legacy', () => call('POST', '/initial-draft', { body: { source: 'legacy' } }));
  assert.equal(legacyDraft.status, 200);
  assert.equal(legacyDraft.json.source, 'legacy');
  assert.equal(legacyDraft.json.profiles[0].id, 'default');
  assert.equal(legacyDraft.json.profiles[0].baseUrl, 'http://legacy.example.test/v1');
  assert.equal(legacyDraft.json.profiles[0].credential.set, true);
  assert.deepEqual(readFileSync(legacyPath), legacyBefore, 'the legacy file is never rewritten');

  // 9. PUT the legacy draft: the operator's explicit migration, not a silent one.
  const legacyPut = await step('PUT legacy draft', () => call('PUT', '/', {
    body: { expectedRevision: created.json.revision, profiles: legacyDraft.json.profiles },
  }));
  assert.equal(legacyPut.status, 200);
  assert.deepEqual(legacyPut.json.profiles.map((profile) => profile.id), ['default']);
  assert.equal(legacyPut.json.profiles[0].apiKeyFile, '~/legacy.key');

  // 10. POST /test against the fake completion endpoint (stored profile).
  const probe = await step('POST /test stored profile', () => call('POST', '/test', { body: { profileId: 'default' } }));
  assert.equal(probe.status, 200);
  assert.equal(probe.json.ok, true);
  assert.equal(probe.json.profileId, 'default');
  assert.equal(probe.json.protocol, 'openai');
  assert.equal(probe.json.model, 'legacy-model');
  assert.equal(probe.json.stopReason, 'end_turn');
  assert.deepEqual(probe.json.usage, { inputTokens: 4, outputTokens: 1 });
  assert.equal(completions.length, 1, 'exactly one completion');

  // 11. A typed refusal: no key and no path in the answer.
  const refused = await step('POST /test unknown profile', () => call('POST', '/test', { body: { profileId: 'no-such-profile' } }));
  assert.equal(refused.status, 200);
  assert.equal(refused.json.ok, false);
  assert.equal(refused.json.code, 'profile-not-found');
  assert.equal(completions.length, 1, 'a refused profile makes no upstream call');

  // 12. The transcript carries no secret, no settings path and no key path from `/test`.
  const serialized = JSON.stringify(steps);
  for (const secret of ALL_SECRETS) assert.equal(serialized.includes(secret), false, `secret ${secret} leaked`);
  assert.equal(serialized.includes(settingsPath), false, 'the settings path leaked');
  assert.equal(JSON.stringify(probe).includes('inference-keys'), false, 'a key path leaked from /test');
  assert.equal(JSON.stringify(probe).includes(settingsPath), false, 'a settings path leaked from /test');

  console.log(JSON.stringify({
    ok: true,
    steps,
    completions: completions.length,
    readings: {
      settingsMode: (statSync(settingsPath).mode & 0o777).toString(8),
      directoryMode: (statSync(path.dirname(settingsPath)).mode & 0o777).toString(8),
      keyMode: (statSync(keyFile('default')).mode & 0o777).toString(8),
      secretLeak: serialized.includes(DEFAULT_SECRET) || serialized.includes(HISTORY_SECRET) || serialized.includes(LEGACY_SECRET),
      settingsPathInTranscript: serialized.includes(settingsPath),
    },
  }, null, 2));
} finally {
  await new Promise((resolve) => server.close(() => resolve()));
  rmSync(root, { recursive: true, force: true });
}
