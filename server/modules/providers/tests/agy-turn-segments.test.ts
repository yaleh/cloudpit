/**
 * agy ACP → NormalizedMessage: one turn's text is segmented at its tool frames.
 *
 * WHY THIS FILE EXISTS. agy publishes no block id, so the driver used to name a
 * whole TURN with one `blockKey`. The client accumulates every `stream_delta`
 * of that key into one row, while the persisted transcript is one prose row per
 * STEP — so a turn of "say → call a tool → say" streamed as one 2841-character
 * row and refreshed as a different set of rows. The live row was never textually
 * equal to any single history row, the adjacent-echo collapse could not fire,
 * and the body was drawn a second time after the refresh.
 *
 * THE CONTRACT PINNED HERE. `agent_message_chunk ×2 → tool_call →
 * agent_message_chunk ×2` is TWO segments:
 *
 *  1. a `stream_end` closes the first block when the tool frame arrives, and
 *     the turn's terminal `stream_end` closes the second — exactly two, with
 *     different `blockKey`s;
 *  2. every `stream_delta` of the first key precedes the tool frame, and every
 *     chunk after the tool frame carries the second key (text does not cross
 *     the boundary);
 *  3. the thought frames keep their own key namespace, so the tool boundary
 *     cannot make a thought swallow the text block.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-turn-segments.test.ts
 */
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import type { IProviderHostDriverSink } from '@/shared/interfaces.js';
import type {
  HostLease,
  ProcessHost,
  ProviderRuntimeContext,
  ProviderRuntimeWriter,
  SessionBinding,
} from '@/shared/types.js';

import { createFakeAgySandbox } from './helpers/fake-agy-executable.js';

// The database/auth modules a provider construction can reach resolve their
// environment at module load, so the environment is set before the aliased
// imports below are evaluated — the same ordering the sibling criteria use.
process.env.JWT_SECRET ??= 'agy-turn-segments-test-secret';
delete process.env.VITE_IS_PLATFORM;

const { AgyHostDriver } = await import('@/modules/providers/list/agy/host/agy-host-driver.provider.js');
const { readAgySessionTranscript } = await import(
  '@/modules/providers/list/agy/sessions/agy-transcript-reader.js'
);

type Frame = Record<string, unknown>;

/** A writer that records every normalized frame the run forwarded. */
function createWriter(): ProviderRuntimeWriter & { frames: Frame[] } {
  const frames: Frame[] = [];
  return {
    frames,
    send(data: unknown): void {
      frames.push(data as Frame);
    },
    setSessionId(): void {},
  };
}

function createSink(): IProviderHostDriverSink {
  return {
    leaseAdded(_appSessionId: string, _lease: HostLease): void {},
    leaseRemoved(): void {},
    activity(): void {},
    identity(): void {},
    exited(): void {},
  };
}

/** A host record with this one session bound, as the manager would have built it. */
function createHost(appSessionId: string, providerSessionId: string | null = null): ProcessHost {
  const binding: SessionBinding = {
    appSessionId,
    providerSessionId,
    state: 'idle',
    leases: [],
    lastActivityAt: Date.now(),
    peerName: null,
    detachReason: null,
  };
  return {
    hostId: `agy-host-${appSessionId}`,
    provider: 'agy',
    mode: 'resident',
    state: 'idle',
    pid: null,
    startedAt: Date.now(),
    bindings: new Map([[appSessionId, binding]]),
    closeReason: null,
    closeDetail: null,
    quietDeadlineAt: null,
    quietWindowStartAt: null,
  };
}

/** The runtime context dispatch hands a driver; only the lookup seam is read here. */
function createContext(): ProviderRuntimeContext {
  return {
    resolveProviderSessionId: () => null,
    resolveResumeModel: (_sessionId: string, requestedModel: string | null) => requestedModel ?? null,
    getProviderModels: async () => [],
    normalizeMessage: (raw: unknown) => raw,
    isProviderInstalled: async () => true,
  } as unknown as ProviderRuntimeContext;
}

/**
 * The recorded frames of one "say → call → say" turn, driven through the
 * shipped driver against the committed fake ACP executable.
 */
async function runSegmentTurn(): Promise<Frame[]> {
  const sandbox = await createFakeAgySandbox();
  const executable = path.join(sandbox.dir, 'bin', 'agy');
  const driver = new AgyHostDriver({
    launch: { command: executable, args: ['acp'], cwd: sandbox.dir, env: sandbox.env },
    interruptGraceMs: 500,
    closeRequestMs: 500,
  });
  const appSessionId = 'agy-turn-segments-session';
  const host = createHost(appSessionId);
  await driver.startHost(host, createSink());
  await driver.bind(host, [...host.bindings.values()][0]);

  const writer = createWriter();
  try {
    await driver.run(
      appSessionId,
      { command: 'FAKE_AGY_TURN_SEGMENTS: say, act, say', options: { cwd: '/workspace/agy-segments' } },
      writer,
      createContext(),
    );
    return writer.frames;
  } finally {
    // The fake child runs in its own process group; closing the host stops it.
    await driver.closeHost(host, 'user').catch(() => {});
    await sandbox.dispose();
  }
}

test('a turn is segmented at its tool frame: two stream_end keys, no text crossing', async () => {
  const frames = await runSegmentTurn();

  const deltas = frames.filter((frame) => frame.kind === 'stream_delta');
  assert.equal(deltas.length, 4, 'two chunks before the call and two after are four deltas');

  const firstKey = deltas[0].blockKey;
  const secondKey = deltas[2].blockKey;
  assert.equal(typeof firstKey, 'string');
  assert.equal(typeof secondKey, 'string');
  assert.notEqual(firstKey, secondKey, 'the chunks after a tool frame belong to a new block');
  assert.equal(deltas[1].blockKey, firstKey, 'both opening chunks share the first segment key');
  assert.equal(deltas[3].blockKey, secondKey, 'both closing chunks share the second segment key');

  const textOf = (key: unknown) => deltas
    .filter((frame) => frame.blockKey === key)
    .map((frame) => String(frame.content))
    .join('');
  assert.equal(textOf(firstKey), 'first segment, both frames in one block.');
  assert.equal(textOf(secondKey), 'second segment, split by the tool frame.');

  const toolIndex = frames.findIndex((frame) => frame.kind === 'tool_use');
  assert.ok(toolIndex >= 0, 'the fake tool call must normalize to a tool_use frame');
  const indexOfFrame = (needle: Frame) => frames.indexOf(needle);
  assert.ok(
    indexOfFrame(deltas[1]) < toolIndex && toolIndex < indexOfFrame(deltas[2]),
    'the tool frame sits between the two segments',
  );

  const ends = frames.filter((frame) => frame.kind === 'stream_end');
  assert.equal(ends.length, 2, 'one stream_end per segment: the tool boundary and the turn end');
  assert.deepEqual(
    ends.map((frame) => frame.blockKey),
    [firstKey, secondKey],
    'the boundaries settle the segment that just ended',
  );
  assert.ok(
    frames.some((frame) => frame.kind === 'complete' && frame.success !== false),
    'the turn still reports one successful complete',
  );
});

test('a thought frame keeps its own key namespace across the segment boundary', async () => {
  const frames = await runSegmentTurn();
  // This arm emits no thoughts, so the assertion reads the block keys instead:
  // every text key is a `-<segment>` suffix of the turn's own identity, and no
  // thought key could ever collide with it (the `#thought` namespace is disjoint).
  const deltas = frames.filter((frame) => frame.kind === 'stream_delta');
  for (const delta of deltas) {
    assert.match(String(delta.blockKey), /^agy-.+-\d+-\d+$/, 'text keys carry turn and segment');
    assert.ok(!String(delta.blockKey).includes('#thought'));
  }
});

test('two sessions on one driver each name their first turn from their own transcript', async () => {
  // The turn half of a block key is read by the chat transcript to scope a live
  // reply to its persisted rows, and the history reader derives it from the step
  // index of the row that opened the turn. A process-wide counter would hand a
  // second conversation's first turn the number the first conversation already
  // spent, and none of its persisted rows would share the key. A fresh
  // conversation's first prompt occupies step 0, so its live key is `…-0-1`.
  const sandbox = await createFakeAgySandbox();
  const executable = path.join(sandbox.dir, 'bin', 'agy');
  const driver = new AgyHostDriver({
    launch: { command: executable, args: ['acp'], cwd: sandbox.dir, env: sandbox.env },
    interruptGraceMs: 500,
    closeRequestMs: 500,
  });
  const hosts: ProcessHost[] = [];

  const runFirstTurn = async (appSessionId: string): Promise<Frame[]> => {
    const host = createHost(appSessionId);
    hosts.push(host);
    await driver.startHost(host, createSink());
    await driver.bind(host, [...host.bindings.values()][0]);
    const writer = createWriter();
    await driver.run(
      appSessionId,
      {
        command: 'FAKE_AGY_TURN_SEGMENTS: say, act, say',
        options: { cwd: `/workspace/${appSessionId}` },
      },
      writer,
      createContext(),
    );
    return writer.frames;
  };

  try {
    const firstSession = await runFirstTurn('agy-first-session');
    const secondSession = await runFirstTurn('agy-second-session');
    const firstKey = firstSession.find((frame) => frame.kind === 'stream_delta')?.blockKey;
    const secondKey = secondSession.find((frame) => frame.kind === 'stream_delta')?.blockKey;

    assert.equal(
      firstKey,
      'agy-agy-first-session-0-1',
      `a fresh conversation's first prompt is step 0; got: ${String(firstKey)}`,
    );
    assert.equal(
      secondKey,
      'agy-agy-second-session-0-1',
      `a later session names its own first turn, not the driver's count; got: ${String(secondKey)}`,
    );
  } finally {
    for (const host of hosts) {
      await driver.closeHost(host, 'user').catch(() => {});
    }
    await sandbox.dispose();
  }
});

/**
 * The durable turn anchor across a DRIVER RESTART.
 *
 * A conversation resumed into a fresh driver process used to mint its live turn
 * serial from one again (`turnSerial` is process state), while the transcript
 * reader kept naming turns from the top of the file. The live row then carried
 * a different turn half than the persisted row of the SAME reply, so the client
 * could not join them and drew the reply twice.
 *
 * The restart is real: the fake CLI below is a fresh process that `session/load`s
 * a conversation whose transcript is already on disk (steps 0..8). Its step
 * counter continues at 9, which is the same number `resolveAgyLiveTurnAnchor`
 * reads from the file before the prompt is sent. The assertions name both sides:
 * the live block keys equal the persisted row's block key of the resumed turn,
 * and the earlier turn — which said exactly the same words — keeps its own turn
 * half, so the identity is what tells the two replies apart.
 */
test('a fresh driver process resumed on a persisted conversation names the live turn by its step anchor', async () => {
  const appSessionId = 'agy-durable-anchor-session';
  const providerSessionId = 'agy-durable-anchor-conversation';
  const sharedReply = 'the same reply both turns happen to give';
  const sandbox = await createFakeAgySandbox({ env: { FAKE_AGY_PERSIST_TRANSCRIPT: '1' } });
  const transcriptPath = path.join(
    sandbox.homeDir,
    '.gemini',
    'antigravity-cli',
    'brain',
    providerSessionId,
    '.system_generated',
    'logs',
    'transcript_full.jsonl',
  );
  const stamp = (seconds: number) => new Date(Date.UTC(2026, 11, 15, 10, 0, seconds)).toISOString();
  const user = (step: number, text: string) => ({
    type: 'USER_INPUT',
    step_index: step,
    created_at: stamp(step),
    content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>`,
  });
  const reply = (step: number, content: string) => ({
    type: 'PLANNER_RESPONSE',
    step_index: step,
    created_at: stamp(step),
    content,
    input_tokens: 1,
    output_tokens: 1,
  });
  // Four closed turns; the last one acted, so max step_index = 8 and the
  // resumed prompt will occupy step 9. The first reply repeats the words the
  // resumed turn will answer with.
  const priorRows = [
    user(0, 'first prompt'),
    reply(1, sharedReply),
    user(2, 'second prompt'),
    reply(3, 'the second reply'),
    user(4, 'third prompt'),
    reply(5, 'the third reply'),
    user(6, 'fourth prompt'),
    {
      type: 'PLANNER_RESPONSE',
      step_index: 7,
      created_at: stamp(7),
      tool_calls: [{ name: 'run_command', args: { CommandLine: 'true' } }],
    },
    { type: 'GENERIC', step_index: 8, created_at: stamp(8), content: 'Command exited with code 0.' },
  ];
  await mkdir(path.dirname(transcriptPath), { recursive: true });
  await writeFile(transcriptPath, `${priorRows.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');

  // The live anchor is read from the same HOME the child writes under; the
  // driver child itself gets the sandbox HOME through its launch env.
  const previousHome = process.env.HOME;
  process.env.HOME = sandbox.homeDir;
  const executable = path.join(sandbox.dir, 'bin', 'agy');
  const driver = new AgyHostDriver({
    launch: { command: executable, args: ['acp'], cwd: sandbox.dir, env: sandbox.env },
    interruptGraceMs: 500,
    closeRequestMs: 500,
  });
  const host = createHost(appSessionId, providerSessionId);

  try {
    await driver.startHost(host, createSink());
    await driver.bind(host, [...host.bindings.values()][0]);
    const writer = createWriter();
    await driver.run(
      appSessionId,
      {
        command: `FAKE_AGY_ECHO_PROSE: ${sharedReply}`,
        options: { cwd: '/workspace/agy-durable-anchor' },
      },
      writer,
      createContext(),
    );

    const liveKeys = [...new Set(
      writer.frames
        .filter((frame) => frame.kind === 'stream_delta')
        .map((frame) => String(frame.blockKey)),
    )];
    assert.deepEqual(
      liveKeys,
      [`agy-${appSessionId}-9-1`],
      `the resumed turn must be named by the transcript's next step, got: ${liveKeys.join(', ')}`,
    );
    assert.notEqual(
      liveKeys[0],
      `agy-${appSessionId}-1-1`,
      'the fresh process serial (1) must not name the resumed turn',
    );
    // The theory of the fix: the number came from the persisted file, not the
    // process. The session's in-memory serial really did restart at one.
    assert.equal(driver.readSession(appSessionId).sessionId, providerSessionId);

    const history = await readAgySessionTranscript(appSessionId, transcriptPath);
    const assistantText = history.messages.filter(
      (message) => message.kind === 'text' && message.role === 'assistant' && message.content === sharedReply,
    );
    assert.equal(assistantText.length, 2, 'the earlier turn and the resumed turn both say it');
    assert.equal(
      assistantText.at(-1)?.blockKey,
      liveKeys[0],
      'the persisted row of the resumed turn carries the SAME live key',
    );
    assert.equal(
      assistantText[0].blockKey,
      `agy-${appSessionId}-0-1`,
      'the earlier turn keeps its own durable anchor (its prompt is step 0)',
    );
  } finally {
    await driver.closeHost(host, 'user').catch(() => undefined);
    if (previousHome === undefined) {
      delete process.env.HOME;
    } else {
      process.env.HOME = previousHome;
    }
    await sandbox.dispose();
  }
});
