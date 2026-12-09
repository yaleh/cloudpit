import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';

import { useSessionStore } from '@/modules/chat-session';
import type { NormalizedMessage } from '@/shared/types';

/**
 * One agy turn, one row per segment: live and refreshed transcripts are identical.
 *
 * OBSERVED (2026-12-09, the turn at session `fa7c8f24…` steps 2942–3015): the assistant's
 * body was drawn once BEFORE the turn's Think block and once AFTER it. The live tab had
 * one 2841-character row — every segment the driver sent, accumulated into the one
 * `blockKey` a whole turn shared — while the persisted transcript had one 2741-character
 * row. Refreshing the page dropped the realtime rows and showed the body once, which is
 * what proved the duplicate was client-side.
 *
 * BOTH SIDES ARE THE PRODUCT'S OWN. The live frames come from the shipped
 * `AgyHostDriver` driving the committed fake ACP executable; the history rows come from
 * the shipped `normalizeAgyTranscriptRow` walking the same turn's raw steps. A hand-built
 * fixture would go green while the driver or the normalizer regressed, which is exactly
 * what the falsification arms must be able to red.
 *
 * THE CONTRACT PINNED HERE:
 *
 *  1. live: the three prose steps (77-char narration, 23-char narration, the 2741-char
 *     body) are three assistant text rows, in that order;
 *  2. mixed (history fetched while the live rows are still present): the same three rows;
 *  3. reloaded (a fresh store fed only the history read): the same three rows, character
 *     for character (`JSON.stringify(before) === after`);
 *  4. the same holds when neither side draws a Think row (`ce6f8ee9f`'s shape).
 *
 * The narration steps are the real turn's shape: they narrate AND call a tool, which is
 * why the old normalization dropped them and why fixing that is what makes the reload
 * sequence match.
 */

const sessionMessages = vi.fn();

vi.mock('@/shared/api', () => ({
  api: {
    providers: {
      sessionMessages: (...args: unknown[]) => sessionMessages(...args),
      sessionTokenUsage: () => Promise.resolve({ ok: false, json: async () => ({}) }),
    },
  },
}));

const requireBuiltin = createRequire(import.meta.url);
/** The tsx loader that runs the product's server modules from this browser-lane test. */
const TSX_LOADER = requireBuiltin.resolve('tsx');
// Vitest runs with the repository root as its cwd; `import.meta.url` here is a
// vite-served URL, not a `file:` one, so the sibling server tree is addressed
// from the working directory instead.
const REPO_ROOT = process.cwd();
const SERVER_TSCONFIG = path.join(REPO_ROOT, 'server/tsconfig.json');
const NORMALIZE_PATH = path.join(
  REPO_ROOT,
  'server/modules/providers/list/agy/sessions/agy-transcript-normalize.ts',
);
const DRIVER_PATH = path.join(
  REPO_ROOT,
  'server/modules/providers/list/agy/host/agy-host-driver.provider.ts',
);
const FAKE_AGY_PATH = path.join(
  REPO_ROOT,
  'server/modules/providers/tests/fixtures/fake-agy.mjs',
);

const SID = 'agy-row-parity-session';
const NARRATION_ONE = '已确认候选 ID 空闲：`quay task view` 返回 `not found`，现在按方案 A 写入正文内容，随后用 task_get 复核完毕。';
const NARRATION_TWO = '任务对象已创建，ID 未被占用。现在写入正文。';
const BODY_PREFIX = '任务已经写入存储盘，并通过 `task_get` 核查完毕。';
const BODY = (BODY_PREFIX + '本条结论已在存储盘上复核，正文按方案 A 逐字保留。'.repeat(200)).slice(0, 2741);
const THOUGHT_ONE = '先确认候选 ID 空闲，再写入正文。';
const THOUGHT_TWO = '对象已创建，按方案 A 写正文。';
const THOUGHT_THREE = '正文已写入存储盘，用 task_get 复核。';

const BASE = Date.parse('2026-12-09T02:41:00.000Z');
const at = (offsetMs: number) => new Date(BASE + offsetMs).toISOString();

/**
 * The same turn as it sits in `transcript_full.jsonl`: each narration step carries its
 * prose, its thought AND the tool call it made; the body step carries prose and thought.
 */
const RAW_STEPS = [
  {
    step_index: 0,
    type: 'USER_INPUT',
    content: '<USER_REQUEST>say, act, say</USER_REQUEST>',
    created_at: at(0),
  },
  {
    step_index: 1,
    type: 'PLANNER_RESPONSE',
    content: NARRATION_ONE,
    thinking: THOUGHT_ONE,
    tool_calls: [{ name: 'run_command', args: { CommandLine: 'echo FAKE_AGY_SEGMENTS_ONE' } }],
    created_at: at(1000),
  },
  {
    step_index: 2,
    type: 'GENERIC',
    content: 'FAKE_AGY_SEGMENTS_ONE\r\n',
    created_at: at(1100),
  },
  {
    step_index: 3,
    type: 'PLANNER_RESPONSE',
    content: NARRATION_TWO,
    thinking: THOUGHT_TWO,
    tool_calls: [{ name: 'run_command', args: { CommandLine: 'echo FAKE_AGY_SEGMENTS_TWO' } }],
    created_at: at(3000),
  },
  {
    step_index: 4,
    type: 'GENERIC',
    content: 'FAKE_AGY_SEGMENTS_TWO\r\n',
    created_at: at(3100),
  },
  {
    step_index: 5,
    type: 'PLANNER_RESPONSE',
    content: BODY,
    thinking: THOUGHT_THREE,
    created_at: at(5000),
  },
];

/** Runs one product module under tsx and parses its JSON stdout. */
function runProductModule(code: string, argument: string): unknown {
  const stdout = execFileSync(
    process.execPath,
    ['--import', TSX_LOADER, '--input-type=module', '-e', code, argument],
    {
      cwd: REPO_ROOT,
      env: { ...process.env, TSX_TSCONFIG_PATH: SERVER_TSCONFIG },
      encoding: 'utf8',
      timeout: 60_000,
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  return JSON.parse(stdout);
}

/** Spawns the fake ACP and returns the frames the shipped driver normalized from it. */
function readLiveFrames(
  driverUrl: string,
  fakeAgyPath: string,
  commands: string[] = ['FAKE_AGY_SEGMENTS: say, act, say'],
): Array<Record<string, unknown>> {
  const code = `
process.env.JWT_SECRET = process.env.JWT_SECRET || 'agy-row-parity-test';
delete process.env.VITE_IS_PLATFORM;
const fsp = await import('node:fs/promises');
const os = await import('node:os');
const path = await import('node:path');
const { AgyHostDriver } = await import(${JSON.stringify(driverUrl)});
const sandbox = await fsp.mkdtemp(path.join(os.tmpdir(), 'agy-row-parity-'));
const binDir = path.join(sandbox, 'bin');
const homeDir = path.join(sandbox, 'home');
await fsp.mkdir(binDir, { recursive: true });
await fsp.mkdir(homeDir, { recursive: true });
process.env.HOME = homeDir;
process.env.DATABASE_PATH = path.join(homeDir, 'auth.db');
const executable = path.join(binDir, 'agy');
await fsp.copyFile(${JSON.stringify(fakeAgyPath)}, executable);
await fsp.chmod(executable, 0o755);
const launchEnv = Object.assign({}, process.env, {
  HOME: homeDir,
  PATH: binDir + path.delimiter + path.dirname(process.execPath),
});
const driver = new AgyHostDriver({
  launch: { command: executable, args: ['acp'], cwd: sandbox, env: launchEnv },
  interruptGraceMs: 500,
  closeRequestMs: 500,
});
const appSessionId = 'agy-row-parity-session';
const binding = { appSessionId: appSessionId, providerSessionId: null, state: 'idle', leases: [], lastActivityAt: Date.now(), peerName: null, detachReason: null };
const host = { hostId: 'agy-row-parity-host', provider: 'agy', mode: 'resident', state: 'idle', pid: null, startedAt: Date.now(), bindings: new Map([[appSessionId, binding]]), closeReason: null, closeDetail: null, quietDeadlineAt: null, quietWindowStartAt: null };
const frames = [];
const sink = { leaseAdded: function () {}, leaseRemoved: function () {}, activity: function () {}, identity: function () {}, exited: function () {} };
await driver.startHost(host, sink);
await driver.bind(host, binding);
const writer = { send: function (data) { frames.push(data); }, setSessionId: function () {} };
const context = { resolveProviderSessionId: function () { return null; }, resolveResumeModel: function (_s, m) { return m === null || m === undefined ? null : m; }, getProviderModels: async function () { return []; }, normalizeMessage: function (raw) { return raw; }, isProviderInstalled: async function () { return true; } };
try {
${commands.map((command) => `  await driver.run(appSessionId, { command: ${JSON.stringify(command)}, options: { cwd: '/workspace/agy-row-parity' } }, writer, context);`).join('\n')}
} finally {
  try { await driver.closeHost(host, 'user'); } catch (error) {}
  await fsp.rm(sandbox, { recursive: true, force: true });
}
process.stdout.write(JSON.stringify(frames));
`;
  return runProductModule(code, '') as Array<Record<string, unknown>>;
}

/** The history rows the shipped normalizer produces for the same raw steps. */
function readHistoryRows(
  normalizeUrl: string,
  steps: Array<Record<string, unknown>>,
): NormalizedMessage[] {
  const code = `
const { normalizeAgyTranscriptRow } = await import(${JSON.stringify(normalizeUrl)});
const steps = JSON.parse(process.argv[1]);
const rows = [];
for (const step of steps) {
  rows.push(...normalizeAgyTranscriptRow(step, {
    sessionId: 'agy-row-parity-session',
    stepIndex: step.step_index,
    timestamp: step.created_at,
  }));
}
process.stdout.write(JSON.stringify(rows));
`;
  return runProductModule(code, JSON.stringify(steps)) as NormalizedMessage[];
}

/** The same steps with every `thinking` field removed (`ce6f8ee9f`'s history shape). */
const withoutThinking = (steps: Array<Record<string, unknown>>) =>
  steps.map(({ thinking: _thinking, ...step }) => step);

const historyOf = (messages: NormalizedMessage[]) => ({
  ok: true,
  json: async () => ({ data: { messages, total: messages.length, hasMore: false } }),
});

/** The rows a reader sees: assistant prose, in draw order. */
const assistantTexts = (rows: NormalizedMessage[]): string[] =>
  rows
    .filter((row) => row.kind === 'text' && row.role === 'assistant')
    .map((row) => row.content ?? '');

const describeRows = (rows: NormalizedMessage[]) =>
  rows
    .filter((row) => row.role !== 'user')
    .map((row) => `${row.kind}:${row.id}`)
    .join(' → ');

/**
 * Replays the driver's frames through the store the way `useChatRealtimeHandlers` does:
 * chunks accumulate per block key and flush into that block's row, `stream_end` settles
 * it, and every other transcript frame is appended as its own realtime row.
 */
function replayFrames(
  store: ReturnType<typeof useSessionStore>,
  frames: Array<Record<string, unknown>>,
  options: { thinking: boolean },
) {
  const accumulated = new Map<string, string>();
  for (const frame of frames) {
    const kind = frame.kind;
    if (kind === 'stream_delta') {
      const blockKey = String(frame.blockKey);
      const text = (accumulated.get(blockKey) ?? '') + String(frame.content ?? '');
      accumulated.set(blockKey, text);
      act(() => {
        store.updateStreaming(SID, text, 'agy', {
          blockKey,
          timestamp: typeof frame.timestamp === 'string' ? frame.timestamp : undefined,
        });
      });
      continue;
    }
    if (kind === 'stream_end') {
      act(() => { store.finalizeStreaming(SID, { blockKey: String(frame.blockKey) }); });
      continue;
    }
    if (kind === 'thinking' && !options.thinking) {
      continue;
    }
    if (kind === 'thinking' || kind === 'tool_use' || kind === 'tool_result') {
      act(() => { store.appendRealtime(SID, frame as unknown as NormalizedMessage); });
    }
  }
}

beforeEach(() => {
  sessionMessages.mockReset();
  sessionMessages.mockResolvedValue(historyOf([]));
});

afterEach(() => {
  vi.resetModules();
});

async function freshStore(serverRows: NormalizedMessage[]) {
  sessionMessages.mockResolvedValue(historyOf(serverRows));
  const view = renderHook(() => useSessionStore());
  await act(async () => {
    await view.result.current.fetchFromServer(SID, { limit: 20, offset: 0 });
  });
  return view;
}

/** Live frames + the normalizer's history rows, both read from the product once. */
function readProductTurn(): { frames: Array<Record<string, unknown>>; history: NormalizedMessage[] } {
  const frames = readLiveFrames(pathToFileURL(DRIVER_PATH).href, FAKE_AGY_PATH);
  const history = readHistoryRows(pathToFileURL(NORMALIZE_PATH).href, RAW_STEPS);
  return { frames, history };
}

describe('a segmented agy turn keeps the same prose rows across a refresh', () => {
  it('draws [narration, narration, body] live, when the history lands, and after a reload', async () => {
    // The fixture is the real turn's shape: three prose segments of 77 / 23 / 2741.
    assert.equal(NARRATION_ONE.length, 77);
    assert.equal(NARRATION_TWO.length, 23);
    assert.equal(BODY.length, 2741);

    const { frames, history } = readProductTurn();

    const liveView = await freshStore([
      history.find((row) => row.role === 'user') ?? ({ provider: 'agy', sessionId: SID, id: 'u', kind: 'text', role: 'user', content: 'prompt', timestamp: at(-1000) } as NormalizedMessage),
    ]);
    replayFrames(liveView.result.current, frames, { thinking: true });
    const live = assistantTexts(liveView.result.current.getMessages(SID));
    const expected = [NARRATION_ONE, NARRATION_TWO, BODY];
    assert.deepEqual(
      live,
      expected,
      `live must draw the three segments once each, in order; got: ${describeRows(liveView.result.current.getMessages(SID))}`,
    );

    sessionMessages.mockResolvedValue(historyOf(history));
    await act(async () => {
      await liveView.result.current.fetchFromServer(SID, { limit: 20, offset: 0 });
    });
    const mixed = assistantTexts(liveView.result.current.getMessages(SID));
    assert.equal(
      JSON.stringify(mixed),
      JSON.stringify(live),
      `the history landing beside the live rows must not change the prose sequence; got: ${describeRows(liveView.result.current.getMessages(SID))}`,
    );

    const reloadedView = await freshStore(history);
    const reloaded = assistantTexts(reloadedView.result.current.getMessages(SID));
    assert.equal(
      JSON.stringify(reloaded),
      JSON.stringify(live),
      `the reloaded transcript must be character-identical to the live one; got: ${describeRows(reloadedView.result.current.getMessages(SID))}`,
    );
    assert.equal(reloaded.length, live.length, 'the refresh must not add or drop a prose row');
  }, 60_000);

  it('holds the same parity when neither side draws a thinking row', async () => {
    const { frames } = readProductTurn();
    const history = readHistoryRows(pathToFileURL(NORMALIZE_PATH).href, withoutThinking(RAW_STEPS));

    const liveView = await freshStore([
      history.find((row) => row.role === 'user') ?? ({ provider: 'agy', sessionId: SID, id: 'u', kind: 'text', role: 'user', content: 'prompt', timestamp: at(-1000) } as NormalizedMessage),
    ]);
    replayFrames(liveView.result.current, frames, { thinking: false });

    const liveRows = liveView.result.current.getMessages(SID);
    assert.equal(
      liveRows.filter((row) => row.kind === 'thinking').length,
      0,
      `this arm's live fixture must carry no Think row; got: ${describeRows(liveRows)}`,
    );
    const before = assistantTexts(liveRows);
    assert.deepEqual(before, [NARRATION_ONE, NARRATION_TWO, BODY]);

    assert.equal(
      history.filter((row) => row.kind === 'thinking').length,
      0,
      'this arm\'s history fixture must carry no Think row',
    );

    sessionMessages.mockResolvedValue(historyOf(history));
    await act(async () => {
      await liveView.result.current.fetchFromServer(SID, { limit: 20, offset: 0 });
    });
    const mixedRows = liveView.result.current.getMessages(SID);
    assert.equal(
      mixedRows.filter((row) => row.kind === 'thinking').length,
      0,
      `the mixed transcript must still carry no Think row; got: ${describeRows(mixedRows)}`,
    );
    assert.equal(
      JSON.stringify(assistantTexts(mixedRows)),
      JSON.stringify(before),
      `without Think rows the mixed sequence must still be identical; got: ${describeRows(mixedRows)}`,
    );

    const reloadedView = await freshStore(history);
    const reloadedRows = reloadedView.result.current.getMessages(SID);
    assert.equal(
      reloadedRows.filter((row) => row.kind === 'thinking').length,
      0,
      'the reloaded transcript must still carry no Think row',
    );
    assert.equal(
      JSON.stringify(assistantTexts(reloadedRows)),
      JSON.stringify(before),
      `without Think rows the reloaded sequence must still be identical; got: ${describeRows(reloadedRows)}`,
    );
  }, 60_000);
});

/**
 * The residual shape: two turns whose replies are the ONLY assistant prose, with no user
 * row between them in the persisted transcript.
 *
 * This is the reading AC9 demanded and the answer is the opposite of the task's opening
 * premise. Steps `2739` (2422 chars) and `2741` (153 chars) of session `fa7c8f24…` look
 * adjacent, but the agy conversation DB's `steps.metadata` names the turn each step belongs
 * to: `2739` → turn `3f835638-16ab-4ae5-a341-4dd49542a0a3`, `2741` → turn
 * `6c7d4f01-9b3b-4687-9040-63abdc712db9`. They are two turns, not one long turn.
 *
 * The boundary frame between them is therefore the TURN terminal the driver already emits:
 * two prompts produce two `stream_delta` blocks under two different block keys and two
 * `stream_end` frames. Nothing in the driver has to change, so the premise "one turn, two
 * adjacent prose segments with no boundary" does not exist in this transcript — measured on
 * all 22 turns / 114 assistant prose rows: 18 turns carry ≥2 prose steps, and every adjacent
 * pair inside a turn has a tool frame between them (or a tool call on the earlier step).
 *
 * The assertion below pins the behaviour on the shape that DOES exist: turn two's live row
 * must be retired by the row that carries turn two's own reply, leaving exactly the two
 * history rows — not three (a text-scoped retirement would leave turn two's live copy
 * behind, because turn one's history row carries different prose).
 */
describe('two consecutive prose-only turns keep one prose row each across a refresh', () => {
  const PROSE_ONE = 'turn one says this.';
  const PROSE_TWO = 'turn two says something else.';

  // Live rows are stamped with the wall clock at stream time, and the store reads turn
  // membership by counting user rows that PRECEDE a row. The fixture therefore has to sit
  // around the moment the test runs, or every live row sorts after the last user prompt and
  // the ordinal it reads belongs to a turn the replies are not in.
  const now = Date.now();
  const atNow = (offsetMs: number) => new Date(now + offsetMs).toISOString();

  /** Both turns as they sit in `transcript_full.jsonl`, including the unread row between them. */
  const TWO_TURN_STEPS = [
    { step_index: 10, type: 'USER_INPUT', content: '<USER_REQUEST>first turn</USER_REQUEST>', created_at: atNow(-4000) },
    { step_index: 11, type: 'PLANNER_RESPONSE', content: PROSE_ONE, created_at: atNow(-3000) },
    // Turn two is triggered by a background-task notification, not a user prompt: this is
    // the real 2740 row, and `isAgyTranscriptRow` drops it, so the two replies land adjacent.
    { step_index: 12, type: 'SYSTEM_MESSAGE', content: 'background task finished', created_at: atNow(-2000) },
    { step_index: 13, type: 'PLANNER_RESPONSE', content: PROSE_TWO, created_at: atNow(-2000) },
    { step_index: 14, type: 'USER_INPUT', content: '<USER_REQUEST>the next turn</USER_REQUEST>', created_at: atNow(60_000) },
  ];

  it('draws each turn\'s prose once, live and after the reload', async () => {
    const frames = readLiveFrames(pathToFileURL(DRIVER_PATH).href, FAKE_AGY_PATH, [
      `FAKE_AGY_ECHO_PROSE: ${PROSE_ONE}`,
      `FAKE_AGY_ECHO_PROSE: ${PROSE_TWO}`,
    ]);
    const history = readHistoryRows(pathToFileURL(NORMALIZE_PATH).href, TWO_TURN_STEPS);

    // The measured boundary: two prompts, two blocks. Without this the parity below would be
    // satisfied by a single row and would not be pinned to the two-turn shape at all.
    const deltas = frames.filter((frame) => frame.kind === 'stream_delta');
    const keys = new Set(deltas.map((frame) => String(frame.blockKey)));
    assert.equal(deltas.length, 2, `each turn must stream exactly one block; got ${deltas.length}`);
    assert.equal(keys.size, 2, 'the two turns must not share a block key');

    const liveView = await freshStore([
      history.find((row) => row.role === 'user') ?? ({ provider: 'agy', sessionId: SID, id: 'u', kind: 'text', role: 'user', content: 'prompt', timestamp: at(-1000) } as NormalizedMessage),
    ]);
    replayFrames(liveView.result.current, frames, { thinking: false });
    const live = assistantTexts(liveView.result.current.getMessages(SID));
    assert.deepEqual(
      live,
      [PROSE_ONE, PROSE_TWO],
      `live must draw each turn's prose once; got: ${describeRows(liveView.result.current.getMessages(SID))}`,
    );

    sessionMessages.mockResolvedValue(historyOf(history));
    await act(async () => {
      await liveView.result.current.fetchFromServer(SID, { limit: 20, offset: 0 });
    });
    const mixed = assistantTexts(liveView.result.current.getMessages(SID));
    assert.equal(
      JSON.stringify(mixed),
      JSON.stringify(live),
      `the history landing beside the live rows must not change the prose sequence; got: ${describeRows(liveView.result.current.getMessages(SID))}`,
    );

    const reloadedView = await freshStore(history);
    const reloaded = assistantTexts(reloadedView.result.current.getMessages(SID));
    assert.equal(
      JSON.stringify(reloaded),
      JSON.stringify(live),
      `the reloaded transcript must be character-identical to the live one; got: ${describeRows(reloadedView.result.current.getMessages(SID))}`,
    );
    assert.equal(reloaded.length, 2, 'the refresh must not add or drop a prose row');
  }, 60_000);
});
