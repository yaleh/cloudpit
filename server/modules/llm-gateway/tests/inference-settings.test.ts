/**
 * Settings → Inference (THSR-007): the shared inference document's settings surface.
 *
 * Drives the PRODUCTION route factory (`createInferenceSettingsRouter`) and the production
 * service over real HTTP (`app.listen(0)` + `node:http`, never `fetch`) against a temporary HOME
 * and an explicit `INFERENCE_SETTINGS_PATH`. The completion transport is the injected `complete`
 * seam, so `/test` exercises the real `GatewayInferenceClient` (capability check, provenance,
 * usage) without a socket or a billable call.
 *
 * Legs, one reading each:
 *   (a) an empty GET reports source/revision/profiles/warnings/legacy and creates no file;
 *   (b) the defaults draft carries `default` + `task-history` with larger timeout/output, a
 *       report budget and json-schema/long-input, and writes nothing;
 *   (c) the legacy draft maps a complete reply-suggestions gateway to `default`, writes nothing
 *       and leaves the legacy file byte-identical;
 *   (d) a PUT creates the document atomically (dir 0700, file 0600), returns the new reading +
 *       revision, writes 0600 key files, and never echoes a secret;
 *   (e) a stale revision is a readable 409 that touches neither the document nor a key file;
 *   (f) unknown/invalid fields are refused (the invalid arm is the runtime validator's own rule);
 *   (g) a blank secret keeps the stored key file; `If-Match` proves the same revision;
 *   (h) `/test` makes exactly one completion for a stored or draft profile, answers the typed
 *       shape, never a secret or a settings/key-file path, and writes no report/task/session;
 *   (i) a source reading reports the legacy gateway when it is in effect, and an explicit
 *       document path shadows it (the documented precedence).
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';

import {
  createInferenceSettingsRouter,
  createInferenceSettingsService,
  LlmClientError,
} from '@/modules/llm-gateway/index.js';
import type { LlmCompletion, LlmCompletionRequest } from '@/modules/llm-gateway/index.js';
import { AppError } from '@/shared/utils.js';

const DEFAULT_SECRET = 'test-default-gateway-key';
const HISTORY_SECRET = 'test-task-history-gateway-key';
const PROBE_SECRET = 'test-probe-gateway-key';
const STALE_SECRET = 'test-stale-secret-never-written';

type Harness = {
  root: string;
  home: string;
  settingsPath: string;
  legacyPath: string;
  completions: LlmCompletionRequest[];
  baseUrl: string;
  close: () => Promise<void>;
  dispose: () => void;
};

type Completion = (request: LlmCompletionRequest) => Promise<LlmCompletion>;

const OK_COMPLETION: Completion = async () => ({
  text: 'OK', inputTokens: 5, outputTokens: 1, stopReason: 'end_turn', truncated: false,
});

function filesUnder(directory: string): string[] {
  const files: string[] = [];
  const walk = (current: string, prefix: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) walk(path.join(current, entry.name), relative);
      else files.push(relative);
    }
  };
  if (existsSync(directory)) walk(directory, '');
  return files.sort();
}

/** A single real-HTTP call over `node:http` (never `fetch`). */
function call(
  baseUrl: string,
  method: string,
  route: string,
  options: { body?: unknown; headers?: Record<string, string> } = {},
): Promise<{ status: number; text: string; json: any; headers: IncomingHttpHeaders }> {
  const url = new URL(`${baseUrl}${route}`);
  const payload = options.body === undefined ? null : JSON.stringify(options.body);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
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
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => { text += chunk; });
        res.on('end', () => {
          let json: unknown = null;
          try { json = JSON.parse(text) as unknown; } catch { json = null; }
          resolve({ status: res.statusCode ?? 0, text, json, headers: res.headers });
        });
      },
    );
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

async function harness(options: { completion?: Completion; explicit?: boolean } = {}): Promise<Harness> {
  const root = mkdtempSync(path.join(os.tmpdir(), 'inference-settings-'));
  const home = path.join(root, 'home');
  mkdirSync(home, { recursive: true });
  const settingsPath = path.join(home, '.config', 'cloudpit', 'inference.settings.json');
  const legacyPath = path.join(home, '.config', 'cloudpit', 'reply-suggestions.settings.json');
  const completions: LlmCompletionRequest[] = [];
  const service = createInferenceSettingsService({
    env: options.explicit === false ? {} : { INFERENCE_SETTINGS_PATH: settingsPath },
    homeDir: home,
    legacySettingsPath: legacyPath,
    complete: async (request) => {
      completions.push(request);
      return (options.completion ?? OK_COMPLETION)(request);
    },
  });
  const app = express();
  app.use(express.json());
  app.use('/api/settings/inference', createInferenceSettingsRouter(service));
  // Mirrors the production AppError translation in server/index.ts.
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (error instanceof AppError) {
      return res.status(error.statusCode).json({
        success: false,
        error: { code: error.code, message: error.message, details: error.details },
      });
    }
    return res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } });
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address() as AddressInfo;
  return {
    root,
    home,
    settingsPath,
    legacyPath,
    completions,
    baseUrl: `http://127.0.0.1:${address.port}/api/settings/inference`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    dispose: () => rmSync(root, { recursive: true, force: true }),
  };
}

/** Writes a complete legacy reply-suggestions gateway and its key file. */
function writeLegacyGateway(h: Harness, secret = 'legacy-gateway-key'): void {
  const keyFile = path.join(h.home, 'legacy.key');
  writeFileSync(keyFile, secret, { mode: 0o600 });
  mkdirSync(path.dirname(h.legacyPath), { recursive: true });
  writeFileSync(h.legacyPath, JSON.stringify({
    protocol: 'openai',
    baseUrl: 'http://legacy.example.test/v1',
    model: 'legacy-model',
    authScheme: 'bearer',
    timeoutMs: 7000,
    maxOutputTokens: 900,
    temperature: 0.1,
    apiKeyFile: keyFile,
    apiKeyVar: '',
  }), { mode: 0o600 });
}

/** The two defaults drafts with write-only secrets attached, as a panel's save would send them. */
async function defaultsWithSecrets(h: Harness): Promise<any[]> {
  const draft = await call(h.baseUrl, 'POST', '/initial-draft', { body: { source: 'defaults' } });
  assert.equal(draft.status, 200, draft.text);
  return draft.json.profiles.map((profile: any) => ({
    ...profile,
    secret: profile.id === 'default' ? DEFAULT_SECRET : HISTORY_SECRET,
  }));
}

test('an empty GET reports source/revision/profiles/warnings/legacy and creates no file', async () => {
  const h = await harness();
  try {
    const read = await call(h.baseUrl, 'GET', '/');
    assert.equal(read.status, 200, read.text);
    assert.equal(read.json.source, 'none');
    assert.equal(read.json.revision, 'missing');
    assert.deepEqual(read.json.profiles, []);
    assert.deepEqual(read.json.warnings, []);
    assert.equal(read.json.legacy.present, false);
    assert.equal(read.headers.etag, '"missing"');
    assert.equal(existsSync(h.settingsPath), false, 'a read must never create the document');
  } finally {
    await h.close();
    h.dispose();
  }
});

test('the defaults draft carries both profiles with the report differences and writes nothing', async () => {
  const h = await harness();
  try {
    const draft = await call(h.baseUrl, 'POST', '/initial-draft', { body: { source: 'defaults' } });
    assert.equal(draft.status, 200, draft.text);
    assert.equal(draft.json.source, 'defaults');
    const profiles = draft.json.profiles as any[];
    assert.deepEqual(profiles.map((profile) => profile.id), ['default', 'task-history']);
    const byId = Object.fromEntries(profiles.map((profile) => [profile.id, profile]));
    assert.ok(byId['task-history'].timeoutMs > byId.default.timeoutMs, 'the report profile waits longer');
    assert.ok(byId['task-history'].maxOutputTokens > byId.default.maxOutputTokens, 'the report profile emits more');
    assert.notDeepEqual(byId['task-history'].budget, byId.default.budget, 'the report profile has its own budget');
    assert.equal(byId.default.capabilities.structuredOutput, 'json-mode');
    assert.equal(byId['task-history'].capabilities.structuredOutput, 'json-schema');
    assert.equal(byId['task-history'].capabilities.longInput, true);
    assert.deepEqual(byId.default.credential, { set: false, masked: '••••••' });
    assert.equal(existsSync(h.settingsPath), false, 'a draft must never create the document');
  } finally {
    await h.close();
    h.dispose();
  }
});

test('the legacy draft maps a complete reply-suggestions gateway to default and writes nothing', async () => {
  const h = await harness();
  try {
    writeLegacyGateway(h);
    const before = readFileSync(h.legacyPath);
    const draft = await call(h.baseUrl, 'POST', '/initial-draft', { body: { source: 'legacy' } });
    assert.equal(draft.status, 200, draft.text);
    assert.equal(draft.json.source, 'legacy');
    assert.equal(draft.json.profiles.length, 1);
    const profile = draft.json.profiles[0];
    assert.equal(profile.id, 'default');
    assert.equal(profile.protocol, 'openai');
    assert.equal(profile.baseUrl, 'http://legacy.example.test/v1');
    assert.equal(profile.model, 'legacy-model');
    assert.equal(profile.authScheme, 'bearer');
    assert.equal(profile.timeoutMs, 7000);
    assert.deepEqual(profile.credential, { set: true, masked: '••••••' });
    assert.equal(draft.text.includes('legacy-gateway-key'), false);
    assert.equal(existsSync(h.settingsPath), false, 'a draft must never create the document');
    assert.deepEqual(readFileSync(h.legacyPath), before, 'the legacy file is never rewritten');
  } finally {
    await h.close();
    h.dispose();
  }
});

test('a PUT creates the document atomically with private modes and never echoes a secret', async () => {
  const h = await harness();
  try {
    const profiles = await defaultsWithSecrets(h);
    const put = await call(h.baseUrl, 'PUT', '/', { body: { expectedRevision: 'missing', profiles } });
    assert.equal(put.status, 200, put.text);
    assert.equal(put.json.source, 'file');
    assert.match(put.json.revision, /^[0-9a-f]{64}$/);
    assert.equal(put.headers.etag, `"${put.json.revision}"`);
    for (const profile of put.json.profiles as any[]) {
      assert.deepEqual(profile.credential, { set: true, masked: '••••••' });
    }
    assert.equal(put.text.includes(DEFAULT_SECRET), false, 'no plaintext key in the save response');
    assert.equal(put.text.includes(HISTORY_SECRET), false);

    // The document: 0600, under a 0700 directory, holding no secret value.
    assert.equal(statSync(h.settingsPath).mode & 0o777, 0o600);
    assert.equal(statSync(path.dirname(h.settingsPath)).mode & 0o777, 0o700);
    const document = JSON.parse(readFileSync(h.settingsPath, 'utf8'));
    assert.equal(document.schema, 'inference-settings/v1');
    assert.equal(document.profiles.default.apiKeyFile, '~/.config/cloudpit/inference-keys/default.key');
    assert.equal(JSON.stringify(document).includes(DEFAULT_SECRET), false);

    // The key files: 0600 and exactly the write-only value.
    const keysDir = path.join(h.home, '.config', 'cloudpit', 'inference-keys');
    assert.equal(statSync(path.join(keysDir, 'default.key')).mode & 0o777, 0o600);
    assert.equal(statSync(path.join(keysDir, 'task-history.key')).mode & 0o777, 0o600);
    assert.equal(readFileSync(path.join(keysDir, 'default.key'), 'utf8'), DEFAULT_SECRET);
    assert.equal(readFileSync(path.join(keysDir, 'task-history.key'), 'utf8'), HISTORY_SECRET);
    // No temp sibling survives the atomic replace.
    assert.deepEqual(readdirSync(path.dirname(h.settingsPath)).filter((name) => name.includes('.tmp')), []);

    // A GET reports the same revision and never the values.
    const read = await call(h.baseUrl, 'GET', '/');
    assert.equal(read.status, 200, read.text);
    assert.equal(read.json.source, 'file');
    assert.equal(read.json.revision, put.json.revision);
    assert.deepEqual(read.json.profiles.map((profile: any) => profile.id), ['default', 'task-history']);
    assert.equal(read.text.includes(DEFAULT_SECRET), false);
    assert.equal(read.text.includes(h.settingsPath), false, 'the settings path never appears in a reading');
  } finally {
    await h.close();
    h.dispose();
  }
});

test('a stale revision is a 409 that touches neither the document nor a key file', async () => {
  const h = await harness();
  try {
    const profiles = await defaultsWithSecrets(h);
    const put = await call(h.baseUrl, 'PUT', '/', { body: { expectedRevision: 'missing', profiles } });
    assert.equal(put.status, 200, put.text);
    const before = readFileSync(h.settingsPath);

    const stale = await call(h.baseUrl, 'PUT', '/', {
      body: {
        expectedRevision: 'missing',
        profiles: [{
          id: 'third', protocol: 'anthropic', baseUrl: 'http://third.example.test', model: 'third-model', secret: STALE_SECRET,
        }],
      },
    });
    assert.equal(stale.status, 409, stale.text);
    assert.equal(stale.json.error.code, 'REVISION_CONFLICT');
    assert.equal(stale.json.error.details.currentRevision, put.json.revision);
    assert.deepEqual(readFileSync(h.settingsPath), before, 'the document bytes are unchanged');
    assert.equal(
      existsSync(path.join(h.home, '.config', 'cloudpit', 'inference-keys', 'third.key')),
      false,
      'a refused save writes no key file',
    );
    assert.equal(stale.text.includes(STALE_SECRET), false);
  } finally {
    await h.close();
    h.dispose();
  }
});

test('unknown fields and runtime-invalid values are refused without writing anything', async () => {
  const h = await harness();
  try {
    const unknownTop = await call(h.baseUrl, 'PUT', '/', {
      body: { expectedRevision: 'missing', profiles: [], bogus: true },
    });
    assert.equal(unknownTop.status, 400, unknownTop.text);
    assert.equal(unknownTop.json.error.code, 'UNKNOWN_FIELD');

    const unknownProfile = await call(h.baseUrl, 'PUT', '/', {
      body: {
        expectedRevision: 'missing',
        profiles: [{
          id: 'default', protocol: 'anthropic', baseUrl: 'http://x.test', model: 'm',
          secret: DEFAULT_SECRET, bogus: 1,
        }],
      },
    });
    assert.equal(unknownProfile.status, 400, unknownProfile.text);
    assert.equal(unknownProfile.json.error.code, 'UNKNOWN_FIELD');

    // The runtime validator's own rule: a temperature above 2 is refused by readNumber.
    const invalidTemperature = await call(h.baseUrl, 'PUT', '/', {
      body: {
        expectedRevision: 'missing',
        profiles: [{
          id: 'default', protocol: 'anthropic', baseUrl: 'http://x.test', model: 'm',
          temperature: 5, secret: DEFAULT_SECRET,
        }],
      },
    });
    assert.equal(invalidTemperature.status, 400, invalidTemperature.text);
    assert.equal(invalidTemperature.json.error.code, 'profile-invalid');

    const invalidEnum = await call(h.baseUrl, 'PUT', '/', {
      body: {
        expectedRevision: 'missing',
        profiles: [{
          id: 'default', protocol: 'anthropic', baseUrl: 'http://x.test', model: 'm',
          capabilities: { structuredOutput: 'xml' }, secret: DEFAULT_SECRET,
        }],
      },
    });
    assert.equal(invalidEnum.status, 400, invalidEnum.text);
    assert.equal(invalidEnum.json.error.code, 'profile-invalid');

    assert.equal(existsSync(h.settingsPath), false, 'no refused save created the document');
    assert.equal(
      existsSync(path.join(h.home, '.config', 'cloudpit', 'inference-keys')),
      false,
      'no refused save created a key file',
    );
  } finally {
    await h.close();
    h.dispose();
  }
});

test('a blank secret keeps the stored key file and If-Match proves the revision', async () => {
  const h = await harness();
  try {
    const profiles = await defaultsWithSecrets(h);
    const created = await call(h.baseUrl, 'PUT', '/', { body: { expectedRevision: 'missing', profiles } });
    assert.equal(created.status, 200, created.text);
    const keyFile = path.join(h.home, '.config', 'cloudpit', 'inference-keys', 'default.key');
    assert.equal(readFileSync(keyFile, 'utf8'), DEFAULT_SECRET);

    // The panel sends the reading back without the write-only secret; the key survives.
    const saved = await call(h.baseUrl, 'PUT', '/', {
      body: { profiles: created.json.profiles.map((profile: any) => ({ ...profile, secret: '' })) },
      headers: { 'if-match': created.headers.etag as string },
    });
    assert.equal(saved.status, 200, saved.text);
    assert.equal(readFileSync(keyFile, 'utf8'), DEFAULT_SECRET);
    for (const profile of saved.json.profiles as any[]) {
      assert.deepEqual(profile.credential, { set: true, masked: '••••••' });
    }
    assert.equal(saved.text.includes(DEFAULT_SECRET), false);

    // A save with neither the body's expectedRevision nor If-Match is refused.
    const missingProof = await call(h.baseUrl, 'PUT', '/', { body: { profiles: [] } });
    assert.equal(missingProof.status, 400, missingProof.text);
    assert.equal(missingProof.json.error.code, 'VERSION_REQUIRED');
  } finally {
    await h.close();
    h.dispose();
  }
});

test('/test makes exactly one completion for a stored profile and writes no report/task/session', async () => {
  const h = await harness();
  try {
    const profiles = await defaultsWithSecrets(h);
    const put = await call(h.baseUrl, 'PUT', '/', { body: { expectedRevision: 'missing', profiles } });
    assert.equal(put.status, 200, put.text);
    const before = filesUnder(h.home);

    const probe = await call(h.baseUrl, 'POST', '/test', { body: { profileId: 'default' } });
    assert.equal(probe.status, 200, probe.text);
    assert.equal(probe.json.ok, true);
    assert.equal(probe.json.profileId, 'default');
    assert.equal(probe.json.protocol, 'anthropic');
    assert.equal(probe.json.model, 'claude-sonnet-5-5');
    assert.equal(probe.json.stopReason, 'end_turn');
    assert.equal(typeof probe.json.latencyMs, 'number');
    assert.deepEqual(probe.json.usage, { inputTokens: 5, outputTokens: 1 });
    assert.equal(h.completions.length, 1, 'exactly one completion');
    assert.equal(h.completions[0]?.maxOutputTokens, 8);
    assert.equal(h.completions[0]?.config.model, 'claude-sonnet-5-5');
    assert.equal(probe.text.includes(DEFAULT_SECRET), false);
    assert.equal(probe.text.includes(h.settingsPath), false);
    assert.equal(probe.text.includes('inference-keys'), false);
    assert.deepEqual(filesUnder(h.home), before, 'the probe writes no report, task or session');

    // A profile the document does not declare is the runtime's own typed refusal.
    const unknown = await call(h.baseUrl, 'POST', '/test', { body: { profileId: 'no-such-profile' } });
    assert.equal(unknown.status, 200, unknown.text);
    assert.equal(unknown.json.ok, false);
    assert.equal(unknown.json.code, 'profile-not-found');
    assert.equal(h.completions.length, 1, 'a refused profile makes no upstream call');
  } finally {
    await h.close();
    h.dispose();
  }
});

test('/test probes a draft profile without creating the document or a key file', async () => {
  const h = await harness();
  try {
    const probe = await call(h.baseUrl, 'POST', '/test', {
      body: {
        profile: {
          id: 'probe', protocol: 'anthropic', baseUrl: 'http://probe.example.test',
          model: 'probe-model', secret: PROBE_SECRET,
        },
      },
    });
    assert.equal(probe.status, 200, probe.text);
    assert.equal(probe.json.ok, true);
    assert.equal(probe.json.profileId, 'probe');
    assert.equal(probe.json.model, 'probe-model');
    assert.equal(h.completions.length, 1);
    assert.equal(probe.text.includes(PROBE_SECRET), false);
    assert.equal(existsSync(path.join(h.home, '.config')), false, 'a draft probe writes nothing');
  } finally {
    await h.close();
    h.dispose();
  }
});

test('/test returns the typed code on failure and never a key or a path', async () => {
  const h = await harness({
    completion: async () => { throw new LlmClientError('timeout', 'the upstream call timed out'); },
  });
  try {
    const probe = await call(h.baseUrl, 'POST', '/test', {
      body: {
        profile: {
          id: 'probe', protocol: 'anthropic', baseUrl: 'http://probe.example.test',
          model: 'probe-model', secret: PROBE_SECRET,
        },
      },
    });
    assert.equal(probe.status, 200, probe.text);
    assert.equal(probe.json.ok, false);
    assert.equal(probe.json.code, 'upstream-timeout');
    assert.equal(probe.text.includes(PROBE_SECRET), false);
    assert.equal(probe.text.includes(h.settingsPath), false);
    assert.equal(probe.text.includes('inference-keys'), false);

    const unknownProfile = await call(h.baseUrl, 'POST', '/test', { body: { profileId: 'no-such-profile' } });
    assert.equal(unknownProfile.status, 200, unknownProfile.text);
    assert.equal(unknownProfile.json.ok, false);
    assert.equal(unknownProfile.json.code, 'profile-invalid', 'the explicit document is absent, so the runtime fails closed');
    assert.equal(h.completions.length, 1, 'a refused profile made no upstream call');
  } finally {
    await h.close();
    h.dispose();
  }
});

test('the reading reports the legacy gateway only while it is in effect (explicit paths shadow it)', async () => {
  const fallback = await harness({ explicit: false });
  try {
    writeLegacyGateway(fallback);
    const read = await call(fallback.baseUrl, 'GET', '/');
    assert.equal(read.status, 200, read.text);
    assert.equal(read.json.source, 'legacy');
    assert.equal(read.json.revision, 'missing');
    assert.equal(read.json.legacy.present, true);
    assert.equal(read.json.legacy.complete, true);
    assert.equal(read.json.legacy.profile.baseUrl, 'http://legacy.example.test/v1');
    assert.ok(
      (read.json.warnings as string[]).some((warning) => warning.includes('legacy reply-suggestions gateway is in effect')),
      'the operator is told which source is in effect',
    );
    assert.equal(read.text.includes('legacy-gateway-key'), false);
    assert.equal(existsSync(fallback.settingsPath), false, 'reporting the legacy source writes nothing');
  } finally {
    await fallback.close();
    fallback.dispose();
  }

  const explicit = await harness();
  try {
    writeLegacyGateway(explicit);
    const read = await call(explicit.baseUrl, 'GET', '/');
    assert.equal(read.status, 200, read.text);
    assert.equal(read.json.source, 'none', 'an explicitly named document wins, even when absent');
    assert.equal(read.json.legacy.present, true, 'the legacy reading is still reported for information');
    assert.equal(existsSync(explicit.settingsPath), false);
  } finally {
    await explicit.close();
    explicit.dispose();
  }
});
