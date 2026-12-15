import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { InferenceError, InferenceSettingsReader } from '@/modules/llm-gateway/index.js';

/**
 * The v2 settings reader: exactly two fixed profiles, protocol-derived capabilities,
 * the token gate and credential opacity (THSR-010).
 */

function tempHome(t: { after: (fn: () => void) => void }): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'inference-profile-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

function documentText(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    schema: 'inference-settings/v2',
    provider: { protocol: 'openai', baseUrl: 'http://gateway.invalid' },
    profiles: {
      default: {
        model: 'model-default', timeoutMs: 5000, maxOutputTokens: 2000, temperature: 0.3,
        budget: { callsPerMinute: 30, callsPerDay: 3000 },
      },
      'task-history': {
        model: 'model-task-history', timeoutMs: 300000, maxOutputTokens: 8000, temperature: 0.2,
        batchSize: 4, maxSectionChars: 4000,
        budget: { callsPerMinute: 10, callsPerDay: 100, maxOutputTokensPerRun: 50000 },
      },
    },
    ...overrides,
  });
}

function writeToken(home: string): void {
  const tokenPath = path.join(home, '.config', 'cloudpit', 'inference.token');
  fs.mkdirSync(path.dirname(tokenPath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(tokenPath, 'sk-shared-token', { mode: 0o600 });
}

function armedReader(
  t: { after: (fn: () => void) => void },
  text: string = documentText(),
  options: { token?: boolean } = {},
): InferenceSettingsReader {
  const home = tempHome(t);
  if (options.token !== false) writeToken(home);
  const file = path.join(home, 'inference.settings.json');
  fs.writeFileSync(file, text);
  return new InferenceSettingsReader({ homeDir: home, settingsPath: file, env: {} });
}

test('the reader resolves exactly default and task-history and never reveals the token', (t) => {
  const reader = armedReader(t);
  assert.deepEqual(reader.profileIds(), ['default', 'task-history']);

  const taskHistory = reader.resolve('task-history');
  assert.equal(taskHistory.id, 'task-history');
  assert.equal(taskHistory.protocol, 'openai');
  assert.equal(taskHistory.model, 'model-task-history');
  assert.equal(taskHistory.batchSize, 4);
  assert.equal(taskHistory.maxSectionChars, 4000);
  assert.equal(taskHistory.hasCapability('json-schema'), false, 'OpenAI gets the json-mode hint, not json-schema');
  assert.equal(taskHistory.hasCapability('structured-output'), true);

  const defaultProfile = reader.resolve('default');
  assert.equal(defaultProfile.model, 'model-default');
  assert.equal(defaultProfile.batchSize, undefined, 'the batch plan belongs to the report profile only');

  const provenance = taskHistory.toProvenance({ promptVersion: 'p1', schemaVersion: 's1' });
  assert.deepEqual(provenance, {
    profileId: 'task-history', protocol: 'openai', model: 'model-task-history', promptVersion: 'p1', schemaVersion: 's1',
  });
  const printed = JSON.stringify(provenance);
  assert.equal(printed.includes('sk-shared-token'), false);
  assert.equal(JSON.stringify(taskHistory).includes('sk-shared-token'), false);
});

test('an Anthropic provider derives prompt-only structured output', (t) => {
  const text = documentText({ provider: { protocol: 'anthropic', baseUrl: 'http://gateway.invalid' } });
  const reader = armedReader(t, text);
  assert.equal(reader.resolve('default').structuredOutputMode, 'prompt-only');
  assert.equal(reader.resolve('default').hasCapability('json-schema'), false);
});

test('an unknown id and a malformed document fail closed with stable codes', (t) => {
  const reader = armedReader(t);
  assert.throws(() => reader.resolve('third'), (error: unknown) =>
    error instanceof InferenceError && error.code === 'profile-not-found');

  const malformed = armedReader(t, JSON.stringify({ schema: 'inference-settings/v2', provider: { protocol: 'anthropic' } }));
  assert.throws(() => malformed.resolve('default'), (error: unknown) =>
    error instanceof InferenceError && error.code === 'profile-invalid');

  const notJson = armedReader(t, '{ not json');
  assert.throws(() => notJson.resolve('default'), (error: unknown) =>
    error instanceof InferenceError && error.code === 'profile-invalid');

  const thirdProfile = JSON.parse(documentText()) as Record<string, any>;
  thirdProfile.profiles.third = thirdProfile.profiles.default;
  const extra = armedReader(t, JSON.stringify(thirdProfile));
  assert.throws(() => extra.resolve('default'), (error: unknown) =>
    error instanceof InferenceError && error.code === 'profile-invalid', 'a third profile id is refused');
});

test('no document and no token are both profile-unconfigured', (t) => {
  const home = tempHome(t);
  const missing = new InferenceSettingsReader({ homeDir: home, settingsPath: path.join(home, 'absent.json'), env: {} });
  assert.throws(() => missing.resolve('default'), (error: unknown) =>
    error instanceof InferenceError && error.code === 'profile-unconfigured');
  const snapshot = missing.readSettings();
  assert.equal(snapshot.configured, false);
  assert.equal(snapshot.revision, 'missing');
  assert.equal(snapshot.tokenSet, false);
  assert.deepEqual(Object.keys(snapshot.profiles).sort(), ['default', 'task-history']);

  const reader = armedReader(t, documentText(), { token: false });
  assert.throws(() => reader.resolve('default'), (error: unknown) =>
    error instanceof InferenceError && error.code === 'profile-unconfigured', 'a document without a token cannot resolve');
  assert.equal(reader.readSettings().tokenSet, false, 'the reading still reports the token state');
});

test('capability checks refuse over-ceiling output and over-window input', (t) => {
  const reader = armedReader(t, documentText({ provider: { protocol: 'anthropic', baseUrl: 'http://gateway.invalid' } }));
  const defaultProfile = reader.resolve('default');
  assert.throws(() => defaultProfile.checkRequest({ system: '', user: 'x', maxOutputTokens: 9000 }), (error: unknown) =>
    error instanceof InferenceError && error.code === 'capability-missing');
  assert.throws(() => defaultProfile.checkRequest({ system: 'x'.repeat(900_000), user: '' }), (error: unknown) =>
    error instanceof InferenceError && error.code === 'capability-missing');
  // `json` on a prompt-only profile is allowed: the client falls back to the prompt.
  assert.doesNotThrow(() => defaultProfile.checkRequest({ system: '', user: 'x', responseFormat: 'json' }));
  // The OpenAI table has a higher output ceiling than the Anthropic one.
  const openai = armedReader(t).resolve('default');
  assert.doesNotThrow(() => openai.checkRequest({ system: '', user: 'x', maxOutputTokens: 9000 }));
});
