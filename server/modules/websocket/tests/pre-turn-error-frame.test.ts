/**
 * A failure BEFORE the first prompt still reaches the transcript.
 *
 * The dispatch used to log a pre-turn throw and complete the run with
 * `exitCode: 1`. No `kind: 'error'` frame was written, so the client's
 * optimistic user row stayed on screen as if the send had succeeded and then
 * disappeared on the next reload. This criterion reads the safety net on the
 * real dispatch path:
 *
 *   (a) a pre-turn throw produces EXACTLY one error frame plus the terminal
 *       complete (exitCode 1, success false);
 *   (b) a runtime that already published its own error is not given a
 *       duplicate — the frame list carries the provider's code once;
 *   (c) a normal run produces no synthetic error at all;
 *   (d) a run that already wrote its terminal `complete` and only THEN threw
 *       (the abort path: the killed process rejects after its `complete:
 *       aborted` is out) is not given a synthetic error — a user cancel must
 *       not be reported as a failure.
 *
 * The writer, the run registry and the dispatch are the shipped ones; only the
 * provider runtime and the socket are stand-ins, which is how the failure is
 * injected without a provider process.
 *
 * Run: npx tsx --tsconfig server/tsconfig.json --test \
 *        server/modules/websocket/tests/pre-turn-error-frame.test.ts
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import type { WebSocket } from 'ws';

import { closeConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
import type { ChatRunDispatchDependencies } from '@/modules/websocket/services/dispatch/chat-run-dispatch.service.js';
import { dispatchRun } from '@/modules/websocket/services/dispatch/chat-run-dispatch.service.js';
import { chatRunRegistry } from '@/modules/websocket/services/dispatch/chat-run-registry.service.js';
import type { LLMProvider, NormalizedMessage } from '@/shared/types.js';
import { createCompleteMessage, createNormalizedMessage } from '@/shared/utils.js';

const SESSION_ID = 'pre-turn-error-session';
const PROVIDER: LLMProvider = 'agy';

type Frame = NormalizedMessage;

/** A socket the writer can forward to, recording every parsed frame. */
const createRecordingConnection = (frames: Frame[]): WebSocket => ({
  readyState: 1,
  send: (payload: string) => {
    frames.push(JSON.parse(payload) as Frame);
  },
} as unknown as WebSocket);

/**
 * The runtime gateway the dispatch reads. `run` is the one member this
 * criterion exercises; the rest answer the "provider cannot take busy input"
 * shape so the dispatch opens an ordinary per-run path.
 */
const createRuntime = (
  run: (provider: LLMProvider, command: string, options: Record<string, unknown>, writer: {
    send: (message: unknown) => void;
  }) => Promise<unknown>,
): ChatRunDispatchDependencies['runtime'] => ({
  hasRuntime: () => true,
  acceptsBusyInput: () => false,
  run: run as never,
  abort: async () => false,
  cancelQueuedInput: async () => 'unknown',
  resolveToolApproval: () => undefined,
  getPendingApprovalsForSession: () => [],
} as unknown as ChatRunDispatchDependencies['runtime']);

const errorFrames = (frames: Frame[]): Frame[] => frames.filter((frame) => frame.kind === 'error');
const completeFrames = (frames: Frame[]): Frame[] => frames.filter((frame) => frame.kind === 'complete');

const withHarness = async (
  run: (frames: Frame[]) => Promise<void>,
): Promise<void> => {
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'pre-turn-error-'));
  const previousDatabasePath = process.env.DATABASE_PATH;
  try {
    closeConnection();
    process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
    await initializeDatabase();
    const now = new Date().toISOString();
    sessionsDb.createSession(SESSION_ID, PROVIDER, tempDirectory, 'Pre-turn error session', now, now, null);

    const frames: Frame[] = [];
    await run(frames);
  } finally {
    chatRunRegistry.clearAll();
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(tempDirectory, { recursive: true, force: true });
  }
};

const dispatchOnce = async (
  frames: Frame[],
  runtime: ChatRunDispatchDependencies['runtime'],
): Promise<void> => {
  const session = sessionsDb.getSessionById(SESSION_ID);
  assert.ok(session, 'premise: the session row must exist');
  await dispatchRun(
    createRecordingConnection(frames),
    1,
    SESSION_ID,
    session,
    { content: 'hello', options: {} },
    { runtime },
  );
};

test('(a) a pre-turn throw produces exactly one error frame plus the terminal complete', async () => {
  await withHarness(async (frames) => {
    await dispatchOnce(frames, createRuntime(async () => {
      throw new Error('agy host rejected the turn before any prompt');
    }));

    const errors = errorFrames(frames);
    const completes = completeFrames(frames);
    assert.equal(
      errors.length,
      1,
      `a pre-turn throw must write exactly one error frame; readings: ${JSON.stringify(frames)}`,
    );
    assert.equal(errors[0].code, 'PROVIDER_RUNTIME_ERROR', 'the synthetic frame carries a stable code');
    assert.match(String(errors[0].content), /rejected the turn before any prompt/);
    assert.equal(completes.length, 1, 'the run still ends with exactly one terminal complete');
    assert.equal(completes[0].exitCode, 1, 'the terminal complete reports the non-zero exit');
    assert.equal(completes[0].success, false);
  });
});

test('(b) a runtime that already emitted an error is not given a duplicate', async () => {
  await withHarness(async (frames) => {
    await dispatchOnce(frames, createRuntime(async (_provider, _command, _options, writer) => {
      writer.send(createNormalizedMessage({
        kind: 'error',
        provider: PROVIDER,
        sessionId: null,
        content: 'the host answered with its own failure frame',
        code: 'AGY_OWN_FAILURE',
      }));
      throw new Error('the host threw after reporting its own error');
    }));

    const errors = errorFrames(frames);
    assert.equal(
      errors.length,
      1,
      `a runtime that reported its own error must not get a second one; readings: ${JSON.stringify(frames)}`,
    );
    assert.equal(errors[0].code, 'AGY_OWN_FAILURE', 'the provider frame itself is the one kept');
    assert.equal(completeFrames(frames).length, 1);
  });
});

test('(c) a normal run produces no synthetic error', async () => {
  await withHarness(async (frames) => {
    await dispatchOnce(frames, createRuntime(async (_provider, _command, _options, writer) => {
      writer.send(createCompleteMessage({ provider: PROVIDER, sessionId: null, exitCode: 0 }));
    }));

    assert.equal(
      errorFrames(frames).length,
      0,
      `a run that answered normally must produce no synthetic error; readings: ${JSON.stringify(frames)}`,
    );
    const completes = completeFrames(frames);
    assert.equal(completes.length, 1);
    assert.equal(completes[0].exitCode, 0);
    assert.equal(completes[0].success, true);
  });
});

test('(d) a terminal complete followed by a throw is not given a synthetic error', async () => {
  await withHarness(async (frames) => {
    await dispatchOnce(frames, createRuntime(async (_provider, _command, _options, writer) => {
      // The abort shape: the run is already terminal (the abort handler or the
      // runtime's exit handler wrote `complete: aborted`), then the killed
      // process rejects. That throw must not add a failure row.
      writer.send(createCompleteMessage({
        provider: PROVIDER,
        sessionId: null,
        exitCode: 0,
        aborted: true,
      }));
      throw new Error('the killed process rejected after its terminal complete');
    }));

    assert.equal(
      errorFrames(frames).length,
      0,
      `a run that already reached complete must not get a synthetic error; readings: ${JSON.stringify(frames)}`,
    );
    const completes = completeFrames(frames);
    assert.equal(completes.length, 1, 'the terminal complete is not duplicated');
    assert.equal(completes[0].aborted, true, 'the terminal frame still reads as an abort');
  });
});
