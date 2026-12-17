import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  GatewayInferenceClient,
  InferenceBudgetGuard,
  InferenceError,
  InferenceSettingsReader,
  LlmClientError,
} from '@/modules/llm-gateway/index.js';
import type { LlmCompletion, LlmCompletionRequest } from '@/modules/llm-gateway/index.js';

/**
 * `GatewayInferenceClient` over the v2 document: protocol-derived structured output,
 * prompt-only fallback, budget refusal BEFORE the upstream call, provenance and upstream
 * error mapping (THSR-010).
 */

const TOKEN = 'sk-client-token';

type Harness = { client: GatewayInferenceClient; sent: LlmCompletionRequest[]; home: string };

/** Writes one v2 document + token for a temporary home; `protocol` decides the capability table. */
function writeSettings(home: string, protocol: 'anthropic' | 'openai', budget: Record<string, unknown>): string {
  const file = path.join(home, 'inference.settings.json');
  fs.writeFileSync(file, JSON.stringify({
    schema: 'inference-settings/v2',
    provider: { protocol, baseUrl: 'http://gateway.invalid' },
    profiles: {
      default: { model: 'model-a', timeoutMs: 5000, maxOutputTokens: 2000, temperature: 0.3, budget: { callsPerMinute: 30, callsPerDay: 3000 } },
      'task-history': {
        model: 'model-a', timeoutMs: 5000, maxOutputTokens: 2000, temperature: 0.3,
        batchSize: 4, maxSectionChars: 4000, budget,
      },
    },
  }));
  const tokenPath = path.join(home, '.config', 'cloudpit', 'inference.token');
  fs.mkdirSync(path.dirname(tokenPath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(tokenPath, TOKEN, { mode: 0o600 });
  return file;
}

function harness(
  t: { after: (fn: () => void) => void },
  protocol: 'anthropic' | 'openai',
  budget: Record<string, unknown>,
  completion: (request: LlmCompletionRequest) => Promise<LlmCompletion> = async () => ({
    text: '{"ok":true}', inputTokens: 1, outputTokens: 2, stopReason: 'stop', truncated: false,
  }),
): Harness {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'inference-client-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const file = writeSettings(home, protocol, budget);
  const reader = new InferenceSettingsReader({ homeDir: home, settingsPath: file, env: {} });
  const sent: LlmCompletionRequest[] = [];
  const client = new GatewayInferenceClient({
    reader,
    budget: new InferenceBudgetGuard(),
    complete: async (request) => { sent.push(request); return completion(request); },
  });
  return { client, sent, home };
}

test('an OpenAI provider sends the JSON response-format hint and reports provenance', async (t) => {
  const { client, sent } = harness(t, 'openai', { callsPerMinute: 30, callsPerDay: 3000, maxOutputTokensPerRun: 100000 });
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

test('an Anthropic provider has no wire hint, so the JSON instruction is appended', async (t) => {
  const { client, sent } = harness(t, 'anthropic', { callsPerMinute: 30, callsPerDay: 3000, maxOutputTokensPerRun: 100000 });
  await client.complete('task-history', { system: 'system', user: '{}', responseFormat: 'json' });
  assert.equal(sent[0]?.wire, undefined);
  assert.match(sent[0]?.system ?? '', /JSON object/);
});

test('an over-budget call is refused before the upstream seam is reached', async (t) => {
  const { client, sent } = harness(t, 'openai', { callsPerMinute: 1, callsPerDay: 100, maxOutputTokensPerRun: 100000 });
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
    'openai',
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
  const { client, sent } = harness(t, 'anthropic', { callsPerMinute: 30, callsPerDay: 3000, maxOutputTokensPerRun: 100000 });
  await assert.rejects(
    () => client.complete('task-history', { system: 's', user: '{}', responseFormat: 'json' }, { maxOutputTokens: 9999 }),
    (error: unknown) => error instanceof InferenceError && error.code === 'capability-missing',
  );
  await assert.rejects(
    () => client.complete('task-history', { system: 'x'.repeat(900_000), user: '{}', responseFormat: 'json' }),
    (error: unknown) => error instanceof InferenceError && error.code === 'capability-missing',
  );
  assert.equal(sent.length, 0, 'a capability refusal makes no upstream request');
});

test('a transport failure becomes a stable upstream code', async (t) => {
  const { client } = harness(
    t,
    'openai',
    { callsPerMinute: 30, callsPerDay: 3000, maxOutputTokensPerRun: 100000 },
    async () => { throw new LlmClientError('http', 'upstream returned HTTP 500', 500); },
  );
  await assert.rejects(
    () => client.complete('task-history', { system: 's', user: '{}', responseFormat: 'json' }),
    (error: unknown) => error instanceof InferenceError && error.code === 'upstream-http',
  );
});
