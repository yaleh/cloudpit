import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ApiCredential,
  InferenceBudgetGuard,
  InferenceError,
  InferenceProfile,
} from '@/modules/llm-gateway/index.js';

/**
 * The sliding-window call budget and per-run token ceiling (THSR-006 AC5).
 */

function profile(budget: { callsPerMinute: number; callsPerDay: number; maxOutputTokensPerRun: number }): InferenceProfile {
  return new InferenceProfile(
    {
      id: 'budgeted',
      protocol: 'openai',
      baseUrl: 'http://gateway.invalid',
      model: 'm',
      apiKeyFile: 'unused',
      apiKeyVar: '',
      authScheme: '',
      timeoutMs: 5000,
      maxOutputTokens: 100,
      temperature: 0.3,
      budget,
      capabilities: { structuredOutput: 'json-mode', maxContextTokens: 1000, maxOutputTokens: 1000, longInput: true },
    },
    new ApiCredential('sk-budget'),
  );
}

test('the minute window refuses the call after the cap and reopens', () => {
  let now = 1_000_000;
  const guard = new InferenceBudgetGuard({ now: () => now });
  const target = profile({ callsPerMinute: 2, callsPerDay: 100, maxOutputTokensPerRun: 1000 });
  guard.assertAllowed(target, 'run');
  guard.recordCall(target);
  guard.assertAllowed(target, 'run');
  guard.recordCall(target);
  assert.throws(() => guard.assertAllowed(target, 'run'), (error: unknown) =>
    error instanceof InferenceError && error.code === 'budget-exceeded' && error.detail === 'calls-per-minute');
  now += 61_000;
  assert.doesNotThrow(() => guard.assertAllowed(target, 'run'));
});

test('the daily window refuses independently of the minute window', () => {
  let now = 2_000_000;
  const guard = new InferenceBudgetGuard({ now: () => now });
  const target = profile({ callsPerMinute: 100, callsPerDay: 2, maxOutputTokensPerRun: 1000 });
  guard.recordCall(target);
  now += 61_000;
  guard.recordCall(target);
  now += 61_000;
  assert.throws(() => guard.assertAllowed(target, 'run'), (error: unknown) =>
    error instanceof InferenceError && error.detail === 'calls-per-day');
});

test('the per-run output-token ceiling is per run and refuses before the next call', () => {
  const guard = new InferenceBudgetGuard({ now: () => 3_000_000 });
  const target = profile({ callsPerMinute: 100, callsPerDay: 100, maxOutputTokensPerRun: 10 });
  guard.assertAllowed(target, 'run-a');
  guard.recordOutputTokens(target, 'run-a', 10);
  assert.throws(() => guard.assertAllowed(target, 'run-a'), (error: unknown) =>
    error instanceof InferenceError && error.detail === 'output-tokens-per-run');
  assert.doesNotThrow(() => guard.assertAllowed(target, 'run-b'), 'a different run has its own ceiling');
  assert.equal(guard.runOutputTokens('budgeted', 'run-a'), 10);
});
