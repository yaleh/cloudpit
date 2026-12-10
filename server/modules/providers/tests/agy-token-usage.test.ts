/**
 * agy historical token usage.
 *
 * Pins the reading `GET /api/providers/sessions/:id/token-usage` and the
 * history page both answer with: the WHOLE session's spend and the newest
 * request's occupancy, aggregated from the transcript's `PLANNER_RESPONSE`
 * rows rather than the last row's raw counters.
 *
 * The measured口径 comes from `docs/proposals/agy-token-usage-surface-2026-12.md`
 * (P0-2/D3): cache reads are folded into input (they are a subset of the
 * prompt), a cancelled/error step writes an all-zero usage block that must not
 * win the newest-request slot, and the context window is per-model
 * (`gemini-4-*` 1,048,576 vs `v4.1flash`/`v4pro`/`gpt-6-sol` 200,000), never a
 * constant.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-token-usage.test.ts
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

// Evaluating the registry module installs the provider-registry port the
// token-usage service reads through (it is no longer a static dependency).
import '@/modules/providers/provider.registry.js';
import { AgyTokenUsageProvider } from '@/modules/providers/list/agy/agy-token-usage.provider.js';
import { createProviderTokenUsageService } from '@/modules/providers/services/provider-token-usage.service.js';
import type {
  ProviderTokenUsageDependencies,
  ProviderTokenUsageReading,
  ProviderTokenUsageSession,
} from '@/shared/interfaces.js';

const TEST_DIRECTORY = path.dirname(fileURLToPath(import.meta.url));
const TRANSCRIPT_FIXTURE = path.join(TEST_DIRECTORY, 'fixtures', 'agy-transcript-rows.jsonl');

/**
 * The reader only reaches the home directory when the session row carries no
 * `jsonl_path`; every case here names its file explicitly.
 */
const DEPENDENCIES = {
  getHomeDirectory: () => '/home/example',
} as ProviderTokenUsageDependencies;

function agySession(jsonlPath: string | null, overrides: Partial<ProviderTokenUsageSession> = {}): ProviderTokenUsageSession {
  return {
    session_id: 'app-session',
    provider: 'agy',
    provider_session_id: 'conversation-1',
    project_path: null,
    jsonl_path: jsonlPath,
    model: null,
    ...overrides,
  };
}

function plannerRow(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    step_index: 1,
    source: 'MODEL',
    type: 'PLANNER_RESPONSE',
    status: 'DONE',
    created_at: '2026-12-04T01:38:26Z',
    model: 'v4.1flash',
    input_tokens: 100,
    cache_read_tokens: 0,
    output_tokens: 10,
    content: 'ok',
    ...overrides,
  };
}

async function withTranscript(
  rows: Array<Record<string, unknown> | string>,
  run: (filePath: string) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'agy-token-usage-'));
  const filePath = path.join(directory, 'transcript_full.jsonl');
  const content = rows
    .map((row) => (typeof row === 'string' ? row : JSON.stringify(row)))
    .join('\n');
  await writeFile(filePath, `${content}\n`, 'utf8');
  try {
    await run(filePath);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const readingOf = (value: ProviderTokenUsageReading | undefined): ProviderTokenUsageReading => {
  assert.ok(value, 'a transcript with usage rows must answer a reading');
  return value;
};

test('the fixture transcript aggregates whole-session spend and the newest request', async () => {
  // fixture rows: 9791/0/25, 10314/0/191, 2491/8265/85 (input/cache/output).
  const usage = readingOf(
    await new AgyTokenUsageProvider().readSessionUsage(agySession(TRANSCRIPT_FIXTURE), DEPENDENCIES),
  );

  // Session spend: input is Σ(input + cache_read), not Σ input alone — cache
  // reads are part of the prompt, which is the normalization that made the
  // raw 615-token chip under-report by 79.5x.
  assert.equal(usage.sessionSpend?.inputTokens, 9791 + 10314 + 2491 + 8265);
  assert.equal(usage.sessionSpend?.outputTokens, 25 + 191 + 85);
  assert.equal(usage.sessionSpend?.cacheReadTokens, 8265);
  assert.equal(usage.sessionSpend?.totalTokens, 30_861 + 301);

  // Newest request: the last step only, cache folded into its input.
  assert.equal(usage.lastRequest?.inputTokens, 2491 + 8265);
  assert.equal(usage.lastRequest?.outputTokens, 85);
  assert.equal(usage.lastRequest?.cacheReadTokens, 8265);

  // Occupancy is the measured `input + cache_read + output` of that step.
  assert.equal(usage.contextOccupancy?.used, 2491 + 8265 + 85);
  // The fixture's newest step is a tier-suffixed Gemini model, whose family
  // window is 1,048,576 (not the shared 160,000 default).
  assert.equal(usage.contextOccupancy?.total, 1_048_576);

  // Legacy fields keep the newest-request meaning for older consumers.
  assert.equal(usage.used, 2491 + 8265 + 85);
  assert.equal(usage.inputTokens, 2491 + 8265);
  assert.equal(usage.outputTokens, 85);
  assert.deepEqual(usage.breakdown, { input: 2491 + 8265, output: 85 });

  assert.equal(usage.observedAt, '2026-12-07T12:05:13Z');
  assert.notEqual(usage.unsupported, true);
});

test('the context window follows the newest step model, never a constant', async () => {
  // 200,000 family: v4.1flash / v4pro / gpt-6-sol.
  await withTranscript([plannerRow({ model: 'v4.1flash', input_tokens: 1_000 })], async (filePath) => {
    const usage = readingOf(
      await new AgyTokenUsageProvider().readSessionUsage(agySession(filePath), DEPENDENCIES),
    );
    assert.equal(usage.contextOccupancy?.total, 200_000);
    assert.equal(usage.total, 200_000);
  });

  // 1,048,576 family: gemini-4-hydrogen.
  await withTranscript([plannerRow({ model: 'gemini-4-hydrogen', input_tokens: 1_000 })], async (filePath) => {
    const usage = readingOf(
      await new AgyTokenUsageProvider().readSessionUsage(agySession(filePath), DEPENDENCIES),
    );
    assert.equal(usage.contextOccupancy?.total, 1_048_576);
  });

  // No model information: the declared default, and the occupancy ratio is not
  // fabricated as a full 1.0 of the window.
  const previousContextWindow = process.env.CONTEXT_WINDOW;
  process.env.CONTEXT_WINDOW = '';
  try {
    await withTranscript([plannerRow({ model: undefined, input_tokens: 1_234, output_tokens: 6 })], async (filePath) => {
      const usage = readingOf(
        await new AgyTokenUsageProvider().readSessionUsage(agySession(filePath), DEPENDENCIES),
      );
      assert.equal(usage.contextOccupancy?.total, 160_000);
      assert.notEqual(usage.contextOccupancy?.used, usage.contextOccupancy?.total);
      assert.equal(usage.contextOccupancy?.used, 1_240);
    });
  } finally {
    if (previousContextWindow === undefined) {
      delete process.env.CONTEXT_WINDOW;
    } else {
      process.env.CONTEXT_WINDOW = previousContextWindow;
    }
  }
});

test('an all-zero last step does not zero the newest-request reading', async () => {
  // The interrupted/errored shape: the final planner row reports no usage at
  // all. The session sum keeps the earlier steps and `lastRequest` /
  // `contextOccupancy` stay on the previous VALID step.
  await withTranscript([
    plannerRow({ step_index: 1, created_at: '2026-12-04T01:38:26Z', input_tokens: 100, cache_read_tokens: 50, output_tokens: 10 }),
    plannerRow({ step_index: 3, created_at: '2026-12-04T01:38:30Z', input_tokens: 0, cache_read_tokens: 0, output_tokens: 0, content: 'interrupted' }),
  ], async (filePath) => {
    const usage = readingOf(
      await new AgyTokenUsageProvider().readSessionUsage(agySession(filePath), DEPENDENCIES),
    );

    assert.equal(usage.lastRequest?.inputTokens, 150);
    assert.equal(usage.lastRequest?.outputTokens, 10);
    assert.equal(usage.contextOccupancy?.used, 160);
    assert.equal(usage.sessionSpend?.inputTokens, 150);
    assert.equal(usage.sessionSpend?.outputTokens, 10);
    // Freshness follows the last VALID step, not the zeroed tail row.
    assert.equal(usage.observedAt, '2026-12-04T01:38:26Z');
  });
});

test('a transcript without usage rows answers unsupported, not a spent-zero snapshot', async () => {
  await withTranscript([
    '{"step_index":0,"type":"USER_INPUT","status":"DONE","created_at":"2026-12-04T01:38:26Z","content":"<USER_REQUEST>hi</USER_REQUEST>"}',
    plannerRow({ input_tokens: undefined, cache_read_tokens: undefined, output_tokens: undefined }),
  ], async (filePath) => {
    const usage = await new AgyTokenUsageProvider().readSessionUsage(agySession(filePath), DEPENDENCIES);

    assert.equal(usage.unsupported, true);
    assert.equal('sessionSpend' in usage, false);
    assert.equal(usage.sessionSpend, undefined);
    assert.equal('contextOccupancy' in usage, false);
    assert.equal(usage.used, 0);
  });
});

test('the token-usage service resolves the agy reader and its session spend', async () => {
  // The service is what `GET /sessions/:id/token-usage` calls: it resolves the
  // session row, picks that provider's `tokenUsage` facet, and hands it the
  // session. This case pins the wiring end-to-end for agy.
  const service = createProviderTokenUsageService({
    getSessionById: () => ({
      session_id: 'app-session',
      provider: 'agy',
      provider_session_id: 'conversation-1',
      project_path: null,
      jsonl_path: TRANSCRIPT_FIXTURE,
      model: null,
    } as never),
  });

  const usage = await service.getSessionTokenUsage('app-session');

  assert.equal(usage.unsupported, undefined);
  assert.equal(usage.sessionSpend?.inputTokens, 30_861);
  assert.equal(usage.sessionSpend?.outputTokens, 301);
  assert.equal(usage.contextOccupancy?.used, 10_841);
  assert.equal(usage.contextOccupancy?.total, 1_048_576);
  assert.equal(usage.observedAt, '2026-12-07T12:05:13Z');
});
