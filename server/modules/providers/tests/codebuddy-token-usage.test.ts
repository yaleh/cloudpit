/**
 * codebuddy live `token_budget` + historical token usage.
 *
 * Pins the two usage chains this task mounts:
 *
 *   · the ACP normalizer APPENDS a composer-facing `token_budget` frame to every
 *     nonzero `usage_update` (the legacy `status:'usage'` frame stays), drops
 *     the first-turn `used:0` placeholder, and only falls back to a declared
 *     context window when the frame omits `size`;
 *   · `CodebuddyTokenUsageProvider.readSessionUsage()` aggregates a session's
 *     transcript (`model-usage` for the session spend, `context-usage` for the
 *     newest occupancy) and answers `unsupported` — never a fabricated zero —
 *     when there is no usage row at all.
 *
 * Everything runs against the committed transcript fixture / throwaway files;
 * no real `codebuddy` install is needed.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/codebuddy-token-usage.test.ts
 */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  CODEBUDDY_DEFAULT_CONTEXT_WINDOW,
  normalizeCodebuddyAcpUpdate,
} from '@/modules/providers/list/codebuddy/acp/codebuddy-acp-normalize.js';
import { CodebuddyTokenUsageProvider } from '@/modules/providers/list/codebuddy/codebuddy-token-usage.provider.js';
import '@/modules/providers/provider.registry.js';
import { providerRegistry } from '@/modules/providers/provider.registry.js';
import { providerCapabilitiesService } from '@/modules/providers/services/provider-capabilities.service.js';
import { createProviderTokenUsageService } from '@/modules/providers/services/provider-token-usage.service.js';
import { readTextFileTail } from '@/shared/fs-bytes.js';
import type {
  ProviderTokenUsageDependencies,
  ProviderTokenUsageReading,
  ProviderTokenUsageSession,
} from '@/shared/interfaces.js';

const TEST_DIRECTORY = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_PATH = path.join(TEST_DIRECTORY, 'fixtures', 'codebuddy-transcript-rows.jsonl');

const normalizeOptions = (extra: { contextWindow?: number | null } = {}) => ({
  sessionId: 'app-session',
  providerSessionId: 'cb-fixture-session',
  blockKey: 'turn-1',
  ...extra,
});

const usageUpdate = (used: number, size?: number) => ({
  sessionUpdate: 'usage_update',
  used,
  ...(size === undefined ? {} : { size }),
});

const tokenBudgetFrames = (frames: ReturnType<typeof normalizeCodebuddyAcpUpdate>) =>
  frames.filter((frame) => frame.kind === 'status' && frame.text === 'token_budget');

const statusUsageFrames = (frames: ReturnType<typeof normalizeCodebuddyAcpUpdate>) =>
  frames.filter((frame) => frame.kind === 'status' && frame.status === 'usage');

type TokenBudget = {
  used: number;
  total: number;
  inputTokens: number;
  outputTokens: number;
  breakdown: { input: number; output: number };
};

const budgetOf = (frames: ReturnType<typeof normalizeCodebuddyAcpUpdate>): TokenBudget => {
  const [frame] = tokenBudgetFrames(frames);
  assert.ok(frame, 'the frame must carry a token_budget budget');
  return frame.tokenBudget as TokenBudget;
};

const createDependencies = (overrides: Partial<ProviderTokenUsageDependencies> = {}): ProviderTokenUsageDependencies => ({
  getHomeDirectory: () => '/nonexistent-home',
  getOpenCodeDatabasePath: () => '/nonexistent/db',
  fileExists: () => true,
  readDirectory: async () => [],
  readTextFile: (filePath) => readFile(filePath, 'utf8'),
  readTextFileTail,
  getClaudeContextWindow: () => undefined,
  ...overrides,
});

const fixtureSession = (overrides: Partial<ProviderTokenUsageSession> = {}): ProviderTokenUsageSession => ({
  session_id: 'app-session',
  provider: 'codebuddy',
  provider_session_id: 'cb-fixture-session',
  project_path: '/tmp/cbperm',
  jsonl_path: FIXTURE_PATH,
  model: 'hy4std',
  ...overrides,
});

test('AC1: used:0 keeps the legacy usage frame and never emits token_budget; a nonzero frame emits one', () => {
  const zero = normalizeCodebuddyAcpUpdate(usageUpdate(0, 960000), normalizeOptions());
  assert.equal(tokenBudgetFrames(zero).length, 0, 'used:0 is the "no reading yet" placeholder');
  assert.equal(statusUsageFrames(zero).length, 1, 'the legacy status:usage frame must stay');

  const reading = normalizeCodebuddyAcpUpdate(usageUpdate(58_344, 960_000), normalizeOptions());
  assert.equal(tokenBudgetFrames(reading).length, 1);
  assert.equal(statusUsageFrames(reading).length, 1, 'the token_budget frame is appended, not substituted');
  const budget = budgetOf(reading);
  assert.equal(budget.used, 58_344);
  assert.equal(budget.total, 960_000);
  assert.equal(budget.breakdown.input + budget.breakdown.output, budget.used);
});

test('AC2: a frame without size falls back to the model context window and does not fabricate full occupancy', () => {
  const defaulted = normalizeCodebuddyAcpUpdate(usageUpdate(58_344), normalizeOptions());
  const defaultBudget = budgetOf(defaulted);
  assert.equal(defaultBudget.total, CODEBUDDY_DEFAULT_CONTEXT_WINDOW);
  assert.ok(defaultBudget.total > 0, 'total must be a real window');
  assert.notEqual(defaultBudget.used / defaultBudget.total, 1, 'the fallback must not report a full window');

  // The caller can supply the model catalog's `_meta.maxInputTokens`; that
  // reading wins over the measured default.
  const modelled = normalizeCodebuddyAcpUpdate(usageUpdate(58_344), normalizeOptions({ contextWindow: 1_048_576 }));
  const modelBudget = budgetOf(modelled);
  assert.equal(modelBudget.total, 1_048_576);
  assert.notEqual(modelBudget.used / modelBudget.total, 1);
});

test('AC3: three turns each emit exactly one token_budget carrying that turn\'s own used', () => {
  const usedPerTurn = [11_288, 12_068, 12_132];
  const seen: number[] = [];
  for (const used of usedPerTurn) {
    const frames = normalizeCodebuddyAcpUpdate(usageUpdate(used, 200_000), normalizeOptions());
    assert.equal(tokenBudgetFrames(frames).length, 1, `turn used=${used} must emit exactly one budget frame`);
    const budget = budgetOf(frames);
    assert.equal(budget.used, used, 'the frame must not substitute a session-cumulative total');
    assert.equal(budget.total, 200_000);
    seen.push(budget.used);
  }
  assert.deepEqual(seen, usedPerTurn);
});

test('AC4: readSessionUsage aggregates model-usage rows and the last context-usage from the fixture', async () => {
  const provider = new CodebuddyTokenUsageProvider();
  const reading = await provider.readSessionUsage(fixtureSession(), createDependencies());

  assert.equal(reading.unsupported, undefined);
  // Fixture rows: model-usage 10/5 and 7/3, last context-usage 58,344.
  assert.deepEqual(reading.sessionSpend, { inputTokens: 17, outputTokens: 8, totalTokens: 25 });
  assert.deepEqual(reading.contextOccupancy, {
    used: 58_344,
    total: CODEBUDDY_DEFAULT_CONTEXT_WINDOW,
  });
  assert.equal(reading.used, 58_344);
  assert.equal(reading.total, CODEBUDDY_DEFAULT_CONTEXT_WINDOW);
  assert.equal(reading.observedAt, '2026-12-10T12:00:07.000Z');
});

test('AC4: a model catalog window is used for the historical occupancy total', async () => {
  const provider = new CodebuddyTokenUsageProvider({
    resolveModelContextWindow: (modelId) => (modelId === 'hy4std' ? 1_048_576 : undefined),
  });
  const reading = await provider.readSessionUsage(fixtureSession(), createDependencies());
  assert.deepEqual(reading.contextOccupancy, { used: 58_344, total: 1_048_576 });
});

test('AC4: a transcript with no usage row is unsupported, not a fabricated zero spend', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'codebuddy-token-usage-empty-'));
  const transcript = path.join(directory, 'cb-fixture-session.jsonl');
  try {
    await writeFile(transcript, `${JSON.stringify({
      type: 'message',
      role: 'user',
      content: [{ type: 'input_text', text: 'hello' }],
    })}\n`);

    const reading = await new CodebuddyTokenUsageProvider()
      .readSessionUsage(fixtureSession({ jsonl_path: transcript }), createDependencies());

    assert.equal(reading.unsupported, true);
    assert.equal(reading.sessionSpend, undefined, 'no spend snapshot may be invented');
    assert.equal(reading.contextOccupancy, undefined, 'no occupancy may be invented');
    assert.equal(reading.inputTokens, 0);
    assert.equal(reading.outputTokens, 0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('AC4: a missing transcript is unsupported', async () => {
  const reading = await new CodebuddyTokenUsageProvider().readSessionUsage(
    fixtureSession({ jsonl_path: '/nonexistent/cb-fixture-session.jsonl', project_path: null }),
    createDependencies({ fileExists: () => false, readDirectory: async () => [] }),
  );
  assert.equal(reading.unsupported, true);
});

test('AC5: the /token-usage service returns the codebuddy reading and supportsTokenUsage matches', async () => {
  const service = createProviderTokenUsageService({
    getSessionById: () => ({
      session_id: 'app-session',
      provider: 'codebuddy',
      provider_session_id: 'cb-fixture-session',
      project_path: '/tmp/cbperm',
      jsonl_path: FIXTURE_PATH,
      custom_name: null,
      name_source: 'derived',
      model: 'hy4std',
      effort: null,
      permission_mode: null,
      forked_from_session_id: null,
      isArchived: 0,
      created_at: '2026-12-10T00:00:00.000Z',
      updated_at: '2026-12-10T00:00:00.000Z',
    }),
  });

  const reading: ProviderTokenUsageReading = await service.getSessionTokenUsage('app-session');
  assert.equal(reading.unsupported, undefined);
  assert.deepEqual(reading.sessionSpend, { inputTokens: 17, outputTokens: 8, totalTokens: 25 });
  assert.equal(reading.contextOccupancy?.used, 58_344);

  // The capability row's claim and the mounted facet agree: the provider id
  // resolves to a real reader, and the row says usage is supported.
  assert.equal(providerCapabilitiesService.getProviderCapabilities('codebuddy').supportsTokenUsage, true);
  assert.ok(providerRegistry.resolveProvider('codebuddy').tokenUsage);
});
