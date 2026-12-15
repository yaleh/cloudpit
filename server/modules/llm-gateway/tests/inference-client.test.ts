import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  GatewayInferenceClient,
  InferenceBudgetGuard,
  InferenceError,
  InferenceProfileRegistry,
  LlmClientError,
} from '@/modules/llm-gateway/index.js';
import type { LlmCompletion, LlmCompletionRequest } from '@/modules/llm-gateway/index.js';

/**
 * `GatewayInferenceClient`: capability selection, prompt-only fallback, budget refusal
 * BEFORE the upstream call, provenance and upstream error mapping (THSR-006 AC3/AC4/AC5).
 */

type Harness = { client: GatewayInferenceClient; sent: LlmCompletionRequest[]; home: string };

function harness(
  t: { after: (fn: () => void) => void },
  capabilities: Record<string, unknown>,
  budget: Record<string, unknown>,
  completion: (request: LlmCompletionRequest) => Promise<LlmCompletion> = async () => ({
    text: '{"ok":true}', inputTokens: 1, outputTokens: 2, stopReason: 'stop', truncated: false,
  }),
): Harness {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'inference-client-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.writeFileSync(path.join(home, 'key.txt'), 'sk-client\n', { mode: 0o600 });
  const file = path.join(home, 'inference.settings.json');
  fs.writeFileSync(file, JSON.stringify({
    schema: 'inference-settings/v1',
    profiles: {
      'task-history': {
        protocol: 'openai',
        baseUrl: 'http://gateway.invalid',
        model: 'model-a',
        apiKeyFile: '~/key.txt',
        budget,
        capabilities,
      },
    },
  }));
  const registry = new InferenceProfileRegistry({ homeDir: home, settingsPath: file, env: {}, legacySettingsPath: null });
  const sent: LlmCompletionRequest[] = [];
  const client = new GatewayInferenceClient({
    registry,
    budget: new InferenceBudgetGuard(),
    complete: async (request) => { sent.push(request); return completion(request); },
  });
  return { client, sent, home };
}

test('json-mode sends the wire hint and reports provenance', async (t) => {
  const { client, sent } = harness(
    t,
    { structuredOutput: 'json-mode', maxContextTokens: 100000, maxOutputTokens: 8192, longInput: true },
    { callsPerMinute: 30, callsPerDay: 3000, maxOutputTokensPerRun: 100000 },
  );
  const completion = await client.complete('task-history', {
    system: 'system', user: '{}', responseFormat: 'json', runId: 'run-1', promptVersion: 'p1', schemaVersion: 's1',
  });
  assert.equal(completion.text, '{"ok":true}');
  assert.deepEqual(completion.provenance, {
    profileId: 'task-history', protocol: 'openai', model: 'model-a', promptVersion: 'p1', schemaVersion: 's1',
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.wire?.responseFormat, 'json');
});

test('prompt-only falls back to the prompt and sends no wire hint', async (t) => {
  const { client, sent } = harness(
    t,
    { structuredOutput: 'prompt-only', maxContextTokens: 100000, maxOutputTokens: 8192, longInput: true },
    { callsPerMinute: 30, callsPerDay: 3000, maxOutputTokensPerRun: 100000 },
  );
  await client.complete('task-history', { system: 'system', user: '{}', responseFormat: 'json' });
  assert.equal(sent[0]?.wire, undefined);
  assert.match(sent[0]?.system ?? '', /JSON object/);
});

test('an over-budget call is refused before the upstream seam is reached', async (t) => {
  const { client, sent } = harness(
    t,
    { structuredOutput: 'json-mode', maxContextTokens: 100000, maxOutputTokens: 8192, longInput: true },
    { callsPerMinute: 1, callsPerDay: 100, maxOutputTokensPerRun: 100000 },
  );
  await client.complete('task-history', { system: 's', user: '{}', responseFormat: 'json' });
  await assert.rejects(
    () => client.complete('task-history', { system: 's', user: '{}', responseFormat: 'json' }),
    (error: unknown) => error instanceof InferenceError && error.code === 'budget-exceeded',
  );
  assert.equal(sent.length, 1, 'the refused call made no upstream request');
});

test('the per-run output-token ceiling refuses a later call', async (t) => {
  const { client, sent } = harness(
    t,
    { structuredOutput: 'json-mode', maxContextTokens: 100000, maxOutputTokens: 8192, longInput: true },
    { callsPerMinute: 30, callsPerDay: 3000, maxOutputTokensPerRun: 10 },
    async () => ({ text: '{}', inputTokens: 1, outputTokens: 10, stopReason: 'stop', truncated: false }),
  );
  await client.complete('task-history', { system: 's', user: '{}', responseFormat: 'json', runId: 'run-1' });
  await assert.rejects(
    () => client.complete('task-history', { system: 's', user: '{}', responseFormat: 'json', runId: 'run-1' }),
    (error: unknown) => error instanceof InferenceError && error.code === 'budget-exceeded',
  );
  assert.equal(sent.length, 1);
});

test('a capability refusal happens before the upstream seam', async (t) => {
  const { client, sent } = harness(
    t,
    { structuredOutput: 'json-mode', maxContextTokens: 1000, maxOutputTokens: 100, longInput: false },
    { callsPerMinute: 30, callsPerDay: 3000, maxOutputTokensPerRun: 100000 },
  );
  await assert.rejects(
    () => client.complete('task-history', { system: 's', user: '{}', responseFormat: 'json' }, { maxOutputTokens: 9999 }),
    (error: unknown) => error instanceof InferenceError && error.code === 'capability-missing',
  );
  await assert.rejects(
    () => client.complete('task-history', { system: 'x'.repeat(8000), user: '{}', responseFormat: 'json' }),
    (error: unknown) => error instanceof InferenceError && error.code === 'capability-missing',
  );
  assert.equal(sent.length, 0, 'a capability refusal makes no upstream request');
});

test('a transport failure becomes a stable upstream code', async (t) => {
  const { client } = harness(
    t,
    { structuredOutput: 'json-mode', maxContextTokens: 100000, maxOutputTokens: 8192, longInput: true },
    { callsPerMinute: 30, callsPerDay: 3000, maxOutputTokensPerRun: 100000 },
    async () => { throw new LlmClientError('http', 'upstream returned HTTP 500', 500); },
  );
  await assert.rejects(
    () => client.complete('task-history', { system: 's', user: '{}', responseFormat: 'json' }),
    (error: unknown) => error instanceof InferenceError && error.code === 'upstream-http',
  );
});
