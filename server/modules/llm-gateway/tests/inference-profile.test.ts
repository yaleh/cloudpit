import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  InferenceError,
  InferenceProfileRegistry,
} from '@/modules/llm-gateway/index.js';

/**
 * The shared inference profile layer: document validation, precedence, capability
 * declarations and credential opacity (THSR-006 AC1).
 */

function tempDir(t: { after: (fn: () => void) => void }): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inference-profile-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function profileDocument(home: string): Record<string, unknown> {
  fs.writeFileSync(path.join(home, 'key.txt'), 'sk-shared-key\n', { mode: 0o600 });
  return {
    schema: 'inference-settings/v1',
    profiles: {
      default: {
        protocol: 'anthropic',
        baseUrl: 'http://gateway.invalid',
        model: 'model-default',
        apiKeyFile: '~/key.txt',
        authScheme: '',
        timeoutMs: 5000,
        maxOutputTokens: 2000,
        temperature: 0.3,
        budget: { callsPerMinute: 30, callsPerDay: 3000, maxOutputTokensPerRun: 100000 },
        capabilities: { structuredOutput: 'json-mode', maxContextTokens: 1000, maxOutputTokens: 2048, longInput: false },
      },
      'task-history': {
        protocol: 'openai',
        baseUrl: 'http://gateway.invalid/v1',
        model: 'model-task-history',
        apiKeyFile: '~/key.txt',
        budget: { callsPerMinute: 10, callsPerDay: 100, maxOutputTokensPerRun: 50000 },
        capabilities: { structuredOutput: 'json-schema', maxContextTokens: 200000, maxOutputTokens: 8192, longInput: true },
      },
      'prompt-only': {
        protocol: 'anthropic',
        baseUrl: 'http://gateway.invalid',
        model: 'model-prompt-only',
        apiKeyFile: '~/key.txt',
        capabilities: { structuredOutput: 'prompt-only', maxContextTokens: 200000, maxOutputTokens: 8192, longInput: true },
      },
    },
  };
}

/** Write the document at the path the registry reads (explicit env entry). */
function armedRegistry(t: { after: (fn: () => void) => void }, document: unknown): InferenceProfileRegistry {
  const home = tempDir(t);
  fs.writeFileSync(path.join(home, 'key.txt'), 'sk-shared-key\n', { mode: 0o600 });
  const file = path.join(home, 'inference.settings.json');
  fs.writeFileSync(file, typeof document === 'string' ? document : JSON.stringify(document));
  return new InferenceProfileRegistry({ homeDir: home, settingsPath: file, env: {}, legacySettingsPath: null });
}

test('the registry resolves default and task-history and never reveals the key', (t) => {
  const home = tempDir(t);
  const registry = new InferenceProfileRegistry({ homeDir: home, env: { INFERENCE_SETTINGS_PATH: path.join(home, 'inference.settings.json') } });
  fs.writeFileSync(path.join(home, 'inference.settings.json'), JSON.stringify(profileDocument(home)));
  const taskHistory = registry.resolve('task-history');
  assert.equal(taskHistory.id, 'task-history');
  assert.equal(taskHistory.protocol, 'openai');
  assert.equal(taskHistory.model, 'model-task-history');
  assert.equal(taskHistory.hasCapability('json-schema'), true);
  assert.equal(taskHistory.hasCapability('long-input'), true);
  const defaultProfile = registry.resolve('default');
  assert.equal(defaultProfile.protocol, 'anthropic');
  assert.equal(defaultProfile.hasCapability('json-schema'), false);
  assert.equal(defaultProfile.hasCapability('long-input'), false);

  const provenance = taskHistory.toProvenance({ promptVersion: 'p1', schemaVersion: 's1' });
  assert.deepEqual(provenance, { profileId: 'task-history', protocol: 'openai', model: 'model-task-history', promptVersion: 'p1', schemaVersion: 's1' });
  const printed = JSON.stringify(provenance);
  assert.equal(printed.includes('sk-shared-key'), false);
  assert.equal(printed.includes('key.txt'), false);
  assert.equal(JSON.stringify(taskHistory).includes('sk-shared-key'), false);
});

test('an unknown id and a malformed document fail closed with stable codes', (t) => {
  const registry = armedRegistry(t, profileDocument(tempDir(t)));
  assert.throws(() => registry.resolve('missing'), (error: unknown) =>
    error instanceof InferenceError && error.code === 'profile-not-found');

  const malformed = armedRegistry(t, { schema: 'inference-settings/v1', profiles: { default: { protocol: 'anthropic' } } });
  assert.throws(() => malformed.resolve('default'), (error: unknown) =>
    error instanceof InferenceError && error.code === 'profile-invalid');

  const notJson = armedRegistry(t, '{ not json');
  assert.throws(() => notJson.resolve('default'), (error: unknown) =>
    error instanceof InferenceError && error.code === 'profile-invalid');
});

test('with no document, the legacy reply-suggestions file is the default profile and other ids are unconfigured', (t) => {
  const home = tempDir(t);
  const key = path.join(home, 'legacy.key');
  fs.writeFileSync(key, 'sk-legacy\n', { mode: 0o600 });
  const legacy = path.join(home, 'reply-suggestions.settings.json');
  fs.writeFileSync(legacy, JSON.stringify({
    protocol: 'openai',
    baseUrl: 'http://legacy.invalid',
    model: 'legacy-model',
    apiKeyFile: key,
    maxOutputTokens: 1500,
  }));
  const registry = new InferenceProfileRegistry({ homeDir: home, settingsPath: null, env: {}, legacySettingsPath: legacy });
  const profile = registry.resolve('default');
  assert.equal(profile.protocol, 'openai');
  assert.equal(profile.baseUrl, 'http://legacy.invalid');
  assert.equal(profile.model, 'legacy-model');
  assert.equal(profile.structuredOutputMode, 'prompt-only');
  assert.throws(() => registry.resolve('task-history'), (error: unknown) =>
    error instanceof InferenceError && error.code === 'profile-unconfigured');

  const empty = new InferenceProfileRegistry({ homeDir: tempDir(t), settingsPath: null, env: {}, legacySettingsPath: null });
  assert.throws(() => empty.resolve('default'), (error: unknown) =>
    error instanceof InferenceError && error.code === 'profile-unconfigured');
});

test('the explicit inference document wins over the legacy gateway fields', (t) => {
  const home = tempDir(t);
  const document = profileDocument(home);
  const file = path.join(home, 'inference.settings.json');
  fs.writeFileSync(file, JSON.stringify(document));
  const legacy = path.join(home, 'reply-suggestions.settings.json');
  fs.writeFileSync(legacy, JSON.stringify({ protocol: 'anthropic', baseUrl: 'http://legacy.invalid', model: 'legacy-model', apiKeyFile: '~/key.txt' }));
  const registry = new InferenceProfileRegistry({ homeDir: home, settingsPath: file, env: {}, legacySettingsPath: legacy });
  assert.equal(registry.resolve('default').model, 'model-default');
});

test('capability checks refuse over-ceiling output, over-window input and schema-only requests', (t) => {
  const registry = armedRegistry(t, profileDocument(tempDir(t)));
  const defaultProfile = registry.resolve('default');
  assert.throws(() => defaultProfile.checkRequest({ system: '', user: 'x', maxOutputTokens: 4096 }), (error: unknown) =>
    error instanceof InferenceError && error.code === 'capability-missing');
  assert.throws(() => defaultProfile.checkRequest({ system: 'x'.repeat(5000), user: '' }), (error: unknown) =>
    error instanceof InferenceError && error.code === 'capability-missing');
  const promptOnly = registry.resolve('prompt-only');
  assert.throws(() => promptOnly.checkRequest({ system: '', user: 'x', responseFormat: 'json-schema' }), (error: unknown) =>
    error instanceof InferenceError && error.code === 'capability-missing');
  // `json` on a prompt-only profile is allowed: the client falls back to the prompt.
  assert.doesNotThrow(() => promptOnly.checkRequest({ system: '', user: 'x', responseFormat: 'json' }));
});
